# QA critical access follow-up — 21.11.2026

## CRM roles/access — owner continuation 27.11.2026

Scope: finish the role/action/screen/API/record/branch/Business matrix, ordinary
browser login and direct URLs for owner/admin/manager/operator/specialist/custom
and doctor/assistant/reception/head; reproduce and minimally fix only violations
of approved access rules. No expansion of permissions without an owner decision.
Prior first report: code/configuration inventory plus reception UI and 70 isolated
tests PASS → missing all-role reachable scenarios → evidence-first continuation.
Canonical root C:/Users/user/Desktop/PlatformaCRM, branch codex/ui-testing-toolkit,
starting HEAD b98a5a61; existing auth/medical/forms/UI WIP belongs to other work.
Reuse businesses/access, branches/access and medical role/basis services. Initial
gap is evidence/environment, not a demonstrated code defect. Skills: access review
and verification; Anti Slop during, preserve existing UI, no redesign. Acceptance:
normal login, allowed and denied direct pages, own/assigned/foreign records,
Business/branch isolation, assistant acceptance/revocation, separate clinical
confirmation/signature/issuance. Isolated mutable fixtures only; working database
configuration inspection uses a read-only transaction. No CI, deployment, working
database migration or other-chat WIP changes. Focused backend regression before
dependent fixes; affected suites/system/drift and reachable UI on changed paths;
build/types only if frontend changes. Full-access and forced authentication are
not browser acceptance. Detailed results follow here; no parallel backlog.

### Матрица фактического доступа — 27.11.2026

Это срез реализации и локальных проверок, не новое правило выдачи прав.
`B` — свой Business, `T` — действующие участники своей команды, `O` — собственная
или назначенная запись по правилам ресурса. VIEW, CREATE, UPDATE и управление
проверяются отдельно. Пользователь должен оставаться активным участником B;
кастомная роль, включённость модуля, поля и доменное состояние добавляют ограничения.
CRM-роль `doctor` из compatibility не является медицинским назначением doctor.
Медицинские строки описывают разрешённые действия при явно выданном action и
действующем основании, а не автоматический комплект прав по названию роли.
Синтетические medical fixtures выдают все допустимые для соответствующего kind
действия через штатные role services (doctor/assistant OWN, reception/head B).
Фактическая конфигурация рабочей acceptance-клиники уже: у её врачей нет SIGN/ISSUE.

| Роль / назначение | Действия и область записей | Экран и API | Филиал / клиника, отказ и доказательство |
| --- | --- | --- | --- |
| owner | CRM wildcard MANAGE в B; управление сотрудниками/ролями. Это не медицинское полномочие | `/app/dashboard`, `/app/appointments/:id`, `/app/settings`; `/api/clients/`, `/api/appointments/`, `/api/team/members/`, `/api/branches/` | Все филиалы собственного B. Чужой клиент 404, чужая клиника medical 403. Прямой `/app/documents/patients` показывает отказ; backend registry/clinical 403 |
| admin | CRM wildcard MANAGE в B; ограничения делегирования и филиала сохраняются | `/app/business/staff`, `/app/appointments/1`, `/app/documents/patients`; те же CRM API | В тесте только филиал A: административная карточка открыта, клинический блок закрыт. UI реестр закрыт, API clinical/registry 403. Создание специалиста видно; общая конфигурация не получает all_branches автоматически |
| manager | Клиенты VIEW/CREATE/UPDATE B; leads/deals VIEW/UPDATE T, CREATE B; appointments VIEW/CREATE/UPDATE B; задачи VIEW/UPDATE T, CREATE B; payments VIEW/CREATE, analytics VIEW; conversations MANAGE B | `/app/tasks/3`, `/app/tasks/2`, `/app/documents/patients`; `/api/tasks/:id/`, `/api/clients/`, `/api/appointments/` | Задача оператора своей команды открыта с действиями; задача другого специалиста недоступна по URL и API 404. Клиника B, запись в разрешённых филиалах. Нет автоматического team.manage/медицинского доступа |
| operator | Клиенты VIEW B, UPDATE O; leads VIEW/CREATE B, UPDATE O; appointments VIEW/CREATE/UPDATE B; conversations VIEW/CREATE B, UPDATE O; задачи CREATE/VIEW/UPDATE O | `/app/tasks/3`, `/app/tasks/4`, `/app/documents/patients`; `/api/tasks/:id/`, `/api/appointments/`, `/api/clients/` | Своя задача открыта, чужая недоступна по URL/API. Медреестр закрыт. У Client нет владельца: существующая семантика UPDATE для unowned Client сохранена, это прямо согласовано в access.md; не выдавать её за нарушение |
| specialist | Клиенты VIEW B; leads VIEW/UPDATE O; appointments VIEW/UPDATE O; задачи CREATE/VIEW/UPDATE O | `/app/appointments/2`, `/app/appointments/1`, `/app/tasks/2`; `/api/appointments/:id/`, `/api/tasks/:id/` | OWN приёма определяется Resource.linked_user. Свой приём открыт без клинического блока; чужой URL недоступен, API 404. responsible_user сам по себе не даёт OWN. Медицинского назначения нет |
| custom | Явные RolePermission перекрывают профиль; отсутствующая пара resource/action наследуется от member.role | `/app/patients/1`, `/app/appointments/1`; `/api/clients/`, `/api/clients/1/`, `/api/appointments/1/` | Тестовый оператор с явным clients.VIEW deny: UI 403, API список 200 с 0 строк, detail404. Приём доступен по базовой роли, имя пациента скрыто. Не считать HTTP200 пустого списка утечкой |
| specialist + medical doctor | Своё клиническое рабочее место при наличии точного медицинского права и основания; черновик CREATE/UPDATE. APPROVE версии шаблона не даётся врачу | `/app/appointments/1`, `/app/settings#medical-templates`; `/api/medical/encounters/workspace/`, `/api/medical/encounters/versions/:id/`, `/api/medical/document-templates/` | Медицинские и CRM-филиалы пересекаются. Свой workspace200; чужой приём404. Через UI сохранены жалобы, проверена перезагрузка; личный шаблон отправлен руководителю. Подписание, подтверждение и выдача — отдельные команды, не следствие сохранения |
| specialist + medical assistant | Личный аккаунт; invitation конкретного приёма → личное принятие → черновики этого приёма. Нет APPROVE/SIGN/ISSUE/EXPORT | `/app/medical/assistants`; `/api/medical/appointment-assistants/mine/`, `/:id/accept/`, `/:id/workspace/`, `/:id/revoke/` | Pending показывает только приглашение, после UI accept — назначенное рабочее место. Общий `/app/appointments/1` и медреестр остаются закрыты. Workspace проверяет действующую роль, филиал и приглашение заново, включая отзыв |
| operator + medical reception | Регистрация/идентификация пациента и поручения своего филиала; ISSUE только отдельным разрешением и по правилам готового комплекта. Не чтение клинического текста | `/app/medical/reception`, `/app/appointments/1`, `/app/documents/patients`; `/api/reception/booking-requests/`, `/api/medical/document-grants/` | UI поручений филиала A открыт, административная карточка открыта без клинического блока; registry/clinical403. Пустая очередь не доказывает исполнение поручения или выдачу документа |
| admin + medical head | Управление/утверждение медицинских шаблонов; медицинское подтверждение — отдельное точное право/основание. Не становится лечащим врачом чужого приёма | `/app/settings#medical-templates`, `/app/appointments/1`, `/app/documents/patients`; `/api/medical/document-templates/pending-reviews/`, `/versions/:id/decision/` | Через UI рассмотрена и утверждена версия другого автора. Врач не видит кнопки утверждения. Clinical чужого приёма403; реестр200 с0 строк, клинический блок чужого приёма закрыт. Это не blanket-доступ ко всем картам |

