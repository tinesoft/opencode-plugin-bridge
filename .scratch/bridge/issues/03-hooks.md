# 03: Hooks

**What to build:** the hooks of my enabled plugins run on the matching opencode events, as their harness would run them. `list` names every event that isn't carried over. A `hooks` option turns them all off.

**Blocked by:** 01, 02

**Status:** needs-triage

- [ ] Hooks in Claude Code's format run, then hooks in Copilot CLI's (camelCase events, PascalCase aliases)
- [ ] Tool names and input fields are translated to the harness's vocabulary, both ways
- [ ] A hook that can't run or times out before a tool call is handled as an ADR decides
- [ ] `list` names every event that isn't carried over
- [ ] A repository can't run a hook of a plugin that the user didn't enable (ADR 0002)
- [ ] `hooks: false` runs none
- [ ] Hooks leave the README's "Not yet" row and `list`'s "not carried over"

## Comments

Open: does a hook that can't run or times out before a tool call block it?

Prior art, both MIT: claude-4-opencode and @harnesstap/opencode-agent-plugin-support.
