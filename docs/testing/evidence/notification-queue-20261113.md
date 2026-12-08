# NOTIFICATION-QUEUE-20261113

Scope: protect active ordinary notifications from overflow and align AppError
colors, retaining the approved card design. Canonical checkout
`C:/Users/user/Desktop/PlatformaCRM`, branch `codex/ui-testing-toolkit`, base
`1421a111`. Existing unrelated WIP is excluded. No domain/API/permission,
BusinessEvent/AI, migration, working DB, environment or external-send changes.

## Behavior

- Four ordinary notices remain visible. Pending notices enter FIFO after a slot
  frees; visible cards keep their identity, hover, focus and running action.
- Pending cards are not mounted and do not expire unseen. Dedupe includes pending
  and visible notices, preserving explicit event/request identity and independent
  actionable operations. Visible ordering remains newest-first.
- Inline, direct AppError toast and notifyError share the existing error mapping:
  not_found info; authentication/permission/conflict/rate_limit/offline/provider
  warning; validation/temporary/internal danger. Explicit tone overrides remain.
- Saturated tokens, typography, spacing, close control, portal, undo, session and
  connectivity behavior retain their established design and responsibilities.

## Evidence boundary

Local scoped acceptance PASS on13Nov. Existing installed dependencies reused with
unchanged package/lock inputs; Node24.18.0. Build and Node checks used the repository
`isolated_runtime`; Chromium served the real shared components from canonical
Vite on dedicated port56938, with synthetic operations and intercepted network.
No working backend, database or provider was used.

- Browser: `node node_modules/@playwright/test/cli.js test --config=playwright.alerts.config.ts`
  with `ALERT_TEST_PORT=56938`, `ALERT_EVIDENCE_DIR=../output/notification-queue-20261113`
  and task-local `--output`: **37 PASS**. Final targeted `--grep 'queue retains|original opener|enlarged notification'`
  **3 PASS** after preserving the removed-opener regression separately and checking
  the bottom of scrollable enlarged text. **38 distinct scenarios**, not40.
- Node: `node --test scripts/tests/notification-dedupe.test.mjs scripts/tests/action-feedback-policy.test.mjs scripts/tests/fallback-surface-policy.test.mjs scripts/tests/app-error-normalization.test.mjs`:
  **22 PASS**.
- `npm run build`: **PASS** (i18n, TypeScript, app and widget).
  `npm run check:bundle`: **PASS**; app shell352.3kB below400kB budget. Existing
  lazy RU/KK dictionaries remain above500kB (563.9/565.5kB); no dictionary or
  dependency expansion belongs to this task. `npm audit --audit-level=moderate`:
  **0 vulnerabilities**.
- Whole intended diff, new file and local links reviewed; diff hygiene PASS.

Reproduction failed on old code because Queue0 disappeared at overflow. Initial
new tests also exposed two fixture errors: passing normalized AppError into a hook
expecting raw errors, and advancing the fake clock without flushing the exit phase.
Both corrected with the same acceptance. The policy source guard was updated to
follow the extracted pure mapping and verify its compatibility re-export. Failed
logs are retained; no assertion was weakened to accept a product failure.

## Scoped UI delivery gate

- PASS geometry/design: existing padding16px, radius12px, text14/21px, icon20px,
  close32px and notification colors confirmed by browser at1440/768/390/320px,
  RU/KK/EN. Approved32px close control retained per owner contract.
- PASS meaning/content: all ten error categories checked across inline/direct
  toast/notifyError and explicit override in all locales; no new product copy,
  assets, decorative content or translated keys. Color also has text and icon.
- PASS behavior: overflow during hover/focus/pending action, one action execution,
  failed retry, FIFO admission, pending dedupe and full reading interval; source
  delays, undo recovery, reconnect/draft retention and support-copy recovery pass.
- PASS keyboard: close/Enter, focus return including removed opener, portal actions
  inside modal/drawer/nested dialogs, forced colors and reduced motion pass.
- PASS responsive reading: long unbroken text and200% text at320px remain within
  width; host scroll reaches the final description, close remains keyboard reachable.
