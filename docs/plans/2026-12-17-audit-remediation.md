# Extension-only remediation record

Date: 2026-12-17.
Decision: pi-handoff is extension-only. The standalone headless service is removed. The extension uses pi APIs directly.

## Implemented tickets

- #9 extension-only decision: service directory and headless documentation removed.
- #6 response validation: length, empty, and thinking-only model responses fail before the editor opens.
- #7 audit ordering: old-session audit entry writes after a successful switch inside withSession and records the new session file.
- #11 token budget: transcript fits the active model context, keeps the recent tail, and prepends an explicit omission marker with a UI warning.
- #14 workflow tests: tests/command.test.ts covers guards, outcomes, review, switch cancellation/throw, audit order/failure, thinking, budget, and projection wiring.
- #15 goal start: goal mode pre-fills GOAL_START_PROMPT in the new session editor; no-goal mode waits for the next instruction.
- #17 thinking control: `--handoff-thinking` flag defaults to `off` and passes supported levels through `modelRegistry.streamSimple().result()`.
- #18 CI, lockfile, LICENSE: GitHub Actions CI, package-lock, MIT LICENSE, tsconfig, and typecheck script.
- #19 compatibility guard: runtime checks for `pi >= 1.10.0` and the required session projection API.

## Obsolete service-only tickets

Closed by the extension-only decision because the service was removed:
#1, #2, #3, #4, #5, #8, #9 resolved, #10, #12, #13, #16, #20, #21, #22.

## Verification

- `npm test`: 61/61 pass.
- `npm run typecheck`: clean.
- `npm run format:check`: clean.
- `npm ci --dry-run`: lockfile valid.
- `npm pack --dry-run`: index.ts, handler.ts, logic.ts, README.md, CHANGELOG.md, package.json included; LICENSE included.
- `pi -e ./index.ts --help`: extension loads and registers `--handoff-thinking`.

## Unproven

- Live TUI goal Enter and no-goal waiting flow were not driven end to end in a real TUI.
- Real provider reasoning selection was not exercised beyond typechecking and injected tests.
- Real long-session truncation against a live provider was not measured; tests use deterministic token estimators.
- Actual CI run on GitHub and Windows/macOS verification remain unrun.
- Compatibility guard was tested with stubs; an actual older pi binary was not loaded.
- No git commit or push was performed.
