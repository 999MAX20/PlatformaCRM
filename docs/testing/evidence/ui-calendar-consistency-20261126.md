# UI calendar consistency — 26 November 2026

## Scope and ownership

Owner requested a CRM-wide component consistency audit, completion of its browser
matrix, then calendar fixes. On continuation the owner accepted coverage under the
available specialist session with unavailable roles explicitly excluded. This is
local UI acceptance, not full CRM, backend authorization or release certification.

Canonical root: `C:/Users/user/Desktop/PlatformaCRM`; branch
`codex/ui-testing-toolkit`; continuation base `127e5779e3d90c9e82ed7e2139e5ccb458665ebf`.
The checkout contains extensive unrelated WIP. In particular ToothChart,
PatientIdentityForm, frontend contract and STATUS were dirty before these edits.
No database migration, seed, provider call, message sending, CI or deployment.

Existing audit and detailed route/source inventory remain in the task's local
artifact directory, `C:/Users/user/.codex/visualizations/2026/11/26/01a2188a-47cf-7dc1-b566-51d1d0a57986/`:
`ui-consistency-audit.md`, `ui-route-coverage.md`, `ui-audit-inventory.json`, and
`browser-matrix-progress.json`, `browser-matrix.md` and
`calendar-fix-checkpoint.json`. The refreshed static inventory covers114 route
declarations and51 page modules; redirects/aliases are not separate screens.

## Minimal calendar delta

Prior source audit → browser reproductions → four scoped changes:

- CAL-01: ToothChart formerly passed the selected historical day as `today`.
  Opening history now captures the actual local current day separately. Existing
  snapshot timezone semantics, draft time and apply behavior are preserved.
- CAL-02: Operations disabled apply for an excessive span without an explanation.
  Its existing limit remains365 elapsed days, or366 dates inclusive, matching
  `apps/core/platform_worklists.py`. The panel now shows the existing localized
  period-limit message. Analytics limits are unchanged.
- CAL-03: blank birth dates offered only current year ±5. Shared Input/CalendarInput
  now accept `calendarPurpose="birth-date"`; registration/identity opt in to120
  past years through the current year. This is navigation, not an age restriction.
  Explicit min/max and selected/visible years outside the window remain supported.
- CAL-04: ClinicalHistoryFilters applied reversed bounds. It now associates the
  localized error with the end field, supplies reciprocal min/max, disables apply
  and guards submit. Same-day and open intervals remain allowed.

No duplicate calendar engine, new dependencies, CSS redesign or API changes.
Skills applied: zani-review-frontend, zani-run-verification, antislop-human and
React Best Practices. Checks focus on meaningful errors, preserved values,
keyboard/focus, shared consumers and existing semantic styles. No contrast or
screen-reader certification is claimed.

## Verification

- `npm run build` from frontend: PASS, including i18n8619 keys/RU/KK/EN, TypeScript,
  app and widget builds. Log: `output/calendar-consistency-build-20261126.log`.
  Existing bundle-size warning remains; this is not the full bundle-budget gate.
- Seven assertions executed against transpiled real `calendarYears`: PASS for
  ordinary11-year range, birth navigation,1980, selected1880 and min/max precedence.
- `git diff --check` on changed product paths: PASS. Foreign diffs were not staged.
- Existing calendar-controls fixture crashes because CalendarPicker now requires
  AuthProvider. A separate synthetic fixture was added at
  `frontend/e2e/fixtures/calendar-consistency.html`/`.tsx`; original fixture untouched.
  Own Vite runs from canonical frontend on5189, separate from working5173.
- Before CAL-04, applying26Nov→25Nov invoked the callback. After: visible linked
  error, disabled apply, earlier dates disabled in the end calendar. Selecting26Nov
  clears the error and applies; reset allows the empty interval. Browser PASS.
- CAL-02 synthetic invalid span: disabled apply plus visible explanation in RU,
  KK and EN; cancellation/Escape return focus. Platform page itself is unavailable
  to the current role and redirects to the merchant dashboard.
- CAL-03: browser selected1980 from the expanded year menu and committed1980-11-01
  with focus return. Ordinary date year options still obey explicit min.