Общие детали области: задачи доступны для VIEW также автору/наблюдателю, но это
не выдаёт UPDATE чужой назначенной задачи. TEAM без действующих команд сужается
до себя. BranchAccess ограничивает работу/запись; общая CRM-история B не исчезает
из-за отсутствия права записи в филиале. Явный пустой grant отличается от отсутствия
grant: последнее сохраняет согласованную совместимость primary/default branch.
Owner не получает клинических полномочий только из-за собственности бизнеса.
Для фактического owner действует отдельная owner-ветка `can()`; правило приоритета
кастомной CRM-роли относится к обычным memberships, не отзывает собственность B.

| Отдельное медицинское действие | Роль / основание | Экран / API | Отказ / граница доказательства |
| --- | --- | --- | --- |
| Завершение приёма | Основной врач с текущими правами, филиалом и основанием; заполненность и обязательные документы проверяются отдельно | Карточка `/app/appointments/:id`, «Завершить приём»; encounter completion services | Врач завершил приём по прямому URL; разрешения и отказы backend подтверждены. См. локальную приёмку ниже |
| Временное исправление | Утверждённое разрешение ровно на целевой encounter/document на24ч; текущее UPDATE/филиал остаются обязательны | Карточка записи/документа; `/api/medical/documents/versions/:id/correction/` | HTTP со входом врача и head: approve, save и revoke проверены. Панель не подключена в текущем UI; см. локальную приёмку ниже |
| Подтверждение медицинских сведений | Назначенный head с точным APPROVE и отдельным основанием; не административный руководитель | Review конкретной версии; отдельные head-confirmation services | kind gate и focused suites; утверждение шаблона реально выполнено в UI, это не утверждение всех документов/сведений пациента |
| Подпись и выдача | SIGN и ISSUE отдельно; ассистент не имеет обоих, reception может иметь ISSUE готового комплекта без чтения клиники | Документ/выдача; signing services, `/api/medical/document-grants/` | Ролевые проверки локальной подписи и выдачи завершены на backend. Границы браузерной и внешней приёмки даны ниже |

### Исторические compatibility values

Эти профили отдельно от пяти базовых; автоматическая миграция/расширение не выполнены.

| Значение | Фактические права | Экран / API и основание |
| --- | --- | --- |
| staff, doctor | Клиенты VIEW B, приёмы VIEW B / UPDATE O, leads VIEW/UPDATE O, задачи VIEW/UPDATE O без canonical CREATE | `/app/appointments/1`, `/api/appointments/1/`; более широкий исторический VIEW намеренно сохранён в LEGACY_SPECIALIST_PERMISSIONS. Ни один не получает медицинскую роль |
| marketer | Клиенты VIEW B, leads VIEW/CREATE B, analytics VIEW, automations VIEW/CREATE/UPDATE B; AI outreach execute B | `/app/patients`, `/app/analytics`; `/api/clients/`, `/api/appointments/1/`. Не базовый профиль приёма; клинические данные закрыты |
| accountant | Клиенты/analytics/billing VIEW B; личные уведомления; AI analyst VIEW | `/app/patients`, `/app/analytics`; `/api/clients/`, `/api/appointments/1/`. Название не означает payment.CREATE или клинические права |
| support | CRM VIEW B для clients/leads/deals/appointments/conversations; личные уведомления/AI suggestions | `/app/appointments/1`, `/api/appointments/1/`. Нет UPDATE приёма или медицинской роли |

`business_manager`/`business_operator` нормализуются к manager/operator в коде;
это compatibility aliases, не дополнительные назначения.

Все пять compatibility-профилей проверены отдельными обычными UI-входами:
staff/doctor/support открыли административную карточку чужого приёма без
редактирования и без клинических данных; marketer/accountant получили403 на этот
URL и открыли разрешённый список пациентов. Скриншоты каждого профиля просмотрены.
Они не смешаны с медицинскими doctor/assistant/reception/head.

### Остальные CRM-ресурсы: граница проверки

Ниже — чтение действующего ROLE_PRESETS, не новый end-to-end PASS каждой функции.
owner/admin имеют wildcard MANAGE B, но команды дополнительно проверяют доменные
условия и делегирование. Неуказанное право запрещено; явная кастомная permission
может изменить результат. Эти строки дополняют основные сценарии выше.

| Ресурс / действие | manager | operator | specialist | Экран / API |
| --- | --- | --- | --- | --- |
| settings | VIEW B | нет | нет | `/app/settings`; собственные медицинские workspace-access могут отдельно открыть соответствующую секцию без settings.UPDATE |
| team / billing / integrations / audit_logs | нет | нет | нет | Сотрудники/тариф/подключения в настройках; `/api/team/members/` возвращает пустую разрешённую проекцию при отсутствии VIEW, не разрешает MANAGE |
| notifications | VIEW/UPDATE B | VIEW/UPDATE O | VIEW/UPDATE O | `/app/notifications`, `/api/notifications/`; личные настройки уведомлений не передают доступ к данным чужого события |
| automations | нет | нет | нет | Конфигурация автоматизаций требует своего права и филиального scope; marketer имеет VIEW/CREATE/UPDATE B |
| ai_assistant | VIEW/SUGGEST/EXECUTE B | VIEW/SUGGEST O | VIEW/SUGGEST O | `/app/ai-agents`; право предложения не равно выполнению, изменение CRM повторно проходит доменную авторизацию |
| ai_analyst | VIEW/SUGGEST B | нет | нет | Аналитические агенты; accountant имеет только VIEW B, marketer VIEW/SUGGEST B |
| ai_pipeline | VIEW/SUGGEST B, EXECUTE O | VIEW/SUGGEST O | нет | Pipeline-агент; APPROVE/MANAGE не следуют из SUGGEST/EXECUTE |
| ai_outreach / ai_automation | нет | нет | нет | Outreach у marketer VIEW/SUGGEST/EXECUTE B; AI_AUTOMATION только явно выданные права/wildcard |

### Дополнительные фактические запреты и переходы

`api_boundaries.py`:82 обычных HTTP-пробы PASS в disposable runtime. Для десяти
основных профилей проверены PATCH чужого филиала (owner200, остальные403/404),
чужая клиника/филиал403/404, clinical reception вне разрешённого филиала403,
PATCH задачи специалиста (owner/admin/head/сам specialist200, остальные403/404),
решение по шаблону (только head допускается до состояния версии; остальные403),
точный assistant workspace (только приглашённый assistant200).
Для пяти compatibility-профилей проверены VIEW/UPDATE приёма, отсутствие clinical
и чужой Client404. Врач отозвал приглашение200; прежний assistant workspace403.
UI после обычного повторного входа показывает «Доступ отозван» без кнопки открытия.
Автор шаблона после повторного входа видит «Версия утверждена» и комментарий
руководителя именно у версии1; дальнейшее изменение создаёт новую версию.
Полный результат: `output/roles-access-20261127/api-boundaries.json`.
Первый harness ожидал только403 на hidden branch, получил корректный404; уточнён
допустимый контракт отказа403/404. Повторные входы дали429; Retry-After выдержан,
rate limit не отключался. Ни один разрешающий ответ не переклассифицирован в отказ.

### Среда и граница доказательств

- Рабочая `dental-acceptance-local` сверена только read-only: owner без медицинского
  назначения, head, два doctor, reception, assistant; dev full-access выключен.
  Врачи там имеют VIEW/CREATE/UPDATE, а не автоматические SIGN/ISSUE. Ресепшен имеет
  отдельную кастомную CRM-роль. `dental-demo-local` с обходом не использована для PASS.
- Первый срез изменений тестовых данных и много-ролевых входов выполнен в disposable
  SQLite через `scripts.codex_verify.isolated_runtime`; повтор — в отдельном
  PostgreSQL, описанном ниже. Канонический source; Business1/2,
  филиалы A/B/foreign, синтетические аккаунты и содержимое. Это не изменения рабочей БД.
  Медицинский модуль включён штатным release flag; full-access и forced-auth в браузере
  не использованы. Вход через обычные CSRF/token и форму, с сохранённым rate limit.
