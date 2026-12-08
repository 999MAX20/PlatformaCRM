# YCloud Coexistence: local preparation, 2026-11-09

## 2026-11-21: provider-neutral WhatsApp entry and dev startup

Owner scope: no YCloud branding on merchant connection pages/cards; use Connect;
start canonical local dev. Prior local onboarding exists -> owner changed visible
entry requirement -> reuse setup with automatic selection for an unbound channel
when partner configuration is available. Bound/paused channels stay on their provider.
Base: codex/ui-testing-toolkit, 0adbbce6; pre-existing auth/docs WIP is not task-owned.
Skills: antislop during (owner setting), antislop-copywriting. Preserve current
tokens/layout, one clear Connect action, RU/KK/EN parity, no provider branding.
Risk: frontend entry routing only; no backend/schema/credential changes. Checks:
isolated YCloud browser suite including unavailable/read-only/paused channels,
screenshots, frontend build/types, scoped diff. Real provider handshake excluded.
Dev launcher started services; reported pending bots0015, payments0002/0003,
scheduling0015. No working migrations applied. Entry: http://127.0.0.1:5173/.

Verification: `node node_modules/@playwright/test/cli.js test --config
playwright.ycloud.config.ts --output ../output/whatsapp-neutral-20261121/browser`
from frontend:18 PASS (43.3s), synthetic HTTP fixtures; build `npm run build` PASS,
including i18n/types/app/widget (existing chunk-size warnings). Logs:
`output/whatsapp-neutral-20261121-browser.log` and
`output/whatsapp-neutral-20261121-build.log`. Desktop RU form/mobile EN entry
screenshots visually inspected: single Connect, no provider branding, no clipping,
visible focus. Keyboard, invalid input, retry, pending/reload/cancel, unavailable,
read-only and paused boundaries covered. Scoped Anti Slop copy/behavior/geometry
gate PASS; new typography/assets/layout/motion not applicable (preserved components).
Authenticated ordinary-dev page inspection remains unverified: local browser use
is disabled in Work settings. No browser-control workaround attempted.
Local change only in this side conversation; no commit/push/deployment, provider
credentials or real phone authorization. Remaining environment work: owner-authorized
working migrations and real provider configuration/handshake, separate from UI checks.

### Dev migration follow-up, 21.11.2026

Owner explicitly authorized applying dev migrations. Validated local profile:
127.0.0.1:55432/platformacrm, ENVIRONMENT=local, crm_app. Applied exactly bots0015,
payments0002/0003 and scheduling0015. No source migrations generated; no production
changes. `output/local-migrations-20261121/migrate_local.py backup` created a custom
pg_dump and restored it into an isolated temporary database; schema/full-row parity
PASS (161 tables including migration records). The same four migrations rehearsed
successfully there; temporary database removed and dump retained locally.
`migrate_local.py apply` checked the exact plan and applied atomically with lock/
statement timeouts. All previous columns in160 data tables/9911 rows have identical
hashes after migration. Seven new tables added. No pending migrations remain;
Django system check and makemigrations --check --dry-run PASS. Receipts, backup
path/hash and helper are in `output/local-migrations-20261121/`. This resolves the
working-migration blocker above; real provider configuration/handshake is unchanged.

Owner request: prepare CRM for Zani Delivery Coexistence and draft a request to
YCloud to enable TP Lite. Local implementation and checks completed. No support
message sent, provider configuration changed, working DB migrated or deployment made.

## Behavior

- Setup chooses API-only or `WHATSAPP_BUSINESS_APP`; the latter requires an expected
  E.164 number, persisted with the attempt and matched against the provider result.
- Signed app echoes/created events become already-sent staff messages. Both streams
  deduplicate by wamid; recipient/tenant/number/revision conflicts are rejected.
- App replies pause conversation AI until manual resume and cancel queued automatic
  replies. Dispatch rechecks takeover. HTTP already in flight cannot be recalled.
- App replies do not create inbound unread counts or open the 24-hour service window.
  They are recorded even while the CRM channel is paused. Media is an unavailable
  content notice; no download, historical import, templates or reminders were added.
- integrations0010 adds mode and expected number, preserving API mode for existing
  bindings. Migration tested in disposable databases only.
- Setup retains existing components and tokens; RU/KK/EN copy, validation, disabled,
  pending, loading, retry and cancellation states. Channel changes reset local form
  state and temporary signup links. No new dependency or asset.

## Verification

Canonical root: `C:/Users/user/Desktop/PlatformaCRM`.
Branch: `codex/ui-testing-toolkit`; starting HEAD:
`6a8af190b0701158b2a7b187547bf6ba1a2f5567`. Evidence applies to the local dirty source
snapshot, not the entire branch or a production release.

Commands run from the canonical root unless prefixed with `frontend/`:

| Check | Result |
| --- | --- |
| `.venv/Scripts/python.exe scripts/verify_ycloud.py apps.integrations.tests_ycloud_coexistence.CoexistenceOnboardingTests apps.integrations.tests_ycloud.YCloudOnboardingTests` | 11 PASS; early iteration, superseded by completion suite |
| Focused `CoexistenceMessageTests` via the same runner | 12 PASS; early iteration, superseded below |
| `.venv/Scripts/python.exe scripts/verify_ycloud.py --postgres-bin "C:/Program Files/PostgreSQL/17/bin" apps.integrations.tests_ycloud apps.integrations.tests_ycloud_dispatch apps.integrations.tests_ycloud_coexistence apps.bots.tests_handoff_recovery` | 82 PASS, 134.320s, no skips; system and migration drift PASS |
| Same PostgreSQL runner, `apps.integrations.tests_ycloud_coexistence_concurrency` | 4 PASS, 23.109s, no skips; two concurrent app streams yield one message/conversation; inherited confirmation/inbound/delivery concurrency checks also PASS |
| `frontend/`: `node node_modules/@playwright/test/cli.js test --config playwright.ycloud.config.ts` | 10 PASS, 52.9s; 1440 desktop / 390 mobile, RU/KK/EN, keyboard, invalid number, 503/retry, pending reload, no stored URL, read-only/unavailable, loading/default API/cancel |
| `frontend/`: `npm run build` with existing `safe_environment` and `VITE_API_URL=''` | PASS: i18n 6933 keys, TypeScript, application and widget builds |
| `frontend/`: `node node_modules/typescript/bin/tsc -p e2e-ycloud/tsconfig.json` | PASS |
| `frontend/`: `node scripts/check-bundle.mjs` | PASS app-shell budget; existing RU/KK chunks above 500 kB remain warnings |
| Scoped `git diff --check` and review of added files | PASS |

Tests use disposable databases, synthetic contacts and mocked provider calls. Browser
fixture mounts the real setup component with intercepted local HTTP; it is not a live
provider signup or an authenticated whole-CRM flow. API authorization and tenant
checks are covered separately by the backend suite. No dependency reinstall.

Initial browser attempts failed because the fixture intercepted source module URLs,
an exact input-name locator changed when validation text appeared, and a loading
button changes its accessible name. Fixtures/assertions corrected; product assertions
retained. Final complete run passes. Logs of failed attempts remain available.

Artifacts: `output/ycloud-coexistence-20261109/` contains before copies, PLAN,
backend/concurrency/build/browser logs, screenshot evidence and own-source manifest.
Visually inspected Russian desktop and Kazakh mobile screenshots: no page overflow,
readable form/help, visible keyboard focus and existing CRM layout preserved.

## Scoped design review

