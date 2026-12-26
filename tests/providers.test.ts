import { describe, expect, it, vi } from 'vitest';
import { parseBatch, type Candidate } from '../src/import/parse';
import {
  assertSafeHttpUrl,
  checkOnline,
  enrich,
  UnsafeUrlError,
  type FetchLike,
} from '../src/import/providers';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function htmlResponse(body: string, status = 200, url = ''): Response {
  void url;
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

const CROSSREF = {
  status: 'ok',
  message: {
    DOI: '10.1038/nature12373',
    title: ['Nanometre-scale thermometry in a living cell'],
    author: [
      { given: 'Michael A.', family: 'Kucsko' },
      { given: 'Glenn', family: 'Shi' },
    ],
    'container-title': ['Nature'],
    volume: '500',
    issue: '7460',
    page: '54-58',
    publisher: 'Springer Science and Business Media LLC',
    'published-print': { 'date-parts': [[2013, 8, 1]] },
    type: 'journal-article',
    URL: 'https://doi.org/10.1038/nature12373',
    language: 'en',
  },
};

const DATACITE = {
  data: {
    id: '10.48550/arxiv.1706.03762',
    attributes: {
      doi: '10.48550/arXiv.1706.03762',
      titles: [{ title: 'Attention Is All You Need' }],
      creators: [
        { name: 'Vaswani, Ashish', givenName: 'Ashish', familyName: 'Vaswani', nameType: 'Personal' },
        { name: 'Shazeer, Noam', givenName: 'Noam', familyName: 'Shazeer', nameType: 'Personal' },
      ],
      publisher: 'arXiv',
      publicationYear: 2017,
      dates: [{ date: '2017-06-12', dateType: 'Issued' }],
      types: { resourceTypeGeneral: 'Text', resourceType: 'Preprint' },
      url: 'https://arxiv.org/abs/1706.03762',
      identifiers: [{ identifier: '1706.03762', identifierType: 'arXiv' }],
    },
  },
};

function candidateFor(url: string, extra: Partial<Candidate> = {}): Candidate {
  return {
    id: 'c1',
    raw: url,
    originalText: url,
    boundaries: { start: 0, end: url.length },
    type: 'webpage',
    mode: 'structured',
    fields: { url },
    uncertainFields: ['title'],
    warnings: [],
    identifiers: { url },
    confidence: 'low',
    ...extra,
  };
}

describe('сетевые провайдеры: защита и ошибки (задача 3.5)', () => {
  it('недоступная сеть не отменяет запись и не перезаписывает введённые поля', async () => {
    const fetchImpl: FetchLike = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as FetchLike;
    const [base] = parseBatch('https://doi.org/10.1000/test');
    const candidate: Candidate = {
      ...base,
      fields: { ...base.fields, title: 'Моё введённое название', doi: '10.1000/test' },
    };
    const out = await enrich(candidate, undefined, { fetchImpl });
    expect(out.enrichment?.status).toBe('network');
    expect(out.fields.title).toBe('Моё введённое название');
    expect(out.fields.doi).toBe('10.1000/test');
    expect(out.warnings.some((w) => /сеть|сетев|недоступ/i.test(w))).toBe(true);
    expect(fetchImpl).toHaveBeenCalled();
  });

  it('тайм-аут запроса распознаётся отдельно', async () => {
    const fetchImpl = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal) {
          if (signal.aborted) reject(new DOMException('Aborted', 'AbortError'));
          else signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }
      });
    }) as unknown as FetchLike;
    const candidate = candidateFor('https://example.com/page');
    const out = await enrich(candidate, undefined, { fetchImpl, timeoutMs: 30 });
    expect(out.enrichment?.status).toBe('timeout');
    expect(out.warnings.some((w) => /время ожидания/i.test(w))).toBe(true);
  });

  it('локальные, служебные адреса и запрещённые схемы блокируются до запроса', async () => {
    const fetchImpl: FetchLike = vi.fn(async () => htmlResponse('<html></html>')) as unknown as FetchLike;
    const blocked = [
      'http://127.0.0.1:80/admin',
      'http://localhost/',
      'http://192.168.1.10/data',
      'http://10.1.2.3/',
      'http://172.16.0.1/',
      'http://[::1]/',
      'http://169.254.169.254/latest/meta-data/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://user:pass@example.com/',
      'http://example.com:8080/',
      'http://intranet/',
      'file:///etc/passwd',
      'javascript:alert(1)',
    ];
    for (const url of blocked) {
      expect(() => assertSafeHttpUrl(url), url).toThrow(UnsafeUrlError);
      const out = await enrich(candidateFor(url), undefined, { fetchImpl });
      expect(out.enrichment?.status, url).toBe('blocked');
      expect(out.fields.url, url).toBe(url);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('перенаправление во внутреннюю сеть блокируется, число перенаправлений ограничено', async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const href = String(url);
      if (href === 'https://example.com/start') {
        return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/secret' } });
      }
      return new Response('<html><head><title>ok</title></head></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }) as unknown as FetchLike;
    const out = await enrich(candidateFor('https://example.com/start'), undefined, { fetchImpl: fetchMock });
    expect(out.enrichment?.status).toBe('blocked');
    expect((fetchMock as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);

    // бесконечная цепочка редиректов на тот же origin ограничена maxRedirects
    let count = 0;
    const loopMock = vi.fn(async (url: RequestInfo | URL) => {
      count += 1;
      return new Response(null, { status: 302, headers: { location: `https://example.com/r${count}` } });
    }) as unknown as FetchLike;
    const out2 = await enrich(candidateFor('https://example.com/start'), undefined, {
      fetchImpl: loopMock,
      maxRedirects: 2,
    });
    expect(out2.enrichment?.status).toBe('network');
    expect(out2.enrichment?.message).toMatch(/many/i);
    expect(count).toBeLessThanOrEqual(3);
  });

  it('активная разметка страницы не исполняется и не попадает в поля как HTML/скрипт', async () => {
    const html = `<!doctype html><html><head>
      <title>Заголовок &amp; &lt;script&gt;alert(1)&lt;/script&gt;</title>
      <meta name="citation_title" content="Безопасное &amp; название">
      <meta name="citation_author" content="Иванов И.И.">
      <meta name="citation_author" content="Петров П.П.">
      <meta name="citation_journal_title" content="Журнал систем">
      <meta name="citation_publication_date" content="2024/05/01">
      <meta name="citation_volume" content="12">
      <meta name="citation_issue" content="3">
      <meta name="citation_firstpage" content="45">
      <meta name="citation_lastpage" content="67">
      <meta name="citation_doi" content="10.1000/page">
      <script>window.__pwned = 1; fetch('http://127.0.0.1/leak')</script>
      <script type="application/ld+json">{"@type":"ScholarlyArticle","name":"<img src=x onerror=alert(1)>","author":{"@type":"Person","name":"JSON Автор"},"datePublished":"2024-05-01"}</script>
      <style>body{background:url(http://127.0.0.1/x)}</style>
    </head><body onload="alert(1)"><img src=x onerror="window.__pwned=2"><iframe src="http://127.0.0.1/"></iframe></body></html>`;
    const fetchImpl = vi.fn(async () => htmlResponse(html)) as unknown as FetchLike;
    const out = await enrich(candidateFor('https://example.org/article'), undefined, { fetchImpl });
    expect(out.enrichment?.status).toBe('ok');
    expect(out.fields.title).toBe('Безопасное & название');
    expect(out.fields.authors).toEqual([
      { family: 'Иванов', given: 'И.И.' },
      { family: 'Петров', given: 'П.П.' },
    ]);
    expect(out.fields.containerTitle).toBe('Журнал систем');
    expect(out.fields.year).toBe('2024');
    expect(out.fields.date).toBe('2024-05-01');
    expect(out.fields.volume).toBe('12');
    expect(out.fields.issue).toBe('3');
    expect(out.fields.pages).toBe('45-67');
    expect(out.fields.doi).toBe('10.1000/page');
    expect(out.type).toBe('journalArticle');
    const serialized = JSON.stringify(out.fields);
    expect(serialized).not.toMatch(/<script/i);
    expect(serialized).not.toMatch(/onerror/i);
    expect(serialized).not.toMatch(/window\.__pwned/);
    expect(serialized).not.toMatch(/<img/i);
    expect((globalThis as { __pwned?: number }).__pwned).toBeUndefined();
    // Запрос только на указанный URL; рукопись/название не отправляются.
    const calls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(1);
    expect(String(calls[0][0])).toBe('https://example.org/article');
  });

  it('JSON-LD извлекается безопасно, если meta-тегов нет', async () => {
    const html = `<html><head><title>Fallback</title>
      <script type="application/ld+json">{
        "@context":"https://schema.org","@type":"ScholarlyArticle",
        "headline":"<b onmouseover=alert(1)>Статья из JSON-LD</b>",
        "author":[{"@type":"Person","givenName":"Мария","familyName":"Иванова"},{"@type":"Organization","name":"Институт"}],
        "datePublished":"2023-11-02",
        "isPartOf":{"@type":"Periodical","name":"Вестник","issn":"1234-5678"},
        "publisher":{"@type":"Organization","name":"Наука"},
        "volumeNumber":"7","issueNumber":"2","pageStart":"10","pageEnd":"20",
        "identifier":{"@type":"PropertyValue","propertyID":"DOI","value":"10.1000/ld"}
      }</script></head><body></body></html>`;
    const fetchImpl = vi.fn(async () => htmlResponse(html)) as unknown as FetchLike;
    const out = await enrich(candidateFor('https://example.org/ld'), undefined, { fetchImpl });
    expect(out.enrichment?.status).toBe('ok');
    expect(out.fields.title).toBe('Статья из JSON-LD');
    expect(out.fields.authors).toEqual([
      { family: 'Иванова', given: 'Мария' },
      { literal: 'Институт' },
    ]);
    expect(out.fields.date).toBe('2023-11-02');
    expect(out.fields.containerTitle).toBe('Вестник');
    expect(out.fields.publisher).toBe('Наука');
    expect(out.fields.volume).toBe('7');
    expect(out.fields.issue).toBe('2');
    expect(out.fields.pages).toBe('10-20');
    expect(out.fields.doi).toBe('10.1000/ld');
    expect(out.fields.url).toBe('https://example.org/ld');
    expect(JSON.stringify(out.fields)).not.toContain('onmouseover');
  });

  it('ограничивает размер ответа и различает HTTP-ошибки', async () => {
    const huge = vi.fn(async () => new Response('x'.repeat(5000), { status: 200, headers: { 'content-type': 'text/html' } })) as unknown as FetchLike;
    const out = await enrich(candidateFor('https://example.org/big'), undefined, { fetchImpl: huge, maxBytes: 100 });
    expect(out.enrichment?.status).toBe('too_large');

    const forbidden = vi.fn(async () => new Response('no', { status: 403 })) as unknown as FetchLike;
    const out2 = await enrich(candidateFor('https://example.org/private'), undefined, { fetchImpl: forbidden });
    expect(out2.enrichment?.status).toBe('forbidden');

    const serverErr = vi.fn(async () => new Response('err', { status: 500 })) as unknown as FetchLike;
    const out3 = await enrich(candidateFor('https://example.org/err'), undefined, { fetchImpl: serverErr });
    expect(out3.enrichment?.status).toBe('http_error');
  });
});

describe('Crossref, DataCite и arXiv: обогащение без замены введённых данных', () => {
  it('DOI: Crossref заполняет пустые поля, конфликт заглавия не перезаписывается', async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL) =>
      String(url).includes('api.crossref.org') ? jsonResponse(CROSSREF) : jsonResponse({}, 404),
    ) as unknown as FetchLike;
    const [base] = parseBatch('https://doi.org/10.1038/nature12373');
    const candidate: Candidate = {
      ...base,
      fields: { ...base.fields, title: 'Пользовательское название', doi: '10.1038/nature12373' },
    };
    const out = await enrich(candidate, undefined, { fetchImpl: fetchMock });
    expect(out.enrichment?.status).toBe('ok');
    expect(out.enrichment?.provider).toBe('crossref');
    expect(out.fields.title).toBe('Пользовательское название');
    expect(out.enrichment?.conflicts).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'title', proposed: 'Nanometre-scale thermometry in a living cell' })]),
    );
    expect(out.fields.authors).toHaveLength(2);
    expect(out.fields.containerTitle).toBe('Nature');
    expect(out.fields.volume).toBe('500');
    expect(out.fields.issue).toBe('7460');
    expect(out.fields.pages).toBe('54-58');
    expect(out.fields.year).toBe('2013');
    expect(out.fields.date).toBe('2013-08-01');
    expect(out.type).toBe('journalArticle');
    // проверяем, что запрос не содержит пользовательских данных
    const calledUrl = String((fetchMock as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]);
    expect(calledUrl).toContain('10.1038');
    expect(calledUrl).not.toContain(encodeURIComponent('Пользовательское'));
  });

  it('DOI: при 404 Crossref идёт DataCite; оба 404 — not_found; 403 — отказ доступа', async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL) =>
      String(url).includes('api.datacite.org') ? jsonResponse(DATACITE) : jsonResponse({}, 404),
    ) as unknown as FetchLike;
    const out = await enrich(parseBatch('https://doi.org/10.48550/arXiv.1706.03762')[0], undefined, { fetchImpl: fetchMock });
    expect(out.enrichment?.status).toBe('ok');
    expect(out.enrichment?.provider).toBe('datacite');
    expect(out.fields.title).toBe('Attention Is All You Need');
    expect(out.type).toBe('preprint');

    const notFoundMock = vi.fn(async () => jsonResponse({}, 404)) as unknown as FetchLike;
    const nf = await enrich(parseBatch('https://doi.org/10.1000/missing')[0], undefined, { fetchImpl: notFoundMock });
    expect(nf.enrichment?.status).toBe('not_found');

    const forbiddenMock = vi.fn(async () => jsonResponse({}, 403)) as unknown as FetchLike;
    const fb = await enrich(parseBatch('https://doi.org/10.1000/forbidden')[0], undefined, { fetchImpl: forbiddenMock });
    expect(fb.enrichment?.status).toBe('forbidden');
    expect((forbiddenMock as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
  });

  it('arXiv: прямой Atom-ответ разбирается, при CORS/сети используется DataCite', async () => {
    const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
      <entry><id>http://arxiv.org/abs/1706.03762v5</id>
      <title>Attention Is All You Need</title>
      <summary>Abstract text.</summary>
      <author><name>Ashish Vaswani</name></author>
      <author><name>Noam Shazeer</name></author>
      <published>2017-06-12T17:57:34Z</published>
      <arxiv:doi xmlns:arxiv="http://arxiv.org/schemas/atom">10.48550/arXiv.1706.03762</arxiv:doi>
      </entry></feed>`;
    const directMock = vi.fn(async () => new Response(atom, { status: 200, headers: { 'content-type': 'application/atom+xml' } })) as unknown as FetchLike;
    const out = await enrich(parseBatch('https://arxiv.org/abs/1706.03762')[0], undefined, { fetchImpl: directMock });
    expect(out.enrichment?.status).toBe('ok');
    expect(out.enrichment?.provider).toBe('arxiv');
    expect(out.fields.title).toBe('Attention Is All You Need');
    expect(out.fields.authors).toEqual([
      { family: 'Vaswani', given: 'Ashish' },
      { family: 'Shazeer', given: 'Noam' },
    ]);
    expect(out.fields.year).toBe('2017');
    expect(out.fields.date).toBe('2017-06-12');
    expect(out.fields.arxiv).toBe('1706.03762');
    expect(out.type).toBe('preprint');

    let calls = 0;
    const fallbackMock = vi.fn(async (url: RequestInfo | URL) => {
      calls += 1;
      if (String(url).includes('export.arxiv.org')) throw new TypeError('Failed to fetch');
      if (String(url).includes('api.datacite.org')) return jsonResponse(DATACITE);
      return jsonResponse({}, 404);
    }) as unknown as FetchLike;
    const fb = await enrich(parseBatch('https://arxiv.org/abs/1706.03762')[0], undefined, { fetchImpl: fallbackMock });
    expect(fb.enrichment?.status).toBe('ok');
    expect(fb.enrichment?.provider).toBe('datacite-arxiv');
    expect(fb.fields.title).toBe('Attention Is All You Need');
    expect(fb.fields.arxiv).toBe('1706.03762');
    expect(fb.type).toBe('preprint');
    expect(fb.warnings.some((w) => /DataCite/i.test(w))).toBe(true);
    expect(calls).toBe(2);
  });

  it('проверка онлайн возвращает тип результата и не бросает исключений', async () => {
    const mock = vi.fn(async () => jsonResponse(CROSSREF)) as unknown as FetchLike;
    const r = await checkOnline({ doi: '10.1038/nature12373' }, undefined, { fetchImpl: mock });
    expect(r.status).toBe('ok');
    const r2 = await checkOnline({ url: 'http://127.0.0.1/' }, undefined, { fetchImpl: mock });
    expect(r2.status).toBe('blocked');
    const r3 = await checkOnline({}, undefined, { fetchImpl: mock });
    expect(r3.status).toBe('invalid');
  });
});
