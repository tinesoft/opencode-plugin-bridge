# 03: Hooks

**What to build:** the hooks of my enabled plugins run on the matching opencode events, as their harness would run them. `list` names every event that isn't carried over. A `hooks` option turns them all off.

**Blocked by:** 01, 02

**Status:** ready-for-agent

- [ ] Hooks in Claude Code's format run, then hooks in Copilot CLI's (camelCase events, PascalCase aliases)
- [ ] Tool names and input fields are translated to the harness's vocabulary, both ways
- [ ] A hook that can't run or times out before a tool call is handled as its harness handles it (ADR 0007)
- [ ] `list` names every event that isn't carried over
- [ ] A repository can't run a hook of a plugin that the user didn't enable (ADR 0002)
- [ ] `hooks: false` runs none
- [ ] Hooks leave the README's "Not yet" row and `list`'s "not carried over"

## Comments

Decided: a hook that can't run or times out before a tool call does what its harness does in that case (ADR 0007). Observe each kind of failure in both CLIs and pin it in `e2e/` first.

Prior art, both MIT: claude-4-opencode and @harnesstap/opencode-agent-plugin-support.