- PASS visual inspection: `stack-ru-1440.png`, `stack-kk-768.png`, `stack-en-320.png`,
  `error-ru.png`, `error-kk.png`, `error-en.png`, `text200-320.png`,
  `text200-bottom-320.png` reviewed in the task output directory. Contrast checker:
  white/danger6.49, white/info6.90, dark/warning10.23 (all normal-text AA PASS).
- PASS scope/purpose/craft: approved status-card identity retained; no page
  composition, media, navigation, theme, business data or backend redesign. React
  review confirms stable keys/callbacks, functional state updates, no new effects,
  network requests or dependencies. Loading is the existing pending-action state;
  empty queue renders no cards. Full WCAG certification is not claimed.

No code or local-evidence remainder in the accepted scope. Product/CRM/access/AI/
integration/operations contracts, roadmap and README need no change: no domain,
permission, setup, provider or roadmap-phase change. Frontend contract and evidence
registry updated; previous historical evidence retained without rewriting it.
Backend/full-project/live gates are not required for this bounded frontend fix.
Detailed command logs, snapshots and publication/CI receipt are in
`output/notification-queue-20261113/CHECKPOINT.md`. Local acceptance does not claim
deployment or full-project certification.

## ALERT-RECOVERY-20261126

Новый scope владельца: собрать поведение alert/error/recovery по приложению,
устранить дубли сетевых ошибок в содержимом, проверить разавторизацию и неработающие
кнопки аварийной страницы. Уточнение: постоянный отказ доступа допустим внутри
страницы, но компактно, не на всю ширину. Предыдущий PASS13.11 сохранён для своего
SHA; скрин26.11 и воспроизведение сбоя root fallback открыли этот follow-up.

Canonical C:/Users/user/Desktop/PlatformaCRM; branch codex/ui-testing-toolkit;
base c15454bfb918f42b4f86283893edec9fbfbd2b51. Чужой WIP не включён в scope.
Checkpoint, исходный diff, индекс поверхностей и логи:
`output/alert-recovery-20261126/`. Это dirty snapshot, не новая сертификация main.

### Карта поведения

Инвентаризация JSX:291 файлов с общими поверхностями,464 ErrorState,63 StatusNotice,
21 ForbiddenState и22 route boundary размещения. Полный список путей и счётчики
в jsx-inventory.json; source surface-inventory.txt включает также импорты/вызовы.
Это охват исходников, а не утверждение о browser-проверке каждого экрана.

| Поверхность | Источник и жизненный цикл | Правило размещения и восстановления |
| --- | --- | --- |
| Обычные результаты действий | NotificationProvider/useActionFeedback | Host справа снизу; до 4 ordinary toast на desktop, 1 на mobile; FIFO pending, dedupe, пауза hover/focus/action, прежние таймеры |
| Ошибка чтения/временный сбой | ErrorState → InlineFallback → RecoveryNotice | Host, без сдвига контента; живёт с экраном до устранения/ухода; исходный callback retry |
| Запрет доступа/нет объекта | ForbiddenState/PermissionFallback, permission/not_found ErrorState | Внутри затронутой области, максимум380px; данные при отказе не возвращаются из кэша |
| Валидация/причина недоступного действия | FieldErrorSummary, input errors, contextual StatusNotice | У формы/поля/раздела; постоянные причины и разрешённые рекомендации не исчезают по таймеру |
| Потеря связи | ConnectivityStatus + /ready/ | Одна общая карточка; ErrorState network подавляется на время общей недоступности. Проверка связи обновляет чтения, не повторяет записи |
| Ручные чтения документов | DocumentWorkspace/ClinicalAppointmentEntry | Передают raw error и onReadRetry; восстановление соединения запускает чтение без browser refresh |
| Временная ошибка сессии | AuthProvider | Сессия/ввод сохраняются при refresh failure; отдельная карточка подавляется при общей сетевой недоступности; cold-start recovery тоже в host |
| Истёкшая сессия | client expiry event → AuthProvider → LoginPage | Защищённый экран убирается, login сохраняет безопасный return-to; закрываемое сообщение в host |
| Сбой React/router/lazy import | AppErrorBoundary/RouteErrorBoundary | Карточка справа снизу; reload/переход домой работают вне сломанного router; root-кнопки не зависят от I18nProvider |
| Undo | UndoToastProvider | Отдельная группа host; не повторяет неоднозначную мутацию после сбоя, предлагает проверку результата |
| Новые сообщения/служебный статус | UnreadMessagesNotice/ServiceStatusNotice | Существующий host/прежние условия; новые Inbox refresh/readiness errors теперь тоже не вставляются в список |
| Долговременный статус провайдера/отчёта | ConnectorCard/ProviderCard, FinancialSummary, platform partial-source cards | Контекстные компактные карточки у реальных данных, не toast об одноразовом результате |

