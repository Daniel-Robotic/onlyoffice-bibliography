import {
  SCHEMA_VERSION,
  type Snapshot,
  type WritePlan,
  type WriteResult,
} from '../document/model';
import { getWriteBackend, type WriteBackend } from './bridge';

function fail(
  code: WriteResult['code'],
  failedStage: WriteResult['failedStage'],
  message: string,
  extra: Partial<WriteResult> = {},
): WriteResult {
  return { ok: false, code, wrote: false, failedStage, message, ...extra };
}

function stateJson(state: unknown): string {
  return JSON.stringify(state);
}

function verifyAfter(
  plan: WritePlan,
  before: Snapshot,
  after: Snapshot,
): { ok: boolean; reason?: string } {
  if (plan.plainCopy && plan.plainCopy.removeStateXml) {
    if (after.hasStateXml) return { ok: false, reason: 'XML состояния не удалена из копии.' };
    const ownGroup = after.groups.find((g) => g.tag.startsWith('bibg:'));
    if (ownGroup && plan.plainCopy.unwrapGroupTags.includes(ownGroup.tag)) {
      return { ok: false, reason: `Служебный элемент ${ownGroup.tag} не преобразован в обычный текст.` };
    }
    if (plan.plainCopy.unwrapListTag && after.listControls.some((l) => l.tag === plan.plainCopy!.unwrapListTag)) {
      return { ok: false, reason: 'Служебный блочный элемент списка не удалён.' };
    }
    return { ok: true };
  }

  if (!after.hasStateXml) return { ok: false, reason: 'После записи не найдена XML-часть состояния.' };
  if (after.state.revision !== plan.state.revision) {
    return {
      ok: false,
      reason: `Ревизия после записи ${after.state.revision}, ожидалась ${plan.state.revision}.`,
    };
  }
  if (after.state.documentId !== plan.documentId) {
    return { ok: false, reason: 'Идентификатор документа изменился после записи.' };
  }
  if (stateJson(after.state) !== stateJson(plan.state)) {
    return { ok: false, reason: 'Прочитанное состояние не совпадает с записанным.' };
  }
  if (after.pendingNormalization) {
    return { ok: false, reason: 'После записи остались дублирующиеся группы цитирования.' };
  }

  for (const g of plan.groupsExpected ?? []) {
    const found = after.groups.find(
      (x) => (g.internalId && x.internalId === g.internalId) || x.tag === g.tag,
    );
    if (!found) return { ok: false, reason: `Группа ${g.tag} не найдена после записи.` };
  }

  for (const [citationId, expected] of Object.entries(plan.expectedGroupTexts || {})) {
    const found = after.groups.find((g) => g.citationId === citationId);
    if (!found) return { ok: false, reason: `Группа ${citationId} отсутствует после записи.` };
    if (found.text !== undefined && found.text !== expected) {
      return {
        ok: false,
        reason: `Текст группы ${citationId} после записи «${found.text}», ожидался «${expected}».`,
      };
    }
  }

  for (const gw of plan.groupWrites || []) {
    if (gw.kind === 'remove') {
      const remains = after.groups.find(
        (g) =>
          (gw.internalId && g.internalId === gw.internalId) ||
          (gw.oldTag && g.tag === gw.oldTag && !gw.internalId),
      );
      if (remains) return { ok: false, reason: `Удаляемая группа ${gw.oldTag || gw.citationId} осталась в документе.` };
    } else if (gw.kind === 'update' || gw.kind === 'insert') {
      const targetTag = gw.newTag || gw.oldTag;
      const found = after.groups.find(
        (g) =>
          (gw.internalId && g.internalId === gw.internalId) ||
          (targetTag && g.tag === targetTag && !gw.internalId),
      );
      if (!found) return { ok: false, reason: `Группа ${targetTag || gw.citationId} не найдена после записи.` };
      if (gw.runs) {
        const expected = gw.runs.map((r) => r.text).join('');
        if (found.text !== undefined && found.text !== expected) {
          return {
            ok: false,
            reason: `Текст группы ${targetTag || gw.citationId} «${found.text}» не совпадает с ожидаемым «${expected}».`,
          };
        }
      }
    }
  }

  if (plan.listWrite) {
    const lw = plan.listWrite;
    if (lw.action === 'delete') {
      if (after.listControls.some((l) => l.tag === lw.tag || (lw.internalId && l.internalId === lw.internalId))) {
        return { ok: false, reason: 'Удаляемый список литературы остался в документе.' };
      }
    } else if (lw.action === 'update' || lw.action === 'create' || lw.action === 'move') {
      const found = after.listControls.find(
        (l) => (lw.internalId && l.internalId === lw.internalId) || l.tag === lw.tag,
      );
      if (!found) return { ok: false, reason: 'Список литературы не найден после записи.' };
    }
  }

  // Предыдущая ревизия должна быть непосредственно перед новой.
  if (plan.expectedRevision + 1 !== plan.state.revision) {
    return { ok: false, reason: 'Нарушена последовательность ревизий плана.' };
  }
  void before;
  return { ok: true };
}