- В многопоточном disposable сервере клинические чтения получили503; отдельный
  запрос200. После перехода только этого сервера в `runserver --nothreading` обычные
  UI запросы/сохранение прошли. Этот диагностический обход не принят как итоговая
  приёмка: далее те же проблемные экраны повторены на отдельном PostgreSQL17 с
  обычной многопоточной обработкой. Защиты и ролевые проверки не сняты.
- Скриншоты отказов owner/admin/manager/operator/specialist/custom, приглашения и
  рабочего места assistant, reception/head и рабочего места doctor визуально
  просмотрены в Chrome. Источник кадров — текущая беседа; постоянные PNG не сохранены.
- HTTP матрица:160 запросов, обычные логины десяти ролей; все чужие Client404,
  чужой medical Business403, foreign assignee400; создание собственной задачи201.
  team list200 для manager/operator/specialist/custom/doctor/assistant/reception
  содержит0 строк, а не список команды. Owner/admin/head содержат разрешённые строки.
  Результат: `output/roles-access-20261127/api-matrix.json` (локальный ignored artifact).
- Первый focused запуск:70 PASS (`apps.businesses.tests_access`,
  `apps.medical.tests_role_access`, `apps.medical.tests_assistant_access`). Дополнительный:
  65 PASS за 22.249s (`apps.branches.tests_access`, `apps.medical.tests_appointment_access`,
  `tests_assistant_acceptance`, `tests_assistant_lifecycle`, `tests_assistant_api`,
  `tests_correction_access`, `tests_template_review_api`, `tests_role_api` в apps.medical).
  `manage.py check` и `makemigrations --check --dry-run` PASS, drift нет.
  Log: `output/roles-access-20261127/backend-gate.log`. Unit/API tests используют
  свой isolated test DB и местами force_authenticate; их не называют обычным UI-входом.
- Подтверждение, подпись, выпуск и временное исправление не объединены в одно право.
  Existing correction/access suites проверяют exact target/24h/expiry/revocation;
  реальная подпись и выдача внешнему пациенту этим аудитом не сертифицированы.
- QA020 имеет scoped unavailable/retry evidence в этом же checkpoint; QA023/024
  сохраняют прежнюю локальную приёмку. QA025–027: текущие scoped проверки не закрывают
  исходные инциденты без исходной версии/сессии/MFA, resource.linked_user/branch,
  даты/конфигурации/резерваций. Правила не расширены ради воспроизведения старого отчёта.


### Итог локальной приёмки и воспроизводимость

На отдельном PostgreSQL17 (новый собственный cluster в TEMP, loopback, отдельный
порт, database `acl_roles`) повторены160 HTTP-проб основной матрицы и82 пограничные
пробы: PASS. Логи результатов: `output/roles-access-20261127/api-matrix-pg.json`,
`api-boundaries-pg.json`. Дополнительно24 параллельных чтения (6 workers) clinical
appointment-context/version/managed-assistants: все200; `pg-concurrent.json`.
Обычный многопоточный runserver, без отключения авторизации/аудита. UI doctor:
повторный обычный вход → приём → сохранение → reload сохраняет новое значение,
без503. UI assistant: новый ordinary login → приглашение2 → accept → workspace
открыт; после API revoke обновление уже открытого workspace закрывает доступ и
показывает сообщение об отзыве, reload оставляет только «Доступ отозван».
Создание документа без подходящего разрешённого шаблона показало штатное пустое
состояние; сохранение документа ассистентом в браузере здесь не заявлено.

Первый перенос synthetic fixture в PostgreSQL остановился на Windows encoding;
после UTF-8 выявилась потеря microseconds стандартным dumpdata. Encrypted metadata
отвергла такую версию503. В test harness восстановлены точные DateTimeField из
исходной одноразовой SQLite, повторный import и проверки прошли. Рабочая БД,
crypto/integrity rules и продуктовый код не изменялись. Это не сертификат переноса
рабочей БД. Ранние неуспешные попытки сохранены в postgres-runtime.log.

Команды в каноническом root через `.venv/Scripts/python.exe`:
`output/roles-access-20261127/runtime.py` (launcher/isolated_runtime),
`api_matrix.py`, `api_boundaries.py`; отдельный native cluster —
`postgres_runtime.py resume`, затем `pg_checks.py`, `api_matrix_pg.py`,
`api_boundaries_pg.py`. Fixture scripts/logs остаются локальными ignored artifacts;
секреты и реальные пациентские данные в документацию не помещены.
Исходный `input-hashes.json` и итоговый `final-input-hashes.json`: проверенные
backend ACL inputs не изменились; изменился чужой routeGuards.tsx (поверхности
403/503), его итоговые прямые URL проверены текущим Chrome. Не заявлять этот
snapshot проверкой всех параллельных auth/medical/UI изменений.

Результат: завершена матрица базовых/custom/medical/compatibility ролей и локальная
проверка указанных разрешений, отказов и оснований. Доказанных нарушений утверждённых
ACL-правил в этом срезе не найдено; продуктовые исправления и расширение прав не
потребовались. Изменения этой задачи — только этот раздел evidence и запись STATUS.
Не закрываются чужие активные QA/form057/form058 работы, исходные QA025–027 без
контекста, внешняя подпись/выдача и перечисленные выше непроверенные полные flows.
Contract/spec/passport/README не меняются: продуктовые права и release status не
изменены, нового roadmap-этапа нет. Build/types не запускались только ради Markdown.
Документационные проверки: task-owned diff hygiene, ссылки и согласованность;
локальная приёмка без CI и deployment.

Публикация: после fetch origin/main исходящий диапазон содержит11 чужих ранее
созданных коммитов 975341c8…b98a5a61 (CRM/QA/Formy). Эта задача не подтверждала
и не получила полномочий интегрировать весь диапазон; normal-push не выполняется.
Сохраняется только локальный task-owned docs commit, без чужих staged hunks.
Собственные frontend/backend и PostgreSQL-процессы остановлены после приёмки;
порты проверены свободными, чужие процессы не останавливались.

### Локальная приёмка прав завершения, исправления, подписи и выдачи

Дополнение к матрице выше по согласованным правилам стоматологической спецификации
D05, D06, D08, §22.6 и уточнениям об авторстве, подписи и исправлениях. Снимок
`d962397e` с текущими локальными изменениями других задач. Данные синтетические,
рабочая БД не использовалась. Фактические назначения описанной выше локальной
клиники не менялись.

| Действие | Кому и на каком основании | Экран / API | Проверенные ограничения |
| --- | --- | --- | --- |
| Завершение | Основной клиницист с действующими UPDATE, филиалом и основанием лечения. Сервер проверяет критерии заполнения, обязательные документы и текущую ревизию | Карточка приёма; GET `/api/medical/encounters/:id/completion/`, POST `…/complete/` | Owner без медназначения получает 403 даже при прямом API-запросе. Другой врач и head без назначения основным клиницистом не завершают. Отзыв UPDATE, чужой филиал/клиника и обход через календарь отклоняются. Завершение согласованно переводит Encounter и Appointment в финальные состояния |
| Временное исправление | Основной врач запрашивает доступ к своей конкретной записи/версии; уполномоченный head нужного филиала рассматривает заявку. После одобрения врач редактирует только цель с текущим UPDATE, в пределах 24 часов | Карта пациента, панель исправлений; `/api/medical/correction-access/`, `/:id/review/`, `/:id/target/`, `/:id/save-draft/`, `/:id/close/`, `/api/medical/documents/versions/:id/correction/` | Врач не одобряет собственную заявку, owner без медроли не одобряет. До одобрения, по истечении, после отзыва и для другой цели доступ закрыт. Исходная финальная версия сохраняется; новая проходит собственное подтверждение и необходимые подписи |
| Подпись | Явное SIGN, свой шаг в порядке подписантов и основание для точной версии. Врач подписывает как основной врач; head подписывает свой шаг, когда он нужен по виду документа | Окно документа и PDF для подписи; `/api/medical/documents/versions/:id/{prepare-signing,start-signing,advance-signing,signing-pdf}/` | UPDATE и APPROVE сами по себе не дают SIGN. Head не замещает врача, ассистент и ресепшен не подписывают. Отзыв SIGN, другой Business, карантин/подмена байтов и просроченная ревизия отклоняются. Проверены точные байты и предотвращение повторной записи подписи |
| Выдача по коду | Явное ISSUE и CRM VIEW пациента в доступном филиале. Врач с разрешением или ресепшен с отдельно выданным ISSUE может оформить доступ; активация требует финализации каждой точной версии и проверки получателя | Блок выдачи в карте пациента; `/api/medical/document-grants/`, `/by-client/`, `/:id/transition/`; портал `/api/medical/portal/:slug/` | Без ISSUE, при чужом филиале/клинике и без готовой версии активация закрыта. Ресепшен может работать с метаданными выдачи без клинического VIEW. До активации, после отзыва, по истечении 72 часов и для чужого получателя файл недоступен |

