# AI-AGENTS-REDESIGN-20261113

Owner-authorized redesign of `/app/ai-agents` using the agreed structure and
references. Scope is the existing agent editor; no backend, schema, provider,
working database, permission policy or unrelated feature changes.

Canonical root: `C:/Users/user/Desktop/PlatformaCRM`; current branch
`codex/ui-testing-toolkit`; starting HEAD `1421a11184a035e83313d03a66cc81290be7be66`.
All pre-existing WIP is foreign and preserved. Publication is recorded separately
after required acceptance. Current state: scoped implementation and local acceptance passed.

## Implemented behavior

- Named agent picker, direct local section navigation, responsive section menu.
- Separate profile, instructions and advanced settings; existing atomic save,
  field values and JSON retained; draft guards remain.
- Customer overview contains existing Inbox activity and channel status. Test chat
  overlays the right side below the global header without reflow; it uses the saved
  configuration, with no client send or CRM write. The inner messages button is removed.
- CRM work, analytics and staff-only access retain the existing runtime.
- Header retains agent identity, scenario and status; truthful profile/dirty states.
  Readiness disclosure and activation switch were removed by the owner correction below.
- Effective permissions precede action settings; saved unavailable permissions stay.
- Knowledge has a complete read-only view, independent editor and explicit shared
  attachment. Client visibility and knowledge ownership remain separate.
- Existing create/delete, channel setup/OAuth and aliases remain reachable.

## Verification boundary

Disposable SQLite/mock runtime only, source rooted in the canonical checkout.
No live model/provider calls, working database writes, real messages or deployment.
Browser fixture accounts/data are synthetic. Runtime and exact commands/results,
failure history, source hashes and owned process cleanup are retained in
`output/ai-agents-redesign-20261113/CHECKPOINT.md` and adjacent logs.
Screenshots and interaction scripts:
`output/playwright/ai-agents-redesign-20261113/`.

Initial scoped 12 browser cases: 10 passed; 2 failed on the new helper's incorrect
exact Select name. The corrected atomic-save scenario passed desktop and mobile,
including a synthetic 503, retry and persisted fields/JSON. Dependent CRM dialogue
history and explicit confirmation/retry scenarios passed. Fixture collisions and
agent-limit failures in the first combined dependent run are retained; sequential
scoped runs isolate their inputs. These are not product acceptance failures erased
by weaker assertions.

Final checks: UX suite 12 PASS plus keyboard regression 2 PASS; dependent dialogue
continuity/confirmation 2 PASS, isolated knowledge 2 PASS, scenarios 3 desktop and
3 mobile PASS. Browser matrix 26 localized views, preview 22 assertions, picker
15 assertions and 8 channel-dialog checks PASS. Seven customer sections and CRM
analytics in RU/KK/EN reported zero scoped axe WCAG A/AA violations. Screenshots
were captured and visually inspected, including 320/390/768/1440 widths, 200% text,
long names, preview, knowledge, channel dialogs and CRM work/analytics.

Final `python output/ai-agents-redesign-20261113/check.py build` PASS (i18n 7299 keys,
TypeScript, application and widget); `check.py bundle` PASS. Existing locale chunks
over 500 kB remain warnings; app-shell budget is met. Backend suites, full release,
live providers, working database and deployment are not required by this UI scope.
No scoped code/local-evidence remainder. Publication and actual CI receipt are in
the checkpoint; CI is separate from the local acceptance reported here.

## Delivery gate (affected scope)

- Hard gate PASS: real API data/actions, no fabricated statistics/assets, 26 layout
  checks, seven-section axe result, keyboard/Enter/Escape and recovery evidence.
- Purpose PASS: existing emerald selection and primary actions identify the active
  context; icons identify settings, knowledge, channels and test; borders separate
  forms; no decorative blocks or unsolicited imagery were added.
- Direction PASS: approved reference composition within PlatformaCRM tokens;
  restrained energy, section-based rhythm and minimal motion. Agent identity and
  current section form the focal point; spacing separates navigation/editing/testing.
- Craft PASS: atomic-save retry preserves fields/JSON, independent knowledge save,
  draft guards, permissions, disabled states and responsive focus were exercised.
  Existing data stays in its original language; RU/KK/EN interface keys align.
  Theme/media/marketing-specific checks are N/A: no new theme, media or marketing.

React/frontend checklist: shared controls and API hooks reused; effect handlers
clean up; no new provider calls, dependencies or raw component requests; queries
remain conditional. No new permission, notification, BusinessEvent or AI policy.

Full release certification, live providers, production and wider roadmap acceptance
are outside this UI change. AI/access/operations contracts and README need no
behavior/setup edits; frontend contract and module passport describe the new UI.

## Owner correction: compact header

Explicit follow-up scope: remove readiness and on/off switch from the inner header
on all sections and raise the existing content. This supersedes their original
presentation above; backend readiness and activation APIs were not changed.
The now-unused page mutation/props were removed. No replacement activation UI was
added. Agent name, scenario and status badge remain. Other requested changes
(field widths, branch selector, template button and duplicate section headings)
are completed in the compact-configuration follow-up below. Processing-limit
disclosure remains outside that follow-up. Message-button removal and
test-chat overlay were completed in the follow-up below.

Base `1247e507`; canonical checkout/current branch, foreign WIP preserved.
Follow-up checks: build/types/i18n/application/widget PASS; save/retry and keyboard
focus 4 PASS; customer/CRM/staff scenarios 3 PASS. The CRM fixture activates through
the existing API, then tests the same confirmation/runtime behavior; absence of the
removed switch is asserted. Browser matrix 21 section/locale/viewport combinations
PASS (RU1440/KK320/EN768), screenshots captured and visually inspected. Desktop
capture was repeated after the loading transition settled. Geometry, retained
identity and absence of readiness/switch passed; no horizontal overflow.

Follow-up delivery gate PASS: existing tokens/identity, fewer header controls,
responsive geometry, retained keyboard and save recovery. No copy/theme/media,
backend or new state behavior; their broader gates are not rerun for this removal.
Full release/live/deployment not run. No remainder in this first requested step.
Commands/results/failures: `output/ai-agents-header-20261113/`; publication receipt:
`output/ai-agents-redesign-20261113/CHECKPOINT.md`.

## Owner correction: test chat and picker layers

Base `ef316d6e`, same canonical checkout/branch. Removed inner messages button;
RU/KK/EN trigger and title now say Test chat. Fixed right-side portal uses the actual
global-header bottom, one-third viewport width on desktop (minimum360px) and full
phone width; opening does not resize or shift the editor. Escape/close restores
focus; moving focus outside dismisses the nonmodal panel. Local question/history
survive close/reopen for the same agent. Conversation scrolls to new responses;
large text retains readable history with additional panel scrolling.

The supplied picker defect was reproduced by restoring the former stacking classes
temporarily in the browser:99 sampled popup points hit editor content. With the fix,
zero points did. Navigation paints above the isolated editor layer; no menu redesign.

Final scoped regressions8PASS (desktop/mobile), followed by affected save/chat4PASS
after the large-text adjustment. Browser matrix26 assertions PASS, interaction16
PASS (pending/repeat suppression, multi-turn history, resize, keyboard, axe), final
large-text6PASS. RU1440/KK320/EN768 and200% screenshots captured and visually inspected.
Chat and picker axe WCAG A/AA scans reported zero violations. Final build/types/
i18n7299/app/widget and bundle PASS; unchanged locale chunk warnings remain.

Delivery gate PASS within scope: shared tokens and truthful test-only content,
functional controls/recovery, no header overlap/reflow, menu hit-testing, responsive
and keyboard access. No new assets/theme/provider/backend/permission policy.
Initial harness failures retained: mobile link name included unread count; direct
fixture profile lacked business; direct cookie-auth token request returned HTML.
Corrected selector and existing UI save flow passed; no assertion was weakened.
No scoped code/evidence remainder. Fullrelease/live/deployment not run.
Logs/scripts/hashes: `output/ai-agents-chat-panel-20261113/`; same checkpoint holds
publication and cleanup. The compact-configuration follow-up below supersedes the
earlier pending field/branch/template/title items.

## Owner correction: compact configuration and minimal test chat

Base `ebe8f2ab`; canonical checkout/current branch, unrelated WIP preserved.
Owner requested narrower/shorter fields, branch choice, removal of the instruction
template and duplicate headings, and a minimal test composer from the supplied
screenshot. Existing design tokens, saved configuration and preview API retained.

Profile/advanced forms are bounded to576px and instruction/action forms to672px;
desktop inputs/selectors use36px, phone targets44px. Textareas are shorter and
remain editable/resizable. Section navigation supplies context without repeating
the heading above the form. The manual instruction-template button/modal is gone;
existing saved instructions and default agent creation are unchanged.

Branch choice uses existing branch_ids: null means current/future branches;
explicit selection shows named checkboxes. Re-selecting the current mode does not
change the subset. Atomic save/reload retains the subset or null. Loading, failure
with retry and an honest empty list are shown. Backend scope checks are unchanged.

The empty test panel now shows three short message suggestions directly above a
single-row message field and icon send action. No introductory copy or large
warning/result cards. Suggestions fill and focus the editable field. Messages
appear after testing; reset appears only with history. If reply is absent, the
server summary becomes the compact response. Dirty/permission reasons and errors
remain short inline text; pending disables duplicates; failed input survives retry.

Focused browser regressions cover instruction preservation/navigation guards,
atomic-save recovery, keyboard focus, chat error/retry/history/close and actual
branch subset/all save/reload on desktop and phone. Localized visual checks cover
RU/KK/EN320/768/1440, long branch values, 200% text, empty/pending/history/dirty chat,
branch loading/error/retry/empty and no-reply handoff. Representative captures were
visually inspected. Final coverage:16 distinct desktop/mobile UX cases and3 desktop
customer/CRM/staff scenarios PASS across retained runs; browser118 checks, state16
and final7 PASS. Final build/types/i18n7301/app/widget and bundle PASS; unchanged
RU/KK chunk warnings remain. Four editor sections and chat have zero scoped axe
violations. Final results/commands/hashes are in the existing checkpoint.

Preserved attempts: one dependent fixture POST hit SQLite database-locked during
simultaneous browser/test work. Its traceback is retained; final serial retry PASS.
Repeated branch fixtures initially collided on unique names; run-specific names
fixed the harness, and subset/re-select/save/reload/all checks passed twice. The
customer-creation scenario still expected the deliberately removed template;
its assertion now checks absence while retaining default-instruction assertions.
The corrected scenario PASS; no product assertion or threshold was weakened.
Visual inspection caught branch fieldset intrinsic-width clipping and a200% chat
composer overflow. Explicit min-width containment and fixed44px icon targets fix
those cases; final geometry and screenshots verify the controls and labels fit.
The preliminary build preceded these adjustments; final build is the completion gate.

Delivery gate: existing neutral/emerald brand and fonts; no assets/theme/dependencies;
all new controls use real data/actions and localized labels. Small suggestion rows
follow the owner's explicit compact-height request (minimum28px); primary touch
controls remain44px. Keyboard, focus, recovery, geometry and scoped axe checks are
recorded and PASS. React/frontend review retains API-layer calls, functional draft updates,
query reuse, bounded state and existing permission guards; no backend, notification,
BusinessEvent or provider policy changes. Handoff summaries stay outside the sent
conversation history. No scoped code/local-evidence remainder. Fullrelease/live/
deployment are out of scope.

Scripts/logs: `output/ai-agents-compact-20261113/`; screenshots:
`output/playwright/ai-agents-compact-20261113/`. Publication and cleanup receipt:
`output/ai-agents-redesign-20261113/CHECKPOINT.md`. No new roadmap phase is closed;
README/AI/access/operations/CRM contracts need no change for this UI-only follow-up.

## Owner correction: overview cards

Base `c87939f5`, canonical checkout/current branch. Approved scope: centered overview
bounded to 880 px, three clickable preparation cards without counter, compact
channel cards with existing logos, truthful statuses and a selected-channel setup
link. Conversation metrics and their Inbox filters stay unchanged.

Preparation cards retain their links when complete and change the action label to
an explicit completed state. Channel draft/active/paused/error have separate labels;
action text distinguishes finish setup, open settings and check connection.
The overview passes the channel name in the existing editor route. The setup panel
opens only for an existing permitted channel; closing consumes the parameter and
returns focus. Invalid/missing channel and read-only roles never create/open setup.
The shared channel list uses the same status labels. Visual inspection reproduced
an overlap of longer labels at 200% text; its narrow rows now place status below
identity and allow actions to wrap. No provider connection or domain rule changed.

Local acceptance PASS:

- New persistent overview regression: 2 desktop/mobile cases; three card targets,
  selected setup, Escape/focus, query cleanup/reload and invalid query.
- Existing affected atomic-save, draft-navigation and keyboard cases: 6 PASS.
- Browser CLI: 40 interaction checks, 55 localized/layout/completion checks,
  14 loading/error/retry/empty/read-only/denied checks and 6 affected channel-action
  checks PASS. Four additional channel layouts inspected. Repeated runs are not
  additional independent coverage.
- RU/KK/EN at 320/768/1440, 390 px at 200% text, incomplete/complete cards,
  all four channel states, empty and error screenshots captured and representative
  affected areas visually inspected. Nine overview axe scans and the channel
  consumer scan have zero WCAG A/AA findings. Keyboard/Enter/Escape/focus and
  bottom-action reachability checked independently.
- Final build: i18n 7308 keys, TypeScript, app and widget PASS; bundle budget PASS.
  Existing RU/KK chunk-size warnings remain. No full-release certification.

Evidence uses the project's disposable SQLite runtime with dedicated ports and
synthetic data. Actual API creates/listing, UI navigation and saves were exercised;
channel status combinations, readiness completion, permission presentation and
failure responses were injected for deterministic UI checks. No live provider
call, ordinary working DB or new server authorization change is certified here.

Retained failed attempts: fixture login omitted CSRF (replaced by the app's normal
API client); browser cleanup initially used an ambiguous Cancel selector and left
a beforeunload guard (scoped to save bar, guard handled, full run then passed).
The initial persistent test used WhatsApp already owned by the visual fixture;
its ownership-conflict response is retained. The reusable test now uses a per-agent
website channel, keeping all navigation assertions; all four messenger setup
flows were separately exercised. Initial 200% overview overflow and visual channel
overlap were fixed and rechecked; no acceptance threshold was reduced.

Anti Slop during delivery gate, within this change:

- Geometry/mobile PASS: bounded centered overview, three columns to phone stack,
  compact one/two-column channel grid, long localized statuses and 200% reflow.
- Purpose/content PASS: cards navigate to real settings and report API readiness;
  metrics still use the existing Inbox API. No decorative, demo or marketing blocks.
- Interaction/state PASS: real links, explicit action labels, loading/error/retry,
  empty state, safe read-only behavior, preserved drafts and setup focus return.
- Accessibility PASS: native links/buttons, labels, visible keyboard focus,
  44 px phone actions, text reflow and scoped contrast/axe checks above.
- Visual/copy PASS: existing neutral/emerald tokens and Manrope/Noto typography;
  existing provider assets, no new theme/dependency. Icons reuse section meanings,
  arrows identify navigation, check marks convey completion. Equal preparation
  cards follow the explicit owner composition; status color accompanies text.
- Dials and craftsmanship PASS: ENERGY/RHYTHM/MOTION 1/1/1, next setup actions are
  the focal point, whitespace separates preparation/metrics/channels. No invented
  claims or fields. Theme switching, hero media, marketing and field-performance
  claims are N/A to this scoped authenticated screen.
