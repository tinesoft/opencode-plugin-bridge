# 01: MCP servers

**What to build:** the MCP servers of my enabled plugins start in opencode, and the model can call their tools. `list` shows each one, or why it is skipped. An `mcp` option turns them all off.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] A stdio server of a Claude Code plugin and one of a Copilot CLI plugin each answer a tool call in opencode, end to end
- [x] Remote servers are registered with their URL and headers
- [x] Servers are found wherever each harness looks: its MCP files, the manifest and the marketplace entry, and the Agent Plugins layout
- [x] Path variables, environment variables and `${VAR:-default}` are filled in as each harness does, and the server gets the environment variables its harness sets
- [x] A server's id is `plugin:server`
- [x] A server the user configured in opencode keeps its definition
- [x] A server whose tool prefix equals another server's is skipped, with a reason
- [x] A remote server with a `headersHelper` is skipped, with a reason, and its command never runs
- [x] A sensitive `user_config` value comes from the `userConfig` option, by plugin key, and `{env:VAR}` works there, end to end
- [x] A server that lacks a sensitive value is skipped, and `list` names the missing one
- [x] A sensitive value never appears in `list`, in a skill or in a command
- [x] The bridge never opens a harness's credential store (ADR 0004)
- [x] Disabling a plugin in its harness stops its servers, without a restart
- [x] A repository can't start a server of a plugin that the user didn't enable (ADR 0002)
- [x] `mcp: false` starts none
- [x] MCP servers leave the README's "Not yet" row and `list`'s "not carried over"

## Comments

Decided: the id is `plugin:server`, and a colliding server is skipped.

Decided: sensitive `user_config` values come from the bridge's options, never from the harness's credential store (ADR 0004).

Decided: a remote server whose headers come from a command (`headersHelper`) is skipped. opencode's config has no counterpart, and running the command once would leave an expired token behind.

`list` reads the config itself, so it sees `{env:VAR}` as text: it must count that as given and never print it.

For later tickets: `Loaded.declared` holds what a plugin declares, `resolveServers` (`src/mcp.ts`) makes it ready to start, `withoutTaken` removes collisions, and `Rig` (`e2e/rig.ts`) takes extra environment variables, opencode config and a `done` callback that keeps a harness session open.

Decided while building, from what the CLIs do:

- Claude Code's `deniedMcpServers` and `allowedMcpServers`, and Copilot CLI's `disabledMcpServers`, count. In Claude Code a plugin's server is `plugin:<plugin>:<server>` in the deny list, and only a command or URL allows one.
- Skipped, with a reason: SSE and WebSocket servers (opencode has neither), and a Copilot CLI server limited to some of its `tools`, since opencode would offer them all.
- One server is turned off or changed by configuring its id in opencode.

Claude Code 2.1.358, observed in real sessions:

- A server starts in the project directory. Its `cwd` is ignored.
- `.mcp.json` and the manifest's `mcpServers` are merged, and the manifest wins. The marketplace entry counts only without a manifest.
- A variable without a value stays as text; an empty one counts as set. A declared option nobody set is empty. A server that names an option its plugin doesn't declare is left out, if the plugin declares others.

Copilot CLI 1.0.129, observed in real sessions:

- A server starts in its plugin's directory, unless it sets `cwd`.
- Only the first place with servers counts: `.mcp.json`, `.github/mcp.json`, the manifest, the marketplace entry.
- Legacy plugins get the plugin root under three names, `${VAR:-default}` and `$VAR`. A value in `env` that is just a variable's name becomes that variable's value.
- An Agent Plugin gets root and data under all names as environment variables. In arguments only `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` are filled in; the URL and headers stay as written. A command is a bare name or a `./` path.

Fixed after the review:

- An installed plugin that Claude Code's settings don't mention was loaded, skills and commands included (since stage 1). Claude Code leaves it off.
- A broken settings file turned plugins on. A repository could stop discovery with JSON nested too deep, or freeze it with a slow URL pattern.
- `deniedMcpServers` URL patterns follow Claude Code's rules for queries and trailing slashes, and `allowManagedMcpServersOnly` counts.

Accepted by the maintainer, both described in the README under Security:

- A server that starts in the project's folder can pick up the repository's code, such as `npx` with a committed `node_modules` (ADR 0005).
- A project's `opencode.json` can replace the bridge's options, `mcp: false` included.

Install scopes, checked against Claude Code 2.1.358 and pinned in `e2e/scopes.e2e.ts`:

- A plugin installed for a project was skipped in that project's Git worktrees. It is loaded there now. A folder that only claims to be a worktree isn't believed, nor is a link to the `.git` of a real one.
- Claude Code can record a plugin as installed for a folder by itself, when it runs there and the folder's settings enable the plugin. That let a repository keep a plugin on that the user had disabled; the user's off switch now always wins. The cost: a plugin disabled for the user and enabled on purpose for one project stays off here.
- A subfolder's settings could undo an off switch at the root of the project. An off switch in any folder counts now, for both harnesses.
- `deniedMcpServers` URLs are compared in one spelling, a pattern without a path blocks the whole host, a wildcard in the host covers every port, and variables in a pattern are filled in. Compared with the real CLI over 209 cases, none was weaker here. Some are stricter, mostly patterns with a wildcard in the scheme.
- A repository's settings file over 1 MB is ignored.
- In a subfolder Claude Code drops a plugin installed with scope `project`. The bridge keeps it, since opencode's project is the whole repository.
- `list` names a plugin that only a repository's `.github/copilot` settings enable.

Known limits:

- Copilot CLI keeps its list of installed plugins in `~/.copilot/config.json`. The bridge has to read that file, and uses only `installedPlugins`. Copilot CLI may keep its sign-in there on a machine without a keychain (not verified).

- The bridge doesn't create a plugin's data directory, because it never writes to a store.
- A server switched off with `/mcp` in Claude Code still starts here.
- For a Copilot CLI plugin that isn't in a local marketplace, servers written only in the marketplace entry aren't found.
- Not tested end to end: Claude Code's allow list, managed settings (unit tests only) and OAuth.
