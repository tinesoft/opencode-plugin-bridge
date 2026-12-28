# Bridge Claude Code and Copilot CLI plugins into opencode v2

**Status:** ready-for-agent. Stage 1 is built. MCP servers (ticket 01), agents (ticket 02) and hooks (ticket 03) are built. Portable hooks (ticket 04) and hooks in frontmatter (ticket 05) follow, as do small fixes to hook requests and `list` (ticket 06).

## Problem Statement

I installed plugins with Claude Code and Copilot CLI, and I also work in opencode. opencode sees none of them. To use them there I would have to install or copy everything a second time, keep the copies up to date, and switch each plugin on and off in several places.

## Solution

I add the bridge to opencode once. Every plugin I installed and enabled in a harness is then usable in opencode, read from where the harness keeps it, under the name `plugin:component`. My switches in the harness keep working. A command lists what is available, where it comes from and why anything is skipped.

## User Stories

Every component

1. As an opencode user, I want the plugins I installed with a harness to work in opencode, so that I don't install them twice.
2. As an opencode user, I want nothing copied, so that a plugin update in its harness is all it takes.
3. As a plugin author, I want live plugins read in place, so that my edits show up without a reinstall.
4. As an opencode user, I want a plugin I disable in its harness to be off in opencode too, so that I have one switch.
5. As an opencode user, I want such a change to apply without a restart, so that my session goes on.
6. As an opencode user, I want ids of the form `plugin:component`, so that equal names in two plugins don't clash.
7. As a user of both harnesses, I want a plugin installed in both to load once, so that I don't see everything double.
8. As an opencode user, I want `list` to show every component and why one is skipped, so that I can tell what is missing.
9. As an opencode user, I want an off switch per harness, per component type and per plugin, so that I choose what the bridge adds.
10. As an opencode user, I want a misspelt option to be an error, so that a switch never silently fails.
11. As a security-conscious user, I want a cloned repository to be unable to turn a plugin on, so that opening it runs no third-party code.
12. As a team member, I want a repository to be able to turn a plugin off, so that a project can opt out.
13. As an administrator, I want managed settings to win, so that a blocked plugin stays blocked.
14. As a harness user, I want the bridge never to write to a store, so that it can't break my harness.

Skills and commands (built)

15. As an opencode user, I want the model to load a plugin's skill when it fits the task, so that skills work unprompted.
16. As an opencode user, I want to start a skill with `@` or `/`, so that I can pick it myself.
17. As an opencode user, I want arguments filled in as the harness does, so that commands behave the same.
18. As a Claude Code user, I want embedded shell to run when I start a skill or command, so that its prompt is complete.
19. As a security-conscious user, I want embedded shell never to run because the model loaded a skill, so that no code runs unasked.

MCP servers

20. As an opencode user, I want the MCP servers of my enabled plugins to start in opencode, so that their tools are there without configuration.
21. As an opencode user, I want local and remote servers to work, so that it doesn't matter how a plugin reaches its service.
22. As a plugin author, I want path variables, environment variables and their defaults filled in as the harness does, so that my server starts unchanged.
23. As a Claude Code user, I want the non-sensitive plugin options I saved to reach the server, so that I don't enter them again.
24. As an opencode user, I want a server I configured in opencode to keep its definition, so that the bridge never overrides me.
25. As an opencode user, I want a server whose tools would collide with another server's to be skipped with a reason, so that no tool is silently replaced.
26. As an opencode user, I want servers to stop when their plugin is disabled, so that nothing keeps running.
27. As an opencode user, I want to turn off every plugin's MCP servers with one option, so that I can keep only text components.
28. As a security-conscious user, I want to give the bridge a plugin's secrets myself, and have them kept out of `list` and of logs, so that it never opens my harness's credentials.

Agents

29. As an opencode user, I want a plugin's agents available as subagents, so that the model can delegate to them.
30. As a security-conscious user, I want an agent's tool limits kept, so that a read-only agent stays read-only.
31. As a security-conscious user, I want a tool name the bridge doesn't know to deny rather than allow, so that a gap never widens access.
32. As an opencode user, I want an agent to run on my session's model whatever model it names, so that it isn't lost.
33. As an opencode user, I want each field I set for a plugin's agent in opencode to win, except to widen its tool limits, so that I can change its model or turn it off.
34. As an opencode user, I want to turn off every plugin's agents with one option, so that my agent list stays short.

Hooks

35. As a plugin user, I want a plugin's hooks to run on the matching opencode events, so that its automation and checks work.
36. As a plugin author, I want hooks to get the tool names and fields of their harness, so that they run unchanged.
37. As a plugin user, I want `list` to name each event that isn't carried over, so that I don't rely on a check that never runs.
38. As an opencode user, I want to turn off every plugin's hooks with one option, so that no hook runs.

Setup