- Shared date-time consumer: selecting another day leaves the committed value
  unchanged until apply; cancel preserves it, apply commits date plus time and
  returns focus. Browser PASS on the synthetic fixture.
- CAL-01: on the real synthetic patient medical-record page, selected24Nov while
  `aria-current` remained26Nov. Both markers visually inspected; draft cancelled.
- Desktop and390/320 screenshots inspected. Error text wraps, mobile period panel
  fits390, narrow form scrolls vertically; no horizontal overflow measured at390.
  Saved proof: local artifact `calendar-limit-mobile.jpg`, reopened and inspected.
  The real history calendar was inspected in the tool's full screenshot; an invalid
  later crop was discarded. No real patient data is used in the displayed proof.

## Browser boundary and remaining work

Working API initially timed out; it recovered without our process restart or DB
changes. Profile local, canonical root and PostgreSQL55432 were verified read-only;
both8000/ready and5173/ready returned200. Later session recovery failed again and
the owner signed back in. Browser selector/CDP timeouts also occurred; unsuccessful
transitions are retained as attempts, not passes, in the local matrix.

Observed loaded surfaces include appointments/list calendar, dashboard, analytics,
timeline, tasks, services/staff/resources/branches/working-hours, twelve settings
sections, AI-agent empty state, support empty state, client list and synthetic
client overview/medical/visits/payments/data/documents, appointment detail,
057 preview, voice history, import, payments, bots, automations and notifications.
Presence/read inspection does not certify every action or every UI state.

057 preview retains its prior separate proposal: one period control and central
result. This task did not replace that page or implement the proposal. Its real
loading/invalid/empty/data/recovery paths were previously inspected at1440,390,320.

The matrix register now assigns a status to all51 page modules;33 were opened in
the browser. Further loaded surfaces include account, voice settings, pricing,
company, legacy leads/deals, task detail, public documents, not-found and assistant
queue. Reception is denied by the role; participation notifications lack their
required notification context. Appointment detail was rechecked fully loaded.

Remaining evidence: tablet and broader localized/role journeys; authenticated platform
operations and editable patient-registration/identity flows; safe isolated error
injection. Inbox auto-selects conversations, so read-only audit must not silently
mark messages read. Empty bots/support/AI-agent lists provide no safe detail entity.
Auth/invitation/reset/provider callback flows require their specific contexts.
Do not call the whole browser matrix or all-calendar acceptance complete.

Publication is blocked: CAL-01 attaches to existing uncommitted history controls
absent from HEAD, and PatientIdentityForm contains unrelated WIP. Staging whole
files would publish others' work. No commit/push is claimed; preserve the small
local calendar delta until it can be isolated against an accepted base.

## Approved prototype implementation (26 November 2026, in progress)

Prior four fixes and reviewed prototype → explicit owner approval and project-wide implementation request → update shared date/range/datetime layers and remaining consumers, preserving calendar limits and existing forms.
Mode: implementation; gap: code. Root/branch unchanged; starting HEAD 0ad21af5433193d0b01e04635bb47c5b7cdc126c. Extensive foreign WIP remains; no blanket staging.
Approved: context-selected variants, numeric keyboard masks DD.MM.YYYY / DD.MM.YYYY HH:mm, compact 176/272/228px triggers, month128/year88px and centered remaining-space chevrons, no quick presets or duplicate period summaries. Existing clear, invalid-range, time-slot and timezone semantics stay intact.
Skills: zani-review-frontend, antislop (during), human/layout/UI modules; preserve approved neutral emerald tokens, keyboard/focus and retained draft, readable RU/KK/EN at320px. No new design direction or dependency.
Risk: shared form contract; preserve canonical ISO values, native validity and controlled/uncontrolled registrations. Focused parsing/masking regression tests; representative form, range and datetime browser flows; final frontend build/types/i18n and scoped diff hygiene. No API, permissions, notification, BusinessEvent, AI, DB or deployment changes.

### Implementation and acceptance snapshot

