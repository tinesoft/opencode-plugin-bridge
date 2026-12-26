# 02: Agents

**What to build:** the agents of my enabled plugins are available as subagents in opencode, with their tool limits. `list` shows each one, or why it is skipped. An `agents` option turns them all off.

**Blocked by:** 01 (both extend discovery, the options and `list`; the maintainer reviews 01 first)

**Status:** needs-info

- [ ] An agent of a Claude Code plugin and one of a Copilot CLI plugin each run as a subagent in opencode, end to end
- [ ] Ids match the names each CLI gives, behind the plugin's name
- [ ] Allowed and disallowed tools become permission rules
- [ ] An unknown tool name denies rather than allows
- [ ] A model with no opencode counterpart is handled as decided
- [ ] An agent the user defined in opencode keeps its definition
- [ ] Disabling a plugin in its harness removes its agents, without a restart
- [ ] A repository can't add an agent of a plugin that the user didn't enable (ADR 0002)
- [ ] `agents: false` adds none
- [ ] Agents leave the README's "Not yet" row and `list`'s "not carried over"

## Comments

Open: what becomes of a `model` alias, and of an unknown tool name.

To confirm end to end: opencode's agent editor has no way to add an agent in 2.6.7's types. Both existing bridges rely on updating a missing one to create it.

Prior art, both MIT: claude-4-opencode and opencode-rosetta.
