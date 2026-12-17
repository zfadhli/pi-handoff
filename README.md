# pi-handoff

Transfer context from the current session into a new, focused one.

```
/handoff
/handoff <goal for the new thread>
```

`/handoff` reads the active branch, summarizes what matters, and commits the result into a fresh session as a visible custom message. With a goal, the prompt also states the next task for that goal; without one, generation uses a context-only prompt (context, files, and the session-history footer, with no task section). Compaction is lossy; handoff is a deliberate, reviewable prompt you can edit before the next agent sees it.

Without a goal, the result is context only: the editor review step is kept, and the new session waits for your next instruction. With a goal, the new session keeps the reviewed prompt as visible context and pre-fills its editor with a short prompt to start the goal.

## Install

```bash
pi install git:github.com/zfadhli/pi-handoff
```

Pin a tag or commit for reproducible installs:

```bash
pi install git:github.com/zfadhli/pi-handoff@v0.4.0
```

Or clone and install locally:

```bash
git clone git@github.com:zfadhli/pi-handoff.git
pi install /path/to/pi-handoff
```

Not published to npm.

Requires pi >= 1.10.0.

## Usage

1. Run `/handoff` with an optional goal for the new thread (`/handoff [<goal for the new thread>]`).
2. The extension reads the compaction-aware branch and serializes it.
3. The current model streams a handoff prompt behind an abortable loader.
4. The prompt opens in an editor overlay — edit or accept.
5. On approval, the new session is created with the handoff as a visible custom message. After the switch succeeds, the old session records a `handoff` audit entry containing the new session path. With a goal, the new session pre-fills the editor with a short start prompt; without a goal, it waits for your next instruction.

The prompt ends with a `## Session History` chain, newest first, so the new session can recover full context:

```
## Session History
Previous sessions (most recent first):
1. /home/user/.pi/agent/sessions/--home-user-app--/2026-09-23T14-19-50-704Z_01a0cea3.jsonl
2. /home/user/.pi/agent/sessions/--home-user-app--/2026-09-23T09-02-11-118Z_7ff21b90.jsonl

Use `pi --session <path>` to review any session if needed.
```

## How it works

| Step | Implementation |
|---|---|
| Branch context | `sessionManager.buildSessionProjection().messages`, so context edits and compaction are honored rather than stale branch entries. |
| Prompt generation | `ctx.modelRegistry.streamSimple()` with the active model, abortable via the loader's signal; optional reasoning from `--handoff-thinking`. |
| Context budget | The transcript is fitted to the model context window with output tokens reserved. Overflow keeps the recent tail and prepends an explicit omission marker, with a warning notification. |
| Session chain | Each session file's header is read with `node:fs`; ancestors are walked via `parentSession` with cycle protection. |
| Session creation | `ctx.newSession({ parentSession, setup })` + `sessionManager.appendCustomMessageEntry('handoff', prompt, true, { goal })` in `setup`, so the handoff is visible in-context content before the new session renders. `withSession` handles goal prefill, notifications, and the post-switch audit entry. |

> [!IMPORTANT]
> Pre-replacement `ctx` is invalidated after a session switch, and operations on it throw. All post-switch work happens in `withSession` using the replacement context. A cancelled or failed switch leaves no audit entry; the audit writer uses `SessionManager.open()` only after the switch succeeds.

Errors during generation surface via `ctx.ui.notify` instead of failing silently. Truncated responses (`stopReason: length`) and responses with no text are rejected before the editor opens. Cancelling the loader, the editor, or the new session aborts cleanly. If writing the old-session audit entry fails after the switch, the handoff still opens and warns.

### Thinking level

The extension registers a string flag `--handoff-thinking` with levels `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, and `max`. The default is `off`, which omits the reasoning option. Non-`off` levels are passed to `streamSimple` when the active model supports them; unsupported levels fail with a clear error. A missing `thinkingLevelMap` entry is allowed and falls back to the provider's default mapping; only an explicit `null` entry rejects that level locally. Models whose metadata maps `off` to `null` cannot force thinking off and may still use the provider default.

### Command guard

The command requires interactive mode (`ctx.mode === 'tui'`), a selected model, and a pi runtime providing the 1.10 session projection API. The extension also checks `VERSION` and required pi APIs at load and fails with an upgrade message on older runtimes.

## Development

```bash
npm test                     # node:test helper and command workflow tests
npm run typecheck            # tsc --noEmit
npm run format:check         # Biome format check
pi -e ./index.ts             # load the extension in a live session
```

Then run `/handoff [<goal>]` — this is the end-to-end check, since the extension drives a TUI editor overlay and a session switch. Pass `--handoff-thinking <level>` to test non-default reasoning selection.

Formatting is [Biome](https://biomejs.dev): 2-space indent, single quotes, semicolons as needed, 100-column width.

```
biome format --write .
```

## Layout

```
pi-handoff/
├── index.ts                 # pi adapter: registration, flag, loader, pi deps
├── handler.ts               # command workflow: guards, generation, review, switch
├── logic.ts                 # pure helpers: prompts, budget, chain, compatibility
├── tests/handoff.test.ts    # helper and policy tests
├── tests/command.test.ts    # command workflow tests
├── tsconfig.json
├── LICENSE
├── .github/workflows/ci.yml
└── package.json
```

`logic.ts` and `handler.ts` use type-only pi imports so tests load without pi's extension alias resolution.