Implemented shared CalendarInput masked text editing with canonical native ISO input,
controlled callbacks, register/reset synchronization, date validity and existing min/max/step.
CalendarInput/DateRangePicker provide compact contextual widths; shared month/year menu
uses128/88px with chevron centered in remaining space, today underline and no quick presets.
Updated record, analytics, platform operations, timeline, voice and patient-visit triggers.
Date-only pairs in clinical history, registry,057, AI history and agent analytics now use
one period picker. Existing open-ended clinical/registry filters explicitly retain that
capability; ordinary ranges still require both bounds. Scheduling grids and slot/business
timezone logic are not date-picker alternatives and remain unchanged.

Source inventory: output/calendar-approved-consumers.json records42 static/dynamic Input
calendar-type declarations after migration, no raw native date/datetime declarations on
pages. This is caller coverage, not42 independently verified user journeys.

Verification:
- node --test scripts/tests/calendar-text.test.mjs scripts/tests/calendar-years.test.mjs
  scripts/tests/calendar-period.test.mjs:13 PASS. Typing/paste/caret, impossible dates,
  leap day, clock validity, ISO semantics and existing year/period regressions.
- npm run build: completed app/widget build, TypeScript and i18n8621 RU/KK/EN keys;
  output/calendar-approved-build-20261126.log (final rerun after sync/bounds refinements, exit0).
- CUA real synthetic appointments page5173: loaded data, compact period, open calendar,
  month menu and nested Escape; desktop and320px screenshots inspected. No DB writes.
- CUA synthetic shared-component fixture5189: controlled datetime ISO output, registered
  reset1980-03-15 and successful submit, invalid31.02.2026 blocked then valid recovery,
  partial period disables Apply and complete24–26 applies atomically with focus return.
  Datetime change24Nov: Cancel preserved26Nov12:00; Apply emitted2026-11-24T12:00.
  Retain-nonempty consumer reproduced rejected partial typing; native canonical input is
  now uncontrolled with explicit prop synchronization: partial12 remains editable,
  completion12122002 commits2002-12-12; registered reset retested after fix.
- RU real desktop/mobile and KK/EN fixture labels inspected. The artifact named
  calendar-implemented-en-mobile.jpg actually captured desktop: it is NOT mobile proof.
  Mobile proof is calendar-implemented-mobile.jpg from the real records page.
- Evidence images in the task artifact directory: calendar-implemented-records.jpg,
  calendar-implemented-mobile.jpg. No claim of all-role/all-state/full-E2E certification.

UI acceptance: approved direction/tokens retained, purposeful controls only, visible focus,
menu Escape and focus return checked, input and range recovery checked, responsive320px
record picker checked. Date navigation has no loading/network state of its own; data pages
retain their existing API states. Broader consumer-specific role and business flows remain
bounded by the prior available-role audit; no backend/CI/deployment acceptance claimed.

Publication still blocked by mixed/uncommitted upstream UI: Form057Preview,
PatientDocumentRegistry and PatientVisits are pre-existing untracked feature files;
ToothChart history and PatientIdentityForm also depend on foreign WIP. Publishing those
whole files would include work outside this task. Changes remain local, not committed or
pushed. No new owner decision about calendar design is required.

### Follow-up: read retries and form 057

Audit finding → owner approved retry fixes and removal of the 057 scope notice. Reuse ErrorState and Button. Keep disabled/busy through settlement and preserve error recovery. Verify double clicks and recovery with delayed responses in Chrome, plus the frontend build. No API or permission changes.

Chrome, real Form057Preview with a controlled mock transport: double click Calculate visits sent request 1 and disabled Calculate until response. A retryable 503 exposed ErrorState Retry. Double click Retry sent request 2 and the initial-result area switched to LoadingState with Calculate disabled. A second 503 restored Retry. Double click Retry sent request 3; HTTP 200 restored Calculate and rendered the table. The removed scope notice was absent. Loading screenshot inspected in Chrome. No working data used.

The shared fallback now accepts caller busy state and awaits the returned query Promise. Both document registry readers also forward their Promise. Frontend build (typecheck, i18n, app/widget) passed, log output/form057-retry-build.log. Publication remains blocked by pre-existing mixed work in tracked files and untracked Form057Preview/PatientDocumentRegistry feature files. No commit or push.

