# opencode-plugin-bridge

The bridge makes plugins installed with other AI coding tools usable in opencode, without copying them.

## Language

**Harness**:
An AI coding tool whose plugins the bridge reads: Claude Code or Copilot CLI. opencode is the **host**.
_Avoid_: Agent, tool, provider, source

**Plugin**:
A package installed with a harness. The bridge itself is "the bridge", never "the plugin".
_Avoid_: Extension, package

**Store**:
The files where a harness keeps its plugins and records them (`~/.claude/plugins`, `~/.copilot`). Read-only.
_Avoid_: Registry, cache

**Key**:
A plugin's id in its harness's `enabledPlugins`, `name@marketplace`.
_Avoid_: Id (that is a component's)

**Component**:
A part of a plugin: a skill, a command or an MCP server, and later an agent or a hook.

**Id**:
What the host calls a component: `plugin:component`.

**Live plugin**:
A plugin of a local marketplace, which its harness reads in place rather than from a copy.

**Start**:
What the user does to a skill or command, with `/` or `@`. The model **loads** a skill.
_Avoid_: Invoke, trigger, activate

**Tool limits**:
What an agent's plugin says about the tools it may use: those it allows and those it disallows.
_Avoid_: Permissions (those are the host's rules)

**Sensitive value**:
An option of a plugin that its harness keeps apart as a secret, such as a token. The user gives it to the bridge.
_Avoid_: Credential (that is the harness's own sign-in)

**Skipped**:
Found, and left out for a reason that `list` shows.