Обнаруженные причины: общий ErrorState ранее всегда занимал место в странице;
message-only callers теряли семантику AppError и получали красный generic alert;
сеть/чтения могли показываться одновременно. Root boundary использовал Button,
который вызывает useI18n вне I18nProvider: отдельное browser-воспроизведение подтвердило
падение самого fallback. Маршрут использовал тот же router для выхода из сбоя и не
давал сбросить cached lazy rejection. Исправлены общие поверхности, Inbox refresh/
readiness, analytics refresh, session expiry/cold recovery и ручные чтения документов.
Цвета, размеры внутренних элементов, ordinary FIFO и права backend сохранены.

### Проверки и граница готовности

Подробные команды/отказы/повторы находятся в CHECKPOINT.md. Финальный повтор:
12 новых browser-сценариев и 6 state-behavior PASS; 33 alert-components PASS.
Восемь различных Inbox/session сценариев с disposable backend PASS по двум запускам
(5 первоначально + 3 после исправления testId/изоляции измерения/свежей RU fixture).
Это не PASS всего объединённого suite: session-notices оставляет язык профиля EN,
а старые session-persistence selectors ожидают RU; повтор трёх сценариев использовал
новую fixture. Root fallback,320px/200%/forced-colors/reduced-motion PASS.
Снимки root/route recovery, compact denial RU/KK, transient EN320, session RU/KK,
enlarged details визуально проверены: нет горизонтального overflow; кнопки доступны.
Клавиатура, возврат фокуса из dialog, сохранение ввода, чтение после reconnect и
отсутствие защищённых данных после denial проверены действиями, не только снимками.
Build/types/i18n8587keys/widget PASS. Bundle FAIL:459.1KB при лимите400KB;
контрольная сборка исходных task paths из base+starting.patch при остальных тех же
inputs показывает458.7KB. Исходники checkout не заменялись, baseline Vite load
получал оригиналы из временного Git index; это evidence-проверка, не другой checkout.
Node28PASS/2FAIL: legacy ImportErrors regex не учитывает уже существующую identity
ветвь; глобальный запрет native confirm на существующем PurchaseEntry. Оба условия
присутствуют до наших изменений (baseline-policy.json); проверки не ослаблены.

Общая приёмка и публикация заблокированы обязательным bundle gate и двумя
исходными policy failures. Исправления alerts проверены в описанной границе;
полный зелёный gate не заявлен. Ни commit/push, ни CI/deploy
не выполнены. CI manual, запуск не запрашивался. Backend/domain/API/schema не менялись;
миграции/seed применялись только к disposable gate DB для browser-проверок.
Реальные провайдеры, рабочая DB и полномасштабная release/WCAG-сертификация вне scope.
Контракт frontend обновлён; product/CRM/access/AI/integrations/operations, roadmap
и README не требуют изменений: доменные правила, права, API и setup не менялись.
Остаток: исходные общие gates и публикация; кодового дефекта в проверенных alert
сценариях не осталось. Список исходников не заменяет browser-проверку каждого экрана.

### 29.11.2026: remove support diagnostics from alerts

Owner screenshot reopened presentation acceptance: expanded support details consumed
notification preview height and pushed recovery below the visible area; the exterior
button in the screenshot is the host's Details control. Removed RecoveryDetails from
all production callers: InlineFallback, PageFallback, PermissionFallback, action
feedback, authenticated session recovery and import errors. Toast action now uses
StatusNotice.action. Shortened generic and root-failure support prose in RU/KK/EN.
Request IDs in API errors/logging, retry safety, notification queue, permissions and
existing page illustrations remain unchanged. No backend or dependency changes.