**Backend.** Изолированный SQLite: `manage.py check` и `makemigrations --check --dry-run`
прошли. В 17 выбранных модулях `apps.medical.tests_*` прошло 85 из 97 тестов,
12 PostgreSQL проверок пропущены в SQLite. Проверены сохранность при отказах и
откате, разграничение ролей и филиалов, неизменность исходной версии, отзыв и
доступ получателя к точному PDF. В отдельных API проверках используется
`force_authenticate`; ролевые ограничения проверяет сервер, вход через экран
этими тестами не проверяется.

**PostgreSQL 17.** 45 тестов прошли в отдельном локальном кластере, включая
конкурентное завершение, исправление, подпись и активацию/отзыв выдачи.
Четыре дополнительных теста проверили операции под CRM owner, admin, manager,
operator, specialist без медназначения и под отдельными medical doctor,
assistant, reception, head. Врач завершил свой приём и получил доступ к разрешённой цели исправления.
Ресепшен с ISSUE создал выдачу. Первая попытка активации до готовности получила
конфликт; после финализации врачом активация ресепшеном прошла. В первом прогоне
дополнительного теста готовая версия отсутствовала; на повторе проверены оба
исхода. Локальный PostgreSQL остановлен после прогона.

**Обычные сессии и браузер.**

- Врач по прямому `/app/appointments/:id` увидел незаполненные требования без
  возможности подтвердить завершение. После сохранения и подтверждения сервер
  вернул 200. После перезагрузки статус «Завершена» сохранился, медицинский блок
  закрылся для закончившегося основания записи. Пройден локальный
  `lifecycle-direct.spec.ts`, снимок результата просмотрен. Штатный старый
  Playwright сценарий ожидал контейнер календаря и завершился таймаутом.
- Врач и head вошли под отдельными аккаунтами. В `lifecycle-correction-http.spec.ts`
  врач запросил разрешение, получил 403 до одобрения и 403 на попытку согласовать
  свою заявку. После одобрения head срок составил ровно 24 часа; врач прочёл
  цель и сохранил исправление (200), head получил 403 на чтение её текста
  при попытке воспользоваться разрешением врача. После отзыва head врач снова
  получил 403. **Приёмка UI исправления открыта:** оба штатных теста остановились
  на входе в панель. В текущем чужом WIP из `PatientAdministrationPanel.tsx`
  удалено подключение `CorrectionAccessPanel`; других вызовов панели нет.
- В `lifecycle-head-http.spec.ts` обычная сессия врача с SIGN получила 403
  на шаге медруководителя. Обычная сессия head подписала на своём шаге (200);
  тестовая сессия документа завершилась. Штатный браузерный тест head остановился
  на старом модальном маршруте карты клиента. Шаг head подтверждён через HTTP.
- В `lifecycle-sign-issue.spec.ts` врач через текущую страницу создания
  документа подготовил PDF, прошёл локальную проверку файла, подписал и
  финализировал документ, создал и активировал доступ. Портал вернул 403 до
  входа по коду. В отдельной сессии получатель получил 200 и тот же PDF байт в
  байт. Проверены совпадение предпросмотра, скачивания и печатного PDF;
  просмотрены снимки подписи врача и портала. Подготовка тестовых данных и
  результат локального сканирования заданы существующей изолированной фикстурой.
  Для ресепшена создание и активация подтверждены серверным тестом PostgreSQL.

Для браузера использованы отдельные экземпляры SQLite из чистого мигрированного
снимка, обычный вход под личными тестовыми аккаунтами и действующие Playwright
конфигурации `completion`, `correction-access`, `final-correction`, `signing`.
Первые старты браузерного стенда не уложились в 180 секунд подготовки; их результаты
не засчитаны. Подстановка 403/503 в отдельных сценариях служит проверке поведения
UI; реальные отказы подтверждены отдельно в backend тестах. Подпись и выдача
проверяются с изолированными синтетическими адаптерами. Реальная ЭЦП, физическая
печать и внешний канал доставки за пределами локальной приёмки.

Логи, снимки экрана и дополнительный тест ролей лежат в локальном ignored каталоге
`output/roles-access-20261127/`. Основные прогоны: `lifecycle-gate.log`,
`lifecycle-pg.log`, `lifecycle-focused-*.log`, `lifecycle-direct.log`, `lifecycle-correction-http.log`, `lifecycle-head-http.log`, `lifecycle-sign-issue.log`. Публикация возможна после разрешения ранее зафиксированного чужого исходящего диапазона; CI и развёртывание не запускались.

## Q1 follow-up 26.11.2026 (in progress)

### Bundle follow-up authorized 26.11

Measured result (same installed lock SHA256
fa6f3aa6b2e6bbb77a20445c24b1ef9ef8ecddf570006dcdec22913d348ea0f0,
Node24.18.0, same isolated environment/production config): final emitted app-shell
origin/main2a41a9b2 =408634bytes/399.06KiB; HEAD7dc0348f =408630bytes/399.05KiB;
dirty =470894bytes/459.86KiB. Unmodified check-bundle.mjs returns0/0/1 respectively.
Reports bundle-{base,head,dirty}.json, build logs and budget-*.log under the task
output directory; run_bundle_compare.py and bundle-compare.mjs preserve method.
Git blobs are read in memory by Vite load hook; no checkout switch/source copy or
shared-file substitution. URL-import worklet remains asset-loaded after verifying
its source matches the reference; the first overlay attempt incorrectly treated
that URL asset as JS, failed, and was corrected before all three measurements.
Actual emitted file sizes above are used, not pre-finalization plugin byte counts.

Largest new shell module is untracked medical/dentalAppointmentCopy.ts42585
rendered characters, synchronously imported by patientTerminology.ts used in
PatientWorkspaceScope. Smaller deltas include StateViews1377 and RecoveryNotice969
characters. The accepted QA+Formy committed chain does not increase app-shell in
this controlled comparison; the failing size is the shared working-tree boundary.
No medical/shared production files changed. Coordinator explicitly instructed
not to edit those WIP paths because their owner's agreement is not established.

Formy executor confirmed exact7dc0348f55ccfa84c2804b69fe5df8fb139a1164 ready with
142 affected +12 reminder tests, independent49 and RU/EN/KK browser evidence in
PRIMARY-SESSION candidate2 and output/formy-f1-edit-20261126. All six current file
SHA256 values match its candidate-hashes.json. Future schedule work is separate.

Historical blocker, now resolved by explicit owner exception: exact-candidate
gate was unavailable under the default source-isolation rules:
codex_verify.py ROOT/FRONTEND bind to physical canonical files; base-ref selects
only diff hygiene, not runtime sources. isolated_runtime isolates DB/env/ports,
not Django/npm/i18n/TypeScript source reads. AGENTS.md disallows alternate source
trees, and foreign WIP cannot be replaced. Vite overlay plus bundle check is
diagnostic/stage evidence only, not a full gate. No mixed-snapshot PASS or push.
Owner subsequently explicitly authorized a temporary exact-commit snapshot solely
for local verification and normal publication of that checked SHA if it passes.
No medical WIP edits, CI or deployment are authorized. Vite5173 remains running.

