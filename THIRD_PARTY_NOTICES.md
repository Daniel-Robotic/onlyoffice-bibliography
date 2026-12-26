# Сторонние компоненты и лицензии

Плагин распространяется как автономный пакет. Ниже перечислены сторонние компоненты, входящие в
поставляемый `.plugin` или в исходники, с указанием авторства, лицензий и источников. Полные
тексты лицензий находятся в соответствующих пакетах/репозиториях и в файлах CSL/локалей.

## Собственный код

Лицензия собственного кода плагина **не выбрана** и должна быть согласована владельцем до
публикации. В `package.json` указано `"private": true`; репозиторий не опубликован. Ничто в этом
файле не предоставляет прав на собственный код сверх того, что согласовано владельцем.

## Компоненты, входящие в собранный плагин

| Компонент | Версия | Лицензия | Авторство / источник | Примечание |
| --- | --- | --- | --- | --- |
| `citeproc` (citeproc-js) | 2.5.0 | CPAL-1.0 OR AGPL-1.0 (по выбору) | Copyright (c) 2009–2019 Frank Bennett; <https://github.com/Juris-M/citeproc-js> | Процессор CSL, включается в `assets/bibliography.js` |
| `@xmldom/xmldom` | 0.9.12 | MIT | Copyright 2019–present Christopher J. Brody and contributors; Copyright 2012–2017 @jindw and contributors; <https://github.com/xmldom/xmldom> | XML-разбор CSL/локалей/состояния |
| `vendor/onlyoffice/plugins.js` | из ONLYOFFICE Desktop Editors 10.0.5 | AGPL-3.0 с поправкой Section 7(a) (исключение гарантии несоответствия третьим правам), см. заголовок файла | Copyright Ascensio System SIA; <https://github.com/ONLYOFFICE/onlyoffice-desktopeditors> | Локальная копия SDK для запуска панели без сети; файл не изменялся |
| CSL-стили (7 файлов) | см. [docs/styles.md](docs/styles.md) | CC BY-SA 3.0 | Roman Raspopov, Рычков В.А., bibliostyle.ru; Michael Berkowitz, Julian Onions, Andrew Dunning, Patrick O'Brien, Richard Karnesky, Sebastian Karcher, Jens Allmer, Ivan Bushmarinov и соавторы CSL | Файлы не изменялись; ссылки на источники — в `<info>` каждого файла |
| CSL-локали `locales-ru-RU.xml`, `locales-en-US.xml` | 2026-01-10 | CC BY-SA 3.0 | Alexei Kouprianov; Andrew Dunning, Sebastian Karcher, Rintze M. Zelle и соавторы CSL; <https://github.com/citation-style-language/locales> | Файлы не изменялись |

### Условия CSL (CC BY-SA 3.0)

CSL-стили и локали распространяются по Creative Commons Attribution-ShareAlike 3.0 Unported
(<https://creativecommons.org/licenses/by-sa/3.0/>). При распространении пакета сохраняйте
указание авторства, ссылки на источники и текст лицензии. Если вы изменяете CSL-файл или создаёте
на его основе производный CSL-файл, такой файл должен распространяться на условиях CC BY-SA 3.0
(share-alike). Профили плагина (`Profile` в JSON) — производные настройки, содержащие исходный
CSL отдельным полем `originalCsl` (исходный файл сохраняется без изменений); при распространении
изменённых CSL-файлов соблюдайте те же условия. Файлы в этом репозитории не изменялись.

### citeproc

`citeproc` распространяется по двойной лицензии CPAL-1.0 OR AGPL-1.0. Плагин использует citeproc
как библиотеку; при распространении собранного пакета и/или исходников необходимо соблюдать
условия выбранной лицензии (включая требования об исходном коде для AGPL/CPAL и уведомлениях).
Полный текст — в `node_modules/citeproc/LICENSE` и в репозитории citeproc-js.

### ONLYOFFICE plugins.js

Файл `plugin/public/vendor/onlyoffice/plugins.js` — локальная копия клиентского SDK ONLYOFFICE
(заголовок содержит (c) Copyright Ascensio System SIA 2010 и текст AGPL-3.0 с поправкой 7(a)).
Он включён, чтобы панель загружалась без внешних запросов. При распространении пакета учитывайте
AGPL-3.0 и условия ONLYOFFICE для SDK/плагинов.

## Инструменты сборки и тестирования (не входят в `.plugin`)

| Компонент | Версия | Лицензия |
| --- | --- | --- |
| TypeScript | 7.1.2 | Apache-2.0 |
| Vite | 8.4.6 | MIT |
| Vitest | 5.1.2 | MIT |
| jsdom | 31.3.0 | MIT |
| @types/node | 24.19.5 | MIT |

Исходный код этих инструментов в пакет не включается; они используются только для разработки,
сборки и тестов.

## Проверка перед публикацией

Перед публикацией исходников и/или `.plugin` владельцу необходимо:

1. выбрать лицензию собственного кода и добавить файл `LICENSE`;
2. проверить, что выбранный вариант лицензирования совместим с AGPL/CPAL для citeproc и AGPL
   для `plugins.js`, а также с CC BY-SA 3.0 для CSL; при необходимости заменить citeproc на
   совместимый процессор или получить отдельное разрешение;
3. сохранить этот файл и атрибуцию CSL в составе пакета/репозитория.
