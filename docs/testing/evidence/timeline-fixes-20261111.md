# TIMELINE-FIXES-20261111 — история действий

Scope: все пять замечаний аудита `/app/timeline`, по поручению владельца11.11.
Canonical checkout, branch `codex/ui-testing-toolkit`, base
`1645163a754e075c384c304e4a2b846d8cca7d96`. Чужие STATUS/checkpoint и UI WIP
зафиксированы до изменений; не включаются в собственный продуктовый diff.

## Поведение

- Каталог ActivityEvents и известные generic model actions получили явные
  RU/KK/EN названия; dotted aliases читаются без миграции. Неизвестные типы
  сохраняют нейтральный fallback, сырой text не выводится.
- Детали читают сохранённые from/to и from_status/to_status, перенос времени,
  суммы из уже отфильтрованного API, сроки, активность и разрешённые названия
  изменённых полей. Произвольные fields/reason/source/token не показываются.
  Отсутствующее историческое значение не восстанавливается из текущего объекта.
- API list/retrieve добавляет read-only entity_name/entity_available/reference_names.
  Объекты выбираются пакетно через readable_queryset; имя услуги записи проверяет
  Business услуги. Этапы ограничены Business/pipeline сделки, имена ответственных —
  membership бизнеса либо его владелец. Текущие названия отделены от истории.
- Колонка показывает объект и отдельно клиента; задача без клиента имеет название.
  Ссылки требуют серверного entity_available и фронтенд-разрешения ресурса.
- Actor называется автором действия, а не исполнителем задачи.
- На телефоне компактные кнопки событий, поиск на доступную ширину, раскрываемые
  фильтры, закреплённая пагинация и одна прокрутка списка. Desktop сохраняет таблицу,
  категории, токены и inspector/drawer.

## Проверки

Команды из root через `.venv/Scripts/python.exe` и existing isolated_runtime;
одноразовые SQLite/loopback backend/Vite, synthetic accounts, внешняя сеть закрыта.

- `output/timeline-fixes-20261111/verify.py projection apps.activities.tests_timeline_workspace`:
  16 PASS/1 FAIL нового измерительного теста: холодный кэш сравнивался с прогретым
  (4 против1 SQL). Одинаковый прогрев исправил тест; продуктовый код не менялся.
- `.../verify.py projection-corrected apps.activities.tests_timeline_workspace`:
  17 PASS, system check и migration drift PASS.
- `.../verify.py references apps.activities.tests_timeline_workspace apps.core.tests_crm_projection_access apps.crm.tests_amount_projections`:
  62 PASS, system/drift PASS.
- `.../verify.py completion apps.activities.tests_timeline_workspace apps.activities.tests apps.activities.tests_note_read_scope apps.core.tests_crm_projection_access apps.core.tests_client_pii_projections apps.crm.tests_amount_projections`:
  113 PASS, system/drift PASS. Проверены роли/OWN/TEAM, foreign Business/object,
  отключённые capabilities, клиентские проекции, суммы, foreign user/stage/service.
- `node --test frontend/scripts/tests/timeline-presentation.test.mjs`:9 PASS.
  Каталог проверяется по исходной taxonomy для всех языков; aliases, статус/время,
  неизвестные поля, недоступный объект и отсутствие вымышленных значений покрыты.
- `npm run build` (frontend): i18n7105 keys, TypeScript, app/widget builds PASS.
  Повторён после последней правки отображения; `npm run check:bundle` PASS.
  Vite сохраняет advisory о двух RU/KK chunks >500kB; app-shell в бюджете400kB.

Browser: Chrome, отдельный fixture runtime из `output/timeline-fixes-20261111/runtime.py`.
RU desktop1536/mobile390, KK320, EN1024/1440/1536/390: список/детали, no_show,
перенос с timezone, этап сделки, назначение, переход к реальной task card,
категория, пустой поиск/сброс, обе страницы пагинации, Enter в inspector,
Escape/возврат фокуса. На1024×768 также нет внешней/горизонтальной прокрутки.
На390×844 и320×740 document равен viewport: внешней/горизонтальной прокрутки нет.
Пользовательские названия сохраняют язык исходных данных.
Контролируемая блокировка activity-events запросов только тестовой вкладки:
No connection; после снятия блокировки Retry восстановил28 результатов.
Неверный KK selector в ручной проверке исправлен по видимой подписи; это ошибка
проверки, не продукта. Скриншоты и исходные журналы находятся в task output.
Прямой переход оператора на timeline показывает отказ роли analytics, без данных.

