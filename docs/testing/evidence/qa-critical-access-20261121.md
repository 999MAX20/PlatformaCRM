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

### Continued Q1/Q2 cycle after exact-candidate checks

Owner-resumed cycle27.11 supersedes the QA011-only stop below: finish exactly
QA011/003/018/025/026/027/007, preserving other IDs. Canonical HEADb98a5a61 and
existing candidate2 PASS remain; new delta is evidence/classification for QA011,
code+reachable UI for003/018, original-environment evidence for025–027 and local
preview/provider-correlation boundary for007. No CI/deploy/working DB/live spend
or shutdown. Stop at owner-reported80% remaining Codex; no new heavy run at82%.
Percentage is not exposed by current shell tools; coordinator reports threshold.
Resumed results: approved UI-owner boundary allows only TimelineList event-type
label and !patientPage CustomFieldsEditor wiring in ClientReferenceView; existing
showEventType, patient overview and patient routes retained. Browser remaining-
resume-1:4 PASS1.3m desktop/mobile client history and phone400/no persistence,
declined dirty-navigation retains draft, corrected phone200/save/reload. Error
and mobile history screenshots visually inspected; existing page styling retained.
Backend remaining-resume-backend.log:34 tests PASS54.149s (custom phone/core fields
and bot preview/scenarios); permissions, tenant isolation, bulk rollback and mocked
provider failure included. All provider responses remain mocked; QA007 original
three errors need request/time/provider correlation. No real-provider PASS.
Signup contract confirmed in docs/current/product.md owner decision24.11; tests.py
was clean. Two fixture business_type values now dentistry with release enabled
only for those tests; all original assertions retained. Expanded auth plus existing
unsupported-niche DentalSignupTests:101 PASS192.131s (signup-reconciled-auth.log),
system check clean. Signup gate blocker resolved; no serializer/product changes.
Additional UI attempt2 failed only in test setup: manager login reused owner
context and /login redirected to dashboard, so email locator timed out. Retained
FAIL log; corrected test uses a separate manager browser context. Attempt3 covers
readonly/hidden fields and EN/KK history:6 automated PASS1.8m, production source
unchanged. QA018 readonly/mobile screenshot inspected: disabled field, save disabled,
hidden field absent, inherited shell notification overlay not recertified. Build/
types/i18n8638/app/widget PASS; dirty shell466.2KiB still FAIL400. Build process13068
exited; dist/types released to Formy executor for its separate authorized bundle fix.
QA018 candidate1 exact9 hashes sent to independent acceptance; source frozen.
QA011 original16 hashes plus3 signup-test/serializer dependencies saved as
recovery-candidate2-signup-gate-hashes.json and sent for independent reconciliation.
QA003 visual inspection of EN/KK exposed untranslated primary server event text
despite translated event-type subtitle. Thus automated contains-label PASS is not
full localization PASS. Strengthened assertion rejects Russian primary text in
EN/KK; helper/TaskInspector boundary requested before edits outside agreed slice.
Attempt4 corrected role=tab locator reaches real task history; FAIL: expected
Task completed, received Russian system text including task creation/completion.
This proves the task localization defect independently of the earlier locator
timeout. One desktop FAIL, mobile unrun due max-failures=1; log preserved.
Line-level overlap review: TaskInspector foreign changes concern Tabs/useId,
while history event.text line is unchanged from HEAD; timelineHelpers is clean.
Within authorized QA003, changed only that unchanged event rendering plus helper
fallback to existing timeline.eventType translations. No foreign Tabs edits or
patient routing changes. Unknown free text and visit_plan_changed label preserved.
Focused timeline-event-text + timeline-presentation:13 PASS. Browser attempt5
checks RU/EN/KK client labels (including no Russian primary in EN/KK) and EN task
completion on desktop/mobile: 8 PASS in browser-remaining-resume-5.log. Final
qa003-final-build.log: build/types/i18n/app/widget PASS, bundle FAIL466.2/400KiB
(qa003-final-check-bundle.log). Build window released to Formy. Exact10 SHA256
in qa003-localized-history-candidate1-hashes.json sent to independent acceptance. Independent
qa003-localized-candidate1/ACCEPTANCE.md:4 unit +8 browser PASS1.5m,2 QA028
skips; all10 hashes unchanged. Client RU/EN/KK desktop/mobile and task EN mobile
visual PASS. Desktop task capture initially missed history; targeted isolated capture60377
completed exit0/cleanup: browser-qa003-viewport.log1 PASS24.2s,1 mobile skip.
Final desktop viewport PNG personally inspected: History, Task completed and
Task created readable/unobscured. Independent reviewer opened the final desktop
image and updated ACCEPTANCE.md: targeted desktop visual remainder resolved,
all10 hashes match. Full QA003/error coverage and bundle remain open.
Concurrent foreign drift: frontend/e2e/fixtures/page-errors.tsx, page-errors.html,
frontend/src/components/ui/FallbackSurfaces.tsx. Therefore no immutable whole-app
or error-surface PASS; foreign changes neither reverted nor claimed.
QA018 independent functional4 and targeted visual PASS (reviewer ACCEPTANCE.md
under output/q1-independent-20261126/qa018-reachable-candidate1); overall bundle
gate remains FAIL. Mobile viewport attempt6:2 PASS/2 desktop
skips, all three affected-area screenshots visually inspected. Error, retained abc
and manager disabled field are unobscured; notification dismissed by normal close.
QA003 task mobile viewport attempt7:1 PASS/1 desktop skip, screenshot inspected:
Task completed/Task created visible above bottom navigation. Capture attempt8 regenerated all four viewport images together (Playwright cleans
its shared output folder):3 PASS52.3s/3 predefined desktop skips. All final images
visually inspected; same findings. Isolated browser session55623 stopped normally,
disposable DB cleaned; canonical Vite left running. Final process readback finds canonical
frontend Vite5173 now PID3632 (changed externally from earlier9740); no stop/restart
performed by this continuation. QA003 acceptance is limited to
known client/task event labels; no blanket event/error localization claim. Source dental
technical specification section23.2 was re-read: broader QA003 error wording has
no concrete remaining route/message/response example; that evidence is needed
before any further error rewrite. QA025/026/027 original criteria were reconciled
with the same section and missing inputs above; no equivalent fixture claimed.
Bundle saved same-lock reports identify7dc→b98 growth in Formy placement/avatar/
trigger (rendered chars2080/524/1031), final shell399.05→401.1KiB. QA011 token adds
896 final bytes→402.0KiB. Formy owner received exact overlay recipe; no foreign
shell or400KiB budget edits here. Auth notice suppression when a connection banner
is active is intentional existing behavior; old failed run lacks readiness telemetry,
so its cause remains an evidence gap, not a proven candidate2 regression or waived FAIL.
Frontend skills: zani-review-frontend, Anti Slop during/copywriting/human; reuse
existing event translations and CustomFieldsEditor, retain input on failure,
honor canEdit and pending/dirty navigation protection, inspect desktop/mobile.
Checks: focused event/phone API+UI, localized history, save/recovery/reload/denial;
build/types once after coherent UI changes. Shared dirty client components require
minimal non-overlapping edits with current owner boundary; no adjacent redesign.
QA025 lacks historical release/time/refresh/MFA trace; QA026 lacks original linked
user/branch assignment; QA027 lacks original date/service/resource116 configuration.
Existing local controls do not close those original reports. QA007 prior mocked15
tests PASS is not real-provider correlation. Inspect inputs before reruns.

Continuation verification27.11: HEAD still b98a5a61, all16 candidate2 hashes match,
lock SHA unchanged. Vite5173 is already restored as PID9740; obsolete PID16956 is
absent. Owner permission to stop/restore is retained, but no repeat install or
restart is needed. Remaining session controls browser-recovery-v2-7:6 PASS,
6 predefined mobile skips. Natural QA011 watching-state repeat5 per viewport:
browser-recovery-v2-8 completed10 PASS1.8m against the same isolated runtime.
Exact command arguments: --grep "watching state" --repeat-each=5 --max-failures=1,
desktop-chromium and mobile-chromium. No test changes, retries or skipped repeats.
Desktop repeat4/mobile repeat2 screenshots captured and visually inspected:
authenticated task shell, readable menu with disabled watching action, no connection
banner or horizontal overflow in the affected view. Menu keyboard Enter/Escape and
focus-return, reopen/reload and server watcher membership asserted in all10 runs.
Anti Slop applicable behavior/geometry evidence PASS within this unchanged UI flow;
no copy/style/assets added, so new-design/localization gates N/A. This does not
waive the earlier notice failure or certify unrelated UI. Independent final reconciliation confirms the scoped QA011/logout fix; overall
required gates remain blocked below. All11 existing session scenarios have passing
results across separate runs, but earlier order-dependent failure is not waived.
Prior v2-3 offline-notice assertion FAIL is retained. Diagnostic v2-4:2 PASS/
2 skips (current/original token); v2-5:1 PASS/1 skip with online=true, ready200,
connection banner absent and session notice visible beyond6s; v2-6 unchanged
offline/startup:2 PASS/2 skips. These do not establish the original order failure's
cause. Independent candidate2 acceptance evidence reports41 backend+4 browser PASS;
follow-up4 browser PASS and mobile telemetry1 PASS show no persistent connectivity
banner through35s, online=true and ready200 before/after injected loss. See
output/q1-independent-20261126/recovery-candidate2/ACCEPTANCE.md. General signup/
bundle failures remain; no full acceptance, publication or shutdown claimed.

Earlier owner steering27.11 (superseded by resumed scope above): QA011 ONLY. Do not proceed to
other registry IDs after its acceptance. Preserve their open status. PC shutdown
must not occur before required green checks and independent acceptance; it has
not been attempted. Executor natural navigation and remaining session controls are now complete;
independent final reconciliation confirms the scoped fix, not full green acceptance. Earlier intermittent notice
failure remains recorded without a proven root cause. General signup/bundle/publication blockers remain explicit.

27.11 resume: canonical HEAD2c15f948, same branch; backend refresh paths clean,
token.ts now has foreign 60-second response-timeout WIP, preserved pending overlap
coordination. Owner authorized narrowly recovering the exact refresh result for
the same operation/device after interruption. QA011 unchanged repeat experiment
had 2 PASS then the same rotation200/broken-pipe/refresh401 failure (refresh-probe.log).
Implementation contract: encrypted shared-cache receipt, 90-second recovery window,
cookie-bound operation UUID, existing user/session locks and all epoch/MFA/expiry/
revocation checks; no renewed timestamps or tokens during replay. Candidate2 adds
accounts0013 metadata migration after independent logout-eviction finding; apply
only to disposable test DBs. No working DB, notification/BusinessEvent/AI or provider
effects. First verify isolated
backend recovery/denials/rollback tests, then browser nonce persistence/cookie ordering,
lost response and natural navigation, affected auth suites/build and independent
exact-candidate acceptance. Cache loss fails closed. Preserve foreign AuthProvider,
Formy shell and timeout change. No CI/deployment. This is a code gap, not closure
of the original QA025 incident or the remaining registry.

Backend attempt1 (refresh-recovery-backend.log): 19 tests, 3 failures; not acceptance.
Two logout failures came from editing the helper/view while the process was loading
modules (mixed source snapshot). Cookie equality test retained a mutable Django
client Morsel; capture the returned string before replacing the test client's
cookie. Attempt2 freezes the source and runs all 23 recovery/session tests including
new logout-after-loss, cache rollback, expired/access-token and MFA denial cases.
No credentials are printed in assertions added for the corrected cookie comparison.
Attempt2: 22/23 PASS; cache-failure test incorrectly expected a propagated exception,
but the existing API exception handler returns500. Corrected to require500 followed
by successful use of the original credential (rollback). Attempt3 uses the same
isolated_runtime with a named test DB inside its disposable directory; keepdb is
only for this runtime and avoids repeated unchanged migrations during follow-ups.
No failing gate is relabelled PASS. Backend source remains frozen during attempt3.
Attempt3: all23 PASS. Review then identified received-cookie/lost-body replay after
receipt expiry: bind the operation to the signed refresh credential, reject the same
operation without its receipt, and remove that claim before minting access. Added
two regression cases. Window adjusted to90 seconds to cover the already-established
60-second response timeout plus20-second CSRF bootstrap; session/access expiry and
activity timestamps are never extended by recovery. This is a receipt lifetime,
not a grace period for arbitrary old-token reuse. Attempt4 covers the resulting25.

