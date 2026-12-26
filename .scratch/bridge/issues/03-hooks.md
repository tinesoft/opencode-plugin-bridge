# 03: Hooks

**What to build:** the hooks of my enabled plugins run on the matching opencode events, as their harness would run them. `list` names every event that isn't carried over. A `hooks` option turns them all off.

**Blocked by:** 01, 02

**Status:** ready-for-agent

- [ ] Hooks in Claude Code's format run, then hooks in Copilot CLI's (camelCase events, PascalCase aliases)
- [ ] Tool names and input fields are translated to the harness's vocabulary, both ways
- [ ] A hook that can't run or times out before a tool call is handled as its harness handles it (ADR 0007)
- [ ] Every hook type of each harness runs: `command`, `http`, `prompt`, `agent` and `mcp_tool`
- [ ] A hook's `allow` doesn't skip an `ask` rule of the user, nor lift a `deny`
- [ ] `list` names every event that isn't carried over
- [ ] A repository can't run a hook of a plugin that the user didn't enable (ADR 0002)
- [ ] `hooks: false` runs none
- [ ] Hooks leave the README's "Not yet" row and `list`'s "not carried over"

## Comments

Decided: a hook that can't run or times out before a tool call does what its harness does in that case (ADR 0007). Observe each kind of failure in both CLIs and pin it in `e2e/` first.

Decided: a hook's `allow` before a tool call means that it has no objection. The user's own `ask` rule still prompts.

Decided: all hook types are carried over, not only `command`.

Decided: the portable hooks of Agent Plugins 1.1 (a root `hooks.json` with its own schema) are ticket 04. Until then `list` names them as not carried over.

Decided: a `prompt` or `agent` hook uses the model it names if exactly one of the user's own providers has it, else the session's model. It never uses one of opencode's free models that the user didn't choose, since the tool's input is sent to it.

Decided: hooks in the frontmatter of skills and agents are ticket 05. Until then `list` names them as not carried over.

Prior art, both MIT: claude-4-opencode and @harnesstap/opencode-agent-plugin-support.
