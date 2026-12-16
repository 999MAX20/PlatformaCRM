## Windows local-dev launcher

Диагностика задержек CRM: `scripts/benchmark_crm.py --diagnostic` с теми же
обязательными `--dump`, `--output`, `--dataset` профилирует реальные read endpoints
на одноразовом PostgreSQL fixture, пишет SQL count/time, cProfile и EXPLAIN.
Обычный режим повторяет HTTP-ступени и подтверждает проходящие уровни180с;
изменения исходников во время теста отражаются в `source_drift`.
[Причины задержек, исправления и результаты](evidence/performance-20261106.md).

Локальный PostgreSQL и перенос SQLite: `.venv/Scripts/python.exe -m unittest
scripts.tests.test_local_postgres scripts.tests.test_dev_local -q` проверяет
границы локального профиля и нормализацию/контроль значений. Реальный перенос
требует отдельной разрешённой операции с backup и полной field-level сверкой;
unit tests не заменяют её. `scripts/benchmark_crm.py` запускает authenticated HTTP
нагрузку только на одноразовых `crm_bench_small`/`crm_bench_large` с отдельными
процессами/очередями. [Методика, команды и результаты](evidence/postgres-load-20261106.md).

`.venv/Scripts/python.exe scripts/tests/test_dev_local.py -v` checks foreign-port
rejection, source ancestry, PID reuse, sibling roots, bounded readiness, exited
children and concurrent launcher locking without app/database mutations.
Live `./dev.ps1` exercises the configured working runtime; it starts services,
never migrates/seeds. Exit2 lists pending migrations before launching services or
probing their readiness. Already running processes are left untouched. A frontend
build or full application suite is not required for launcher-only changes.

## Import workspace browser acceptance