## Границы

Нет миграций, domain writes, новых прав, notifications/BusinessEvent/AI/provider
действий. Рабочая БД не менялась; locale/fixture менялись только в одноразовой среде.
Full E2E/release gate и deployment вне scope. Выходящий диапазон содержит25 чужих
локальных коммитов: отправка этого диапазона не разрешена данным поручением.
Финальные build/browser проверки PASS. Scoped code/local-evidence остатка нет.
Публикация заблокирована чужим выходящим диапазоном; push/newCI/deployment не было.
Точный собственный коммит фиксируется в checkpoint после commit.

<a id="layout-refinement"></a>

## Layout refinement — TIMELINE-LAYOUT-20261111

User-requested refinement of timeline width/height and single date control complete.
Base2e555385; canonical root/current codex/ui-testing-toolkit retained. Foreign starting
STATUS/PRIMARY/leads-header/TaskFormModal changes preserved; explicit own paths only.
Clients workspace and timeline both x88/width1328 at1440; desktop top/bottom gaps16px,
page scrollHeight900 at viewport900. Mobile390x844 no document overflow;320 calendar
uses its existing internal scroll to keep controls reachable. Common DatePickerPanel
retained, no new picker; range atomic URL updates/page reset, apply/cancel/clear and
Enter/Escape/focus verified. RU/KK/EN actual browser inspected; desktop controls one row.
Commands: .venv/Scripts/python.exe output/timeline-layout-20261111/runtime.py (isolated
synthetic SQLite/API/Vite), build.py (node --test scripts/tests/timeline-presentation.test.mjs:
9PASS; npm run build: types/i18n/app/widget PASS; npm run check:bundle PASS).
Final checks repeated after viewport spacing corrections; earlier successful builds
are not claimed as proof for later changes. Final logs in output folder. Browser used
Chrome on isolated54402/54401. Working DB/dev services untouched. Test runtime stopped.
No backend contract/schema/permission/notification/BusinessEvent/AI/provider changes;
prior113 backend PASS remains unchanged-input evidence, no redundant full gate.
Frontend contract and existing evidence updated; roadmap/passport/README/other contracts
need no change: this is layout/filter presentation only, no changed business behavior.
No scoped code/local-evidence remainder. Publication blocked by26foreign outgoing
commits at task base; no permission to publish that range. Own local commit only,
no push/newCI/deployment. Screenshots and initial diff: output/timeline-layout-20261111.

<a id="toolbar-pagination"></a>

## TIMELINE-PAGINATION-20261111

Owner requested global-header search width and right-side toolbar pagination to reclaim
list height; implemented using existing width token, CrmPagination and URL callbacks.
Canonical checkout/current branch, base ee4ff50f; starting foreign WIP retained.
No shared component/API/backend/schema/permission/notification/BusinessEvent/AI changes.
Read-only pagination totals remain accessible through named group/live range; compact
count visible on wide desktop, arrows retain labels. Mobile controls wrap in toolbar.
Browser Chrome isolated API/Vite50061/50062:1440 search outer widths480/480, toolbar
68.8px and no lower footer;320/390/1024 no document overflow. Next/back including Enter,
20→10 size, page2→search→page1, filtered24count and reset→29count PASS. Test session
expired once; re-login recovered. Browser selector timeouts retained, not product failures.
Initial overly broad button CSS hid size label; corrected to direct navigation buttons,
rechecked actual size selector/value and desktop/mobile screenshots before completion.
Commands: .venv/Scripts/python.exe output/timeline-pagination-20261111/runtime.py;
.venv/Scripts/python.exe output/timeline-pagination-20261111/build.py. Node presentation9,
final npm run build (i18n7106/types/app/widget) and npm run check:bundle logs retained.
No backend/full-project/new E2E tests for layout; existing domain behavior unchanged.
Frontend contract and existing evidence updated; roadmap/passport/README and other
contracts need no change: no changed data/domain/setup/release acceptance. Skills:
existing Taste/AntiSlop direction retained; React review hooks/types/labels/reuse PASS.
Task runtimes stopped; normal dev and workingDB untouched. No scoped code/evidence
remainder. Own local commit only; foreign outgoing prevents own-only push/newCI/deploy.
Screenshots/starting snapshot/logs: output/timeline-pagination-20261111.

