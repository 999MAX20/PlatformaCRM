# Google authentication — 2026-11-19

User scope: existing-user Google login, new owner registration with business data
and existing legal acknowledgements, explicit safe linking without duplicates.
Canonical checkout: `C:/Users/user/Desktop/PlatformaCRM`; branch
`codex/ui-testing-toolkit`; starting HEAD `b53da6e48fd3b81f535e1ce9dd56c6a48d0965aa`.
This is source implementation and local verification, not a production rollout.

## Delivered behavior

The GIS-rendered button on `/login` uses a server nonce and a CSRF-protected
browser-bound attempt. Existing Google subject signs in to the same active user
with existing MFA policy. A new verified identity either opens business/legal
onboarding or asks the matching existing user to sign in and explicitly confirm
their password and fresh MFA/recovery factor. User/business/identity/acknowledgement
creation is atomic. Legacy Google social login cannot bypass the new flow.

Attempts expire after 10 minutes, are consumed once, and have bounded proof failures.
Nonce/browser secret are hashed; ID tokens are not persisted. Link authorization
rechecks the user epoch and device session under lock. Consumed identity data is
redacted immediately; expired rows have bounded opportunistic and scheduled cleanup.
Apple, AI, channel connections and working database were not changed.

## Verification

- Disposable PostgreSQL affected gate: **65/65 PASS**, including Google signature,
  issuer/audience/expiry/nonce/email verification, CSRF, cross-browser/replay,
  inactive user, ordinary owner signup, MFA/enrollment and real concurrent signup
  and link races. `output/google-auth-postgres-20261119.log`.
- After cleanup and epoch/device recheck: **18/18 PASS**, no skips, including both
  PostgreSQL races; system check 0 and migration drift No changes.
  `output/google-auth-postgres-final-20261119.log`; backend manifest9/9 matched.
- Browser: **22/22 PASS** in desktop Chromium1280×720 and Pixel7 mobile412×839.
  Real backend + signed RS256 JWTs; only the Google script/JWKS network boundary is
  synthetic. Registration and explicit link in RU/KK/EN, missing acknowledgements,
  wrong password/recovery, retained input, independent reveal/focus, expired flow,
  failed script retry, existing subject login, MFA login, link return after MFA,
  reused factor denial and fresh factor success.
  Command: `.venv/Scripts/python.exe scripts/verify_google_oauth_browser.py google-oauth-acceptance-20261119 --keep`.
  `output/google-oauth-acceptance-20261119/browser.log` and `results/` screenshots.
  Preview/backend stopped after acceptance; disposable fixtures removed by runner.
- Focused frontend login/error policy tests: **23/23 PASS**.
  `output/google-oauth-frontend-tests.log`.
- Final `npm run build`: **PASS** (i18n parity, TypeScript, app and widget).
  `output/google-oauth-build-final.log`. Bundle budget PASS; existing large RU/KK dictionary warnings remain, app shell below400kB.

Observed and fixed: successful Google callback briefly remounted/reinitialized the
button before lazy-route navigation completed, replacing the pending flow. The
button now starts a replacement attempt only after a failed exchange and ignores
duplicate submissions. Final22 scenarios passed with that fix. Initial desktop
batch also reached production IP throttle; disposable harness explicitly raises
social/login/signup rates for repeated locales only. Production limits unchanged.
An initial backend test-helper nonce naming collision and initial frontend schema
type mismatch were corrected before passing gates.

Anti Slop during + Design Taste/app-screen review retained the approved auth
background/tokens/shared controls. Captured AND visually inspected RU/KK/EN
desktop/mobile form screenshots plus MFA/expiry errors: aligned controls, wrapped
long email/legal text, no horizontal overflow, readable actions/errors, visible
keyboard focus. Form submit/recovery and keyboard reveal exercised. New dialogs,
list empty states and live Google popup appearance are not applicable to the
locally rendered completion form; real GIS popup acceptance remains below.

Foreign password-policy work (passwords/serializers/signup/reset/tests) and prior
STATUS/PRIMARY/Google Sheets evidence changes were preserved and excluded from
this task's commit. Local checks used that shared working tree; clean CI separately
validates the published source without foreign WIP. No dependencies were added.

## Deployment prerequisites / limits

