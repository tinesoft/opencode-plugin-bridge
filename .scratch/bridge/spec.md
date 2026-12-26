# Bridge Claude Code and Copilot CLI plugins into opencode v2

## Decisions

- Read plugins from the harnesses' own stores, in place (ADR 0001).
- Ids are `plugin:component` for both harnesses.
- Anything installed and enabled in its harness is active in opencode, hooks and MCP servers included. A repository can't enable a plugin (ADR 0002).
- When both harnesses have a plugin, Claude Code's copy wins.
- Public npm package. Code from MIT-licensed bridges may be reused, with attribution.
- Copilot means Copilot CLI. VS Code's own agent plugins are out of scope for now.

## Stages

1. Skills and commands. Done.
2. MCP servers and agents: tickets 01 and 02.
3. Hooks: ticket 03.
