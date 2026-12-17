# pi-handoff update to pi 1.10.0

Target: pi 1.10.0 (latest npm, 2026-12-11; currently installed). Plugin was built and verified against pi 1.1.0.
Ecosystem packages moved in lockstep: `@earendil-works/pi-durable`, `@earendil-works/pi-ai`, `@earendil-works/chord` are all at 1.10.0 (service currently pins 1.0.0).

What changes:

- Service runs on the 1.10 ecosystem line and adopts pi 1.10 transcript rendering (thinking omitted, surrogate-safe tool-result truncation, bash truncation note).
- Service default model comes from pi's active model (`defaultProvider`/`defaultModel` in `settings.json`), with `--provider`/`--model` overrides; catalog-first selection is removed.
- Extension reads the canonical session projection (honors `context_edit`, compaction `systemMessage`) and reads session headers with Node `fs` instead of spawning `head`.
- Package manifest follows current pi package docs (`peerDependencies: "*"` for host packages, changelog path), docs and changelog updated, parity guard added against `pi-coding-agent@1.10.0`.

## Findings that drive the plan (evidence from prototype in `/tmp/pi-handoff-110`)

- Service deps bumped to 1.10.0: existing 63/63 service tests and 9/9 root tests still pass; real no-goal submit succeeds on opencode-go.
- `tsc --noEmit` against 1.10.0 reports exactly two service type errors:
  - `service/store.ts(1)`: `@earendil-works/chord` v2 root no longer exports `Context` (changelog 1.6.x: moved to `@earendil-works/chord/context`; `BACKGROUND_CONTEXT` still exported from `/context`).
  - `service/store.ts(188)`: `settled.answer` is now `EntryId | undefined` in `SettledSubmissionRecord`; needs a guard before `tx.entry(AssistantEntry, settled.answer)`.
  - Extension (`index.ts`, `logic.ts`, tests) typechecks clean against 1.10.0.
- Transcript parity broke on 1.10 (pi `buildSessionProjection → convertToLlm → serializeConversation` vs `service/session-context.ts` + `service/prompt.ts`):
  - `assistant-rich.jsonl`: DIFF (pi 165 vs ours 226 chars) — 1.2.0: `serializeConversation()` omits thinking blocks.
  - `real-compaction.jsonl`: DIFF (pi 423 vs ours 448) — same thinking omission.
  - Other 7/9 fixtures MATCH.
  - Source-level drift not hit by current fixtures: `truncateForSummary` now uses surrogate-safe `sliceHead`; `bashTruncationNote` adds `[Output truncated. Could not save the full output: …]` and bare `[Output truncated]` cases.
- Extension misses `context_edit`: `index.ts` uses `sessionManager.buildContextEntries().flatMap(sessionEntryToContextMessages)`, which does not apply context edits (pi 1.10 docs: use `buildSessionProjection()`). On `context-edit.jsonl` pi's projection shows the edited/omitted messages; the old extension path shows the original text. Service mirror already matches pi on that fixture.
- Default model selection: `resolveModel()` currently picks `models.getModels('opencode-go')[0]` — `minimax-m3` on 1.0.0 (now rejected by opencode-go: `403 permission_error: Model access is disabled for minimax-m3 in this workspace`) and `claude-haiku-5-5` on 1.10.0. pi writes the active model to `~/.pi/agent/settings.json` as `defaultProvider`/`defaultModel` on every model switch (`agent-session.js:2179/2228/2252` → `settingsManager.setDefaultModelAndProvider`). This workspace's active model is `opencode-go` / `deepseek-v4.1-flash`. Service should use that instead of scanning the catalog.
- Store migration is one-way: a store created by the 1.0 CLI (schema v1) opened by the 1.10 CLI migrates to schema v3 and works (`list`, dedup). The 1.0 CLI then fails: `Durable SQLite schema version 3 is newer than supported version 1`.
- Manifest drift per pi 1.10 `docs/packages.md`: host-provided packages (`pi-ai`, `pi-agent-core`, `pi-coding-agent`, `pi-tui`, `typebox`) must be declared in `peerDependencies` with `"*"`. Current root manifest uses `">=1.0.0"` and declares unused `pi-agent-core`.
- pi 1.10 reference `examples/extensions/handoff.ts` still requires a goal and drafts the prompt in the editor instead of appending the `handoff` custom message. Our no-goal + `appendCustomMessageEntry` semantics stay; no alignment needed.