See [Google Cloud and rollout setup](../../current/google-sign-in.md). Requires
accounts migration0012, matching frontend/backend client ID, rebuilt frontend,
effective proxy GIS/popup policy, and enabled existing auth cleanup scheduling.
No client secret is required for this GIS ID-token flow.

Actual Google Cloud client/real-account popup login is **not verified** by the
synthetic boundary tests. No production deployment was performed. Legal document
bodies remain the previously owner-approved placeholders; this change records
acknowledgements but does not supply approved legal content. Fill those bodies
before publishing the public consent URLs.

## Authorized Cloud setup / rollout preparation (2026-11-19)

Owner reopened Chrome Platforma Digital; live Cloud account/project verified:
platforma.digitalkz@gmail.com, platformacrm-integrations-dev (844826644933).
After explicit action-time confirmation, created Web application client
PlatformaCRM Server Sign-In:
`844826644933-l70iv9kalh1eausb7ujo9sj9dsljid40.apps.googleusercontent.com`.
Readback confirms the only JavaScript origin is `https://platformacrm.kz`, no
redirect URIs, agent option off. Existing Local Dev client preserved. Secret is
not needed by GIS ID-token login and was not copied into config or artifacts.
Screenshot: output/google-signin-client-created.jpg. Audience remains External /
Testing, one existing test user (owner). Branding name/support contact exist;
home/privacy/terms fields are blank. Public publication/verified legal text is not
claimed. No billing/trial or Google API scope expansion.

Server source-only stage ac9a8d71:3480/3480 hashes match. Preparatory snapshot
restored into disposable DB:167 tables; accounts0012 only pending, applied to copy;
166 pre-existing non-metadata tables/10923 rows have identical full row digests.
System check PASS, pending0, new flow table empty; disposable DB removed and absence
verified. Live service/config identities unchanged. Old release extras: RELEASE.json,
1118 built frontend files, .env symlink; no extra source overlays found. Evidence:
output/digital-deploy-20261109/rehearsal-receipt-ac9a8d71.json. This does not replace
the fresh paused-writer backup required before live mutation. Actual deployment
and real Google login still pending at this checkpoint; full CI not awaited.

## Server rollout and real Google boundary

Exact ac9a8d71 deployed and public CRM reopened 2026-11-19T13:05:32Z. Final
receipt: output/digital-deploy-20261109/final-receipt-ac9a8d71.json. Frozen-lock
build/i18n/types/app/widget PASS;3480 source/580 frontend hashes verified.
Fresh paused dump restored167 tables;164 nonmetadata tables/10134 rows unchanged
through accounts0012 and transactional access/auth smoke. These counts exclude
metadata and are not the same boundary as the earlier preparatory snapshot.
Backups: pgBackRest20261115-200004F_20261119-125648I, restic dadba5b7/b9a3039e;
server-local dump/recovery DB retained. After reopening, no stale DB restore is safe.

Five services use new root. First beat startup failed because umask made operations
directory0700; fixed that directory0755 and verified crm access.6 failed wrapper
starts/5 historical systemd restarts preserved; final70s stable window had0 additional
restarts and at least2 consumed restricted polls. Beat remains ycloud-events only.
Bounded Google-flow expiry service succeeded; hourly timer enabled. AI/Scribe/YCloud
and inline automation remain false. Env changed only Google audience; permissions,
stand gate and non-CRM Caddy blocks preserved. HTTPS gated login/ready/asset200,
asset hash matches; ungated401, anonymous clients401, missing-CSRF Google start403.

Real Chrome Platforma Digital: new Google button visible on server. Actual Google
popup requested only name/profile photo/email. Owner explicitly approved Continue;
real Google credential accepted and /google/complete displayed verified owner email
and new-business form. Existing user count0/Google identity0 before this test;
no silent account/business creation. Form prepared with test business and unselected
legal acknowledgements; awaiting explicit registration approval. Terms route shows
only heading; legal text readiness not claimed. Screenshot captured and inspected:
output/google-signin-signup-review.jpg. Popup screenshots failed (CDP timeout),
while AX reading and keyboard action succeeded; no browser protocol/native bypass.
Full authenticated CRM session and repeat-login/no-duplicate proof still pending.

