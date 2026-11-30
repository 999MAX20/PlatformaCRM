# YCloud: подтверждение конкретного визита, 30.11.2026

Локальная реализация в C:/Users/user/Desktop/PlatformaCRM, ветка
`codex/ui-testing-toolkit`, исходный HEAD `70048002d74d421309bef9998ff515d217ae34a1`.
Принятая ранее настройка контактных полей → новый тест имени без медицинских полей
и обязательное имя для нового клиента в настроенном сценарии → существующий сервис
брони и новый маршрут служебного шаблона к точной версии визита. Параллельные правки
отмены, переноса и интерфейсов не включены в scoped patch. У действующего канала
YCloud настройки не менялись.

Границы и настройка: [контракт](../../current/integrations.md#ycloud-visit-confirmation--local-implementation-30112026).
Шаблон UTILITY регистрируется оператором для WABA, параметр конфигурации пуст по
умолчанию. Обычная отправка WhatsApp в Inbox и запись продолжают использовать
существующие адаптеры. Для новой отправки требуется миграция
`integrations.0016_ycloud_visit_confirmation`. Транзакция подтверждения использует
существующий статус и запись активности. Обработчик кнопки не включает AI и не
отправляет маркетинговые сообщения. В уведомление передаются дата, время и адрес.
ФИО обрабатывается существующим защищённым сбором данных, не передаётся в шаблон.

Проверки: стартовый изолированный SQLite прогон на промежуточной версии дал
10 PASS, включая выбор второго визита, неверную подпись и отправителя, старую
кнопку, повтор и неопределённую HTTP отправку. В PostgreSQL прогон включён на
финальном срезе с дополнительными тестами имени и двумя независимыми исходящими
запросами. Команды и журналы находятся в `output/ycloud-visit-confirmation-20261130`.

Итоговый PostgreSQL 17: **121 PASS**, без пропусков, 263.196 с. Django check
и makemigrations --check --dry-run passed. Два запроса одному клиенту, клик по
второму, первый визит остаётся created. Имя без иных полей, имя по умолчанию для
настроенного YCloud, подлинность вебхука, привязка отправителя, цитата,
дубли, перенос, неопределённая отправка и старые Inbox/Coexistence сценарии
включены. Доставка подменена на уровне клиента YCloud. Продуктового UI-диффа нет.

```powershell
.venv/Scripts/python.exe scripts/verify_ycloud.py --postgres-bin 'C:/Program Files/PostgreSQL/17/bin' apps.integrations.tests_ycloud_visit_confirmation apps.bots.tests_booking_contact apps.integrations.tests_ycloud apps.integrations.tests_ycloud_dispatch apps.integrations.tests_ycloud_coexistence apps.integrations.tests_ycloud_history apps.notifications.tests apps.scheduling.tests_settings_delivery
```

Scoped code diff at verification: `output/ycloud-visit-confirmation-20261130/review.patch`,
SHA-256 `ff3ff463e90ae2539e00c81c0b49d4af40115462f8fcf5481d334e92d1e02b97`.
The scoped patch excludes the existing unrelated changes that were present
in the checkout during the isolated checks. The remote main SHA was read back
as `2a41a9b2a0233011bad965681439baee3fedff07`, 20 pre-existing local commits
behind the starting HEAD. Publication would include work outside this task.
No push, CI, working migration, provider change, genuine send or deployment.
