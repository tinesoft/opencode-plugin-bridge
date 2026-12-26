# MCP servers

Status: needs-triage

Register each plugin's MCP servers with `ctx.mcp.transform`, off with an `mcp` option.

- [ ] Claude Code: `.mcp.json`, manifest and marketplace entry `mcpServers`, `${CLAUDE_PLUGIN_ROOT}` and `${VAR:-default}`
- [ ] Copilot CLI: `.mcp.json`, `.github/mcp.json`, manifest; `mcp.json` for Agent Plugins
- [ ] A server the user already configured in opencode keeps its definition
- [ ] `list` shows servers and why one is skipped; ADR 0002 holds
- [ ] e2e: a stdio server of each harness answers a tool call

Questions: how to name servers, since the name becomes part of each tool's name; what to do with a sensitive `user_config` value, which lives in Claude Code's credential store.