<a id="flat-pagination"></a>

## TIMELINE-FLAT-PAGINATION-20261111

Owner approved second flat prototype and requested timeline implementation, preserved
search width and desktop/mobile verification. Local TimelinePagination reuses tokens,
i18n, lucide and native select; no shared CrmPagination changes. No panel/page badge.
Always-visible range and labeled arrows; pending/error fieldset remains disabled;
zero data0–0 and boundary arrows correct. Size changes preserve first visible position
through atomic URL page/page_size update; regular filtering still resets page1.
Canonical checkout/current branch; starting841e8bfa, foreign commit9d9b7a0d arrived
without changing task paths. Foreign AI/source/docs WIP retained; own-only staging.
Chrome real isolated API57785/Vite57786:1440 global/local search480px each; mobile390/320
no document overflow,44px arrow targets; RU first20→last21–29, next disabled, size10
retains21–29/page3; Enter back, missing-search0–0/both arrows disabled, resetPASS.
KK320 range words wrap while numeric interval stays intact (word joiners); screenshot
and DOM checks PASS. EN translation checked statically/i18n, not new EN browser run.
Commands: .venv/Scripts/python.exe output/timeline-flat-pagination-20261111/runtime.py;
.venv/Scripts/python.exe output/timeline-flat-pagination-20261111/build.py (Node presentation9,
npm run build:types/i18n/app/widget PASS; npm run check:bundle PASS). Final build repeated
after numeric-range wrap correction. Browser selector timeout during account language
selection recovered after fresh state; no assertion was weakened. Logs/screenshots in output.
No backend/API/schema/permission/notification/BusinessEvent/AI/provider changes; no workingDB
mutation. No full/backend gate for this local component. Test runtimes stopped.
Frontend contract/existing evidence updated; roadmap/passport/README/other contracts unchanged:
no domain/setup/roadmap impact. React/Taste/AntiSlop review scoped to accepted component.
No scoped code/local-verification remainder. Fetch0remote-only/29outgoing at9d9b7a0d;
foreign range not authorized to publish. Own local commit only; no push/newCI/deployment.

## История записи без услуги — 11.12.2026

Закрытая проверка TIMELINE-FIXES ранее покрывала список, раскрытие и область доступа.
Новый сценарий из аудита показал 503 в браузере и 500 от `GET /api/activity-events/`.
В рабочей PostgreSQL у записи №648 поле `service_id` пустое. При чтении истории
проекция пыталась получить `business_id` отсутствующей услуги.

Срез `3d0752a2` с правкой в текущей ветке `codex/patients-list-reference`.
Проекция оставляет доступную запись в результате, сохраняя пустое название услуги
и проверку принадлежности услуги бизнесу. Штатная подпись интерфейса использует
тип объекта и номер. События и права не менялись. Миграции, провайдеры, отправки,
фоновые команды и продуктовые данные не затронуты.

В локальной PostgreSQL в `SET TRANSACTION READ ONLY` вызов списка и деталей через
`APIRequestFactory` от владельца вернул HTTP 200. В выдаче оба события записи,
98 остальных строк на первой странице и 736 событий всего. Vite на 5173 отдавал
страницу, Chrome направил на обычный вход. Авторизованная браузерная проверка
на основном стенде требует действующей сессии. Продакшен вне задачи.

Проверки в `scripts.codex_verify.isolated_runtime`: `manage.py check` и
`manage.py makemigrations --check --dry-run` прошли. Новый тест списка и деталей
прошёл. Полный `manage.py test apps.activities -v 1` выполнил 64 теста с 20
неудачными проверками и 4 ошибками. При сравнении в одноразовой SQLite со схемой
из моделей оба прогона дали те же 24 проблемных проверки. Подстановка проекции
из HEAD добавила единственный отказ, новый тест с HTTP 500 вместо HTTP 200.
На исправленной проекции новых отказов не появилось. CI и публикация не запускались.