Exact-snapshot contract: candidate7dc0348f55ccfa84c2804b69fe5df8fb139a1164,
base2a41a9b2a0233011bad965681439baee3fedff07; environment/evidence gap only.
Detached clean temporary snapshot path is recorded in
output/qa-q1-20261126/exact-snapshot-path.txt. No source edits in that snapshot.
Use canonical Python interpreter, isolated DB/env/ports and deterministic snapshot
npm ci. Required checks: official backend gate with 13 QA and 10 Formy labels,
official frontend gate including unchanged bundle budget, targeted desktop/mobile
QA browser flows and visual evidence. Existing Formy candidate evidence remains
scoped to its recorded inputs. Review the four-commit outgoing range and confirm
fast-forward before pushing exact7dc, never current HEAD or foreign WIP. Read back
remote SHA; no CI trigger/poll or deployment. Full logs use exact-*.log in task output.

Exact snapshot results: official backend gate PASS306 tests in383.653s, system
check/migration drift/diff hygiene PASS; frontend gate PASS deterministic npm ci,
gate-env tests, i18n8493 keys, TypeScript/app/widget build and app-shell408630bytes
(399.05KiB, unchanged400KiB budget). Snapshot remains Git-clean.
First exact browser run FAILED:10 desktop PASS,1 QA011 failure,33 not run after
max-failures1. At qa-task-watching.spec.ts:24–26, consecutive hard navigations
interrupt cookie refresh: server200/Broken pipe at17:14:48UTC, then401 at17:14:49;
failure screenshot shows login/session-ended, not a missing watcher. Watcher was
saved and its disabled menu state was visible before navigation. Trace/screenshot
are in exact-browser-results/qa-task-watching-watching--73dcb-ives-task-reopen-and-reload-desktop-chromium.
Publication is blocked, no push. Separate remaining/order diagnostic completed:
desktop12 PASS (QA011 plus11 session controls), mobile11 PASS/11 predefined desktop-only
session cases skipped. Logs exact-browser-remaining-{desktop,mobile}.log; unchanged
snapshot assertions, no retries configured, no backend suite running concurrently.
Thus33 distinct cases have passing observations, with one additional observed
QA011 session-loss failure retained. This is not an unconditional browser gate PASS.
Affected desktop/mobile screenshots captured and visually inspected: truncated
list/full-text dialog, RU/KK/EN representative layouts, retained conflict input,
history object, branch context, task filters/unavailable/watching, saved client.
Keyboard close/focus return and changed actions are exercised by the tests.
Formy142+12 and independent49/RU/EN/KK evidence remains separately attributed to its
executor/acceptance; this task newly ran the306-test union, not live-provider tests.
AuthProvider/accounts auth files carry foreign WIP and were only read. Candidate
token.ts uses ordinary Axios refresh; device_sessions rotates/blacklists atomically.
Interrupted refresh delivery is the current causal hypothesis, not a waived failure.
Sanitized exact-refresh-trace-summary.json records browser status-1 at17:14:48.505UTC,
followed by401. token.ts, AuthProvider, auth_views, device_sessions and relevant
settings are unchanged between base2a41 and candidate7dc; no runtime baseline
reproduction is claimed. Next required result is a bounded session-interruption fix
and reverified candidate, with scope/ownership resolved before changing shared auth.
No source changes were made during snapshot verification. All owned check processes
exited; Vite5173/PID9740 remains running. Temporary source snapshot retained clean
for evidence/reproduction, never used as an implementation checkout. Canonical
branch remains codex/ui-testing-toolkit; another executor committed8a7fd6b meanwhile,
which is outside this exact7dc publication boundary. Remote main readback remains
2a41a9b2a0233011bad965681439baee3fedff07. Other open QA criteria above are unchanged.
All three candidate GitHub workflows are workflow_dispatch only. Hooks API returned
404, so external hooks configuration is unverified; no CI/deployment calls made.

Owner directs measured baseline comparison and minimal bundle fix, unchanged400kB
budget. Base origin/main2a41a9b2, current HEAD7dc0348f (includes Formy candidate;
exact SHA/evidence requested from its executor before any publication). Preserve
all foreign WIP/current branch/canonical checkout. Reuse current locked install,
Vite production config and isolated environment; compare base/HEAD/dirty modules
through a read-only Git-source overlay in Vite, not another source checkout or
temporary writes to shared files. Capture app-shell bytes and module contribution.
Skills zani-review-performance + prior verification/Anti Slop requirements apply.
Risk: lazy loading/loading/error recovery and shared shell consumers. No change
to permissions/API/domain/migrations/events/provider behavior. After measurement,
agree concrete conflicting paths with owner, test affected flows and run required
local gates; no CI/deployment/working DB. No higher budget or weaker checks.

### Publication gate 26.11 — environment recovered, bundle budget blocked

Candidate 975341c8dd140424370eef74457e77baf992e81a committed on the unchanged
branch; parent/publication base 2a41a9b2a0233011bad965681439baee3fedff07 was already
origin/main (fetch confirmed 0/0 before the QA commit). Own 32-file range reviewed;
shared STATUS/frontend/CRM docs staged by owned hunks; QA-018 and foreign WIP excluded.
`codex_verify.py --mode backend --base-ref 2a41a9b2...` with the 13 affected
test labels in committed-backend.log: 164 tests PASS, system/drift and all
committed/working/index diff hygiene stages PASS. Added local docs links exist.

Initial frontend mode FAILED at npm ci: EPERM unlink lightningcss native module.
Existing canonical Vite PID16956 (parent10948, started11:45 local, port5173)
holds lightningcss and rolldown native modules; it is not this task's process.
No foreign process stopped. Initial dependency repair with package-lock=false
was interrupted because it ignores locked versions; locked repair
`npm install --ignore-scripts --no-save --no-audit --no-fund` also failed EBUSY
on loaded rolldown. Manifest/lockfile still match their starting foreign WIP.
These attempts left node_modules only partially restored. Logs: committed-frontend.log,
dependency-repair.log, dependency-repair-locked.log. All are under output/qa-q1-20261126.
Owner permission to stop/restart this Vite was explicitly relayed by the
orchestrator. Verified port5173/PID16956/canonical source, stopped only that process.
Repeated full frontend gate: npm ci, gate-environment tests, i18n8619, TypeScript
and app/widget build PASS. Native dependencies are restored from the lockfile.
Manifest/lock Git hashes remain 4873b99c8ec30987e3465b2cdb494e3b73a41082 and
02542d8a7edc4cce2be5167de0a475e29deb2228, matching the starting foreign WIP.
Vite restarted hidden from canonical frontend with the original host/port/strictPort
arguments: PID9740. GET /login and /src/main.tsx return200 (entry3284 bytes);
restored-vite-check.json and restored-vite.*.log retain the checks. The root URL
is the landing surface, so source-entry verification used /login. This dev server
is intentionally left running as requested; no working DB or backend process touched.

Working-tree frontend gate FAILED at check:bundle: app-shell-0FXPwXof.js459.9kB exceeds
the unchanged400kB limit (gzip136.4kB). Full log committed-frontend-recovery.log.
The later controlled comparison above separates the passing committed candidate
from the failing shared WIP. The full gate remains mandatory: no push, CI or deployment.
Coordinator/CRM acceptance notified that frontend checks can resume; coordinator
asked to relay readiness to Formy. Next required result: resolve the bundle budget
in its owned source scope, rerun affected gate, then normal-push the reviewed range.
Earlier focused browser results retain their named pre-install boundary; the
post-recovery build now proves restored dependencies, but not a full gate PASS.

### Candidate verification 26.11, 15:54 UTC

QA-005: 30 isolated timeline/history tests PASS (`qa005-backend.log`); owner
list/detail resolve Resource name, denied settings and foreign/missing IDs do not.
Browser attempt7: 6/6 desktop/mobile PASS for QA-005/010/012. QA-010 checks
409, retained dates, no mutation, successful retry after cancellation and error
text inside viewport. Earlier clipped screenshot was an animation frame;
stable screenshot inspected, no notification production change needed.
QA-012 preserves branch/resource URL and displays the assigned specialist in
desktop grid/mobile day view; the test now targets day controls in both layouts.
QA-005 displays the authorized current resource name in list and details.