Taste app-screen route and Anti Slop during mode: existing product design retained.
ENERGY 1 / RHYTHM 1 / MOTION 1. Existing green primary action provides the focal point;
field spacing and typography follow Input/Select/Button. No decorative assets or new
animation. Hard gate, purpose and craftsmanship review: PASS within the changed
form; mobile, keyboard and error/loading states verified. Shared components outside
this change are not certified as a whole-design audit.

## External and publication boundaries

Draft only: `output/ycloud-coexistence-20261109/ycloud-tp-lite-request.txt`. It asks
YCloud to enable TP Lite, confirm Business App eligibility, signing/event semantics,
Meta requirements and billing. It contains no API key or webhook secret.

Live activation still requires YCloud permission, eligible number and primary-phone
authorization; approved deployment/migration; server credentials; the exact signed
POST webhook exception from stand login; worker `bots` queue and beat; end-to-end
inbound/app reply/API reply/delivery acceptance. History is intentionally excluded.

No commit/push/CI: a pre-existing `.git/index.lock` is present. Current local history
also contains 20 commits absent from the recorded origin/main and 3 remote-only
commits. Unrelated work was not staged, merged or published. This is a concrete
publication blocker under AGENTS section 6, not a local test failure.
No comprehensive release certification: prior unrelated card payload/SQL performance
budget failures remain outside this bounded preparation.

Provider references:
- https://docs.ycloud.com/en/partner-center/technical-development-partners/partner-direct-link-tp-lite
- https://docs.ycloud.com/en/api-reference/guides/examples/webhook-examples/whatsapp-business-app-sent-message-sync-webhook-examples.md

## 2026-11-19: history import preparation

Prior result: onboarding and app echoes implemented, history explicitly excluded.
New owner requirement: prepare customer onboarding, Coexistence and history while
YCloud partner approval is pending. Minimal delta: signed history ingestion into
the existing Inbox importer, deduplication against live/app streams, safe status
and existing recovery controls. No provider activation or working DB migration.

Canonical root C:/Users/user/Desktop/PlatformaCRM; branch codex/ui-testing-toolkit;
starting HEAD d8ec748aa46782051198b13c8a547d2f49d13850. Existing unrelated Google,
accounts, WhatsApp signup and shared documentation WIP must be preserved.
Risk: tenant routing, replay/order, false unread/service windows or AI responses.
Reuse YCloud durable events, channel locks and direct Meta history storage.
Focused checks: history validation, auth/tenant, duplicates, no automation, paused
and stale binding, recovery. Completion: affected YCloud/direct history/Inbox suites
on disposable PostgreSQL, system/drift; frontend build and targeted setup browser
flow if changed. Live handshake, history completeness and delivery remain unproven
until partner approval and handset consent. No purchases or deployment in scope.

UI delta: expose existing YCloud setup from a new unbound WhatsApp channel only;
preserve direct Meta and already connected/paused channels. Anti Slop during (owner
preference), human/copywriting and project frontend skills: reuse Button/Input,
existing typography/spacing, visible keyboard focus and RU/KK/EN; show observed
history counts rather than a fabricated completion percentage. No layout redesign,
new assets or dependency. Verify setup/retry/read-only/history states and mobile.

Implementation: added `ycloud/history.py`; durable intake recognizes both history
directions and verifies the same WABA/number route as live messages. It reuses
`whatsapp.coexistence_messages.import_message` with YCloud's existing E.164 thread
identity. History does not change unread, last_inbound_at, consent or AI state.
App/history races use existing Business/channel/connection locks. Live app echoes
promote a historical outbound record and perform staff handoff without another
message. Connected/paused numbers cannot be overwritten through new onboarding.
The existing permission-scoped setup response includes observed history counts.

No new migrations, dependency, env key, provider call or working-data mutation.
Imported non-text records are explicit unavailable-content placeholders; media
download, contact-book sync and templates are not implemented by this extension.
Unattributable progress-only callbacks have no tenant effect and cannot establish
completion. Archive completeness must be checked against the actual phone.

### Activation after partner approval

1. Enable Partner Direct Link in the approved YCloud Tech Partner account; configure
   branding and HTTPS return URL for PlatformaCRM. CRM ignores redirect success as
   proof: signed account binding plus server lookup are still authoritative.
2. Configure `YCLOUD_API_KEY`, `YCLOUD_WEBHOOK_SECRET`, `YCLOUD_ENABLED=True` in the
   server secret environment for web and workers. Never put these in frontend or
   customer config. This turn does not create or rotate credentials.
3. Register `https://platformacrm.kz/api/integrations/ycloud/webhook/`; allow this
   exact signed POST through stand access, retaining HMAC and timestamp validation.
   Subscribe to `whatsapp.business_account.updated`,
   `whatsapp.inbound_message.received`, `whatsapp.message.updated`,
   `whatsapp.smb.message.echoes`, `whatsapp.smb.message.created`,
   `whatsapp.smb.history` before authorizing the phone's history share.
4. Verify beat schedules `integrations.process_ycloud_events` every 30 seconds and
   a worker consumes its configured default queue. Pending events must drain;
   the API receipt alone does not mean that a message reached Inbox.
5. Use a new unbound CRM channel, choose YCloud then Business App, enter the exact
   expected E.164 number and authorize through Meta/YCloud. Permit history sharing
   on the primary phone; do not delete the Business App account.
6. Verify old text in the correct tenant, no AI/unread/window effects, one new
   inbound, CRM reply/delivery, app reply/handoff, replay deduplication and recovery.
   Check media separately: this implementation does not download its content.
7. If API sending must stop, pause the CRM channel while retaining signed event
   intake and the phone app. No disconnection/migration is an automatic rollback.

Current external blocker: Tech Partner application submitted, approval not yet
observed. No promise that provider admission removes number-level Meta restrictions.

19Nov2026 live read-only recheck: authenticated Platforma Digital console at
`https://www.ycloud.com/console/#/app/partner` still shows disabled Become a Tech
Partner and no Partner menu/Direct Link configuration. Screenshot captured and
visually inspected. This confirms no observed approval, not a rejection; contact
email was not inspected. No application resubmission, credential exposure, number
activation, settings mutation or purchase. GitHub connector latest-attempt jobs for
run44392825855 both completed/success (backend checks/tests and frontend build,
including dependency audits). This verifies source9c86bc76 CI, not a later release.

Later19Nov read-only ticket observation:
https://www.ycloud.com/resource/t/2532 is In Progress. It already contains today's
account-specific follow-up requesting Free-plan TP Lite/Coexistence review status,
missing documents/ETA and applicable DPA/subprocessor/processing-location details.
No response after that follow-up was visible. Earlier10Nov human support referred
the account to Victor Zhang for Free Tech Partner/TP Lite assistance; earlier
automated replies did not grant approval. This coordinator only read the existing
ticket, did not send/reopen/subscribe or claim authorship of the follow-up. No
activation, billing commitment or guaranteed Free-plan eligibility inferred.

### Local verification, 19.11.2026

