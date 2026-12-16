## Google Sheets — implementation 19.11.2026, acceptance in progress

Owner-authorized slice: shared Google OAuth foundation and client import/export
through Sheets. The owner extended scope on23Nov2026 to Google Calendar;
its local implementation and remaining acceptance are described below.
Google connections are separate actor/Business/provider records, never generic
connector config or browser-stored refresh tokens. Integrations MANAGE is required
for every operation, plus Clients CREATE for import and VIEW for export; ordinary
import confirmation still enforces current client field/update permissions.

OAuth uses a fixed configured callback, ten-minute single-use actor/Business-bound
state, PKCE and encrypted access/refresh credentials. Requested scopes are
`openid email https://www.googleapis.com/auth/drive.file` for Sheets. Calendar uses
separate connections and requests `openid email`, `calendar.calendarlist.readonly`
and `calendar.events` scopes under `https://www.googleapis.com/auth/`.
Google Picker receives a short-lived access token transiently to select files;
it is not stored in browser storage or query cache. Disconnect clears local
credentials and attempts Google revocation; failed revocation is shown with a
manual Google account-access link. Revocation may invalidate the same account's
other grants to this Google client. Reconnection keeps the same Google subject.

The settings integration card supports selecting a spreadsheet/grid sheet,
immutable CSV snapshot, existing column mapping/preview and explicit confirmation.
Limits: 5000 data rows, 100 columns; oversized allocated grids are rejected rather
than silently truncated. Snapshot bytes use existing file validation and scanning.
Request UUID replay returns the same import job; completed jobs cannot be imported
again through confirmation. The source Google spreadsheet is never modified.

Client imports match normalized phone/email within the current Business, including
archived clients. Phone formatting is ignored; an 11-digit domestic prefix8 is
normalized to7. No country is inferred for incomplete numbers. Multiple candidates,
including phone pointing to one client and email to another, block preview and
confirmation instead of choosing the first client. Confirmation rechecks identity;
conflicts introduced by earlier rows roll back the whole transaction. Different
client import jobs serialize per Business. Existing fill-only updates and field
permissions remain; names alone are not identity keys. This is not a global unique
constraint against concurrent manual client creation.

Export requires explicit confirmation, uses current scoped client export/field
policy, and writes a dedicated spreadsheet with literal string cells. Limits:
5000 clients, 100 columns, 1 MiB serialized row data. Manual refresh replaces values
on that export sheet, including manual edits. A durable transfer reservation and
Drive appProperties lookup prevent blind duplicate creation after an ambiguous
create response. Unknown creation remains retryable by the same request UUID;
it never automatically creates another file. Failed writes retain the destination.

API: `/api/integrations/google/` (status), `start/`, `complete/`,
`connections/{id}/disconnect/`, and `connections/{id}/sheets/` operations
`picker`, `metadata`, `import`, `export` (POST), `exports` (GET). Responses are
actor-scoped; token-bearing Picker responses and Google data responses are no-store.
Import confirmation remains `/api/import-jobs/{id}/confirm/`.

