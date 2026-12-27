# 02: MCP servers from Codex CLI

**What to build:** the MCP servers of the plugins I enabled in Codex CLI start in opencode as they do there, and the model can call their tools. `list` shows each one, or why it is skipped.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] A stdio server of a Codex plugin and one of an Agent Plugins package each answer a tool call in opencode, end to end
- [ ] Remote servers are registered with their URL and headers
- [ ] Servers are found where Codex CLI looks, with its precedence
- [ ] Folder, environment and variables of a server are those that Codex CLI gives it, pinned end to end
- [ ] A server whose definition holds a path variable that Codex CLI leaves as text is skipped, with a reason
- [ ] A server the user turned off in Codex CLI is off, and one limited to some of its tools is skipped, with a reason
- [ ] A repository can take servers away, and can't start one of a plugin that the user didn't enable (ADR 0002)
- [ ] Managed settings that restrict a plugin's servers count
- [ ] Disabling a plugin in Codex CLI stops its servers, without a restart
- [ ] No secret of a server appears in `list` or in logs
- [ ] MCP servers leave the README's "Not yet" for Codex CLI, and `list`'s "not carried over"

## Comments

Codex CLI 0.180.0, observed: a server in a plugin's `.mcp.json` with `${CLAUDE_PLUGIN_ROOT}/s.mjs` as an argument is listed by `codex mcp list --json` with that text unchanged and no `cwd`. `[plugins."name@marketplace".mcp_servers.srv]` with `enabled = false` turns it off.

Source, for an Agent Plugins package: `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` are filled in in arguments and `env`, both are set as environment variables, a command is a bare name or a `./` path, the folder is the plugin's unless `cwd` says otherwise, and SSE isn't supported. The user's settings for a server also hold `enabled_tools`, `disabled_tools` and approval modes.

For the check of types in `codex-config.ts`: Codex CLI refuses its config when an entry of a plugin's `mcp_servers` is no table, such as `s = 3`. The bridge still takes it, and has to count it as broken.

Read a plugin's files with its `Budget` (`budget.ts`): one that it refuses skips the whole plugin.

To find out first: the folder in which another plugin's server starts, and what an approval mode of a tool should mean here. Ask the maintainer about the latter if it can restrict a tool.
