# Hooks

Status: needs-triage
Blocked by: 01, 02

Run the plugins' hooks from opencode's `tool`, `session`, `permission` and `shell` hooks, off with a `hooks` option.

- [ ] Claude Code format first, then Copilot's (camelCase events, PascalCase aliases)
- [ ] Tool names and input fields translated to the harness's vocabulary, both ways
- [ ] A hook that can't run or times out before a tool call: decide between blocking and carrying on, and write an ADR
- [ ] `list` names every event that is not carried over
- [ ] Remove "hooks" from the README's "Not yet"

Prior art: claude-4-opencode (`src/runtime/hooks`) and @harnesstap/opencode-agent-plugin-support, both MIT.