Attempt5: 13 PASS for QA-022 desktop/mobile, QA-019 RU/KK/EN desktop/mobile,
QA-008 desktop/mobile, QA-010 desktop/mobile, QA-012 desktop. Last mobile QA-012
assertion incorrectly expected a desktop table row; replaced with the actual day
button and verified in attempt7. Attempt6 corrected a duplicate hidden/visible
table test locator for QA-005. These are fixture/locator failures, not waived gates.
Logs/screenshots: output/qa-q1-20261126/browser-finalqa-{5,6,7}.log and matching
browser-results-finalqa-* directories. Final i18n/TypeScript/app+widget build PASS
(`build.log`), no dependency changes by this executor. Local-only; CI not run.

Visual review: affected list/dialog/inspector screenshots inspected for geometry,
labels and long values; QA-019 representative RU/KK/EN desktop/mobile layouts,
keyboard open/Escape/focus return PASS. QA-005/008/010/012/022 desktop/mobile
screenshots inspected. Existing horizontal records toolbar remains scrollable;
no unrelated redesign. QA-022 verifies the current shared dirty client page,
not ownership/publication of that page. Loading/failure/recovery acceptance is
covered where changed (QA-020 unavailable/retry, QA-010 conflict/retry); no new
async state is introduced by preview/filter/link changes. Ordinary data/empty
states remain existing components. All owned browser/build processes finished.
Current frontend/CRM contracts updated; product/AI/integration/environment and
capability passports require no behavior change: no new capability, dependency,
permission policy, migration, notification or BusinessEvent. Existing registered
QA evidence is the task passport; no competing backlog created.

Remaining: QA-018 UI editor is absent from the current full client route (foreign
work); backend fix/tests remain uncommitted WIP. QA-007 real-provider evidence
awaits central Acceptance Formy operator (our spend $0). QA-009 needs approved
legal content. QA-014/015 are visit-plan items under deferred dental scope;
owner scope decision requested. QA-003 and QA-028 require further current-flow
evidence; no closure claimed. QA-025/026/027 original environment remains unproven
despite the local session/access/availability control tests. Candidate publication
and independent acceptance are pending; this is not closure of all 29 QA IDs.

Restore 15:47 UTC: shared HEAD advanced to 2a41a9b2 through other writers' Formy
commits; no QA commit made. Browser attempt3 passed five desktop cases then
failed fixture service creation (required price_from absent); corrected fixture,
attempt4 focuses absence/schedule before remaining mobile checks.

QA-005: prior task/client history projection preserved → Resource events are not
mapped although ResourceViewSet uses settings access → minimally add Resource
names through the same readable_queryset/settings boundary. Risk: name disclosure;
check owner list/detail, denied settings, foreign/missing resource and existing
timeline/history suites, then reachable timeline UI. No permission or event-policy change.

Authorized source: desktop technical specification §23–24, QA-020/025/026/027;
then independent Q2 IDs. Executor owns shared auth/branch/appointment changes.
Canonical root C:/Users/user/Desktop/PlatformaCRM; branch codex/ui-testing-toolkit,
starting HEAD c15454bfb918f42b4f86283893edec9fbfbd2b51. Existing dirty files are
foreign WIP; starting status/diff retained in output/qa-q1-20261126. No CI,
working DB, deployment, Market, deferred dental work or Scribe calls.

Prior result: QA-023/024 locally closed, QA-025/026/027 original environment
unproven → new DOCX scenarios and current code inspection → reproduce Q1 only;
do not reopen accepted history/branch changes without a regression.

Gap: QA-020 suspected code defect (Django Http404 classified as validation);
QA-025/026/027 evidence/configuration until reproduced. Reuse canonical error
handler, task scope, session tests, Resource.linked_user and branch scheduling.
Acceptance: inaccessible task has safe not-found feedback, allowed task works;
fresh login survives navigation/reload; linked specialist sees own permitted
appointment only; branch grants restrict writes, while CRM history read follows
record scope (CRM-MB01 decision12.10); availability follows branch/service/specialist configuration.

Risk/checks: shared error contract requires isolated exception tests plus real
task denial/foreign/missing controls and representative endpoint regressions.
Run session browser controls and scheduling/access tests on fresh isolated data.
For changes: affected suites, system/drift, reachable desktop/mobile flow;
frontend build/types if UI changes. Preserve status codes, access policy and
safe details; no new notifications, BusinessEvent, AI, migration or environment
configuration. Skills: zani-review-access, zani-run-verification, Anti Slop during.
Keep existing UI and translations; verify unavailable/retry behavior without
inventing new copy or redesign. Candidate handoff includes hashes and limits.

This section is current work; results below remain historical evidence.

### Q2 independent slice after Q1 candidate handoff

QA-020 handler candidate sent to acceptance with SHA256
05765C0C8478562E57A2C1A80C6B41721BCD18B0C539B32BFA6A0B222E317609;
8 exception-contract tests PASS, affected/browser gates pending. First task fixture
used a duplicate empty business slug; corrected fixture, not a product defect.
Browser startup exceeded240s during disposable migrations; retry prepares the
same isolated runtime explicitly before browser startup, with600s startup budget.
First affected run118:116 passed, duplicate-slug fixture error (loaded before its
fix) and one incorrect new branch-read expectation. CRM-MB01 preserves shared CRM
history under record/field scope; branch grants narrow writes. Corrected test to
assert linked-user read and branch-limited update, without changing production ACL.

Q2 QA-018/029: prior observations remain open → current validator accepts any
phone string and terminal task bucket overrides a visible active-status filter →
minimal validation/control correction. Reuse custom-field normalization and task
filters. No new country/length phone policy: reject nonempty values with no digit,
preserve formatting and optional clearing. Hide inapplicable active-status control
on terminal buckets; preserve existing active filtering and terminal selection.
No ACL, lifecycle, notification, BusinessEvent, AI, provider, migration or env changes.
Focused validation before/after; affected custom-field API/tenant/permission suite;
task filter browser checks, invalid-save retention/recovery, desktop/mobile screenshots,
frontend types/build once at completion. Skills: zani-change-crm-domain,
zani-review-frontend, antislop-human plus core during. Applied requirements:
retain approved Select/Input/tokens, no invented copy; show only applicable controls;
retain failed input and allow recovery; verify keyboard and scoped responsive flow.

### Iteration evidence (26.11; superseded by candidate verification above)

QA-011: open report → TaskInspector always labels add-watcher as Watch, despite
serialized watchers → derive current-user membership and reuse Watching label.
Scope: existing menu only; no unsubscribe endpoint or watcher policy change.
Skills: zani-review-frontend, antislop-human, antislop-copywriting. Preserve tokens
and existing RU/KK/EN strings, reflect API state, prevent redundant action.
Acceptance: first add, response refresh, reopen/reload and keyboard menu controls;
desktop/mobile screenshots and final frontend build. Existing Q1 unavailable task
case reruns because TaskInspector is shared. No backend/event/ACL changes.

QA-019 next diagnostic: original report is5000-character multiline client custom
field causing11145px row height. Existing cell renders the entire string. Measure
current desktop row/mobile card before changing it. Skills antislop-ui and
antislop-layoutmobile read in full; retain table/cards/tokens, bound previews while
keeping full text reachable by keyboard/touch, no data truncation. If reproduced,
verify long/short values, full-text access/close/focus, neighbor reachability and
desktop/mobile screenshots; rerun frontend build for any production UI delta.
Reproduced desktop height3364.5px with5000 characters; before screenshot inspected,
log browser-longtext-before.log. Minimal delta: scoped ClientCustomFieldValue
preview, existing Modal for full content, existing Show more translation; mobile
expansion sits outside the client navigation button. No stored text is truncated.
Browser long-text after and rebuilt frontend pending. React review uses
vercel:react-best-practices: derived membership/length, no mirrored state effect,
existing hooks and modal, no new fetch/dependency or global listener.
QA-022 next evidence-only check: current navigation intentionally opens full client
page. Verify operator list entry → edit → persisted name → reload on desktop/mobile;
do not resurrect the prior drawer. No client-page production edits planned.

