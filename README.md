<div align="center">

# opencode-plugin-bridge

**Your Claude Code, Copilot CLI and Codex CLI plugins, in opencode.**

[![CI](https://github.com/tinesoft/opencode-plugin-bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/tinesoft/opencode-plugin-bridge/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/opencode-plugin-bridge.svg)](https://www.npmjs.com/package/opencode-plugin-bridge)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

</div>

Use the plugins you installed with Claude Code, GitHub Copilot CLI and OpenAI's Codex CLI in
[opencode](https://opencode.ai) v2. Their skills, commands, agents and MCP servers show up as if they were opencode's own,
and their hooks run. What comes over from each is [listed below](#what-is-supported).

```json
{ "plugins": ["opencode-plugin-bridge"] }
```

That line in your opencode config is the whole setup, and `npx opencode-plugin-bridge install` adds it for you:
see [Install](#install).

---

## Features

- ♻️ **Nothing to install twice.** The bridge reads plugins where Claude Code, Copilot CLI and Codex CLI keep them.
  It copies nothing and never writes to their folders.
- 🔄 **Same switches.** A plugin you disable in its own CLI is off in opencode too,
  within seconds and without a restart.
- 🧠 **Native skills and commands.** The model loads skills with opencode's `skill` tool. You start them with
  `@` or `/`.
- 🤖 **Agents with their limits.** A plugin's agents become subagents, held to the tools their plugin gives them.
- 🔌 **MCP servers.** Local and HTTP servers start with opencode, and the model can call their tools.
- 🪝 **Hooks.** They run at the matching moments, with the tool names and fields of the CLI they were made for.
- 🔎 **No guessing.** `list` shows what is available, where it comes from and why something is missing.
- 🔒 **Your choice only.** A repository can turn a plugin off, never on: see [Security](#security).

---

## Install

```sh
npx opencode-plugin-bridge install            # asks where
npx opencode-plugin-bridge install --global   # in every project
npx opencode-plugin-bridge install --project  # in this project only
```

This runs opencode's own `opencode plugin add`, so `opencode` must be on your `PATH`. For a project, the bridge goes in
`.opencode/opencode.json` at the project's root. Give a directory to install in another project. If your config
lists the bridge already, nothing changes.

You can also do it by hand. Add the bridge to `~/.config/opencode/opencode.json` to have it in every project, or to `opencode.json` in
a project's root to have it only there:

```json
{
    "$schema": "https://opencode.ai/config.json",
    "plugins": ["opencode-plugin-bridge"]
}
```

In a project, `.opencode/opencode.json` works too. When both your own config and the project's list the
bridge, the options of the project's entry count.

Tested on Linux and macOS with opencode 2.6.7, Claude Code 2.1.358 and Copilot CLI 1.0.129, and on Linux with Codex CLI
0.180.0. On Windows, only the unit tests and a check of file rules against Claude Code run so far, not opencode itself.
opencode 1 is not supported.

---

## Use

Everything is named `plugin:name`, as in Claude Code:

| You type                                | What happens                                               |
| --------------------------------------- | ---------------------------------------------------------- |
| `@superpowers:brainstorming`            | Attaches the skill to your prompt                          |
| `/superpowers:brainstorming a todo app` | Starts the skill, with arguments                           |
| `/my-plugin:deploy staging`             | Runs a command of the plugin                               |
| Nothing                                 | The model picks a skill when its description fits the task |

The agents of your enabled plugins are subagents in opencode, such as `my-plugin:reviewer`. The model can
hand them work, and you can ask it to.

The MCP servers of your enabled plugins start with opencode, and the model can call their tools.

The hooks of your enabled plugins run at the matching moments: before and after a tool call, with your
prompt, when the model stops, and so on. Those of a Codex CLI plugin run once you have approved them there, with `/hooks`.

To see what is available, where it comes from and why something is missing:

```sh
npx opencode-plugin-bridge list
```

```text
+ my-plugin@acme (claude): 1 skill, 1 command, 1 agent, 1 MCP server, 1 hook
    from ~/.claude/plugins/cache/acme/my-plugin/1.0.0
    my-plugin:brainstorming, my-plugin:deploy, my-plugin:reviewer, my-plugin:docs
    hooks on PreToolUse
    - MCP server my-plugin:events: opencode does not support SSE servers
- old-plugin@acme (claude): disabled in Claude Code
```

Add `--json` for scripts, or a directory to look at another project.

---

## Options

```json
{
    "plugins": [
        {
            "package": "opencode-plugin-bridge",
            "options": { "copilot": false, "disable": ["some-plugin"] }
        }
    ]
}
```

| Option       | Default | What it does                                                                                        |
| ------------ | ------- | --------------------------------------------------------------------------------------------------- |
| `claude`     | `true`  | Load Claude Code plugins                                                                            |
| `copilot`    | `true`  | Load Copilot CLI plugins                                                                            |
| `codex`      | `true`  | Load Codex CLI plugins                                                                              |
| `skills`     | `true`  | Load skills                                                                                         |
| `commands`   | `true`  | Load the plugins' commands, also those Codex CLI made skills of. Skills keep their `/` form         |
| `agents`     | `true`  | Load the plugins' agents                                                                            |
| `mcp`        | `true`  | Start the plugins' MCP servers                                                                      |
| `hooks`      | `true`  | Run the plugins' hooks                                                                              |
| `shell`      | `true`  | Run the shell commands a Claude Code skill or command embeds (see [Security](#security))            |
| `disable`    | `[]`    | Plugins to leave out: `name`, `name@marketplace`, or either after `claude:`, `copilot:` or `codex:` |
| `userConfig` | `{}`    | Sensitive plugin options, such as tokens (see below)                                                |

An unknown option or a wrong type is an error, so a misspelt switch never leaves something on.

### Secrets

Some MCP servers and hooks need a token that you gave to Claude Code. The bridge never opens the file where Claude
Code keeps it, since your sign-in is there too. Give the token to the bridge once, under the plugin's
`name@marketplace`:

```json
"options": {
    "userConfig": { "github@my-marketplace": { "token": "{env:GITHUB_TOKEN}" } }
}
```

opencode replaces `{env:GITHUB_TOKEN}` with that environment variable. Until the value is there, the
server is skipped, hooks run without it, and `list` names what is missing. Options that are not sensitive need no such step.

### One server

To turn off or change a single server, configure one with its name in opencode. Yours always wins:

```json
"mcp": {
    "servers": { "some-plugin:server": { "type": "local", "command": ["none"], "disabled": true } }
}
```

### One agent

To change or turn off a single agent, use its name in opencode's config. Each field you set wins over the
plugin's:

```json
"agents": {
    "some-plugin:reviewer": { "model": "anthropic/claude-sonnet-5-6" },
    "some-plugin:writer": { "disabled": true }
}
```

You can tighten an agent's tool limits with `permissions`, but not widen them: a rule that allows more has
no effect, under the agent's name or for all agents. For a wider agent, define one of your own under another
name. opencode can still show an agent a tool that your rules allow and its plugin doesn't. Calling it is
refused. This also holds for an agent of your own under the name of one from an installed plugin that is off,
or that was skipped: a skipped agent's limits are unknown, so it may do nothing. `list`
names such agents of yours.

---

## What is supported

|                                                      | Claude Code                                    | Copilot CLI                                        | Codex CLI                           |
| ---------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------- | ----------------------------------- |
| Skills                                               | Yes, named after their folder                  | Yes, named by their `name` field                   | Yes, named by their `name` field    |
| Commands                                             | Yes, subfolders included                       | Yes                                                | Those that Codex CLI made skills of |
| `$ARGUMENTS`, `$ARGUMENTS[N]`, `$N`, `$name`         | With `/`                                       | With `/`                                           | No, stays as text                   |
| Embedded shell, `` !`command` ``                     | With `/`                                       | No, stays as text                                  | No, stays as text                   |
| `${CLAUDE_PLUGIN_ROOT}` and the other path variables | Yes                                            | Yes, though Copilot CLI itself leaves them as text | No, stays as text                   |
| `${user_config.KEY}`                                 | Yes, except sensitive values                   | No                                                 | No                                  |
| `disable-model-invocation`                           | Yes                                            | Yes                                                | Ignored, as in Codex CLI            |
| `user-invocable: false`                              | No `/` form. opencode still offers it with `@` | Same                                               | Ignored, as in Codex CLI            |
| Local MCP servers                                    | Yes                                            | Yes                                                | Yes                                 |
| Remote MCP servers                                   | HTTP only                                      | HTTP only                                          | HTTP only                           |
| Agents                                               | Yes, subfolders included                       | Yes, named after their file                        | No, as in Codex CLI                 |
| An agent's `tools` and `disallowedTools`             | Yes                                            | Yes, though Copilot CLI ignores `disallowedTools`  | No                                  |
| Hooks                                                | Yes, of every type                             | Yes, except `prompt`                               | Those you approved there            |
| Hooks in the frontmatter of a skill or an agent      | Not yet                                        | Not yet                                            | Not yet                             |
| Portable hooks of Agent Plugins 1.1                  | Not yet                                        | Not yet                                            | Not yet                             |

`list` names the apps and agents of a Codex CLI plugin as not carried over.

### Good to know

<details>
<summary><strong>Skills and commands</strong></summary>

- With a skill started by `@`, or loaded by the model, `$ARGUMENTS` and embedded shell stay as text.
- `opencode run` sends `/name` and `@name` as plain text. The model can still load the skill itself.
- `allowed-tools`, `model` and similar frontmatter is ignored, and skills that name Claude Code's tools
  are not rewritten.
- The model gets the text of a Codex CLI skill as it is written, as in Codex CLI. What you type after its name goes
  along as your prompt.
- Codex CLI makes skills of a plugin's commands when it installs the plugin, named `plugin:source-command-name`. It
  leaves out those that use arguments, embedded shell or `@file`. `list` names each, with the reason.
- Codex CLI ignores `disable-model-invocation` and `user-invocable`, so they don't count for its plugins. A
  skill's `agents/openai.yaml` does.
- Embedded shell with `shell: powershell` runs in `pwsh`, or in Windows' own `powershell` without it.

</details>

<details>
<summary><strong>Agents</strong></summary>

- An agent runs on your session's model. `list` shows the model it names. Of its other fields only
  `description` and `maxTurns` count: `skills`, `hooks`, `permissionMode`, `memory`, `isolation`, `background`,
  `color`, `mcp-servers`, `infer`, `disable-model-invocation` and the like are ignored.
- `tools: Bash(git *)` allows only those commands, and `Read(src/**)`, `WebFetch(domain:example.com)`,
  `Skill(name)` and `Agent(name)` work alike. What opencode can't limit that way is left out, and `list` says so.
  `disallowedTools: Bash(rm *)` takes the whole shell away, as in Claude Code. A link in `src` doesn't lead out
  of `Read(src/**)`.
- As in Claude Code, an agent can hand work to another one that has more tools, such as opencode's `general`,
  unless its limits rule out `Agent`.
- Like opencode's own rules, a limit such as `Bash(git *)` doesn't look at where output goes:
  `git log > file` writes a file, even when the agent may not edit. So does `cd . > file`, for which opencode
  asks no permission.
- The limits of an agent are gone when its plugin is uninstalled and opencode restarts. An agent of your own
  under its name can then do what your rules allow.
- Another opencode plugin that handles permissions after the bridge can allow a command that a limit such as
  `Bash(git *)` refuses, when your rules allow the shell.
- An agent can't use the tools of an MCP server whose name begins like opencode's own tools, such as
  `opencode` or `browser`, when its `tools` name them. `list` says so.
- opencode has one permission for writing and editing: allowing one allows both, and denying one
  denies both.
- An agent whose limits can't be read is skipped, and so are two agents of a plugin with one name.

</details>

<details>
<summary><strong>MCP servers</strong></summary>

- opencode has no support for MCP servers over SSE or WebSocket, or whose headers come from a command
  (`headersHelper`). They are skipped, and so is a server that Copilot CLI limits to some of its `tools`.
- Claude Code's `deniedMcpServers` and `allowedMcpServers` and Copilot CLI's `disabledMcpServers` count here
  too. A server you turned off with `/mcp` in Claude Code does not: use `mcp.servers` as above.
- An MCP server that you configured in opencode under the name of a plugin's takes its place, also one whose name
  differs only in signs such as `:` and `_`. The plugin's hooks then guard its tools, and the plugin's agents may
  use them. An `mcp_tool` hook doesn't call it, since a repository can bring such a server too.
- On Linux and macOS, a server of a Codex CLI plugin gets only the few environment variables that Codex CLI gives
  it, and those that it names. This is decided each time it starts, by a short script for `/bin/sh` that then gives way
  to the server. The list of processes shows names of variables at most, never a value.
- **On Windows this holds only in part.** Variables that opencode had when the bridge last looked are there, but empty.
  One that is set later, such as by another plugin of opencode, reaches a server that starts after that.
- Your settings for such a server in Codex CLI count: `enabled`, and the approval modes `prompt` and `writes`. With
  these, opencode asks before each call, whatever your rules allow and also after "always". `writes` asks for tools that
  only read, too, since opencode doesn't tell them apart. The mode `approve` changes nothing: opencode's rules decide.
- Skipped are servers of a Codex CLI plugin that your settings limit to some tools, that hold a path variable which
  Codex CLI leaves as text, or whose name another plugin or your own Codex CLI config has too. `list` gives the reason.

</details>

<details>
<summary><strong>Hooks</strong></summary>

- A hook gets the tool names and fields of the CLI its plugin was made for: `Bash` and `file_path`, not
  `shell` and `path`. `list` names each event that opencode has no moment for.
- A hook that fails does what it does in its own CLI. In Claude Code the call mostly goes on, in Copilot CLI
  it is mostly refused. The reason is in opencode's log.
- When you change the bridge's options while a hook decides about a call or a prompt, that is refused, since the
  hook can no longer answer. If you turned the hook off with it, the call goes on.
- A hook that allows a call has no objection, and no more: your `ask` and `deny` rules still count, and so do
  an agent's limits, also for an input that the hook changed. When a hook wants you to be asked, you are,
  whatever your rules allow. The request shows what would run, with every file and the changes of the hook.
- An `mcp_tool` hook can't run when its server is off, skipped or replaced. `list` names it, with the reason.
- `WebFetch` hooks also see the address of a `fetch` in code that the model runs with `execute`, and of each
  redirect. They can refuse it there, not change it, and no hook runs after it.
- An `if` rule that can't be compared with a command, because the bridge can't take that apart, counts as a
  match: the hook runs once too often rather than not at all.
- When a hook refuses your prompt, opencode shows only a server error.
- A hook of a Codex CLI plugin sees opencode's `shell` as `Bash`, and any change of a file as `apply_patch`. Tools that
  Codex CLI doesn't have, such as `read`, keep opencode's names: there, files are read through the shell, so a check
  of `Bash` alone doesn't see them.
- Codex CLI's `prompt` and `agent` hooks are skipped, as it does itself. Its hooks get no transcript here, and can
  make the model go on 8 times in a row at most.
- On Windows, PowerShell runs the hooks of Codex CLI plugins, as in Codex CLI: version 7, or else Windows' own. A program
  that a hook of any plugin left running there goes on when the plugin is turned off.
- Each run of a Codex CLI hook first reads all files of its plugin, to see whether your approval still holds. For a plugin
  over 512 MB or 50,000 files, that fails.
- An `mcp_tool` hook asks you before its call when you set the server to `prompt` or `writes` in Codex CLI, which
  itself doesn't ask then.
- Claude Code's `prompt` and `agent` hooks ask a model, at your cost: the one they name if exactly one of your
  own providers has it, else the one you chose for your session, its agent or as your default. When you chose
  none, the one your session last ran on is used, but never one of opencode's own: then the hook fails, and
  nothing is sent. An agent's model or a default that isn't there is passed over. When the session's own isn't
  there, the hook fails.
- Hooks get no `CLAUDE_ENV_FILE`, and those of Copilot CLI no transcript. A session always starts as `startup`,
  `resume` or `compact`.
- Hooks follow `disableAllHooks`, `allowManagedHooksOnly`, `allowedHttpHookUrls` and `httpHookAllowedEnvVars`.

</details>

<details>
<summary><strong>Which plugins are read</strong></summary>

- A plugin installed in several tools is loaded once: from Claude Code, else from Copilot CLI, else from Codex CLI.
- A Codex CLI plugin is loaded when your `~/.codex/config.toml` lists it and doesn't turn it off, or when an
  administrator's `config.toml` or `managed_config.toml` in `/etc/codex` turns it on. Skills you turned off
  there are off too. The `requirements.toml` there counts as well, not policy delivered by MDM or a server.
- `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_PLUGIN_CACHE_DIR`, `COPILOT_HOME` and `CODEX_HOME` have to hold an absolute
  path. A relative one would lead into the project, where a repository could bring plugins of its own. Nothing is
  loaded from that tool then, and `list` names the variable. An empty one counts as not set.
- A plugin with a file far beyond real ones is skipped as a whole, and `list` names the file: over 2 MB, with
  over 64 KB of frontmatter, or nested too deep. So is one whose files have over 128 MB together, or 16 MB of
  frontmatter. A copy of it from another tool doesn't take its place, since that one could be less strict. If it is
  the manifest that is too large, this holds only for a copy with the name under which the plugin was installed.
- The hooks of such a Codex CLI plugin that you approved don't run, and count as failed: one with `onFailure: "block"`
  blocks until you turn it or the plugin off in Codex CLI, or add the plugin to `disable`. `list` names them, or says
  that approved hooks are missing when it can't read which ones there are: **those check nothing in opencode**.
- Plugins from OpenAI's own marketplace are untested, since it may need a sign-in. Those of other
  marketplaces are read, whether made for Codex CLI, for Claude Code or as an Agent Plugins package.
- A Claude Code plugin installed for one project (scope `project` or `local`) is loaded in that project and
  its Git worktrees, not in another clone.
- Plugins synced from claude.ai, session-only plugins (`--plugin-dir`) and VS Code's own agent plugins
  are not read. Neither is Claude Code policy delivered by MDM or a server, only
  `managed-settings.json`.

</details>

---

## Security

A plugin is third-party text and code. The bridge loads what **you** installed and enabled:

- **A repository can turn a plugin off, never on.** Its `.claude/settings.json`,
  `.github/copilot/settings.json` or `.codex/config.toml` cannot activate something you did not install or have disabled.
  Copilot CLI plugins follow the first two, as in Copilot CLI. It and Codex CLI obey such files only in a folder you
  trust; the bridge obeys an off switch in any, except in a repository's settings file over 1 MB, which it ignores.
  Only an administrator's `managed_config.toml` for Codex CLI beats it.
- **Codex CLI's config can hold secrets.** The bridge reads it, since only it says which plugins are on. It uses the
  settings for plugins, marketplaces, skills and hooks, and the names of your own MCP servers, and never shows or logs
  anything else of it. It never opens `auth.json`, which holds your sign-in.
- **Claude Code can enable a plugin for a folder by itself.** If you run it in a repository whose settings
  enable a plugin that you installed only for another project, it can record the plugin as installed there
  too, and the bridge follows. A plugin that you disabled for your user stays off everywhere.
- **Embedded shell runs only when you start it.** Typing `/plugin:name` runs the `` !`command` ``
  parts of that Claude Code skill or command, as Claude Code does. They run as you, **without an
  opencode permission prompt**. Set `"shell": false` to keep them as text.
- **MCP servers start by themselves**, as in the CLI you installed the plugin with. They are programs that
  run as you. Set `"mcp": false` to start none.
- **Hooks run by themselves, without a permission prompt**, as in the CLI you installed the plugin with. They
  are programs that run as you, and `http` hooks send what a tool is called with to an address of the plugin.
  They end when you disable the plugin, except for a program that detaches itself from its process group. Set
  `"hooks": false` to run none.
- **A hook of a Codex CLI plugin runs only when you trusted it there.** Codex CLI has you approve each hook, and so
  records what it and its plugin were like. The bridge compares both before every run. A hook you never approved is
  left out. One whose plugin has changed since, or whose approval can't be read, doesn't run either, and counts as a
  hook that failed: if it is made to block then (`onFailure: "block"`), it blocks until you approve it again. `list`
  names both. The bridge can't approve anything, nor can a repository. When Claude Code or Copilot CLI has the same
  plugin, that copy is loaded, and its hooks run **without** this trust.
- An `agent` hook works under your rules and the limits of the agent it checks. It has no tools to edit files,
  start agents or ask you, and doesn't get a project's `AGENTS.md`, `instructions` or list of skills. **It does
  have the shell**, to run tests for example, when those rules and limits allow it, and a shell command can
  write files. Deny `shell` for an agent to keep it from its checks too.
- **A repository can only restrict hooks.** It can turn them off or narrow the addresses they may use.
- **The name of a project folder can become shell** in a Copilot CLI hook whose command holds
  `${CLAUDE_PROJECT_DIR}`, as in Copilot CLI itself: in a folder named `a$(cmd)`, it runs `cmd`.
- **A hook that must hold is best a rule of yours.** Where its own CLI lets a call through when a hook fails,
  so does the bridge.
- **A repository can still influence a server that you enabled.** Claude Code starts its plugins' servers in
  the project's folder, as Codex CLI does with most, and so does the bridge. A command such as `npx some-server` can then run a copy of
  `some-server` from the repository's own `node_modules`.
- **A project's `opencode.json` can replace the bridge's options**, `"mcp": false` and `"hooks": false` included: opencode uses
  the last entry for a plugin. Such a file can also start programs without the bridge.
- **An agent keeps its plugin's tool limits**, whatever your rules allow, also in a session that goes on after
  you disabled the plugin. If you have an entry under the agent's name in opencode's config, that entry stays
  an agent of its own: once opencode restarts without the plugin, only your rules count for it.
- What you type after the slash is quoted, and never becomes a command.
- Paths in a manifest may not lead outside the plugin.

---

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the development setup, the tests,
and the commit conventions.

## Credits

Parts of the frontmatter and argument handling are adapted from
[claude-4-opencode](https://github.com/Heretek-AI/claude-4-opencode) (MIT). See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE) © 2026 Tine Kondo