/**
 * Применяет план записи: проверяет версию схемы, защиту, ревизию, выполняет
 * транзакционную запись через backend и перечитывает документ для проверки.
 */
export async function applyPlan(
  plan: WritePlan,
  backend?: WriteBackend,
): Promise<WriteResult> {
  const be = backend || getWriteBackend();

  // 1. Валидация плана до любых обращений к документу.
  if (!plan || !plan.state || !plan.documentId || !Array.isArray(plan.groupWrites)) {
    return fail('INVALID_PLAN', 'validate', 'Некорректный план записи.');
  }
  if (plan.state.schemaVersion !== SCHEMA_VERSION) {
    return fail(
      'SCHEMA_VERSION_UNSUPPORTED',
      'validate',
      `Версия схемы ${String(plan.state.schemaVersion)} не поддерживается; запись запрещена.`,
    );
  }
  if (plan.state.documentId !== plan.documentId) {
    return fail('INVALID_PLAN', 'validate', 'План относится к другому документу.');
  }
  if (!Number.isFinite(plan.expectedRevision) || plan.expectedRevision < 0) {
    return fail('INVALID_PLAN', 'validate', 'Некорректная ожидаемая ревизия.');
  }
  if (plan.state.revision !== plan.expectedRevision + 1) {
    return fail('INVALID_PLAN', 'validate', 'Новая ревизия должна быть на единицу больше ожидаемой.');
  }

  // 2. Защита из document-conversion: работа только в подтверждённой копии.
  const needsCopy =
    plan.kind === 'migration' ||
    plan.kind === 'plainCopy' ||
    plan.guard?.requiresCopyConfirmation === true;
  if (needsCopy && plan.guard?.confirmedCopy !== true) {
    return fail(
      'COPY_CONFIRMATION_REQUIRED',
      'guard',
      'Операция выполняется только в отдельной копии. Сохраните копию («Сохранить как») и подтвердите работу в ней.',
    );
  }

  // 3. Если backend не гарантирует атомарный откат, требуется резервная копия.
  if (!be.capabilities.atomicTransaction) {
    if (plan.guard?.confirmedBackup !== true) {
      return fail(
        'BACKUP_REQUIRED',
        'guard',
        'Редактор не гарантирует согласованный откат. Сохраните актуальную копию DOCX и подтвердите продолжение.',
      );
    }
  } else if (plan.guard?.requiresBackupConfirmation === true && plan.guard?.confirmedBackup !== true) {
    return fail('BACKUP_REQUIRED', 'guard', 'Для операции требуется подтверждённая резервная копия.');
  }

  // 4. Снимок до записи и проверка ревизии/документа.
  let before: Snapshot;
  try {
    before = await be.readSnapshot();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/версия схемы|schema/i.test(msg)) {
      return fail('SCHEMA_VERSION_UNSUPPORTED', 'snapshot', msg);
    }
    return fail('WRITE_FAILED', 'snapshot', `Не удалось прочитать документ: ${msg}`);
  }
  if (before.readOnly) {
    return fail(
      'READ_ONLY',
      'snapshot',
      'Документ доступен только для чтения: обнаружены повреждённые или дублирующиеся данные плагина.',
      { snapshot: before },
    );
  }
  if (before.state.documentId !== plan.documentId) {
    return fail('DOCUMENT_MISMATCH', 'snapshot', 'Документ не совпадает с планом.', { snapshot: before });
  }
  if (before.state.revision !== plan.expectedRevision) {
    return fail(
      'REVISION_MISMATCH',
      'snapshot',
      `Ревизия документа изменилась: ожидалась ${plan.expectedRevision}, текущая ${before.state.revision}. Перечитайте состояние и повторите действие.`,
      { snapshot: before },
    );
  }

  // 5. Выполнение записи.
  let outcome;
  try {
    outcome = await be.apply(plan);
  } catch (e) {
    outcome = {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
      failedStage: 'commit' as const,
      rolledBack: be.capabilities.atomicTransaction,
    };
  }

  if (!outcome.ok) {
    let after: Snapshot | undefined;
    try {
      after = await be.readSnapshot();
    } catch {
      // перечитывание может быть недоступно после сбоя
    }
    const unchanged =
      after !== undefined &&
      after.state.revision === before.state.revision &&
      after.state.documentId === before.state.documentId &&
      stateJson(after.state) === stateJson(before.state) &&
      after.groups.length === before.groups.length;
    const rolledBack = outcome.rolledBack === true || (be.capabilities.atomicTransaction && unchanged);
    if (rolledBack) {
      return fail(
        'ROLLED_BACK',
        outcome.failedStage || 'commit',
        `Запись не выполнена, изменения откатаны: ${outcome.error || 'ошибка редактора'}`,
        { rolledBack: true, wrote: false, snapshot: after },
      );
    }
    // Пробуем автоматический откат через Undo, если он доступен.
    let undone = false;
    if (be.capabilities.undo) {
      try {
        undone = await be.undo();
      } catch {
        undone = false;
      }
    }
    let afterUndo: Snapshot | undefined;
    if (undone) {
      try {
        afterUndo = await be.readSnapshot();
      } catch {
        afterUndo = undefined;
      }
      if (
        afterUndo &&
        afterUndo.state.revision === before.state.revision &&
        stateJson(afterUndo.state) === stateJson(before.state)
      ) {
        return fail(
          'ROLLED_BACK',
          outcome.failedStage || 'commit',
          `Запись отменена автоматическим откатом: ${outcome.error || 'ошибка редактора'}`,
          { rolledBack: true, wrote: false, snapshot: afterUndo },
        );
      }
    }
    return fail(
      'RECOVERY_REQUIRED',
      outcome.failedStage || 'commit',
      `Сбой на этапе «${outcome.failedStage || 'commit'}»: ${outcome.error || 'неизвестная ошибка'}. Изменения могли примениться частично. Не продолжайте работу; восстановите документ из сохранённой копии.`,
      {
        wrote: true,
        rolledBack: false,
        recoveryRequired: true,
        snapshot: afterUndo || after,
      },
    );
  }

  // 6. Перечитывание и проверка.
  let after: Snapshot;
  try {
    after = await be.readSnapshot();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    let undone = false;
    if (be.capabilities.undo) {
      try {
        undone = await be.undo();
      } catch {
        undone = false;
      }
    }
    if (undone) {
      return fail(
        'ROLLED_BACK',
        'verify',
        `Не удалось перечитать документ после записи (${msg}); выполнен откат.`,
        { rolledBack: true, wrote: false },
      );
    }
    return fail(
      'RECOVERY_REQUIRED',
      'verify',
      `Не удалось перечитать документ после записи (${msg}). Требуется восстановление из копии.`,
      { wrote: true, recoveryRequired: true },
    );
  }

  const verification = verifyAfter(plan, before, after);
  if (verification.ok && be.verifyAfterWrite) {
    const extraOk = be.verifyAfterWrite(plan, after);
    if (!extraOk) {
      verification.ok = false;
      verification.reason = 'Дополнительная проверка backend не пройдена.';
    }
  }

  if (!verification.ok) {
    let undone = false;
    if (be.capabilities.undo) {
      try {
        undone = await be.undo();
      } catch {
        undone = false;
      }
    }
    let afterUndo: Snapshot | undefined;
    if (undone) {
      try {
        afterUndo = await be.readSnapshot();
      } catch {
        afterUndo = undefined;
      }
      if (
        afterUndo &&
        afterUndo.state.revision === before.state.revision &&
        stateJson(afterUndo.state) === stateJson(before.state)
      ) {
        return fail(
          'ROLLED_BACK',
          'verify',
          `Проверка после записи не пройдена (${verification.reason}); выполнен откат.`,
          { rolledBack: true, wrote: false, snapshot: afterUndo },
        );
      }
    }
    return fail(
      'VERIFY_FAILED',
      'verify',
      `Проверка после записи не пройдена: ${verification.reason}. Не продолжайте работу; восстановите документ из копии.`,
      { wrote: true, recoveryRequired: true, snapshot: afterUndo || after },
    );
  }

  return {
    ok: true,
    code: 'OK',
    wrote: true,
    revision: after.state.revision,
    snapshot: after,
  };
}
