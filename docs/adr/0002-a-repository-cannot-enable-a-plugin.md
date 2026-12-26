# A repository can turn a plugin off, never on

Both harnesses let a repository's settings enable plugins, behind a trust prompt. opencode has no such prompt in front of the bridge, so obeying those settings would let a cloned repository activate third-party code.

A plugin is loaded only when the user installed it and their own (or managed) settings don't turn it off. A `true` in a repository's settings is ignored. The exception is a plugin the user installed for that very project: Claude Code records it in the user's home, which a repository can't write to.

## Consequences

A plugin the user disabled globally and a repository enables is on in Claude Code and off here. `list` gives the reason. The rule must hold for every component added later, hooks and MCP servers above all.

The user's home isn't fully out of a repository's reach. When Claude Code runs in a folder whose `.claude/settings.local.json` enables a plugin the user already has, it records the plugin there as installed for that folder. Such a record (scope `local`) therefore never overrides the user's own off switch. It does count otherwise, since it looks the same as one the user made: a plugin installed only for another project can come on this way.
