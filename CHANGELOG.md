# Changelog

## [0.4.0] - 2026-12-17

### Added

- `--handoff-thinking` extension flag for handoff generation reasoning levels (`off` default, plus `minimal`, `low`, `medium`, `high`, `xhigh`, `max`). Uses pi's `streamSimple` path and rejects unsupported model levels.
- Context-window budget handling for long sessions. The transcript keeps the recent tail, prepends an explicit omission marker when needed, and warns in the UI.
- Runtime pi compatibility guard for pi >= 1.10.0 and the required session projection API.
- Extension command workflow tests covering validation, audit ordering, goal start, thinking options, and context budget handling.
- CI workflow, package lockfile, TypeScript typecheck setup, and MIT LICENSE file.

### Changed

- Repository is extension-only. The standalone headless service and its dependencies are removed.
- Goal handoffs pre-fill the new session editor with a start prompt; no-goal handoffs still wait for the next instruction.
- The old-session `handoff` audit entry is written after a successful session switch and records the new session file. Audit failure warns without failing the handoff.
- Package version 0.4.0 with pinned pi 1.10 development dependencies.

### Fixed

- Truncated (`stopReason: length`) and empty or thinking-only model responses now fail visibly instead of opening the editor or succeeding with a blank prompt.
- Cancelled or failed session switches no longer leave a stale audit entry.
- README now documents the extension-only architecture and current flag behavior.

## [0.3.0] - 2026-12-17

### Added

- `CHANGELOG.md`, wired via `pi.changelogPath` in the manifest so pi's Extension Updates view shows the package notes.
- Service parity test asserting transcript rendering matches `pi-coding-agent@1.10.0` serialization.

### Changed

- Requires pi >= 1.10.0. Manifest peers `@earendil-works/pi-ai` and `@earendil-works/pi-coding-agent` now use the `"*"` range required for host-provided packages (pi 1.10 `docs/packages.md`); dropped the unused `@earendil-works/pi-agent-core` peer.
- Service dependencies bumped 1.0.0 -> 1.10.0 (`@earendil-works/pi-durable`, `@earendil-works/pi-ai`, `@earendil-works/chord`); service version 0.2.0.
- Service default model is now pi's active model: `defaultProvider`/`defaultModel` from pi's `settings.json` (`PI_SETTINGS_FILE` when set, else `<PI_CODING_AGENT_DIR>/settings.json`, else `~/.pi/agent/settings.json`), with `--provider`/`--model` overrides. The catalog-first default is removed; a missing `defaultModel` fails with an error naming `--model` and the settings path.
- Service transcript rendering matches pi 1.10: thinking blocks omitted, surrogate-safe tool-result truncation, bash truncation notes.
- Session headers in the session chain are read with `node:fs` instead of spawning `head`, so the extension works cross-platform.
- The service SQLite store migrates one-way from schema v1 to v3 when opened by the 0.2.0 CLI. A 1.0-based `pi-handoff` cannot open the migrated store afterwards (`Durable SQLite schema version 3 is newer than supported version 1`).

### Fixed

- The extension reads `sessionManager.buildSessionProjection().messages`, so `context_edit` and compaction are honored in the handoff prompt instead of replaying stale branch context.