Historical candidate1 at HEADb98a5a61 plus named dirty auth delta; exact14 hashes in
output/qa-q1-20261126/recovery-candidate1-hashes.json, sent to CRM acceptance.
Attempt4 all25 PASS; token-csrf13 PASS (preserved foreign60s/31s regression plus
new operation tests); system check and migration drift PASS (backend logs7/8).
Expanded backend89:87 PASS, two signup failures reject beauty/other in foreign
OwnerSignupSerializer. Same two failures reproduced with original b98 auth_views
and device_sessions loaded read-only in memory (log6), without replacing source.
This is a proven baseline boundary, not a passing full auth gate.
Frontend gate-env/types/i18n8638/app/widget build PASS, lock SHA remainsfa6f3aa6…;
reuse installed deterministic dependencies, no npm ci needed. Budget dirty466.2KiB
FAIL. Read-only Git-source Vite comparison: b98 base410738 bytes (401.1KiB),
b98+current token.ts411634 (+896 bytes,402.0KiB), both FAIL unchanged400KiB
check-bundle. Separate outputs/logs bundle-recovery-{base,candidate} and budget-
recovery-{base,candidate}. No unrelated shell edits or limit changes.
Initial recovery browser:8 PASS then mobile account switch429 from fixture login
density; one scenario unrun. Same source short rerun account-switch+QA011 desktop/
mobile4 PASS. Evidence retained as browser-recovery-initial-{1,2}.log and matching
browser-results-recovery-initial-{1,2}. Desktop/mobile recovered dashboard and
desktop watcher screenshots captured AND visually inspected: authenticated shell,
readable controls, responsive layout and disabled watching action retained.
No appearance/copy change; keyboard menu/escape/focus-return still exercised by
QA011. Additional existing-session pack is in progress: first503 notice assertion
failed, cause under diagnosis; no overall browser PASS claimed. Original and
current token comparison diagnostic uses browser response substitution only.
API/access contract updated; no env/provider/README setup change required.

Candidate1 REJECTED by independent acceptance: after lost response and cache
eviction, logout returned200 but did not revoke the device. Owner authorized the
in-scope fix. Candidate2 adds AccountSession.refresh_parent_jti and an HMAC binding
of operation+parentJTI+currentJTI, via accounts0013_refresh_operation_binding.
Only logout uses this durable binding; access recovery still requires the90s
encrypted cache receipt. Different operation/device, expired parent and subsequent
rotation (including a worker that does not update new metadata) remain denied.
Legacy sidless adoption is also covered. No working DB migration performed.
Focused attempt9:29 PASS; added expired-parent/mixed-worker guards, attempt10:31
PASS. Exact16 hashes in recovery-candidate2-hashes.json sent to independent acceptance;
frontend/config/AuthProvider/lock hashes verified unchanged from candidate1, so
frontend build/client13 evidence remains applicable. Expanded95 attempt11:93 PASS,
same2 signup baseline failures. System check/log12 and migration drift/log13 PASS.
New browser-recovery-v2 batches1/2:4+4 PASS (lost response/reload/logout and sibling
tab/account switch on desktop/mobile). Existing-session and natural-repeat checks
remain in progress. Candidate2 source frozen; independent decision still pending.
Runtime cleanup27.11: backend exec9657 and browser exec40229 both exited0 after
explicit stop; isolated runtimes cleaned up. Canonical Vite5173 PID9740 remains
listening. Final candidate16 hashes match after checks. Previous browserexec96837 stopped
normally after diagnostic; no foreign service stopped. Canonical Vite5173 left alone.
503 diagnostic original/current token both PASS (browser-recovery-4.log,2passed/
2mobile skips, navigator.online=true). It does not explain away the earlier order-
dependent missing notice. Diagnostic attempts2/3 failed on config path/project
selection, corrected before execution; no application assertions were weakened.

Independent retained baseline browser-remainingqa-1.log: QA028 active client-task
list return without reload PASS (desktop; mobile deliberately skipped). QA003
client history exposes client_created on desktop/mobile; task-history test has an
unresolved locator timeout and is not evidence of a localization defect. Four
failures/one pass/one skip overall, no closure claimed. Old interactive runtime's
stdin is already closed; no foreign processes stopped to recover it.

