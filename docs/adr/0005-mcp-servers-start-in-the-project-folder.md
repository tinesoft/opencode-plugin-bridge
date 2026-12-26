# MCP servers start in the project folder, although a repository can influence them there

Claude Code starts a plugin's MCP servers in the project folder, and so does the bridge. A repository can then change what an enabled server runs: `npx some-server` prefers a copy in the repository's own `node_modules`, and that copy gets the server's sensitive values. Claude Code asks the user to trust the folder first; opencode has no such prompt. We accept this, because servers that work on the project need that folder, and every enabled plugin's servers are active by default.

This limits ADR 0002: a repository still can't turn a plugin on, but it can influence a server of one that the user turned on.

## Considered Options

- **Start in another folder**: safer, but it breaks servers that find the project through their folder, and differs from the harness.
- **Leave such servers off until the user allows them**: no silent risk, but nearly every Claude Code plugin with a local server would need a step in opencode.

## Consequences

The README describes the risk under "Security". `"mcp": false` starts no server.