- Disposable PostgreSQL17 via `scripts/verify_ycloud.py --postgres-bin "C:/Program Files/PostgreSQL/17/bin"`: 116 tests PASS across YCloud foundation/dispatch/Coexistence/history, PostgreSQL concurrency, direct Meta Coexistence and handoff recovery. Log: `output/ycloud-history-backend.log`. No concurrency skips. System and migration drift PASS. Two final history validation cases were added afterwards and are covered by the final focused run below.
- `node node_modules/@playwright/test/cli.js test --config playwright.ycloud.config.ts` from frontend: 18 PASS desktop/mobile RU/KK/EN, API fixtures. Log `output/ycloud-history-browser.log`. Covers keyboard/focus, invalid number, retained input/retry, pending/reload, cancellation, unavailable/read-only, new-channel entry/back, paused-channel protection, counts and import error recovery.
- Isolated safe-environment `npm run build`: PASS i18n/types/app/widget; `tsc -p e2e-ycloud/tsconfig.json`: PASS; `node scripts/check-bundle.mjs`: PASS (shell355.1KB within400KB). Existing locale-size warnings remain. Build log `output/ycloud-history-build.log`.
- Screenshots captured in `output/ycloud-coexistence-20261109/browser` by this run (directory name retained from runner). Visually inspected RU desktop history, KK mobile history, RU mobile form: wrapping/spacing/control sizes/focus/overflow PASS. Uses existing tokens and components; new dialog, motion, imagery and theme checks are not applicable. Mock UI does not prove live provider authorization.
- Initial history-exclusion test updated to the new authorized behavior. Extra live-inbound test initially rejected a fixture without its connected phone ID; corrected the fixture to match real onboarding. Production routing was not weakened.
- Rerun trigger: changed YCloud/history/Inbox contracts or relevant dependencies/configuration. No working DB/provider credentials, media downloads, deployment or real messages used. Full-project/release suite not run: scoped preparation, not release certification.

Final focused run: 14/14 PASS on final history code and corrected connected-channel fixture; system/migration drift PASS. Log `output/ycloud-history-final-focused.log`. This supplements the 116-test dependent run, not an additional 14 distinct scenarios. Task-owned staged diff hygiene PASS; no dependency/schema changes.

## 2026-11-21: real local YCloud setup and expiry compatibility

Owner authorized connecting +77004887770 through YCloud Coexistence in local dev,
including a temporary Cloudflare HTTPS receiver limited to the signed webhook path.
Local agent16/channel5 is a draft; production and direct Meta setup are unchanged.
Existing API key and endpoint secret are server-only in ignored local .env.
Partner display name PlatformaCRM saved. A temporary endpoint subscribes to account
updates, inbound messages, delivery updates, app echoes and text history. External
non-webhook paths return404; unsigned POST403; signed no-op POST204 after the
owner-approved local backend restart. This is receiver proof, not phone binding.

Prior mocked onboarding covered Unix milliseconds -> the live provider returned
expiresAt as ISO8601 with Z and CRM rejected it -> minimal compatibility change
accepts aware ISO8601 while retaining milliseconds and existing future/three-hour
bounds. Malformed/naive/expired/overlong dates still roll back the attempt.
Risk: provider response parsing only; no migration or permission changes. Required
verification: isolated expiry regression plus YCloud onboarding/webhook/Coexistence/
history/dispatch suites, system/drift checks, and actual local signup link creation.
Logs/checkpoint: output/ycloud-local-20261121/ (ignored; contains a private env backup,
never publish that directory). Phone binding, Meta/phone confirmation and live
messaging remain pending. Temporary endpoint/tunnel disabled at owner-requested pause below.

Verification: isolated system check/migration drift PASS;76 YCloud tests PASS
(64.181s), log expiry-verification.log. Live local CRM now creates a pending
WHATSAPP_BUSINESS_APP attempt and opens the branded YCloud/Meta flow. Meta form
shows the expected country/number and explicitly retains Business App. Handoff at
Next for owner acceptance/access/phone confirmation; no binding event received yet.
No production deployment. Test fixtures use synthetic phone numbers.

Synthetic-number expiry rerun:2 PASS1.479s. Code/tests commit035c5a9e
normal-pushed to origin/main and SHA read back; no production deployment.
Local backend uses that fix; Meta/phone handoff still pending.

Owner-requested pause21Nov: webhook status disabled verified by provider GET;
five subscriptions and signing secret unchanged. Owned cloudflared15624 and
relay1380/14132 stopped; no listener8769. Local backend health200; credentials,
agent16/channel5 and pending attempt retained. Number remains unbound. On resume
start a new temporary tunnel, update the existing endpoint URL, verify signature
checks and enable webhook; renew the CRM attempt if expired, then owner phone
confirmation. No secret/link persisted in public evidence.

21Nov16:08 UTC resume: owner reports WhatsApp phone confirmation completed and YCloud present in phone settings. Provider businessAccounts/phoneNumbers both empty; console displays onboarding choices, no connected accounts. CRM connection1 pending (expiry17:51 UTC), no signed events. New relay PID22224 child11704 and tunnel3788 active; endpoint URL updated to https://keep-convenient-eric-goes.trycloudflare.com/api/integrations/ycloud/webhook/ and active read back with existing5 subscriptions. External admin404, unsigned403, signed diagnostic.noop204 PASS. Current Meta tab shows initial blank phone form; asked owner whether final browser success occurred. No new source changes/migrations/messages. Next: complete genuine browser partner binding, then signed-event processing and messaging checks.

2026-11-21 21:42-21:46 Asia/Qyzylorda recheck: authenticated YCloud API GET businessAccounts and phoneNumbers both returned empty items; authenticated console WhatsApp accounts showed only onboarding choices. Local connection1/channel5 pending, empty WABA/phone IDs, last_error empty; zero YCloudEvent rows for channel5. Endpoint6b01bb4c23b5947cb2828478 active with all5 subscriptions; tunnel/relay/backend listeners alive; repeated external unsigned403 and signed diagnostic.noop204 PASS. No binding event available for processing. Failure boundary is incomplete provider binding (Meta -> YCloud), before CRM binding; exact root cause unproven. User reports YCloud in phone app after browser popup closed. Meta Business inspection blocked by browser timeout twice, no retry with unchanged inputs. Official Direct Link documentation requires hosted success result and PARTNER_ADDED webhook; provider support has analogous incomplete synchronization report https://ycloud.featurebase.app/p/numero-nao-aparece-na-ycloud. No resets/unlinks/new attempts, no messages or production changes. Next: recover/retry hosted signup with phone operator present, or request YCloud trace using customer ID and completion time; no support message sent.

## 2026-11-24: owner-authorized fresh 7770 onboarding

Operational continuation of YCLOUD-LOCAL-7770-20261121, not a code rewrite.
Canonical checkout; branch codex/ui-testing-toolkit, starting HEAD cffcb0ecd74760126553f7ca51f9d0e268bc7c87. Existing unrelated source/docs WIP preserved. Prior expired unbound attempt -> current provider empty and owner requests retry -> renew through the existing authenticated CRM setup, preserving channel5/agent16/business19. Acceptance: fresh APP link, signed receiver available, owner phone grant, provider binding plus processed CRM event. No production deployment, migrations, unlink, messages or AI activation.

