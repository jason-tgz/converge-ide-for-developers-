# convergeIDE Release Hardening (Core Scope)

This checklist is for the focused convergeIDE roadmap scope:
- Rules system
- Memory system
- PR review agent (on-demand)
- Remote execution (SSH/session policy)
- Security defaults

## Preflight

- Build succeeds on macOS, Windows, and Linux.
- `executionSafetyMode` defaults to `safe`.
- Remote execution is disabled by default (`enableRemoteExecution=false`).
- Safe mode requires SSH allowlist entries for remote hosts.

## Smoke Test Matrix

Run each test once per platform:

1. Open IDE and load workspace
2. Open convergeIDE sidebar
3. Send chat prompt and receive model response
4. Apply diff/edit to a file and verify result
5. Run local terminal command via agent tool
6. Open SSH session (with allowlisted host) and run remote command
7. Trigger PR review command (`convergeIDE: Review PR Changes`)

## Regression Focus

- Corrupted settings JSON falls back safely.
- Corrupted MCP config does not crash initialization.
- Tool command validation rejects empty/null-byte command payloads.
- Safe mode does not auto-approve terminal/MCP classes.

## Rollback Readiness

- Keep previous release artifacts accessible for all desktop platforms.
- Keep release notes with a "Known Risks" section.
- If critical regressions are discovered, disable remote execution by default and ship patch release.