Local evidence (canonical checkout, codex/ui-testing-toolkit, HEAD 8c8ac8aa plus WIP):
- build/types/i18n/app/widget PASS; bundle budget PASS (warnings on large chunks).
- alert-components + alert-recovery: 51 PASS, including six new RU/KK/EN desktop/320px
  request-ID scenarios asserting no diagnostics/details control, contained retry and
  keyboard retry after failure. Queue, focus, connection, auth and boundaries covered.
- Node scoped policies: 24 PASS / 1 FAIL: existing PurchaseEntry native window.confirm;
  confirmed present in HEAD using git show. No assertion weakened.
- Captured and inspected clean-error-ru-1440.png and clean-error-ru-320.png: approved
  colors/spacing retained, no scroll or cropped action in these scenarios. Extreme
  enlarged text still uses existing full-content dialog; ordinary message queue
  behavior has not been redesigned. This is fixture coverage, not deployed acceptance.
- Logs/screenshots: output/alert-visual-20261129/{build,bundle,browser,node}.log and
  fixed-results/. Diff hygiene PASS. No commit/push/deployment: policy gate remains FAIL.

### 29.11.2026: CRM confirmations and draft retention

Owner explicitly approved replacing every window.confirm and named the cancellation
button «Продолжить редактирование». All native confirm calls in frontend/src were
replaced with existing ActionConfirmProvider through useCrmConfirm. No source hits
remain. Existing system beforeunload protection stays enabled on tab close/reload.
Async navigation/file/editor guards now await the answer; cancellation/Escape/close
retain the draft. Unmount aborts the pending dialog, duplicate requests cannot
overwrite its resolver, and affected mutation handlers recheck in-flight state.
Existing E2E consumers were migrated to dialog controls; native unload tests remain.

Current dirty snapshot: canonical checkout, codex/ui-testing-toolkit, HEAD00845874.
Supersedes the earlier native-confirm policy failure and old bundle failure above:
- Node scoped policies25 PASS/0FAIL: normalization, action feedback, boundaries,
  fallback surfaces and notification dedupe (verified-node.log).
- npm run build PASS (types/i18n/app/widget); npm run check:bundle PASS
  (verified-build.log, verified-bundle.log).
- alert-components39 PASS and final alert-recovery19 PASS in separate runs;
  all-confirm-browser.log/final-confirm-browser.log. Includes RU/KK/EN draft cancel,
  explicit discard, Escape/close, pending save,409 conflict, clinical field/step
  edits, StrictMode route blocker, owner unmount and reuse. This is representative
  component/browser coverage, not every migrated product flow certified.
- Actual desktop/mobile screenshots captured and inspected. A truncated KK mobile
  title was fixed using existing wrapping styles; final19 rerun PASS. Focus returns,
  content stays within cards, translations and existing tokens retained.
- Additional isolated API procurement run:1 PASS/3FAIL. Two completion tests failed
  before confirmation, waiting for calendar readiness/clinical note tab. The third
  reached conflict confirmation and verified form/access clearing, then failed an
  obsolete alert-role selector: denial is a compact role=status notice. Selector
  corrected to the localized denial title; focused rerun1 PASS
  (live-purchase-focused.log). Confirmation and denied-access clearing verified.
  Initial webServer timeout and diagnostic attempts retained; successful Django
  setup alone was not treated as an API test. Full integration suite is not PASS.
- Migrated27 E2E files collect170 tests successfully under isolated_runtime
  (confirm-collection-isolated.log); collection is not execution. Initial direct
  collection correctly refused a non-isolated environment without running setup.

Artifacts: output/alert-visual-20261129; detailed ownership/commands/attempts in
output/alert-recovery-20261126/CHECKPOINT.md. No backend/schema/domain/permission,
BusinessEvent, AI or provider behavior changed. No working DB mutations. No CI or
deployment. Publication blocked by foreign WIP (including untracked dependencies)
and outgoing commits: no task-only commit/push claimed. Frontend contract updated;
other domain contracts, roadmap and README need no behavior/setup changes.
