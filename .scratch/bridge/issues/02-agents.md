# 02: Agents

**What to build:** the agents of my enabled plugins are available as subagents in opencode, with their tool limits. `list` shows each one, or why it is skipped. An `agents` option turns them all off.

**Blocked by:** 01 (both extend discovery, the options and `list`; the maintainer reviews 01 first)

**Status:** resolved

- [x] An agent of a Claude Code plugin and one of a Copilot CLI plugin each run as a subagent in opencode, end to end
- [x] Ids match the names each CLI gives, behind the plugin's name
- [x] Allowed and disallowed tools become permission rules, for both harnesses, parts of a tool and MCP tools included
- [x] The tool limits hold against a global rule that allows more, and against one under the agent's id (ADR 0006)
- [x] An unknown tool name grants nothing, and `list` names it
- [x] An agent that names a model runs on the session's model, and `list` shows the model it names
- [x] A field the user sets under the agent's id in opencode wins, and `disabled: true` turns the agent off
- [x] `maxTurns` limits the agent's steps
- [x] Disabling a plugin in its harness removes its agents, without a restart
- [x] A repository can't add an agent of a plugin that the user didn't enable (ADR 0002)
- [x] `agents: false` adds none
- [x] The README says how to change, turn off or widen an agent, and which fields are ignored
- [x] Agents leave the README's "Not yet" row and `list`'s "not carried over"

## Comments

The decisions are in the spec, under Implementation Decisions, and in ADR 0006.

Observed before building. What the bridge relies on is pinned in `e2e/agents.e2e.ts`.

opencode 2.6.7:

- `editor.update` on a missing id creates the agent, with mode `primary` and rules that allow everything. Set `mode: 'subagent'`.
- The user's agents, from `opencode.json` or `agents/*.md`, aren't in the editor when the bridge's transform runs, on a reload either. opencode merges them over the bridge's afterwards. A field they don't set keeps the bridge's value, and their rules come after the bridge's.
- Global `permissions` are added after the agent's rules, and the last match wins.
- `ctx.permission.hook('evaluate')` gets the agent, the action and the resources. Setting `effect` to `deny` there refuses a call that a rule allows, with the hook's `message`. The tool stays in the agent's tool list.
- `write` and `edit` both need the action `edit`. A shell command's resource is its text: with only `git *` allowed, `git --version && echo x` and `git --version $(echo x)` are denied.
- An MCP tool's action is `<server>_<tool>`, with `:` as `_`. The agent also needs `execute`, which alone doesn't allow `webfetch`.
- The action `subagent` has the agent's id as its resource.
- A subagent whose model isn't available fails with "Model unavailable".
- `GET /api/agent` is empty until the location has loaded: poll it in tests.

Claude Code 2.1.358 and Copilot CLI 1.0.129:

- An unknown name in `tools` grants nothing. A list with only unknown names, or an empty one, leaves no tools in Claude Code. Copilot CLI keeps `skill` and `sql`.
- Claude Code enforces `disallowedTools`. Copilot CLI ignores it.
- Both accept `tools` as a comma-separated text or a list. Copilot CLI has names of its own, such as `read` and `search`.

Answers to what was to check while building, pinned in `e2e/agents.e2e.ts`:

- An agent with only `Read` can read its plugin's files outside the project: the bridge adds opencode's own `external_directory` rule, which allows it. A user's rule comes later and still counts.
- The hook covers calls made inside `execute`, `fetch` included. It isn't enough by itself: some of opencode's tools ask for no permission (`opencode.session.rename`), so a global rule that allows more would open them. `execute.before` refuses those.
- A session that goes on after its plugin was disabled keeps the limits, also when the user has an entry under the agent's id, which then stays behind as an agent that may do anything. Without an entry, opencode no longer knows the agent, and its tools don't run.
- `Bash(git *)` in `tools`: Claude Code gives the whole `Bash` and runs any command. Copilot CLI gives nothing. The bridge allows `git *`.
- `Bash(rm *)` in `disallowedTools`: Claude Code takes `Bash` away entirely.
- The manifest's `agents` replaces the default folder in both. Claude Code takes only `.md` files there, Copilot CLI folders too. Claude Code adds the `agents` of a marketplace entry; Copilot CLI ignores them.
- An Agent Plugins 1.x package keeps its agents in `com.github.copilot/agents`. Copilot CLI ignores its `agents` folder.

More about the CLIs:

- Claude Code loads any `.md` file as an agent, even without frontmatter, and repairs YAML such as `description: a: b`. Of two agents with one name, either can win, from one session to the next. It splits `tools` at spaces too, and `mcp__srv__he*` allows nothing.
- Copilot CLI wants valid YAML and a `description`, and `x.agent.md` wins over `x.md`. Tool names ignore case. An MCP tool is `srv/hello` or `srv-hello`.

Where the limits of ADR 0006 do not hold. The maintainer has accepted all three:

