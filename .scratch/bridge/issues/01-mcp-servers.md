# 01: MCP servers

**What to build:** the MCP servers of my enabled plugins start in opencode, and the model can call their tools. `list` shows each one, or why it is skipped. An `mcp` option turns them all off.

**Blocked by:** None (can start immediately)

**Status:** needs-info

- [ ] A stdio server of a Claude Code plugin and one of a Copilot CLI plugin each answer a tool call in opencode, end to end
- [ ] Remote servers are registered with their URL and headers
- [ ] Servers are found wherever each harness looks: its MCP files, the manifest and the marketplace entry, and the Agent Plugins layout
- [ ] Path variables, environment variables and `${VAR:-default}` are filled in as each harness does, and the server gets the environment variables its harness sets
- [ ] A server's id is `plugin:server`
- [ ] A server the user configured in opencode keeps its definition
- [ ] A server whose tool prefix equals another server's is skipped, with a reason
- [ ] Sensitive `user_config` values are handled as decided, and never appear in `list`
- [ ] Disabling a plugin in its harness stops its servers, without a restart
- [ ] A repository can't start a server of a plugin that the user didn't enable (ADR 0002)
- [ ] `mcp: false` starts none
- [ ] MCP servers leave the README's "Not yet" row and `list`'s "not carried over"

## Comments

Decided: the id is `plugin:server`, and a colliding server is skipped.

Open: what to do with a sensitive `user_config` value.

Copilot CLI 1.0.129, observed in real sessions with a stub model:

- A server starts in its plugin's directory.
- A legacy plugin's server gets the plugin root under its three names, both as `${...}` in arguments and environment values and as environment variables. The data directory isn't filled in. `${VAR:-default}` is.
- An Agent Plugin's server gets root and data under all names as environment variables. In arguments only `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` are filled in; the aliases and `${VAR:-default}` stay as text, although the docs promise the data aliases.

opencode's own config step leaves a server alone when that name is already registered. So a plugin's definition could win over the user's: check the order end to end.