### CRM cursor follow-up

Local calendar cursor fix previously passed. The whole-CRM audit found default cursors on enabled buttons and disabled buttons skipped by hit testing. Owner approved base CSS and native Button/Switch changes. Anti Slop requirements: pointer for actions, not-allowed for disabled controls, preserve text and drag, verify hit targets. Check Chrome records/patients and frontend build.

Result at source base 2c15f948: low-specificity cursor rules in styles.css and native disabled hit testing restored for Button/Switch. Existing text/drag utilities retain precedence. npm --prefix frontend run build exited 0 (output/crm-cursor-build.log); scoped git diff --check passed.

Chrome, Specialist, RU desktop: loaded Patients list showed 24 enabled buttons and 14 links with pointer, and 2 text inputs with text. Appointments header showed 3 enabled buttons and 14 links with pointer, and a text search field with text. Main list initially showed loading with a connection warning, and retry navigation redirected to sign-in. No disabled sample was available in either measured view. Full Appointments list, disabled hit test and drag verification remain open. No screenshots claimed. No commit/push: browser acceptance incomplete and outgoing range contains existing unrelated commits.

### Design-system follow-up

Prior 057 retry and calendar checks retained. Owner approved the remaining audit findings. Reuse ErrorState, Tabs, existing date formatting and design tokens. Keep read retries locked through settlement, preserve keyboard focus and use non-overlapping touch targets. Gate: focused delayed retry/keyboard/browser checks, mobile screenshot inspection, frontend build and scoped diff review; no API or permission changes.

Implemented locally at b98a5a61: common ErrorState forwards busy state, migrated simple read retries across representative CRM sections, and repaired PlanHistory's missing error input. SearchableSelect supports arrow navigation, active option announcement, Enter and focus return, including the empty choice. TaskInspector now uses the shared Tabs. Switch and search clear button have 44px coarse-pointer targets. Form057 formats table and period dates using the active locale and UTC for date-only values, with table typography 13/20.

Chromium fixtures: 2 PASS (delayed read double click/rejection/recovery, search keyboard and disabled switch at 320px), 1 PASS (057 submit and localized date with original ISO datetime attribute). Mobile screenshot inspected. Chrome extension inventory showed no CRM tab; authenticated Records list, drag and real TaskInspector acceptance remain open. Audit-wide typography and remaining custom retry actions are open. Publication blocked by existing unrelated outgoing commits and mixed UI work.
Final frontend build passed (TypeScript, RU/KK/EN i18n, app and widget). Scoped git diff --check passed. Logs: output/design-system-followup-build.log, output/design-system-browser.log, output/design-system-057-browser.log.

### Illustrated error screens in CRM

Owner approved moving the three illustrated scenes from the local prototype into CRM. Route lookup and section permission denial use shared page scenes. Records and Calendar use the service scene for blocking read failures, while auxiliary errors keep their inline presentation. Retrying uses the existing React Query reads with concurrent clicks suppressed. The last error stays visible until the request settles, including when React Query clears its error on a new attempt. Route crashes retain document reload recovery. No write, access, authentication or database behavior changed.

Scope expanded on owner feedback: the shared route boundary applies to CRM routes generally; explicit primary-query consumers now include Records, Calendar, Clients, Leads, Deals, Tasks, Analytics, Payments, Services, Resources, Company and Branches. Other local handlers only escalate when a primary read is wired to the section contract. Browser gate (alerts Chromium): 5 PASS, covering actual unmatched route, route reload and home navigation, held 503 request with one call per double click, 403 without retry, and recovery through both records and shared section read integration. Desktop 404 and 360px 403/503 screenshots inspected. Synthetic HTTP responses, no working DB changes. Publication remains blocked by mixed WIP and unrelated outgoing commits.

### Remaining primary-read consumers