- **Shell redirection.** opencode leaves a redirection out of what it asks for, so `Bash(git *)` allows `git log > file` even without `Edit`. It asks for nothing when all it finds is `cd`, so an agent with any part of the shell can write with `cd . > file`. A bare `> file` is refused. Pinned in `e2e/agents.e2e.ts`.
- **Another opencode plugin** whose `evaluate` hook runs after the bridge's can allow the rest of a partly allowed tool (`Bash(git *)` ran `touch`), when a global rule allows that tool. A tool denied altogether stays refused by `execute.before`.
- **An uninstalled plugin.** Its limits are kept until opencode restarts. Then the bridge doesn't know them, and the user's entry under the agent's id is an agent of their own that may do anything.

Found in the review, reproduced and fixed. Every way in is pinned in `e2e/limits.e2e.ts`, with global rules that allow everything:

- opencode gives `execute.before` no information on a tool called by its dotted name (`opencode.session.create`). The bridge looks the tool up with `ctx.tool.list()`.
- A tool can share its permission with others: `opencode_worktree_remove` has `edit`. The limits of a tool in a namespace count for its own name too.
- A server whose name begins with a namespace of opencode's own (`opencode_session`) got opencode's tools. `RESERVED` has every beginning, and a test compares it with the tools that opencode registers by default. `machine` and `console_watch` are off by default, and come from its code.
- `disallowedTools: mcp__srv__tool(x)` denied nothing.
- A no-break space after a fence and a YAML merge key hid the limits. Frontmatter with a quoted merge key counts as unreadable, and so does one that needs a repair and has an anchor, a tag, a merge, a `? key` or a key with an escape.
- A user's entry under the id of a skipped agent, or of one whose plugin is off (in the harness, or by `agents`, `disable`, `claude` or `copilot`), had no limits. `Discovery.off` has the installed plugins that are off.
- A link led out of `Read(src/**)` and `Edit(src/**)`.
- The limits were updated only after `ctx.mcp.reload()`, which waits for the slowest server. A server that never answered left a newly enabled plugin's servers open to every agent for about half a minute. They are now worked out as soon as the plugins change, and count the servers of a plugin that was just turned off, which run on until opencode has reloaded.
- `ctx.mcp.list()` shows a server that a later plugin adds. The bridge asks before each call of an agent with limits, and on `mcp.status.changed`.
- With a global rule that allows everything, `question` is offered to an agent, as it is to opencode's own `general`.

Decided while building:

- A disallowed part denies the whole tool, as in Claude Code. The spec said a rule for that part.
- A Copilot CLI agent with a `tools` list keeps opencode's `skill`, as there.
- Disallowing `Agent` also denies opencode's tools that create or prompt a session or an automation.
- An agent is skipped when its frontmatter or `disallowedTools` can't be read, or when two of a Claude Code plugin have one name.
- An allowed part that opencode can't express is left out and reported: `?` or `\` in a shell pattern, a path other than `folder/**`, a wildcard domain.
- `NotebookEdit` in Claude Code is `edit` for `*.ipynb` only. `PowerShell` allows nothing, and disallowing it denies the shell.
- A server whose name begins with `opencode`, `automation`, `browser`, `console_watch`, `machine` or `generate` (then `_` or nothing), or is `console`, can't be allowed by `tools`: its tools can't be told from opencode's own. `list` says so.
- `CronCreate`, `SendMessage`, `EnterWorktree` and the like have counterparts that can do more in opencode, so they count in `disallowedTools` only.
- A server that another opencode plugin adds counts as one the user configured.

For ticket 03 (hooks):

- `src/agents.ts` has the tables from harness tool names to opencode's (`CLAUDE_TOOLS`, `COPILOT_TOOLS`, `ONLY_DISALLOWED`), not exported yet. Hooks need the other direction, and must tell `Write` from `Edit`.
- `withLimits(plugins, configured)` runs after `withoutTaken`. `toolPrefix` (`src/mcp.ts`) gives the start of a server's tool names.
- `actionsOf` (`src/index.ts`) tells which tool a call means, whatever name the model uses. Hooks need it too.
- `limitAgents` (`src/index.ts`) registers `ctx.permission.hook('evaluate')` and `ctx.tool.hook('execute.before')`. A hook of a plugin must not allow what these refuse: register it before them, or never set `allow`.
- `finish` (`src/components.ts`) still lists `hooks` as not carried over. `SkippedComponent` holds an id and a reason for any component type. `Markdown.state` says whether frontmatter was valid.
- In the rig: `use(tool, input)` makes the stub model call a tool, also in Claude Code (`claudePrompt`), and nests for subagents. `callAs(agent, tool, input)` returns what opencode's tool answered.

Not tested: Copilot CLI's web tools (absent offline; the names are from its documentation), Windows and macOS.

Prior art, both MIT: claude-4-opencode and opencode-rosetta.