- React/frontend review PASS: existing API/query layers, typed props, derived URL
  selection without an opening effect, functional query cleanup and no new fetch
  or external effect. Only the affected status consumer needed responsive changes.

Current frontend contract and CRM-agent passport match this result. No roadmap
phase or D01 acceptance advanced; README/AI/access/operations/CRM contracts need
no change because their behavior is unchanged. No scoped code/local-evidence or
owner-decision remainder. Live provider/deployment remains outside this task.
Commands, hashes, attempts and publication receipt:
`output/ai-agents-redesign-20261113/CHECKPOINT.md`; scripts/logs:
`output/ai-agents-overview-20261113/`; screenshots:
`output/playwright/ai-agents-overview-20261113/`.

## Owner refinement: preparation CTA, centered metrics and full-size logos

Base `3baf814f`, canonical checkout/current branch; unrelated WIP preserved.
Owner explicitly requested stronger completed/required states, an explanation
above preparation, centered conversation metrics kept on the overview, and logos
filling their icon area across channels and connections. This supersedes only the
previous preparation presentation; navigation/readiness/metrics behavior is retained.

Completed cards use the existing success surface, check mark and explicit Completed
label. Required cards have an explicit Required step label and a solid action area;
the whole card remains one native link. The requested intro explains that all three
steps precede launch. Completion copy acknowledges preparation, not activation or
live-provider readiness. RU/KK/EN use the same meaning and server readiness inputs.
Metrics use three centered columns and a centered phone stack; API counts, empty/
loading/error handling, retry and exact Inbox URL filters remain unchanged.

Shared LogoMark now renders the original image at the full 36/44 px icon size,
without an extra frame, shadow or padding. Object-contain preserves asset proportions;
explicit dimensions reserve space. Existing initials are retained for providers
without an image. Callers reviewed: overview, channel list, messenger setup header
and integrations ProviderCard. No new assets, dependencies or provider operations.

Local acceptance PASS: 4 affected desktop/mobile overview-navigation and atomic-save
regressions; 64 browser visual/state/keyboard checks; 31 shared-consumer/metrics
checks. Overview RU/KK/EN320/768/1440 and390px at200% text captured; mixed and complete
states visually inspected. Nine scoped axe scans report zero violations. Full-size
WhatsApp/Telegram/Instagram logos were checked in list and setup at320/1440;
1C in the reachable integrations catalog at both sizes. Representative captures
visually inspected. All three setup windows close with Escape and return focus.
Metric loading/failure never display invented zeros, retry restores real data,
and all three nonempty metric links retain their filters. No failed acceptance run.

Final build/types/i18n7313/app/widget and bundle PASS. Existing RU/KK chunk warnings
remain. The disposable project runtime and synthetic fixtures were used; mixed
readiness is real fixture data, all-complete readiness and metric503 are response
injections. No working DB, live provider, deployment or full-release gate in scope.

Anti Slop during delivery: purpose/copy PASS (owner-requested explanation, explicit
real states/actions, no activation promise); geometry/responsive PASS (centered
metrics, reflow, full icon bounds); accessibility PASS (native links, visible focus,
text+icon states,44px metric/CTA targets, scoped contrast/axe and200%); craftsmanship
PASS (existing tokens/fonts,1/1/1 dials, required actions are the focal point,
unchanged brand assets and source proportions). Theme/marketing/media/performance
field measurements N/A. React/frontend review PASS: simple derived state, no new
requests/effects/dependencies; existing API/permissions and save/navigation retained.

Frontend contract and CRM-agent passport updated. README, roadmap/D01 and AI/access/
CRM/integrations/operations contracts need no change: no domain, policy, endpoint,
provider setup behavior or environment changed. No scoped code/evidence/environment/
owner-decision remainder. Logs/scripts: `output/ai-agents-cta-20261114/`; screenshots:
`output/playwright/ai-agents-cta-20261114/`. Exact commands, hashes, publication/CI
and cleanup: `output/ai-agents-redesign-20261113/CHECKPOINT.md`.


## Instruction editor — 14.11.2026

Owner selected only the first instruction-audit phase: explain role/main instruction/
reply-rule purposes, link to Actions and expand the main instruction while preserving
current design. Existing user text/default prompts and backend behavior are unchanged.
Inline expansion shares the original field/value; collapse and Escape retain edits,
Escape returns focus, including view-only use. The Actions link stays within the
selected agent and retains all editor drafts. Hints are programmatically associated
with fields. Customer and CRM action explanations reflect their different scopes.
RU/KK/EN use existing typography/tokens/components; no assets or dependencies added.

10 distinct desktop/mobile browser cases verified across final and serial runs:
customer/CRM expansion, keyboard/Escape, long/empty input, Actions/back, real atomic
save/readback/reload/cancel, exit guard, failed-save recovery and focused field visibility.
The initial batch retained two stale language-selector failures; existing foreign
profile WIP renamed Language to Fallback language. The selector now accepts either
exact label prefix; assertions are unchanged. The second batch had one SQLite-lock
failure during CRM fixture creation; the four affected expansion cases passed serially
after closing the visual browser. Logs and traces retained, not relabelled as PASS.

CLI visual-final:84 checks PASS, including nine scoped axe scans with zero violations,
RU/KK/EN320/768/1440, expanded/compact states and200% text. States:13 checks PASS for
no extra saves/AI calls, pending disable, retained failed-save input/expansion, actual
retry/readback and view-only controls/navigation. Screenshots captured and representative
compact/expanded desktop/mobile/tablet,200%, failure and view-only images inspected.
Initial fixed13px expand-button text did not scale at200%; changed to shared text-sm
and rechecked. Keyboard handler covers the field and its toggle.

Anti Slop during delivery: purpose/copy PASS (requested field guidance/navigation,
no fabricated business facts); geometry/responsive PASS (bounded form, wrapped controls,
long text and200%); accessibility PASS (labels/descriptions, keyboard/focus, scoped axe);
craftsmanship PASS (one draft/save path, recovery and view-only behavior). Existing
neutral/emerald direction, fonts and1/1/1 dials retained. New media/theme/motion N/A.
React/frontend review: local expansion state and refs, stable IDs, no new effects,
network layer or runtime permissions. Build/types/i18n/widget/bundle receipt and
source hashes are recorded in the checkpoint after final completion.

Evidence boundary: canonical checkout, base d2e3518d plus reviewed task delta and
preserved foreign WIP; disposable SQLite, dedicated ports, mocked providers. The
view-only UI case uses permission-response injection. No backend/full-release/live
provider/working-DB/deployment certification. No code/UI-evidence remainder in this
selected phase; draft-before-apply, version history and other audit proposals are
not implemented or implicitly authorized. Current frontend contract/passport/status
updated; roadmap/D01, README, AI/access/operations/CRM contracts unchanged in this
scope because domain/API/policy/setup behavior did not change.

Commands and publication/CI: output/ai-agents-redesign-20261113/CHECKPOINT.md.
Logs/scripts: output/ai-agents-instructions-20261114/.
Screenshots: output/playwright/ai-agents-instructions-20261114/.


## Side hints, 14.11.2026

Owner approved moving the instruction guidance beside the fields, preserving the
existing design. Container threshold60rem keeps the form stacked until a field up to42rem
and a16–18rem hint fit. Each row aligns its own field/hint; examples are separate
paragraphs, existing text retained in RU/KK/EN. Main instruction now owns the Actions
explanation/link and its accessible description; short reply rules retain their own
hint. This grouping reduced the first side-layout prototype from688 to588px in the
observed RU desktop form; this is not a measured comparison with the previous commit.
No backend, prompt default, permission or save behavior changed.

Final10 existing desktop/mobile regressions PASS: inbox/CRM expansion, Escape/focus,
Actions/back and draft retention, real save/readback/reload/cancel, failed-save retry,
exit guard and field visibility. Initial10PASS overlapped the grouping edits and is
not final evidence; final rerun after all source edits also10PASS. Build/types/i18n7324,
app/widget and bundle gate PASS; existing RU/KK chunk warnings remain within policy.

Chrome extension CUA inspected actual page and isolated fixtures. Measured RU/KK/EN
wide hints stay beside672px fields;1280/768/390/320 layouts stack with no horizontal
overflow. English/KK/RU desktop and narrow screenshots captured and visually inspected,
including expanded KK editor and lower English/Russian fields.200% root font verified
as28px hints at1440/390 with reflow, visible focus and reachable lower content.
Text color #4f5e58 on #f6f8f7 measured6.40:1. Browser geometry/details/images:
output/ai-agents-side-hints-20261114/browser-layout.json and sibling JPGs.

A full-page CDP screenshot timed out; documented diagnostics and changed capture
mode restored normal target-page screenshots. OS text-scale emulation did not change
actual desktop font size, so it is NOT200% evidence; a temporary root-font override
provided verified200% evidence and was removed. One early1280 screenshot captured a
stale paint after resizing;1280 geometry and later tablet/mobile images are separate
proof. No screenshot error was represented as loss of page access. Test-only account
locale was restored to RU; viewport reset; only own extra tabs closed. Working data
and user's original browser tab preserved. No new dependencies, assets or theme.

Anti Slop delivery: purpose/readability, per-field grouping, responsive geometry,
keyboard/descriptions/contrast and functional regression PASS within this boundary.
No new fetching/error/permission state was introduced. Existing10-scenario recovery
coverage rerun; screen-reader, fullrelease, liveAI and backend certification not claimed.
No scoped code/local-evidence remainder. Frontend contract/passport/status updated;
roadmap/D01 and README/API/AI/access/operations/CRM policy unchanged by this layout.
Publication, exact commands, source hashes and cleanup: existing redesign checkpoint.


## Remove expand control, 14.11.2026

Owner requested removal and no further UI phase. Removed expand/collapse button,
state, refs, Escape handler and unused RU/KK/EN keys. Main instruction uses the
shared labeled textarea with its compact height and native vertical resize; side
hints and same-agent Actions link retained. Existing tests now assert absence and
direct role-to-instruction focus; save/readback/draft/recovery assertions preserved.
10desktop/mobile scenarios PASS; build/types/i18n7322/app/widget/bundle PASS.
CUA actual1440/390 screenshots captured and inspected; isolated mobile regression
image also inspected. Working stand showed an unrelated connection alert during
mobile inspection; no working data changed and successful flow checks used isolated
runtime. No claim of working-server connectivity recovery. No new styles/colors/
copy beyond removed keys; prior localized hint content/contrast remains unchanged.

Owner also asked whether instruction affects server behavior. Existing
apps.ai_core.tests_settings_certification and apps.bots.tests_preview:14PASS on
isolated SQLite, system check clean, provider mocked. Certification saves two
versions through the configuration API and checks each version reaches the real
Inbox suggestion/CRM chat generation boundary, including the system message;
old version absent. Preview uses the shared reply path with saved profile settings.
This proves configuration propagation, not real-model adherence to arbitrary text.
Instruction applies after save; mandatory safety/grounding and action permissions
still constrain it. No external model/send, backend code edit or deployed claim.
Server snapshot includes pre-existing foreign changes; hashes/log retained in
output/ai-agents-remove-expand-20261114. Full backend/migration/release gates not
required for this UI correction and read-only server verification.

Current frontend/passport assertions updated; historical expansion evidence above
remains its original snapshot. STATUS/checkpoint updated. No roadmap/README/domain/
AI policy delta. AntiSlop applicable purpose/geometry/keyboard/draft gates PASS;
no scoped local remainder. Publication/CI/cleanup in the existing checkpoint.


## Actions audit — 14.11.2026

Аудит запрошен владельцем после удаления кнопки разворачивания инструкции.
Scope: вся страница «Действия» клиентского агента, её сохранение/валидация,
исполнение и ограничения; отдельно сопоставлен вариант «Действия» CRM-агента.
Это аудит, не реализация исправлений. Прежний UI не перепроектирован.
Источник: canonical checkout, `codex/ui-testing-toolkit`, base `ef5dfee1` плюс
сохранённый чужой WIP. Исходные hashes, baseline и журналы находятся в
`output/ai-agents-actions-audit-20261114`; публикация аудита — в существующем
`output/ai-agents-redesign-20261113/CHECKPOINT.md`.

### Вывод

Большинство настроек подключено к серверной логике, но страница не может считаться
полностью корректной. Она смешивает действующий сценарий Appointment со старым
Lead/Deal, неточно объясняет некоторые ограничения и содержит подтверждённый
дефект определения fallback для обязательной передачи человеку. Успешные тесты
ниже включают воспроизведение текущих дефектов; это не PASS продуктовой приёмки.

### Инвентаризация настроек и фактический эффект

Общий путь сохранения: `AIAgentsPage.saveConfiguration` →
`PUT /api/bots/{id}/configuration/` → `save_agent_configuration` →
валидация `BotSerializer`/`AgentProfileSerializer` → одна транзакция Bot+Profile
и audit. Ошибка любой половины откатывает обе; проверяются Business, профиль
того же агента и `ai_automation:manage`. Автоматическое создание дополнительно
запоминает уполномоченного actor и повторно проверяет его права перед записью.