`.venv/Scripts/python.exe scripts/verify_import_workspace.py` runs only the import
wizard and its affected consumers in an isolated DB with dedicated ports, synthetic
fixtures, local file scanner and eager jobs. `--grep 'explicit overwrite'` narrows
the scenario. `--grep 'new chooser|failed new upload'` checks file picker activation,
cancel, XLSX selection, append and upload retry in RU/KK/EN using the synthetic
`frontend/e2e/fixtures/import-clients.xlsx` fixture. It does not migrate the working database or certify live queue/provider
readiness. Full original XLSX regression: `--grep 'complete original Excel'` checks all20 persisted
clients, mapping/preview/confirm/list/card and duplicate protection. The standard
runner retains its eager/fake-scanner boundary; real Redis/Celery/ClamAV evidence
is recorded in [the full Excel check](evidence/import-upload-alert-20261106.md#полный-перенос-исходного-excel--06112026).
Unit presentation checks: from `frontend`,
`node --test scripts/tests/import-workspace-errors.test.mjs`.
Backend boundaries, PostgreSQL races and exact completion commands are recorded in
[IMPORT-WORKSPACE evidence](evidence/import-workspace-20261104.md).

Archive helper regression (C04): run `python3 scripts/tests/test_clean_archive.py -v`
in Linux/WSL with Bash, rsync and Python3. From Windows use
`wsl.exe --exec python3 /mnt/c/Users/user/Desktop/PlatformaCRM/scripts/tests/test_clean_archive.py -v`.
It executes the real helper only in disposable synthetic trees, validates ZIP CRC,
exact manifest/content, private-path exclusions, links, failure cleanup and names.
Do not run the helper on the actual checkout merely to test archive safety.
[Evidence](evidence/remediation-c04-20261104.md).

# PlatformaCRM Testing Guide

For isolated shared-component development, RU/KK/EN accessibility/interaction
checks and guarded visual publishing, see [UI testing toolkit](ui-testing-toolkit.md).
This local catalogue does not replace authenticated CRM E2E certification.

## Verification Selection And Evidence

### Medical browser fixtures

`medical-*.spec.ts` suites use dedicated disposable databases and are excluded
from the generic `playwright.config.ts` fixture. Run them inside `isolated_runtime`:
`playwright.medical.config.ts` owns patient/representative administration;
`playwright.clinical.config.ts` owns clinical, tooth and participation scenarios.
For participation/proposal tests set `E2E_PARTICIPATION=1` and `E2E_PROPOSAL=1`
in that isolated runtime's environment before invoking Playwright. These switches
create synthetic staff and branch grants only in the guarded medical fixture;
they are not product settings. Keep the runtime-generated ports, API/base URLs,
database and Python path together. Never run fixture setup on a working database.
Exact scoped checks and visual evidence are recorded in
[DENTAL-MCS-20261122](task-state/DENTAL-MCS-20261122.md).

`medical-rollout.spec.ts` additionally requires `E2E_MEDICAL_ROLLOUT=1`,
`E2E_MEDICAL_TEMPLATES=1`, `E2E_MEDICAL_ROLES=1` and
`DENTAL_MEDICAL_RELEASE_ENABLED=True` in that disposable runtime. It exercises
the actual v1→v2 service and existing settings entry for a clinician, an owner
without clinical access, and another industry at desktop/mobile widths. The
production release flag is never enabled by the test outside its isolated env.

### Platform administrative acceptance (scoped stage6)

Run the existing ADMIN01–04 and ADMIN05 foundation browser scenarios together:

```powershell
.venv/Scripts/python.exe scripts/verify_platform_admin_acceptance.py
```

The runner reuses literal fixtures from the five standalone runners without executing
their entry points, uses isolated_runtime, dedicated ports and disposable SQLite.
Recovery mail is captured locally; the card adapter is an isolated fake. It covers
desktop/mobile, RU/KK/EN and support → business → action → history navigation.
For diagnosis only, `--grep 'details save'` narrows the browser cases with fresh data.
Backend/concurrency proof still requires the affected PostgreSQL suites; browser
PASS cannot close deferred commercial policy, live provider or working-migration
criteria. Commands/results for the accepted slice are in
[PLATFORM-ADMIN-ACCEPTANCE-20261016](task-state/PRIMARY-SESSION.md).

### Gate selection

This guide owns command selection and test-environment safety for `AGENTS.md`,
the task template and verification skills. Choose required checks before coding;
do not lower the agreed acceptance criteria after a failure.

| Change / checkpoint | Required evidence |
| --- | --- |
| Docs/instructions only | Working-tree/index diff hygiene; committed-range hygiene when a range exists; changed links/anchors, command examples and instruction consistency; explicitly inspect new/untracked files |
| Focused backend iteration | Smallest reproducer/regression check in an isolated environment |
| Backend phase close | Django check and migration drift, affected/dependent test suites; happy path, role denial and tenant isolation for CRM lifecycle changes |
| Integration / AI | Backend gate plus applicable auth, idempotency/replay, retry/recovery, no-data/approval and secret-masking checks; no live provider calls |
| Frontend / reachable mixed flow | Build and affected UI/API flow evidence; targeted browser checks for business-critical behavior; backend gate when contracts change |
| Intentional migrations | Drift check, clean isolated migration and applicable compatibility/data-migration proof; never apply to a working database implicitly |
| Release-candidate integration | `full` on the exact candidate/base, plus any additional acceptance-specific browser/contract suites |
| Live-provider / deployed acceptance | Explicitly authorized target-environment, recovery and rollback checks; local eager/mock PASS is not live readiness |

For each check record command, exit/result, coverage, environment and commit or
identified dirty snapshot (base/HEAD and the affected tracked/untracked content).
Record failed/skipped checks and their acceptance impact. An unchanged branch
name is not proof that the files stayed unchanged. Relevant later code,
dependency, config or fixture changes require rechecking affected evidence.
Historical closures at their named commits remain historical facts.

An unresolved required gate blocks the corresponding acceptance claim. Call a
failure baseline only with evidence; fix in-scope regressions and do not silently
expand into unrelated repairs. Two equivalent failed attempts without changed
inputs require a revised hypothesis before another blind rerun.

For docs-only tasks, use `git diff --check` and `git diff --cached --check`,
plus `git diff --check <base>...HEAD` only when an actual task range exists.
Check local targets/anchors and inspect executable examples against the current
CLI/helper implementation. Diff hygiene does not inspect untracked files and
does not prove instruction behavior. For a changed skill, also validate its
frontmatter/references and reason through relevant decision scenarios.

Use only the canonical source folder named in AGENTS.md. Each task follows the
user-authorized scope and preserves unrelated edits; writer assignment and cross-task
approval are not required. Isolate test databases, loopback ports and worker queues,
not source edits.
Never use an existing merchant
database, real credentials or someone else's server as a convenient test fixture.

### Proportional verification — owner decision 2026-10-02

Choose checks by behavior, blast radius and failure impact, not file count. Before
implementation record a short plan: changed behavior, risk, focused checks and
completion checks. These are verification levels, not extra approval phases.

- Docs/rules: diff hygiene, links, examples and consistency only; no app installs,
  builds, database or browser suites just for Markdown.
- Local visual/copy change: inspect existing tokens, typography, spacing, sizes
  and layout; verify the affected component/page at relevant viewport/locale and
  keyboard states. Do not audit/redesign unrelated pages or create E2E tests that
  merely mirror CSS. Run frontend build/types once at completion where required.
- Functional frontend: targeted component/interaction tests and the changed
  reachable flow, including applicable loading/error/empty/recovery states.
  Use targeted browser tests for critical flows, not the whole E2E suite.
- Backend: after each coherent service/API/state transition, run focused automated
  tests before building dependent behavior. Never defer backend validation until
  the entire backend or a large phase is written. At completion run affected and
  dependent suites plus required system/schema/migration checks in isolation.
  Prove happy path and invalid input; where applicable prove role denial, tenant
  isolation, lifecycle invariants, transaction rollback, money/stock correctness,
  concurrency, idempotency, retries and recovery. UI screenshots do not prove these.
- Shared tokens/components/contracts: inspect callers and test representative
  affected consumers. Broaden only for demonstrated shared impact; auth, permissions,
  payments, migrations and shared infrastructure are high risk even in a one-line diff.
- Full-project/E2E gates: release candidates, explicitly authorized comprehensive
  certification, or a documented cross-cutting risk needing that scope. A routine
  task completion, commit, push or context restoration alone is not that reason.

Reuse PASS only while relevant code, dependencies, configuration and fixtures are
unchanged. Run affected checks again after relevant fixes; do not repeat unaffected
suites. Do not reinstall dependencies locally if the validated environment and lock
inputs are unchanged; retain deterministic installation in clean CI. Prefer concise
success summaries and bounded failure logs. Read the selected checkpoint and relevant
contracts, not entire historical records. Keep required failures visible; these rules
do not waive existing release acceptance or retroactively turn a failed gate green.

Commands must name the intended mode explicitly. The runner currently defaults to
`full`; that default is not a task requirement. `backend` without targets runs all
backend tests: select actual affected test labels. Inspect command composition before
running it; frontend/browser modes currently also install dependencies and perform
Django checks. Use the documented isolated focused path for narrow iterations.

### Local acceptance during dental implementation — owner decision 2026-11-23

The dental goal uses local acceptance. `ci.yml` and `stand-access.yml` now have
manual `workflow_dispatch` triggers; automatic push/PR verification is disabled.
`release-validation.yml` remains manual. Do not trigger, poll or wait for CI for
this goal. Report CI as not checked/not run, never as PASS. Existing known failures
remain unresolved until fixed. This policy does not authorize changing deployment,
backup or monitoring workflows, and does not waive publication diff/secret review.

- Complete one reachable user scenario across domain, API and UI before moving to
  the next independent scenario. Focused backend checks after coherent operations
  remain required; a model, endpoint or passing test alone does not close a stage.
- Inspect the complete affected screen and user path early, using approved design
  and existing components. Do not defer usability to final cosmetic work.
- Reuse task-owned isolated runtimes and validated dependencies when compatible.
  Reset scenario data between runs; do not share mutable databases between parallel
  checks. Recreate or migrate the isolated environment when schema/configuration or
  dependencies require it. Keep clean migration/data-preservation checks where
  applicable; `keepdb` does not replace them or prove isolation by itself.
- Reuse established fixture, authentication, error-injection and locator helpers.
  Confirm test selection/setup and one representative browser path before expanding
  a new suite. A representative PASS does not replace the remaining required checks.
- Test business rules primarily at service/API level. At UI completion cover the
  changed desktop/mobile flow, applicable locales, recovery, retained input and
  access denial; capture and inspect affected screenshots. Do not repeat every
  backend negative across every locale/viewport unless behavior differs there.
- Run the final frontend build/types after the coherent UI change. After a fix,
  rerun affected checks; reuse unchanged evidence. Run full-project acceptance on
  the final candidate or for demonstrated cross-cutting risk, not per small edit.
- Use process completion waits and bounded diagnostics instead of repeated log
  polling. Continue independent work within the same scenario while checks run,
  without competing for database, port or host resources.

The risk matrix above still applies: authorization, tenant isolation, revocation,
invalid links, stale versions, rollback and idempotency remain mandatory where
relevant; money/booking uniqueness requires appropriate concurrency proof.
Real signatures/provider flows and final release acceptance cannot be replaced
by mocks or scoped local PASS. Keep commands, inputs, results and rerun triggers
in the existing checkpoint; do not introduce a second backlog or per-command ledger.

## Server stand release evidence

Use [the release manifest](../../scripts/release_gate_manifest.json) to review
required local and operator groups. Keep the exact candidate artifact, source
hashes and per-attempt evidence together. A full test retry has its own result.
An isolated retry of individual IDs never changes the result of the original run.

```powershell
$crmPython = '.\.venv\Scripts\python.exe'
& $crmPython scripts/test_inventory.py --output output/release-inventory --browser
& $crmPython scripts/codex_verify.py --mode full --base-ref <candidate-base> `
  --release-output output/release-run-unique `
  --postgres-bin 'C:/Program Files/PostgreSQL/17/bin'
& $crmPython scripts/test_inventory.py --output output/release-inventory-with-outcomes `
  --browser --release-run output/release-run-unique
```

Use the actual candidate base ancestor and a new release output directory.
Full mode checks lock installability and dependency advisories before the
long Django suite. The release receipt collector still executes all planned
stages and records their outcomes for reconciliation.
The deterministic install runs in the receipt directory. Runtime checks use
the canonical checkout's installed frontend after validating its package metadata
against the lock. The optional catalogue browser
discovery uses Playwright `--list` without starting fixture services or executing
scenarios. Listed cases have `NOT_RUN_IN_DISCOVERY` status. Historical artifacts
are read from their existing `output` directories.
Missing sources and incomplete reports require review. The catalogue is a generated
snapshot. Keep its JSON with the candidate evidence and regenerate on input changes.

Repeat `--release-run` to retain multiple attempts with their original stage
outcomes, per-ID evidence and PostgreSQL reconciliation. The catalogue links
Django results by exact ID. Compare discovery inputs with the finished run's
inputs and environment before using group statuses for acceptance. If the run
has only `attempts.json` and logs, the catalogue records interim observations
with every group marked OPEN. The PostgreSQL attempt is written before the
owned cluster starts and updated after cleanup. Older directories with a
PostgreSQL selection and a log supply observable IDs for the catalogue.

`--release-output` preserves logs, exit codes, wall time, input hashes and the
required groups in `release-result.json`. Input hashes include the Python
requirement declarations and lock files. A stage's `wall_seconds` measures
the whole command. The Django summary's `duration_seconds` measures the suite.
Every SQLite PostgreSQL-only skip
must match its exact PostgreSQL ID. A failing or missing command, incomplete ID
report, teardown error, or changed input leaves the relevant group open. Other
SQLite skips require review. Keep predeploy, database rehearsal, staged artifact
and postdeploy evidence linked to that same candidate and target. The local exit
code covers the local groups. Operator groups retain an explicit OPEN result
until their authorized commands and evidence have been reconciled. To reconcile
without another full test run, pass the original `release-result.json` to
`python scripts/release_gate.py <release-result.json> --operator-receipts <operator.json> --output <new-result.json>`.
This uses the group definitions captured by the original attempt, including
the embedded manifest on new receipts. Keep the source result with the
reconciled copy so its recorded stage requirements remain available.
The receipt bundle identifies `input_sha256`, `archive`, `artifact_sha256`
and `groups` keyed by manifest group. Each group records `status`, `exit_code`,
`command`, `environment`, `coverage`, `log`, `log_sha256` and
`artifact_sha256`. Archive and log paths are relative to the receipt. Store the
evidence locally and review coverage before attesting an operator PASS.

The PostgreSQL receipt records initialization, start, stop and emergency stop
commands with their exit codes and wall times. The per-skip `observed_postgres_passes`
list preserves PostgreSQL test outcomes even when inputs drift. The `proven` list
requires a complete SQLite report, unchanged release inputs and clean teardown.

### Playwright entry points

The base browser stage selects mobile owner and manager smoke in `smoke.spec.ts`.
The server-stand release collector adds two desktop session-recovery cases from
`session-persistence.spec.ts` to that selection. Use the release receipt for the
executed IDs and the browser catalogue for discovery across configurations.

From `frontend`, use `npm exec -- playwright test --config=playwright.logout.config.ts`
inside the disposable runner to check the three sign-out specs. Use
`npm exec -- playwright test --config=playwright.action-colors.config.ts` for semantic colors
and focus on desktop and mobile. `npm run test:action-colors:browser` selects
the color matrix alone. The import specs run through
`scripts/verify_import_workspace.py` with its own fixture.

### Acceptance for new pages and shared components

Start with the page's primary task and allowed roles. Confirm one successful
user path from entry to saved result, including reload where persistence
matters. Prove denied reads or writes against the API. Verify the visible
controls for representative allowed and denied roles.

Exercise loading, populated, empty and error states where the page reads data.
Exercise pending submission, validation, retained input and the permitted
recovery action where it writes. Use the existing browser fixtures and actual
React rendering for keyboard access, focus, readable translated labels and
overflow at the relevant viewport sizes. Review captured screenshots and record
applicable RU/KK/EN results. Mark inapplicable states with the reason.
Test shared behavior in one representative consumer and add a second only when
that consumer changes the contract. Use backend tests for authorization and
state transitions. Reserve browser checks for behavior visible to the user.

`waitlist-page.spec.ts` runs with the standard disposable browser fixture.
`medical-head-review-page.spec.ts` uses `playwright.head-review.config.ts` with
`E2E_MEDICAL_FILES=1` and `E2E_MEDICAL_TEMPLATES=1` in the isolated runtime.

## Answered Inbox handoff recovery

Run the scoped reachable flow with existing dependencies:

```powershell
.\.venv\Scripts\python.exe scripts\verify_handoff_recovery.py
```

The runner uses a disposable database/ports and starts its own backend/frontend.
The browser covers ordinary handoff, failed/successful staff delivery, deadline,
RU/KK/EN, manual-stop error/retry and the periodic task without an outbound message.
Provider success and elapsed time are injected only in guarded isolated fixtures;
this is not live messenger delivery. Domain regressions live in
`apps.bots.tests_handoff_recovery`; concurrency requires PostgreSQL. No install or
working migration is part of this command. Build/types and affected backend gates
remain separate under the verification matrix.

## Deterministic Local Quality Gate

For release-candidate integration, the cross-platform full gate is shown below.
For ordinary tasks, choose the matrix row and an explicit scoped mode or the
documented isolated focused path; do not copy this full command by default:

```powershell
.\.venv\Scripts\python.exe scripts\codex_verify.py --mode full --base-ref <task-base-sha>
```

```bash
.venv/bin/python scripts/codex_verify.py --mode full --base-ref <task-base-sha>
```

`full` runs, in fail-fast order:

1. Python and frontend lock validation plus working-tree, index and committed-range Git diff hygiene;
2. Django migration drift and system checks;
3. the full Django test suite;
4. `npm ci`, actual Vite env-file isolation, i18n/type checking, production
   builds and the bundle budget;
5. the focused Playwright mobile owner/manager CRM smoke;
6. hashed Python lock installability, `pip-audit`, and npm moderate-severity audit;
7. final diff hygiene.

It creates a unique temporary SQLite database for every invocation, allocates
dedicated loopback ports for browser runs, refuses to reuse existing servers,
and removes the database in a `finally`-equivalent context on pass or failure.
It never writes ordinary `db.sqlite3`, even when `DATABASE_URL` is inherited.
Public and private test uploads also stay under that invocation's temporary
directory; neither local `media/` nor inherited media-root paths are used.

The gate passes through only the minimum OS process environment. It explicitly
selects the Python runtime and deterministic seed identities, uses
in-memory/eager workers and the locmem email backend, and clears known AI,
provider, cloud-storage, SMTP and monitoring credentials. Values from a
developer shell or `.env` cannot opt the quality gate into live services.
Every tracked `VITE_*` runtime variable is set in the process environment, so
Vite's process-over-file precedence prevents ignored `frontend/.env*` files
from enabling telemetry, OAuth clients or CRM flags. A gate regression uses
Vite's own `loadEnv` against a controlled unsafe `.env` fixture.

Every invocation requires an explicit fetched task or PR base:

```powershell
.\.venv\Scripts\python.exe scripts\codex_verify.py --mode static --base-ref <task-base-sha>
```

The base must resolve to a commit, be an ancestor of `HEAD`, and differ from
`HEAD`. Shallow CI checkouts must fetch the base history; CI uses
`fetch-depth: 0` and passes the PR base SHA or push `before` SHA explicitly.

Capture the real starting/task base before implementation. If HEAD still equals
that base, do not select an arbitrary older commit to manufacture a passing
committed range. Use the isolated focused path below for local WIP; report that
no task committed-range gate has run. Once the intended candidate is committed,
run the required gate against the captured base. `--list-stages` previews a
plan after preflight; it does not execute or pass the listed tests.

Use the smallest constituent mode while iterating:

```powershell
.\.venv\Scripts\python.exe scripts\codex_verify.py --mode static --base-ref <task-base-sha>
.\.venv\Scripts\python.exe scripts\codex_verify.py --mode backend --backend-target apps.core.tests_tenant_isolation --base-ref <task-base-sha>
.\.venv\Scripts\python.exe scripts\codex_verify.py --mode frontend --base-ref <task-base-sha>
.\.venv\Scripts\python.exe scripts\codex_verify.py --mode browser --base-ref <task-base-sha>
.\.venv\Scripts\python.exe scripts\codex_verify.py --mode security --base-ref <task-base-sha>
```

`--backend-target` is valid only with `--mode backend`. It is rejected with
`full`, so the integration plan always contains the unscoped
`python manage.py test -v 2` command.

`scripts/codex_verify.sh` and `scripts/check_local_ci.sh` are Unix wrappers over
the same implementation; they do not maintain separate verification logic.

### Dependency lock maintenance

`requirements.in` is the human-edited set of direct Python constraints.
`requirements.txt` is the complete, hashed installation lock. Regenerate it
only through pip-tools and review the resulting dependency/security diff:

```bash
python -m pip install pip-tools
python -m piptools compile requirements.in \
  --output-file requirements.txt \
  --generate-hashes \
  --strip-extras \
  --allow-unsafe \
  --resolver backtracking
python -m pip install --require-hashes -r requirements.txt
```

`requirements-dev.in` and `requirements-dev.txt` pin the verification tools
(`pip-audit` and `pip-tools`) without adding them to the production image:

```bash
python -m piptools compile requirements-dev.in \
  --output-file requirements-dev.txt \
  --generate-hashes \
  --strip-extras \
  --allow-unsafe \
  --resolver backtracking
python -m pip install --require-hashes -r requirements-dev.txt
```

The frontend uses the committed npm v3 lock at
`frontend/package-lock.json`; do not add lockfiles in directories without a
matching `package.json`. `npm ci` is the acceptance install path and
`npm audit --audit-level=moderate` is the required threshold.
The release runner stages the package and lock files together with local
archives referenced by the lock. A missing archive keeps the install stage
from running and leaves the release group open even with a warm npm cache.
The pinned React Router runtime requires Node.js `>=22.22.0`; local and CI
frontend verification must satisfy that engine.

The production Docker image and the backend CI job both install
`requirements.txt` with `--require-hashes` on Python 3.11. The CI backend job
also installs `requirements-dev.txt` with hashes and runs `pip-audit`; that job
is the authoritative Python 3.11 lock proof when a local 3.11 runtime or Docker
daemon is unavailable.

## Isolated Focused Checks Before A Committed Range

Run from the task's repository root. Use its installed Python, or an explicitly
selected compatible existing interpreter in the canonical checkout. Do not install
another environment solely to inspect docs or list command help.

This narrow PowerShell example reuses the existing runner's isolation helper;
it is not another gate implementation. It runs Django checks and explicit test
labels without pretending to verify a committed range:

```powershell
$zaniPython = '.\.venv\Scripts\python.exe'
$zaniFocusedCheck = @'
import subprocess
import sys
from scripts.codex_verify import isolated_runtime

labels = sys.argv[1:]
if not labels or any(label.startswith("-") for label in labels):
    raise SystemExit("Provide explicit Django test labels, not options.")
with isolated_runtime(python=sys.executable) as runtime:
    commands = (
        ("check",),
        ("makemigrations", "--check", "--dry-run"),
        ("test", *labels, "-v", "2"),
    )
    for command in commands:
        subprocess.run(
            [sys.executable, "manage.py", *command],
            env=runtime.environment,
            check=True,
        )
'@
& $zaniPython -c $zaniFocusedCheck apps.core.tests_tenant_isolation
if ($LASTEXITCODE -ne 0) { throw 'Focused verification failed.' }
```

On Unix, run the same Python body with the task's interpreter and explicit
labels; do not replace the isolation helper with a few inherited env overrides.
Tests still must mock provider clients as described under External Network Policy.
Use Django dotted labels with `manage.py test`; use actual file/node paths for
pytest, not a copied list of dotted Django modules without the proper adapter.

For a committed backend task, prefer `--mode backend --backend-target <label>`;
repeat `--backend-target` for the affected dependencies. Scope selection follows
changed behavior rather than a permanently frozen app list.

For frontend acceptance, use the documented frontend mode. Its `npm ci` stage
already performs a deterministic install; do not manually delete node_modules
or regenerate lockfiles as a routine first response to a failed check.

## Frontend Bundle Hygiene

After frontend-only routing, i18n, layout, or page-splitting work, record the relevant production build output instead of treating bundle warnings as noise:

```bash
cd frontend
npm run build
npm run check:bundle
```

Use this as a lightweight regression note for large first-load risks. Pay special attention to:

- `i18n-*` chunks: the app should not load all supported language dictionaries for every first load;
- authenticated route chunks: large CRM pages should stay behind lazy route boundaries;
- shell chunks such as app layout, search, public pages, and platform layout;
- any JS chunk above 500 kB before gzip, which should be explained or split when the cause is avoidable.

## CRM E2E Business Flow Gates

Cross-entity CRM coverage uses Django label `apps.core.tests_business_flows_e2e`.
Run it through the isolated focused path above, or:

```powershell
.\.venv\Scripts\python.exe scripts\codex_verify.py --mode backend --backend-target apps.core.tests_business_flows_e2e --base-ref <task-base-sha>
```

It covers owner login/dashboard/lead assignment, client-backed lead -> appointment -> task, lead -> deal won/lost, inbox AI qualification -> lead/task, duplicate merge, appointment lifecycle, BusinessEvent timeline mapping and AI approval-gated tool execution.

Mobile owner/manager smoke is in `frontend/e2e/smoke.spec.ts`. The browser gate
supplies isolated DB/ports and the safe environment to Playwright, whose local
setup uses `frontend/e2e/django-e2e.mjs` to prepare and start Django:

```bash
.venv/bin/python scripts/codex_verify.py --mode browser --base-ref <task-base-sha>
```

If deliberately starting services yourself, first verify an isolated disposable
DB, safe provider settings and dedicated ports. Only then set
`E2E_SKIP_LOCAL_SETUP=true`, `E2E_BASE_URL` and `E2E_API_BASE_URL`. Do not let
Playwright migrate/seed an ordinary working database through inherited settings.

`django-e2e.mjs`, `serve-isolated.py`, `interaction-audit.mjs` and `visual-audit.mjs`
reject setup unless `scripts.codex_verify.isolated_runtime` supplies an absolute
`gate.sqlite3` directly inside its temporary `zani-quality-gate-*` directory,
`ZANI_QUALITY_GATE=1`, and distinct dedicated loopback ports/origins (not8000/5173).
Validation precedes migrate/seed; ordinary DB defaults are no longer accepted.
Test runtimes use per-disposable-database names for refresh, CSRF and Django session
cookies. Different localhost ports alone do not isolate cookies. The names remain
stable when the bootstrap rebuilds the same environment and differ for new runs,
including runs that reuse ports. Browser assertions must read the runtime cookie
name; never hard-code `zani_refresh` in isolated acceptance tests. Ordinary cookie
names and session lifetimes remain unchanged. Restart an already-running test
runtime to adopt this fix; it does not alter a running server's settings.

The Python browser bootstrap rebuilds safe provider/media settings, suppresses
working `.env` loading and blocks external socket connections. Its synthetic
connector key lives only inside the disposable directory. The two audit helpers
also refuse occupied ports and clean up owned processes after startup failure.
They remain scoped diagnostics: their route/action lists are not release acceptance.
Missing/disabled/failed required actions and API5xx fail their predicates; an
explicitly skipped submit is not counted as an executed action.

Helper regression commands (Node gate-env additionally needs the isolated environment):

```powershell
node --test frontend/scripts/tests/audit-runtime.test.mjs
.venv/Scripts/python.exe -m unittest scripts.tests.test_browser_test_runtime scripts.tests.test_recovery_faults scripts.tests.test_codex_verify
```

The S04 worker's crash/transient faults use fixture action IDs in its disposable
`fault-actions.json`, outside business action config. The crash hook runs after
the valid action effect but before transaction commit; transient retry uses a
valid assignee and a controlled worker exception. Production validators remain
enabled. [C01 evidence](evidence/remediation-c01-20261104.md) records the scoped
PostgreSQL/Redis queue drill and its limits; this is not full/live S04 certification.

## Controlled Pilot QA

Use this gate before claiming a local/dev merchant journey is ready for a controlled pilot without production credentials or live provider traffic.

Use the `full` candidate gate above and the applicable functional certification
criteria. `prepare_pilot_demo --reset`, `pilot_launch_quality_gate` and scripts
such as `pilot_smoke_check.sh` are not read-only diagnostics: inspect their
setup/data effects before running them. Do not run them against ordinary
`db.sqlite3` or assume a new worktree has a separate database.

For explicitly requested demo/manual QA, provision a fresh disposable database
under a unique temporary directory, use the runner's safe environment and
dedicated ports, and verify the resolved database target before migrate/seed.
Keep the isolated runtime alive for the manual session and clean up only its
verified task-owned resources afterwards. Existing working/staging/production
databases require explicit authorization for the exact mutation and target.

The pilot demo seed is deterministic for local/dev QA and includes platform admin, business owner, manager and operator users. It creates a demo merchant with leads, clients, tasks, inbox handoff, website/Excel connector signals, sales events and a safe AI-created task flow. Mock/dev connector states must stay visibly separated from live production providers.

`ALLOW_DEMO_MERCHANT_FLOWS=True` is required for local/staging demo-data and mock-sync QA. Keep it `False` in production so onboarding demo-data and connector mock-sync cannot be presented as live merchant functionality.

When demo-seed behavior is changed, include `apps.businesses.tests_demo_seed`
and `apps.core.tests_business_flows_e2e` in the focused/scoped backend checks,
then run the required candidate and user-flow gate. Seed data is not evidence
that a real provider is connected.

Manual fallback when browser automation is unavailable:

1. In the explicitly requested isolated demo session described above, prepare
   fixtures and log in as owner, manager and operator; do not reset a working DB.
2. Owner path: dashboard -> leads -> inbox -> AI assistant/action -> integrations -> analytics.
3. Manager path: assigned leads/tasks/inbox handoff.
4. Operator path: task queue and inbox handoff visibility.
5. Confirm `/api/pilot/readiness/`, owner dashboard, inbox summary and integration health states are reachable and do not imply live providers are connected.

## Isolated pilot process/recovery drill

`python scripts/pilot_recovery_drill.py` owns a disposable SQLite database,
private-media directory and Celery filesystem broker. It starts its own solo
worker, stops it after a persisted WAIT, restarts and resumes, verifies duplicate
dispatch has no extra effect, then restores the DB and a synthetic private file.
The same worker consumes a due task reminder after restart and its repeated
notification tick; exactly one notification and durable reminder receipt must
survive, including in the independently restored database.
No working DB, existing worker, external provider or production file is used.

On Windows, install the filesystem transport's optional dependency into an ignored
directory, then explicitly supply it (not the application's requirements):

```text
python -m pip install --only-binary=:all: --no-deps --target output/pilot-worker-deps pywin32==311
python scripts/pilot_recovery_drill.py --dependencies output/pilot-worker-deps
```

Capture stdout/stderr as task evidence. PASS covers local process persistence and
SQLite/file restore only, not Redis/PostgreSQL locking, object storage, scheduler
uptime, RPO/RTO, live monitoring or a production rollback. Those require the named
target environment and operator acceptance. The drill does not change data-retention
policy or apply migrations to any working database.

## CRM-003 shared reservation drill

Run from the canonical root. The script starts disposable loopback Redis
instances, uses synthetic keys and intercepts provider HTTP in the children.
It does not access a working database or change pilot settings.

```powershell
.venv/Scripts/python.exe scripts/verify_openrouter_reservations.py --redis-server "output/crm-s04-20261014/deps/redis/Redis-7.4.9-Windows-x64-msys2/redis-server.exe"
```

Two processes contend for one key. An audio operation uses six of ten
synthetic cents. Attempts to spend five more must not transmit text, even
with a stale meter. A separate HTTP 402 case must produce exactly one POST
across the original call and retry. Recheck real usage and cross-host Redis
configuration separately before activating the guard in production.

## CRM-002 restricted Inbox scheduler

Run from the canonical root with the same native PostgreSQL and Redis dependencies
as S04. The drill owns its temporary databases, blocks external connections in
the scenario processes and uses synthetic signed messages. It checks recovery
without immediate tasks, restarts Beat and requires fresh publication and worker
completion for all three polls. Check the log path printed by the command.

```powershell
.venv/Scripts/python.exe scripts/verify_inbox_scheduler.py --pg-bin "C:/Program Files/PostgreSQL/17/bin" --redis-server "output/crm-s04-20261014/deps/redis/Redis-7.4.9-Windows-x64-msys2/redis-server.exe"
```

## S04 PostgreSQL/Redis recovery drill

`scripts/verify_recovery_s04.py` runs synthetic data in a new native PostgreSQL
cluster and a dedicated loopback Redis, with real Celery worker/beat processes.
It never accepts a working database URL. Dependencies must already be available;
the runner does not install services or download binaries/signatures.

Example for the verified Windows environment (run from the canonical root):

```powershell
.venv/Scripts/python.exe scripts/verify_recovery_s04.py --phase full --pg-bin "C:/Program Files/PostgreSQL/17/bin" --redis-server "output/crm-s04-20261014/deps/redis/Redis-7.4.9-Windows-x64-msys2/redis-server.exe" --clamd "output/local-file-antivirus/engine/clamd.exe" --signatures "output/crm-s04-20261014/deps/signatures"
```

`--phase queue` omits file/restore scenarios and does not require ClamAV arguments.
For another machine, pass its executable/signature locations. The signatures are
copied into the disposable runtime; a harmless custom signature tests file
quarantine, while standard EICAR is checked in memory to avoid host antivirus
interfering with the worker fixture. The real scanner's 72-hour freshness check
remains active. Keep signature updates in a dedicated test copy.

Windows evidence uses PostgreSQL17, Redis7.4.9 MSYS2 portable and Celery `solo`.
The [Redis portable release](https://github.com/redis-windows/redis-windows/releases/tag/7.4.9)
archive `Redis-7.4.9-Windows-x64-msys2.zip` has SHA256
`98af6511ca35601cc8d8200a92318e00f9d2d5425a9f7f3e8f699d3bdd59dcf6`.
Verify the published hash before extracting/running it; do not substitute a
Redis mock or the older filesystem-transport drill for this acceptance.

The full drill checks WAIT/restart, kill during an action transaction, stale claim
recovery, retry/cancel APIs with access denial, reminders without duplicates,
real export/private download and permission revocation, scanner outage/retry and
quarantine. It then deliberately discards its ephemeral Redis queue and proves
durable DB work recovers through beat (cadence shortened to2 seconds in the drill).
Finally `pg_dump`/`pg_restore` and private file/key copies are restored into a separate
database and file root, followed by API access, integrity and relationship checks.

Logs are retained under `output/crm-s04-20261014`; only owned processes are stopped.
Disposable DB/files/keys are removed after the run. No real tenant, provider, working
keyring or working scanner is used. This proves local recovery, not production
Linux/prefork operation, Redis persistence, object storage, backup scheduling,
cross-host disaster recovery, selected RPO/RTO or deployment rollback acceptance.

## External Network Policy

Backend tests must not call real external services.

During `manage.py test`, settings force safe defaults:

- `OPENAI_API_KEY=""`;
- `TELEGRAM_ENABLED=False`;
- `WHATSAPP_ENABLED=False`;
- `INSTAGRAM_ENABLED=False`;
- `EMAIL_BACKEND=django.core.mail.backends.locmem.EmailBackend`.

OpenAI code must return controlled mock responses when `OPENAI_API_KEY` is empty. Telegram outbound must return a mock result when `TELEGRAM_ENABLED=False`.

If a future test needs a provider integration, mock the provider/client explicitly and assert that no real network call is made.

## If Tests Hang

1. Capture the last test name, command and environment from the existing run.
2. Reproduce the smallest target with the isolated verbose focused path above.
3. Search that test for external calls such as `urlopen`, `requests`, SDK clients, email backends or long sleeps.
4. Disable the provider with `override_settings(...)` or patch the network client.
5. Run the affected/dependent gate after the fix; run the full required gate for
   candidate integration. Preserve unrelated failure evidence instead of
   expanding into another feature stage or repeating the same hanging command.

## Concurrent Vite regression check

From `frontend`, run `node --test scripts/tests/vite-cache-isolation.test.mjs`.
It verifies default TypeScript config selection, independent port/build caches,
unchanged React optimizer files after another cache is forcibly rebuilt, and
failure on an occupied port. Run the normal isolated frontend build at completion
and confirm it does not emit `vite.config.js` or `vite.config.d.ts`.