QA-008: dashboard excludes cancelled records, link only supplies day → workspace
defaults to all statuses → explicit not_cancelled workflow selection preserves
the established metric. Reuse scoped workspace filtering and existing status
Select; add RU/KK/EN label, no count/lifecycle/ACL changes. Backend count/IDs and
denial/tenant regressions before dependent UI; then dashboard click/list parity,
date retention and status selection, screenshots and final build. Shared API is
owned by this executor under Q1/Q2; no migration/notification/BusinessEvent.

QA-010: add_absence detects affected future appointments but raises generic
InvalidTransition; existing FutureAppointmentsConflict already maps to RU/KK/EN
reschedule/cancel guidance. Minimal delta selects that existing error class,
preserves409, blocking rule, draft form and transaction. Existing absence
deny/no-write/cancel/retry tests gain code assertion; affected staff/management
and exception suites plus reachable error/retained date/recovery evidence required.

QA-012: current ManagementPage schedule link still omits branch for staff when
the list has no branch filter; staff Resource.branch is null despite assignments.
Reuse loaded active assignments and visible nonarchived branches to choose the
selected valid assignment or first valid assignment. Preserve resource/view URL,
no extra API, permissions or schedule writes. Browser second-branch-only staff
link → selected branch and visible staff on desktop/mobile, build and screenshots.

QA-009 diagnosis: all four public legal document routes intentionally render empty
article; frontend/src/features/documents/documents.ts states that bodies await
owner-supplied lawyer-approved copy. No approved bodies were found in this route.
Owner/content blocker reported; do not fabricate legal terms. QA-014/015 original
DOCX concerns visit-plan stage editor/status, not sales pipeline. Deferred dental
scope boundary reported to orchestrator before any dependent edits.

- `run_backend.py`:146 isolated tests PASS (custom-field normalization/API/import,
  canonical exceptions, task workspace/history, appointment workspace/calendar,
  specialist schedule, branch scheduling/grants, canonical business roles).
  System check and migration drift PASS (no changes); log output/qa-q1-20261126/backend.log.
- `run_browser.py`:13 PASS: QA-020 desktop/mobile,11 session-persistence desktop;
  11 mobile session cases deliberately skipped by that suite. Real local API,
  fresh disposable data, no working database/provider access. Desktop/mobile
  screenshots visually inspected: unavailable message and read retry fit, no
  private title or misleading form feedback. No UI styles/copy changed for QA-020.
- QA-018 before:3 invalid samples accepted; after:2 focused test methods PASS,
  including formatted number, short digit string and optional clearing.146-suite
  includes API invalid-save retention, permission/tenant controls and import paths.
- `run_build.py`:i18n8617 keys, TypeScript, isolated app/widget builds PASS.
  Existing dependencies reused; shared build output untouched. Repeated after
  QA-011 TaskInspector change: PASS. Recheck if relevant build inputs change.
- QA-029: `run_browser.py --q2 --grep terminal`,2 desktop/mobile cases PASS.
  Terminal bucket, retained active filter, keyboard selection and empty result
  exercised. Both screenshots inspected: controls fit and selected bucket is clear;
  no misleading active-status control. Log browser-q2.log and browser-results-q2.
- QA-011 plus shared QA-020: `run_browser.py --watch`,4 desktop/mobile tests PASS.
  Add-watcher response, reopen/reload, disabled repeat and Escape focus return
  verified. All four screenshots visually inspected. TaskInspector SHA256
  38D31405D45CA5A6D03ECE02B0C3B45F4E42C7E6F3D0C653E992244326E3645F.
- QA-008:43 isolated record queue/workspace/work queue tests PASS; check/drift PASS,
  qa008-backend.log. Backend parity precedes new UI link/selector. UI gate pending.
- QA-010:40 isolated staff/management/specialist-schedule/error tests PASS;
  check/drift PASS, qa010-backend.log. Error-code change only, UI gate pending.
- QA-019 initial after:2 desktop/mobile PASS; full-text content, bounded height,
  keyboard opening/Escape/focus and no page overflow. List screenshots inspected;
  RU/KK/EN extension and dialog screenshots still pending final review.
- QA-022 first attempt stopped at fixture creation403: default seeded operator
  cannot create clients. Corrected fixture provisions an explicit custom operator
  role with client VIEW/CREATE/UPDATE through owner APIs in the disposable DB.
  This does not change production permissions. Retained failure log
  browser-clientedit-permission-fixture.log; combined client rerun pending.
  Second attempt provisioned role successfully but reused the owner's logged-in
  page for operator login; /login redirected correctly and email field never
  appeared. Corrected test to use a separate owner browser context, preserving
  browser-clientedit.log. No product auth change. Final combined runner retains
  its disposable DB on a diagnosed test failure to avoid repeating migrations;
  each attempt has separate log/results. Session82010 owns finalqa runner.

Checkpoint15:35UTC: task remains Q1→independent Q2 in this chat. No commit/push yet;
fetch origin/main confirmed0/0 divergence at c15454bf. Foreign WIP/index preserved.
Backend146, QA00843, QA01040, AI mocked15 PASS; system/drift PASS. Browser Q1/session13,
watch/unavailable4, task filters2 and initial long-text2 PASS within named inputs.
Latest build8618 keys/types/app/widget PASS after QA008 UI changes. Final combined
browser covers QA022 permitted operator, QA019 RU/KK/EN and QA008/010 desktop/mobile.
Next: inspect results/screenshots, fix scoped defects, update contracts/evidence,
review task-owned diff and publish only after required gates. QA018 client editor,
QA009 approved legal content, QA007 central live correlation remain open. QA014/015
deferred dental boundary pending; QA003/005/012/028 remain to evaluate. No owned
live server/working-DB process or external-provider spend.

- QA-007: isolated `apps.bots.tests_preview apps.bots.tests_scenarios`,15 tests
  PASS; log output/qa-q1-20261126/qa007-preview.log. Provider calls mocked;
  real-provider correlation remains with the authorized central budget operator.
- QA-018 browser attempt failed before editing: client drawer navigation now
  redirects to ClientReferenceView, which has no client CustomFieldsEditor.
  The screenshot was inspected: full client page, no Details/custom-field editor.
  Log browser-q2-client-route-failure.log retains the failed assumption. Backend
  acceptance remains PASS; reachable client editing/visual acceptance is unverified.
  Shared client-page changes belong to another owner; conflict reported to CRM
  acceptance and orchestrator. Do not restore the retired drawer to satisfy a test.
  QA-029 is checked independently while this affected UI path is unresolved.

QA-026 current code follows existing CRM-MB01: responsible_user alone does not
establish specialist OWN read; Resource.linked_user does. Branch grants constrain
writes; losing one does not erase otherwise allowed shared CRM history. No ACL
changes were necessary. QA-027 synthetic Almaty slots, booked capacity and date
override/restoration pass; original resource116 configuration remains unknown.
QA-025 current session controls pass; original MFA/deployed sequence remains unproven.

User scope: continue remaining QA specification defects by severity; no working DB.
Base 493fd243bfc06a3c68418cf607fcdd42abf32b84, branch codex/ui-testing-toolkit,
canonical C:/Users/user/Desktop/PlatformaCRM. Existing auth/WhatsApp/module docs WIP
is foreign. QA-021 remains closed locally; no rewrite.

Phase: access/data integrity. QA-025/026/027 are evidence-first, not proven causes.
QA-023 code hypothesis: general ActivityEvent analytics permission removes own task
history for operator/specialist before existing entity scope. Reproduce first.
Reuse ActivityEvent endpoint, timeline serializer/redaction, task VIEW selector;
permit only exact task history reads, not general analytics, writes or actors list.
No new role framework, migrations, provider calls, notifications, events or AI changes.
Task event records already exist; never duplicate them to repair visibility.

