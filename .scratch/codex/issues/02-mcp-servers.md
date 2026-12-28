# 02: MCP servers from Codex CLI

**What to build:** the MCP servers of the plugins I enabled in Codex CLI start in opencode as they do there, and the model can call their tools. `list` shows each one, or why it is skipped.

**Blocked by:** 01

**Status:** resolved

- [x] A stdio server of a Codex plugin and one of an Agent Plugins package each answer a tool call in opencode, end to end
- [x] Remote servers are registered with their URL and headers
- [x] Servers are found where Codex CLI looks, with its precedence
- [x] Folder, environment and variables of a server are those that Codex CLI gives it, pinned end to end
- [x] A server whose definition holds a path variable that Codex CLI leaves as text is skipped, with a reason
- [x] A server the user turned off in Codex CLI is off, and one limited to some of its tools is skipped, with a reason
- [x] A repository can take servers away, and can't start one of a plugin that the user didn't enable (ADR 0002)
- [x] Managed settings that restrict a plugin's servers count
- [x] Disabling a plugin in Codex CLI stops its servers, without a restart
- [x] No secret of a server appears in `list` or in logs
- [x] MCP servers leave the README's "Not yet" for Codex CLI, and `list`'s "not carried over"

## Comments

Codex CLI 0.180.0, observed: a server in a plugin's `.mcp.json` with `${CLAUDE_PLUGIN_ROOT}/s.mjs` as an argument is listed by `codex mcp list --json` with that text unchanged and no `cwd`. `[plugins."name@marketplace".mcp_servers.srv]` with `enabled = false` turns it off.

Source, for an Agent Plugins package: `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` are filled in in arguments and `env`, both are set as environment variables, a command is a bare name or a `./` path, the folder is the plugin's unless `cwd` says otherwise, and SSE isn't supported. The user's settings for a server also hold `enabled_tools`, `disabled_tools` and approval modes.

For the check of types in `codex-config.ts`: Codex CLI refuses its config when an entry of a plugin's `mcp_servers` is no table, such as `s = 3`. The bridge still takes it, and has to count it as broken.

Read a plugin's files with its `Budget` (`budget.ts`): one that it refuses skips the whole plugin.

To find out first: the folder in which another plugin's server starts, and what an approval mode of a tool should mean here. Ask the maintainer about the latter if it can restrict a tool.

Found out: the notes of the real CLI's behaviour are now in the spec and pinned in `e2e/codex-mcp.e2e.ts`. The approval modes and the environment were decided by the maintainer; the spec has both.

### What was built

- `codex-plugin.ts` reads what a plugin declares: `CodexPlugin.declared`, a `CodexServers`. `codex-servers.ts` makes it ready to start: `resolveCodexServers()`. `codex.ts` gives it the settings of each config.
- `CodexConfig.servers` has the names of the user's own servers, and nothing else of them. `isServerSetting()` in `codex-config.ts` checks the types of a server's settings, and `serverPolicy()` in `codex-policy.ts` the managed requirements.
- `McpServerDef.approval` says which tools ask. `Approvals` in `approvals.ts` has opencode do so, with its `evaluate` hook for permissions. It is registered before those of the hooks, and knows a server before opencode gets it.
- `launch()` in `launch.ts` gives the command that starts a server with some variables only. Its script was run by hand in dash, bash 5.2 and 3.2, BusyBox and zsh, with GNU's, Apple's (built from its source on Linux) and BusyBox's `env`.
- For ticket 03: an `mcp_tool` hook finds its server in `mcpServers` as for the other harnesses, under `plugin:server`. Whether such a hook's own call asks for approval in Codex CLI is still to be found out.
- `Rig.codexPrompt()` can drive an MCP tool: a call of the stub model takes a `namespace`, such as `mcp__srv`. `e2e/codex-server.mjs` records its arguments, folder and whole environment.

### Decisions

Where the bridge is stricter than Codex CLI:

- A server that holds a path variable as text is skipped, as the ticket says. Codex CLI starts it.
- A server whose command is a relative path without a `cwd` is skipped: it would be looked for in the project, so a repository could supply it.
- `writes` asks for every tool.
- Of tools that opencode writes alike, such as `a.b` and `a_b`, all ask when the settings for one say so.
- A repository's settings only restrict, also in a trusted project, where Codex CLI takes them as they are. A server of the repository's own takes the place of a plugin's of that name, though the bridge doesn't start it.
- A managed pattern (`match = "regex"`) that JavaScript doesn't know, or reads otherwise, allows nothing. This includes `(?i)`, `[[:alpha:]]`, `\A` and `(?P<name>…)`. So does any pattern for a text beyond ASCII.

Others:

- A server of an Agent Plugins package that starts in its data folder is skipped until Codex CLI has made the folder. The bridge writes nothing there.
- `approve` doesn't loosen opencode's rules: the user set those for opencode.
- A server that signs in with the ChatGPT account, or gets its headers from a command, is skipped.
- A plugin that `disable` leaves out frees the names of its servers. One that is refused for its size, or loaded from another harness, keeps them.
- An approval holds until opencode has reloaded its servers, also when another harness's copy takes over the id: until then, the old server's tools still ask. A looser setting for the same plugin's own server counts at once.
- The script for `/bin/sh` starts with a harmless `SHELLOPTS` and `OPTIND`, which it withholds like any other variable. An exported one could stop bash or dash before the first line.
- A server's own `LD_…` variables reach the server only, not the shell or `env`, as those for macOS (`DYLD_…`) did already.

### Known limits

- A child that a server detaches from its process group goes on when its plugin is turned off. That is so for a server of Claude Code's too: both were compared in one run of opencode, which ended the server and its other child.
- A thousand variables with names that no shell can hold, such as `a.b`, make a server start two to three seconds later in bash, and one second in zsh. In dash and BusyBox they cost nothing. A slow runner took 4 seconds for 300, so the test compares the time for 300 with that for 75.
- **No end-to-end test covers managed settings**, as in ticket 01. They were compared once by hand with the patched copy of the binary, in 51 cases. In 42, both had the same servers. In the other nine, all with patterns, the bridge had fewer or Codex CLI refused to start.
- Windows is untested: its list of variables rests on the source, and a program could tell an empty variable from a missing one. A variable that is set there after discovery reaches a server that starts later.
- OAuth settings, timeouts and `cwd` on another machine rest on the source and unit tests.
- A local server whose program is missing shows as failed in opencode with the message of `env`, which names the program.
- Not run on macOS itself.
- A variable of a server's own whose name a shell can't hold, such as `a.b`, or gives it a meaning, such as `LD_LIBRARY_PATH`, needs an `env` with `-S`. BusyBox, as on Alpine, has none: such a server fails there, and says so. One that names such a variable in `env_vars` is skipped.
- Codex CLI puts a folder of its own programs in front of a server's `PATH`. The bridge doesn't.
- A wrong type in the user's own `[mcp_servers.x]`, for which Codex CLI refuses its config, isn't noticed.