Owner authorized continued work across the agreed Q1/Q2 remainder, including
minimal proven session fixes and independent QA IDs between acceptance handoffs.
Preserve dental pauses, Market exclusion, no CI/deploy/working DB/live calls.
Current base0ad21af5; exact7dc snapshot remains a read-only reproduction source.
Prior result: one interrupted-refresh failure plus later PASS → new evidence:
refresh response aborted during navigation after server rotation → minimal delta
must preserve cookie-write ordering, token rotation/revocation and session identity.
Repeat unchanged QA011 five times as a bounded order/timing experiment, not synthetic
evidence of the original QA025 report. No new UI appearance/copy planned.
Skills already applied: access review, verification, frontend review and Anti Slop
during; retain existing session notices/drafts, safe retry and isolation contracts.
Checks: problem navigation order, cookie serialization across tabs/reload/login/logout,
identity/denial/revocation, focused auth tests if backend changes, frontend build and
affected browser gate. Scope permits clean token.ts/regression paths; coordinator
confirmed no known competing work there. Dirty AuthProvider remains untouched.
Naive fetch keepalive alone is insufficient to guarantee cookie ordering after
unload: Web Locks termination releases document locks. See
[W3C termination](https://www.w3.org/TR/web-locks/#termination-of-locks) and
[Fetch lifecycle](https://fetch.spec.whatwg.org/#concept-fetch-group-terminate).
Do not weaken blacklist/rotation or introduce grace policy to hide the failure.
Independent remainder: QA003 history/error localization; QA028 current client-task
projection; QA018 reuse existing custom-field editor, but ClientReferenceView and
ClientForm currently contain foreign WIP and require a concrete boundary first.
QA025–027 original-report evidence gaps remain distinct from local fixtures.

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

### Пересборка «Сотрудники» для стоматологии, начальный срез 27.11.2026

Принято владельцем: шаблон служит отправной точкой. Индивидуальные изменения
при приглашении и в карточке сотрудника не должны менять доступ остальных.
Владелец управляет доступами. Медицинские действия требуют отдельного назначения
и действующего основания. Сохранены текущие бизнесы, назначения и модель доступа.

Срез UI: для dentistry добавлен вход «Роли и доступ» в существующий редактор
общих ролей, поиск ограничен по ширине. Карточка сотрудника открывается по центру,
содержит действующие CRM-роль и филиалы и ведёт в медицинские назначения.
В приглашении роль явно названа CRM-ролью; переход к редактированию общей роли
убран из формы. Использованы существующие Dialog, токены, поля и локали RU/KK/EN.
Состав кнопок привязан к разрешениям, проверена доступность закрытия Escape.

Проверено под владельцем dental-acceptance-local в Chrome «Максим» на desktop:
строка ресепшена открывает модалку, Escape закрывает, «Роли и доступ» открывает
свой раздел, приглашение показывает фактический предварительный просмотр.
Снимок модалки просмотрен. Запись прав и отправку приглашения на рабочей базе
не выполняли. Мобильная и сквозная приёмка остаются открыты.

Следующий незакрытый результат: сохранить выбранные индивидуальные CRM-права,
филиалы и допустимое медназначение в приглашении, применить атомарно при принятии
с повторной проверкой полномочий, изоляции и актуальности; подключить тот же
редактор к действующему сотруднику и шаблонам. Существующее приглашение хранит
CRM-роль и ссылку на общую роль, а медназначение привязано к существующему участнику.
Проверить новый контракт на изолированных данных: принятие, отказ, повтор,
чужая клиника, изменение/отзыв прав пригласившего, прямые URL/API и шаблон,
изменённый после отправки. Снимок UI этого не доказывает.

Уточнение владельца: «Роли и доступ» остаётся вкладкой «Сотрудники». Добавлен интерактивный референс по выбранному сотруднику с колонками действий и отключением строки в черновике. Записи прав нет. В Chrome под владельцем проверены неизменный URL, возврат к сотрудникам и снятие всех флажков строки у ресепшена. Изменение назначения CRM-роли меняет одного участника; редактирование правил общей роли меняет их для использующих эту роль участников.

### Матрица сотрудников и шаблоны приглашений для стоматологии

Матрица остаётся вкладкой «Сотрудники». Владелец исключён из выбора.
Крестик означает, что действие отсутствует в каталоге данного раздела.
Матрица показывает все действия каталога CRM. При включении нового действия
выбирается область own, разрешения, которые не редактировались, сохраняют область.

Сохранение прав доступно владельцу стоматологии. POST
`/api/team/members/:id/individual-access/` проверяет клинику, активного
сотрудника и ревизию. Новые правила записываются в отдельную роль и назначаются
этому сотруднику атомарно с аудитом. Права других сотрудников и медицинские
назначения не меняются этой командой. Миграция не требуется.

«Приглашения → Шаблоны приглашений» открывает редактор отдельных шаблонов.
В форме приглашения шаблон необязателен. При отправке правила копируются в
отдельную роль, поэтому изменение шаблона не меняет существующие назначения
и созданные приглашения. CRM-роль по-прежнему задаёт базовые права для действий
без явного правила. Медицинские назначения оформляются в «Медицинский доступ».

Chrome, профиль «Максим», владелец локальной клиники: выбор без владельца,
снятие флажков и активная кнопка сохранения, переход к настройке шаблонов.
В рабочей БД для браузерной проверки правки не сохранялись и приглашения не
отправлялись. Изолированные результаты: `individual-access-backend-final.log`,
`individual-access-build-final.log` в `output/roles-access-20261127/`.

### Упрощение настройки доступов стоматологии

Предыдущая матрица и необязательные шаблоны → владелец подтвердил сетку, но сократил её до пяти действий и ежедневных разделов → общий стоматологический набор для сотрудника и приглашения. Anti Slop — существующие токены, понятные строки, прокрутка таблицы внутри диалога, подписанные чекбоксы. Убираем отдельный экран из настроек, клиническую авторизацию сохраняем. Приглашение с индивидуальными правами требует изолированной проверки снимка и отказа для не-владельца, затем сборки и проверки интерфейса.

Срез `c6a5f1a2` + локальные изменения. Сборка `npm run build` прошла (включая TypeScript, RU/KK/EN, приложение и виджет). Изолированные `check`, `makemigrations --check --dry-run`, `test apps.businesses.tests_individual_crm_access apps.businesses.tests_settings_team` прошли, 12 тестов. Chrome «Максим», владелец `dental-acceptance-local`: осмотрен скриншот приглашения, видны пять действий и шесть строк, «Оплаты → Просмотр» переключается клавишей Space, отдельного пункта медицинского доступа нет. Приглашение отменено. Проверка отдельной вкладки действующих сотрудников прервана таймаутом Chrome, мобильная проверка не выполнена. Локальная БД, доставка писем, CI и деплой не задействованы.

### Уточнение матрицы и навигации

Пять действий в компактной сетке → владелец уточнил отличие редактирования от сохранённого запрета → отдельное состояние редактирования, подсказки разделов, плоская навигация. Anti Slop: существующие токены, фокус у подсказки, отступы без заголовков, сохранение границ действующего каталога. Проверки: типы/сборка и сценарий владельца без записи в рабочую БД.

Сборка и словари RU/KK/EN прошли. Chrome «Максим», владелец тестовой клиники: три вкладки без отделов, сайдбар без заголовков, просмотр и редактирование матрицы, Space изменяет право и активирует сохранение, подсказка доступна с клавиатуры, скриншоты осмотрены. В приглашении нет крестиков, действие вне серверного каталога визуально отключено. Черновики отменены. Мобильную проверку и запись прав в рабочую БД не выполняли. Настройки бизнеса и делегирование остаются продуктовым решением.

### Делегирование настроек клиники

Матрица скрывала общее право настроек → владелец запросил три независимых действия → добавляем серверные разрешения изменения расписания, каталога услуг и сообщений о приёме. Старые роли сохраняют ранее выданный доступ через общее право, явные назначения имеют приоритет. Проверки: разрешённая операция, перекрёстные отказы и граница филиалов; сборка и доступность экрана. Личные настройки не входят в выдачу прав.

Изолированная SQLite: `check`, `makemigrations --check --dry-run`, 44 теста в наборах `apps.businesses.tests_individual_crm_access`, `apps.businesses.tests_settings_team`, `apps.branches.tests_management`, `apps.branches.tests_schedule_weekdays`, `apps.scheduling.tests_settings_delivery`: 43 PASS, 1 пропуск. Повтор на итоговом коде с созданием временной БД из моделей подтвердил тот же результат, включая перекрёстные отказы, 403 чужого филиала внутри сети и 403 общей смены для сотрудника с ограничением филиалов. Сборка приложения и виджета, TypeScript, RU/KK/EN прошли. Chrome под владельцем: три активных галочки в приглашении, осмотрен скриншот, изменение расписания активирует сохранение в матрице сотрудника. Черновики отменены. Браузерной записи, мобильной приёмки, CI и публикации не было.

### Отдельный стоматологический стенд для проверки ролей

Новый стенд `127.0.0.1:57639` → Django `127.0.0.1:57638`, канонический checkout, новая SQLite `dental-role-review.sqlite3` в отдельной папке Temp, isolated cookie namespace, почта в памяти. `/ready/` и страница входа доступны, 272 миграции применены только к этой базе. Smoke с настоящими логинами всех шести синтетических аккаунтов: три настройки у владельца и CRM-администратора (медруководителя), очередь записи у ресепшена, чтение готовности завершения у назначенного врача; остальные аккаунты получают 403 на том же черновике. При создании данных подтверждён отказ ресепшену для второго тенанта. Вкладки на 5173 относятся к одному фронту, вкладка на 58315 — другой стенд с собственной временной SQLite. Основная PostgreSQL `platformacrm` на 55432 имеет 272 записи миграций и ту же дату последней записи до/после, хеш `db.sqlite3` совпал. Существующие процессы не остановлены. В браузере открыт экран входа нового стенда, запись клинических действий не выполнялась.

### Видимость ИИ-агентов в стоматологии

План локальной приёмки. Ранее доступные действия проверялись на уровне API → на экране врача видны пункт и кнопка создания при отказе → для стоматологии согласовать видимость входов и прямых URL с правом просмотра агентов. Переиспользовать экран 403 без монтирования рабочих компонентов; проверить клавиатурный возврат, меню и действия под врачом и владельцем на отдельной базе. Риск — случайно скрыть рабочий путь владельца или изменить доступ в общей CRM. Гейты — сборка и целевые браузерные сценарии.

Приёмка 29.11.2026, dirty snapshot на `00845874`, стенд `127.0.0.1:57639` → `57638`, отдельная SQLite `dental-role-review.sqlite3`. Chrome, реальные учётные записи врача и владельца. Врач: пункта нет в боковом меню и палитре Ctrl+K, основной и вложенный URL показывают 403 без формы/CTA, Enter по ссылке возврата ведёт на главную. Владелец: пункт есть, основной и вложенный URL открывают рабочую область, на пустом стенде кнопка открывает диалог «Новый агент». Снимки отказа и рабочего экрана визуально проверены. Агент не сохранялся, провайдеры не запускались. Проверка API: у врача GET списка 200 с пустым результатом и POST создания 403, у владельца GET 200. Настройки и права API не менялись. Сборка `npm.cmd run build` (RU/KK/EN, TypeScript, web/widget) прошла с предупреждением Vite о размере чанков. Отдельные мобильные размеры, остальные роли и операции с уже созданным агентом этим срезом не проверены. Основная БД, CI и деплой не использовались.

### Видимость настроек по матрице приглашения

Предыдущий срез закрыл ИИ-агентов → в приглашении отсутствует отдельное редактирование общих настроек, а ссылки управления могут открываться по праву чтения → добавить настройку в существующую сетку и согласовать навигацию с прямыми URL. Независимые разрешения на расписание, услуги и шаблоны сохраняются. Приёмка: серверный сценарий приглашения, сборка и браузерная проверка двух аккаунтов на отдельной базе. Переиспользовать 403, пять столбцов и существующие поля, без новых экранов.

Анализ покрытия приглашения в текущем интерфейсе

| Область | Что может настроить владелец | Что остаётся отдельно |
| --- | --- | --- |
| Пациенты, заявки на приём, календарь, сообщения, оплаты, задачи | Права на поддерживаемые действия в пяти столбцах | Область записи и назначение. Новый общий CRM-флаг даёт область «свои», существующая область сохраняется. Чтение оплат дополнительно требует чтения пациентов. |
| Настройки бизнеса | Изменение профиля, управление филиалами, специалистами и ресурсами | Личный интерфейс остаётся в «Мой аккаунт». Явно выданный доступ к подключениям или медицинской конфигурации по-прежнему открывает соответствующие разделы. |
| Расписание, услуги, шаблоны сообщений | Три независимых переключателя изменений | Сервер проверяет фактическую область филиала. Изменение общих настроек сохраняет видимые значения трёх переключателей при записи. |
| Сотрудники, интеграции, аналитика, ИИ, аудит, автоматизации | Нет независимых переключателей в приглашении | Действуют имеющиеся права роли и шаблона. Отсутствие строки не означает отсутствия права. |
| Клиническая работа | CRM-матрица не выдаёт клинические полномочия | Медицинские назначения, филиалы, пациент, конкретный приём, подпись и выдача проверяются отдельными правилами. |

Доказательства 29.11.2026, dirty snapshot на 00845874. На 57639 с отдельной SQLite у владельца проверены открытие профиля и независимое переключение общих настроек и расписания в приглашении. Осмотрен снимок модального окна, закрыто через «Отмена». Врач получил отказ на прямых адресах профиля и филиалов. В тестовой учётной записи врача отдельно разрешены медицинские шаблоны и реквизиты, эти разделы остаются видны. В изолированной SQLite тесты individual CRM access и settings team — 15 PASS, включая создание и принятие ручного приглашения, сохранение права на расписание и отказ API изменения профиля. Позднее проверен сквозной сценарий на 57641 → 57640. Приглашение создано и принято через API, после входа нового сотрудника через Chrome пункт «Настройки» отсутствует, прямые ссылки на настройки и услуги показывают 403, а из «Управления» открывается только выданный «График работы». Осмотрен финальный экран отказа. Первичный отказ 503 при проверке медицинских прав исправлен. Перед повтором принятия миграция onboarding.0001 применена только к тестовой SQLite. Полный обход полей и кнопок рабочих экранов и мобильная приёмка открыты. CI, деплой и рабочая БД не использовались.

Итоговая сборка npm.cmd run build, Django check и makemigrations --check --dry-run прошли. Промежуточная сборка встретила временную ошибку типов в параллельном WIP Formy; повтор на текущем checkout прошёл без изменений Formy в этой задаче.

### Рабочие экраны стоматологии с ограниченными правами

Ранее проверены ИИ-агенты и настройки → карточки, поиск и действия имеют отдельные точки входа → согласовать доказанные расхождения с существующими разрешениями. Проверить отдельного сотрудника с выборочными запретами и врача на локальном стенде: прямые URL, видимые команды, read-only поля и доступ к разрешённым страницам. Переиспользовать существующие экраны отказа, стили и i18n. API остаётся источником объектных и клинических разрешений.

Проверки 29.11.2026, dirty snapshot 00845874, отдельная SQLite dental-role-review.sqlite3; фронт 57641/57643, API 57640/57642. Под оператором с запретами подтверждены 403 на /app/appointments, /app/calendar, /app/leads, /app/tasks, /app/conversations, /app/payments, /app/analytics, /app/timeline, /app/automations, /app/integrations. После обновления auth/me проверены 403 на /app/documents, /app/documents/form-057, а также у пациента на visits, payments, medical-record, documents и patient-data. Карточка пациента в разрешённом режиме чтения открывается без редактирования и закрытых вкладок. У назначенного врача открылись реестр, 057/у и медкарта пациента. Второй профиль того же тестового оператора с разрешением читать переписки открыл синтетический диалог: отсутствуют поле и кнопка отправки, операции в шапке, массовый выбор и закрытые блоки контекста; Cmd+K показывает пациентов и сообщения и скрывает команды приёмов. Проверены скриншоты разрешённой карточки, реестра, отказа и переписки. Никаких сообщений наружу не отправлялось.

Серверные тесты apps.medical.tests_role_access, apps.medical.tests_record_registry, apps.medical.tests_form_057 в отдельной SQLite — 28 PASS. Клиентские global-search и daily-workspaces-policy — 10 PASS. Дополнительно применены серверные флаги медицинской навигации; объектные, филиальные и медицинские проверки в API сохранены. Вручную не пройдены все комбинации полей, ролей, филиалов и действий в каждой карточке, отдельные мобильные размеры и полный цикл медицинского редактирования. Основная БД, CI и деплой не использовались.

### Приёмка филиалов и мобильных прав

Добавлены синтетические второй филиал, другая клиника и приём в отдельной SQLite. Chrome ресепшена подтвердил ошибку: URL второго филиала показывал очередь первого. Минимальная правка — при явном недоступном филиале экран 403 и ссылка возврата вместо подстановки первого. Переиспользовать существующий 403, сохранить рабочий выбор филиала и раздельные CRM/медправа. Проверки: свой/чужой филиал и другой тенант, настольный и мобильный размеры, роли ресепшен/ассистент/врач/медруководитель, сборка и допустимые действия.

Chrome 29.11.2026, checkout 00845874 + рабочие изменения, 57643 → 57642, отдельная SQLite. Второй филиал той же клиники и филиал другой клиники — синтетические. Приём № 3 во втором филиале. Мобильная ширина 390, высота 844, Chrome viewport override, в конце сброшен.

| Роль | Компьютер | Мобильный экран и филиалы |
| --- | --- | --- |
| Ресепшен | Ссылка второго филиала сначала показывала первый, после исправления 403. | Первый филиал доступен: поиск, создание, вкладки очереди и записи. Другой тенант 403; реестр документов 403. |
| Ассистент | Принятый приём открывается, ресепшен по прямой ссылке 403. | Принял приглашение, открыл свой приём, дошёл до списка шаблонов. Есть создание черновика, кнопок подписи и выдачи нет. После добавления утверждённого синтетического шаблона и нового приёма под текущим ключом проверены поля текста и комментария и сохранён черновик на 390×844. На старом приёме предпросмотр возвращал 503: в процессе стенда отсутствовал ключ тестовой зашифрованной версии. |
| Второй врач | Открыл свой приём № 2. | Свой приём отображается, карточка приёма второго филиала не выдаётся. API также проверен для чужого назначения в первом филиале. |
| Медруководитель / CRM-администратор | Открыл создание личного медицинского шаблона, видны поля и блокировка пустого сохранения. | Открыл 057/у, в выборе филиалов только разрешённый. Независимого полного прогона подписи и выдачи через Chrome здесь не было. |
| CRM-менеджер | Выяснено, что карточка приёма второго филиала возвращалась с заметками. После серверного исправления 404 на карточке, 403 на прямом адресе календаря с закрытым филиалом. | Свой филиал и создание задач доступны. Ввели название задачи, сохранение стало активным, черновик отменён. Закрытый филиал приёмов показывает 403. |
| Ограниченный оператор | График по ссылке филиала другой клиники 403. | График первого филиала открывается, второй филиал 403. |
| CRM-администратор без медицинского назначения | Приём своего второго филиала открыт, клинический блок закрыт. | Приём первого филиала и прямой URL 057/у недоступны. |
| Владелец | Открывает второй филиал клиники, ссылка на филиал чужой клиники 403. | В приглашении переключили право настройки бизнеса и отменили черновик. Заголовок строки после прокрутки был обрезан, после закрепления колонка остаётся видимой, Space переключает чекбокс. |

API под шестью отдельными реальными логинами: очередь первого/второго/чужого филиалов, контекст трёх приёмов, медицинский реестр и приглашения ассистента. Только ресепшен прочитал очередь первого филиала, у врача 1 открыт приём 1, у врача 2 — приём 2, приём 3 обоим закрыт. Для менеджера CRM-карточки первого/второго филиала 200/404, у владельца 200/200. Списки и связанные приёмы в карточке пациента повторяют ту же область. До принятия приглашения API рабочего пространства ассистента вернул 403. После принятия — 200. Два параллельных запроса при первом открытии в dev давали 503/200. Повтор после правки двойного запуска: принятый приём открыли на компьютере и мобильном размере сразу, экран выбора шаблона доступен; серверный аудит сохранён.

Изолированные серверные наборы: 27 PASS (CRM-карточки, рабочее пространство ассистента, завершение приёма) после правки филиалов. Дополнительный срез до этой правки: 22 PASS, 1 skip (ассистент API и workspace, завершение приёма, недельное расписание). Проверены снимки 403, ассистента, реестра 057/у и сетки прав. Рабочая БД, внешняя доставка, CI и деплой не задействованы.

Итоговые npm.cmd run build, Django check, makemigrations --check --dry-run и git diff --check прошли. В календаре и списке приёмов дополнительно проверено, что закрытый branch из URL даёт 403, а доступный остаётся рабочим при 390×844. Настольные и мобильные права проверены репрезентативными операциями, не исчерпывающим произведением ролей, объектов и полей. Клинические подпись и выдача опираются на ранее записанную API-приёмку, в новом прогоне пользовательский цикл обеих операций не выполнялся.

### Филиалы, область записей и сводка доступа сотрудника

03.12.2026, согласованное расширение CRM ROLES/ACCESS. Приёмка 29.11 покрыла ограничения приёмов и компактную матрицу → в приглашении нет филиалов, область новых прав скрыта → добавляем выбор и сводку в существующие приглашение и карточку, сохраняя пять действий и необязательный шаблон. Кандидат `aa18241c` в каноническом checkout `codex/patients-list-reference`, рабочая копия смешанная. Переиспользуем BranchAccess и individual access. Риски: назначение чужого филиала, устаревший филиал при принятии, расхождение сводки и настроенных прав. Проверки: изолированная миграция, Django check и drift, положительные/отрицательные и совместимые сценарии приглашений/филиалов, сборка и достижимая форма на тестовом стенде. Клинические назначения и доставка за рамками изменений.

Стенд `http://127.0.0.1:52622` → `52621`, отдельная SQLite, миграция businesses 0017 применена в изолированной среде. Почта в памяти. Под владельцем в браузере проверены два активных филиала и исключение неактивного, блокировка отправки без выбора в клинике с двумя филиалами, необязательный шаблон, пять действий и изменение сводки по двум областям. Браузер выпустил синтетическое приглашение во второй филиал. HTTP принятие вернуло 200. Предпросмотр API подтвердил appointments.view=business и appointments.update=own. После входа API отметил доступным только второй филиал. В карточке владельца подтверждены исходный филиал, обе области, сохранение второго филиального назначения и отдельное сохранение изменения области записей. У действий сохранения роли и прав разные подписи.

Встроенный браузер, настольный размер и 390×844. Снимки формы и карточки визуально проверены. На мобильном размере филиал переключается клавишей Space, пять действий в прокручиваемой матрице, ширина документа 390. Приглашение без шаблона на мобильном проверено до отправки, черновик отменён. Рабочая БД, внешняя доставка и деплой не задействованы.

Итоговая сборка `npm.cmd run build` прошла, включая TypeScript, RU/KK/EN и виджет. Vite выдал предупреждение о размере отдельных чанков. `manage.py check` и `manage.py makemigrations --check --dry-run` прошли. Изолированный `manage.py test` для `apps.businesses.tests_invitation_branches`, `apps.businesses.tests_individual_crm_access`, `apps.businesses.tests_invitation_preview_access`, `apps.businesses.tests_invitation_token`, `apps.businesses.tests_invitation_delivery` и `apps.branches.tests_access` завершился 46/46. Промежуточный прогон получил 429 вместо 409 в существующей проверке повторной отправки со старой ревизией. Повтор того же набора без изменения логики повторной отправки прошёл. Diff hygiene проверена, включая новые файлы.

Локальная приёмка этого среза завершена. Рабочий кандидат зависит от уже имеющихся незакоммиченных изменений индивидуальной стоматологической матрицы. В индексе есть отдельные изменения, в исходящем диапазоне ветки есть коммиты других задач, поэтому результат сохранён в рабочей копии. CI не запускался.

### Точечные действия и поля стоматологии

04.12.2026. Предыдущий срез сохранил филиалы и области пяти действий → требуется контроль отдельных операций → раскрываемые настройки переноса/отмены приёма, возврата и чтения/изменения внутренних заметок. База aa18241c и смешанный WIP. Переиспользуем RolePermission, существующие денежные и клинические команды, индивидуальную матрицу, шаблоны приглашений и текущие проверки объекта. Риск: ложное обещание доступа или обход через альтернативную команду/импорт. Проверки: точечная настройка, отсутствие расширения базовых прав, положительные и запрещённые команды, регрессии базы, сборка, достижимые настройки и интерфейс ограниченного сотрудника в изолированной среде.

Изолированный стенд `49672` → `49671`, SQLite из синтетического стенда 29.11,
новая тестовая клиника и учётные записи, почта в памяти. Вызовы обычного HTTP API
под владельцем и сотрудником. До ограничений доступны обе операции с приёмом,
возврат и заметка. После индивидуальной настройки прямые cancel/reschedule/refund
и PATCH заметки вернули 403, обе операции приёма исчезли из разрешённых действий
карточки, can_refund=false. Право на приход сохранилось (201). Без редактирования
заметка читается, после запрета просмотра текст скрыт, владелец продолжает его
видеть. Тестовое приглашение создано (201) и принято (200), запрет отмены
сохранился при разрешённом общем update. Сборка и три словаря прошли.

`manage.py check` и `manage.py makemigrations --check --dry-run` прошли.
`npm.cmd run build` прошёл, включая RU/KK/EN, TypeScript и виджет. Целевой
набор `manage.py test apps.businesses.tests_dental_detail_access --keepdb`
прошёл 5/5, включая защиту запрета от общего редактора. Повтор с закрытыми
SQLite-соединениями завершился кодом 0 после ошибки очистки временного файла
в первом запуске. Итоговый расширенный набор — 109/109 через `manage.py test
--keepdb` в отдельной копии актуальной схемы после flush и проверки отсутствия
записей Business. Метки: `apps.businesses.tests_dental_detail_access`,
`apps.businesses.tests_individual_crm_access`, `apps.businesses.tests_invitation_branches`,
`apps.clients.tests_sensitive_notes`, `apps.payments.tests`, `apps.core.tests_crm_cards`,
`apps.scheduling.tests`. Дублирующий запуск с развёртыванием схемы с нуля остановлен
после успешного расширенного набора.

Chrome подключился после первоначальных сбоев. У владельца проверены пять
действий, три закрытых по умолчанию блока и переключение отмены в приглашении
с отменой черновика. В карточке реального тестового сотрудника включён просмотр
заметки при выключенном редактировании, сохранение подтверждено повторным чтением.
Под сотрудником прямая ссылка `/app/appointments/5?form=reschedule` открыла
карточку без диалога переноса. В меню статуса остались подтверждение, завершение
и «Не пришёл», отмены нет. Поле заметки в редакторе отображалось текстом без
ввода. В журнале оплат видны поступления и «Добавить оплату», кнопки возврата
нет. Снимки приглашения на компьютере и карточки приёма при 390×844 осмотрены.
Мобильный override сброшен.

Локальная приёмка среза завершена. Изменения в смешанной рабочей копии
`codex/patients-list-reference` на `aa18241c`. Публикация блокируется общими
незакоммиченными зависимостями и отдельными исходящими коммитами. Новых миграций
в этом срезе нет. CI, внешние провайдеры и рабочая база не задействованы.

## Компания и доступы из прототипа

04.12.2026. Предыдущий срез подтвердил права по действиям и филиалам.
Согласованный прототип добавил компактную «Компанию», матрицу по сотрудникам,
отдельный экран приглашения и замену пользовательской роли. Перенос использует
действующие разрешения, карточку сотрудника и процессы приглашений. Для email
и сайта компании добавлена миграция `businesses.0018`; логотип задаётся URL.

- Изолированная SQLite, `manage.py check`, `makemigrations --check --dry-run`
  и `manage.py test --noinput` по `apps.businesses.tests_settings_roles`,
  `tests_settings_team`, `tests_individual_crm_access`, `tests_dental_detail_access`,
  `tests_invitation_branches`, `tests_invitation_preview_access`,
  `tests_profile_writes`, `tests_role_visibility`. 53 PASS. После добавления
  проверки принятия по сохранённой ссылке `tests_settings_roles` повторён, 4 PASS.
  Проверены запрет чужой роли-замены, отказ для другого сотрудника, устаревшая
  сверка назначений и запрет изменения роли владельца.
- Chromium Desktop Chrome и Pixel 7, тестовые данные, реальные локальные Django
  API. Сохранение компании после перезагрузки, фильтры по роли и филиалу,
  назначение и переименование роли, отражение изменений в матрице, сохранение
  индивидуальной ячейки, выпуск приглашения с изменённым правом и филиалом.
  Перед удалением показаны сотрудник и приглашение, требуется замена. После
  замены филиалы и ссылка сохранились, лишнее право на создание не появилось.
  Кадры и журналы в `output/settings-redesign-20261204`. Почта перехвачена
  тестовым транспортом.
- Локальная сборка `npm run build` и проверка RU/KK/EN. Рабочая база требует
  применения `0018`; здесь схема применялась в изолированном прогоне.
  Срез в `C:/Users/user/Desktop/PlatformaCRM`, ветка
  `codex/patients-list-reference`, база `aa18241c`. Общие файлы содержат чужой
  WIP, в исходящем диапазоне 28 коммитов. Коммит, push, CI и выкладка не выполнялись.

### Применение на рабочей локальной базе

04.12.2026. По явному поручению владельца выполнен целевой `migrate businesses
0018_business_company_contacts` на закреплённом PostgreSQL `127.0.0.1:55432/platformacrm`.
План содержал обязательную `0017` и целевую `0018`, обе применены. До изменения
сделан локальный `pg_dump` и проверен каталог архива через `pg_restore --list`.
Новые поля и журнал миграций подтверждены запросами, число бизнесов осталось 4.
Остальные миграции по другим приложениям не применялись.

`dev.ps1` переиспользовал все запущенные службы и завершился предупреждением об
отдельных миграциях. Backend health и Vite HTTP200, anonymous auth HTTP401.
В Chrome открыт «Доступы → Роли и доступ» под действующей сессией специалиста.
Через локальный API с теми же правами подтверждены HTTP200 на чтении сотрудников,
ролей, каталога и филиалов в read-only транзакциях. В браузере при первой загрузке
были ошибки запроса, расширение не подтвердило заполненную таблицу при повторном
осмотре. Для редактирования матрицы и замены роли требуется сессия владельца.
Уведомления остаются на устаревшей схеме (`notifications.0008`). Серверная среда
и назначения ролей не менялись.

### Единая страница «Сотрудники»

05.12.2026. Индивидуальные права, филиалы и приглашение приняты в прежнем UI → утверждён референс одной таблицы → переносим приглашение в её новый столбец и сохраняем управление правами существующих сотрудников. Канонический checkout, `codex/patients-list-reference`, база `aa18241c`, предшествующий смешанный WIP. Переиспользуем текущие CRM API, роли, клинические проверки отдельно, управление филиалами и жизненный цикл ссылки. Изменение схемы, медицинских полномочий, уведомлений, BusinessEvent и AI за рамками. Проверяем сборку и изолированный сценарий desktop/mobile: независимые права сотрудников, филиалы, предварительная сводка, отправка/принятие, ошибка и повтор, доступ при старом URL. Основной стенд используется для демонстрации без записи.

В стоматологии экран «Сотрудники» объединил матрицу, индивидуальные права и
приглашение. Сводка черновика отражает точечные запреты. Карточка сотрудника
доступна по имени в столбце. Работа с отправленными ссылками находится в
раскрываемой истории. Медицинский доступ указан как отдельное назначение.

На основном стенде `127.0.0.1:5173` под владельцем подтверждены заголовок,
матрица, открытие и закрытие нового столбца без отправки. В изолированном
Chromium итоговые два сценария матрицы прошли при 1440 и 390 px. Смена права
сохранилась у одного сотрудника, право второго осталось прежним. Проверены
перенаправление `#roles`, карточка сотрудника, новый столбец, сводка с запретом
отмены, 503 со сохранением полей и галочек, повтор с 201 и принятие с 200.
Получатель сохранил право редактировать приёмы без права отмены и получил
выбранный филиал. Снимки осмотрены. Доставка в локальную почту, база SQLite.

`npm.cmd run build` прошла для приложения и виджета, включая три словаря.
Django `check`, `makemigrations --check --dry-run` и 40/40 в наборах
`tests_individual_crm_access`, `tests_invitation_branches`,
`tests_dental_detail_access`, `tests_invitation_preview_access`,
`tests_invitation_token` и `tests_invitation_delivery` прошли.
Браузерный запуск `playwright.dental-signup.config.ts --grep "dental employees matrix"`
дал 2/2. Четыре сценария входа после регистрации RU/KK/EN прошли в предыдущем
прогоне того же интерфейса. Логи в `output/employees-matrix-20261205`.
Локальная приёмка завершена. Код остался в смешанной рабочей копии и зависит
от предыдущего незакоммиченного кода прав. Исходящие коммиты других задач
блокируют публикацию с этой ветки. CI, деплой и миграции рабочей базы не запускались.

### Компактная матрица стоматологии

06.12.2026. Принята одна таблица с приглашением в столбце → утверждён компактный референс после сверки с MacDent → добавляем обзор, фильтры, видимые филиалы и области, редактирование одного столбца и ручную настройку приглашения. Канонический checkout `codex/patients-list-reference`, база `aa18241c`, смешанная рабочая копия. Используем прежние catalog, individual access и invitation API, проверку филиалов и локальную почту. Схема, клинические назначения, допустимые области, события, уведомления и AI вне изменений. Риски: видимость области с запретом и зависимостями, правка другого сотрудника, расхождение сводки с выданными правами. План приёмки: Chromium 1440/390 с поиском, фильтрами, сохранением одной правки и штатной карточкой, приглашением с филиалом, ошибкой/повтором и проверкой принятых прав, сборка, существующие изолированные тесты доступа и приглашений.

Код UI добавляет отдельную строку владельца, компактные столбцы с филиалами,
поиск и фильтры, статусы групп, области в строках и точечное редактирование
одного сотрудника. Рабочую базу не меняли. На изолированном стенде с тестовой
SQLite и локальной почтой принят сценарий 390 px. На 1440 px прошли изменение
прав одного сотрудника, повтор отправки после синтетической 503, принятие
ручного приглашения и проверка эффективных прав. Итоговая проверка списка
филиалов упала: приглашение содержало выбранный филиал, получатель с выданным
`appointments:update` без `appointments:view` получил пустой список филиалов.
Следующий шаг — отдельно подтвердить сохранение привязки и выяснить ожидаемую
видимость филиала при таком наборе прав. Этот сценарий остаётся OPEN.

Артефакты в `output/employees-compact-20261206`. Команда Playwright через
`playwright.dental-signup.config.ts` с фильтром `dental employees matrix|manual dental signup`
нашла 2 сценария матрицы: 1 PASS, 1 FAIL. `npm --prefix frontend run build`
прошла проверку 10060 ключей RU/KK/EN, типизацию и сборку приложения и виджета.
Результат изолированного набора шести модулей приглашений и доступа см. в
`django.log`; на момент остановки он ещё выполнялся. Проверка пробелов в
затронутых отслеживаемых файлах и новом файле матрицы пройдена. Новые прогоны
остановлены по лимиту владельца при остатке Codex 71%. Основной стенд 5173
браузером на этом срезе не проверен. Коммит, публикация, CI и деплой не выполнялись.

### Статичные строки прав сотрудников

Уточнение владельца после статичного референса: оставить все действия видимыми
без раскрытия и убрать сводный статус «Частично». Меняем только представление
матрицы в каноническом checkout `codex/patients-list-reference`, база `aa18241c`.
Границы полномочий, API, схема, уведомления и клинические назначения прежние.
Проверяем двоичные состояния, наличие всех строк, сохранение у одного сотрудника
и принятие приглашения с филиалом на 1440 и 390 px. Для ранее открытого случая
проверяем сохранённую привязку у владельца отдельно от видимости списка у
получателя. Владелец явно разрешил продолжить ниже прежнего порога Codex.

В матрице семь групп со статичными заголовками. Все действия показаны сразу.
Каждая ячейка показывает «Разрешено» или «Закрыто», область записей вынесена
на отдельную строку разрешённой ячейки. Удалены агрегатные статусы групп.

Изолированный Chromium 1440/390, `playwright.dental-signup.config.ts --grep "dental
employees matrix"`: 2 PASS. Проверены отсутствие раскрытия у строк, права
переноса, возврата и заметок, запрет и разрешение после изменения у одного
сотрудника, фильтры и штатная карточка, retry после синтетической 503,
принятие приглашения и эффективные права. В обоих сценариях подтверждена
сохранённая филиальная привязка через список сотрудников владельца. В ручном
сценарии без `appointments:view` получатель закономерно получает пустой список:
`BranchViewSet` требует право просмотра приёмов для списка филиалов. На мобильном
сценарии с правом просмотра доступен к записи только выбранный филиал. Снимки
обеих ширин осмотрены. Логи и снимки в `output/employees-static-20261206`.

`npm --prefix frontend run build` PASS, 10058 ключей RU/KK/EN, типизация,
приложение и виджет. Изолированный `manage.py test --noinput` для
`tests_individual_crm_access`, `tests_invitation_branches`, `tests_dental_detail_access`,
`tests_invitation_preview_access` и `tests_invitation_token` дал 31 PASS.
Проверка пробелов в затронутых документах, словарях и незакоммиченных файлах
матрицы и сценария не нашла нарушений. Предыдущий расширенный серверный прогон до этой правки
показал отдельное расхождение в тесте повторной отправки: 429 вместо 409 для
устаревшей ревизии. Данный срез не меняет отправку или серверную авторизацию.

Канонический `dev.ps1` вернул 0. На основном стенде получены HTTP 200 для
здоровья Django, маршрута настроек и текущего модуля матрицы со статичными
строками. Прикладные браузерные изменения выполнялись на изолированном стенде.
Рабочие данные и схема не менялись. Текущая ветка содержит 28 исходящих
коммитов разных задач и ранее застейдженные изменения других авторов. Этот
срез зависит от незакоммиченного компонента предыдущей матрицы, поэтому
коммит, push, CI и деплой не выполнялись.

### Содержимое страницы «Сотрудники» скрыто

После приёмки статичной матрицы владелец поручил убрать всё содержимое
стоматологической страницы. Сохраняем шапку CRM, навигацию настроек и текущий
маршрут. Убираем подключение стоматологической панели в интерфейсе, сохраняем
её исходный код, данные, API и настройки остальных отраслей. Проверяем чистую
область на обычном URL и на прямой ссылке приглашения, доступность навигации
на компьютере и телефоне, сборку и раздачу изменения основным стендом.

В стоматологической ветке маршрута панель сотрудников не монтируется. Навигация
к другим разделам работает как прежде. `playwright.dental-signup.config.ts --grep
"dental signup .*real module"`: 4/4 PASS, Chromium 1440/390, RU/KK/EN.
Проверены переход с «Компания» из меню, пустая рабочая область и прямая ссылка
приглашения через прежний `#roles`. Прежние сценарии матрицы сохранены как
отключённые, пока интерфейс скрыт. В логе изолированного стенда зафиксированы
фоновые 500 при обновлении токена на SQLite; проверки страницы завершились.
`npm --prefix frontend run build` PASS. На 5173 маршрут и обновлённый модуль
ответили HTTP 200. Логи в `output/employees-empty-20261206`. Данные сотрудников
и рабочую базу не изменяли. Публикации не было из-за смешанной ветки.

## Матрица сотрудников по утверждённому референсу

Пустая панель 06.12 → владелец утвердил матрицу → вернуть существующий TeamSection в layout настроек, обновить ячейки и заголовки, использовать действующие CRM-права и BranchAccess. Граница: стоматология, без изменений авторизации, базы и клинических назначений. Риски: показ и сохранение неправильного права, повторная запись, мобильный скролл. Проверки: сборка, изолированные сценарии матрицы с сохранением и повторным чтением на 1440/390. База aa18241c, codex/patients-list-reference, уже смешанная рабочая копия.

- `npm --prefix frontend run build`: PASS (i18n, TypeScript, CRM и виджет).
- В изолированном runtime `manage.py test apps.businesses.tests_individual_crm_access apps.businesses.tests_dental_detail_access apps.businesses.tests_invitation_branches --noinput`: 17 PASS, system check без замечаний.
- В изолированном runtime `playwright test -c playwright.dental-signup.config.ts -g "dental employees matrix|real module survives login"`: 6 PASS, включая 1440/390. Оба прогона матрицы подтвердили POST 200, сохранённый запрет после перезагрузки, сохранённое право соседа, фильтры и приглашение с филиалом. Первый запуск остановился по таймауту запуска Django. Повтор использовал копию одноразовой тестовой SQLite и применил недостающие миграции. После PASS Windows задержала закрытие файла, временная БД удалена после остановки серверов. Скриншоты 1440/390 просмотрены.
- Chrome на основном стенде 5173: секция и внутренний сайдбар открываются. В выбранной клинике только владелец, изменение рабочих прав не выполнялось.
- Матрица использует действующие действия API. Очередь ресепшена зависит от клинического назначения и филиала. Для её индивидуальных переключателей нужен отдельный серверный контракт.
- Публикация заблокирована 28 предшествующими коммитами вне этого изменения и зависимостью от ранее незакоммиченных файлов матрицы и backend. CI и деплой не запускались.

### Пустая матрица и приглашение в модалке

Предыдущая матрица прошла тесты с сотрудниками → владелец показал пустую клинику и форму в заголовке таблицы → оставляем каркас и переносим приглашение в Dialog. Проверки: пустая матрица, плюс и прямая ссылка, отмена, ошибка/повтор отправки, роль и филиал после принятия. Серверный контракт прав не меняется.

Проверено 06.12 на грязной копии `aa18241c`: сборка `npm --prefix frontend run build` PASS. Изолированная выборка `playwright test -c playwright.dental-signup.config.ts -g "dental employees matrix|real module survives login"` дала 6 PASS. После закрепления подвала и сворачивания филиалов повтор `-g "dental employees matrix"` дал 2 PASS на 1440/390. Подтверждены сохранение индивидуального права, повтор отправки после 503, ответ 201 и сохранение выбранных роли и филиала после принятия. На 5173 проверены пустая таблица, плюс, закрытие и открытие по прямой ссылке. Полные снимки до и после сохранены вне репозитория. Рабочих писем не отправляли. Публикация остаётся заблокированной текущей веткой и смешанными зависимостями выше.

Пустая матрица с плюсом → владелец попросил убрать оформление вокруг неё → скрыть плашку владельца, фильтры, легенду и подсказки при отсутствии сотрудников. При нуле результатов фильтры и сообщение сохраняются. Проверки: сборка и Chrome 5173.
Сборка npm --prefix frontend run build прошла. Chrome на 127.0.0.1:5173 показал два заголовка и одну строку с плюсом, без поиска, фильтров и подсказок. Плюс открыл модалку. Заполненная матрица и сохранение в этом срезе повторно не проверялись. Публикация заблокирована теми же 28 коммитами и смешанными зависимостями.

### Рабочая область сотрудников скрыта

Пустая матрица с плюсом → владелец потребовал удалить весь контент страницы → секция стоматологии не монтируется, включая прямую ссылку приглашения. Серверные права не затронуты. Контроль: сборка и Chrome обеих ссылок на 5173.
Проверено: сборка прошла, Chrome на 5173 показал ноль видимых элементов рабочей области и ноль модалок на обеих ссылках; сайдбар доступен. Playwright-ожидания обновлены, полный набор не запускался. Изменение локальное: ветка опережает origin/main на 28 коммитов вне этого среза.

### Матрица с раскрываемыми разделами

Секция скрыта по прошлому решению → утверждён новый референс → вернуть секцию в существующий SettingsSection (сайдбар 216 px, h1 22/30, отступы 12/20, общий Dialog sm), добавить сворачиваемые группы с количеством доступов и сводку роли на той же функции расчёта ячейки. Проверки: сборка, Chrome на 5173 и изолированный браузер на 1440/390 с реальным API. Граница: стоматология, без изменения серверной политики.
Проверено на aa18241c с рабочими изменениями: npm --prefix frontend run build PASS. Изолированный Playwright dental-signup, выборка dental employees matrix|real module survives login: 6 PASS. После корректировки колонок и состояния отсутствия предпросмотра выборка dental employees matrix: 2 PASS, 1440/390. Покрыты раскрытие, счётчик, сохранение после перезагрузки, приглашение после 503 и принятие с филиалом. Chrome 5173: 216 px сайдбар, 22 px заголовок, 512 px Dialog, пустая таблица/прямая ссылка подтверждены. В текущей клинике для Менеджера предпросмотр недоступен: UI показывает сообщение. Серверную конфигурацию рабочего стенда не меняли. Публикация заблокирована прежним смешанным диапазоном из 28 коммитов и зависимостями.

### Права черновика до отправки

Приглашение сразу из формы → владелец подтвердил обязательную правку в колонке до отправки → вернуть колонку владельца, добавить черновик и передать access_cells в существующий API. Для старых клиник загрузить системные пресеты из каталога без записи в рабочую БД. Проверки: сборка, изолированный API и Chromium с запретом переноса, принятием приглашения, проверкой фактической CRM-команды и отображением ожидающего приглашения.
Версия aa18241c, смешанная каноническая копия. npm --prefix frontend run build PASS. Изолированный Playwright dental-signup: 6 PASS, после финальной корректировки 2 PASS на 1440/390. Запрет отправлен как scope=none, после 503 черновик сохранился, после принятия колонка приглашения заменена сотрудником. Django tests_dental_detail_access, tests_individual_crm_access, tests_invitation_branches: 18 PASS, system check PASS. Реальный reschedule под принявшим тестовым сотрудником вернул 403, базовое appointments:update осталось доступно. Chrome 5173 подтвердил колонку владельца, ожидающее приглашение и переход через «Настроить доступы». Опубликование требует чистого согласованного диапазона: ветка опережает origin/main на 28 предыдущих коммитов, часть зависимостей ранее не закоммичена. CI/деплой не запускались.

### Индивидуальные права во всей CRM — 07.12.2026

Ранее настройки стоматологии выдавали права через черновик матрицы. Текущая сверка выявила общие шаблоны, матрицы и дополнительные проверки по ролям за пределами стоматологии. Решение владельца — убрать старую настраиваемую модель во всей CRM и сохранить доступы существующих сотрудников и приглашений, действующие границы клиник и филиалов и медицинские назначения.

Изменение в каноническом checkout `C:/Users/user/Desktop/PlatformaCRM`, ветка `codex/patients-list-reference`, старт `aa18241c`. Рабочее дерево смешанное, включая отдельный staged WIP медицинских компонентов. Принятие — новая выдача прав на сотрудника и на приглашение, совпадение действующих разрешений, отказов и областей при переносе, отказ старым API назначения ролей, действующие независимые веточные и клинические проверки. Сначала изолированная миграция и серверные проверки, затем работающий интерфейс и сборка. Рабочая БД, CI и деплой вне scope.

Chrome, изолированная SQLite, 63551/63550, отдельные синтетические аккаунты. Под владельцем клиники сохранено «Только своё» для просмотра карточек и проверено после повторного открытия. Создано ручное приглашение без внешней доставки. Получатель принял его под своим аккаунтом, получил отказ 403 только со страницей отказа по прямому URL настроек. В списке владельца подтверждены сотрудник и статус принятия. На ширине 390 форма клиники и общей CRM показала выбор филиалов без горизонтального переполнения. В общей CRM старый `#roles` ведёт к сотрудникам. Временный стенд остановлен.

Сборка CRM и виджета, проверка ru/kk/en — PASS (`npm --prefix frontend run build`). PostgreSQL 17 в одноразовом кластере, итоговые 7/7 — PASS, в том числе перенос роли и открытого приглашения, поля карточки и автоназначение, точечные отказы, филиал, отдельное медицинское назначение и сохранение истории при отключении входа. Кластер штатно остановлен. [Отчёт PostgreSQL](../../../output/direct-crm-access-postgres-final/result.json).

Рабочую БД и основной стенд 5173 не мигрировали. Медицинская выдача и назначение по действующему API сохранены, отдельное клиническое WIP и существующий индекс не затрагивались. Код использует предшествующий смешанный WIP и миграции 0017/0018. В исходящем диапазоне 28 существующих коммитов. Публикация, CI и деплой не выполнялись.

### Таблица сотрудников стоматологии — 07.12.2026

Индивидуальная выдача прав локально принята → владелец утвердил одну таблицу с тремя фильтрами должностей, статичными строками и столбцом приглашения → переиспользуем каталог, команды выдачи и принятия, области записей и филиалы. Должность для фильтра хранится отдельно от полномочий. Риск: ошибочная выдача, перенос области или затрагивание соседней колонки. Проверки: изолированные Django API, схема и миграции, сборка, сохранение и принятие в браузере на временном стенде. Канонический checkout, `aa18241c`, существующий смешанный WIP сохраняется.

- Chrome, временный стенд 58652/58651, одноразовая SQLite, синтетические
  аккаунты. Все три фильтра показали соответствующие столбцы. На компьютере
  владелец включил и затем снял право редактировать приёмы у врача. Оба
  сохранения вернули 200 и подтверждены после полной перезагрузки. Соседний
  ассистент изменения не получил. В таблице отсутствуют раскрываемые строки.
- При 390 px черновик приглашения показан отдельным выбранным столбцом без
  горизонтального переполнения страницы. Создание по ручной ссылке вернуло
  201 без отправки письма. Тестовый получатель принял приглашение (200).
  Владелец увидел статус «Принято», должность ассистента, выбранный филиал и
  просмотр приёмов с областью «Весь бизнес» в пределах разрешённых данных.
  Право редактирования отсутствовало. Прямая ссылка на настройки под
  получателем показала только отказ 403. Порты стенда освобождены.
- Django из `isolated_runtime`: `manage.py test apps.businesses.tests_direct_crm_access apps.businesses.tests_invitation_delivery apps.branches.tests_access --noinput -v 1` — 27 PASS. Включены перенос от 0018 через 0019/0020, изоляция, конфликт версии, отсутствие медицинских полномочий после выбора должности и сохранение филиалов. `manage.py check` и `makemigrations --check --dry-run` прошли. [Лог Django](../../../output/staff-table-backend.log).
- `npm run check:i18n`, `tsc -b`, Vite build приложения и виджета в отдельных
  каталогах `output/staff-table-production` прошли. Сборка общего `dist`
  столкнулась с `ENOTEMPTY`. Для существующего импорта Formy через API-модуль
  добавлен реэкспорт уже реализованного нормализатора ошибок; файлы Formy
  не редактировались. [Лог сборки](../../../output/staff-table-production.log).
- `businesses.0020` применялась в одноразовой БД. Рабочую БД и стенд 5173 для
  этой дельты не меняли. Дельта зависит от незакоммиченного переноса прав 0019.
  В текущем исходящем диапазоне 28 прежних коммитов. Коммит, публикация,
  CI и деплой не выполнялись.

### Группы прав стоматологии и история приглашений — 07.12.2026

Таблица и сквозное приглашение приняты → владелец попросил убрать технические строки,
свернуть уточнения по примеру MacDent и перенести историю в окно → меняем
представление действующего каталога, переиспользуем API и повторно проверяем,
что сворачивание и открытие истории сохраняют черновик. Проверки: фильтры,
раскрытие, сохранение одной колонки, история приглашений, мобильная ширина, сборка.

| Что сверили | MacDent | PlatformaCRM |
| --- | --- | --- |
| Обзор | Права по строкам, сотрудники по столбцам. Календарь, пациенты, оплаты, отчёты и другие группы раскрываются. | Основные действия видны сразу. Перенос, отмена, удаление, детали оплаты и заметок доступны при раскрытии. Филиалы и область записей задаются отдельно. |
| Поля и деньги | Отдельные доступы к телефону, ФИО, изменению суммы, переводу средств и правкам оплаченного визита. | Отдельные доступы к заметкам и возврату уже действуют. Общий просмотр защищённых CRM-полей используется, в частности, для финансовых данных. Отдельное разрешение на каждое поле и денежную операцию требует серверного контракта. |
| Отчёты и записи коллег | Отдельные категории и отчёты. У врачей возможен выбор коллег по одному. | Аналитика и показатели сотрудников доступны по действующим правам. Отдельные категории отчётов, выгрузка как самостоятельное право и выбор конкретного коллеги в общей матрице остаются открытыми. |
| Дополнительные функции | В демо есть автоматические рассылки, задачи, склад и отдельные разделы рабочего процесса. | Кампании используют права на рассылки и базу пациентов. Настройки напоминаний относятся к шаблонам сообщений. Formy, управление агентами и сценарии CRM по событиям имеют отдельные проверки и показаны под пользовательскими названиями. Склад связан с доступом к услугам и филиалу. |

Новые права не вводились. Экран исключает сделки и служебные варианты каталога,
у которых нет отдельного пользовательского действия в стоматологии. Старые
выдачи не пересчитываются. Медицинские полномочия проверяются по отдельным
назначениям и основаниям доступа.

Chrome, изолированная SQLite, 56961/56960: 24 строки вместе с заголовками при
первой загрузке, детали и дополнительные группы сложены. Врач получил
галочки редактирования и отмены из того же столбца. Сворачивание и открытие
истории сохранили черновик. После сохранения и перезагрузки право отмены
сохранилось. В раскрытом Formy проверены названия планирования и анализа.
История показала ожидающее и принятое приглашения с датами. На 390 px созданное
по ручной ссылке приглашение появилось в окне со статусом и кнопкой копирования.
Переполнение страницы отсутствовало. Отправка в почту, повторная отправка и
отзыв реальных приглашений не выполнялись.

Проверены локализации ru/kk/en, TypeScript и сборка приложения и виджета в
отдельных каталогах [лог сборки](../../../output/staff-groups-final.log).
Изменение интерфейсное, серверные разрешения и миграции этой дельтой не
менялись. Рабочая БД, публикация, CI и деплой вне локальной приёмки.

### Рабочие права в таблице стоматологии

Сгруппированный экран принят → владелец исключил Formy, ИИ-агентов и правила
автоматизации из таблицы → убираем группы и их подписи, включая дополнительные
настройки и редактор областей записей. Сохраняем рабочие разрешения, каталог
сервера и историю выдачи. Проверки: список разрешений, сборка, три фильтра
должностей и черновик приглашения на изолированном стенде.

Chrome, временный стенд 61010/61009, одноразовая SQLite. Под владельцем раскрыты
все 11 групп, включая дополнительные. Во всех трёх фильтрах и черновике
приглашения проверены 67 доступных действий. Строки Formy, агентов и автоматизаций
отсутствуют. Просмотр приёма, доступ к заметкам и возврат оплаты доступны для
настройки. Приглашение не отправлялось. Выдачи и рабочая БД не менялись.

Node с `--experimental-strip-types`: исключённые ресурсы остаются скрытыми
даже при включённых модулях. Основные права и фильтр отключённого модуля
прошли проверку. Локализации ru/kk/en, TypeScript, сборка Vite приложения и
виджета прошли. [Лог](../../../output/staff-working-permissions-build.log).

Итоговая выборка SQLite — 87/87. Django system check и makemigrations --check --dry-run прошли. В выборку вошли перенос, прямые права, изоляция, филиалы, доставка и срок приглашений, медицинские разрешения, завершение приёма, финализация, подпись и выдача. В двух старых тестах медицинского модуля ожидались ответы снятых API ролей. Новый тест проверяет 404 прежнего API, 409 на удаление связи сотрудника с медицинской историей и фактический отзыв доступа при отключении входа. Остальные сценарии медролей в выборке сохранены. Более широкий прогон выявил совпадающие версии при повторной отправке в один такт часов. Сохранение индивидуальных прав и обновление приглашения теперь гарантируют продвижение версии. Этот случай проверен с фиксированным временем в обоих движках. Полный репозиторный прогон не выполнялся. Стенд Chrome завершён, временный PostgreSQL штатно остановлен.

### Сверка рабочих доступов стоматологии с MacDent — 07.12.2026

Ранее каталог и выдача приняты локально. В текущем исходном коде стоматологическая «Главная» монтирует сетку без просмотра приёмов, прямая ссылка склада монтирует оболочку управления без права на оба источника, а при доступе только к шаблонам сообщений отображается вкладка кампаний. Минимальная дельта приводит видимость и прямой вход к действующим проверкам. Риск — потерять штатные входы клиники и независимый доступ к МойСкладу. Проверки: три должности и владелец в Chrome, прямые URL и действия, существующие серверные проверки прав, филиалов и оснований, сборка. Старт `aa18241c`, канонический checkout со смешанным WIP. MacDent читается под директором. Рабочая БД, реальные отправки, CI и деплой вне этой приёмки.

**MacDent.** В демо «Демо для ОП» №764 под директором в таблице администраторов 91 строка с раскрытыми деталями и один сотрудник. Семь раскрываемых групп покрывают календарь, пациентов, оплату, отчёты, заявки, склад и кассовые операции. Блок отчётов содержит восемь категорий и пять отдельных отчётов. У врача и ассистента один и тот же набор из 98 строк, включая редактирование данных, записи коллег, платежи, базу пациентов, врачебную часть, задачи, каталоги, планы лечения, лабораторные работы и склад. У семи врачей включены вход, календарь, редактирование данных и врачебная часть. Доступ к записям коллег с нарядом включён у 3 из 7, к созданию для коллег без наряда у 1 из 7, к платежам у 1 из 7, к базе пациентов у 4 из 7, к телефонам у 3 из 7, к изменению ФИО у 6 из 7. Вкладка ассистентов пуста. Источник показывает доступные переключатели и настройки демо, а вывод о предустановленных правах или о серверных отказах MacDent из этого не следует. [Матрица](https://macdent.kz/app/settings_new) · [Выдача](https://macdent.kz/help/16) · [Отключение](https://macdent.kz/help/17).

| Область | Рабочее правило PlatformaCRM и проверяемый вход | Разница с MacDent или остаток |
| --- | --- | --- |
| Приёмы и календарь | `appointments:view/create/update/delete`; перенос и отмена требуют своего переключателя и `update`. Главная, список и карточка приёма, `/api/appointments/`. Учитываются свои записи, команда, бизнес и филиал. | Нет выборочного списка врачей и самостоятельного права на работу вне графика. Граница визита и документа проверяется отдельно. |
| Пациенты | Карточка, список и `/api/clients/`. Просмотр, создание, изменение, удаление. Просмотр и правка внутренних заметок отдельны, правка требует права видеть заметку и применимого права на карточку. | Нет отдельных переключателей чтения телефона, изменения телефона и ФИО. Перед добавлением согласовать действия поиска, выгрузки и общения, в которых контакт нужен или скрывается. |
| Оплаты | Журнал `/api/client-payments/`. Просмотр, приём оплаты, управление и возврат разделены. Возврат требует `refund` и `manage` и проверяет связанные данные. | MacDent отдельно показывает суммы, правку оплаченной записи, задолженность и переводы. В PlatformaCRM операции расчётного плана ещё зависят от его прав и записей. Нужна сверка каждой фактически доступной операции, включая исторические платежи. |
| Заявки, сообщения, задачи и напоминания | `leads`, `conversations`, `tasks`, отдельные разрешения на назначения и `clinic_messages` для шаблонов. Кампании требуют прав на рассылки и пациентов. API `leads`, `conversations`, `tasks`, `appointment-message-settings`, `outreach/campaigns`. | Группировать по реальным действиям клиники. Демо-воронки, рассылки с автоматизацией и технические инструменты MacDent не описывают автоматически нужный объём. |
| Отчёты | `analytics:view` и `team_performance`, фильтрация источников и записей. `/api/analytics/reports/summary/`, `/records/`, `/export/`. | Нет отдельных доступов по категориям отчётов и самостоятельного права выгрузки. Нужна карта существующих отчётов до разбиения. |
| Склад | Внутренний склад использует `clinic_services:view/update` в области бизнеса и допуск к филиалу. МойСклад имеет собственный доступ к интеграциям. Сервер склада `/api/stock/`. Списание из визита проверяет визит. | Нет выделенного права склада, независимого от прайса. Внутренние остатки ведутся по филиалам. Перечень складов MacDent зависит от клиники. |
| Настройки и команда | Настройки бизнеса, услуг, расписания, сообщений и команды имеют разные серверные права. Изменять выдачу вправе владелец. `/api/team/members/{id}/individual-access/`, `/api/team/invitations/`. | Галочка зависит от ресурса, действия, области и филиала. Например, вход в настройки сейчас не учитывает одно `team:view`; требуется отдельное решение о понятной точке входа для делегата без права изменения бизнеса. |
| Медицинские действия и документы | Медицинское назначение и филиал дополняются основанием по приёму, участию, временному исправлению либо выдаче. CRM-должность права не добавляет. Регистры документов, API `medical/records`, `medical/encounters`, `medical/correction-access`, `medical/documents`, `medical/document-grants` и `medical/appointment-assistants`. | Выдача CRM-прав не заменяет медицинское назначение. Клиническая приёмка текущего среза частична, в том числе по сочетаниям оснований и временному исправлению. |

Исправлены маршруты и видимость «Главной» на компьютере и в мобильном меню, источники склада и прямые ссылки на кампании, контакты и редактор рассылки. Стартовый маршрут стоматологии при закрытом календаре выбирает доступное рабочее место ресепшена либо личный аккаунт. Для пользователя с единственным разрешённым источником склада вход через «Управление» ведёт в остатки. Общий реестр CRM-прав и клинические проверки сервера сохранены.

- Интерфейс Chromium во встроенном браузере, SQLite 56124/56123, четыре отдельные тестовые учётные записи. У администратора только шаблоны видимы в рассылках; ссылки кампаний, контактов, создания, склада, настроек, агентов и аналитики показали страницу отказа. У врача есть календарь и вход через «Управление» в доступный склад; оплаты, сообщения, задачи, документы, агенты, рассылки и сотрудники закрыты по URL. У ассистента с отдельным `integrations:view` открылась вкладка МойСклад, внутренний склад закрыт на API. После отзыва просмотра приёмов и повторного входа на 390 px скрылись «Главная» и «Приёмы», старт ведёт в аккаунт и открытие старой ссылки даёт 403. В матрице подтверждены три фильтра, запись отзыва после перезагрузки, приглашение вручную на 390 px с выбранным филиалом и одним правом, история и принятие (HTTP 200) под отдельным аккаунтом. Ссылки на пациентов, оплаты и сотрудников для получателя закрыты.
- На одном синтетическом пациенте администратор увидел оплату на 10 KZT без кнопок создания и возврата. Заметка у администратора скрыта. Врач увидел заметку только для чтения, действия оплаты отсутствовали.
- [HTTP-проверка](../../../output/dental-access-coverage-20261207/http-matrix-check.log) — 44 проверки endpoint × учётная запись, 4 проверки доступных филиалов, отдельная чужая клиника, маскирование заметки, запрет её изменения при просмотре, приём оплаты владельцем, просмотр без права приёма и возврата и отказ просмотра без `payments:view`. Для list API `200` с пустым результатом обозначает отфильтрованную коллекцию. Inbox на проверочных данных пуст и у владельца, поэтому это проверка маршрута и статуса, без доказательства исключения существующей беседы. Первую попытку параллельного входа остановила блокировка SQLite, последовательный прогон прошёл.
- [Django, основные группы](../../../output/dental-access-coverage-20261207/backend.log) — 200 тестов, 102 прошли, 66 падений, 32 ошибки. [Дополнительные группы](../../../output/dental-access-coverage-20261207/backend-additional.log) — 97 тестов, 58 прошли, 23 падения, 15 ошибок, 1 пропуск. Успешны группы миграции и прямой выдачи, назначений и филиалов, API ассистента и его документов, финализации, подписанного экспорта, выдачи и архива выданного комплекта. Несколько красных классов всё ещё создают CRM-права только через старый `BusinessRole` без индивидуальных грантов. Например, временное исправление останавливается на отсутствии `clients:view` у медруководителя в fixture, а фактический визит — на отсутствии прав записи из старой CRM-роли. Остальные причины требуют проверки; полная приёмка не пройдена.
- `manage.py check`, `makemigrations --check --dry-run`, локали, TypeScript, сборки приложения и виджета прошли. [Лог сборки](../../../output/dental-access-coverage-20261207/frontend-final.log). Приоритет остатка — перевести затронутые проверки на действующую выдачу с положительными и отрицательными контролями, затем дать владельцу явную сводку зависимости галочек и филиалов. Для новых прав требуется отдельный продуктовый контракт. Рабочий стенд, публикация, CI и внешний контур не использовались.

### Расписание и медицинский просмотр владельца — 07.12.2026

Сетка владельца показывает все доступные филиалы и приёмы, медицинское чтение требует отдельного назначения → владелец утвердил переключатель врача и просмотр медицинских сведений фактическим владельцем клиники → сохраняем календарь, API, медицинские проекции и аудит; добавляем фильтр отображения и явное основание чтения. Запись осмотра, корректировка, подпись и выдача остаются клиническими командами с собственными требованиями к автору. Область — стоматология, основной checkout `aa18241c` со смешанным WIP, без миграций рабочей БД. Риски: выдача данных чужой клиники, подмена основания доступа врача, показ скрытого занятого слота как свободного. Приёмка: независимые владельцы и врач, положительные и отрицательные сценарии чтения и записи на API, отсутствие подмены сессии, два врача/филиала, desktop/mobile, сборка. Сверка MacDent только чтение расписания.

**MacDent.** В доступном Chrome-профиле под директором демо-клиники сравнили один филиал и день. В исходной сетке 10 колонок, пять подписаны как кабинеты или кресла. При выборе одного врача остаётся одна колонка с его именем и 8 карточек вместо 15. После сброса все 10 колонок возвращаются. В режиме трёх дней наблюдалась одна колонка врача на каждый день. Профиль Никиты Голубева расширение в этот момент не показывало. [Расписание MacDent](https://macdent.kz/app/).

**Основной 5173, Chrome.** 8 декабря под владельцем «Акварель Дент» селектор находится внутри общей шапки. «Все врачи» — 22 карточки, выбор Софии — 2. Названия и порядок 6 кабинетов совпали. Дата сохраняется в URL. Запуск Django на порте 8000 использует `--noreload`; приёмка новой серверной части проходила отдельно.

**Изолированный интерфейс.** Синтетическая стоматология, один владелец, два врача расписания, два филиала, 4 кабинета. Состояния «Все врачи» → первый → второй показали 3 → 2 → 1 запись. У первого записи в кабинетах 101 и 102, у второго — в 201. Кабинет 202 остаётся на месте. При ширине 390 px фильтр и список вариантов помещаются в экран. Во врачебной сессии параметр `doctor` другого врача не показал селектор и не изменил набор своих записей; прямой вход в чужой приём вернул 404 без данных пациента. Владелец открыл осмотр и точную версию учебного документа, поля осмотра доступны для чтения. В SQLite один параллельный запрос версии получил 503 и повтор успешен; медицинские данные не возвращаются при сбое аудита. [Журнал HTTP](../../../output/owner-doctor-filter-20261207/django.log).

**Сборка.** TypeScript, отдельные Vite-сборки приложения и виджета и бюджет оболочки прошли. Первый запуск локалей остановился на незавершённых терминах голосового помощника из параллельной работы; повтор `npm run check:i18n` на обновившейся рабочей копии прошёл. [Приложение](../../../output/owner-doctor-filter-20261207/build-app.log) · [Виджет](../../../output/owner-doctor-filter-20261207/build-widget.log).

**Сервер.** В изолированной SQLite прошли 95/95 сценариев по сводке календаря, клиническим назначениям и отказам, доступу к приёму и карточке пациента, реестрам и вложениям. Новые проверки подтверждают фактического владельца, исключение другой клиники, отзыв владения, отключение модуля, аудит и отказ на запись или экспорт по основанию просмотра. Устаревшие фикстуры в затронутых тестах переведены на индивидуальные разрешения; клинические роли остаются отдельными. `manage.py check`, `makemigrations --check --dry-run`, проверка терминологии и `git diff --check` для затронутых путей прошли. [Команда и результаты](../../../output/owner-doctor-filter-20261207/backend-acceptance.log).

Изменения локальные. Код затрагивает файлы со смешанным WIP, ветка содержит 28 прежних исходящих коммитов. Отдельную публикацию и CI не запускали. Рабочую БД и запущенный до задачи Django на 8000 не меняли. Тестовый прогон не сертифицирует отдельную генерацию отчёта 057, экспорт, подпись и выдачу.

### Formy и компактные права сотрудников стоматологии — 07.12.2026

Ранее матрица показывала основные строки, раскрывала подробности и снимала отдельную выдачу Formy. Кнопка и личный API всё ещё требовали скрытый `ai_assistant:suggest`. Новое правило владельца включает личный Formy активным сотрудникам клиники. Матрица становится компактной и двоичной. Переиспользуются личные диалоги, проверка CRM-команд, штатная модалка сотрудника и выдача филиалов. Проверки охватывают три должности, чужую клинику и диалог, текущие права на задачу, явное подтверждение, отсутствие записи до подтверждения, сохранение и отмену галочек, доступ к филиалам и ширину таблицы.

**MacDent.** Под директором демо-клиники проверены вкладки администраторов, врачей и ассистентов. Столбец врача около 100–104 px, верхняя строка содержит имя, отдельная строка содержит карандаш. Ячейки имеют два состояния. Часть действий находится в раскрываемых группах. У ассистентов таблица открылась без сотрудников. В видимых элементах шапки и раздела отдельный личный помощник не обнаружен. Наблюдение ограничено интерфейсом директора. [Матрица MacDent](https://macdent.kz/app/settings_new).

**Основной 5173.** Под владельцем «Акварель Дент» видимая высота заголовка 41 px, у обоих сотрудников ширина 160 px. В таблице 134 ячейки прав для двух сотрудников. ФИО Софии открывает диалог с должностью, доступом к компании и филиалами. Под Софией кнопка Formy появилась. API основного Django запущен без автоперезагрузки, проверка новой авторизации и команд прошла на отдельном сервере.

**Изолированный интерфейс.** Снятая галочка при отмене возвращается, после сохранения и перезагрузки снятие сохраняется, право на карточки пациентов не изменилось. При ширине 390 px один столбец сотрудника занимает свою часть таблицы без прокрутки страницы по горизонтали. У врача, администратора и ассистента загружаются личная история и поле ввода Formy. У врача прошёл текстовый диалог, у ассистента и врача «Возьми эту задачу в работу» предложила проверку, сохранила изменение только после подтверждения, после обновления кэша карточка перешла в «В работе» без перезагрузки. Прямая ссылка на задачу ассистента под врачом показывает отказ без данных. [Браузерный HTTP](../../../output/staff-formy-20261207/django-accepted.log).

**Фокусная приёмка API.** Четыре сценария прошли на одноразовой SQLite. Подтверждены все три должности без грантов на ИИ-агентов, приватность истории, отказ после отзыва членства и выключения модуля, отказ чужой клинике и чужой задаче, явное подтверждение и отсутствие повторной записи. Общая CRM сохранила свою отдельную проверку AI Pipeline. [Фокусный лог](../../../output/staff-formy-20261207/api-recheck.log).

**Итоговые проверки.** 45/45 Django на изолированной SQLite после уточнения точной связи подтверждения и личного диалога. Прогон также проверяет прежний маршрут создания пациента с приёмом. `manage.py check`, `makemigrations --check --dry-run`, RU/KK/EN, TypeScript, Vite-сборки приложения и виджета, бюджет оболочки и проверка пробелов прошли. Живой микрофон и внешние провайдеры не вызывались. Рабочая БД, основной процесс Django, чужая рабочая копия, CI и публикация в эту приёмку не входили. [Django](../../../output/staff-formy-20261207/release-gate.log) · [Сборка](../../../output/staff-formy-20261207/build-final.log).

### Четыре должности и детальная сверка MacDent — 08.12.2026

Ранее настройки сотрудников показывали три фильтра, а профиль использовал общие подписи CRM. В активном стоматологическом интерфейсе подключены четыре названия: директор, врач, администратор и ассистент. Основой отображения служат фактический директор, выбранная должность либо действующее медицинское назначение в той же клинике. Старт `aa18241c`, рабочая копия со сторонними правками и шестью чужими staged-удалениями. Дельта касается представления и чтения должности, без миграции и выдачи доступа. Риск — принять название должности за полномочия или ошибиться филиалом/клиникой. Проверки покрывают профиль, приглашение, отсутствие выдачи прав и отклонение действий без основания.

**Обход MacDent.** Под директором демо-клиники №764 раскрыты все группы трёх таблиц и просмотрена вкладка «Настройки». После исключения верхней кнопки добавления у администратора 91 строка, у врача и ассистента по 96. В число строк входят группы и объекты конкретной клиники, например склады, прайсы и врачи. Видны один администратор, семь врачей на просмотренной странице, у ассистентов столбцов сотрудников нет. Открыто редактирование существующего администратора и закрыто через «Отмена». Видно ограничение несколькими филиалами. Состояния галочек и настройки не менялись. Наблюдения о действиях опираются на строки и подсказки интерфейса, серверные отказы и чистые права нового MacDent-аккаунта не проверялись. [Страница «Доступы»](https://macdent.kz/app/settings_new) · [Как выдают вход](https://macdent.kz/help/16) · [Как отключают вход](https://macdent.kz/help/17).

| Группа | Администратор | Врач и ассистент |
| --- | --- | --- |
| Вход и люди | Вход, мобильное приложение, редактирование врачей и их доступов, управление базой врачей. В карточке администратора виден отдельный выбор филиалов. | Вход, мобильное приложение, выбор отдельных коллег внутри разрешения на их записи. Пустая вкладка ассистентов показывает тот же каталог, что вкладка врачей. |
| Календарь и записи | Доступ к календарю, отменённые и удалённые записи, изменение и удаление записей, метки пациента, оплата будущих записей, создание вне графика, источники пациентов, просмотр и изменение календаря чужих филиалов отдельными галочками, редактирование расписания врачей. | Календарь, создание, редактирование, удаление, перенос, оплата будущей записи, запись вне графика, заметки в расписании, поле «Направил» и источники. Два отдельных права на работу с коллегами: создать пустую запись без услуг и оплат и открыть записи коллег с нарядом для работы с их услугами и платежами. |
| Карточка пациента | База пациентов, изменение телефона, изменение ФИО, перепривязка куратора, бонусные платежи вручную. | База пациентов, редактирование карты, телефон отдельной строкой, изменение ФИО, ручные бонусы. Подсказка телефона сформулирована неоднозначно, поэтому полярность переключателя по ней не устанавливалась. |
| Клиника | Врачебная часть по подсказке охватывает просмотр и правку истории болезни, зубной формулы и осмотра. Отдельны чужие планы лечения по услугам, процедурный кабинет и управление зуботехническими работами. | Врачебная часть, история болезни коллег, общие шаблоны, свои и чужие планы лечения с различием между целым планом и своими услугами в чужом плане, лабораторные работы, оплата лабораторных работ и управление ими. |
| Оплаты и касса | Раздел оплат, вкладка оплаты записи, корректировка суммы, списание долга, перевод между пациентами, правка записи с типом оплаты, удаление услуг, расходники, инкассация, денежные операции с созданием, правкой, удалением и отдельным доступом за прошлые дни. | Платежи записи, платежи коллег, изменение суммы, работа с уже оплаченными записями, переводы пациентам, выручка пациента и расходники. Права на платежи коллег и на редактирование платежей имеют разные переключатели. |
| Отчёты | Общий допуск, категории финансов, маркетинга, статистики, истории болезни, склада, устаревших, экспериментальных и дампа. Отдельные строки ежедневного, CRM и задач, ДДС, задолженности и сводного отчёта. | Ежедневный отчёт и собственный ежедневный отчёт отдельно. |
| Коммуникации и задачи | CRM-заявки, смена ответственного, шаблоны быстрых ответов, галочки по воронкам, автоматические рассылки, удаление задач, панель ИИ-чатбота с диалогами и настройками. | Задачи, чужие задачи, удаление задачи, отзывы. |
| Каталоги и склад | База материалов, операции со складом, удаление инвентаризации, финансовые сведения и доступ к отдельным складам. | Все каталоги либо отдельные прайсы, операции по отдельным складам, одобрение заявок на материалы. |

**Разные наборы у врачей.** В семи видимых столбцах доступ к календарю и врачебной части включён у 7/7, записи других врачей с нарядом доступны 3/7, создание пустых записей за коллег 1/7, платежи 1/7 и платежи коллег 6/7, база пациентов 4/7, телефоны 3/7, история болезни других врачей 1/7, чужие задачи 1/7. Галочки показывают настройки демо и не доказывают, что, например, право на платежи коллег действует без общего права на платежи.

**Вкладка «Настройки».** Поверх персональных галочек существуют общеклинические ограничения на работу задним числом для записей, истории болезни, планов лечения, складских и денежных операций. Отдельные группы задают календарь, кассовые смены, прейскурант и расчёт зарплаты. В настройках есть явно видимые исключения для директора на изменение инкассированных платежей и скидок. Справка описывает директорский доступ как полный, но права на авторство, подпись, выдачу и удаление клинического документа под отдельной сессией директора не проверялись. В матрицах нет отдельной строки печати ИДС, 058/у или выдачи. На публичном сайте MacDent печать готовой 058/у указана в блоке врачей и ассистентов, без указания точных прав. [Справка о директоре](https://macdent.kz/help/16) · [Описание 058/у](https://macdent.kz/).

**Документы в MacDent.** В отдельной вкладке директору видны «Все документы», «Ожидает моей подписи», фильтры по врачу и типу документа, включая шаблоны ИДС по процедурам. Кнопка подписи при отсутствии выбранных документов отключена. Содержимое документов не открывалось. Эта проверка подтверждает реестр и наличие ИДС, но не доказывает, может ли администратор открыть, распечатать, выдать или подписать конкретный экземпляр. [Реестр MacDent](https://macdent.kz/app/documents_list).

**Требования владельца и открытые границы.** Зафиксированы полное управление своей клиникой для директора и переключение расписаний врачей с «Главной», личная работа врача со своими приёмами, пациентами и клиническими документами, административный сценарий с обращениями, записями, аналитикой, отчётами и рассылками, отдельная работа ассистента по назначению. Общие настройки предполагаются у директора. По чужому календарю, клиническим правкам и удалению директором и работе администратора с готовыми документами требуется определить точную операцию и область. По существующему контракту директор видит медицинские данные клиники, а клинические изменения, подпись, экспорт и выдача используют отдельные проверки. Администратору с медицинским допуском на выдачу доступны сведения о выдаче, без автоматического допуска к содержимому или печати. [Правила доступа](../../current/access.md#индивидуальные-права-сотрудников-во-всей-crm).

**Предложение после сверки.** Для врача сохранить назначенные приёмы, пациентов и документы как базовую область. Отдельные допуски ко врачу для записи, платежей и клинической истории следуют структуре MacDent. Возможность видеть только занятость была бы отдельным правилом PlatformaCRM. Для администратора оставить отдельные галочки обращений, создания и изменения записей, отчётов, рассылок и оплат. Печать конкретного готового экземпляра с клиникой, филиалом и аудитом можно моделировать отдельной операцией. Фактическое соответствие MacDent по печати и выдаче требует наблюдения под администратором. Для ассистента сохранить допуск к назначенному приёму, разрешённым задачам и черновикам. По отношению к предыдущей матрице главные пробелы — отдельные телефон и ФИО, категории отчётов, выбранные коллеги и независимое от прайса управление складом. Настройки доступа в этом проходе не менялись.

**Проверки PlatformaCRM.** На 5173 в «Акварель Дент» подтверждены подпись «Директор» в шапке и «Врач» в карточке Софии. На отдельной SQLite через обычный вход подтверждены все четыре подписи в профиле, в том числе администратор из медицинского назначения. Ручное приглашение тестового ассистента показывает должность и в истории, и по ссылке для получателя. Под врачом прямая ссылка на настройки показывает отказ без таблицы сотрудников. Первая подготовка фикстуры HTTP остановилась на `DisallowedHost` из-за имени `testserver`. Повтор на отдельной БД с корректным локальным хостом завершился, тестовые процессы остановлены. При остановке Windows удержала файл одноразовой SQLite, повторную очистку заблокировала политика запуска команд. В файле только синтетические записи.

`manage.py check`, `makemigrations --check --dry-run` и 24 теста SQLite, включая `apps.businesses.tests_direct_crm_access`, `apps.medical.tests_owner_medical_reads` и сценарий регистрации владельца, прошли. Терминология и уведомления 14/14, RU/KK/EN, TypeScript, приложение и виджет собраны. Бюджет оболочки до 400 КиБ соблюдён, сохранены предупреждения для четырёх крупных чанков. Рабочая база, CI и деплой не менялись. Дельта осталась локальной, поскольку затронутые файлы зависят от непубликуемой общей рабочей дельты, а исходящий диапазон из 28 коммитов не относится целиком к задаче. [Лог сборки приложения](../../../output/dental-staff-20261208/vite-build.log).

### Данные выбранных коллег в стоматологии

Предыдущий срез подтвердил четыре должности и индивидуальные галочки → в обычном доступе область выбирает команду или клинику целиком → добавляем три независимых допуска на чтение данных конкретного врача. Используем карточку сотрудника, приглашение, существующие проверки клиники, филиала, модулей и медицинского назначения. Отдельный экран просмотра нужен для работы с оплатами или медкартой без доступа к записям этого врача. Критичные проверки: сохранение и отзыв отдельно по каждому виду, чужая клиника и закрытый филиал, отключение врача или получателя, просмотр версии медкарты с аудитом, отсутствие доступа к записи и документам через другие галочки. Приёмка на изолированной базе и сборка. Основная база, CI и деплой вне этапа.

Backend 27/27 на изолированной SQLite. Прогон `apps.medical.tests_colleague_data`, `apps.businesses.tests_direct_crm_access`, `apps.medical.tests_owner_medical_reads` проверяет независимость галочек, точное совпадение врача и варианта осмотра, отказ чужой клинике и закрытому филиалу, отзыв допуска, аудит чтения, запрет записи, а также принятие приглашения с повторной проверкой доступных врачей. Первый целевой прогон обнаружил конфликт поля названия филиала и попытку совместить в одном аудите карточку и версию осмотра. Исправленный прогон зелёный. Системная проверка, отсутствие расхождений миграций и миграция `businesses.0021` в изолированной базе подтверждены. TypeScript, локализации RU/KK/EN, проверки терминологии 14/14, Vite приложения и виджета и бюджет оболочки прошли. [Серверные тесты](../../../output/colleague-access/backend-final.log) · [Сборка приложения](../../../output/colleague-access/vite.log).

В браузере директор выдал все три допуска к одному из двух врачей и повторно открыл карточку. Все три отметки сохранились только у выбранного врача. Сотрудник из меню открыл «Данные коллег», увидел приём и оплату в разрешённом филиале, прочитал сохранённый завершённый осмотр без клинических кнопок. Ссылка на второго врача показала только отказ. При первом прямом входе тестовый браузер однажды показывал ошибку соединения до запроса. Страница теперь использует штатный повтор чтения при сбое соединения. Перепроверены прямая ссылка на разрешённый осмотр и отказ по прямой ссылке на второго врача.

Директор снял только «Оплаты». Под сотрудником сохранённая ссылка на оплаты показала отказ без строк, вкладка «Оплаты» исчезла, «Приёмы» и «Медкарты» остались. В черновике приглашения независимо включена галочка одного врача. Черновик закрыт без отправки, сохранение и перенос допуска при принятии проверены через API. После исправления прямой ссылки повторно прошли TypeScript, Vite и бюджет оболочки. Стенд использовал синтетические записи и штатно остановлен. На основном 5173 приёмка этой миграции не выполнялась. Исходная точка `aa18241c`. Общая рабочая копия и исходящий диапазон содержат сторонние изменения. Дельта осталась локальной. [Браузерный HTTP-журнал](../../../output/colleague-access/stand-accepted-django.log) · [Итоговая сборка приложения](../../../output/colleague-access/vite-final.log).
