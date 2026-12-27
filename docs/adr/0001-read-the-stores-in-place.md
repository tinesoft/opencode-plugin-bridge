# Read the harnesses' stores in place, from their files

The bridge reads plugins from the folders where Claude Code, Copilot CLI and Codex CLI keep them, and never copies, links or writes. It registers what it finds with opencode v2's `ctx.skill.transform` and `ctx.command.transform`, under `plugin:component` ids. opencode names its own MCP skills `server:name`, so such ids are native.

## Considered options

- **opencode's `skills` config pointing at the stores.** No code, but it ignores on/off state and manifests (a plugin that declares 4 skills exposed 20) and flattens names, so equal ones overwrite each other.
- **Symlinks into `~/.agents/skills`.** Same naming problem, and stale links once a plugin updates.
- **A store of our own, with an install command.** Everything would be installed twice.
- **Asking the CLIs** (`claude plugin list --json`, `copilot skill list --json`, `codex plugin list --json`). Officially stable, but the first and the last list no skills, the second no plugin names, and each start costs up to half a second. The end-to-end tests compare against them instead.

## Consequences

The store formats are only partly documented and can change. `e2e/` pins them against the real CLIs, so an upgrade of those dev dependencies is what reveals a change.