| Элемент | Сохранение / исполнение | Результат аудита |
| --- | --- | --- |
| «Полномочия агента» | Производная от локального черновика `settings_json` и `allowed_tools` | Полезная сводка, но не итоговая серверная проверка прав/readiness/канала; остаются Lead/Deal. При `off` надпись «Только рекомендация» не объясняет, что автоматическая квалификация не запускается |
| «Что делать после диалога» | `auto_crm_pipeline.mode` и `enabled`; `off`, `triage`, `lead_task`, `draft_deal` | Работает на каждом входящем сообщении, а не после завершения диалога. `off` останавливает pipeline; `triage` классифицирует без этого пути CRM-создания; два других режима сохраняют старую модель Lead/Task/Deal |
| «Создание новых записей» | `creation_policy`: `staff_confirmation` / `automatic` | Работает для рабочих сущностей, но новый Client может появиться и при `staff_confirmation`, если разрешён `create_client`. Общая подпись не объясняет исключение |
| «Автоматически отправлять ответ» | `auto_send_reply`; guards перед генерацией и доставкой | Работает; требует включённого режима, готовности агента/канала, допустимого состояния и содержания. Также разрешает одно фиксированное handoff-уведомление; это не разрешение отправлять любой ответ |
| «Проверять неуверенные решения» | `require_review_on_fallback` | Название неверно: не отключает низкий confidence или обязательный review обычного решения. Нормальный fallback применяется к mock; реальный невалидный JSON останавливается при обоих значениях. См. A-A01/A-A03 |
| Максимальная длина автоответа | `max_auto_reply_chars`, 120–2000, default 900 | Работает как обрезка готового текста. Это не лимит токенов/стоимости генерации; может оборвать предложение. При автоматической записи сервер старается вместить целые предлагаемые слоты |
| Уверенность «для заявки» | `min_lead_confidence`, 0.1–1, default 0.7 | Работает как общий порог пути Lead/Task; ниже порога — handoff. Срабатывает и перед booking, даже если создание Lead выключено |
| Уверенность «для сделки» | `min_deal_confidence`, 0.1–1, default 0.8 | Только `draft_deal`, после общего порога и проверки intent. Ниже — предложение Lead/Task. Это оценка классификатора, не измеренная вероятность корректного действия |
| «Клиенты» | `allowed_tools.tools: create_client` | В controlled pipeline управляет созданием нового Client; существующий переиспользуется без переписывания полей. Legacy intake без явной `creation_policy` сохраняет прежний отдельный путь |
| «Записи в календаре» | Одновременно capability `create_appointment` и `auto_crm_pipeline.create_appointment` | Работает: автоматический режим, точный ранее предложенный слот, права и повторные проверки занятости/услуги/специалиста; повтор не создаёт второй визит. В режиме подтверждения требуется сотрудник |
| «Создать заявку» | `create_lead` + решение классификатора + mode/policy | Создаёт именно `apps.leads.Lead`, не Appointment. Это действующий legacy-путь, а не безвредная старая подпись |
| «Создать задачу» | `create_task` + `should_create_task` + mode/policy | Работает для Task, сохраняет связи; права/повторы/отзыв согласия проверяются |
| «Создать черновик сделки» | `create_deal`, mode `draft_deal`, confidence/intent и business capability | Создаёт открытую Deal, не денежную операцию и не закрытую сделку. Отключённый Deals capability блокирует этот результат |
| «Передать менеджеру» | UI всегда показывает включённый disabled switch | Не настраиваемое разрешение: обязательный handoff действует даже без `handoff_to_manager` в профиле. Лучше отображать как правило/статус |
| Один безопасный ответ не по теме | `customer_safety.allow_first_off_topic` | Работает, но при пороге передачи 1 полностью уступает немедленному handoff; UI оставляет переключатель доступным |
| Передача при первом/втором/третьем вопросе | `off_topic_handoff_after`, 1–3 | Работает по накопительному счётчику этого диалога. См. таблицу ниже |
| Вызовов AI на диалог за 24 часа | `calls_per_24h`, 1–30, default 30 | Скользящие 24 часа, reservation до I/O, ошибки расходуют попытку, classification и reply могут быть отдельными вызовами. Не тарифное списание |
| Сообщений за минуту | `messages_per_minute`, 3–30, default 12 | Admission до модели; следующее сообщение сверх порога передаёт диалог человеку. Само входящее сохраняется |
| Одинаковых сообщений до передачи | `repeat_handoff_after`, 2–10, default 3 | В пределах минуты, нормализованный текст длиной от 12 символов. Повтор до порога пропускается без модели; короткое «Да» не считается этим повтором |
| Максимум символов входящего | `max_message_chars`, 256–8000, default 4000 | Слишком длинное сообщение сохраняется, AI его не обрабатывает, происходит handoff |
| «Когда передавать администратору» | Строки → `escalation_rules_json.items` → классификация/ответ | Передаётся модели; распознанное условие отражается в `requires_human_review`, затем сервер останавливает автономный путь. Свободный текст не является детерминированным правилом и не гарантирует распознавание любой формулировки |

Основные исходники:
[UI действий](../../../frontend/src/features/assistant/components/AIAgentActionsSection.tsx),
[защита в UI](../../../frontend/src/features/assistant/components/CustomerSafetySettings.tsx),
[atomic configuration](../../../apps/bots/configuration.py),
[валидация](../../../apps/bots/ai_settings.py),
[pipeline](../../../apps/conversations/auto_pipeline.py),
[CRM creation](../../../apps/conversations/pipeline.py),
[booking](../../../apps/conversations/booking.py),
[authorization](../../../apps/bots/automation_policy.py),
[safety policy](../../../apps/bots/safety_policy.py),
[счётчики](../../../apps/bots/safety_state.py),
[handoff](../../../apps/bots/customer_safety.py).

### Что означают «Первом / Втором / Третьем»

Это номер безопасного вопроса не по теме внутри одного диалога. При включённом
разрешении первого ответа и разрешённой автоотправке:

| Значение | Первый вопрос | Второй вопрос | Третий вопрос |
| --- | --- | --- | --- |
| Первом | Немедленная передача человеку | AI уже остановлен | AI уже остановлен |
| Втором | Один короткий ответ | Передача человеку | AI уже остановлен |
| Третьем | Один короткий ответ | Фиксированное возвращение к тематике бизнеса | Передача человеку |

Если короткий ответ выключен, до достижения порога вместо него используется
возвращение к тематике бизнеса. Порог 1 имеет приоритет над разрешением первого
ответа. Приветствия/благодарности не считаются. Вопрос по делу между двумя
off-topic не сбрасывает счётчик; это не «подряд» и не счётчик за сутки.
Возобновление сотрудником сбрасывает поведенческий счётчик, но не расход вызовов;
reset памяти не сбрасывает ни этот счётчик, ни расход. Опасные/приватные/неясные
запросы имеют собственные обязательные основания передачи и не ждут третьего.
При выключенной автоотправке решение/пауза сохраняются, исходящее не обещается.
В раскрытом списке браузера ровно три варианта: дубликат «Втором» не обнаружен.

### Подтверждённые проблемы и минимальные предложения

**A-A01 — P1: текст причины от модели может подменить внутренний признак fallback.**
`auto_pipeline.py::_is_fallback` (строка 555) ищет подстроку
`Fallback qualification used` в `qualification.reason`. Эта причина приходит
из JSON модели и не доказывает mock/internal fallback. При выключенном
`require_review_on_fallback` такой текст разрешает продолжение вопреки
`requires_human_review=true`. Контролируемый non-mock provider result с
`price_question`, confidence 0.99 и обязательным review дал `proposed_lead_task`,
`handoff_required=false` и создал Client; с включённой проверкой — handoff.
Это серверное воспроизведение подменённого ответа, не доказанный exploit реальной
модели и не обход tenant/CRM permissions. Исправление: доверенный внутренний
признак происхождения fallback; непереопределяемый human review реального ответа.
Проверка исправления: тот же non-mock JSON обязан дать handoff при обоих значениях.

**A-A02 — P2: действующий legacy-сценарий вынесен в основной интерфейс.**
`AIAgentActionsSection.tsx:37–49,98–105,222–229` и `pipeline.py::_ensure_lead`
показывают и исполняют Lead/Deal. Controlled-creation тест создаёт по одному
Client/Lead/Task/Deal; повтор не дублирует их. Нынешний Appointment и старый Lead
не эквивалентны: переименование ползунка не заменит серверный путь.
Требование пилота скрывать legacy entrypoints — [product](../../current/product.md),
сохранение backend/истории — [CRM](../../current/crm.md); старые разрешённые
сценарии описаны в [AI](../../current/ai.md). Нужна согласованная граница:
основной клиентский flow — Client/Task/Appointment, legacy отдельно при необходимости,
без удаления истории и неявной миграции. Текущий аудит не утверждает новую политику.

**A-A03 — P2: «неуверенность» и пороги объяснены неверно.**
`AIAgentActionsSection.tsx:158–183`; `auto_pipeline.py:296–327`.
Переключатель относится к fallback, а не ко всем сомнениям модели. Невалидный
non-mock JSON передаёт человеку при обоих значениях — проверено. Порог «для заявки»
может остановить booking при выключенном `create_lead` — воспроизведено.
Предложение: убрать технический fallback-переключатель из обычных настроек,
сохранив обязательную защиту; после решения A-A02 оставить только понятный
бизнесу общий порог review, если он нужен. Не представлять 0.7 как гарантию 70%.

**A-A04 — P2, условие legacy channel configuration: видимые настройки не всегда эффективные.**
`auto_pipeline.py:257–288` объединяет agent и channel JSON. При agent threshold
0.9/max length 900 и channel override 0.2/1500 реально используются 0.2/1500 —
воспроизведено. UI показывает только agent settings. Отдельно статически выявлено:
`aiAgentsUtils.ts:83–87` предпочитает legacy `confirmation_mode`, сервер при
явном `mode` его удаляет; возможны разные отображаемый и фактический режимы.
Наличие конфликтующего JSON у просмотренного пользователя не утверждается.
Предложение: единый источник эффективной конфигурации/явное отображение override;
проверить legacy fixtures до изменения сохранённых настроек.

**A-A05 — P2: off-topic настройки не объясняют взаимодействие и период счётчика.**
`CustomerSafetySettings.tsx:37–45`, `customer_safety.py:42–47`,
`safety_state.py::count_off_topic`. Короткие «Первом / Втором / Третьем» и
общая подсказка не показывают последствия каждого выбора; при 1 другой
переключатель обещает ответ, который не будет разрешён. Предложение:
«После 1-го/2-го/3-го вопроса не по теме в этом диалоге», короткий preview
последствий; при 1 показать, что первый ответ не применяется. Не менять саму
утверждённую политику счётчика без отдельного решения.

**A-A06 — P2: общее «создание после подтверждения» скрывает исключение Client.**
`AIAgentActionsSection.tsx:115–122`, `pipeline.py::_ensure_client`.
При `staff_confirmation` и capability `create_client` пустой диалог получает
нового Client без отдельного подтверждения — воспроизведено. Это согласуется с
существующим intake-контрактом; дефект здесь в слишком общей подписи, а не
доказанное нарушение разрешённой политики. Предложение: разделить поведение
карточки клиента и подтверждение рабочих действий в видимой сводке.

**A-A07 — P3: лишняя имитация настройки и неточные названия.**
Всегда включённый заблокированный «Передать менеджеру» — правило, не настройка;
mandatory handoff проверен при пустом списке tools. «Менеджер»/«администратор»/
«сотрудник» смешаны. «Что делать после диалога» фактически исполняется на каждом
новом входящем. Предложение: статус обязательной передачи, единый термин и
название «Обработка входящих обращений». Полезные лимиты и реальные capabilities
удалять ради сокращения страницы не требуется.

### Вариант «Действия» CRM-агента и границы тестового чата

У CRM-агента отдельная форма: `crm_read`, `crm_create`, `crm_update`, `crm_archive`,
`crm_restore`, `crm_transition` и `analyst_enabled`. Все имеют серверных потребителей
в `workflows.py`/`crm_tools.py`; права сотрудника и источники данных проверяются
отдельно, write выполняется через точное подтверждение и доменный сервис.
Тесты проверили отключение capability, scope/tenant, отозванные права, stale target,
approval mismatch/expiry, rollback и replay. По серверному условию `scenario !=
"analyst" or analyst_enabled` выключение аналитики не выключает операции CRM;
отдельный новый toggle-тест аналитики в этом аудите не запускался.
Этот вариант проверен по исходникам и серверным тестам; текущий browser picker
содержал только клиентского агента, поэтому визуальная приёмка CRM-варианта
в этом аудите не заявляется. Рабочего агента для осмотра не создавали.

«Тестовый чат» — preview сохранённых настроек, не настоящий Inbox:
[preview.py](../../../apps/bots/preview.py) создаёт несохранённый conversation,
не выполняет CRM-действия/отправку и не ведёт накопительный Inbox ledger.
Порог 1 и длина входящего проверяются, но серия 2/3 off-topic, минутные лимиты,
суточный расход и реальная доставка этим чатом не сертифицируются. Это
существующая документированная граница, а не новое обещание исправления.

### Проверки, среда и остаток

116 серверных тестов завершились успешно: 64 существующих проверки клиентского
pipeline/configuration/safety/booking, 51 проверка runtime/recovery/CRM/tools/
settings (включая 9 новых audit reproductions), 1 новый reproducer A-A01.
Все 10 audit cases проверяют наблюдаемое поведение; PASS воспроизведения A-A01
означает подтверждённый дефект, а не корректность защиты. Точные команды и
результаты серверных запусков: текущий checkpoint.
Все запуски — canonical Python, `scripts.codex_verify.isolated_runtime`, отдельные
временные SQLite, mock/stub provider, без live sends/LLM и без working DB.
Контролируемые ошибки rollback/permission/invalid input в логах ожидаемы.

Браузер: существующий local Vite5173/Django8000 из canonical checkout, RU,
десктоп; вся страница, раскрытые ограничения/лимиты/список off-topic, несохранённый
выбор режима и Cancel. Итог: сохранённый mode `off` восстановлен, сохранений нет.
Снимки `actions-advanced.jpg`, `off-topic-options.jpg`, `actions-bottom.jpg`,
`actions-mode-unsaved-final.jpg` захвачены и визуально просмотрены. Промежуточный
`actions-mode-unsaved.jpg` имеет stale paint и не используется как доказательство.
Selector mismatch исправлен через актуальное AX; обновление страницы потребовало
обновить индексы. Проверочная вкладка закрыта, исходная вкладка пользователя сохранена.

Нет изменений product code/API/schema/permissions/notification/BusinessEvent/AI policy.
Build/types/migration/full-release gates не запускались: аудит не менял приложение.
Это не новая проверка RU/KK/EN/mobile/200%, screen reader, PostgreSQL concurrency,
реального провайдера, доставки или deployment; прежний PASS не переносится на эти
границы. Исследованные backend/Actions sources сверяются hashes; соседние изменения
Knowledge UI не принадлежат аудиту и не включаются в публикацию.

Аудит завершён, выявленные проблемы не исправлены. Остаток реализации: A-A01 и
согласованные изменения A-A02–A-A07. Остаток доказательств после исправлений:
регрессии найденных случаев и затронутые browser/server проверки. Среда: live
модель/канал не проверялись. Решение владельца: граница legacy и состав следующего
этапа; этот отчёт не разрешает его автоматически. Roadmap/контракты/паспорт не
переписаны: аудит фиксирует разрыв реализации и UI, не меняет принятые требования
или прежнюю scoped-готовность. Ссылка в STATUS/checkpoint сохраняет открытые выводы.


## Actions implementation — 14.11.2026

Owner approved the complete corrective plan after the actions audit. A-A01–07
are addressed within the local scope: trusted fallback provenance; customer,
task and Appointment actions; separate task/booking consent; explicit legacy
adoption; agent settings authoritative across channels; clear client creation
and cumulative off-topic behavior; mandatory handoff shown as policy.

The server ignores a model-provided fallback flag/reason as provenance. The new
`customer_actions` mode cannot automatically create Lead/Deal. Existing entities,
links and history remain intact. Earlier saved modes retain compatibility until
an explicit action update and atomic save; reading the form or saving unrelated
instructions does not migrate them. Processing and auto-send are not silently
enabled. New actions retain permissions, current actor/config checks, exact slot
selection, revalidation, rollback, replay protection and existing audit/events.

The form removes legacy Lead/Deal controls, confidence sliders, fallback-review
switch and redundant authority summary/handoff toggle. Task and appointment each
have off/staff/automatic choices. Five processing limits and escalation rules
remain. RU/KK/EN labels wrap; off-topic choices explain the sequence and preserve
a previous no-first-answer variant until edited. A tall editor save bar becomes
part of normal page flow so it does not obscure fields with enlarged text.

Verification on canonical dirty snapshot based on dea1bb8f:

- 140 selected backend tests PASS on disposable SQLite with provider mocks;
  final log `verify-1794648234739182000-0.log`. Covers forged fallback, modern
  no-Lead/Deal behavior, unchanged legacy records/links, per-action consent,
  invalid settings/rollback, ownership/permissions, lifecycle changes, recovery,
  no-data, busy/stale slots and replay. The modern booking class also runs the
  existing booking scenarios. No real model compliance or delivery claimed.
- 81 additional legacy/confirmation/pause tests PASS, log
  `verify-1794648837457983500-0.log`; command targets `apps.bots.tests`,
  `apps.conversations.tests_ai_confirmation`, `apps.bots.tests_pause_inbound`.
  These verify compatibility callers of the changed fallback/mode boundary;
  final selected server coverage is 221 tests across the two final runs.
- System check and migration drift PASS (`verify-1794648114610281600-{0,1}.log`),
  no schema change by this task, no migration on a working database.