## Signup entry closure (2026-11-19)

User authorized Google registration button on /signup, scenario checks and server
rollout. Source f43f2ba271149e69e2c98d4cc10eca9ffd7805af, exact tree
868a3c8cb9efc01cf20ae17ac58f4270387181b7, normal-pushed/read back from origin/main.
Eight scoped files; partial SignupPage staging preserves/excludes foreign password,
form simplification and CSS work. No backend/schema/config change. Reused official
GoogleSignInButton with signup_with text; login default unchanged; signup handles
new identity, explicit link, existing session and MFA with error/retry/submit guard.
Label option verified against https://developers.google.com/identity/gsi/web/reference/js-reference#text.

Command `.venv/Scripts/python.exe scripts/verify_google_oauth_browser.py
google-signup-entry-final-20261119`:36/36 PASS4.3m, desktop/mobile RU/KK/EN. Real
isolated CRM backend and signed RS256 fixture tokens; Google SDK/JWKS synthetic.
New owner/docs required/success, both entry paths, matching-email explicit link,
known identity/MFA, failed verification retry and script retry with retained inputs,
expiry/recovery, keyboard activation and no horizontal overflow covered. Runtime
stopped and fixture removed. Earlier preparation cancelled to separate signup MFA
fixtures before final run. Working-tree browser run coexisted with foreign form
WIP; not represented as an exact release visual snapshot. Changed Google handlers
unchanged through verification. Exact immutable tree independently passed frozen
install/i18n/types/app/widget build on server; source3480/frontend580 hashes verified.
No full CI awaited; automated push CI is not claimed green.

Frontend-only published2026-11-19T13:26:53Z (18:26:53 Asia/Qyzylorda). Backend remains
ac9a8d71. Caddy changed only CRM static root; env/service identities/restart counters,
DB and other sites unchanged. Previous static artifact and Caddy retained for
static-only rollback. Receipt: output/digital-deploy-20261109/static-receipt-f43f2ba2.json.
Postflight signup/login/ready/entryasset200 and exact hashes PASS. One deployment
postflight helper shadowed http module; fixed helper only, repeated postflight PASS.

Live Chrome Platforma Digital: official Google button present with signup_with;
Google personalized its displayed label for the signed-in owner. Actual keyboard
activation -> account selection -> verified /google/complete business/documents
form PASS. Existing approved Google access reused, no broader scope requested.
Production business/documents submission NOT performed. Screenshot gate: inspected
output/google-signup-server-desktop.jpg, google-signup-server-mobile.jpg and
google-signup-server-callback.jpg. Mobile390x844, scrollWidth375 <= innerWidth390;
button fits, clear labels, desktop/mobile geometry and reachable flow PASS. Viewport
reset. Local locale screenshots/keyboard/error-retention evidence supplement live
RU GIS evidence. New decoration/colors/assets N/A; reused official SDK and existing
tokens. Legal text readiness and earlier full production signup/repeat-login scope
remain separate; this verifies the new entry point and isolated end-to-end creation.

## Static Google entry correction (2026-11-19)

Owner requested generic buttons without remembered name/email/avatar and no passive
expiry alert on login/signup. Reused shared GoogleSignInButton and existing protected
nonce/API flow; backend, cookies/TTL policy, identity linking and MFA unchanged.
Official GIS medium setting disables personalized presentation per Google's linked
personalized-button guide. Expired idle preparation renews without replacing the
button with an alert/loading paragraph; input stays intact. Hidden-tab return checks
expiry. Renewal stops before credential verification; generation rejects stale
callbacks. Actual verified onboarding retains its expiry and retry behavior.

Source commits 4063c2125e5a662802fd8c0823288719a8854c69 and
2e423f3b8ec54faab3818396c136071d853b18f7, normal-pushed/read back from origin/main.
First focused run 44/44 PASS. Live inspection found fixed-width overflow when the
window narrowed; added ResizeObserver redraw without a new auth attempt and reran
affected suite: `.venv/Scripts/python.exe scripts/verify_google_oauth_browser.py
google-static-button-final-20261119`, 48/48 PASS in 3.1m, desktop/mobile RU/KK/EN.
New cases cover idle renewal retaining input, slow credential verification without
rotation, and resize preserving the attempt then successful callback. Existing new
owner, explicit link, known identity/MFA, expiry and script/verification retry pass.
Google SDK/JWKS and accelerated expiry are synthetic; backend is real and isolated.
Both owned test runtimes stopped and fixtures deleted. Local screenshots inspected;
local working-tree form/CSS WIP is not presented as exact deployed visual evidence.