Reviewed merchant and platform route declarations and the primary reads in their workspaces. Connected dashboard queues, inbox, timeline, notifications, bots and bot details, voice history, AI agents, automations, management, work schedules, integrations, selected import draft, pricing, billing, visit plans, legacy lead/deal routes, client and appointment detail, expanded task detail, patient registry, reception and assistant queues, participation notifications, support list/detail/incident, platform overview/businesses/detail, operations worklist and infrastructure. Background refresh with usable data, subpanels, account widgets, pagination and mutations retain their local recovery paths. The section contract uses the original read promises and retries failed group members without sending a new request for successful members. Existing security-context distinctions remain.

Chromium targeted suite 4 PASS (records and shared single-query 403/503, actual platform-merchants page with intercepted 503→503→200, grouped query retry with successful read left alone). The platform loading screenshot was captured and inspected. Acceptance used synthetic HTTP with the real frontend components; no live or all-role acceptance. Publication remains blocked by pre-existing unrelated outgoing commits and mixed worktree changes.
Final npm --prefix frontend run build and scoped diff check passed. Logs: output/crm-error-pages-complete-build.log and output/crm-error-pages-remaining-verified.log.

### Reception workspace reference

Implemented the owner-approved desktop/mobile workspace in the existing route. Real reception queue, branch/status scope and existing booking/link/contact/handover paths stay backed by the approved API. Daily appointments use the existing scoped records API, and create opens the standard appointment flow when permitted. Queue text search is local to loaded results. The first sidebar and mobile item is Reception, and /app opens Reception for users whose reception-specific access probe succeeds. Existing ACLs, mutation contracts and databases are unchanged.

Local acceptance: npm --prefix frontend run build PASS (TypeScript, app/widget, 8651 RU/KK/EN keys). Playwright alerts Chromium reception landing scenario PASS, using the actual CRM routes with intercepted API responses. Checked positive/negative reception access, default landing, desktop and mobile navigation, inspector focus, real queue/read endpoint calls and branch/day query, 360px width. Screenshots reviewed. Live booking and working database were not exercised in this pass. Existing unrelated outgoing commits and mixed source changes block publication. Logs: output/reception-reference-delivery-build.log, output/reception-reference-delivery-browser.log.

### Затемнение окон и правые панели

Лёгкий фон приглашения сотрудника → аудит общих и локальных подложек → один стиль затемнения 25% для модальных поверхностей CRM. Проверка учитывает читаемость фона и возврат фокуса. Геометрия, формы и обработчики действий вне изменений.

Правые выезжающие панели: карточка лида из списка и рабочего пространства, карточка сделки, редактирование сотрудника в общем режиме (стоматологический режим использует Dialog), создание и редактирование быстрого ответа и пользовательского поля, выбранный день и действия по записи в календаре, компактная карта зуба, детали диалога и события ленты на узком экране. Также найдены общая панель фильтров хедера и предпросмотр агента. Встроенные правые инспекторы: задачи, детали лида, десктопные детали диалога и события ленты. Карточки клиента и приёма из CrmEntityDrawer идут на отдельные маршруты.

Chrome, локальный стенд с тестовой сессией: реальные компоненты Dialog, Drawer и фильтры Header открыты, снимки каждого режима визуально проверены, фон читаем, Escape и возврат фокуса подтверждены для Dialog и Drawer. Отдельного прохода по всем живым страницам и мобильным веткам не было. Обычные поверхности навигации, входа и внешний виджет вне сценария затемнения страницы. npm --prefix frontend run build PASS (TypeScript, приложение и виджет, i18n 8650 ключей), output/overlay-no-blur-build.log. Смешанное рабочее дерево и несогласованный исходящий диапазон блокируют публикацию.

### Модальные окна календаря и карты зубов

Точечная замена выезжающих поверхностей на общие Dialog/Modal. Дата,
филиал, список и детали записи остались в окне выбранного дня. Модалка зуба
использует единую форму, историю, план и файлы. Меню состояния переехало в слой
модалки. Встроенная форма краткого осмотра сохранена. API и права прежние.