Acceptance: QA-023 own task create/comment/status events visible, inaccessible task
returns explicit denial/not-found, genuine empty history is empty; no tenant or
metadata leaks. General analytics and mutations retain permissions. Isolated
focused regression, affected activities/projection/task suites, system/drift and
reachable role browser scenario. QA-025 existing session races/recovery/identity
browser tests; keep environment-origin uncertainty separate from local PASS.
QA-026/027 inspect existing acceptance and reproduce before changing selectors.
Skills: zani-change-crm-domain, zani-run-verification, zani-review-access. No UI
composition change planned; preserve existing error/empty/retry presentation.
Build/server: only disposable runtime and isolated output; no shared/live server.

Status: QA-023 and QA-024 locally verified; remaining IDs retain their evidence boundaries below.

QA-024 next slice: existing branch-grant service already enforces team.manage,
current branch scope and explicit future/network grant. UI lacks that capability
information. Add read-only capabilities to existing member-access endpoint and
consume them in TeamBranchAccess. No permission relaxation, write-policy change,
new schema or working DB. Test capabilities against actual write outcomes for
owner, limited admin, network admin, foreign tenant and owner-target protection.
UI reuses form/Button/ErrorState, retains choices on denial, explains disabled
network option, has retry, keyboard labels and RU/KK/EN; 44px controls. Anti Slop
during (standing owner preference), human/copy modules and frontend skill apply.
Completion: branch API/service regressions, focused role desktop/mobile browser,
separate-output build, screenshots, types/i18n, system/drift.

User supplied QA origin: platformacrm.kz. Historical release/time/config unknown.
QA-025 local session-persistence suite: 11 PASS; original deployed incident not
closed by local checks. Working DB remains untouched.

## Results and evidence

QA-023: reproduced count=0 for an existing event of the operator's own task
(before-task-history.log). Exact Task history now delegates to task VIEW before
pagination and keeps existing timeline serializers/redaction. General analytics,
actor lookup, event detail/write and unknown entity routes retain their old access.
TaskInspector already distinguishes empty/error and supports retry; no UI rewrite.
8 focused cases PASS (task-history-focused-final.log). First extended fixture had
only a tasks allow override, so the operator inherited clients.view; corrected the
fixture with an explicit clients.view deny, then verified metadata/text redaction.

QA-024: added read-only capabilities to the existing grant endpoint; UI filters
available choices, disables future/network grants without authority, explains
existing outside-scope grants, retains failed selection and reloads capabilities.
No POST policy relaxation. Focused branch-access 11 PASS (branch-capabilities.log).
Dependent branch suites 42 PASS (branch-dependent.log). Final focused/check/drift
result is recorded below after completion; final tests include oversized target ID
and archived outside-scope grants.

Commands (canonical .venv Python, scripts.codex_verify.isolated_runtime, disposable
SQLite/ports, no ordinary db.sqlite3):

- `manage.py test apps.activities apps.core.tests_crm_projection_access apps.tasks.tests_workspace apps.businesses.tests_access.CanonicalBusinessRoleTests apps.scheduling.tests_specialist_schedule apps.scheduling.tests_record_workspace apps.scheduling.tests_calendar_summary apps.branches.tests_scheduling --noinput -v 1`:
  174 PASS, affected-and-scheduling.log. Includes QA-023 cases and diagnostic
  specialist/list/calendar/branch availability controls; counts overlap focused runs.
- `manage.py test apps.branches.tests_access apps.branches.tests_management apps.branches.tests_compatibility apps.branches.tests_single_location --noinput -v 1`:
  42 PASS, branch-dependent.log. The final small validation/archived-case delta is
  covered again by the final focused gate.
- Browser, existing frontend/playwright.config.ts with testMatch overrides,
  webServer cwd set to canonical frontend, disposable runtime and 120s test timeout:
  session-persistence.spec.ts desktop: 11 PASS, browser.log.
  session-cache-isolation desktop: first five PASS; sixth login hit HTTP429 in a
  rapid shared-fixture sequence (history-browser/browser.log and error-context).
  Re-ran only the cross-tab case in a fresh disposable runtime: desktop/mobile PASS.
  No production throttle was weakened or auth code changed.
- task-history-access.spec.ts + cross-tab session case: 6 PASS (4 history + 2 session),
  history-browser-focused/browser.log. Task create/comment/start/complete/reload,
  retained comment, 503 history retry, operator/specialist, desktop/mobile.
- branch-grant-access.spec.ts: 6 PASS, branch-browser/browser.log. Each RU/KK/EN
  desktop/mobile case exercises owner, limited admin, existing outside-scope target,
  network admin, failed-save retention/retry and persisted grants after reload.
- `node scripts/check-i18n.mjs`, `node node_modules/typescript/bin/tsc -b --pretty false`,
  Vite app/widget builds to output/qa-critical-20261121/app-dist and widget-dist:
  PASS, build.log. Existing node_modules reused. No shared build output changed.

Local browser launch recipes are retained as run_sessions.py, run_history_focused.py
and run_branch_browser.py in output/qa-critical-20261121; each uses isolated_runtime
and invokes the existing Playwright CLI. Tests themselves are tracked in frontend/e2e.
No mock merchant DB or real provider call was used. Network failure responses are
injected only into the targeted browser requests; successful flows use real local API.

UI acceptance: task history screenshots (operator desktop, specialist mobile) inspected;
branch limited-admin RU desktop/KK mobile and outside-scope EN desktop/RU mobile
screenshots inspected. Affected history and grant controls/labels fit, 44px labels
and buttons reused; branch form overflow assertion passed. Keyboard Space toggles
an allowed grant; forbidden options and saves are disabled; input survives failure.
Existing drawer close/focus mechanism unchanged; no new dialog. Shared application
header/notification overlay outside the changed region is not recertified by this fix.

## Remaining boundary

QA-023 and QA-024 local code/acceptance are addressed; publication/check completion
is recorded below. QA-021 remains locally closed and its prior CI44924980685 is now
confirmed success. Other 26 report IDs remain open; no blanket QA release sign-off.
QA-025: local persistence/identity controls pass, but no historical origin trace,
release SHA or MFA incident sequence from platformacrm.kz was supplied. Do not
attribute the original incident to the fixture's HTTP429 or claim it fixed.
QA-026: linked-user and OWN/list/calendar controls pass in synthetic fixtures;
original Resource.linked_user/branch configuration is unverified. No scope widening.
QA-027: branch availability controls pass; original date/configuration, room and
reservation snapshot missing. No scheduling restriction removed to fabricate slots.
Working DB and live server were not queried or changed; no deployment performed.
Shared build/server coordination from the earlier instruction remains outstanding;
this work used only separate outputs and disposable servers, not the shared run.

Contract and frontend behavior docs updated; no setup change or new roadmap stage,
so README/roadmap/passport release claims require no change. Foreign auth/WhatsApp
and module-plan changes preserved. No notifications, BusinessEvent, AI, migration
or provider effects added. The next implementation priority in the source ТЗ is
remaining P2 functional flows; QA-025/026/027 additionally need their original
runtime evidence before closure.

## Final gate and publication

`manage.py test apps.activities.tests_task_history_access apps.branches.tests_access
--noinput -v 1`: 19 PASS on final backend inputs; `manage.py check`: PASS;
`manage.py makemigrations --check --dry-run`: PASS, no changes detected.
All three commands ran in one disposable runtime; final-backend.log retained.
No required local check remains for QA-023/024. Live acceptance/deployment is not
claimed. Code was tested in the identified dirty checkout with foreign WIP preserved.
Task-only commit `9d7d038cdc9b77030c4137375b5795dd71912d0d` normal-pushed
to origin/main; remote SHA matched. Branch remains codex/ui-testing-toolkit.
Outgoing range contained only this reviewed change. Task working/index/committed
diff hygiene and registry/link checks PASS. CI44928103156 was in_progress at
publication check; not a claimed PASS. No deployment was performed.
Whole-tree whitespace debt in foreign google-button-design-20261119.md is excluded;
no foreign file is repaired or staged for this phase.