Deployed frontend is intentionally f43f2ba2 plus ONLY the two Google runtime/type
paths from the task commits. Other published form/CSS changes and dirty password
work are excluded. Exact artifact tree f7613883a30bbd0739fb15674aba524eb5b0212c;
source binding differs from committed blobs only in CRLF/LF, verified after newline
normalization. Immutable tree/source hashes remain recorded. Frozen npm install,
i18n/types/app/widget build PASS;3480 source files and580 build files verified.
Bundle budget PASS on manifest-listed new assets: shell356.6kB <400kB. Existing
RU/KK dictionaries603.1/604.8kB warnings retained. Initial post-retention bundle check
included legacy cached assets and failed the single-shell assertion; rerun against
the complete current manifest assets passed, no gate or production asset deletion.

Final frontend switch 2026-11-19T14:19:40Z. Receipt:
output/google-static-release-final-20261119/static-receipt.json. Backend ac9a8d71,
service identities/restart counters, env, DB/migrations and other Caddy sites unchanged.
Previous static artifacts/Caddy retained for static-only rollback. HTTPS login,
signup, ready and exact entry asset hashes PASS. CI44542486686 in_progress at readback;
full CI not awaited by owner instruction. Earlier4063 run44541061154 also in_progress
when inspected, not claimed green.

Actual Chrome server acceptance: generic Google labels on login/signup despite
remembered Google accounts; login keyboard Enter opens account chooser, closing it
leaves generic button. Final signup after desktop-to390px resize opens chooser too.
No account chosen, real registration, new consent grant or account mutation performed.
Signup button267px and login332px fit mobile forms; resized back to desktop and
inspected. Temporary viewport reset; owned popups/signup tab closed, login retained.
Screenshots saved AND visually inspected under output/google-static-release-final-20261119:
login-desktop.jpg, login-mobile.jpg, signup-desktop.jpg, signup-mobile.jpg.

Scoped UI delivery gate: PASS geometry/no overflow, real actions, keyboard, retained
input, loading/error/retry and responsive/localized checks. Official Google branding
and its intrinsic medium control retained to meet the no-personalization request;
no custom colors/assets/motion or adjacent layout introduced. Provider-internal
contrast/target dimensions not restyled. Purpose/liveliness: existing green form
identity and hierarchy preserved; no new decorative technique. Full production
registration/repeat-login remains outside this correction's live acceptance; isolated
end-to-end coverage is explicitly distinguished above.

## Stand access expiry correction, 2026-11-19

Reopened after user screenshot: generic button showed CRM session-ended text.
Actual live retry returned GET /api/auth/csrf/401 with code STAND_ACCESS_REQUIRED,
not a Google nonce or JWT failure. Re-entering the approved stand password in a
separate tab then retrying restored the original button with form input retained.
Screenshot inspected: output/google-stand-recovery-final-20261119/live-gate-recovered.jpg.

A dedicated recovery notice passed56 isolated browser cases and local types/i18n,
but user explicitly rejected that approach and requested removal of the extra
CRM stand password. Those task-owned code/test changes were reverted unpublished.
Only platformacrm.kz gate route/forward_auth removed at2026-11-19T15:22:30Z.
Caddy validate/reload PASS; other site blocks and CRM service identities unchanged.
Anonymous without stand cookie: login/signup/ready/csrf/google-start200; clients401,
private media404. No source/env/schema change or user/business creation. One
short-lived anonymous Google preparation flow created, no external provider send.
Private backup and exact before/after hashes: output/digital-deploy-20261109/
crm-stand-removal-receipt-20261119.json. Future app rollback must keep gate removed.

Integrated forms candidate db270018: immutable frontend build/types and backend71
PASS; CI44544189065 completed success on inspection (not awaited). Exact-artifact
Google+legal browser verification and coordinated rollout then completed below.