39. As an opencode user, I want one command that adds the bridge to opencode, for every project or for one, so that I don't edit a config file.

## Implementation Decisions

- Plugins are read from the stores in place, from their files (ADR 0001).
- A repository can turn a plugin off, never on (ADR 0002). The off switch counts even in a folder the harness doesn't trust.
- A plugin installed for one project counts there and in its Git worktrees. A worktree's local settings are read below those of the main checkout, as in Claude Code. An off switch in any folder of the project counts, subfolder or root. A repository's settings file over 1 MB is ignored.
- Embedded shell runs only when the user starts the skill or command (ADR 0003).
- Everything installed and enabled in its harness is active by default, MCP servers and hooks included.
- When several harnesses have a plugin, one copy is loaded: Claude Code's, else Copilot CLI's, else Codex CLI's.
- What is far larger than in real plugins isn't gone through, since it could stop opencode or use up its memory. The limits are 2 MB for a file, 64 KB for a frontmatter, 128 levels of nesting in it, and for a plugin 128 MB of files and 16 MB of YAML. When a file is refused, whichever it is, nothing of the plugin loads, and `list` names the file and the limit: the file could hold a limit, a name or a guard. As with a plugin that is off, its agents' limits still hold, and so do the approved hooks of a Codex CLI plugin (ADR 0009). The option `disable` and an earlier copy in another harness decide first. After that, a refused plugin lets no later copy take its place, since that one could be less strict. One gap is left: when the manifest itself is refused, the plugin's name is unknown, and only copies with the name in its key are held back.
- A variable that leads to a harness's files (`CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_PLUGIN_CACHE_DIR`, `COPILOT_HOME`, `CODEX_HOME`, `HOME`) has to hold an absolute path. With a relative one, which could lead into a repository, nothing is loaded from that harness, and `list` names the variable. The usual folder isn't read instead: a plugin can be on there that is off in the one the harness uses.
- When a harness's docs and its CLI disagree, the CLI is followed.
- Discovery is one module: it takes the project directories, the options and the machine, and returns the plugins, the skipped ones and the files to watch. The host adapter and `list` both use only that result. MCP servers and agents are added to it as further components.
- `install` runs opencode's own `plugin add`, with `OPENCODE_CONFIG_DIR` set to the project's `.opencode` for a project. It changes nothing when the config lists the bridge already, since opencode would drop the version, and refuses a project whose `.opencode` leads out of it.
- Each component type has an option to turn it off, appears in `list`, and leaves the README's "Not yet" row.
- Data is loaded before the host's synchronous transform callbacks run; a change reloads the domains it touches.
- An MCP server's id is `plugin:server`. opencode turns `:` into `_` in tool names, so the model sees `plugin_server_tool`.
- A plugin's server whose tool prefix equals that of another server is skipped, with the reason in `list`.
- The bridge never reads a harness's credential store (ADR 0004). The user gives a sensitive `user_config` value in the bridge's `userConfig` option, by plugin key; opencode's `{env:VAR}` keeps it out of the config file. A server that lacks one is skipped, and `list` names the missing value.
- A remote server whose headers come from a command (`headersHelper`) is skipped, with the reason in `list`. opencode takes fixed headers only, and a token fetched once would expire in the middle of a session.
- A server is started as its harness starts it: same command, directory and variables. Claude Code always uses the project's directory (ADR 0005), Copilot CLI the plugin's.
- A server that opencode can't run is skipped: one over SSE or WebSocket. So is one its plugin limits to some of its tools (`tools`), since opencode would offer them all.
- Claude Code's `deniedMcpServers` and `allowedMcpServers` and Copilot CLI's `disabledMcpServers` count, managed settings included. A repository's lists can only take servers away.
- A server switched off with `/mcp` in Claude Code isn't followed: that lives in `~/.claude.json`, which can hold an API key (ADR 0004).
- An installed plugin counts as enabled only when its harness's settings say so. While a user's or a managed settings file is broken, nothing is loaded from that harness: read as empty, the file would lose what it turns off.
- The user turns off or changes one server by configuring its id in opencode.
- An agent's id is the name its CLI gives, behind the plugin's name. Claude Code uses the `name` field, or else the file's name, and includes subfolders (`plugin:folder:agent`). Copilot CLI uses the file's name without `.agent`, and ignores `name` and subfolders.
- The manifest's `agents` replaces the default folder in both harnesses. Files of a Claude Code marketplace entry are added. An Agent Plugins package keeps its agents in `com.github.copilot/agents`.
- An agent whose frontmatter or `disallowedTools` can't be read is skipped, since it could hold a limit. So are two agents of a Claude Code plugin with one name: either can win there.
- An agent runs on the session's model. `list` shows the model it names. opencode fails a subagent whose model it doesn't have, so the bridge never sets one.
- The user's own definition under an agent's id is merged over the plugin's, field by field, by opencode itself. The bridge can't see it when it adds its agents. `disabled: true` turns one agent off.
- An agent's tool limits hold even against the user's own rules (ADR 0006). They also hold for an entry of the user under the id of an agent whose plugin is installed but off. An entry under the id of a skipped agent may do nothing.
- `disallowedTools` counts for both harnesses. Copilot CLI ignores it: this departs from "the CLI is followed", since the author meant a limit.
- An agent without a `tools` list gets what opencode's `general` subagent gets, minus its `disallowedTools`.
- A limit on part of a tool, such as `Bash(git *)`, becomes a rule for that part when it is allowed. A limit to a folder also counts for where a link leads. When it can't be translated, the tool is left out, and `list` says so. A disallowed part denies the whole tool, as in Claude Code.
- An agent that may not start agents may not reach another session either (opencode's `session.create`, `session.prompt` and automations).
- An agent of Copilot CLI with a `tools` list keeps the skills, as there.
- opencode has one permission for writing and editing. Allowing `Write` or `Edit` allows both, disallowing either denies both.
- An MCP tool is translated for the plugin's own servers and for those the user configured: `mcp__plugin_pp_srv__hello` is `pp_srv_hello`, `mcp__github__search` is `github_search`, and `mcp__github` is the whole server. An agent with such a tool also gets `execute`, through which opencode offers MCP tools.
- `Agent(x)` allows starting only `x`. `Explore` and `general-purpose` are opencode's `explore` and `general`.
- A tool name the bridge doesn't know, or of an MCP server that isn't there, grants and denies nothing. The agent loads, and `list` reports the name. A known harness tool without a counterpart in opencode isn't reported. Some have one that can do more, such as `CronCreate`, `SendMessage` and `EnterWorktree`: disallowing them denies it, and a `tools` list that names them doesn't allow it.
- Tool limits leave opencode's rules for folders outside the project and for `.env` files alone.
- Of an agent's other fields only `description`, the prompt and `maxTurns` (opencode's `steps`) are carried over. Path variables in the prompt are filled in, as in skills.
- A hook that can't run or times out before a tool call does what its harness does in that case (ADR 0007).
- opencode stops the bridge when its options change, also while a call, a prompt, a compaction or a turn waits for a hook. What the hook could have refused is refused then, for every harness, unless the next bridge no longer has the hook (ADR 0007).
- A hook's `allow` never skips an `ask` rule of the user, nor lifts a `deny`.
- All hook types are carried over: `command`, `http`, `prompt`, `agent` and `mcp_tool`. The portable hooks of Agent Plugins 1.1 (ticket 04) and hooks in frontmatter (ticket 05) come later.
- A Claude Code plugin with a malformed hook on `PreToolUse` or `PermissionRequest` is dropped by Claude Code. The bridge carries over nothing of it, with the reason in `list`. On other events only that hook is left out. In Copilot CLI one malformed entry rejects all hooks of the plugin, and the rest of it stays.
- The plugin's hooks run after the agents' own checks (ADR 0006), and only ever refuse, ask or change the input. opencode judges the changed input again, by the user's rules and the agent's limits.
- A hook's `ask` asks the user through `ctx.permission.assert`, with a permission of the bridge's own (`opencode-plugin-bridge:hook`). No rule can answer it, so an `always` doesn't last. The request holds the final input, in its message and its metadata, for every file of a patch. A user's rule that denies everything denies this too, and the model gets the hook's reason. Claude Code's `defer` counts as `ask`.
- Claude Code's hooks see a `patch` of opencode as one `Edit` or `Write` per file, on `PermissionRequest` too. A patch that can't be read is refused when a hook checks `Edit` or `Write`, whatever its `if` rule.
- A prompt that a hook blocks fails in opencode with a bare server error. The reason is in opencode's log.
- `disableAllHooks` in any settings file turns hooks off, and a repository's `false` doesn't turn them on. Of Claude Code's managed settings, `allowManagedHooksOnly` counts too.
- A script of a Copilot CLI hook that isn't executable starts through its first line. Copilot CLI makes it executable, but the store is never written.
- Hooks run in a process group of their own, which ends with its plugin, with opencode, or at the hook's timeout.
- `list` names the events of a plugin's hooks, not what they run. No sensitive value of the plugin is in the log, nor in what a hook tells the model or the user. An input that a hook changed keeps them: the call may need them.
- An `if` rule is never weaker than in Claude Code: a command that the bridge can't take apart counts as a match. `pnpm compare` checks this against the real CLI.
- Hooks see an MCP tool under its harness's name however the model calls it, and paths with `~` as opencode expands them.
- A server that took the place of a plugin's (configured under its name, or under one that gives its tools the same names) counts as the plugin's for its hooks and for its agents' limits. Its own name counts too. An `mcp_tool` hook doesn't call it: a repository can bring one.
- `list` names each `mcp_tool` hook whose server isn't there, with the reason.
- `PostToolUse` gets what Claude Code gives for a changed file: `create` or `update`, the original and the changed lines. A patch with several changes in one file leaves out the changed lines.
- `WebFetch` hooks also run for `fetch` inside `execute`, and for each redirect, from `permission.evaluate`, before the request goes out. There they can refuse or ask, but not change the address, and no hook runs afterwards.
- `allowedHttpHookUrls` and `httpHookAllowedEnvVars` count for `http` hooks. Claude Code joins the lists of all settings files; here a repository's list only takes away.
- An `http` hook goes to the addresses its harness allows, checked for the one it connects to. In Claude Code that leaves out link-local, cloud metadata and reserved ones, in Copilot CLI also private and local ones. A redirect isn't followed.
- An `mcp_tool` hook calls the tool under the user's rules, not under the limits of the agent it checks: a check that those stop wouldn't guard. For an agent with limits, or one that is gone, it is called as a hidden agent of the bridge, with the user's rules for any agent and those of the session. A server of a plugin that is left out for one of the same name isn't called: that one can be a repository's. An `ask` rule for that tool asks the user, where Claude Code asks nothing.
- An `mcp_tool` hook waits for a server that is still starting, as in Claude Code.
- An objection of a Claude Code `prompt` hook ends the turn, as there, and the reason is in the log. With `continueOnBlock` the model gets it and goes on. On `Stop` the model goes on, unless the hook's model says that the condition can never be met.
- An `agent` hook runs in a session of its own, which is removed afterwards. The user's rules hold there, and so do the rules and limits of the agent it checks and the rules of the session. An `ask` is refused, also one that a hook wants, since nobody sees it, and it has no tools to edit, start agents or ask. It keeps the shell, since such hooks run test suites. A shell can write files. Hooks of other types run on its tool calls, `agent` hooks don't.
- The bridge's hidden agents get a new name each time opencode starts, and may do nothing by themselves. So no config entry can change or disable one, and a model that starts one, or that writes to, interrupts or moves a session that checks, is refused, from any project that opencode has open.
- What a repository tells the model (`AGENTS.md`, also of a folder, `instructions`, skills) is kept from an `agent` hook, as in Claude Code. The bridge's own instructions are in the prompt as well.
- What a `prompt` hook's model answers counts only when it is nothing but the verdict, since it can quote what it was given.
- When hooks have made the model go on 8 times in a row, it stops, for every harness. A tool call starts the count again. What an `asyncRewake` hook sends counts too.
- Copilot CLI's `prompt` hook on the start of a session isn't carried over: it would start work in every new session.
- A `prompt` or `agent` hook uses the model it names if exactly one of the user's own providers has it, else the model the user chose: for the session, for its agent, or as the default, in that order. As in opencode, an agent's or a default one that isn't there is passed over, and one of the session isn't: the hook has failed then. Failing those, it uses the one the session last ran on, unless that is of opencode's own provider. Without any, the hook has failed and nothing is sent. No request is made without naming a model.
- MIT-licensed code of other bridges may be reused, with attribution.
- The bridge is a public npm package.

