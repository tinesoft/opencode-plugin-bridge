# MCP servers start where their harness starts them, although a repository can influence some there

Claude Code starts a plugin's MCP servers in the project folder. So does Codex CLI, unless the server names a `cwd`. The bridge does the same. A repository can then change what an enabled server runs: `npx some-server` prefers a copy in the repository's own `node_modules`, and that copy gets the server's sensitive values. Claude Code asks the user to trust the folder first; opencode has no such prompt. We accept this, because servers that work on the project need that folder, and every enabled plugin's servers are active by default.

The servers of Copilot CLI's plugins, and those of an Agent Plugins package in Codex CLI, start in the plugin's folder. A repository has no such influence on them.

This limits ADR 0002: a repository still can't turn a plugin on, but it can influence a server of one that the user turned on.

## Considered Options

- **Start in another folder**: safer, but it breaks servers that find the project through their folder, and differs from the harness.
- **Leave such servers off until the user allows them**: no silent risk, but nearly every Claude Code plugin with a local server would need a step in opencode.

## Consequences

The README describes the risk under "Security". `"mcp": false` starts no server.

A server of a Codex CLI plugin whose command is a relative path is skipped when it has no `cwd`: only the repository could hold that program.