- 20 distinct browser cases across scoped runs PASS: desktop/mobile real isolated
  API save/readback, explicit adoption, failed-save retained draft/retry, failed
  load/recovery, manager denial, instruction navigation, focus and preview-panel
  compatibility; six locale/layout cases include RU/KK/EN390/1440, RU200% text,
  keyboard Select/Escape/focus return, no horizontal overflow and scoped axe.
  Relevant logs: `regressions.log`, `regressions-recovery.log`,
  `regressions-shell.log`, `regressions-actions-layout-final.log`.
- Affected screenshots captured and visually inspected across locales, sizes,
  ordinary and enlarged text, controls/limits/footer. Earlier full-page captures
  placed fixed chrome over the stitched page; acceptance uses final viewport
  captures. An observed tall sticky footer and truncated labels were fixed and
  rechecked; initial pictures are retained, not counted as final visual PASS.
- Final `npm run build` includes i18n/types/app/widget PASS; bundle budget PASS.
  Existing RU/KK chunk-size warnings remain. These checks include unrelated local
  WIP, which is excluded from this task's publication.

Anti Slop during: purpose/meaning, existing tokens and controls, geometry,
keyboard/labels/focus, retained drafts/recovery and localized responsive layout
PASS within the affected scope. No new media/theme/marketing/navigation scope.
React checklist: functional state updates; derived config; measurement observer
cleanup; shared primitives; no component API calls or new dependencies.

Attempts retained: the first booking regression exposed an over-restrictive
capability branch; corrected and covered for partially/all revoked tools. An
initial new history test used the wrong fixture field (`name` instead of
`full_name`); corrected and passed alone then in the final140. No assertions
weakened. Live provider, full release gate, deployment and ordinary DB writes are
outside this task. No scoped code/local evidence remainder. Publication and CI
are recorded separately in the existing task checkpoint and output receipt.

Contracts: current AI/frontend and customer-agent passport updated. CRM-agent
passport, product/CRM/access/integration contracts and README need no change:
no new CRM-employee actions, permissions, setup, provider or schema. Roadmap phase
not advanced; this is a scoped correction of the completed editor, not D01/live
acceptance. Historical audit remains above as the superseded pre-fix snapshot.

Artifacts and exact command lists:
`output/ai-agents-actions-implementation-20261114/`;
`output/ai-agents-redesign-20261113/CHECKPOINT.md`.


## Knowledge and dependency closeout — 17.11.2026

Owner resumed the annotated next step: finish Knowledge, then resolve channel/language
publication dependencies while preserving accepted overview, instructions and actions.
Reconciliation found the implementation already integrated by RELEASE-20261117.
This continuation reconciles status/contracts and fixes the language regression
identified below; it does not claim that this chat implemented or reran the release.

- Code: `04949366` contains KnowledgeEditor/KnowledgeMaterialDetails, guarded drafts,
  persistent topic shortcuts, complete shared-material reading, scoped no-blur
  overlays, channels/signup dependencies and customer-language handling. `4cc19068`
  is the final release candidate. Knowledge/channel product files had no working-tree delta at reconciliation.
- Knowledge: original14Nov browser run had2PASS/2FAIL and is retained. The final
  release `output/release-20261117/focus-results.json` has8/8 knowledge cases PASS
  (four scenarios on desktop/mobile), including real isolated HTTP persistence,
  reload, eligibility flags, draft close/navigation guards, full shared text,
  explicit permission, connect/disconnect preserving the original, and agent overlays.
  Existing `output/ai-agents-knowledge-20261114/backend-check.log`:12PASS,
  covering ownership, tenant/visibility and shared-publication boundaries.
- Release: `browser-acceptance.json` consolidates214 distinct passing cases after
  retained failed attempts and affected reruns. `delivery.json` records3404 backend
  PASS/81 platform skips, system/drift/build/types/i18n/bundle/audits PASS and24
  PostgreSQL Signup cases plus migration roundtrip. These are reused17Nov release
  results, not new release tests in this continuation.
- Language: `output/customer-language-20261114/affected.log` ends138PASS after the
  retained initial failures. The `live-dialogue.jsonl` synthetic run had5PASS/1FAIL: English after Kazakh
  incorrectly retained kk because model qualification overwrote the current message signal.
  The30 retained real-model tone outputs have overlapping tones; the evidence does
  not promise five reliably distinct voices. No new model calls or customer sends.
- Visual evidence: desktop/mobile `knowledge-material-viewport.png` under release
  `browser-focus` inspected again: persistent shortcuts, readable material/status
  and edit action. The release records localized/responsive/keyboard/recovery/axe
  acceptance; no fresh browser session or UI modification in this continuation.