Exact frontend integrated acceptance:59PASS/1expectedskip (desktop-only fit
matrix omitted in mobile),3.3m, output/auth-integrated-db270018/browser.log.
All580 downloaded assets matched immutable rollout manifest; external Google
SDK/JWKS boundary synthetic, backend disposable local runtime (includes unrelated
password-policy WIP), exact backend separately covered by unchanged71 PostgreSQL
PASS on release source. New owner/explicit linking/MFA, idle renewal, error retry,
consent payload and document navigation covered in RU/KK/EN desktop/mobile.
Desktop1366x618 compact signup and mobile idle signup screenshots visually
inspected. Runner processes stopped and fixtures.json removed. First exact-artifact
run interrupted by user steering after8PASS; replacement completed.

Integrated rollout completed db270018 at16:24:21UTC. Source3480/frontend580 hashes
PASS; live service roots, restart stability, queues/polls, cleanup, anonymous form
access and protected401 PASS. Snapshot restored168tables with equal digests;
transactional smoke unchanged DB digest; env byte-identical, no migrations.
Maintenance16:11:05–16:24:21 included an inter-phase orchestration delay. Receipt
output/digital-deploy-20261109/final-receipt-integrated-db270018.json.
Live forgot/reset desktop/mobile and expired/active MFA screenshots inspected;
forgot invalid email browser-blocked; reset empty eye toggles; ordinary saved
credentials reach expected MFA. No password reset, real signup or binding.
First actual Google credential callback failed google_flow_invalid, second reached
expected existing-account explicit-link screen. Multiple starts consume sharedflow;
multi-tab regression opened; its correction is recorded below.

User requested UI-chat reconciliation and vertical loading shift: actual UI chat
messages read; published approved halves/stripe/MFA/compactsignup/consent/280px/
shadow-free changes all included in db270018. Delayed SDK geometry test reproduced
6px card movement. Minimal reserved44px slot in a932b58a; exact artifact tree
f69bbbd3=db270018+component only.12/12 RU/KK/EN desktop/mobile layout PASS19.1s,
build/types/i18n/bundle PASS; screenshots inspected. Source commit normal-pushed,
CI44567270121 in_progress at inspection. Static rollout completed at16:33:26UTC; receipt static-slot-receipt-a932b58a.json.
Live delayed-SDK12PASS and real-provider4PASS; settled screenshots inspected.

Multi-tab correction cba360ca normal-pushed main (readback match). Exact backend
overlay7b5bd5e6:75 PostgreSQL PASS, system0, no drift, test DBs removed; unchanged
JWT/nonce/CSRF/MFA/replay guards. Exact frontend baseline61PASS/1expectedskip,
13 focused auth/CSRF Node tests PASS; layout fixture updated for flow_id,12PASS.
Logs output/auth-multitab-7b5bd5e6/. Browser uses signed synthetic Google credentials
and disposable local backend; local password-policy WIP boundary remains explicit.
CI44570250941 observed in_progress, not awaited. Google button design2032202e was
held because large allows personalization; owner-approved followupa0dfb128 restores
medium while retaining pill/centering/equal gaps. Final combined artifact and focused
frontend acceptance subsequently completed as recorded below.

Final combined artifact64d29158 = a0dfb128 + three auth implementation blobs;
runtime matches published cba360ca exactly (only two E2E source files differ).
Immutable build/types/i18n/app/widget/bundle PASS;580 assets hash verified, archive
SHA256004e184c4cbd4c144982438c39fb206d445e3ccce14716d61cf9dc135e1e4596.
Final focused browser23PASS/1expectedskip (desktop-only fit skipped on mobile),
layout12PASS; desktop RU signup/mobile KK login geometry screenshots inspected.
Logs output/auth-multitab-final/; runner processes stopped, private fixture removed.
No duplicate whole CI;75 exact backend reused by all backend source hashes.
Owner-design chat approved common rollout, medium/pill keeps static identity;
backup timers/archive disabled by separate owner decision remain unchanged.

