# The bridge reads Codex CLI's config, although it can hold secrets

Codex CLI records which plugins are on, and which hooks the user trusts, only in `~/.codex/config.toml`. The same file can hold secrets, such as tokens for the user's own MCP servers. The bridge reads it, uses only the settings for plugins, marketplaces, skills and hooks, with the switch for plugins as a whole, and never prints or logs anything else of it. It never opens `~/.codex/auth.json`, which holds the sign-in.

This is an exception to the reasoning of ADR 0004, by which the bridge doesn't read `~/.claude.json`. That file only held a switch for single servers. Without this one, the bridge couldn't tell a plugin that is on from one that is off.

## Considered options

- **Take every plugin in the cache as on.** No config to read, but a plugin the user turned off would run in opencode.
- **Ask the CLI** (`codex plugin list --json`). Rejected for all harnesses in ADR 0001. It also says nothing about trust.

## Consequences

An error about this file may name the file, never quote it: a TOML parser puts the broken line in its message.