## PR graph

| PR | Change | Depends on | Branch | Files touched |
|---|---|---|---|---|
| PR-1 | Service runtime on 1.10 ecosystem + active-model default | none | trunk | `service/package.json`, `service/store.ts`, `service/models.ts`, `service/commands.ts`, `service/tsconfig.json` (new), `service/tests/models.test.ts`, `service/tests/commands.test.ts`, `service/README.md` |
| PR-2 | Service transcript parity with pi 1.10 | PR-1 | PR-1 | `service/session-context.ts`, `service/prompt.ts`, `service/package.json`, `service/tests/*.test.ts`, `service/tests/fixtures/*.jsonl` |
| PR-3 | Extension on pi 1.10 projection + fs header read | none | trunk | `index.ts`, `logic.ts`, `tests/handoff.test.ts` |
| PR-4 | Manifest, docs, changelog, version | PR-1, PR-2, PR-3 | trunk after all | `package.json`, `service/package.json`, `CHANGELOG.md` (new), `README.md`, `service/README.md` |

PR-1 and PR-3 are independent. PR-2 stacks on PR-1 (needs the 1.10 deps and `pi-coding-agent@1.10.0` devDep for the parity test). PR-4 is docs/manifest only.

Review-gated set: **PR-3** (changes the extension's `/handoff` interaction path and transcript input). PR-2 changes generated prompt content only; reviewed against the parity evidence instead of the UI.

## PR-1: Service on the pi 1.10 runtime line

- [ ] Depends on: nothing.
- [ ] Files: `service/package.json`; `service/store.ts`; `service/models.ts`; `service/commands.ts`; `service/tsconfig.json` (new); `service/tests/models.test.ts`; `service/tests/commands.test.ts`; `service/README.md`.
- [ ] Change: bump `@earendil-works/pi-durable`, `@earendil-works/pi-ai`, `@earendil-works/chord` to `1.10.0`; import `Context` from `@earendil-works/chord/context`; guard `settled.answer === undefined` before `tx.entry(AssistantEntry, settled.answer)`. Replace catalog-first default in `resolveModel()` with pi's active model: add `readActiveModel()` reading `defaultProvider`/`defaultModel` from `~/.pi/agent/settings.json` (resolve agent dir from `PI_CODING_AGENT_DIR`, default `~/.pi/agent`; allow `PI_SETTINGS_FILE` override and injection through `CliDeps` for tests). Resolution order: explicit `--provider`/`--model` flags override settings values field-by-field; remaining missing fields fall back to `DEFAULT_PROVIDER` for provider only, and a missing modelId is an error naming `--model` and the settings path. Validate the resolved pair with `models.getProvider()`/`models.getModel()` and fail with the registered provider list if the active model's provider is unsupported or the model is unknown; never pick `getModels(...)[0]`. Add `typescript@5` devDependency + `tsconfig.json` + `"typecheck": "tsc --noEmit"` script; document in `service/README.md` the active-model default and that the store migrates to v3 and cannot be read by a 1.0 CLI afterwards.
- [ ] Result: service installs, typechecks, runs on 1.10, migrates a v1 store forward; default model is pi's active model (`opencode-go` / `deepseek-v4.1-flash` in this workspace) with no catalog scan.

Verification:

- [ ] Unit: `cd service && npm install && npm run typecheck` clean; `node --test tests/*.test.ts` all pass. `models.test.ts` covers: settings `defaultProvider`/`defaultModel` used by default (temp settings file); explicit flags override settings; missing settings file or missing model field errors with `--provider`/`--model` guidance; active model with unregistered provider or unknown model errors with supported list; malformed settings JSON errors. `commands.test.ts` covers submit with injected settings.
- [ ] Live: (a) fresh store: `node service/bin/pi-handoff.mjs submit --session service/tests/fixtures/basic.jsonl --store /tmp/smoke-110.sqlite --json` exits 0, `text` contains `## Context` and no `## Task`, using the workspace's active `opencode-go` / `deepseek-v4.1-flash`; (b) rerun same command in a new process returns identical `id`/`conversationId`, `list` shows one conversation; (c) `PI_SETTINGS_FILE=<temp settings with defaultProvider/defaultModel = opencode-go/minimax-m3>` submit fails with the provider's `403 permission_error` for `minimax-m3`, proving settings drive the model instead of the catalog; (d) upgrade: create a store with trunk's 1.0 CLI, run `list` with the branch CLI → prior conversation listed and `select version from durable_schema` is 3; running trunk's CLI afterwards fails with the documented schema error.
- [ ] Perf: metric = median wall time of `node service/bin/pi-handoff.mjs list --store <20-conversation store> --json` over 5 runs; probe = `/usr/bin/time` (or `hyperfine`) on trunk first, then branch on the same store copy; fails if branch median is > baseline + 150 ms or > 2x baseline.

## PR-2: Service transcript parity with pi 1.10

- [ ] Depends on: PR-1 (1.10 deps + typecheck setup).
- [ ] Files: `service/session-context.ts`; `service/prompt.ts`; `service/package.json`; `service/tests/prompt.test.ts`; `service/tests/session-context.test.ts`; `service/tests/parity.test.ts` (new); `service/tests/fixtures/*.jsonl` (add edge fixtures if needed).
- [ ] Change: mirror pi 1.10 exactly — `serializeConversation` drops `[Assistant thinking]` parts (`renderAssistant` no longer emits `assistantThinking`; `serializeMessages` drops that branch); `truncateForSummary` uses surrogate-safe head slicing (copy of pi's `sliceHead`: drop trailing high surrogate when cut falls between a surrogate pair); `bashExecutionToText` uses `bashTruncationNote` (`[Output truncated. Full output: path]`, `[Output truncated. Could not save the full output: error]`, `[Output truncated]`; only when `truncated`). Add `@earendil-works/pi-coding-agent@1.10.0` devDependency and a parity test comparing `serializeMessages(buildSessionContext(jsonl))` against `serializeConversation(convertToLlm(SessionManager.open(file).buildSessionProjection().messages))` over every fixture.
- [ ] Result: service transcript and extension transcript stay byte-identical to pi 1.10 across all fixtures, including the thinking-heavy `assistant-rich` and `real-compaction` fixtures and new edge cases.

Verification:

- [ ] Unit: `npm run typecheck`; `node --test tests/*.test.ts` with updated expectations (thinking no longer serialized, new truncation strings) and `parity.test.ts` passing on all fixtures; add fixtures/tests for (a) thinking-only assistant blocks omitted, (b) tool result cut exactly at a surrogate pair, (c) truncated `bashExecution` with no `fullOutputPath` and with `fullOutputError`.
- [ ] Live: real no-goal submit on `service/tests/fixtures/assistant-rich.jsonl` (copy fixture, or use `--goal` off) → JSON `text` contains no `[Assistant thinking]` and contains the same transcript body as calling pi 1.10's `serializeConversation` on the same fixture; plus the basic no-goal smoke from PR-1 still passes.
- [ ] Perf: metric = median time of `serializeMessages(buildSessionContext(jsonl))` on a synthetic transcript of `real-compaction.jsonl` repeated 200 times; probe = `node --experimental-strip-types` timing loop, trunk baseline measured first; fails if branch median > baseline + 25 ms or > 1.5x. Expect branch to be faster (fewer parts); this guards against accidental quadratic joins.

## PR-3: Extension on pi 1.10 projection + fs header read

- [ ] Depends on: nothing (typecheck against installed pi 1.10 types).
- [ ] Files: `index.ts`; `logic.ts`; `tests/handoff.test.ts`.
- [ ] Change: replace `ctx.sessionManager.buildContextEntries().flatMap(sessionEntryToContextMessages)` with `ctx.sessionManager.buildSessionProjection().messages` so `context_edit` replacements/omissions and compaction `systemMessage` are honored (drop the now-unused `sessionEntryToContextMessages` import). Replace `pi.exec('head', ['-1', file])` with a `readSessionHeader(file)` helper in `logic.ts` using `node:fs` (read the first line incrementally, return `null` on missing/unreadable/non-JSON, matching current behavior), and pass it as `readHeader` in `index.ts`.
- [ ] Result: extension handoff transcript matches pi 1.10's canonical projection and the service mirror; session-chain header lookup no longer spawns `head` (works on Windows, no subprocess).

Verification:

- [ ] Unit: `node --test tests/*.test.ts` (root 9 pass) plus new `readSessionHeader` tests: valid header, CRLF-free header, missing file → null, malformed JSON → null, long first line. Typecheck `index.ts`/`logic.ts`/tests against pi 1.10 d.ts clean (prototype command: `tsc --noEmit --allowImportingTsExtensions --module nodenext --moduleResolution nodenext --target es2023 --skipLibCheck --strict --verbatimModuleSyntax index.ts logic.ts tests/*.ts`).
- [ ] Live (review-gated): seed a session containing a `context_edit` (e.g. the service `context-edit.jsonl` shape) and an assistant thinking block; `pi -e ./index.ts`, `/handoff` bare in tmux → editor shows edited content (omitted target gone), no thinking text in transcript, `## Session History` points at the session file, no `## Task`; submit → new session JSONL header `parentSession` set and `custom_message` `handoff` entry; old session has `custom` `handoff` audit entry.
- [ ] Perf: metric = time to compute conversation text for the session (`buildSessionProjection().messages` + `convertToLlm` + `serializeConversation`) on a 1,000-message synthetic session; probe = timing script run on trunk (`buildContextEntries` path) first, then branch; fails if branch median > baseline + 50 ms or > 2x. `/handoff` wall time is model-dominated and not a useful probe.

## PR-4: Manifest, docs, changelog, version

- [ ] Depends on: PR-1, PR-2, PR-3.
- [ ] Files: `package.json`; `service/package.json`; `CHANGELOG.md` (new); `README.md`; `service/README.md`.
- [ ] Change: root `peerDependencies` → `"@earendil-works/pi-ai": "*"`, `"@earendil-works/pi-coding-agent": "*"` (drop unused `@earendil-works/pi-agent-core`), per pi 1.10 `docs/packages.md`; add `"pi": { "changelogPath": "./CHANGELOG.md", "extensions": ["./index.ts"] }`; write `CHANGELOG.md` with version headings (`## [0.3.0]`) covering the runtime bump, transcript parity, context-edit fix, header read; bump root version `0.2.0 → 0.3.0` and service `0.1.0 → 0.2.0`; update `README.md` ("Requires pi >= 1.10.0", tested matrix), `service/README.md` (1.10 deps, default model = pi active model from `settings.json` with `--provider`/`--model` overrides, store v3 one-way migration note).
- [ ] Result: package installs cleanly under pi 1.10 with no manifest warnings; changelog shows in pi "Extension Updates" after a version increase; docs match behavior.

Verification:

- [ ] Unit: `npm test` (9 pass), `node --test service/tests/*.test.ts` (all pass), `npm run format:check` clean, `npm pack --dry-run --json` file list contains `index.ts`, `logic.ts`, `README.md`, `CHANGELOG.md` only; `node -e 'JSON.parse(require("fs").readFileSync("package.json"))'` + peer dep check via pi docs rule (host packages in peerDependencies with `"*"`).
- [ ] Live: `pi -e ./index.ts` starts without the "Host-provided extension packages must be declared in peerDependencies with a \"*\" range" warning; `/changelog` shows the package's 0.3.0 notes with `pi.changelogPath`; install from local path (`pi install ./`) succeeds and extension loads.
- [ ] Perf: metric = `npm pack --dry-run --json` `unpackedSize` of `pi-handoff-0.3.0.tgz`; probe = pack on trunk first; fails if > trunk unpackedSize + 15 KB (CHANGELOG + README growth only).

## Decisions / open questions

1. Service default model: resolved — use pi's active model (`defaultProvider`/`defaultModel` in `settings.json`); remove catalog-first default; explicit `--provider`/`--model` override. No pinned constant.
2. Version numbers: propose plugin `0.3.0`, service `0.2.0`. Adjust if the operator wants a different release scheme.
3. Not adopted (no requirement, skip): pi 1.10 `blocked` program-status option on `ctx.ui.custom`, `pi.appendUsage` for handoff generation cost, `/handoff` argument autocomplete.

## What stays unproven

- Real model call on the `deepseek` provider (account balance still zero; not needed for this update).
- Real Windows run of the fs header reader (portable by construction, only Linux tested).
- Rollback of a migrated store to the 1.0 CLI (blocked by Durable schema v3; documented instead).
- `pi install ./` / npm registry install of the package under 1.10 (local `-e` + `pi pack` only; PR-4 live box covers local install).