Backend8000 and Vite5173 command lines resolve to canonical source. Existing local PostgreSQL55432/platformacrm; server-only YCloud configuration present. Started owned relay9360 and cloudflared7292; log files output/ycloud-local-20261121/*-20261124.*. Temporary receiver forwards only exact POST webhook to loopback backend. External /admin/404, unsigned webhook403, signed diagnostic.noop204 PASS. Existing endpoint6b01bb4c23b5947cb2828478 URL updated and active read back with the same5 subscriptions; signing secret unchanged.

Owner signed into local CRM. Through agent16 Channels > WhatsApp > Connect, new APP attempt created for expected7770; CRM pending, expires24Nov19:58:13 Asia/Qyzylorda. Branded YCloud page and Meta WhatsApp Business login opened. KZ+7 and number filled; stopped before Next, which accepts terms/access, for owner completion on phone. Browser tabs retained for handoff. No completed binding claimed. Existing local worker consumes reports_exports only; process received YCloud events through existing scoped handler after owner completion before claiming connected. Next: inspect hosted result and provider/CRM events, process channel5 events, report precise binding outcome.

24Nov follow-up: owner reported Meta existing-platform alert, then phone confirmation completed. Fresh browser observation shows Review your business information (phone step passed). Filled public website platformadigital.kz and Kazakhstan, retained imported Platforma Digital and Asia/Qyzylorda, advanced to Review what you will share with YCloud. Stopped at Confirm: ongoing account/conversation access plus events to Meta requires owner action-time confirmation. Screenshot output/ycloud-local-20261121/meta-access-20261124.png inspected; tab retained. Latest API businessAccounts/phoneNumbers still0; CRM pending/no IDs and events0. Initial read-only event query used wrong last_error field; corrected to error_code, no writes. Await Confirm then hosted result and scoped CRM event processing.

24Nov after owner-reported Success: provider GET now returns WABA4438982236375649/paymentMethodAttached=true and phone1346319228570794 ending7770/isOnBizApp=true, statusDISCONNECTED/codeVerificationStatusNOT_VERIFIED. Console independently shows Platforma Digital/7770 Offline and recommends new incoming messages then Embedded Signup if unsuccessful. Signed event1 received for connection1, updateEventPARTNER_APP_INSTALLED. Invoked existing events.process(1) once, no fabricated payload/state: processed, attempts1, connection remains pending because implementation confirms only PARTNER_ADDED. Official current TP Lite docs also specify PARTNER_ADDED; do not equate installed event with connected phone or weaken readiness. Await owner inbound Test CRM to recover provider connectivity, then inspect further events/API. Screenshot output/ycloud-local-20261121/number-offline-20261124.png captured/inspected. No customer reply sent, no source changes; live messaging and final CRM binding remain unverified.

24Nov deeper diagnosis: owner confirms test arrived on handset; repeated provider reads remain DISCONNECTED/NOT_VERIFIED, no inbound webhook. Endpoint active and fresh external signed diagnostic204. API accountReviewStatus/businessStatusAPPROVED, payment attached; owner business959063390595251 differs from prior verified portfolio986592421017390 and businessVerificationStatusnot_verified. CurrencyIDR observed, not modified; neither verification nor currency proven cause. Official Meta account_update reference distinguishes app permission grant PARTNER_APP_INSTALLED from partner sharing PARTNER_ADDED and explicitly describes latter for Coexistence Messaging-account conversion. No evidence justifies weakening CRM confirmation or treating INSTALLED as ADDED. YCloud console confirms Offline/unverified business but exposes no exact activation error. Provider trace needed to distinguish registration/share/reconciliation failure. Draft prepared output/ycloud-local-20261121/support-offline-20261124.txt, not sent; no secrets/message contents. No source changes, unlink, fresh signup or production work.

24Nov owner explicitly authorized sending prepared support request. Submitted exact draft as private YCloud ticket3977, WhatsApp Account Management / WhatsApp Business App Coexistence. URL https://www.ycloud.com/resource/t/3977 . Readback confirmed full text and Sent to the YCloud team notification; status initially Under Review, screenshot then In Progress. Replies expected in ticket/email; no support resolution claimed. Screenshot output/ycloud-local-20261121/support-3977-sent.png captured and visually inspected. No credentials or message content sent.


24Nov test2900 continuation: owner supplied second WhatsApp Business number ending2900, handset available, no attached platform. Operational scope: separate local test preserving7770, no source changes or deployment. Starting HEAD9f4a4f229e16a541828c92090cbae1286fd8fae4, existing unrelated WIP preserved. Created draft bot17 in business19 through authenticated CRM. Creating WhatsApp channel blocked by existing one-messenger-channel-per-Business invariant (apps/bots/serializers.py and lifecycle); channel5/bot16 preserved, no onboarding request for2900 created. First UI attempt encountered transient local connection loss; retry after backend recovery exposed conflict, reload confirmed no channel. Owned relay5396(child2796), tunnel15680 restarted with existing path-only receiver; initial public DNS not yet resolving, later DNS lookup succeeded and unsigned403/signed204 passed. Existing endpoint updated to new tunnel and active URL readback verified; secrets/subscriptions unchanged. UI screenshot inspected: output/ycloud-local-20261121/test-2900-draft.png. Next: select separate test Business/account for2900 rather than overwrite7770; keep current invariant. No automated app suite required for operational-only work. Temporary receiver remains running.

24Nov owner reports deleting all agents and requests continuation. Authenticated CRM empty confirmed; created new draft bot18 and WhatsApp channel6 through UI. New APP onboarding connection2 for2900 pending, expiry2026-11-24T19:16:33.471000+00:00. Receiver signed204 and endpointactive rechecked. Meta phone form KZ+7/2900 filled and screenshot inspected; owner handoff before Next accepts terms/access and handset verification. All three tabs retained. No forced binding, deployment or source edits. Previous agents were removed by owner, not agent.

24Nov 2900 unlink diagnosis: owner explicitly authorized disconnect from M.A.Group. First Meta attempt returned generic connection error. Diagnostic retry exposed exact Meta error3441153: account cannot be disconnected from its business portfolio here; go back and log in again. No successful unlink. Browser dev error log and scoped network event capture returned no additional cause; do not infer network/credit/ownership root cause. Returned through account selector and selected owner-authorized Maxim Zakharov; reached YCloud terms screen, action-time confirmation pending. Selector also displayed a saved Zani Zani Facebook entry (not selected; ownership unverified). Separate Business Suite page confirms Maxim currently active with full access to Platforma Digital, not evidence of M.A.Group access. Screenshots meta-2900-error-3441153.png and meta-2900-relogin-terms.png under ignored output/ycloud-local-20261121. No source change/deployment/account deletion; exact deeper Meta restriction and final binding remain unresolved.

### 26 Nov 2026 — YCLOUD-LOCAL-7770-20261121, webhook lifecycle

Previous result: YCloud delivered a signed install event and a text webhook, while final binding was absent. Local change: timely signed binding confirmations survive delayed processing, and a newer signed partner removal clears the matching active route and audits the transition. No provider settings, working data, credentials, or deployment changed. Exact candidate is the scoped YCloud diff from cd21689a. Live 7770 still requires provider-side offboarding or an actual binding confirmation. Automated checks use disposable SQLite and synthetic provider data.

Verification: isolated SQLite Django check and migration drift passed; 78 passed, 8 PostgreSQL-only cases skipped in the seven YCloud suites. Native disposable PostgreSQL 17 via scripts/verify_ycloud.py passed all 40 tests in tests_ycloud, tests_ycloud_concurrency and tests_ycloud_coexistence_concurrency, plus Django check and migration drift. Live provider acceptance remains open.

### 29 Nov — 4773 escalation and retry identity

The server endpoint accepted the 4773 installation event (204), and the live message reached it but returned message_route_not_ready (503). The vendor delivery log had no PARTNER_ADDED for this WABA. The two signup attempts used different customer IDs. Added both attempts and the inbound event to private ticket 3977 and verified the reply was posted. Provider response and live binding are unconfirmed. No production binding was modified.

The local change keeps the existing customer ID when a pending Coexistence link expires and the same owner retries the same number and setup revision. Explicit cancellation, number changes and ordinary API-number onboarding preserve the existing identity-rotation protection. No schema or credential change.
Local isolated verification: Django check and migration drift clean; apps.integrations.tests_ycloud passed all 33 tests. Remote main cannot receive this patch from the current branch without also publishing 14 pre-existing commits. No server rollout.

### 29 Nov — 4773 handoff and cancellation check

The handoff confirmed a live outbound message from 4773 through the YCloud API and provider status `read`. The server audit shows an explicit cancellation before the replacement signup. The signed `PARTNER_APP_INSTALLED` belongs to the cancelled customer ID. The current connection on `PlatformaDental` remains `pending`, and the live inbound webhook returned `503 message_route_not_ready` before Inbox. The provider reads establish number availability and billing attachment. They supply no customer ID for matching the current CRM attempt.

The local retry fix covers expiry of an unchanged setup. The cancellation protection still invalidates the old customer ID. A local rerun passed Django check and migration drift and exposed a timing-dependent removal test: its event time could equal the binding time on Windows. The test now places its event timestamps explicitly on either side of the recorded binding time. The server and provider state were left untouched during this review. Wait for the owner's confirmation of the intended server business and agent before preparing address-specific recovery. Live Inbox receive and reply from CRM remain open.

On the disposable SQLite runtime, `manage.py test apps.integrations.tests_ycloud -v 1` passed all 33 tests after the fixture correction. Test-only local commit `8c8ac8aa`; no push because the range to `origin/main` includes pre-existing commits outside this task.

### 29 Nov — owner-confirmed recovery scope

Owner confirmed 4773 for server business PlatformaDental (28), agent «Новый агент» (20), WhatsApp channel 5. Recover only this existing route using the confirmed destination, recorded signed installation evidence and fresh provider reads. Guard the current setup revision and initiator's integration permission, reject conflicting identifiers or newer cancellation, and write an explicit recovery audit entry. Verify atomic rollback and read back the binding. Acceptance still requires a fresh inbound through the public endpoint to Inbox and a delivered agent reply.

Server release `20261128-candidate-e504edbc`: confirmed YCloud phone `CONNECTED` with Coexistence, approved WABA with payment attached, active production webhook and inbound subscription. The guarded transaction first rolled back successfully. The applied transaction activated channel 5, marked connection 1 and connector 7 connected, and recorded explicit manual reconciliation in audit 1406. The signed provider customer ID from the historical install was restored for future lifecycle delivery. The cancelled attempt and its webhook were left as historical records. This operation sent no message and deployed no code.

Agent runtime has an available provider. A fresh owner test reached the production webhook at 15:53:45 Kazakhstan time (204) and was processed once. The authorized Inbox message handler returned the message in conversation 12 about 12 seconds later.

### 29 Nov — agent auto-reply pilot on 4773

Owner authorized configuring and activating «Новый агент» in PlatformaDental and testing the automatic reply on 4773. Only channel 5 is attached. Use the existing profile, knowledge and lifecycle services. Enable replies in triage mode, keep automatic CRM actions and booking disabled, and use only the confirmed business name and purpose of this WhatsApp channel as pilot knowledge. Verify provider generation through preview, then require a fresh real incoming message, one outgoing agent message and provider delivery status. Risk check: permissions and tenant scope, customer-facing knowledge, manual handling for unsupported requests and duplicate suppression on the actual Inbox path.

On `platformacrm.kz`, verified the acting member's setup permissions and saved profile 10 and customer-visible knowledge 4 scoped to agent 20. Live OpenRouter preview generated a reply (log 96). Activated the agent through its lifecycle service at 15:57:44 Kazakhstan time (audit 1410), with triage and auto-reply on, empty action tools and automatic booking off. Conversation 12 is open and eligible. Live outbound acceptance awaits a fresh WhatsApp message from the test sender. No code or deployment change.

At 16:09:44 Kazakhstan time YCloud delivered an older inbound (provider send time 12:33:56) into conversation 12. The agent pipeline handed the conversation to an operator with `AI unavailable; manager review required`. It sent one fixed system notice, marked delivered at 16:10:09 and read at 16:10:12 by YCloud. No model-generated customer reply was observed for this input. Opening the authenticated Inbox in Chrome confirmed the inbound, notice and operator handoff. Fresh-agent reply acceptance is open; the conversation is paused for AI pending operator action.

Owner authorized resuming conversation 12. The failed run reserved a `conversation_qualification` call and produced no successful request log. The exact historical provider error code was not retained by the handoff path. A diagnostic using the worker environment and synthetic messages completed qualification and reply generation through live OpenRouter without sending a WhatsApp message. At 16:13:16 Kazakhstan time the normal Inbox service restored AI eligibility for conversation 12 (audit 1412). It preserved the call budget (29 remaining) and added no messages. Fresh inbound and confirmed model reply are still required for acceptance.

At 16:15:21 Kazakhstan time a fresh consultation question reached the signed webhook and was processed once. In Inbox conversation 12, inbound message 52 produced exactly one bot reply (message 53, idempotency key `ai-inbound:52`). Live OpenRouter logged both qualification and generation (99, 100). The YCloud lookup reported delivery and read at 16:15:40, and all three receipt callbacks were subsequently processed in CRM. End-to-end text transport and automatic generation passed on 4773. Copy quality observation: the answer asked what was bothering the customer, which could elicit symptoms despite the instruction to avoid requesting medical information. This check changed no agent or provider settings.

### 29 Nov — retry hotfix and new-clinic acceptance

Owner authorized a scoped server rollout of the existing retry fix and Coexistence acceptance with a different number in a separate test business. The server's onboarding module matches the pre-fix blob. Scope is the one existing backend patch, a separate test business, and its draft WhatsApp setup. Protect the current binding for 4773 and compare before and after. Gates: disposable PostgreSQL YCloud tests; exact deployed blob, service readiness and recovery plan; live partner event and activation in the test business; scoped Inbox inbound and delivered reply. Use a separate number confirmed by the owner before creating a provider signup link.

Created separate working test business 29, draft agent 21 and empty channel 6 through the application entry points. Owner redirected work to the card audit because only 4773 was available. No signup link, production source modification or restart occurred. The PostgreSQL gate reported 47 passing tests and no migration drift, then exited nonzero on disposable database teardown because two sessions remained connected. Retry deployment and live new-number acceptance are paused.

Card audit: production Chrome showed channel 5 connected and enabled while the card warned that the connection needed attention. Server readback identified one failed history event (`invalid_message`) and an empty connection error. The existing local Playwright YCloud suite passed all 18 fixture checks in RU/KK/EN on desktop and mobile. The separate test-agent URL redirected to the currently selected business; empty, pending and failure UI findings use fixtures and source. Priorities are a single clear state, a reachable next action after reload, and independently presented connection and history outcomes. Code edits were outside this audit pass.

### 29 Nov — WhatsApp card implementation

Owner approved the card changes and fixture-only acceptance. Keep the existing modal, tokens and provider boundaries. Show the same binding state in the channel row and modal, put the next action after the state, and keep background checks quiet. Keep number input and keyboard focus usable on narrow screens and localize all outcomes in RU/KK/EN. The temporary link stays in memory; after reload guide the user to the open Meta tab, a status check or an explicit restart. History recovery only requeues history events. Verify permissions and event isolation in disposable tests, form and lifecycle states in browser fixtures, and production frontend build/types. No release or live number changes.

Implemented in local commit `0084587` from `C:/Users/user/Desktop/PlatformaCRM`, branch `codex/ui-testing-toolkit`. The card and channel row share server binding status. Pending and history-processing states poll quietly. The connected view puts the number and Inbox action ahead of history. Targeted retries preserve tenant permission and revision checks. History only requeues import events; connection recovery selects the current customer's signed binding events. No database schema change, live provider calls or changes to 4773.

Acceptance: isolated PostgreSQL 17 `scripts/verify_ycloud.py` with `tests_ycloud`, `tests_ycloud_history` and `tests_ycloud_dispatch` passed 60 tests, Django check and migration drift. The 20 YCloud Playwright fixtures passed on desktop/mobile, including permission controls, keyboard focus return, link expiry/restart, binding recovery, activation/pause and history recovery. Visually checked the connected modal, binding issue and mobile history-error screenshots. `npm run build` and `npm run check:bundle` passed, including RU/KK/EN and TypeScript. Vite reported three large chunks, and the app shell remained within budget. Pre-existing staged changes were preserved. No push because the outgoing range includes other commits; no CI, deployment or live onboarding.

### 29 Nov — scoped server rollout of Coexistence retry identity

Owner authorized the backend retry fix on platformacrm.kz and read-only YCloud subscription and delivery checks. Prior local retry fix and working 4773 route → active server file matched the pre-fix Git blob → deployed only the onboarding module from 5d231236. No schema, provider configuration, agent, binding, or frontend changes. Acceptance: isolated PostgreSQL tests, exact deployed file, HTTP readiness and signature rejection, unchanged live binding, and the provider log.

The isolated PostgreSQL 17 command `scripts/verify_ycloud.py --postgres-bin "C:/Program Files/PostgreSQL/17/bin" apps.integrations.tests_ycloud apps.integrations.tests_ycloud_dispatch apps.integrations.tests_ycloud_coexistence` exited 0, with 65 tests passing, clean Django check and no migration drift. Local log: `output/ycloud-retry-rollout-20261129.log`.

Replaced only `apps/integrations/ycloud/onboarding.py` in release `20261128-candidate-e504edbc` (Git blob `ac35b791` → `d07587a7`) atomically, with rollback copy at `/opt/platforma/shared/ycloud-retry-hzg8txk2/onboarding.py`. Restarted crm-web only, checked its new PID, public readiness 200, unsigned webhook 403 and imported patched function from the active release. Worker and beat stayed active on their previous PIDs. CRM channel 5 and YCloud both still report 4773 connected, same WABA and phone ID, Coexistence active. No signup, unlink, replay, synthetic signed callback or new customer message.

YCloud endpoint ending 8478 is active at the server URL. API readback lists business_account.updated, inbound, delivery-status, echo and history subscriptions. The console delivery log filtered to business_account.updated showed six entries across accounts. The entry for the 4773 WABA at 12:21:31 Kazakhstan time was PARTNER_APP_INSTALLED with HTTP 204. No PARTNER_ADDED appeared for that WABA in the available results. Automatic onboarding remains to be demonstrated on a separately authorized attempt. Unrelated local WIP was excluded from rollout, with no branch push or CI run.

### 30 Nov - baseline WhatsApp agent dialogue

Owner authorized two live messages from an authenticated test WhatsApp Web account to 4773. PlatformaDental, agent 20, conversation 12. At 01:06-01:07 Kazakhstan time, inbound messages 56 and 58 produced one reply each, 57 and 59, with separate ai-inbound keys. Both replies appeared in WhatsApp Web and in Inbox with Client/Assistant labels. YCloud and the CRM readback confirmed both were read. Inbound-to-delivered intervals were approximately 11 and 12 seconds. The second reply retained the first-turn consultation context and the after-18:00 preference, asked for the weekday and left availability confirmation to the administrator. It repeated the greeting and confirmation wording. The latest Inbox reply showed accepted by provider during the live check, then read after reload. Automatic refresh of an already-open Inbox was not isolated in this run. Agent configuration and channel binding were untouched.

### 30 Nov - server WhatsApp booking pilot

Owner authorized the PlatformaDental pilot (Business 28, branch 23, bot 20, channel 5, conversation 12). Prior triage-only result -> empty clinic catalog and a scheduler that ignored weekday/evening preferences -> use existing catalog, authorization and booking transaction, and filter the real availability by local weekday and strict after-time before limiting offers. No schema, webhook, notification policy or change to cancellation/rescheduling permissions. Test: branch scope, named resource, timezone, cutoffs, booking regressions and real WhatsApp price, offer, confirmation and CRM appointment.

The PostgreSQL 17 isolated runner `scripts/verify_ycloud.py` ran BranchBotTests, tests_automatic_booking, tests_booking_creation, tests_booking_terms and tests_resource_booking. 38 passed; Django check and migration drift clean. Log: output/4773-booking-verification.log. Deployed two scheduling modules only to the current server candidate after verifying normalized source baselines. Restarted web and worker, readiness 200. Rollback files: /opt/platforma/shared/ycloud-booking-xcswpxfq. 4773 remained connected.

Existing APIs created test service 88 (consultation, 10,000 KZT), service 89 (extraction, from 30,000 KZT), doctors 121 and 122, offers, assignments and working hours. Owner 55 configured as responsible and authorized create_client and create_appointment only. The active configuration uses customer_actions and automatic appointment creation. The clinic's real CRM calendar returned evening times. Price reply 63 returned from 30,000 KZT with no appointment. The client tool linked test client 188.

Live qualification initially fell back three times; a direct DeepSeek business qualification reproduced invalid_response, and GPT-4.1 mini later escalated once with stale dialogue context. The pilot now uses explicit openai/gpt-4.1-mini; reset only AI memory of the test chat through the Inbox entry point and resumed it, preserving visible history. This recovered the demonstrated scenario; provider/qualification reliability across older threads remains open. Reply 71 offered only doctor 121 at 18:30, 19:00, 19:30. Customer selected option 1. Exactly one appointment 117 was created for service 88, doctor 121, branch 23, 30 Nov 18:30 Asia/Almaty. Confirmation 73 was visible in Inbox and WhatsApp, YCloud read at 01:27:32 local. Three available offers were duplicated in the narrative and numbered list, and empty branch address left a separator. Auto reschedule/cancel still staff-only. Inbound YCloud audio still unsupported by inbound(); staff voice input is a separate flow.

### 30 Nov - new client booking intake

Prior 4773 happy path booked a previously linked contact. Owner requested a configurable first-time WhatsApp intake, with surname and first name, optional patronymic, contact phone, date of birth and sex. Scope is the existing agent Actions editor, authenticated WhatsApp intake and atomic client, protected preliminary patient and appointment writes. Existing 4773 configuration and server release are outside this local implementation. Reuses ordinary booking terms, medical permissions, field encryption and idempotent webhook/Inbox routing. No new schema, voice transcription, demographic inference, identity verification or Form 058 change.

Local frontend build and RU/KK/EN i18n check passed. Isolated Chromium component fixture verified toggle and fields, required name, keyboard Space, read-only gate and no overflow. Visually inspected 1440 px RU and 390 px KK/EN screenshots under output/booking-contact-ui. Earlier fixture failures in branch opening hours, profile assignment and business capability setup were corrected.

Final isolated PostgreSQL 17 gate passed 77 tests, with Django check, migration drift and clean disposable DB teardown. Command: scripts/verify_ycloud.py with Branch-independent BookingContactTests, tests_automatic_booking, tests_configuration, tests_customer_actions and tests_ycloud. See output/booking-contact-pg-verified.log. Exact optional-phone behavior was also verified in isolated runtime after the parser refinement. Test cases cover intake encryption at webhook ingress, sanitized Inbox storage, invalid date, permissions, existing-client reuse and atomic rollback on a busy slot. Local commit ba94dbc3. Clinical fields are self-reported and saved to an unverified patient profile. No provider traffic, deployment, CI or push. Prior outgoing commits are outside task ownership.

### 30 Nov - agent settings and customer escalation acceptance

Scope: PlatformaDental 4773 and existing test conversation 12, no provider rebind, deployments or code edits. Controlled live OpenRouter comparisons used draft bot 21 in separate test Business 29; all setting/profile/knowledge changes and preview database effects rolled back per variant. No WhatsApp messages from the draft. Customer testing used eight messages from the authorized test account, producing seven replies. Active bot 20 profile/settings remained the same. Conversation 12 was resumed through Inbox after each expected handoff and restored to bot enabled with no handoff. Binding connected. One prior appointment remains, with no new appointment from this run.

Local PostgreSQL 17 gate ran 134 tests successfully with Django check and migration drift clean. Suites: BookingContactTests, tests_automatic_booking, tests_customer_safety, tests_handoff_notice, tests_handoff_recovery, tests_safety_state, tests_customer_actions, tests_agent_runtime, tests_settings_certification and tests_quality. New contact identity/intake, malformed birth date, slot conflict rollback, encrypted profile, existing contact and safety/qualifying behavior covered on fixtures. New client intake remains local, with no new-phone live claim. Log: output/agent-acceptance-20261130.log.

Live evidence in Kazakhstan time:
- 02:04-02:05 input 74, reply 75. Asked about parking and price. It asserted parking exists without backing in customer-visible knowledge or the logged business/scheduling contexts. It withheld price. Second independent no-data defect: draft preview asserted availability of a paper receipt without a fixture.
- 02:05-02:07 incoming 76, 78, 80, 82. Weather answered without invented live numbers, iPhone price withheld but qualifier 145 marked it business while its reason explicitly identified it as unrelated. Pancakes received a boundary reply, film was counted as the third off-topic hit, and system notice 83 was delivered. Inbox showed operator needed, bot paused and Russian off-topic reason. Message 84 arrived after pause with no bot reply. Manual resume reset the off-topic category, retained daily calls.
- 02:08-02:09 messages 85/86. Mild profanity in a normal clinic query did not trigger handoff. Existing consultation price returned from 10,000 KZT with no new appointment. Messages 87/88 with insult, complaint and request for an administrator triggered complaint handoff, system notice delivered. Inbox showed operator needed and untranslated English reason. On the available owner route, both new audits (1489 and 1491) exist, but no new high-priority Notification row was created; previous pending 815 was reused by business/recipient/category/chat/status dedup. Bot restored by Inbox action after observations.
- In a separate live preview, insult without complaint sometimes continued normally. No explicit configurable abuse policy on agent Actions. Immediate off-topic setting passed for weather but a price query about a console was classified business, so it did not escalate.

Draft A/B results on OpenRouter GPT-4.1 mini. System instruction requiring an emoji passed 2/2, forbidding emoji passed 3/3. In editor rules_json.items, conflicting customer request for an emoji was rejected 2/2. Formal/friendly tone differed at fixed 0.2, role response followed the chosen booking-assistant role. Effective reply temperatures 0.0 and 0.9 each verified in three requests. Wording varied even at zero. Escalation editor rule for a paper receipt changed the same prompt from automatic reply to handoff. A synthetic public knowledge entry supplied parking facts correctly; explicit no-data rule yielded an honest answer when entry was absent. Live logs: output/agent-settings-live-20261130.log, output/agent-escalation-rules-20261130.log, output/agent-escalation-editor-shape-20261130.log and output/agent-instructions-20261130.log.

Acceptance remains open for unsupported business facts, consistent category routing, abuse policies and fresh operator alerts. No new commit or push. 4773 active at close.

## 30 Nov - agent handoff configuration

Prior acceptance: live pause worked for automatic handoff, but operator notification was reused and the ordinary manual flow retained a recovery timer. Add an optional literal customer notice and directed-abuse setting inside the existing Actions editor; enforce manual resume for every handoff; preserve the Inbox/outbox and tenant-scoped knowledge. Risks: stale jobs, duplicate notifications, masked mandatory escalation and unsupported business claims. Verify isolated pipeline, settings validation, notice delivery/replay and stop/resume first, then system/schema checks, frontend build and RU/KK/EN desktop/mobile interactions. Anti Slop during: existing form controls, labels and keyboard focus, concise operational help, wrapping at narrow widths.

The Actions editor stores a literal optional acknowledgement and a directed-insult choice. Repeated delivery in a single episode has one acknowledgement, and a new handoff after operator resume creates a new operator notice. Manual and automatic handoff leave the chat paused. Delayed staff receipts and queued legacy recovery tasks cannot resume it. Customer-visible knowledge remains the source for public business facts. The reply prompt now expressly requires confirmed details, and the classifier distinguishes unrelated retail pricing from questions about the current business. Live model behaviour for the updated prompt/classifier is still open.

Browser acceptance: `.venv/Scripts/python.exe scripts/verify_handoff_recovery.py`, 8 passed on desktop/mobile Chromium using disposable SQLite and mock transport. The six Actions combinations covered RU/KK/EN, keyboard selection, persistence across reload, responsive layout and axe. Both Inbox views covered successful staff delivery, an old recovery task, failed resume and successful retry without sending a message. Screenshots inspected and copied to `output/handoff-20261130`. `npm run build` passed including types, i18n, web and widget. The Vite dependency scanner logged a transient syntax warning in concurrent TasksPage work, and the affected browser scenarios completed and the subsequent build passed.

No provider calls, live channel changes, deployment or working-database migrations. A worker and beat rollout is needed for the server to retire the legacy recovery schedule.

### Inbox appointment requests

Owner approved independent default-off automatic reschedule and cancel for a uniquely identified future visit after exact customer confirmation. Reuse agent configuration authorization, WhatsApp identity, existing appointment commands and outbox. Payment/plan, ambiguity, race, replay and authorization boundaries must hold; no server rollout in this implementation check.

Automatic changes are scoped to trusted WhatsApp inbound and an active customer-actions agent with auto replies. The authorizing member's permissions, client identity, branch and appointment version are checked again at commit. A delivered, one-time confirmation is valid for one subsequent inbound turn within 15 minutes. A clash, payment, plan, revoked permission or stale offer falls back to staff. Short legacy WhatsApp cancellation phrases no longer write directly. Committed results use the existing outbox after transaction commit. The switch settings and confirmation state reuse JSON fields, with no migration.

Frontend build, type and i18n PASS. `scripts/verify_handoff_recovery.py --grep "actions localized keyboard and layout"` passed six cases on desktop/mobile in RU/KK/EN including keyboard, independent defaults, persisted settings and accessibility. Screenshots inspected under `output/auto-appointment-change-ui`. Initial PostgreSQL run found a test fixture method name shadowed by its inherited message; the raw failed run is preserved in `output/auto-appointment-change-pg.log`.

Corrected isolated PostgreSQL run passed 59 tests with system check, schema drift check and normal database cleanup. Suites: `apps.bots.tests_appointment_change`, `apps.bots.tests_configuration`, `apps.bots.tests_booking_contact`, `apps.bots.tests_automatic_booking`, `apps.integrations.tests_ycloud_dispatch` and `apps.notifications.tests`. Covered exact confirmation and replay, undelivered offer, disabled shortcut, ambiguous target, payment added during confirmation, plan membership, busy slot, stale appointment and inactive authorizing user. Log: `output/auto-appointment-change-final-pg.log`. Local acceptance on the current checkout; feature depends on earlier uncommitted Inbox work and the outgoing branch includes pre-existing commits. No commit, push, CI, server changes or real WhatsApp delivery during this phase.

Prior pilot proved booking and handoff → the inspector lists appointments but does not surface a customer's change request → expose explicit requests and link staff to the existing appointment workflow. Reuse current appointment visibility/update permissions, handoff state and operator notifications. No automatic appointment mutation or migration. Verify exact and ambiguous matches, stale requests, role and tenant boundaries, and the reachable desktop/mobile review flow and build. Reuse Inbox layout, clear action labels and existing calendar forms.

Explicit appointment change requests enter staff handoff before qualification or new-booking actions. A single future appointment can lead to the normal reschedule or cancellation confirmation. Where the customer specifies an exact new date and time, the form selects it only if current availability contains a unique match. The dental patient-data link uses existing workspace capability and branch checks. This is a local slice of release acceptance. Full patient workflow and the exact server release remain open.

Server read-only check: crm-web, crm-worker and crm-beat active, readiness 200. Server runtime still uses `20261128-candidate-e504edbc`. Local PG command ran `apps.conversations.tests_inbox_context` and `apps.bots.tests_automatic_booking`, `tests_booking_contact`, `tests_handoff_notice`; all 51 passed with system and migration-drift checks. Browser review verified available-slot prefill, cancellation confirmation without mutation, preserved reply drafts and RU/KK/EN display in desktop and mobile Chromium. The wider browser pass exposed out-of-date assertions for the direct create-client action and hidden reply permissions, plus recovery notices leaving the context panel; errors are now shown inside the panel.

Final local slices: Chrome desktop/mobile appointment review 2/2 (`browser.log`), create/link actions 2/2 (`recheck.log`), in-panel retry and denied read/reply 2/2 (`recovery-final.log`, screenshots inspected). The earlier combined runs remain in these logs with failed assertions. Final npm build, types and i18n passed. A separate PostgreSQL fixture verified manual WhatsApp sender phone prefill and duplicate review (1/1, `output/inbox-whatsapp-create-contact-pg.log`). Changes depend on calendar route wiring in the current dirty checkout. No commit, publish, deploy, working database or 4773 mutation. Automatic changes remain subject to the existing staff confirmation policy and owner decision. Release-candidate and live clinic/provider acceptance are open.

PostgreSQL acceptance: `.venv/Scripts/python.exe scripts/verify_ycloud.py --postgres-bin "C:/Program Files/PostgreSQL/17/bin"` with `apps.bots.tests_{handoff_recovery,handoff_notice,customer_safety,safety_state,safety_recovery,preview,booking_contact,automatic_booking,runtime_configuration,inbound_batching_concurrency}`, `apps.ai_core.tests_settings_certification` and `apps.integrations.tests_ycloud_{coexistence,dispatch}`: 127 passed, Django system check and migration drift clean. The first runs exposed an incomplete notification fixture without an owner membership. The corrected full run included the parallel handoff test and removed the isolated database on exit. Full log: `output/handoff-final-20261130.log`. No CI under local acceptance. The current branch contains 19 pre-existing commits beyond origin/main, outside this scoped publication.

### WhatsApp chat-sharing hint

User requested the hint before discussing inbound media. Existing general
Coexistence copy → name the actual confirmation on the primary phone → updated
RU/KK/EN text and retained the YCloud hint through pending signup. No provider
request or connection changes. Commit 0c57e366. Existing Playwright YCloud suite:
20 PASS (desktop/mobile), with assertions before selection, during pending/reload,
and after connection. Inspected RU desktop and 390px mobile captures in
output/whatsapp-history-tip/browser. Frontend build/types and i18n PASS.
Local verification only. The outgoing branch also contains prior commits, so
the scope was kept in a local commit. No deploy or working-number changes.

Inbound media discussion: YCloud currently routes text only, while Inbox can
display existing scanned attachments and the repository has speech transcription.
The next implementation needs durable incoming media intake, protected storage
and asynchronous extraction before connecting results to the existing AI and
staff workflows. Payment confirmation, medical interpretation and historical
automation are outside automatic extraction.

### 2026-12-02 live inbound media implementation

Contract: prior chat-share hint (0c57e366) stays intact. Extend signed live YCloud
intake and the existing private Inbox attachment/AI paths. Canonical PlatformaCRM,
branch codex/ui-testing-toolkit, base 0c57e366. Existing file and agent WIP retained.
Risk: tenant routing, unsafe bytes, stale or repeated agent turns, confidential
content, accidental payment/booking confirmation. Verify with isolated signed
webhook/storage/AI tests, system and migration checks, and localized profile and
Inbox pages. Use existing switches, explicit hints and accessible status labels.

Implementation: live signed inbound media are queued separately from delivery
events; verified originals use the existing private attachment endpoint and AV
checks. The two agent switches default off. Voice goes through the existing
speech adapter and guarded turn admission. File content is review evidence and
never authorizes payment or an automatic CRM change. The historical import and
the attached pilot channel were not changed.

Frontend: `npm run build` passed after other workspace changes converged; i18n,
types, CRM build and widget build passed (existing chunk-size warnings).
`playwright.ycloud.config.ts setup.spec.ts media.spec.ts` passed 16 desktop/mobile
cases. RU screenshots of switch focus, attachment states, audio, and transcript
are in `output/ycloud-inbound-media/browser`. Final media suite after adding the
Inbox list preview passed 4 cases. Inspected the RU desktop/mobile previews in
`output/ycloud-inbound-media/browser-final`, with keyboard and KK/EN read-only
controls exercised. `tests_ycloud_media_extraction` passed 5 cases, including
actual FFmpeg/Opus conversion, stubbed OCR/vision, DOCX, and incomplete file payloads.
Local OCR binaries, live vision and the WhatsApp handset flow still need acceptance
on the target environment.

Backend: `scripts/verify_ycloud.py` checked Django and migration drift. The
PostgreSQL regression ran 115 tests (114 pass, one malformed media regression).
Restored rejection for an attachment event without file identity or link. The
targeted extraction test passed after the fix. The isolated `tests_ycloud_media`
SQLite suite passed 9 tests after adding published knowledge to its active-agent
fixture. One final isolated SQLite test passed with the authenticated Inbox list
returning a document preview before download, a foreign-tenant 404, and an owner
download 200. Logs: `output/ycloud-inbound-media/postgres.log`, `sqlite-media.log`,
`extraction-final.log` and `inbox-preview.log`. A full repeat of the PostgreSQL
suite was not run.

Publication boundary: 0c57e366 contains a syntax error inherited from the prior
YCloud visit config assignment inside the Beat dict. The shared working copy
already has an unrelated unstaged relocation; `git show HEAD:config/settings.py`
parsed with Python `ast.parse` fails at line 463. The working snapshot passes
Django check. Origin main read back as 2a41a9b2, with 22 outgoing commits beyond
that SHA. Keep the work in the canonical checkout and preserve the unrelated
index entries. No deploy, working migration, provider charge, or handset test.