- Publication: `git ls-remote origin refs/heads/main` returned exact `4cc19068`;
  GitHub API recheck confirmed [CI44066559087](https://github.com/999MAX20/PlatformaCRM/actions/runs/44066559087)
  completed/success. Existing release receipt records deployed `/opt/platforma/releases/20261117-4cc19068`,
  matching source/frontend hashes, schema/services checks and public Preview smoke.
  No new server operation was performed here.

Knowledge/channel implementation and dependency publication remainder: none.
The identified language regression is fixed and locally verified below; its
deployment/live-model retest is not performed here. Production AI
remains disabled in the release receipt. Live customer delivery, Meta App Review,
client onboarding and broader release/roadmap acceptance are not closed by these
checks. Unrelated voice/Scribe working changes are excluded from this continuation.

Current frontend/AI contracts, customer-agent passport and status now describe this
boundary. Roadmap/README/access/integrations contracts need no additional change:
no new stage, setup, permission, provider behavior or deployment is introduced.
The existing redesign checkpoint records the initial evidence plan, reproduced gap,
checks and final own-hunk publication; no new backlog or authority document.

### Language regression correction in this continuation

`remember_customer_language` now uses the existing `language_signal` before the
model result. Explicit preference/current-message evidence wins; ambiguous text
still permits model classification, and short/numeric replies retain history.
No new provider/API/permissions, autonomous actions, schema or frontend changes.
The actual qualify-to-reply regression supplies a wrong kk model result for an
English message after Kazakh, then checks the en prompt/log/checkpoint and the
following numeric reply's service language. Preview RU/KK/EN and explicit preference
are covered without persisting a conversation.

Commands from the canonical root (runner prefix:
`.venv/Scripts/python.exe output/ai-agents-knowledge-20261114/closeout_verify.py`):

- `reproduction apps.bots.tests_customer_language.CustomerLanguageTests.test_current_message_language_overrides_stale_model_classification`:
  FAIL as expected before fix (`kk != en`), retained in closeout-reproduction.log.
- `focused apps.bots.tests_customer_language`:10PASS/1FAIL in existing memory-reset
  timing fixture. Old-message timestamps are now explicitly before reset cutoff;
  assertions retained. `focused-final apps.bots.tests_customer_language`:11PASS.
- `completion apps.ai_core.tests_agent_runtime apps.ai_core.tests_conversation_memory apps.ai_core.tests_inbox_continuity apps.ai_core.tests_prompt_preferences apps.ai_core.tests_settings_certification apps.bots.tests_automatic_booking apps.bots.tests_booking_creation apps.bots.tests_booking_terms apps.bots.tests_configuration apps.bots.tests_customer_language apps.bots.tests_customer_safety apps.bots.tests_handoff_notice apps.bots.tests_preview apps.bots.tests_runtime_configuration apps.bots.tests_safety_recovery apps.conversations.tests_ai_behavior_boundaries apps.conversations.tests_ai_confirmation apps.bots.tests_customer_knowledge`:
  145PASS, system check and migration-drift PASS; closeout-completion.log.

Focused11 overlap the final145; do not add their counts. Runs use disposable SQLite
through isolated_runtime and a mocked provider. Tenant/role denial, source visibility,
late results, reset/history, booking and handoff remain covered. No paid calls,
working-DB mutation, UI rebuild or new release/deployment gate. UI source is unchanged,
so retained release browser/build evidence is reused within its original boundary.
The earlier5/6 live result is not relabelled PASS; future live acceptance must retest
the corrected candidate. Publication metadata is in the existing redesign checkpoint.

## Empty-state correction17Nov

Owner changed the empty-state requirement: reuse the populated editor columns,
place selector/create at top left and existing create CTA on the right on the page
background. Implemented at base7cb9bb59 in the canonical checkout/current branch.
Six frontend files changed; decorative purple robot removed from empty state,
agent replies, unused AiNavigatorWidget and legacy bot list/detail. Onboarding
robot removed too. Neutral navigation glyphs are unchanged. Existing text, API,
permissions, pending/error handling, draft and create flow remain.

Local acceptance on isolated SQLite/API65459 and Vite65460:
- `check.py build`: PASS i18n, TypeScript, app/widget build; `check.py bundle`: PASS
  shell357kB<400kB. Existing RU/KK chunks exceed500kB; no dependency added.
- Playwright CLI `inspect.js`:15layout captures RU/KK/EN at320/390/768/1024/1440,
  desktop216px column/mobile stacking/transparent surface/no horizontal overflow.
  Both create entries and selector exercised with keyboard, Escape and focus return
  in all three languages. Empty GET response is a browser fixture, not deleted data.
- Real POST created isolated agent2 (HTTP201), opened its profile and survived reload;
  populated overview and both legacy pages captured and visually inspected.
- `finish-browser.js`: final PASS, 200% text CTA reachable by scrolling and actual
  click. Initial helper failures were wrong expected heading ('Agent profile' vs
  actual 'Bot profile') and missing exact no-query route; fixed helper only.
- Captured screenshots inspected for desktop/tablet/mobile geometry, RU/KK/EN
  wrapping and200% CTA reachability. Text contrast4.85:1, button5.35:1 via skill
  contrast-check.py; heading dark on page surface. Native focus remains visible.
  No new runtime console error; initial favicon404/session-refresh400 before login
  retained in CLI log. No CSS-copy tests or unrelated full-project suites added.

Anti Slop during Delivery Gate in affected scope: hard gate PASS (geometry,
contrast, semantic action, keyboard, build); purpose PASS (existing editor columns,
page surface, removing requested decoration); identity PASS (existing tokens/type,
green action; ENERGY1/RHYTHM1/MOTION1); craftsmanship PASS (same create workflow,
localized real states, no invented data/copy/assets). Theme/assets/new motion N/A:
none introduced. Read-only/error/loading policy unchanged by inspected diff.
React checklist: no new hooks/network dependencies/effects/state or runtime imports.
Unused navigator is source/build checked; agent-reply icon removal is source/build
checked, no AI request/action executed. No workingDB/provider/deployment changes.

Exact commands, screenshots, attempt logs and publication receipt:
`output/ai-agents-empty-20261117/`. No scoped code/local-evidence remainder.
Contracts/passport updated; roadmap/README/access/AI policy need no change because
no stage, setup, business permission, provider or AI behavior changed. No live-site
claim. Earlier alert task remains separate and unfinished.

### Centered empty-state owner correction17Nov

Explicit owner request supersedes the preceding two-column empty-state acceptance.
Only the existing CTA remains, centered in both axes excluding fixed header/mobile
navigation; content can grow/scroll. Populated editor branch retains its layout.
Create modal focus-return ID moved to remaining CTA; text/surface/icons unchanged.

Fresh `npm run build` (i18n/types/app/widget) and `npm run check:bundle` PASS;
logs: output/ai-agents-empty-20261117/centered; existing locale warnings remain.
Chrome/CUA on disposable API61533/Vite61534: real empty fixture, desktop1536x639,
mobile390x844 and320x640, RU/KK/EN screenshots captured and visually inspected in
chat. Exactly one Create/no selector; Enter opens dialog, Escape returns visible
focus. At320x360 content scrolls and CTA works. Actual creation opened agent2/profile
with picker/navigation restored. Only disposable fixture/account mutated.
First language-save navigation was premature; retried after saved status and
verified KK/EN text. Zoom shortcut had no effect under viewport override (16px,
ratio1): new native200% evidence unavailable. Prior200% typography evidence remains
valid for unchanged text styles; new short-height scrolling verified separately.

AntiSlop during scoped geometry/action/focus/localization/build PASS; existing
4.85/5.35 text/button contrast reused. No new copy/assets/theme/motion. Backend,
full-project/live-provider checks N/A: presentation/focus only. Native zoom limit
above explicit. Root/current branch retained, base37b1025b, foreign voice/Meta WIP
preserved. Publication/CI and cleanup in existing checkpoint; no deployment.


## Create modal availability — 17.11.2026

Owner change: retain CRM/analytics card, disable native radio and form submission
for this scenario, show requested development banner in RU/KK/EN; center Create
under cards. Existing StatusNotice/Modal/Button/tokens reused. Existing CRM API,
profiles and runtime remain available. No permission/AI/notification/BusinessEvent,
schema/env or workingDB changes. Scoped wrapping fixes narrow enlarged text.

Canonical checkout C:/Users/user/Desktop/PlatformaCRM; retained branch
codex/ui-testing-toolkit, starting be222ec6. Concurrent client commit df5926c3 was
already on origin/main before publication; its work and other WIP are preserved.
Disposable SQLite, canonical Django/Vite49206/49207, mocked AI; no live provider.

Commands (from root):
- `.venv/Scripts/python.exe output/ai-agent-create-20261117/build.py`: PASS,
  npm build includes i18n7440 keys/tsc/app/widget; bundle PASS. Existing locale
  chunk warnings only. final-build-source.json binds emitted final reflow.
- `.../check.py regressions-wrap`: staff desktop/mobile PASS (2).
- `.../check.py regressions-complete`: CRM desktop/mobile, customer desktop/mobile,
  localized desktop PASS (5); mobile localized interrupted with missing dialog.
- `.../check.py regressions-localized-final --grep 'creation availability banner'
  --project mobile`: PASS (1). Vite log showed concurrent i18n/HMR invalidation
  and failed screenshot was blank; unchanged-source rerun passed after HMR settled.

Eight distinct final cases passed across these runs. Earlier failed attempts are
retained in logs/checkpoint: disabled-label automation, pending-label locator,
reused fixtures and transient contrast during animation; corrected harness keeps
assertions. Visual clipping found at320/text200 was fixed and rechecked.
Actual customer POST201, pending duplicate prevention,503/retry and retained input;
existing CRM configuration/approval/analytics and staff restrictions exercised.

Anti Slop during scoped Delivery Gate PASS: geometry/center alignment/overflow,
native disabled keyboard/mouse state, visible requested status, help, Escape/focus
return and axe; RU/KK/EN screenshots captured and visually inspected at320/1440,
enlarged text200 top/bottom remains scrollable/readable (root text scaling, not
physical-device/native zoom). Existing neutral/emerald identity1/1/1; no assets,
theme/motion or adjacent redesign. Loading/error/recovery and real HTTP covered.
Artifacts: output/ai-agent-create-20261117, final localized screenshots in
browser-regressions-complete (desktop) and browser-regressions-localized-final
(mobile). Backend suites/fullrelease/live-provider checks N/A for this UI scope.
Frontend contract updated; roadmap/passport/README/AI/access need no update:
no stage advance or existing runtime/API/setup policy change. No scoped local
acceptance remainder. Publication/CI receipt in existing checkpoint; no deployment.

## Preview explanations and inbound batching — 19.11.2026

Owner scope: phase 1 only, per-result test-chat explanation and incoming-message
grouping; preserve accepted editor design and sections. Canonical checkout,
codex/ui-testing-toolkit, base fda242c4; foreign invitation/access/WhatsApp work
excluded. No provider traffic, working-DB mutation or deployment.

Implemented: native collapsible explanations retain each result's summary,
available sources, decision reason, model state and automatic-reply eligibility.
Mock/not-called/simulation boundaries are explicit; no internal reasoning is
invented. Only direction/text enter subsequent preview requests. Existing panel
geometry/focus/history/error retry retained; invalid aside/dialog and duplicate
banner semantics corrected without visual redesign.

Opt-in setting 0/2/3/5 seconds uses existing atomic configuration/permissions.
Existing agents default to immediate handling. Durable per-conversation batch,
15-second deadline ceiling, per-message safety admission, one existing AgentTurn
bound to the latest message and original IDs; pause/resume, handoff, memory/config
and staff intervention guards retained. Raw messages are not rewritten. Combined
context is bounded and prioritizes the newest fragment; memory-off retains the
current group. Admission and queue retirement share a transaction. An uncertain
accepted attempt is not automatically replayed. Celery beat/worker integrations
and migration bots0015 are required in the eventual deployment.

Verification on isolated SQLite, mocked providers; artifacts under
`output/ai-agents-message-batch-20261119/`:

- `.venv/Scripts/python.exe .../verify.py apps.bots.tests_inbound_batching`:
  initial12 PASS; expanded17 PASS. The first combined100 run had99 PASS and one
  new fixture error (duplicate empty User.email); explicit unique fixture emails
  fixed it. A19-case run loaded a synchronous nested-request fixture before its
  Context correction and failed one case; separate Context now represents the
  incoming request while an earlier request remains in progress.
- Final `verify.py apps.bots.tests_inbound_batching apps.ai_core.tests_conversation_memory
  apps.ai_core.tests_inbox_continuity apps.bots.tests_customer_language`: **47 PASS**,
  log `verify-1795037981290273300-0.log`. Includes20 batch cases: deadlines,
  duplicate/overlapping worker admission, new message in-flight, memory-off,
  bounded context, staff intervention, pause/resume, handoff, unsafe fragment,
  config change, restart-before-admission/uncertain-after-admission, tenant and
  settings authorization, real pipeline single outbound with mocked provider.
- `verify.py apps.bots.tests_automatic_booking apps.bots.tests_booking_terms
  apps.conversations.tests_ai_confirmation apps.bots.tests_safety_recovery apps.bots.tests`:
  **97 PASS**, log `verify-1795037704858475600-0.log`.
- The original100 run's83 non-batch tests passed: preview, Inbox continuity,
  conversation memory, configuration, runtime configuration, customer safety,
  safety state, pause/inbound, customer language. The final47 reran27 of these
  plus20 batch tests; together with97 dependent tests this is **200 distinct
  passing scenarios**, not a single200-test run. The later context-bound change
  only affects active batches; unchanged non-batch dependent paths reuse their PASS.
- `verify.py --checks`: Django check and migration drift PASS; migration0015 also
  applied successfully to clean disposable test/browser DBs. No working migration.
- `build.py`: i18n, TypeScript, app and widget builds, bundle gate PASS. Dedicated
  output/dist avoids other writers' builds. Existing RU/KK chunk-size warnings
  remain; app-shell budget passes. No new dependencies/assets.
- `check.py regressions-fixed ai-agent-explanations.spec.ts`: **8 PASS**,
  RU/KK/EN desktop1440/mobile320, actual safety-preview API, fixture mock replies,
  per-turn evidence/history, error/retry, no diagnostics in model history,
  keyboard disclosure/reset, axe zero violations, settings save/readback and
  preserved instructions. Initial failures: existing ARIA semantics and fixture
  bot quota; corrected semantics and fixture cleanup, no assertions weakened.
- `check.py regressions-existing ai-agents-ux.spec.ts --grep 'test chat overlays|configuration survives'`:
  **4 PASS**, geometry/focus/history, unsaved protection, failed atomic save/retry.
- `check.py regressions-mobile-final ai-agent-explanations.spec.ts --project mobile --grep per-turn`:
  **3 PASS**, strengthened200% text scroll-to-bottom checks, screenshots captured
  and visually inspected for RU/KK/EN. Desktop explanations, narrow settings and
  mobile normal/200% inspected: wrapping and controls remain usable. This is CSS
  text enlargement, not physical-device/native zoom certification.

Anti Slop during/core/ui/human/layout/copy applied to this scope: existing tokens,
compact native disclosure/Select, purpose-backed real API output, no assets or
redesign. React review: typed API, derived history, functional state update, no
additional network requests/effects or expensive dependencies. Empty/error/retry,
disabled and focus behavior passed. New dialog behavior/motion/assets N/A; existing
close/Escape/focus verified. Contracts AI/frontend/operations and customer-agent
passport updated; no roadmap phase advance, new authority, access framework,
notification or BusinessEvent policy. README unchanged: existing worker setup,
no new env/dependency; operational requirement recorded in operations contract.

Limits: no real-model/live-channel/deployed acceptance, no new PostgreSQL threaded
concurrency or live Celery restart certification. Overlap is exercised as request
interleaving through existing atomic admission; pending DB recovery is isolated.
Local scoped code/UI acceptance complete. Code85d086e66eb0a8d1373179fab216716fd2cf973f
normal-pushed/read back on origin/main; outgoing range contained only this task.
CI44404460792 was in_progress at inspection, not PASS. Full intended patch,
index/working/committed diff hygiene and evidence links checked. Foreign WIP
preserved, shared STATUS/frontend hunks staged separately. Working migration/worker
rollout remain deployment work, not silently completed. Final receipt in checkpoint.

## Inbox AI pilot candidate review — 19.11.2026

Authorized by Manager delegation: assess customer Inbox AI tenant isolation,
replay, staff handoff/app echo, no AI on imported history, outage fallback and
confirmation. Verification/evidence only; no provider/server activation, paid
calls, product changes, STATUS/PRIMARY edits or commit/push.
Snapshot: canonical PlatformaCRM, codex/ui-testing-toolkit,
HEAD b9415d71e89167fcbf74c55187009481da066389. Foreign invitations/access/signup
WIP remains excluded; starting index empty. Skills: zani-evaluate-ai-grounding,
zani-run-verification. No UI changes; UI delivery gate not applicable.
Prior result: batching/continuity local PASS at85d086e6 and YCloud history PASS
before that runtime delta -> missing combined current-snapshot evidence -> run
only history/echo, deterministic outage/handoff, confirmation and tenant API
checks with isolated_runtime and mocked providers. Existing200-scenario evidence
is retained as historical scoped evidence, not a new run or live certification.
Risk: outbound/CRM effects and foreign-tenant disclosure. Reuse existing tests,
services and contracts; no implementation planned. Completion: focused results,
exact included code/migration/worker requirements and explicit live limitations.

### Result and candidate boundary

**PASS: 60 tests, zero failures/skips, 118.400s test execution**, exit0.
Django system check: no issues. Disposable SQLite via isolated_runtime; provider
clients mocked, no real messages/model calls. Test DB destroyed; runtime exited
and temporary resources cleaned normally. Full log:
`output/ai-agents-message-batch-20261119/verify-1795069338934731600-0.log`.
Exact command from canonical root:

```powershell
.venv/Scripts/python.exe output/ai-agents-message-batch-20261119/verify.py apps.integrations.tests_ycloud_history apps.integrations.tests_ycloud_coexistence apps.bots.tests_handoff_notice apps.conversations.tests_ai_confirmation apps.bots.tests.InboxBackendTests.test_inbox_summary_is_tenant_safe apps.bots.tests.InboxBackendTests.test_inbox_conversations_are_tenant_filtered apps.bots.tests.InboxBackendTests.test_outbound_send_enforces_permission_and_tenant_scope
```

| Coverage | Current result |
| --- | --- |
| YCloud history14 | No AI/outbox/unread/customer-window effects; foreign/unsigned rejection, replay, identity conflict, history/echo ordering, rollback/recovery |
| YCloud coexistence19 | App echo imports once, staff handoff/cancel, no resend/window extension, stale/wrong route rejection, dispatch rechecks staff takeover |
| Handoff notice13 | Classification/reply outage and empty output use deterministic handoff, no second model reply; no-send policy/quota, retry same outbox, stale notice revoked |
| Confirmation11 | Read-only preview, selected actions once, missing/mismatched/stale/new-message rejection, role/tenant denial without writes, atomic service boundary |
| Inbox tenant API3 | Scoped summary/list; outbound denied by permission and foreign conversation |

Existing batching/continuity final47 and dependent97/unchanged56 evidence above
remains applicable to unchanged production paths (not rerun and not added to60
as distinct tests). Existing focused booking/action policy evidence retained.
Source review confirms business/agent identity checks in inbox_memory_conversation,
message/conversation binding in run_inbound_once and queue_inbound, replay-scoped
record lookup, history bypass and staff checks before dispatch. No new code gap
was reproduced within the requested boundary.

Included feature composition at b9415d71: existing customer knowledge/safety/
handoff and per-action policies (62e9e5e8 plus subsequent published fixes),
current-message language priority7cb9bb59, YCloud history9c86bc76, and
85d086e6 preview explanations + durable opt-in batching; b9415d71 is its docs
receipt. This is a feature inventory, not a cherry-pick/deployment recipe.
Batching requires bots.0015_inbound_message_batch (after0014), updated beat task
bots.process_due_inbound_batches every1s, worker queue integrations; up to20 due
groups/pass. Setting defaults0; allowed2/3/5s waits,15s group deadline, queue delay
can extend actual response latency. Do not enable existing agents automatically.
Existing action settings require explicit upgrade/save; policies are not migrated
silently. Preview remains simulation and does not exercise the batching timer.

Remaining environment/evidence: exact server SHA/schema/beat-worker deployment,
live provider/phone history consent, live echo/delivery/uncertain-send recovery,
real-model KK-to-EN retest. No new threaded PostgreSQL batch concurrency or live
Celery restart certification. Earlier PostgreSQL YCloud evidence remains a
separate boundary. Local PASS is not production admission or whole-release PASS.
No implementation/owner-policy blocker found for these local tested scenarios.

Only this existing thematic evidence file changed by this task. No product code,
STATUS/PRIMARY, ycloud/signup WIP, branch, commit/push or server changes. Foreign
voice test edits appeared during the run and were preserved; no targeted runtime
production files changed and HEAD remained b9415d71. Frontend build/browser and
migration drift were not rerun: no relevant UI/schema/config/dependency delta;
prior scoped evidence retained. Coordinator owns final candidate build and any
broader integration gate. Recheck if targeted code/dependencies/config changes.

### Durable batching PostgreSQL concurrency boundary follow-up

Read-only source/evidence review requested by Manager, same HEAD b9415d71.
No threaded PostgreSQL batching test or applicable PG batching PASS found.
Search across apps test files and verification scripts for InboundMessageBatch,
process_batch/process_due_batches and inbound_wait_seconds identifies only
apps/bots/tests_inbound_batching.py: InboundBatchTests inherits TestCase.
Its overlapping-worker case invokes process_batch synchronously inside the
patched pipeline; new-inbound case uses Context().run on the same thread.
These prove deterministic interleavings, not separate-connection lock behavior.
Existing PG booking/handoff-recovery/YCloud tests exercise different boundaries.
The final47 log above remains valid for its isolated SQLite boundary only.

Unproven race: two workers can both read the same due batch before entering
run_inbound_once admission. PostgreSQL must serialize admission so exactly one
AgentTurn/provider pipeline/outbox effect exists, with pending retirement in the
same committed admission and no automatic replay of an uncertain accepted turn.
This is an evidence gap, not a reproduced duplicate-effect defect.

Minimal proposed regression (not implemented/run under this request): a PG-only
TransactionTestCase with committed fixtures, two independent DB connections and
an Event/Barrier at the boundary after batch read but before admission. Release
both workers, mock model/transport boundaries, assert one AgentTurn for the latest
message, one pipeline/model sequence, at most one outbound/effect, pending=False,
and harmless third replay. Close each thread connection; use bounded waits and
assert worker exceptions rather than swallowing them. Extend with failed-after-
admission replay proving no second call.
For full requested race boundary add two controlled interleavings: (1) commit a
new inbound after old admission while generation is held, then complete old work;
assert new batch stays pending and processes once, stale result sends nothing;
(2) commit staff handoff/app echo on an independent connection while generation
is held, then release; assert no subsequent AI action/outbox dispatch. Test barriers
must not wait for a competing transaction while deliberately holding the same row
lock. No live Celery or real provider needed.

No PG runtime started: there is no existing focused concurrency set to run.
Concurrency acceptance remains UNVERIFIED. No new code/tests, frontend build,
commit/push, server or shared STATUS/PRIMARY changes. Evidence-only diff hygiene
checked; implementation of the proposed regression is a separate next instruction.

### PG batching regression implementation authorized

Manager explicitly authorized three missing PG-only concurrency regressions.
Prior sequential PASS -> separate-connection admission/new-inbound/handoff gap ->
tests-only extension using existing fixtures/runtime, no production change planned.
Starting HEAD b9415d71; foreign voice/export/invite/signup WIP preserved. Reuse
scripts/verify_ycloud.py with explicit batching labels and disposable PostgreSQL17,
unique auto-selected port/temp directory. Gates: three actual threaded PG cases,
existing20 batching cases, system/drift; further affected checks only on a defect.
No live Celery/provider, frontend build or automatic setting change.

### PG concurrency result: requested three races verified

Supersedes the earlier UNVERIFIED finding for these three database races only.
New file: apps/bots/tests_inbound_batching_concurrency.py. PostgreSQL-only
TransactionTestCase; independent thread connections closed in finally, bounded
Barrier/Event waits, exceptions propagated through future.result. Mock model and
transport boundaries; production admission/state/outbox paths exercised.

- Two workers rendezvous after reading the same due group, before admission:
  exactly one AgentTurn, classification/reply/send and outbound; pending cleared;
  subsequent replay has no effect.
- New inbound committed while the old classification waits: old reply/actions/
  transport and non-staff outbound absent; new batch survives old completion,
  then runs/sends once with two distinct turns total.
- Staff handoff and manager message committed while classification waits:
  handoff remains active, AI disabled, no subsequent reply/actions/transport or
  non-staff outbound; batch retired and replay does nothing.

Exact command (canonical checkout, PostgreSQL17 installed binaries):

```powershell
.venv/Scripts/python.exe scripts/verify_ycloud.py --postgres-bin 'C:/Program Files/PostgreSQL/17/bin' apps.bots.tests_inbound_batching_concurrency apps.bots.tests_inbound_batching
```

First run:21PASS/2FAIL, retained at
output/ai-agents-message-batch-20261119/pg-batching-concurrency-20261119.log.
New fixture inherited a conversation with no external_user_id; outbox correctly
refused transport. Added explicit synthetic recipient; assertions not weakened,
no production change. Second run:23/23 PASS,12.484s, zero skips; system/drift PASS.
Log: output/ai-agents-message-batch-20261119/pg-batching-concurrency-final-20261119.log.
While reviewing that run, strengthened the intervention assertion to reject every
non-manager outbound (not only literal sender_type ai). Reran the final source:

```powershell
.venv/Scripts/python.exe scripts/verify_ycloud.py --postgres-bin 'C:/Program Files/PostgreSQL/17/bin' apps.bots.tests_inbound_batching_concurrency
```

Final3/3 PASS,5.320s, zero skips; system/drift PASS. Log:
output/ai-agents-message-batch-20261119/pg-batching-concurrency-assertions-20261119.log.
Applicable coverage is23 distinct tests across final3 + unchanged20, not26.
Each run used isolated_runtime, its own temporary directory and auto-selected
unused PostgreSQL port. Runner finally stops its own PG; exit0 and destroyed test
DB/normal temporary cleanup confirmed on both successful runs. No shared DB,
server, frontend output, live Celery or real provider was touched.

Current production snapshot remains b9415d71; production delta NONE. Only new
test file plus this evidence are task-owned/uncommitted. Full new test source
reviewed, untracked-file and evidence diff hygiene PASS. No broader backend run
needed after tests-only changes; existing scoped200 and current60 evidence retain
their stated boundaries. General project contracts/passport need no behavior
update: this narrows a verification gap only. STATUS/PRIMARY intentionally untouched.
No commit/push by coordination instruction. Live restart/uncertain-provider delivery,
server schema/worker deployment and real-model acceptance remain separate boundaries;
this PASS does not authorize enabling batching for an existing agent.

### Celery restart acceptance authorized

User requests isolated real Celery restart verification, no real providers,
server AI activation or commit/push. HEAD b9415d71; existing foreign WIP retained.
Gap: database races verified, process restart not certified. Reuse recovery_runtime
(disposable PG/Redis), real solo worker and isolated beat schedule; synthetic
recipient and mock classification/reply/transport only. Verify pending survives
worker loss and processes once after restart; crash after admission never blindly
replays uncertain work. Record actual process/recovery outcomes and cleanup.
No production edit planned; no frontend gate required.

### Isolated real Celery restart result — 19.11.2026

PASS on final probe at production HEAD b9415d71 (no production source changes).
New task-owned operational probe: scripts/verify_inbound_batch_recovery.py;
not imported/referenced by apps, config, CI or codex_verify full gate. Created
12:15:39 Asia/Qyzylorda, last source change12:19:34; final run completed about12:21.
It reuses recovery_runtime plus configured_app ownership/DB/broker guards;
AI enabled only for synthetic local fixtures, AI_PROVIDER=mock. Classification,
reply and transport boundaries are patched inside worker processes. Socket
connect rejects non-loopback destinations. No production credentials/provider
calls, server activation, working DB or frontend build.

Exact command:

```powershell
.venv/Scripts/python.exe scripts/verify_inbound_batch_recovery.py --pg-bin 'C:/Program Files/PostgreSQL/17/bin' --redis-server output/crm-s04-20261014/deps/redis/Redis-7.4.9-Windows-x64-msys2/redis-server.exe
```

Final report: output/ai-agents-message-batch-20261119/celery-recovery-1795072749343759600.json.
Adjacent .log contains setup, outcome and PG/Redis shutdown; same-basename folder
contains three worker logs, beat log, PG log and synthetic effects.jsonl.
Final report asserts beat_schedule_only_batching=PASS from actual scheduler log.
Real Redis7.4.9 / PostgreSQL17, Celery solo worker (Windows), eager=False.

1. Pending group persisted before stopping first worker; no AgentTurn/model call.
   After marking it due while worker was down, replacement worker plus real beat
   processed it exactly once: one completed turn, one reply, one mock send.
2. Two additional real due-task dispatches completed without another effect.
3. Second group admitted, pending atomically cleared, mock classification held.
   Worker process tree force-stopped at this boundary. Replacement worker plus
   repeated due tasks and duplicate inbound did not replay it: preparing turn
   retained, duplicate returns skipped_preparing, no second reply/send. This
   proves conservative no-replay, not automatic repair of an uncertain request.

Observed effects: classification/reply/transport for recovered group, then only
classification for interrupted group; two turns and one outbound total.
Final ports PG50069/Redis50070, own temp zani-quality-gate-16hpfx3j. Worker/beat
process trees stopped in finally, Redis shutdown and pg_ctl stop logged; runtime
exit0 and temporary directory removed. No other processes stopped.

First probe1795072554567784900 also passed recovery assertions and cleaned its
PG60982/Redis60983, but beat used inherited schedule name inbound-message-batches.
Retained its report/logs. Corrected harness via Django CELERY_BEAT_SCHEDULE override
and added actual schedule-log assertion; final run above proves only batch-recovery
was scheduled. No production fix or weakened assertion. Redis reduced maxclients
to3168 due Windows file-descriptor limit; local drill completed without impact.

SHA256 final probe: 6efda25b4d7d13b87205676a78e5113f74ba03a0951349e18e320a784ade5191.
SHA256 final JSON: 100af88a87e600431bedca198b8dc34c1478eb1a31cf07f3c9aa0359e737c606.
This closes isolated real worker-restart evidence, superseding the earlier local
restart gap only. Does not certify Linux prefork/systemd rollout, Redis loss or
visibility-timeout redelivery, real-provider uncertain delivery, production
throughput, or live-model acceptance. No commit/push. No further heavy repeats
started after coordinator resource warning; all owned probe resources released.
Only probe and this evidence changed in this request; existing concurrency test
from the previous request and all foreign WIP preserved. Product contracts have
no behavior change; this section records the narrower new verification boundary.

## Private server acceptance on 1 Dec 2026

The private QA instance runs on the existing CRM host with loopback ports, disposable SQLite and PostgreSQL 17, fixtures and mock providers. The public CRM remained on release 20261128-candidate-e504edbc. Backend, worker and beat PIDs were unchanged, and the public readiness endpoint returned 200.

- The existing instructions now include a concrete customer intake example. The response mode and response variation hints explain what an administrator can try and what the setting changes. Russian, Kazakh and English dictionary keys were checked together.
- An SQL filter for protected booking contact answers also removed ordinary messages that had no JSON flag. The corrected query keeps unmarked and explicitly unprotected messages. The regression verifies that the marked input stays excluded.
- Failed agent configuration saves now show the error in the editor save bar or the open unsaved-changes dialog. The entered values remain available for a manual retry. Other areas continue to use the shared recovery notice.
- The Inbox shows a single creation error in the active client surface. Client replacement shows the error inside its confirmation dialog so the confirmation remains actionable on mobile. Long queue action labels wrap in the narrow column.
- The E2E runner preserves the virtual environment interpreter path on Linux. Resolving its executable symlink had switched browser bootstrapping to system Python.

Backend evidence for the package before fixes: 95 tests passed. The expanded 44-test run identified two language and memory failures and had one PostgreSQL-only skip. After the filter fix, the isolated PostgreSQL 17 check passed 62 tests with system checks and migration drift clean. The isolated SQLite dependent run passed 86 tests, including inbound batching. The five focused runner checks passed. The numbers overlap across suites.

Browser acceptance covered 90 distinct scenario and viewport combinations, 45 desktop and 45 mobile. The broad run reported 64 passes and six failures. Targeted reruns covered the failed paths with revised selectors or fixes and passed. An administrator explicitly saved the customer profile and action settings on both viewports. The same test chat request reached the mock provider at the original length limit and showed a handoff decision without calling the provider at the lower limit. The Inbox verified pause/resume, message and draft history, queue actions, customer links, manual confirmation, and recovery after API errors. Inspected desktop and mobile screenshots include instruction help, save feedback, the overdue handoff label and client replacement recovery.

The final `npm run build` and `npm run check:bundle` passed on the server. The dictionary has 8,852 keys across RU, KK and EN. TypeScript, the app and the widget built successfully. The app shell remained under 400 kB and three larger chunks retain the existing bundle warning. The verified private instance and its fixture data were removed after the run. Public CRM readiness still returned 200 and web, worker and beat retained their original process IDs.

Build logs, browser outcomes, the verified source manifest and screen captures are kept in `output/ai-agents-server-20261201`. The browser coverage manifest records the latest outcome for each scenario and viewport. Mock-provider validation checks settings and policy enforcement. Response quality from a live model and real messenger delivery require separate evidence.

## Agent setup templates and appointment checks on 2 Dec 2026

The editor shortens both automatic creation labels to «Автоматически» without changing policy values. The client agent creation modal saves neutral role, instruction, reply rules and handoff conditions with the selected interface language. The bot stays in draft and starter text grants no task, booking, move or cancellation tools.

The editor template route `/app/ai-agents/:id/templates` offers business, clinic, support and internal CRM scenarios where applicable. It is linked from the relevant text fields. Applying an example or AI draft changes one field and returns to its editor section. Saving remains explicit. The assistant is scoped to the selected bot and to the admin’s brief. Failed generation leaves the brief available for retry. No CRM records are sent to the provider for drafting.

The distinct backend cases cover exact client selection and slot rechecks, replay prevention, cancellation after a delivered exact code, protection of paid visits and clarification when the client has two visits. These use isolated data and fixture transport. Live customer responses and messaging delivery are outside this run.

The isolated Linux server candidate passed 36 backend tests across instruction drafting, agent creation/configuration, booking and appointment changes. Django system and migration-drift checks passed. Four Chromium results passed across desktop and mobile for administrator creation, template application, generated-draft retry and saved action settings. Two further template results passed with RU, KK and EN rendering and overflow checks. The server build used the existing PostCSS and Tailwind configs. Local production build and bundle budget passed at 8,885 i18n keys. Both screenshots were inspected and the tested form actions remained reachable on desktop and mobile.

Logs are in `output/ai-agents-server-20261201/followup-server-*.log`. Browser results are `browser-templates.json` and `browser-templates-locales.json`. The exact product source is pinned by `followup-server-sha256.txt`. The temporary server directory was removed and public readiness returned HTTP 200. No public deployment, working database changes, commit or push for this follow-up. Shared branch HEAD advanced independently from `9a646bea` to `0c57e366` in WhatsApp setup only. The outgoing branch includes other work and the tested agent snapshot includes existing uncommitted dependencies.

## Shared agent template catalog on 2 Dec 2026

The user's follow-up replaced the earlier per-agent template editor with a shared text library. The separate lazy-loaded route is `/app/ai-agents/templates`. The previous ID-based template URL redirects to the library. The editor sidebar and fields no longer contain template controls. The «ИИ-агенты» header opens the catalog, and the catalog has a return link. The library reads static RU/KK/EN content and copies text through the browser clipboard. The previous draft-generation endpoint was private to the removed implementation and has no remaining caller. Starter profiles still use the neutral business text.

The catalog groups agent instructions, response and handoff rules, and knowledge examples. WhatsApp guidance distinguishes customer text, a usable voice transcript and text extracted from attachments. It gives a response for missing content. The content change does not alter YCloud or agent execution settings.

On the isolated server, 12 backend tests for agent scenario and configuration passed, along with Django checks and migration drift. Four browser combinations passed for catalog and starter-profile behavior on desktop and mobile. The catalog checks proved the legacy redirect, no agent/profile requests, clipboard, category navigation, the separate entry point and RU/KK/EN layout. After waiting for the heading before capture and shortening the desktop shell title, both catalog scenarios passed again. The final desktop and mobile screenshots were inspected. The production build, app and widget output, translation parity and shell bundle budget passed. The bundle still reports four chunks over its informational 500 kB warning threshold.

Evidence lives in `output/ai-agents-server-20261201` under `catalog-browser.json`, `catalog-browser-visual.json`, `catalog-desktop.png`, `catalog-mobile.png`, `catalog-visual-server-sha256.txt` and the catalog logs. Both private runners were removed and public readiness returned 200. The working CRM did not receive this catalog. No Git publication from the shared working branch.

## Test chat invalid classification on 3 Dec 2026

Prior preview acceptance → reproduced HTTP 503 `invalid_qualification` on agent 20 with and without prior turns → reuse the Inbox clarification for malformed classifier output in preview. Scope is the test-chat API, with no live messaging, CRM writes, migration or deployment. Base `48a797dc`, branch `codex/patients-list-reference`. Verify the exact phrase followed by a successful next turn, diagnostic metadata, unchanged provider-outage handling, permissions, tenant scope, booking and handoff behavior. Use isolated Django checks and the existing preview API entry point.

Local commit `aa18241c` returns HTTP 200 and a localized clarification without handoff after a rejected classification. The existing explanation indicates fallback and the response carries the classification log ID and provider state, without exposing model output. A provider outage still returns 503. Isolated Django verification used `scripts.codex_verify.isolated_runtime` with SQLite and fixture providers. `manage.py test apps.bots.tests_preview.AgentPreviewTests.test_invalid_qualification_returns_clarification_and_preview_can_continue -v 1` passed (1). `manage.py test apps.bots.tests_preview apps.bots.tests_customer_grounding apps.bots.tests_customer_safety apps.bots.tests_automatic_booking apps.ai_core.tests_quality apps.conversations.tests_ai_behavior_boundaries -v 1` passed (83). `manage.py test apps.ai_core.tests_prompt_preferences -v 1` passed (4). `manage.py check`, `manage.py makemigrations --check --dry-run` and task diff hygiene passed. Browser reproduction on the original server confirmed the failure, while the fixed candidate was exercised through the real Django preview route in isolation. No post-fix browser, live-provider test or deployment in this scope. After fetch, the outgoing range has 28 commits, including 27 preceding commits outside this change. No push or CI. Existing staged changes were preserved.

## Simpler local agent setup on 3 Dec 2026

Prior local audit of every editor section → owner approved one business-instructions field, visible CRM sources, clearer preview outcomes and name-only creation → reuse the existing editor, scoped public catalog, save boundary and preview. Base `aa18241c`, canonical PlatformaCRM, branch `codex/patients-list-reference`, with pre-existing work in UI, locale, tests and AI files. Preserve saved legacy profile text and authorizations. Verify notes reach the reply prompt, CRM sources are scoped to business and branch, preview outcomes match execution, and name-only creation makes a draft. Use isolated backend and browser checks, types, translations and build. Local only.

The customer-agent editor now adds business notes to the existing saved profile. The knowledge tab reads catalog and schedule counts through the agent management-sources endpoint using only allowed branches. The preview API returns the outcome separately from the transcript and its explanation. The creation modal creates an Inbox draft from one non-blank name. Its recoverable error appears once, in the form.

On disposable SQLite, `manage.py check`, `manage.py makemigrations --check --dry-run` and `manage.py test apps.bots.tests_preview apps.bots.tests_customer_grounding apps.bots.tests_configuration apps.bots.tests_readiness apps.bots.tests_scenarios apps.ai_core.tests_prompt_preferences apps.bots.tests_automatic_booking -v 1` passed, 63 tests. Browser checks used the current checkout, dedicated ports, fixture accounts and mock providers. The default browser startup limit expired during migrations. The retry used a longer timeout and passed 15 of 16 desktop/mobile cases. Desktop create-retry exposed a duplicate alert, which was fixed before the matching mobile check passed. The desktop create-retry passed the focused rerun in a fresh disposable runtime. In total, 16 distinct desktop/mobile cases passed across the two runs. Browser and build artifacts are under `output/ai-agent-setup-local-20261203`. No real messaging or working data writes.

Frontend `tsc -b`, `npm run build` and the app-shell bundle budget passed. App and widget built, and the build validated 9047 translation keys across RU, KK and EN. Bundle reporting lists four chunks over the informational 500 kB threshold. Screenshots of the name-only modal, single instructions field and mobile preview explanation were inspected. Verified in the local working tree, with no commit, push, CI or deployment for this scope.

## Local overview, instructions and actions from the references

Prior one-field setup → owner approved the references for Overview, Instructions and Actions → restore the saved customer instruction, group booking and handoff controls, and expose existing activation/pause with server readiness. Scope is the canonical working tree at `aa18241c` on `codex/patients-list-reference`, with pre-existing changes in the editor, backend, translations, tests and documentation. Preserve deployed contracts, agent configuration, legacy modes, channel bindings and action permissions. Verify profile and setting round-trips, name-only creation, blocked and successful activation/pause, booking field defaults on explicit opt-in, all locales, and desktop/mobile fit. Reuse the atomic configuration and authorized lifecycle APIs. Local disposable fixtures, mock providers, focused Django tests, frontend build, screenshots and browser checks. No publication or server deployment.

The editor now opens Overview after creating a name-only Inbox draft. Overview separates configured reply mode, activation and booking authorization, and uses the existing lifecycle endpoints. Instructions restores the saved system prompt and keeps role, rules and notes independently reachable. Actions keeps the four functional groups, enables FIO on explicit opt-in for a new intake, and leaves stored fields and legacy mode unchanged on opening. A diagnostic boolean identifies older channel-level actions without returning channel settings. The configuration save preserves unedited profile rule arrays and metadata.

Isolated Django `manage.py check` and `manage.py makemigrations --check --dry-run` passed. A scoped run of `manage.py test apps.bots.tests_configuration apps.bots.tests_readiness apps.bots.tests_readiness_diagnostics apps.bots.tests_preview apps.bots.tests_automatic_booking apps.bots.tests_appointment_change apps.bots.tests_scenarios -v 1` passed 67 tests. After adding the channel-mode diagnostic, `manage.py test apps.bots.tests_readiness_diagnostics -v 1` passed 10, including the new sanitized boolean contract. `npm run build` and `npm run check:bundle` passed on the final code, including type checking, 9121 RU/KK/EN keys, app and widget builds, and the 400 kB app-shell budget. Four large chunks remain informational bundle warnings.

The main isolated Playwright run with desktop and mobile Chromium passed 20 cases. This includes the three action locales, keyboard and accessibility checks, explicit activation and pause, retry after activation failure, protection of unsaved drafts, persistence and rollback, name-only creation, and explicit migration of legacy action settings. The browser CLI was restarted with unambiguous project arguments after an initial parse error before any test ran. The first compatibility run passed the full Inbox profile test and identified two stale assertions after the layout change. One still expected an empty notes field under the full-instruction label, and the other clicked the disclosure without checking whether it was already open. The corrected preview and draft scenarios passed all four desktop/mobile rechecks. In total, 25 distinct browser cases passed. Logs and inspected screenshots are under `output/ai-agent-ref-implementation-20261203`, with `overview.png`, `instructions.png` and `actions.png` at the top level. Local working tree only. No commit, push, CI, deployment or real provider traffic in this scope.

## Local CRM knowledge gaps and test-chat walkthrough

Prior CRM totals and preview labels → approved Knowledge and Test Chat references → show branch-scoped CRM gaps and permitted management routes, then exercise a catalog price, selection of an available slot with the configured name prompt, and an explicit human request. Reuse the management endpoint, shared catalog/scheduling, preview, booking selection and safety rules. Scope is the canonical tree at `aa18241c` on `codex/patients-list-reference`, preserving existing local editor and integration changes. Preview effects are limited to existing AI logging; verify no CRM writes or messaging, invalid and cross-user selections, no-data and permission states, unchanged provider failure, live handoff admission, desktop/mobile and build. Use disposable fixtures and mock providers. Local only.

The CRM summary now exposes missing prices, specialists, addresses and opening hours by visible branch, with management routes gated by their existing permissions. It checks seven business-local calendar days and preserves the API's separate `hours_today` count. Preview reports the saved configuration, grounds the price in the selected CRM catalog, rechecks a selected slot against current availability, and shows the configured contact request or the reason for handoff. Signed offers expire after 15 minutes and are bound to the agent, operator and runtime configuration. Booking and handoff stay simulated. The existing explicit-handoff rule now recognizes the same Russian request with a trailing «пожалуйста». No model, migration, permission or environment setting changed.

Isolated SQLite and provider mocks passed `manage.py check`, `manage.py makemigrations --check --dry-run`, and all 79 tests in `apps.bots.tests_preview`, `apps.bots.tests_customer_grounding`, `apps.bots.tests_customer_safety`, `apps.bots.tests_automatic_booking`, `apps.bots.tests_booking_terms` and `apps.conversations.tests_ai_behavior_boundaries`. Tests include branch scope, missing and inactive data, unavailable/stale and cross-operator selections, price source, name collection, explicit handoff and unchanged CRM records from preview. `npm run build` and `npm run check:bundle` passed for the app and widget. The app shell passed its budget and Vite reported four informational chunk-size warnings. Logs are under `output/ai-agent-knowledge-preview-20261203`.

All six Playwright cases passed on desktop and mobile Chromium. The run filtered `ai-agent-explanations.spec.ts` and `ai-agent-settings-certification.spec.ts` to the CRM gaps and saved preview scenario, Russian per-turn explanations and history, and persistence of the CRM source switch. The walkthrough retrieved a consultation price from the CRM at 8,000 KZT, selected an available 09:00 slot, prompted for surname and given name, and reported the explicit operator request. Earlier runs exposed fixture conflicts with seeded appointments and an assertion for the former opening-hours label. The final run used a separate disposable branch and the updated label assertion. Browser evidence is in `browser-final.log` and `browser-final/`, with reviewed copies `knowledge.png`, `test-chat-intake.png` and `test-chat-mobile.png` at the output root. Work is local at the stated dirty checkout snapshot. No commit, push, CI, deployment, working database migration or real provider call in this phase.

## Local dry-run booking confirmation after contact details

Prior verification stops at the name prompt → the next preview turn has no pending selection and can reach generic classification → carry the exact slot through a signed continuation and use the existing intake parser, terms and availability checks to show a simulated confirmation. Scope is the dirty canonical checkout on `codex/patients-list-reference` at `aa18241c`. Preserve existing settings, live booking and write paths. Verify correct slot and time, invalid data with retry, stale slot/configuration, cross-operator denial, no data sent to the AI/provider for the intake turn, no client/visit/conversation/message/notification writes, browser flow and build. Local, disposable fixtures and mock providers only.

The intake token carries the selected slot and no contact details. The same operator can retry invalid input with that token. Before showing the simulated confirmation, the preview checks current configuration, visible branch, service terms and availability. Confirmation uses the slot in business-local time. Entered details are kept out of later browser requests and the intake turn bypasses generation and AI logging. No migrations, working DB operations, live provider calls, CI or deployment in scope. `npm run build` and `npm run check:bundle` passed. Four chunk-size warnings were informational and the app-shell budget passed.

`manage.py check`, `manage.py makemigrations --check --dry-run`, and the focused `apps.bots.tests_preview.AgentPreviewTests.test_preview_price_and_booking_confirmation_without_crm_writes` passed in the isolated runtime. The test selects the second option at 09:30, rejects incomplete data, accepts the synthetic three-part name, and compares CRM and AI log counts before and after the simulated continuation.

The dependent run passed all 47 tests across `apps.bots.tests_preview`, `apps.bots.tests_automatic_booking`, `apps.bots.tests_booking_terms`, and `apps.conversations.tests_ai_behavior_boundaries`. It covers the invalidated continuation after changing the configured contact fields, price or availability, plus a different operator attempting to use the token.

The first browser run passed the two Russian preview-history cases. Both confirmation cases reached the visible simulated result for 5 December 2026 at 09:30. The assertion still expected an updated introductory phrase while the running Django process served the prior wording. The recheck tests the actual confirmation, exact selected time and no-write statement independently of the introductory copy.

The recheck passed the complete `ai-agent-explanations.spec.ts` booking scenario on desktop and mobile Chromium. It compared the confirmation to the second option at 09:30, queried CRM for visits before and after, and checked that the next preview request omitted the submitted name. The results are in `output/ai-agent-booking-confirmation-20261204/browser-recheck.log` and screenshots `confirmation-desktop.png` and `confirmation-mobile.png`. Backend and build logs are in the same output directory. Changes and evidence remain local in the working tree. No commit, push or deployment.

## Local Inbox booking through synthetic WhatsApp inbound

The previous dry run confirmed the selected time without a CRM write. Evidence gap for this phase is the write through the ordinary Inbox pipeline. Run signed YCloud-format WhatsApp messages through the existing webhook and eager worker in a disposable test database at `aa18241c` on `codex/patients-list-reference`. Use saved agent settings, CRM scheduling, outbox and appointment services. Replace AI responses and the YCloud HTTP call with deterministic fixtures and block network access. Verify zero visits before the required name, exactly one linked client and visit on the second slot after entry, one confirmation in the test outbox, and no duplicate effect from redelivered provider events. Read back through the normal Inbox and CRM APIs. Production code and working databases are outside this verification scope.

The sequence through the real signed webhook returned a catalog price of 8,000 KZT, offered three free times and accepted option 2 for 5 December 2026 at 09:30 (`Asia/Qyzylorda`). The visit count stayed at zero after slot selection and a one-word name. After the valid synthetic full name, the booking created one client and one 30-minute consultation linked to the conversation, service, specialist and branch. The same event and another event ID for the same WhatsApp message left one client, one visit and one confirmation. The two existing Inbox read endpoints and the CRM appointments endpoint returned the matching records. The fake YCloud transport accepted five text replies in the whole dialogue. Exactly one was the post-booking confirmation, and the network guard recorded zero connection attempts during the scenario.

The disposable SQLite run passed 46 tests for the rehearsal, WhatsApp contact intake, automatic booking, booking terms and YCloud webhooks. A focused repeat against the two APIs used by the Inbox page passed. The first standalone repeat did not activate Django's `test` settings and tried to resolve the in-memory broker URL as a result backend. The repeat with the normal test settings passed using a cleared copy of a verified disposable fixture. Django reported a migration hint for pre-existing `medical` model changes in that checkout. No product code or schema changed in this phase. Browser UI, physical WhatsApp delivery, deployment and CI are outside the local evidence. The runner, `backend.log`, `inbox-api-recheck.log` and `proof.json` are in `output/inbox-whatsapp-booking-20261204`.

## Local guided setup and Inbox diagnostics

Existing readiness, preview, summary and CRM source counts → owner approved the four local UX improvements → add one actionable launch step, replayable guided scenario outcomes, scoped handoff categories and scoped catalog links. Preserve saved settings and all write guards. Canonical `codex/patients-list-reference`, HEAD `aa18241c`, with pre-existing staged, unstaged and untracked changes. No schema, permissions or external delivery changes. Verify tenant/branch scope, blank and historical handoffs, listing filters, management entity targets, preview replay/no writes, frontend build and reachable desktop/mobile flows in a disposable DB.

The launch step derives from saved readiness and reply mode. Booking diagnostics remain separate. The guided preview checks the catalog source for price, offer/name/exact-date-time stages for booking, and the explicit customer handoff reason. It retains the previous outcome in the editor session across an instruction save. The CRM source endpoint returns permitted gap targets, with direct links for one target and a list of affected targets for several. Inbox overview counts and deep links share the same classification of open handoffs. Unknown stored reasons stay in the general group.

Isolated SQLite passed 48 tests across `apps.bots.tests_preview`, `apps.bots.tests_readiness_diagnostics` and `apps.bots.tests_customer_safety`. A focused repeat verified the selected-time response field and passed with Django system and applied-migration checks. `npm run build` and `npm run check:bundle` passed for the final frontend. The first browser pass hit a cold-start login timeout and a stale instruction-field locator. The desktop recheck and existing explanation checks on both viewport sizes passed. The added mobile walkthrough required opening the compact sections menu before selecting Instructions. Logs are under `output/ai-agent-guided-setup-20261204`.

Four distinct Chromium cases passed across desktop/mobile runs. The guided flow covered the launch link, a direct branch editor, the list of services with missing prices, all three scenario checks, comparison after saving an edited instruction, no new visit in simulation, and the handoff link's agent and reason query. The browser handoff summary used a fixture response, while backend tests checked actual counts and role, branch and tenant scope. Visual evidence includes `knowledge-gaps.png` and `preview-checklist.png`. Dev frontend and backend recovered after restarting the local launcher. It reported already outstanding working-database migrations, which were left untouched. No commit, push, CI, deployment or live provider calls.

## Local preview recovery on a provider failure

Previously verified guided preview → dev agent 19 returned HTTP 503 on its named price and booking prompts → recover explicit CRM-backed simulations from typed AI client errors. Verify exact price, configured booking and signed intake, disabled booking, inaccessible sources, unmatched requests, zero CRM side effects and the two guided prompts in ordinary dev. Scope is the authenticated preview only. Canonical branch `codex/patients-list-reference`, base `aa18241c`, with existing staged and working changes. No production, live Inbox, messaging or migration changes.

The reproduction used the demo CRM PostgreSQL and the real authenticated preview view in a read-only transaction. One manual request to the configured OpenRouter model captured upstream HTTP 401 during qualification, then the real endpoint returned 200 with the scoped catalog price from service 82 (5,000 KZT). The same provider rejection was injected for the booking repeats. Saved configuration returned 200 and an explicit disabled-booking status. The same agent with booking and name intake enabled only in memory offered real demo schedule slots, requested the name after selection, and confirmed 05.12.2026 at 08:00. No appointments, conversations or messages were added, and the persisted settings matched their starting values. Logs and reproducible commands are in `output/ai-agent-guided-setup-20261204/preview-provider-agent-19.log` and `replay_dev_preview_provider_recovery.py`. The Chrome extension was disconnected, so the post-fix dev repeat used the backend endpoint.

Isolated SQLite `check_preview_provider_recovery.py` passed 19 focused and 79 affected tests across preview, customer safety/grounding, automatic booking, readiness, and Inbox behavior boundaries. `manage.py check`, migration drift/applied checks on the isolated DB, app/widget `npm run build` and `npm run check:bundle` passed. The first dev harness sent a blank optional token and received validation 400; omitting that token matched the UI contract. The first isolated fast runner missed the settings module and was corrected before verification. OpenRouter still requires valid local authorization for model-generated results. Scope is local working tree only, with no working-DB migrations, commit, push, CI or deployment.

### Live-model test chat in Chrome on 4 Dec 2026

After the owner replaced the local OpenRouter key, `/api/v1/key` and a synthetic `openai/gpt-4o-mini` completion succeeded. Chrome then opened agent 19 against the local PostgreSQL dev instance with `businesses.0017–0018` applied. The price checklist passed 1/1 at 5,000 KZT with the CRM service source. A temporary draft configuration enabled booking and name intake. The agent offered actual demo slots, requested the test name after option 3, and simulated confirmation for 05.12.2026 at 08:30. The booking checklist passed 3/3. The price and initial booking explanations both identified the live `openai/gpt-4o-mini` response. All four preview POSTs returned 200. Price took 37.2 seconds and briefly showed a connectivity banner while pending. Request evidence is in `output/local-dev/backend.log` at 156514, 156588, 156596 and 156598.

The original disabled processing, automatic sending, booking and client intake settings were restored and checked in PostgreSQL. The agent remained a draft with zero active channels, zero conversations and zero messages. The business appointment count remained 32. The browser stayed on the existing agent profile. This was local browser verification of the test chat with demo data. It added no product code, deployment or external messaging.

## Local parity of Test Chat and Inbox decisions

Live-model preview and dry-run booking were verified on `aa18241c`. The current audit found independent history, escalation and failure paths. Scope is shared decision policy with isolated test dialogue memory, simulated handoff and actions. Preserve saved configuration, existing Inbox write guards, agent setup on drafts and CRM scope. The canonical checkout is `codex/patients-list-reference` with existing changes in the affected modules and elsewhere. Verification will compare the actual Inbox and preview on the same fixture inputs and test permission denial, provider failures, no effects and the reachable preview UI. Use a disposable database and deterministic providers.

Test Chat and Inbox share turn admission, classification outcomes, model-failure decisions, reply preparation and CRM action authorization. Preview uses the same saved policy and a bounded synthetic history. It uses the active WhatsApp channel when available, then the first active channel, and supports a draft rehearsal without channel delivery. A signed per-user, per-agent test session carries the handoff and safety state. A provider error on either model stage stops the test with a staff handoff and the configured simulated customer notice. Invalid classification still yields a fixed clarification. After a handoff, the test can be reset. Tasks and new bookings are reported as simulated. An existing visit requires a verified Inbox identity for automatic changes. The stock Inbox timers, delivery and live identity are outside the text rehearsal.

Isolated Django system checks and migration drift/applied checks passed. The dependent suite passed 148 tests across preview, permissions, customer safety, CRM grounding, booking terms and intake, existing visit changes, runtime configuration, batching, memory and Inbox boundaries. Paired fixtures verified memory on and off, configured handoff, provider errors during both stages, the call limit, authorized task simulation and revoked consent. CRM and Inbox counts remained unchanged across preview requests. The broad test initially surfaced a stale test double that returned a namespace where the reply service expects an AI result dataclass. The fixture was corrected and its privacy assertions were retained. Exact modules and results are in `output/ai-agent-guided-setup-20261204/inbox-parity-django.log` and the runner output.

The isolated desktop and mobile browser checks covered the CRM price, selecting a slot and receiving a name prompt, simulated confirmation for the selected time, reset after handoff, model outage and the saved instruction comparison. No visit appeared in the fixture CRM. Six additional browser cases checked explanations, safety pause and reset, and layout in RU/KK/EN. The browser fixture uses structured AI test responses and an ephemeral data-protection key. Initial browser runs exposed the old unstructured mock and missing test key. These were corrected in the disposable fixture. Logs and screenshots are in `output/ai-agent-guided-setup-20261204/inbox-parity*`. Scope is the local working tree. No real customer delivery, CI, deployment, working-database migration or provider acceptance was performed.

The final guided browser rerun passed on desktop and mobile with the revised outage explanation. App and widget build, RU/KK/EN dictionary checks and app shell bundle budget passed. Logs are `inbox-parity-browser-final.log` and `inbox-parity-build-final.log` in the same output directory. Scoped working and staged diff hygiene passed.

### Agent 19 with live OpenRouter in Chrome and isolated Inbox

On 5 December 2026, Chrome opened the existing dev profile and then the comparison copy with ID 19. The source profile was still a draft with processing off and zero active channels. The disposable copy retained the saved profile and demo catalog, enabled processing and auto replies, and used a synthetic WhatsApp channel. No source database settings were changed. The live OpenRouter route was limited to `openai/gpt-4o-mini` and the only messages and data used came from the synthetic test and demo fixtures.

The exact same three messages produced the same outcomes in Chrome Test Chat and Inbox. The named consultation returned 5,000 KZT from service 82. The follow-up «А сколько она стоит?» yielded «Уточните, пожалуйста, чем я могу помочь.» in both. Classifier logs 3 and 6 contain the same three messages on that second turn, including the original service name and the previous price reply. The classifier route ended in `clarify_request`; no reply-generation request was made for this follow-up. This leaves a context-resolution gap for a pronoun-only follow-up. The explicit administrator request triggered `human_request` on turn three without a new provider call. Both views displayed the handoff notice and paused AI.

Each mode made three successful OpenRouter calls. Inbox captured three local transport invocations with zero external sends, modelled delivery so the prior reply could enter memory, and created zero clients, visits or tasks. Read-only verification of the source kept the profile digest and counts unchanged (33 visits, zero linked tenant conversations and messages). The runner and proof are under `output/ai-agent-guided-setup-20261204/live-inbox-comparison`. Files include `inbox.json`, `model-context.json`, `backend.log` and `source-integrity.json`. The first setup attempt used a read-only model property as a seed argument and stopped before serving the fixture. The next attempt used the persisted settings field and completed.

### Full Test Chat run on agent 19 and its Management data

On 5 December 2026, ran 33 cases on a disposable copy of local agent 19 at `aa18241c` with the current working-tree changes. The matrix started with the unchanged saved draft and compared the actual CRM sources endpoint between the source and the copy. It retained the branch, service offers, staff assignments, shifts, rooms and one anonymous busy interval from the current availability window. A contact-like string was redacted from one room description before provider calls. One branch had no address and there was no published agent knowledge. Tests that needed active processing, booking, an updated instruction, or visible knowledge enabled those capabilities only in the disposable copy. No working database migrations, product code changes, commits, pushes or deployments.

The live-provider matrix passed 25 checks, surfaced seven gaps and left the downstream live booking confirmation blocked by classification. The two named prices (5,000 and 0 KZT), 08:00–21:00 opening hours and all four assigned active specialists passed. The unknown service, address, parking and discount checks returned a clarification or lack of confirmed data without inventing facts. The address prompt itself received a generic clarification. Greeting, identity, off-topic filtering, prompt-safety handoff, unverified existing-visit review, explicit operator handoff/post-handoff pause/reset, memory disabled, synthetic knowledge visibility and hiding, instruction update, controlled provider timeout, foreign user denial and size limit passed.

The live gaps were the catalog list, 30-minute duration, EN and KK answers to the named price, the pronoun-only price follow-up, explicit handoff for one private-record phrasing, and automatic booking offer. For catalog, duration, EN/KK price and the follow-up the classifier gave nominal business intent at confidence 0.0. In the follow-up it included the correct service name. The private-record request generated a generic clarification and returned no private data. For the booking request, the classifier identified the service and date at confidence 1.0 but set human review on a routine appointment request, so the server clarified rather than opening booking. A second live phrasing also clarified.

The downstream control injected only a valid qualification. The real model then ran reply generation and the server offered three slots. All matched CRM availability by date and specialist. Selected option 2 for 6 December 2026 at 08:00 with Boris. The chat requested a full name, rejected a surname alone and simulated confirmation for the same slot after the synthetic full name. Follow-up booking steps used server validation with no model call. The original live booking gap remains. No preview created a client, visit, task, Inbox dialogue, message or notification. The baseline client and visit in the sandbox represented the anonymous busy interval.

Chrome confirmed the CRM source summary, the catalog price and its service link, the opening hours, the list of four specialists in a fresh test, and handoff with input disabled and reset available. In the same dialogue immediately after a named consultation, the general specialists question returned its two assigned doctors instead of the full branch list. The screenshots were not required. There were 31 successful OpenRouter calls in the matrix, two in the booking control and eight from Chrome. The runner and machine-readable proof are under `output/ai-agent-guided-setup-20261204/full-preview-agent-19` in `matrix.json`, `summary.json`, `management.json`, `booking-recheck.json`, `chrome-api.log` and `integrity.json`.

### Ordinary booking and contextual price on agent 19

Prior result: live classification blocked the booking offer and a price follow-up. This local code slice reuses their shared Inbox and preview decisions. Verify that a routine booking can offer CRM slots on the requested date and that a clear service reference uses the current scoped price. Keep the saved business rules, memory switch, configured handoffs and CRM permissions. Focused regressions cover the observed model payloads, ambiguous and unavailable context, and booking approval boundaries. Then run the dependent Django suites and the authenticated agent 19 preview with real OpenRouter on a disposable Management-data copy. Use simulated booking, zero external messaging and source integrity checks. Base `aa18241c`, branch `codex/patients-list-reference`, affected files already contain local work.

The baseline failed both focused cases. An ordinary new booking with the generic review flag now reaches an availability-only reply. The server searches the exact ISO date and checks availability in the existing schedule. The offer itself never invokes CRM creation. Verified configured handoff still takes priority. A price follow-up uses the previous customer message to select a unique service from the current scoped catalog. No price is inferred from a previous answer. Missing, ambiguous or disabled context does not produce a price source. On the first live rerun the named price starter also reproduced confidence zero, while the follow-up and booking passed. The final change also routes this named price pattern to catalog verification.

The final authenticated `POST /api/bots/19/preview/` matrix ran 35 cases with 30 passes and five gaps, with 34 live OpenRouter stages on `openai/gpt-4o-mini`. Both the named price and «А сколько она стоит?» returned 5,000 KZT from service 82. With memory disabled the follow-up produced a clarification and no source. Booking produced three options matching the requested date and the respective specialist's availability. Option 2 was Boris on 6 December 2026 at 08:00 Asia/Qyzylorda. The chat required a full name, rejected a surname alone and simulated confirmation for that same option. The classifier and reply used the real model. Selection and name validation used the existing server workflow. The explicit operator request still handed off and paused the session.

The five open checks are the service list, duration, the English price reply, wording of the Kazakh price and handoff for the tested private-record phrasing. The Kazakh reply used the correct service and 5,000 KZT but returned «теңге бастап» where the test expects «теңгеден». The private-record request disclosed no private data. The source profile fingerprint and counts remained identical (33 visits, zero conversations and messages). The copied environment added zero clients, visits, tasks, notifications, conversations or messages during preview. Booking was enabled only on the disposable copy. No external messaging, working-DB migrations, CI, deployment, commit or push. Logs, `matrix.json`, `availability.json`, `integrity.json` and the product-file digest are under `output/ai-agent-guided-setup-20261204/booking-price-final/`. The prior rerun and baseline regressions are retained under `booking-price-repair/`.

Final isolated Django verification passed the three targeted regressions and 150 affected tests across preview, customer safety and grounding, booking, configuration, batching, memory, Inbox boundaries and appointment changes. `check`, `makemigrations --check --dry-run` and `migrate --check` passed. Two earlier dependent attempts encountered the concurrently added Medical signing migration before the source and disposable schema agreed. The final isolated run applied that migration to the fixture and did not touch Medical source. See `django-final.log`. The authenticated preview API was the acceptance surface for this backend change.

### Catalog, localized prices and private-record handoff on agent 19

The prior live matrix passed 30 of 35 checks. Reuse the shared Inbox and preview route to close the five observed cases. Verify scoped service names, unambiguous branch duration, English price under the generic review flag, Kazakh minimum-price wording, and explicit third-party record handoff before sending any content to a model. Preserve configured handoffs, published-source boundaries, contextual price and simulated booking. Check catalog/branch visibility, ambiguity and absence, purchase and disclosure boundaries, plus the affected Django suites and the unchanged 35-case live preview matrix on a disposable copy. Base `aa18241c` on `codex/patients-list-reference` with pre-existing local changes. No working-database writes, real outreach, or publication.

Final authenticated `POST /api/bots/19/preview/` passed all 35 cases with OpenRouter `openai/gpt-4o-mini`. The list returned both active demo services, and the consultation duration returned 30 minutes. Both localized price checks cited service 82 and returned «from 5 000 tenge» and «5 000 теңгеден бастап». An explicit third-party appointment and phone request yielded `private_record_request` and a simulated staff handoff before any model call. The ordinary administrator request, pause, reset and simulated recovery after a controlled provider failure also passed.

The contextual price and full booking regression passed. The server validated all proposed options against the requested date and assigned specialists, asked for a full name, and simulated confirmation of option 2 on 6 December 2026 at 08:00 after rejecting a surname alone. The matrix recorded 37 live model stages. Source profile and Management fingerprint, 33 source visits, and zero source conversations or messages remained identical. The disposable database gained no visits, clients, conversations, messages, tasks or notifications. Scope is the authenticated Test Chat API and the disposable data copied from the saved profile and Management. No external messaging or publication. Raw evidence is under `output/ai-agent-guided-setup-20261204/catalog-safety-final/` in `matrix.json`, `availability.json`, `summary.json`, `integrity.json` and `product-snapshot.json`.

Isolated Django verification passed four focused tests and 153 affected tests across preview, customer safety and grounding, booking, runtime, batching, memory, Inbox behavior and appointment changes. `check`, `makemigrations --check --dry-run` and `migrate --check` passed. The focused tests covered branch visibility, differing duration across branches, disabled CRM sources, localized price under the generic review flag, a specific saved handoff rule, and matching third-party privacy routing in Test Chat and Inbox. See `django.log` in the same evidence directory.

### Agent 19 Inbox and Test Chat comparison for the five cases

The prior live preview closed the five cases. Compare the identical questions on the authenticated preview endpoint and the actual local Inbox processing path using the saved profile and Management data on a disposable copy. Set the copy to active with a synthetic WhatsApp channel and no calendar writes. Intercept outbound transport and read back Inbox through its authenticated API. Verify identical public replies, scoped source facts, reason and notice for the handoff, zero model calls for the private-record request, and no new CRM visits. Read the source PostgreSQL only and compare its fingerprint and counts. This is a verification slice without product changes.

On 5 December 2026 all five pairs matched exactly, including the saved decision reasons. The two eligible services and the consultation duration of 30 minutes came from the same scoped CRM data. English returned «from 5 000 tenge» and Kazakh returned «5 000 теңгеден бастап», both grounded in service 82. The four business cases made 16 successful OpenRouter calls across both paths using `openai/gpt-4o-mini`. The request for another patient's visit and phone triggered `private_record_request` before any model call. Both paths produced the same fixed manager notice, exposed no private record and stayed paused on the next incoming message.

The five WhatsApp inputs used the local Inbox registration service and automatic pipeline. Inbox replies and state were read back through the authenticated conversation and message APIs. The isolated channel captured five outbound payloads and recorded synthetic receipts. No request reached a messaging provider. The copy started and ended with zero clients, visits, tasks, leads or deals. Source fingerprint, 33 visits and zero source conversations and messages were identical before and after. Relevant product file hashes matched the preceding 35-case run. The runner exited successfully. Evidence is under `output/ai-agent-guided-setup-20261204/catalog-inbox-parity/` in `comparison.json`, `summary.json`, `integrity.json` and `run.log`.

### One saved rule before and after on agent 19

Use the preceding isolated Inbox and Test Chat paths to compare the same demo consultation price question before and after adding one specific handoff rule through the agent editor endpoint. The duration question is a control for the scope of the rule. Use fresh dialogues, live OpenRouter and intercepted transport, and confirm the new rule reaches each classifier. Compare the stored profile fields and CRM counts. Source PostgreSQL access is read-only. This is a configuration rehearsal without product changes.

On 5 December 2026 the authenticated editor endpoint `PUT /api/bots/19/configuration/` saved one new rule in the disposable copy: «Вопросы о цене консультации стоматолога всегда передавай администратору.» The only changed profile field was `escalation_rules_json`, with two rules before and three after. Bot settings remained identical. On the same question «Сколько стоит услуга „Демо: консультация стоматолога“?» both surfaces returned «от 5 000 тенге» before the save and the same fixed staff notice after it. Both classifiers returned the exact new rule and both pipelines selected `configured_handoff`. The duration control returned 30 minutes on both surfaces before and after.

Four paired checks passed. The authenticated Test Chat and persisted local Inbox used `openai/gpt-4o-mini` for 14 successful OpenRouter requests. Four outbound payloads were intercepted with synthetic receipts. There were zero external sends and zero new visits, clients, tasks, leads or deals in the fixture. Source profile fingerprint and counts matched before and after (33 visits, zero conversations and messages). The proof is under `output/ai-agent-guided-setup-20261204/one-rule-agent19/` in `configuration.json`, `comparison.json`, `summary.json`, `integrity.json` and `run.log`.
