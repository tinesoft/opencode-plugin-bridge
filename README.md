# opencode-plugin-bridge

[![CI](https://github.com/tinesoft/opencode-plugin-bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/tinesoft/opencode-plugin-bridge/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/opencode-plugin-bridge.svg)](https://www.npmjs.com/package/opencode-plugin-bridge)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Use the plugins you installed with Claude Code and GitHub Copilot CLI in
[opencode](https://opencode.ai) v2. Their skills and commands show up as if they were opencode's own.

- **Nothing to install twice.** The bridge reads plugins where Claude Code and Copilot CLI keep them.
  It copies nothing and never writes to their folders.
- **Same switches.** A plugin you disable in Claude Code or Copilot CLI is off in opencode too,
  within seconds and without a restart.
- **Native.** The model loads skills with opencode's `skill` tool. You start them with `@` or `/`.

## Install

Add the bridge to `~/.config/opencode/opencode.json`:

```json
{
    "$schema": "https://opencode.ai/config.json",
    "plugins": ["opencode-plugin-bridge"]
}
```

Tested on Linux with opencode 2.6.7, Claude Code 2.1.358 and Copilot CLI 1.0.129. macOS and Windows are
not tested yet. opencode 1 is not supported.

## Use

Everything is named `plugin:name`, as in Claude Code:

| You type                                | What happens                                               |
| --------------------------------------- | ---------------------------------------------------------- |
| `@superpowers:brainstorming`            | Attaches the skill to your prompt                          |
| `/superpowers:brainstorming a todo app` | Starts the skill, with arguments                           |
| `/my-plugin:deploy staging`             | Runs a command of the plugin                               |
| Nothing                                 | The model picks a skill when its description fits the task |

To see what is available, where it comes from and why something is missing:

```sh
npx opencode-plugin-bridge list
```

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

| Option     | Default | What it does                                                                              |
| ---------- | ------- | ----------------------------------------------------------------------------------------- |
| `claude`   | `true`  | Load Claude Code plugins                                                                  |
| `copilot`  | `true`  | Load Copilot CLI plugins                                                                  |
| `skills`   | `true`  | Load skills                                                                               |
| `commands` | `true`  | Load the plugins' commands. Skills keep their `/` form                                    |
| `shell`    | `true`  | Run the shell commands a Claude Code skill or command embeds (see [Security](#security))  |
| `disable`  | `[]`    | Plugins to leave out: `name`, `name@marketplace`, or either after `claude:` or `copilot:` |

An unknown option or a wrong type is an error, so a misspelt switch never leaves something on.

## What is supported

|                                                      | Claude Code                                    | Copilot CLI                                        |
| ---------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------- |
| Skills                                               | Yes, named after their folder                  | Yes, named by their `name` field                   |
| Commands                                             | Yes, subfolders included                       | Yes                                                |
| `$ARGUMENTS`, `$ARGUMENTS[N]`, `$N`, `$name`         | With `/`                                       | With `/`                                           |
| Embedded shell, `` !`command` ``                     | With `/`                                       | No, stays as text                                  |
| `${CLAUDE_PLUGIN_ROOT}` and the other path variables | Yes                                            | Yes, though Copilot CLI itself leaves them as text |
| `${user_config.KEY}`                                 | Yes, except sensitive values                   | No                                                 |
| `disable-model-invocation`                           | Yes                                            | Yes                                                |
| `user-invocable: false`                              | No `/` form. opencode still offers it with `@` | Same                                               |
| Agents, MCP servers, hooks                           | Not yet                                        | Not yet                                            |

Good to know:

- With a skill started by `@`, or loaded by the model, `$ARGUMENTS` and embedded shell stay as text.
- `opencode run` sends `/name` and `@name` as plain text. The model can still load the skill itself.
- `allowed-tools`, `model` and similar frontmatter is ignored, and skills that name Claude Code's tools
  are not rewritten.
- Embedded shell with `shell: powershell` runs in `pwsh`, or in Windows' own `powershell` without it.
- A plugin installed in both tools is loaded once, from Claude Code.
- Plugins synced from claude.ai, session-only plugins (`--plugin-dir`) and VS Code's own agent plugins
  are not read. Neither is Claude Code policy delivered by MDM or a server, only
  `managed-settings.json`.

## Security

A plugin is third-party text and code. The bridge loads what **you** installed and enabled:

- **A repository can turn a plugin off, never on.** Its `.claude/settings.json` or
  `.github/copilot/settings.json` cannot activate something you did not install or have disabled.
  Copilot CLI plugins follow both files, as in Copilot CLI. It obeys them only in a folder you trust; the
  bridge always obeys an off switch.
- **Embedded shell runs only when you start it.** Typing `/plugin:name` runs the `` !`command` ``
  parts of that Claude Code skill or command, as Claude Code does. They run as you, **without an
  opencode permission prompt**. Set `"shell": false` to keep them as text.
- What you type after the slash is quoted, and never becomes a command.
- Paths in a manifest may not lead outside the plugin.

## Credits

Parts of the frontmatter and argument handling are adapted from
[claude-4-opencode](https://github.com/Heretek-AI/claude-4-opencode) (MIT). See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE)
