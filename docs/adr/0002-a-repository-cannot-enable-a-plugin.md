# A repository can turn a plugin off, never on

The harnesses let a repository's settings enable plugins, behind a trust prompt. opencode has no such prompt in front of the bridge, so obeying those settings would let a cloned repository activate third-party code.

A plugin is loaded only when the user installed it and their own (or managed) settings don't turn it off. A `true` in a repository's settings is ignored. The exception is a plugin the user installed for that very project: Claude Code records it in the user's home, which a repository can't write to.

An administrator can turn a plugin on for the user. In Codex CLI, `managed_config.toml` in `/etc/codex` even turns on one that the user has turned off, and the bridge follows. That file belongs to the administrator of the machine, not to a repository.

## Consequences

A plugin the user disabled globally and a repository enables is on in Claude Code and off here. `list` gives the reason. The rule must hold for every component added later, hooks and MCP servers above all.

The user's home isn't fully out of a repository's reach. When Claude Code runs in a folder whose settings enable a plugin the user already has, it can record the plugin there as installed for that folder. Such a record looks the same as one the user made, so no record overrides the user's own off switch. It does count otherwise: a plugin installed only for another project can come on this way.