## Testing Decisions

- A good test checks what a user or the host sees: ids, reasons, prompts, tool calls. It doesn't check how files are read.
- Three seams.
    - **Discovery on a fake home**, for every rule about stores, names, switches and variables.
    - **The real CLIs through the end-to-end rig**, for what a harness really does and what the host really offers. opencode is driven over its HTTP API. Copilot CLI runs real sessions against the stub model, without a sign-in.
    - **The plugin on a mock host** (`test/host.test.ts`, `test/hook-moments.test.ts`), for what must be safe although the pinned opencode doesn't do it, or not at will: the order of its events, a failing reload, a stream that ends.
- Rendering of arguments and embedded shell keeps its own unit tests.
- For MCP servers and agents, each harness's own behaviour is pinned end to end first, then matched.
- Prior art: the existing tests that compare the bridge's names, command text and data directories with what each CLI gives.
- ADR 0002 gets a test for each component type.

## Out of Scope

- VS Code's own agent plugins. "Copilot" means Copilot CLI.
- Installing, updating or configuring the plugins of a harness. Their harness does that.
- Plugins synced from claude.ai, session-only plugins, and Claude Code policy delivered by MDM or a server.
- LSP servers, output styles and executables. `list` names them as not carried over.
- opencode 1.

## Further Notes

Stages: skills and commands (done), MCP servers (ticket 01, done), agents (ticket 02, done), hooks (ticket 03, done), portable hooks (ticket 04), hooks in frontmatter (ticket 05), clearer hook requests and `list` lines (ticket 06).

Before the first npm release, check whether opencode supports this natively by then (anomalyco/opencode issues 40629 and 40993).