Configuration: dedicated `GOOGLE_INTEGRATION_CLIENT_ID`,
`GOOGLE_INTEGRATION_CLIENT_SECRET`, `GOOGLE_INTEGRATION_REDIRECT_URI`,
`GOOGLE_PICKER_API_KEY`, `GOOGLE_CLOUD_PROJECT_NUMBER`; existing connector encryption
keyring is mandatory outside development. Enable Sheets, Drive and Picker APIs.
Use a Web OAuth client with exact callback and origin. Restrict the Picker key to
application origins and `https://docs.google.com/*`, and Picker/Drive APIs, per
[Google's setup guide](https://developers.google.com/workspace/drive/picker/guides/web-picker-sample).
Testing-mode Google OAuth requires configured test users; it is not production
verification. Migration `integrations.0013_google_connections` is intentional;
working/deployed migration and live Google data transfer are separate acceptance.
[Evidence and remaining work](../testing/evidence/google-sheets-20261119.md).

### Google Calendar — local implementation23Nov2026, acceptance in progress

CRM owns appointment state. Google-side edits/deletions never reschedule or cancel
CRM appointments; synchronization restores the owned copy. Only appointment time,
client name and service name are sent. No phone, notes, conversations or medical
record data is included. Events are private, without guests or reminders. Added
Google guests or changed ownership markers stop updates/deletion for review.

An actor with Integrations MANAGE, Appointments/Clients VIEW and all-branch access
selects an active specialist and an existing writable Google calendar, then confirms
the transfer. Each specialist/calendar has one binding. Connections retain their
original Google account on reconnect. Pausing or disconnecting stops export and
external busy checks; previously created Google copies remain. Changing the bound
calendar/account is not currently exposed. This is a remaining usability limitation.

The integrations queue task `integrations.process_google_calendars` is scheduled
every60seconds, with bounded pagination, failure backoff and durable event IDs.
Duplicate workers/retries reuse the same mirror. Updates/deletes use Google etags.
Snapshots retain only external busy intervals; transparent, declined and cancelled
events do not block slots. All-day events use the calendar time zone and exclusive
end date. CRM copies are excluded by stored ID and ownership marker. Booking checks
external busy time through the existing scheduling domain, including branch flows.
Missing/stale snapshots fail closed after5minutes; users must refresh/reconnect or
explicitly pause. Outside the cached90-day horizon, the requested range is checked
against Google directly. There is no atomic booking lock across CRM and Google;
an external edit after a snapshot can race a CRM booking within the freshness window.

`GOOGLE_CALENDAR_ENABLED` defaults false and gates OAuth and synchronization.
Enable Calendar API, apply intentional migration `integrations.0014_google_calendar`
in the authorized target and run an integrations worker plus beat before enabling.
API: existing Google status/start accept `provider=google_calendar`;
`connections/{id}/calendar/` supports GET `bindings`, `calendars`, POST `bind`
(requires `confirm_data_export=true`), `enabled`, `sync` (queues, not immediate).
UI exposes binding, last synchronization, pending/stale/failure state, retry and pause.

Affected backend201 tests, PostgreSQL4 concurrency tests and build pass. RU/EN/KK
synthetic browser binding/pause/error/recovery/disconnect inspected; final status
queued-notice recovery passed. Live Sheets OAuth/Picker/export/refresh/import and
Calendar copy/reschedule/cancel/external-edit repair/busy block-release passed using
only synthetic fixtures. Final error-message screenshot and Retry recovery passed
after the Chrome extension update. GET410 regression37, system/drift PASS.
No working migration or deployment is claimed. Public use
also needs a separate production Google project, approved public home/privacy pages,
proper HTTPS origins/callback and required Google scope/brand verification.

### Google technical retention (local implementation, activation pending)

`cleanup_google_data` is a read-only count/dry-run by default. `--apply` performs
bounded cleanup, `--business-id` limits it to one Business, `--batch-size` accepts
1..1000 (default100), and `--check` exits nonzero for disabled/stale cleanup or backlog.
No command sends requests to Google or deletes clients, appointments or remote copies.
Migration `integrations.0015_google_retention` adds disconnect timestamps, a durable
storage retry queue, cleanup health state and age indexes. It initializes existing
disconnected timestamps from updated_at, without deleting any data.

Maximum ages: OAuth attempts24h; unfinished Sheets snapshots7d; imported/failed/
cancelled snapshots30d from terminal time; GoogleConnection technical audit rows90d;
sanitized Sheets import summaries90d (from import completion, otherwise creation);
disconnected account display email/raw subject and Sheets export links30d. The
five-minute Celery sweep selects data ten minutes before maximum age to allow its
cadence and bounded runtime. Errors/backlog require operational attention; a command
or schedule alone is not proof that retention deadlines are met in the target.
Pause/disconnect removes external busy intervals immediately. A successful sync
replaces the active snapshot. Cleanup does not purge general CRM/security audit logs.

Import files use a durable retry record: clear source/preview/duplicate payloads in
the locked job, retain numeric result counts until the90d summary deadline, then delete storage bytes. Failed
storage deletion retries after5min; referenced files are protected and reported.
In-flight imports are skipped under row locks and rechecked after completion. An
expired preview becomes cancelled and the UI directs the user to select the source
again. Request keys remain as tombstones; expired exports cannot be replayed into
new files, and disappear from the active export list.
At90d the sanitized import job is deleted; its transfer keeps the request key with
an expired status and no job/file link, so replay cannot create another import.

Calendar binding/mirror/event IDs and generations remain unchanged by cleanup.
Account identity becomes a SHA256-tagged pseudonym, checked on reconnect; it is not
anonymous data. Calendar IDs may themselves contain an account address. Their
minimal retention term is still a separate owner decision; do not promise deletion
of every identifier after30d. Calendar display names are removed and refreshed on
the next successful authorized sync. Rollback to older OAuth code rejects hashed
identity rather than accepting a different account. Do not drop retry/schema data
or restore pre-cleanup backups without the operational deletion/rollback procedure.

`GOOGLE_RETENTION_ENABLED` defaults false; the existing integrations beat/worker
schedule is inert until enabled after a reviewed dry-run. Google status exposes
`retention_enabled` so disconnect notices do not promise disabled cleanup. Health
reports contain counts/timestamps only. Storage version deletion, backup retention,
infrastructure logs, scheduler monitoring and first target run remain server
acceptance; regular backups are not enabled by this implementation.

## Website widget recovery — 12.11.2026

Widget сохраняет conversation ID, последние100 подтверждённых пользовательских
сообщений и draft/name/phone в sessionStorage текущей вкладки. Ключ включает
API URL, public token и visitor ID; reload продолжает ту же беседу. При недоступном
storage остаётся работа в памяти. Приватная история CRM не загружается.
Ввод очищается только после успешного ответа; ошибка сохраняет draft и предлагает
ручной retry. `language` ru/kk/en опционален, иначе используется язык страницы.
Нет гарантии exactly-once при потере успешного ответа или межвкладочного transcript sync.
Origin/tenant/rate limits сохранены. [Изолированные проверки F06/F07](../testing/evidence/crm-global-fixes-20261112.md).

## Мастер переноса — решение04.11.2026

[Контракт переноса и адаптации представлений](import-workspace.md) фиксирует
локально реализованное расширение: файлы → клиенты/специалисты/услуги/записи,
дополнительные поля, редактируемый черновик и preview таблиц/карточек/календаря.
Локальная целевая проверка завершена; публикация заблокирована, целевой rollout не выполнен. Существующий
ограниченный importer ниже не считается этим расширением. AI в первый этап
не входит; возможный помощник — отдельное будущее решение, не обязательство.
Владелец подтвердил сценарий и референсы. В том же контракте записана сверка
прежнего UI/API до реализации мастера: там доступна коррекция mapping, но не значений строк; preview показывает
образец исходного файла, а не будущие карточки/календарь. AUD-12a/b сохраняют свой
ранее проверенный scope, не означают реализацию нового мастера.
Прямые подключения/синхронизация/денежные остатки отдельно. Не закрывает открытые
acceptance и не разрешает рабочие миграции или deployment.

Вкладка «Подключения» с 05.12.2026 открывает мастер из окна «Перенос данных».
После выбора типа и XLSX/CSV карточка создаёт черновик, прикрепляет файл и
переводит сразу к его сопоставлению. Кнопка проверки файла на карточке не
подтверждает импорт. Скачивание существующего CSV-шаблона доступно для клиентов.

## C11 — владение попыткой экспорта, 04.11.2026

Каждый claim/reclaim ExportJob получает новый внутренний UUID claim_token.
Успех и ошибка записываются только при совпадении token и текущем status=running.
Старый worker возвращает актуальную строку и не меняет результат новой попытки.
Имя CSV включает token; неопубликованный файл проигравшей попытки удаляется по
собственному storage name, без удаления победившего файла. Ошибка удаления логируется;
гарантия очистки при аварии процесса/недоступном remote storage здесь не заявляется.
Existing permissions/fingerprint/download, retry eligibility и ограничения прежние.
core0013 добавляет nullable token без backfill; история и прежние файлы сохранены,
token не включён в API. Миграция применена только к disposable DB, рабочая БД прежняя.
При отдельном rollout необходимо завершить/остановить workers старой версии перед
работой новой: старый код не проверяет token. Live worker/storage/deploy не проверены.
SQLite focused20/expanded7/dependent32 и PG9 PASS; system/drift PASS.
[C11 evidence](../testing/evidence/remediation-c11-20261104.md).

# Интеграции, импорт и экспорт

AUD-12c,31.10: история фоновых экспортов в Аналитике читает сохранённые ExportJob.
GET /api/export-jobs/ принимает business/kind/status до пагинации,20 записей по
умолчанию, максимум100, порядок -created_at/-pk. Список и detail ограничены текущим
actor/Business и действующим VIEW/capability соответствующего ресурса. В параметрах
истории выдаются только start/end/expected_rows, без внутреннего fingerprint.
Скачивание повторно проверяет текущие права и исходный permission fingerprint.
Синхронный небольшой CSV не создаёт ExportJob и в эту историю не попадает.
Страницы/размер, фильтры, reload/download, polling и503/retry проверены локально.
Новые каналы экспорта, worker/storage целевой среды и deployment не заявлены.
[Evidence AUD-REMAINING](../testing/task-state/PRIMARY-SESSION.md#aud-remaining-20261031--aud-12c-and-aud-v01).


Действующие ограничения; уточнение 14.10.2026: Telegram и WhatsApp включены
в подготовку пилота R02, клиники подключают собственные аккаунты. Уточнение27–29.10:
официальный временный BSP с переносимостью к Meta; GREEN-API QR не замена. Для первого этапа
28.10 выбран YCloud TP Lite; локально реализованы подключение и текстовый Inbox.
Реальная отправка/подключение на момент решения не выполнены. Полный marketplace
write-back и платёжный gateway отложены. МойСклад прошёл локальную проверку товаров
и остатков. 1С развивается как общий read-only коннектор с первым пилотом в Казахстане.
Граница владельца складских остатков задаётся отдельно после сверки.
В режиме внешнего владельца без подтверждённой обратной записи CRM готовит
версионный CSV-черновик. Он остаётся в ручном контуре передачи.
Принятый ограниченный CRM-Market exchange/кампании описаны отдельно ниже. Код сохраняется,
но наличие adapter/endpoint не доказывает live-ready статус. Новые подключения
требуют конкретного target и согласованного объёма. Пилот финансирует владелец;
новые коммерческие лимиты/автоотключение по расходам не вводятся. Это не отменяет
технические rate limits и защиту от злоупотреблений. Решения —
[CRM-R02](../testing/task-state/PRIMARY-SESSION.md#crm-r02-20261014--pilot-decisions-and-provider-research).

## eGov Mobile — локальный шлюз подписания

CRM передаёт неизменяемый PDF через внутренний протокол Platforma. Пилот доступен
в `local`, `development` и `test` для одного учебного бизнеса. Задайте
`MEDICAL_EGOV_PILOT_BUSINESS_ID`, `MEDICAL_EGOV_PILOT_GATEWAY_URL` (IPv4 loopback
с явным портом), `MEDICAL_EGOV_PILOT_GATEWAY_TOKEN` и параметры Java-верификатора
`NCA_IDENTITY_*` с профилем TEST. По умолчанию пилот выключен.

Запросы `PUT`, `GET` и `DELETE /v1/egov/sessions/{uuid}` авторизуются Bearer-токеном.
`PUT` принимает `documentSha256`, `documentBase64`, `expiresAt`, `method=EGOV_QR`
и `mimeType=application/pdf`. При повторе одного UUID шлюз возвращает состояние
той же попытки. `DELETE` принимает `documentSha256` и фиксирует отмену даже тогда,
когда запрос создания ещё не обработан. Отменённый UUID больше нельзя запустить.

В JSON-ответе шлюз возвращает `sessionId`, `documentSha256`, `status`.
При `pending` он добавляет `launchUrl` того же происхождения с путём
`/launch/{token}`, при `signed` — detached CMS в `cmsBase64`.
`expired` и `cancelled` терминальны. Шлюз прекращает обслуживать ссылку по
`expiresAt` и после отмены. CRM проверяет CMS, хеш и подписанта до записи результата.
Предел локального протокола — один прямой подписант, PDF 96 КиБ, CMS 1 МиБ.

Выпуск ссылки в кабинете резервирует попытку и связывает её с ИИН, PDF и
действующим основанием сотрудника. Обращение к шлюзу начинается с пациентского
действия после просмотра PDF. Периодическая задача `medical.refresh_egov_signatures`,
запрос статуса пациента и ручная проверка инициатора через
`POST /api/medical/documents/versions/{version_id}/egov-refresh/` используют
одну попытку и общее резервирование на 60 секунд. Пока результат ожидается,
повторный запрос разрешён через 5 секунд после ответа. При временной
недоступности шлюза или проверки CMS пауза составляет 10 секунд. При штатной
фоновой сверке действие врача не требуется. Если worker и beat не запущены,
врач может запросить результат сам после закрытия страницы пациента.
SMS по номеру карты использует существующий SMSC только при настройке транспорта
и подтверждении номера. Копирование ссылки доступно независимо от SMS.

Официальный обмен с `EGOVMOBILE_QR_SIGN_SERVICE`, производственный профиль доверия,
несколько подписантов и большие документы требуют отдельной приёмки. Карточка
и ограничения пилота описаны в [контракте доступа](access.md) и
[контрольной записи](../testing/task-state/DENTAL-MCS-20261122.md#экран-согласия-и-локальный-шлюз-09122026).

Воспроизведение обоих способов описано в [инструкции для локальной лаборатории](operations.md#учебное-подписание-идс-на-5173).
Сценарий проверяет связку SMS и тестового шлюза с реестром на одноразовых данных.

## Connector boundary

### Platforma 1C Connector

На локальной вкладке «Подключения» карточка 1С записывает через существующий
API BusinessConnector заявку с конфигурацией, размещением базы и рабочим
контактом. Форма сохраняет заявку внутри CRM. Реальное подключение и проверка
доступа к базе остаются отдельными шагами пилота.

Единый провайдер `1c` общего ядра PlatformaCRM. Стоматология, многопрофильные клиники,
продажи, поставщики и Platforma Market используют согласованные типы обмена с одним
ядром. Отраслевые модули потребляют только им разрешённые проекции данных. Market
требует подтверждённой связи CRM Business ↔ Market Organization и самостоятельной
приёмки потребителя. Подключение 1С само по себе эту связь не создаёт.

#### Что уже есть

- `BusinessConnector` с провайдером `1c`, карточка запроса подключения, демособытия,
  лёгкий маппинг в типы Excel/CSV. Общая платформа предоставляет `ConnectorCredential`,
  шифрование, `ConnectorSyncRun`, аудит и `BusinessEvent`. Рабочий OData-обмен ещё
  не зарегистрирован в карточке или очереди.
- Общее ядро `apps/integrations/one_c` разбирает EDMX в наборы и типы реквизитов,
  вычисляет стабильный хеш схемы и отделяет найденную схему от признака доступности
  чтения. Профиль-кандидат «Бухгалтерия Казахстана 3.0» содержит сопоставления
  для трёх справочников. Проверка типизированного ручного сопоставления работает
  в коде. Редактор правил и публикация версий ещё открыты.
- `DirectOData` читает один утверждённый HTTPS-адрес, отклоняет редиректы, ограничивает
  объём/время и различает 401, 403 и временные ответы. `one_c_inspect` доступен как
  операторская диагностика. Значения строк не сохраняются. Выборка без фильтра
  юрлица разрешена этой командой только для явно изолированной тестовой базы.
  При 401 команда поясняет, что нужно проверить имя и пароль сервисной записи
  для этой публикации, и завершает проверку до чтения справочников.
- Вызов с `ReadScope` проверяет UUID организации как в запросе, так и в каждой
  строке результата. При отсутствии доказуемого признака организации чтение
  в контуре бизнес-данных отклоняется. Стабильный ключ включает CRM Business,
  подключение, UUID организации, сущность и UUID объекта. Это проверено на
  тестовых XML/JSON. Авторизация по членству и юридическому лицу, хранение привязок
  и долговечный upsert остаются следующим шагом.

#### Слои и этапы реализации

1. **Реальная база и доступ.** Отдельное тестовое приложение «Бухгалтерия для
   Казахстана 3.0» в Fresh KZ. Отдельный пользователь и минимальные разрешения
   на чтение, OData и нужные тестовые объекты. Снять статусы `$metadata` и трёх
   справочников, записать редакцию, платформу, хеш схемы и форму ответа без
   содержимого строк. Сохранить доказательство прав из 1С. Текущий рабочий endpoint
   даёт 401 Basic. В прежней попытке публикация зависимостей затрагивала кадровые,
   зарплатные и финансовые объекты. Разрешения рабочей базы не расширялись.
2. **Ядро в CRM.** Связать настройку с существующим `BusinessConnector`,
   хранить секреты через `ConnectorCredential`, рабочие состояния и ретраи через
   `ConnectorSyncRun`. Дополнительная привязка хранит идентичность инфобазы,
   разрешённый UUID юрлица 1С и локальное юрлицо выбранного Business. Новый источник
   не наследует данные и права старого. Получение, запуск, проекция и выгрузка
   фильтруются на backend по Business и разрешённым юридическим привязкам.
   Два юрлица в одной базе и одинаковый Ref_Key в разных базах должны пройти
   отдельные тесты изоляции. Общие справочники допускаются только с проверенным
   серверным ограничением источника, отдельной базой или явной утверждённой моделью
   разделения. Наличие GUID само по себе не даёт права переноса.
3. **Обмен и маппинг.** Реестр профилей по конфигурации/редакции/версии, поверх
   транспортного интерфейса. Схема и тест чтения дают разные признаки возможности.
   Администратор выбирает набор, поля, ключи, признак организации и разрешённые
   типы преобразований. Предпросмотр, валидация по EDMX и ревизия маппинга предшествуют
   включению чтения. Табличные части, документы и регистры включаются после проверки
   конкретной модели данных. Пакеты атомарны, повтор по ключу даёт тот же результат.
   Ротация ключа и смена маппинга не подтверждают результат старого запуска.
   Временные ошибки — ограниченный backoff и Retry-After, 401/403 — запрос повторной
   настройки. В журнале — идентификаторы операций, статусы, объём и безопасные коды.
   Правила переноса в пациентов, цены, оплаты и движения склада согласуются отдельно.
4. **Способы подключения.** Для облачной и опубликованной локальной базы — OData
   поверх HTTPS с проверкой назначения. Для закрытой сети — Platforma Agent рядом
   с 1С, исходящее защищённое соединение, привязка устройства к конкретным Business
   и базе, отзыв доступа, allowlist операций и защита от повторной доставки. Учётные
   данные локальной 1С хранятся на устройстве. Файловая база подключается через
   поддерживаемую публикацию/выгрузку и доступный в редакции механизм платформы.
   Клиент-серверная — через публикацию платформы. Прямой доступ к её SQL или `.1CD`
   не входит в контракт. Если публикация ограничена лицензией, оценивается штатная
   файловая выгрузка как отдельный режим импорта.
5. **Совместимость при обновлениях.** Хранить хеш схемы, платформу, конфигурацию,
   ревизию маппинга, способ подключения и дату последней живой проверки отдельно.
   Сравнивать используемые поля, типы, ключ, scope и ответ. При несовместимости
   приостановить затронутый маппинг и сохранить последний проверенный срез. Каждый
   выпуск проверять на тестовой базе поддерживаемой версии, включая смену роли,
   ошибки сети, повторную загрузку и обновление конфигурации. Готовность выставляется
   для фактически проверенной комбинации, а не автоматически для всего семейства.

#### Матрица совместимости

| Конфигурация | Кандидат на способ подключения | Фактический статус |
| --- | --- | --- |
| Бухгалтерия Казахстана 3.0, Fresh KZ | Прямой OData, отдельный пользователь | Первый пилот. Endpoint отвечает 401. Метаданные и чтение справочников ожидают тестовую базу |
| Бухгалтерия Казахстана 3.0, ПРОФ | Опубликованный OData для файловой или клиент-серверной базы, либо Agent в закрытой сети | Требуется тест конкретной установки и границ юридических лиц |
| Бухгалтерия Казахстана 3.0, Базовая | Одна организация на базу. Проверить разрешённый способ публикации. При ограничениях рассмотреть выгрузку | Поддержка OData и Agent не подтверждена. У Базовой есть ограничения на многофирменный учёт и изменение конфигурации |
| MadiMed | Отдельный профиль конфигурации и проверка публикации в 1С:Медицина или на согласованной установке | Реальной проверки нет. Медицинские данные вне первого read-only обмена |
| 1С-Рейтинг, Бухгалтерия организации здравоохранения | Отдельный профиль редакции и проверка OData или контролируемой выгрузки | Реальной проверки нет. Вендор ориентирует решение на государственные предприятия и бюджетный учёт |
| Управление торговлей для Казахстана | Профиль OData или Agent. Справочники, затем нужные документы и регистры | Реальной проверки нет |
| Комплексная автоматизация для Казахстана | Профиль версии, OData или Agent, проверка RLS | Реальной проверки нет |
| ERP для Казахстана | Профиль версии, OData или Agent, проверка объёмов и прав | Реальной проверки нет |
| Индивидуально доработанные | Ручной маппинг по схеме и отдельная проверка каждой базы | Совместимость только после приёмки конкретного подключения |

[Официальный OData](https://www.1cfresh.com/articles/data_odata) ·
[Публикации Fresh KZ](https://1cfresh.kz/publications) ·
[ПРОФ и Базовая в Казахстане](https://1c.kz/v8/RegionalSolutions_KZ_BUH.php) ·
[MadiMed](https://med.1cfresh.kz/) ·
[1С-Рейтинг](https://rdesk.1c-rating.kz/sol/buhgp_med) ·
[Решения 1С для Казахстана](https://1c.kz/v8/choose-solution/).

[Исходная попытка Fresh](../testing/task-state/PRIMARY-SESSION.md#onec-odata-pilot-20261013--bounded-owner-authorized-live-discovery) ·
[Локальный результат](../../output/onec-pilot-20261013/CONNECTOR-CHECKPOINT.md).

### Direct Meta Embedded Signup, local implementation 14.11.2026

The standard Cloud API flow uses the Facebook SDK authorization code. The server
checks a signed, single-use attempt bound to the actor, business, channel and setup
revision; validates token app, WhatsApp scopes, expiry and WABA phone membership;
then requires success from WABA `subscribed_apps` and phone `register` before
activating the channel. The display number comes from Graph, never the browser.
Completion requires `waba_id` and a six-digit `registration_pin`. Access token and
PIN use encrypted connector credentials; finite token/data-access expiry is saved.
The UI defaults to standard Cloud and separately offers Business App coexistence.
The v4 launch collects PIN before opening Meta and submits completion as soon as
both the SDK code and verified account callback arrive. No second confirmation
delays the 30-second code exchange. An incomplete callback expires locally after
20 seconds; a failed/consumed attempt requires a new explicit launch, retaining PIN.
The login URL requests only the two WhatsApp scopes. v4 is selected by a new
Cloud API product configuration in Meta, not by `sessionInfoVersion`.

New WhatsApp signup attempts use one callback per frontend origin:
`/app/ai-agents?zani_provider=whatsapp`. The start API validates the supplied
origin, replaces its path/query with this fixed route and returns the canonical
URI in both the response and signed state. Completion must echo that returned
URI; existing signed attempts keep their original URI until they expire.
The SDK still owns its popup redirect and returns the code through its callback;
do not override its internal redirect or add `redirect_uri` to the SDK code exchange.
Agent IDs are carried in signed state, not in the allowlisted callback. The shared
`/api/integrations/whatsapp/webhook/` routes by verified phone identity and each
successful signup subscribes its WABA automatically. A new tenant must not require
adding a tenant/agent URL in Meta. Live proof on an unseen agent remains required;
mocked SDK/API tests cannot verify Meta's domain/redirect allowlist or entitlement.

Signed Meta `account_update` notifications are accepted separately from phone
messages. Allowlisted account metadata is written to IntegrationEventLog; no
activation, credential change or message is triggered. Events preceding local
onboarding, or with ambiguous tenant ownership, remain business-null. Provider
business IDs never choose a CRM tenant. Enable this subscription only after the
new handler is deployed. Repeated notifications may produce separate audit rows.

Migration `integrations0011` adds durable attempts and a unique phone reservation
between signup attempts. Invalid credentials do not reserve a phone. A remote
failure consumes the attempt and preserves the previous working connection;
fresh explicit signup can retry on the same channel. Ambiguous registration can
leave a provider-side effect, so local rollback does not imply Meta rollback.
An interrupted operation blocks overlapping signup for 30 minutes. Existing
manual/BSP connection paths and their verification contracts remain separate.

Local acceptance uses mocked Graph/SDK responses and an isolated test database.
It does not prove Advanced Access, correct Facebook Login configuration, billing,
number eligibility, real delivery or production acceptance. Isolated PostgreSQL
Signup locking passed on17Nov2026; this is not deployed-database evidence. Deployment
must apply the migration and supply app ID/secret, Embedded Signup config ID,
approved domains/HTTPS and webhook subscription configuration. Real client
onboarding and inbound/manual reply require separate authorized live acceptance.
Number/provider migration is not implemented by this standard direct-Meta flow.
Business App coexistence uses the separate mode below. Evidence: `META-SIGNUP-20261114` and
`META-V4-20261117` in PRIMARY-SESSION; the onboarding/reviewer runbook is in
[operations](operations.md#meta-v4-and-app-review-preparation-17112026).

### Direct Meta Coexistence and history, local preparation 17.11.2026

Owner confirmed history import and an existing WhatsApp Business app number.
Start accepts `onboarding_mode=coexistence` and mandatory E.164 `expected_phone`,
both signed into the attempt. v4 SDK extras request Business App onboarding.
Completion accepts the Coexistence WABA-only callback without PIN; Graph must
identify exactly the expected phone and confirm `is_on_biz_app=true` and
`platform_type=CLOUD_API`. This mode subscribes the WABA but never calls `/register`.
Standard PIN/register, actor/tenant/revision protections remain unchanged.

Migration `integrations0012` adds per-connection synchronization and durable raw
event batches. Signed Meta `history`, `smb_app_state_sync`, `smb_message_echoes`
are matched to the WABA, phone and current connection. Celery processes stored
batches on the integrations queue. The contact request runs once within 24 hours
when the connection includes explicit contact confirmation, before the separate
history request. An unknown provider result is not blindly replayed.
Required app subscriptions must be enabled after deployment, alongside messages
and account_update. Successful local tests do not establish those subscriptions.

Imported history is deduplicated, retains original timestamps and does not create
unread notifications, CRM leads, AI responses or a new service window. Historical
outbound messages cannot be resent using retry. New Business App echoes hand off
the conversation to staff and cancel pending AI/bot replies. Contact sync stores
address-book names in conversation metadata; it does not delete CRM clients.
History media metadata can arrive before its parent and waits durably for it.

Local limitations: attachments are represented by metadata/placeholders, without
media download; BSUID-only identities fail the retained batch rather than guessing
a phone/tenant. Failed batches and interrupted once-only requests require operator
inspection; there is no merchant replay button. Deployment/live number acceptance
and Tech Provider eligibility remain unverified. This is not a claim that all
history types or production Coexistence are ready. Evidence and remaining gates:
`META-COEXISTENCE-20261117` in PRIMARY-SESSION.

### YCloud TP Lite — первый этап

В каналах ИИ-агента доступна карточка WhatsApp Business Account. Название
провайдера не показывается перед подключением. Для нового несвязанного канала при доступном YCloud
автоматически используется его существующая форма; иначе сохраняется Meta flow.
Привязанные/приостановленные каналы не переключаются. RU/KK/EN согласованы.
Проверки и граница локального dev: [evidence](../testing/evidence/ycloud-coexistence-20261109.md#2026-11-21-provider-neutral-whatsapp-entry-and-dev-startup).

Подключение личного WhatsApp через «Связанные устройства» удалено. Заявки
без указанного провайдера поступают на ручную проверку, если условия для
рекомендации Meta Cloud API не выполнены. Подключение WhatsApp Business App через официальный
сценарий Coexistence остаётся доступно при выполнении условий провайдера.

Существующие BotChannel/BusinessConnector и WhatsApp Inbox переиспользуются.
Новое подписанное входящее YCloud сразу передаётся worker после сохранения события.
Сообщение фиксируется в Inbox отдельной транзакцией до обработки агентом.
Повтор провайдера не создаёт второе сообщение. Периодическое задание подбирает
пропущенные задачи и завершает обработку после сбоя worker.
Для автоматического ответа Inbox отсчёт начинается с подписанного `sendTime`.
Через 15 минут повторная обработка сохраняет входящее без автоответа.
Для актуального неотвеченного обращения требуется ручной разбор. Сохраняются
причины завершения, включая просрочку, уже полученный ответ и вмешательство
сотрудника. Повторная публикация и обработка вложения срок не продлевают.
[Проверка планировщика и очереди](operations.md#восстановление-inbox-crm-002).
Подписанные события сообщений YCloud хранятся до обработки в зашифрованном
виде с привязкой к подключению, номеру события, типу и направлению.
После успешного переноса сообщения конверт удаляется, для продолжения
остаётся служебная ссылка. При сбое повтора сохраняется необходимый конверт.
Прежний формат входящих по-прежнему читается. В новых технических записях
приёма WhatsApp остаются идентификаторы диалога и сообщения, признак повтора.
В новом событии `message.received` для WhatsApp нет копии текста и адресата.
Сотруднику оригинал доступен в Inbox в рамках его прав.
Сервер создаёт временную ссылку, связывает попытку с каналом и подтверждает номер
только по подписанному webhook и серверному API YCloud. Redirect/состояние браузера
не подтверждают подключение. Ссылка не сохраняется в БД или browser storage;
ключ API и signing secret находятся только в серверном окружении. Доступ к setup:
INTEGRATIONS VIEW для чтения, MANAGE для начала, отмены и повторной обработки.
Фоновая привязка повторно проверяет права инициатора и ревизию настройки.
Сервисы перечитывают активность аккаунта; отключённый инициатор не завершает
ожидающее подключение, даже если передан ранее загруженный объект пользователя.
Для `PARTNER_ADDED` срок ссылки проверяется по подписанному `createTime`
или времени первого сохранения события, если корректного `createTime` нет.
Поздняя обработка своевременного события может завершить только текущую попытку.
Строка канала и карточка показывают один статус серверной привязки. Пока CRM ждёт
подтверждение или обрабатывает полученный webhook, статус проверяется в фоне.
Без временной ссылки карточка предлагает закончить авторизацию в уже открытой
вкладке Meta, проверить статус или отменить попытку и создать ссылку заново.
Ошибки оплаты, номера и запроса сопровождаются действием по текущему состоянию.
`retry_binding` повторно ставит в очередь только неуспешные подтверждения текущего
клиента, соблюдая проверку времени и ревизии при обработке. `retry_history`
повторяет только импорт истории подключённого Coexistence-канала. Ошибка истории
отображается рядом с результатом импорта, рядом с номером остаётся статус самого
канала. Оба действия требуют `INTEGRATIONS MANAGE`.
Подписанный `PARTNER_REMOVED` для действующей WABA снимает маршрут и возвращает
канал в черновик, если событие новее подтверждения текущей привязки.
Если идентификатора клиента в событии нет, используется только точная
привязка WABA активного подключения. История переписки и события сохраняются.

Приём сохраняет подписанное событие до ответа 204; worker/beat обрабатывает его
с дедупликацией, транзакцией и ограниченными повторами. Business определяется
серверной связью WABA/номера, а не переданным CRM ID. Текст идёт через существующий
Inbox/CRM/AI pipeline. Один номер на подключение. Coexistence, история, вложения
и подтверждения визитов описаны отдельно ниже.
Подписанное сообщение без готовой привязки получает retryable503, а не успешный
ответ: callback может опередить подтверждение номера. После привязки повтор
сохраняется и обрабатывается один раз; чужой маршрут не создаёт CRM-эффектов.

Отправка фиксирует отдельную попытку до HTTP, повторно проверяет канал, текущие
права сотрудника и 24-часовое окно. `accepted` означает только приём провайдером;
`sent`/доставлено/прочитано подтверждаются его результатом или подписанным статусом.
Неопределённый POST получает `delivery_unknown` и не повторяется автоматически
или вручную до разрешающего события. Явный rate limit повторяется ограниченно;
старые статусы не откатывают доставку и не меняют новую попытку. Обычные Meta-пути
не принимают YCloud-канал. Пауза блокирует новый обмен, сохраняя приём статусов.

Версия и проверки: [YCLOUD-TPLITE-20261028](../testing/task-state/PRIMARY-SESSION.md#ycloud-tplite-20261028--tp-lite-and-inbox-text-local-scope-complete).
Это локальная реализация; TP Lite eligibility, целевой HTTPS webhook, доступ к номеру,
финансирование, рабочая миграция и live delivery остаются отдельной приёмкой R02/R03.

Coexistence (локальная подготовка 09.11.2026): форма позволяет выбрать сохранение
WhatsApp Business App и обязательный ожидаемый номер E.164. Сервер запрашивает
`WHATSAPP_BUSINESS_APP`; подтверждённый номер должен совпасть с ожидаемым.
Существующие связи после integrations0010 сохраняют режим WhatsApp API.
Подписанные `whatsapp.smb.message.echoes` и `whatsapp.smb.message.created` сохраняются
как уже отправленный ответ сотрудника с дедупликацией по wamid. Они не запускают AI,
не отправляются повторно, не увеличивают unread и не открывают 24-часовое окно.
Ответ из приложения приостанавливает AI до ручного возобновления; ожидающие
автоответы отменяются. Уже выполняющийся внешний HTTP-запрос отозвать невозможно.
Вложения отображаются как сообщение о недоступном содержимом без загрузки файлов.
История, шаблоны и напоминания не добавлены. При паузе CRM-канала ответы из приложения
продолжают отражаться в Inbox: приложение работает независимо от паузы CRM.
Допуск конкретного номера, включение TP Lite и обмен с провайдером требуют live-приёмки.

### Общие правила и подтверждённые исправления

OFFICIAL-03: WhatsApp verification carries an explicit Meta/global-internal/channel
identity into routing. Channel mode revalidates its active channel, Bot and Business;
supplied phone IDs must match that channel's configured/external aliases. Global
verified modes require an unambiguous active route. Every Meta change is resolved
before business writes, including changes ignored by the existing status-first /
first-message behavior. Status lookup also binds the Bot, and stored payload/log
copies contain only their associated change. HMAC precedence/live requirements,
generic channel messages, deduplication and existing credential storage remain.
Local102-test evidence: OFFICIAL-03-20261028 in PRIMARY-SESSION. No provider rollout,
real delivery, working credentials or live readiness is implied.

META-DELIVERY-20261114 extends direct Meta text delivery locally. The webhook
preflights the entire envelope, then handles every message and status across
entries/changes in one transaction. Per-message copies retain only the matching
contact and authenticated business route; replay reuses the inbound message and
does not repeat its CRM effects. The response retains the legacy single-message
IDs and adds a list for batches. Unsupported media still rejects the packet;
media download/transcription is not part of this change.

Inbox Meta sends commit an attempt ID in the existing outbox before HTTP and
echo it through `biz_opaque_callback_data`. API acceptance is `accepted`; a signed
receipt establishes sent/delivered/read. Ambiguous POST results or a stale worker
with a committed send intent become `delivery_unknown`, without automatic or
manual resend. Explicit rate-limit rejections use bounded delayed retries; other
definite rejections fail. Receipts remain tenant/recipient/attempt-bound and do
not regress read/delivered state or overwrite a newer attempt. Missing receipts
leave an unknown result unresolved; this is not an exactly-once provider promise.
The original local-only change did not include deployment. Under subsequent
META-PILOT-20261114 authorization, its seven runtime files were deployed to the
test stand, a temporary credential was refreshed, and the Meta app was published.
AI/autoreplies remain off; no schema change or Embedded Signup deployment was
included. Live inbound and duplicate replay passed; one manual reply was delivered
using a process-local workaround for Meta's test-recipient formatting. Ordinary
queued sending with the persistent opt-in setting and a validated SYSTEM_USER token
subsequently passed on14Nov18:43:08UTC (reply40); actual signed receipt replay made no duplicate.
Scope, exact frozen candidate checks and rollback: META-PILOT-20261114 in
PRIMARY-SESSION. Publication is not proof of Advanced Access or client onboarding.

META-PILOT-STABLE-20261114 adds an opt-in server setting
`WHATSAPP_META_TEST_RECIPIENT_ALIASES`, default `{}`. Its JSON shape is
`{"sender_phone_id":{"canonical_recipient":"meta_test_recipient"}}`.
Only an explicitly listed Kazakhstan recipient (11 ASCII digits starting76/77)
can use the demonstrated Meta test-list variant with national8 after country7.
Other sender IDs and recipients retain their original addresses. Arbitrary
forwarding aliases fail before HTTP. This is not a general number-normalization
rule and must not be populated from customer input or copied to live-number setup.
An operator must first verify the test list's generated request and a signed
callback identifying the same canonical recipient. The aliased API response must
confirm that canonical `wa_id`; missing/mismatched identity leaves delivery unknown
and forbids blind resend. Conversation identity, service window, tenant routing
and receipt matching remain canonical. Remove the entry when the test-list defect
is resolved or the sender is replaced. Deployment/acceptance status is recorded
under the same task in PRIMARY-SESSION.

OFFICIAL-09: catalog ingestion of Service metadata uses the same SETTINGS UPDATE
and all-current-branches boundary as ordinary Service changes, in addition to
existing INTEGRATIONS admission. Existing inactive/archive flags remain unchanged;
activation/restoration require their explicit actions. Manual Service/event/audit
and imported Service/event writes are atomic; denied confirmation rolls back the
whole import. Product-only events, aliases, exact-name matching and summary semantics
are preserved. Local evidence: OFFICIAL-09-20261028 in PRIMARY-SESSION; no live-provider
or PostgreSQL concurrency certification is implied.

Provider-specific поведение живёт за service/provider adapter, не в views/UI.
Существующие слои: [integrations](../../apps/integrations),
[bots](../../apps/bots), [BusinessEvents](../../apps/integrations/models.py).
Использовать существующие модели/нормализацию вместо нового параллельного контура.
CRM — потребитель бизнес-сигналов, не полная копия ERP/склада.

Connector отражает supported modes, setup/status, masked credentials, health,
last sync/webhook, безопасную ошибку и доступный retry/reconnect. Проверка прав,
tenant и связей выполняется сервером. Merchant setup содержит необходимые поля;
raw webhook/debug/provider stack не занимает повседневный экран.

Platform diagnostics uses one connector classification across counters and queues:
`error`, `failed`, `expired_credentials` are failures; `needs_attention` is setup
attention, counted separately. The attention queue includes both groups; disabled,
disconnected and draft connectors do not enter it. Connector state alone does not
prove a background-service outage or recovery; component observations remain separate.

В отчёте «Финансовые источники» проверка связи и загрузка показываются отдельными
признаками. Статус финансовых данных за выбранные даты берётся из действующего
контракта проверенной выгрузки. Если у выбранного источника нет подтверждённых
данных, успешная проверка связи и успешный технический запуск не меняют этот
статус. Ошибка загрузки видна с нормализованной причиной. Если за выбранный
период у того же источника есть прежний полный снимок, показывается его
состояние и время подтверждения. При отсутствии такого снимка выводится
недоступность без сумм. Экран и CSV показывают только названия, состояния и даты, без настроек
учётных записей и сырых ошибок. Действия с подключениями доступны в «Интеграциях».
Фильтр «Проверка и загрузка» отбирает очередь, ошибку последней проверки связи,
ошибку последней загрузки или источники без запусков загрузки. Экран и CSV
применяют одинаковый отбор. Покрытие за период рассчитывается для выбранного
источника компании независимо от фильтра списка.

Credential хранится за `ConnectorCredential`, не в `BotChannel.config_json`.
Конфигурация канала содержит безопасные metadata/configured flags. Не возвращать
secret в serializer/log/task payload. Ротация требует совместимого чтения старого
ключа, проверки нового, ограниченного dry-run и отдельного разрешения на целевую
среду; старый ключ не удалять до доказанного завершения перепаковки и восстановления.

Webhook проверяет подлинность доступным provider-механизмом до изменения данных;
разрешение tenant берётся из серверной привязки, не из недоверенного payload.
OAuth state/redirect, credential ownership и setup версии проверяются сервером.
Запоздавшие sync/setup/results не перезаписывают более новую конфигурацию.

Нормализованные события сохраняют источник и внешний ID, дату, Business и
достаточную provenance; не создавать CRM-дубли при webhook/pull/replay.
Idempotency, транзакционная граница, concurrency, backoff, max attempts,
pagination/cursor и recovery должны быть явными. Не делать бесконечный retry
для auth/validation errors; не заявлять внешнюю доставку по локальному enqueue.
Фоновая работа повторно проверяет актуальные права, конфигурацию и отмену.

Marketplace по умолчанию read_only. Отдельный inventory_write означает только
остатки с warehouse/product mapping и локальными reservation/release, не изменение
цены, карточки или заказа. Это отложенный контракт, не текущий допуск к записи.
Нельзя смешивать внешний доступ и merchant role или включать writes по health PASS.

Финансовый reader принимает только проверяемый источник и точный период,
идентифицирует валюту, completeness/freshness и provenance. Неполные/stale данные
дают явное no-data/recovery. Выбор manual или одного external и ограничения KPI —
[CRM](crm.md#деньги-и-аналитика). Реестр external financial readers пока пуст;
общий connector не становится денежным источником автоматически.

AUD-14, 17.10: generic message API не позволяет менять историю или назначать delivery
state, external IDs, raw payload и timestamps. Authenticated inbound-text POST имеет
allowlist, client sender и parent permissions; он не подменяет доверенный webhook.
Исходящие send/retry и запись provider metadata остаются за существующими сервисами.
Проверки локальные, с mock/изолированной доставкой: checkpoint AUD-14-20261017;
активация провайдера, credentials и rollout этим не меняются.

## Импорт, экспорт и public ingress

CSV/XLSX импорт переиспользует [imports](../../apps/core/import_export.py): роли/Business,
upload limits, карантин/scan до parsing, preview/mapping/validation, проверку
связей и дублей, подтверждённое выполнение, прогресс и результат. Не применять
сырой payload как произвольные модели/поля; retry не дублирует выполненную работу.
Рабочую базу не seed/reset ради проверки. Отдельно доказывать rollback/частичный
результат согласно фактическому режиму импорта, а не обещать общую атомарность.

Локальный импорт в финансовую сверку принимает нормализованный UTF-8 CSV до
50 строк и 256 КБ. Колонки `reference`, `source_date`, `kind`, `amount`,
`currency`. Дата в ISO, направление `receipt` или `refund`, валюта KZT.
Файл проходит существующий scanner. Сохраняются только нормализованные строки
и их происхождение. Сохранение всех строк атомарно. Форматы конкретных банков
и проверка банковского источника требуют согласования в §J.2 Master 1.3.

AUD-12a,31.10: DTO задания включает read-only `mapping_fields` и компактный
`errors_json` (первые50 `rows` и полный `count`). Все ошибки сохраняются в пределах
лимитов исходного файла; `GET /api/import-jobs/{id}/errors/?page=1&page_size=20`
возвращает count/next/previous/results, максимум100 на страницу, с текущей
проверкой Business/actor/VIEW. Старые усечённые ошибки пересчитываются через
preview. В существующем импорте заявок доступны ручное сопоставление, повторный
preview, все страницы ошибок с полем/причиной и загрузка исправленного файла.
После изменения mapping, неуспешного preview или выбора нового файла подтверждение
недоступно до проверки. Preview не запускает import автоматически. CREATE остаётся
обязательным; новый источник/тип не меняют существующее задание. Полная история
импортов реализована в AUD-12b ниже; история фоновых экспортов реализована в AUD-12c ниже. Проверки — [AUD12a](../testing/task-state/PRIMARY-SESSION.md#aud-12a-20261030--import-mapping-and-error-recovery-verified).

AUD-12b,31.10: `GET /api/import-jobs/?business=<id>&entity_type=leads&page=1&page_size=20`
валидирует необязательные фильтры до пагинации, возвращает count/next/previous/results
со стабильным порядком `-created_at,-pk`,20 по умолчанию и максимум100. Без фильтров
сохранён список доступных заданий текущего actor; Business/CLIENTS VIEW проверяются
как прежде. Detail принимает тот же контекст, неверный Business/entity даёт404.
Общий ImportPanel использует серверные страницы/счётчики и отдельно читает выбранное
задание. Ошибки списка/деталей имеют повтор без показа старого задания; смена actor/
Business/entity сбрасывает состояние. Загрузка выбирает новое задание на странице1.
Проверен существующий вход через Заявки; новые входы/каналы не добавлялись.
[Evidence AUD12b](../testing/task-state/PRIMARY-SESSION.md#aud-12b-20261031--complete-import-history-verified).

AUD-16: `POST /api/import-jobs/` принимает только `business`, `entity_type` и
`source_file`; остальные входные поля отклоняются400. Actor и имя файла берутся
сервером, все результаты/счётчики/timestamps управляются сервисом. Generic
PUT/PATCH/DELETE не поддерживаются405; Django admin показывает историю read-only
без ссылки на source_file. Контекст и источник существующего job неизменяемы.
`POST /api/import-jobs/{id}/preview/` принимает только `mapping` — объект
поддерживаемое поле → существующий заголовок файла. Некорректный mapping400
не меняет сохранённый preview. Без mapping сохраняется выбранное соответствие
или применяется автоопределение; неизвестные заголовки возвращают preview с
ready=false, чтобы mapping можно было исправить отдельным preview.
Preview и confirm держат row lock ImportJob до конца транзакции и перечитывают
состояние после ожидания. IMPORTED/CANCELLED нельзя открыть preview повторно;
confirm разрешён только из PREVIEWED. Проверяются актуальные actor/CREATE/модуль,
исходные ограниченные байты и AV, mapping и строки, а не доверенные клиентом
preview/errors. Ошибка до commit откатывает CRM-записи, события, sync и audit,
сохраняя предыдущее состояние job для повтора. Scanner unavailable возвращает
503 temporary_service_failure с retryable=true, без импорта. Последовательный
повтор confirm завершённого job отклоняется400. Начальное состояние lead/deal
проверяется доменными creation services (AUD-20). Импорт заявки поддерживает колонку
`lost_reason`: LOST без причины, причина при другом статусе и неизвестный непустой
status дают row/field errors в preview и повторно на confirm. Пустой status — NEW.
Сервер создаёт время/автора потери и начальную историю атомарно с импортом.
Импорт сделки выбирает только активную открытую стадию; если её нет, ошибка
откатывает импорт и позволяет повтор после исправления конфигурации.
AUD-21: в изолированном PostgreSQL17 подтверждены ожидание блокировки вторым
confirm, откат после записи строки и финального audit, затем один успешный
импорт и отказ повтору. Откатившаяся попытка не оставляет CRM-записей, событий,
sync, audit или on_commit callbacks; ожидающий запрос перечитывает PREVIEWED.
Runtime-изменений сверх AUD-16 не потребовалось. Evidence и версия —
[AUD-21 checkpoint](../testing/task-state/PRIMARY-SESSION.md#aud-21-20261021--concurrent-import-rollback-and-recovery).
OFFICIAL-10 Inbox scope, 28.10: child DTO replies require current independent
VIEW. Write acknowledgements/status, Client duplicate confirmation and actual creation/
dedup logic remain. Inbox Task/Appointment idempotent replies resolve stored model/id
inside the same Business, apply current read scope and actor-aware serialization;
receipt JSON is retained, with no cached-body fallback for missing/foreign/invalid
resource. Generic other command callers keep their previous behavior and are not
newly certified. Pipeline/booking typed metadata copies follow the same read policy;
offered slot without saved Appointment remains parent workflow data. Checkpoint/report
OFFICIAL-10-INBOX-20261028 provides synthetic evidence and exact scope.

OFFICIAL-16, 28.10: Lead duplicate-check scopes related Lead DTOs before its
existing five-row limit; hidden messages/status/IDs are not serialized. Generic warning
is retained through an optional restricted-match boolean, without hidden count. Existing
Client duplicate projection is reused; internal matcher, public form writes,
legacy archived matching and provider behavior unchanged. Import Client writes follow
OFFICIAL-17 per-row CREATE/UPDATE and private-field policy. OFFICIAL-16-20261028 evidence.

FU-BE-03, 28.10: stored import duplicate DTOs are projected on every response using
the current reader's Client visibility, not the job creator's earlier authority.
Hidden/missing/foreign Client details become a generic warning; uploaded row payload,
summary, file-local Duplicate row N warnings and stored evidence remain intact.
Import matching and scanner behavior remain unchanged. Confirm Client writes now
additionally enforce current per-row CREATE/UPDATE and private-field policy (OFFICIAL-17). Current VIEW revocation
cannot re-release a stored duplicate contact. Form submission/activity copies use the
same projection. See FU-BE-03-20261028 checkpoint and local synthetic packet report.

FU-BE-02, 28.10: outreach preview/consent/recipient/failed appointment read
projections require current Client visibility before returning contact IDs/values,
personalized text or provider/evidence copies. Audience eligibility/counts, delivery,
consent writes and W1 STOP remain unchanged. Parent Lead/Deal CSV masks hidden Client
IDs and ready-export access includes Client policy/capability/scope in fingerprint;
files made under the previous fingerprint require regeneration. Existing CSV headers
and permitted values remain. Local synthetic checks in FU-BE-02-20261028 evidence.

OFFICIAL-13: appointment automation status also checks NOTIFICATIONS VIEW/capability
and current row scope before counts/top-eight failures. An unreadable linked Appointment
returns no appointment ID/navigation URL. Calendar URLs use the current readable linked
Appointment rather than saved identifier copies, including detached links. Client redaction remains independent. The
three-scenario response and delivery/retry behavior are unchanged. Notifications has
no module toggle in the current mapping; use of the shared guard does not add one.

OFFICIAL-05, 28.10: public lead-form and website-chat capture continue accepting
intake, but affirmative marketing flags cannot reset matched contact OPTED_OUT.
Both use the common helper's conditional write. New/unknown/already-IN explicit
consent behavior, aliases and channel independence remain. Existing Telegram/
WhatsApp inbound START and authorized management paths are unchanged; no message/
confirmation service or new re-consent standard added. W1 STOP remains separate.
Evidence and local controls: OFFICIAL-05-20261028 checkpoint and packet report.

OFFICIAL-11, 28.10: consent bulk-import-file XLSX delegates to the same bounded
read_xlsx_rows used by tabular imports, after bounded actual-byte read. Reader errors
are returned under file; no consent writes occur before complete valid normalization.
Header aliases, cell normalization, statuses/evidence, authorized Business/role and
CSV/JSON business flows unchanged. Resource-limit overflow is explicit, never silently
trimmed. API/control evidence: OFFICIAL-11-20261028 checkpoint and packet report.

AUD-22: XLSX проходит ZIP/XML preflight до openpyxl: размер разжатого архива,
compression ratio, число записей, dimensions и фактические координаты/число
строк/столбцов ограничены. Заниженные dimensions не обрезают данные. Превышение
даёт400 без частичного импорта; после исправления файла возможен новый upload.
Reader/iterator/workbook закрываются и при ошибке. Лимиты всех листов, включая
пустые строки, и значения env — [operations](operations.md#лимиты-xlsx-импорта).
Обычные роли/tenant/AV и доменные транзакции сохранены. UI mapping/errors/history
AUD-12a/b/c локально проверен30–31.10; описание и evidence приведены выше.
Версия и граница проверок — [AUD-16 checkpoint](../testing/task-state/PRIMARY-SESSION.md#aud-16-20261019--import-job-write-boundaries).

Public lead/widget ingress привязан к разрешённому business/form/channel,
ограничен validation/rate limits/origin policy и не раскрывает приватные CRM-данные.
Секретный API token не размещается в браузерном виджете; клиентские данные
и ответы провайдера недоверенные. Сообщение идёт через существующий Inbox flow.

Экспорт permission/capability/tenant-scoped: маленький CSV синхронно,
большой — `202` + `ExportJob`, polling и закрытый download. Worker повторно
проверяет доступ актёра и модуль. Defaults: sync 5000 строк, максимум 100000,
report range 366 дней, sync report 90 дней, stale job 900 секунд.
Очередь `reports_exports` и beat `exports.process_due_jobs` обязательны для
фонового пути; ошибки/stale видны в platform operations. Значения конфигурации
сверять с текущим кодом перед изменением среды.

Фоновый ДДС ставится через `POST /api/analytics/reports/cashflow/` с теми же
фильтрами, что у отчёта. Задача формирует CSV из подтверждённых движений CRM.
Готовая задача содержит число строк, суммы поступлений, возвратов и чистого
движения, валюту и SHA-256 файла. При превышении лимита файл не публикуется.
История и скачивание подчиняются текущим правам инициатора на финансовые
данные. Неизвестные остатки начала и конца сохраняются пустыми.

## Скачивание сохранённого экспорта — AUD-18

При генерации ExportJob сервер сохраняет fingerprint контекста доступа в
parameters_json и сверяет его до/после формирования CSV. Download проверяет
активного пользователя, Business, VIEW, capability и совпадение fingerprint.
Он включает actor, scope, доступные филиалы, состав команды и набор доступных
ID для OWN/TEAM; отчёты учитывают также права исходных ресурсов и область
показателей команды. Изменение контекста при генерации даёт FAILED без файла.
Изменение контекста после генерации или старый файл без fingerprint дают403:
нужно запросить новый экспорт. Полный отзыв Business/membership сохраняет404.
Неподготовленный файл по-прежнему даёт400. При отказе байты не выдаются и
успешный file_download audit не создаётся. Старые файлы не переписываются.

Это консервативная проверка равенства: расширение прав, изменение состава
доступных записей OWN/TEAM или филиалов тоже может потребовать нового экспорта.
Branch grants не становятся фильтром чтения общей клиентской базы; действующий
CRM-MB01 сохраняется. Приватные Client.notes дополнительно маскируются при
скачивании по текущей field policy (AUD-03). Fingerprint привязан к actor:
просмотр job платформой не разрешает скачивание файла другого исполнителя.
Уже скачанные копии и начатую передачу файла отозвать нельзя. Проверка не вводит
общую блокировку изменений прав на время HTTP streaming.
Локальная проверка и версия — [AUD-18 checkpoint](../testing/task-state/PRIMARY-SESSION.md#aud-18-20261027--current-export-download-authorization).
Рабочая БД, схема, live worker/storage и deployment не менялись.

## Синхронизация контактов WhatsApp Business App

При подключении в режиме Business App сотрудник отдельно разрешает перенос
контактов. По умолчанию опция выключена. Изменение требует права управления
интеграциями и доступа ко всем филиалам. Сервер привязывает выбор к подписанной
попытке Meta или к попытке и ревизии подключения YCloud и записывает действие
сотрудника в аудит. У существующих подключений разрешение по умолчанию отсутствует.
Обычное подключение WhatsApp API используется без импорта книги.

Принимаются подписанные `smb_app_state_sync` от Meta и
`whatsapp.smb.app.state.sync` от YCloud по проверенной привязке номера и WABA.
Для первой загрузки через YCloud клиент выбирает «Поделиться чатами» на основном
телефоне. Обработчик сохраняет имя и нормализованный телефон через
`WhatsAppBookContact` (миграция `integrations.0018`). Повторы обновляют ту же запись
привязки. Удаление скрывает источник и сохраняет отметку времени, чтобы старое
событие не вернуло строку. Успешно обработанные контактные payload очищаются.

`POST /api/outreach/campaigns/workspace-whatsapp-contacts/` читает поисковый запрос
из тела запроса, чтобы имя и телефон не попадали в URL, и выводит одну строку
на номер среди текущих привязок клиники. Доступ требует штатных прав рассылок и
просмотра контактов всего бизнеса и всех филиалов. При единственном совпадении
по телефону строка ведёт в карточку CRM. При общем номере CRM показывает
неоднозначность. Отдельный контакт не создаёт пациента, диалог, лид, уведомление,
BusinessEvent или согласие на рассылку. Список кампании по-прежнему использует
карточки CRM. Новых ключей окружения нет. Живое подключение, подписка webhook у
провайдера и импорт с телефона требуют отдельной проверки.

## Сервисные кампании клиники

В списке и карточке с `workspace=service` и в ответах сохранения
`workspace-draft` отсутствует поле `require_opt_in`. Клиент сервисной кампании
не управляет этой настройкой. Для нового запуска из сервисного мастера
отметка согласия не требуется. Явный отказ блокирует контакт и другие
карточки с тем же нормализованным номером WhatsApp в этом бизнесе.
Правило применяется и к ранее сохранённым черновикам. Уже подтверждённая
очередь использует сохранённый при запуске режим. Настройки прежнего API
кампаний действуют по их собственному контракту.

Ручные сервисные сообщения клиники доступны в отдельной вкладке рабочего экрана
`/app/outreach`. Черновик сохраняет ручной набор контактов и отдельный текст.
Правила поиска и доступов применяются при выборе и постановке в очередь; максимум
одна партия из 100 контактов. Подтверждение связано с версией черновика и проверенной
аудиторией. Отказ, изменение номера и отправитель проверяются
повторно. Фоновая доставка использует существующую очередь уведомлений.

Аудитория поступает из CRM в рамках доступного бизнеса и филиалов. В редакторе
видны последние четыре цифры номера WhatsApp. Причина исключения учитывает
выбранные номера даже на других страницах и после смены фильтров. Через
`workspace-audience` можно проверить одну карточку по `client` в той же области
доступа. Новая карточка может попасть в аудиторию с пригодным номером и без
явного отказа. Выбор существующей карточки после проверки дублей повторно
проверяет доступ, отказ и наличие пригодного номера.

`workspace-audience` принимает необязательный `source` из источников
`Client` для фильтрации видимой страницы, сохраняя расчёт ранее выбранных
идентификаторов отдельно. В мастере также доступны независимые границы
`last_visit_from`, `last_visit_to`, `last_campaign_from`, `last_campaign_to`.
Даты включительны в часовом поясе бизнеса. Последний визит определяется по
началу доступной завершённой записи, последняя рассылка — по `sent_at`
получателя со статусом `sent` в доступной кампании WhatsApp. Контакт без
подходящей истории исключается из отфильтрованного списка, а отдельный расчёт
уже выбранных получателей сохраняется. Для фильтра визитов нужно право
просмотра записей. Выборки учитывают бизнес, доступ к записям и кампаниям,
а также ограничения филиалов. Вкладка контактов получает из этой выборки
имя, филиал, маскированный номер и источник. Синхронизация источников
WhatsApp Business с этой книгой относится к следующему этапу.

`POST /api/outreach/campaigns/workspace-contact-import-preview/?business=…`
принимает `multipart/form-data` с полем `file`. Нужны права просмотра
кампаний и просмотра и создания клиентов. Штатный парсер проверяет CSV/XLSX
и пропускает байты через ClamD. Каждый лист содержит колонку телефона.
Предпросмотр сверяет телефоны с карточками в доступной области и на всех
листах файла, считает результаты по всем строкам и возвращает ограниченную
выборку с совпадениями и ошибками перед новыми номерами. Ответ
`private, no-store`. Файл, контакты и очередь не сохраняются.

Шаги «Сообщение» и «Проверка и запуск» используют
`POST /api/outreach/campaigns/workspace-message-preview/`. Сервер подставляет
имя выбранного допустимого получателя из аудитории. В ответ входят последние
четыре цифры его номера, настроенный номер отправителя и название, код и язык
шаблона. Запрос доступен с теми же правами и областью клиентов, что аудитория.
Он не сохраняет данные и не вызывает провайдера.

Постановка в очередь разрешается для подтверждённого шаблона Meta WhatsApp Cloud
и настроенного номера отправителя. В `workspace-message-preview` сервер
возвращает отдельные `readiness.sender_issue` и `readiness.template_issue`
с причиной блокировки или `null`, если соответствующая проверка прошла.
Проверка отправителя учитывает активный канал Meta, номер, его идентификатор,
доступность и срок действия локально сохранённых данных подключения и
переключатель отправки. Проверка шаблона сверяет одобрение, номер, код, язык
и точный текст. Этот предпросмотр читает настройки CRM без запроса к Meta,
записи в интеграцию и постановки в очередь. Сервер повторяет проверку перед
запуском и связывает подтверждение с проверенной
аудиторией, отправителем, точным шаблоном и персонализированным текстом.
Изменение этих данных требует повторной проверки. Для новых кампаний обработчик
доставки повторно сверяет номер отправителя, отказ и текст адресата перед
вызовом провайдера. Шаблон с именем требует заполненного имени каждого
допустимого получателя.
Оператор выпуска сверяет шаблон у провайдера и в серверной настройке
`OUTREACH_SERVICE_WHATSAPP_TEMPLATES`: объект `phone_number_id → external_template_name
→ language_code → точный текст с допустимой подстановкой {client_name}`. Пустая
настройка оставляет черновики и предпросмотр доступными. При выключенном
`WHATSAPP_ENABLED` мастер показывает причину блокировки, а worker завершает
ранее поставленное сообщение ошибкой без вызова транспорта. Тестовый ответ
транспорта не засчитывается как отправка.

Worker сохраняет идентификатор попытки до запроса Meta и идентификатор принятого
сообщения по ответу API. Подписанная квитанция привязывается к бизнесу, номеру
отправителя кампании и получателю. Раннее событие может сопоставиться по
идентификатору попытки, повторное не меняет итог, а поздний отказ исправляет
счётчик кампании. Статусы доставки и прочтения учитываются отдельно. Сообщения
без сохранённой попытки, включая исторические, сохраняют прежние данные.
Неопределённый исход после вызова Meta не запускает автоматический повтор.
Проверка на реальном номере, STOP и совместимость других провайдеров проводятся
отдельно.

## Принятые CRM-Market сценарии — 29.10.2026

Будущая граница CRM-D02/CRM-C21 из ТЗ§23 не возвращает весь ERP/write-back.
Решение владельца02.11: обмен CRM↔Market и кампании Market через CRM исключены
из текущего пилота; реализация после отдельного возобновления. Требования ниже
сохранены для дальнейшего развития, не являются gate пилотных каналов R03.
Опциональная проверенная связь Market legal entity↔CRM Business допускает
настроенный обмен заказами/статусами/документами и платёжными/возвратными фактами.
Нужны object/direction/source/purpose/version/actor/idempotency/correlation и
revoke/replay/reconciliation без sync-loop. Предлагаемые поля события — проект,
не уже согласованный endpoint. Market хранит подписанный оригинал; назначенная
CRM-роль получает разрешённый документ без обязательного Market-login через
защищённую повторную авторизацию. Полученный факт не второй manual receipt и
не команда подписи/refund; финансовая панель Market остаётся в Market.
Критерий AC-CRM — обе стороны, tenant/role/revoke/duplicate/outage/version и
история; готового нового транспорта/API/live evidence этим не объявлено.

Команда ведёт кампании Market через CRM: сегменты потенциальных/новых/действующих
участников, покупателей/поставщиков/агентов; invitation/onboarding/cart/repeat/
reactivation. WhatsApp/email/Telegram обязательны в этом отдельном scope,
Instagram желателен. Preview → малая стартовая группа → расширение по результатам;
тексты/сегмент/размер/критерии/бюджет и канал выбираются явно, не 50/200 по примеру.
Общий лимит — не более одного рекламного контакта человеку за семь суток по всем
кампаниям; сервисные сообщения отдельно. Current versioned consent/STOP проверяется
до launch/delivery; первый входящий и Market event не дают рекламного согласия.
Нужны reachable UI/continuation/errors/recovery без дублей и controlled receipts
AC-CAMPAIGN; W1/OFFICIAL/FU scoped guards не закрывают весь flow.
После ограниченных retries важной service-недоставки создаётся задача
ответственному; другой канал только разрешённый. Retry count/schedule, единый
recipient key и in-flight STOP/unknown — подготовка CG-05, не обещание отмены
уже отправленного HTTP. Telegram требует разрешённого контакта, email — своей
настоящей доставки. Клинический R03 не превращается в массовую рекламу.

Для BSP нужны capabilities и полный cost/eligibility/onboarding/WABA/number/
ownership/webhook/migration-to-Meta receipt. GREEN-API QR не принят как замена;
YCloud local text slice и подготовка Coexistence не подтверждают templates/reminders/media,
live Coexistence,
договорную/правовую пригодность или доставку двум клиникам. [Roadmap](roadmap.md#crm-d02--принятая-граница-связи-с-market-и-кампаний).

## Граница доказательств

Mock/eager/SQLite подтверждают локальную логику. Реальный provider, подпись,
доставка, rate limit, worker/Redis/PostgreSQL и recovery требуют отдельного evidence.
Проверять happy path, denied role, foreign tenant, masking, duplicate/replay,
timeout, revoked credential и возобновление. Не отправлять сообщения реальным
получателям и не менять provider data в обычной автоматической проверке.
Оставшиеся gaps — [acceptance](acceptance.md); target — [operations](operations.md).

Архив происхождения (не текущий rollout-план):
[blueprint](../../archive_docs/2026-10-07/docs/integrations/CONNECTOR_BLUEPRINT.md),
[provider rollout](../../archive_docs/2026-10-07/docs/integrations/provider-rollout.md).


ADMIN-05: SaaS card payments используют отдельный billing adapter (checkout,
authenticate_notification, lookup), а не merchant Connector. Redirect и payload
не подтверждают поступление: результат повторно читается у адаптера. Неопределённый
checkout запрещает вторую попытку до сверки; receipt и application сохраняются
отдельно, повторы идемпотентны. Реальный adapter не выбран; FakeCard доступен только
в изолированных тестах. Нет BusinessEvent/AI-trigger, отправки писем или реальных денег.
Оставшиеся provider/live требования — [паспорт](../pre-production/subscription-usage.md).


## OFFICIAL-17 Client mutation authority in import, 28.10.2026

OFFICIAL-17, 28.10.2026: Client import writes now distinguish current UPDATE
for existing matches (including archived/no-op) from CREATE for new Clients, under
the existing object policy. Shared Client notes write rule is reused by API/import;
proposed fields are validated before mutation. Client/Lead/Deal sheets use the same
Client boundary/current request actor; legacy direct row calls use job.actor, no actor
fails closed. Fill-only matching, duplicate warning, archive state and atomic rollback
remain. Existing ImportJob CREATE admission remains, not an update-only upload feature.
27 new tests within103 affected and combined1040 PASS/no skips; syntax/system/drift/
diff/reverse PASS. HEAD98925b67 + previous WIP/16 closed findings + patch, local only.
Evidence OFFICIAL-17-20261028 checkpoint and output/security-remediation-20261028/
client-import-update-permission/fix-report.md. Current OWN/TEAM UPDATE semantics for
unowned Client retained exactly; no new ownership rule or production certification.

### YCloud history preparation, 19.11.2026

The earlier YCloud history exclusion is superseded for signed text history events.
`whatsapp.smb.history` routes inbound/outbound records by the verified WABA and
business number and reuses the WhatsApp history importer. Import does not create
unread activity, open an API service window, send messages or invoke AI/CRM
automation. Replays and app echoes share message identity; current live records
are not overwritten by older history. Media content remains unavailable.
Progress-only events without WABA/number cannot be safely assigned to a business;
they do not produce a tenant completion state. Setup shows actual imported counts,
pending work and existing retry controls, not a claimed complete archive.
New unbound WhatsApp channels can choose YCloud when server configuration is ready;
connected and paused channels cannot be replaced through this signup operation.
No schema or credential changes. Partner approval, deployment, server secrets,
webhook delivery and real handset authorization remain separate live acceptance.
[Preparation and checks](../testing/evidence/ycloud-coexistence-20261109.md#2026-11-19-history-import-preparation).

### Повторная доставка ответа на анкету агента

После проверки подписи и маршрута обработчик YCloud сверяет сообщение
внутри бизнеса, бота, канала и отправителя. Пока идёт сбор данных, тело
анкеты шифруется до сохранения события. После окончания сбора повтор
с тем же идентификатором сообщения и новым идентификатором события
маскируется по признаку приватного ввода в Inbox. Совпадение внешнего
идентификатора события у разных проверенных подключений не исключает
входящее второй организации. Старые события автоматически не переписываются.

### Новые входящие вложения YCloud

Подписанное событие с действующей привязкой создаёт одно сообщение Inbox по
идентификатору WhatsApp. Отдельная задача `integrations.process_ycloud_media`
скачивает оригинал только с API YCloud без редиректов. Ссылка хранится в шифрованном
виде до скачивания или исчерпания попыток. Квота хранилища и размер ограничены
настройками CRM. Если YCloud передал SHA-256, worker сверяет его до сохранения.
Оригинал доступен в Inbox после антивирусной проверки и проверки прав на диалог.
Скачивание и защита оригинала работают при выключенном распознавании.

Голосовые до 60 секунд проходят через действующий адаптер распознавания речи.
Изображения и сканы читаются OCR. PDF обрабатывается по первым трём страницам,
XLSX по первым 20 строкам активного листа. Для видео и GIF используется первый
кадр. Также поддерживаются текст DOCX, TXT и CSV. Для контакта и геопозиции
Inbox отображает структурированные данные из события. Если формат не поддержан
или содержимое не прочиталось, оператор видит статус и может скачать чистый оригинал.
Обработка не применяется к импорту старых сообщений, эхо из Business App или
медиа прямого подключения Meta. [Срез реализации и проверок](../testing/evidence/ycloud-coexistence-20261109.md#2026-12-02-live-inbound-media-implementation).

### YCloud visit confirmation — local implementation, 30.11.2026

On the current WhatsApp channel, enable the existing customer Actions mode and
automatic booking. With the YCloud confirmation route enabled, the default
new-client intake requires `full_name`. Explicitly selected fields still apply. Name
collection runs after a customer chooses an offered slot and before writing
the new client and visit. The intake response is protected by the existing
booking contact encryption. No patient fields beyond name are needed for this
scenario. Existing contact matches retain their data.

Only the standard appointment **confirmation** scenario can use this YCloud
route. The server setting `YCLOUD_VISIT_CONFIRMATION_TEMPLATES` maps a connected
WABA ID to `{"name": "appointment_confirm", "language": "ru"}`. Empty by default.
Configure an approved UTILITY template on that WABA with body parameters in this
order: visit date, local time, address. Its first button must be QUICK_REPLY
with the localized confirmation label. Suggested copy: «Подтвердите, пожалуйста,
визит на {{1}} в {{2}}. Адрес: {{3}}.» The template, including its language, is
managed in YCloud. Editing the local plain-text copy does not modify it.
Ordinary reminders and campaign delivery stay outside this route.

The dispatch reserves a local request before HTTP. A YCloud queue acknowledgement
does not count as sent. Signed receipts can settle uncertainty, and an attempted
request cannot be blindly resent. The button UUID is scoped to the sender,
connected WABA revision, notification and exact visit version. A quoted positive
text can also match the known outbound WAMID. Bare affirmative WhatsApp texts
on a YCloud route never update the nearest appointment. A repeat or stale click
after cancellation/transfer does not mutate the visit. Existing signed Inbox
webhooks and Coexistence continue to use the same connection.

Activation requires the migration, operator-configured template and an authorized
handset test. No template submission or deployment is implied.