Final server rollout opened16:56:30UTC, maintenance~95s. Receipt
output/digital-deploy-20261109/final-receipt-google-cba360ca.json:3482 source/580assets
verified; five runtime service roots match final64d29158, zero added restarts,
cleanup and restricted beat polls PASS.168 restored-table digests equal; transactional
access smoke did not alter working data; temporary restore DB removed, oneoff dump
retained. No migrations/env edits, no-gate preserved; protected clients401, public
forms/CSRF/ready200. AI/number flags remain off. Live modern2+legacy1 flows independently
active/unverified; no identity data or provider calls in that API check.
Public real-GIS server browser4PASS desktop/mobile, no alert/loading/overflow;
settled signup desktop/login mobile screenshots captured and visually inspected
in output/auth-multitab-final/live-{signup-desktop,login-mobile}.png. This proves
entry rendering/preparation, not completion of a real signed-in Google round trip.

Actual signed-in Google post-deploy attempt remained at accounts.google.com account
selection with Loading; callback did not reach CRM. No consent/error displayed,
no account/link creation. Owned hung popup closed; repeated unchanged attempts
stopped. Thus real post-deploy credential roundtrip remains UNVERIFIED despite
isolated signed-token flow acceptance. Public UI/keyboard chooser acceptance passed.

Additional first-paint gate reproduced real GIS transient44→64→44 slot height,
card height20px and y10px shift with fonts already loaded. Earlier delayed32pxmock
and steady-state checks did not cover this; their PASS is not a first-paint PASS.
002d8f2b fixes outer/mount height44px (not minimum), preserving overflow, provider
medium/pill and focus. Enhanced64pxboot regression FAIL on priorartifact,12PASS
on fixed11c15d12. RealGIS first-load/reload desktop/mobile4tests/8navigations PASS:
y0px,height0px; settled screenshots inspected. Types/i18n/build/bundle PASS,580
assets verified. Logs output/auth-fixed-slot-final/. Commit normal-pushed/readback,
CI44573722626 in_progress on inspection; static-only rollout receipt pending.

## Local large button and inner bootstrap, 2026-11-20

Owner resumed the unfinished inner-button fix and requested `large` on both
entry forms. Local-only boundary: no push, CI or deployment. Starting branch
codex/ui-testing-toolkit, HEAD0adbbce644d042ee9930522db2273d341a232857. Retained
the incoming render-observer patch rather than rewriting authentication.

The44px reserved slot stays fixed. The provider mount is invisible and inert
while its temporary content exceeds the slot or its control lacks dimensions.
Resize/mutation observers reveal the settled control without a fixed reveal
delay; a15s render timeout exposes the existing translated error/retry. Observers
and timeout are disposed on redraw/unmount. Official GIS large renders40px in
the tested browser; its provider-owned appearance/focus remains intact. Large
can personalize returning-user information, unlike medium; this follows the
latest explicit size request and is not a guarantee of generic text.

Commands/results:
- `.venv/Scripts/python.exe output/build-google-large.py`: PASS; existing runner
  safe environment, npm build (i18n/types/app/widget) and check-bundle. Reused
  installed dependencies, no lock/dependency edits.7654 i18n keys; shell budget
  PASS. Existing RU/KK chunks above500kB remain warnings. Local dirty checkout
  includes unrelated password-policy work; that work is not owned by this task.
- `node frontend/node_modules/@playwright/test/cli.js test --config
  output/google-large-20261120/playwright.config.ts --max-failures=1`:28PASS.
  Sixteen synthetic geometry/error cases plus12 real GIS cases (24 first-load/
  reload navigations), desktop1366x768/mobile390x844, RU/KK/EN on both forms.
  All measured cardY/cardHeight/visibleButtonY changes0px, settled content40px.
  Real GIS loaded from Google; all CRM HTML/assets came from the local build and
  all CRM API responses were synthetic. No deployed assets/API mutated or used
  for acceptance. Fresh browser profiles had no returning-user personalization.
  Enter opened the genuine Google chooser for both forms on desktop/mobile;
  popup closed without sign-in/consent/account creation. No pageerror events.

Visual inspection: real-GIS RU desktop login/signup, RU mobile login, KK mobile
signup and EN desktop login first/reload screenshots under
`output/google-large-20261120/results/real-gis-*`. Button centered, visible focus,
readable text/logo, equal reserved slot, no clipping/overflow; existing form
composition preserved. Delay/error/retry tests retain email and recover the
button after unfinished rendering. Source/test diff hygiene PASS.