Chromium 1440 и 390, реальные компоненты с тестовыми ответами API:
переключение дня и зуба, выбор состояния, продолжение работы с черновиком после
предупреждения, выход без сохранения, Escape и возврат фокуса, отсутствие
горизонтального переполнения. Просмотрены снимки `output/day-modal-*.png` и
`output/tooth-modal-*.png`. Лог `output/calendar-tooth-modal-editor-smoke.log`.
В изолированном E2E сценарий карты зубов остановился на запуске сервера
(таймаут 180 секунд). После увеличения таймаута календарный E2E дошёл до страницы,
где прежнее ожидание отсутствия `calendar-period-picker` остановило сценарий
до открытия диалога. Серверное сохранение зуба этой проверкой не подтверждено.

### Белая модалка выбранного дня

Поверхность окна сведена к белому токену, филиал и счётчики получили основной
цвет текста и полужирное начертание. Пустое состояние показывает сообщение и
действие создания по правам; полезный выбор филиала сохранён. Если на день
есть задачи, они остаются видимыми. Для текстового действия «Открыть график»
добавлена стрелка; правило навигации закреплено во frontend-контракте.

Локальный Chromium с тестовыми ответами API, 1440 и 390: подтверждены белый
фон, пустой день со скрытым графиком, день с задачей и стрелкой у ссылки,
срабатывание действия создания и отсутствие кнопки без права. Снимки
`output/calendar-white-{empty,tasks}-*.png` просмотрены; лог
`output/calendar-day-white-browser.log`. Обычная сборка остановилась на чужих
незавершённых ключах приглашений (`settings.redesign.inviteTemplates`,
`settings.redesign.noInviteTemplate`), лог `output/calendar-day-white-build.log`.
Отдельный `tsc -b` прошёл. Публикация отложена до прохождения общей сборки.

### Белые поверхности и начальная загрузка CRM

Общий фон рабочей области и тело стандартных диалогов используют белую
поверхность. У загрузки больше нет собственной заливки. Общий индикатор страницы
показывает анимированный каркас, статичный при `prefers-reduced-motion`.
Поведение `PageLoadingBoundary` и локальные индикаторы сохранены.

Chromium 1440/390 с тестовыми ответами API: искусственно задержан lazy-модуль
страницы, проверены каркас, белая поверхность, исчезновение индикатора и белое
тело диалогов дня и зуба. Снимки `output/crm-loading-white-*.png` и
`output/crm-modal-white-*.png` просмотрены. `npm --prefix frontend run build`
прошёл, включая TypeScript, i18n, приложения и виджет. Изменения локальные,
рабочее дерево содержит сторонние правки.

### Фирменный индикатор загрузки страницы

Утверждённая сборка знака PlatformaCRM заменила полосы в общем индикаторе
страниц. Белая поверхность и локальный индикатор остались прежними. Chromium
1440/390 с задержкой модуля и ответа одонтограммы подтвердил показ знака,
статичный режим и независимую локальную загрузку. Снимки
`output/crm-brand-load-*.png` и `output/crm-tooth-local-load-*.png` просмотрены.
`npm --prefix frontend run build` прошёл. Изменение локальное.

### Контуры и переход между снимками одонтограммы

Прототип в Chrome → на реальном приёме первый запрос показывал общий спиннер →
переиспользуем сетку зубов для контуров и временно оставляем предыдущий снимок
в пределах того же клинического контекста. Проверки: локальная сборка и оба
сценария на приёме врача с управляемой задержкой ответа. Anti Slop и
zani-review-frontend: существующая геометрия, reduced motion, локализованный
статус, блокировка действий со старым снимком и штатный выход при отказе.

Chrome, локальный демо-приём врача №198, реальные ответы API. При задержке
первого GET в сетке 32 контура, кнопок зубов нет. После ответа открыли календарь
клавишно-доступной кнопкой, выбрали 25 ноября и задержали GET с `as_of`.
Остались 32 зуба предыдущего снимка и подпись «Загружаем новый снимок. Пока
показан предыдущий.», без кнопок и таб-остановок в сетке. После ответа старый
снимок и статус исчезли. Возврат к текущему состоянию проверен. Оба состояния
визуально просмотрены в Chrome. Сборка с TypeScript и проверкой ru/kk/en прошла.
Локальный результат поверх смешанного рабочего дерева, без публикации.
