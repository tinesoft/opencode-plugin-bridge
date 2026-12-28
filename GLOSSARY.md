# opencode-plugin-bridge

The bridge makes plugins installed with other AI coding tools usable in opencode, without copying them.

## Language

**Harness**:
An AI coding tool whose plugins the bridge reads: Claude Code, Copilot CLI or Codex CLI. opencode is the **host**.
_Avoid_: Agent, tool, provider, source

**Plugin**:
A package installed with a harness. The bridge itself is "the bridge", never "the plugin".
_Avoid_: Extension, package

**Store**:
The files where a harness keeps its plugins and records them (`~/.claude/plugins`, `~/.copilot`, `~/.codex`). Read-only.
_Avoid_: Registry, cache

**Key**:
A plugin's id in its harness's settings, `name@marketplace`.
_Avoid_: Id (that is a component's)

**Component**:
A part of a plugin: a skill, a command, an agent, an MCP server or a hook.

**Id**:
What the host calls a component: `plugin:component`.

**Live plugin**:
A plugin of a local marketplace, which its harness reads in place rather than from a copy.

**Start**:
What the user does to a skill or command, with `/` or `@`. The model **loads** a skill.
_Avoid_: Invoke, trigger, activate

**Moment**:
A point in the host's work at which hooks run, such as before a tool call. A plugin's hook names an **event** of its
harness. Events of every harness, in every spelling, lead to one moment.
_Avoid_: Stage, phase

**Check**:
What a `prompt` or `agent` hook has a model decide. The **verifier** is the bridge's own hidden agent that does it for an
`agent` hook, in a session of its own.
_Avoid_: Judge, review

**Tool limits**:
What an agent's plugin says about the tools it may use: those it allows and those it disallows.
_Avoid_: Permissions (those are the host's rules)

**Trust**:
The user's approval, given in Codex CLI, of a plugin's hook as it was then. A change to the plugin ends it.
_Avoid_: Permission, enabled (a hook can be enabled and untrusted)

**Approval**:
Either of two things, which the code tells apart by its place. The approval of a hook is what Codex CLI recorded when the
user trusted it (see **Trust**). The approval of an MCP tool is the user's wish, set in Codex CLI, to be asked before each
call.
_Avoid_: Permission (that is one of the host's rules)

**Sensitive value**:
An option of a plugin that its harness keeps apart as a secret, such as a token. The user gives it to the bridge.
_Avoid_: Credential (that is the harness's own sign-in)

**Skipped**:
Found, and left out for a reason that `list` shows.