Anti Slop applicable gate: geometry/meaning/states/keyboard/responsive PASS for
the changed button, backed by these tests and inspected screenshots. Existing
palette, typography and pill styling reused; ENERGY1/RHYTHM1/MOTION1 unchanged.
No new copy/assets/decorative blocks, no new animation. Entity empty states,
dialogs and changes to themes are N/A to this provider button. GIS owns40px
control height per requested large; enclosing reservation remains44px. Full
product audit, full CI, working-DB checks and deployed verification are outside
this frontend-only local scope. Isolated OAuth regression is recorded below.

- `.venv/Scripts/python.exe scripts/verify_google_oauth_browser.py
  google-large-oauth-20261120`:50/50PASS (3.3m), exit0. Canonical checkout Vite
  plus disposable Django runtime (ports53387/53386), synthetic signed provider
  credentials, no live account changes. RU/KK/EN new-owner/signup/linking, existing
  identities/MFA, independent tabs/legacy flow, expiry, input retention, script
  failure/retry, slow verification and resize with restored focus all pass.
  Logs: output/google-large-oauth-20261120/browser.log; orchestration:
  output/google-large-20261120/oauth-runner.log. Runner stopped owned processes
  and removed its private fixtures. Source hashes retained in
  output/google-large-20261120/source-hashes.json.

Final: local requested scope complete. Source preserved uncommitted at starting
HEAD; no push/CI/deployment by owner boundary. No new full backend/schema gate
(no backend changes), no dependency reinstall (unchanged inputs). No roadmap or
README changes needed: local rendering fix changes no product scope/setup.
Google sign-in contract and existing checkpoint/status updated; historical server
receipts preserved. Actual deployed signed-in acceptance remains unverified and
is not replaced by the fresh-profile GIS or isolated signed-token checks.

## Ordinary local dev activation, 2026-11-20

Owner reported absent Google buttons on ordinary5173 dev. Confirmed both pages
hide the component without VITE_GOOGLE_CLIENT_ID; previous verification supplied
its own build environment, while ordinary local env lacked sign-in settings.
Existing GOOGLE_INTEGRATION_CLIENT_ID is the previously configured Local Dev
client (authorized origin127.0.0.1:5173; google-sheets evidence19Nov).
Owner explicitly approved configuring it and applying only accounts0012 to local
PostgreSQL127.0.0.1:55432/platformacrm. Plan contained exactly that one forward
migration. pg_dump custom backup and pg_restore list succeeded (not restore proof).
Applied accounts0012, schema delta exactly accounts_googleauthflow, no removed
tables. No unrelated migration, seed, real sign-in or Google grant performed.

Existing public client ID saved as GOOGLE_OAUTH_CLIENT_IDS in ignored root.env
and VITE_GOOGLE_CLIENT_ID in ignored frontend/.env.local; no secret copied into
frontend. Owned backend/frontend process identity verified against receipt and
creation time, then restarted. Other services reused. Both served Vite page
modules now contain a nonempty Google client; health/login200, CSRF200 and actual
local Google-start POST200 with nonce/flow selector and600s expiry. No tokens
logged. manage.py check PASS; migrate accounts0012 --plan now empty.

Receipt/backup: output/local-google-20261120/receipt.json and before-google-flow.dump.
Launcher receipt: output/local-dev/processes.json (backend4160/frontend3428).
Chrome extension remains unavailable: current ordinary-dev visual appearance
and actual Google account sign-in not reverified. User can reload login/signup.
Unrelated pending bots0015/payments0002–0003/scheduling0015 remain untouched.
No source/runtime logic change, full build/CI not repeated for ignored config.

## Readiness and live rollout, 2026-11-21

Owner authorized completion and deployment of the local large/readiness change,
without new accounts. Real Chrome exposed the zero-size-helper-iframe selection
bug; exact-artifact checks exposed late provider expansion after first readiness.
Both fixed with semantic positive-size selection and continued observation.
Frontend-only release20261121-google-ready-v2 is active; local/server databases
remain0 users/0 businesses. Current checks, failed attempts, rollback and scope
limits are in [the checkpoint](../task-state/PRIMARY-SESSION.md#google-entry-layout-20261119-authorized-completion21nov).
Earlier local-only/deployed-medium statements describe their historical snapshots.
