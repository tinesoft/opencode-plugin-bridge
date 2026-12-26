# 02: Agents

**What to build:** the agents of my enabled plugins are available as subagents in opencode, with their tool limits. `list` shows each one, or why it is skipped. An `agents` option turns them all off.

**Blocked by:** 01 (both extend discovery, the options and `list`; the maintainer reviews 01 first)

**Status:** ready-for-agent

- [ ] An agent of a Claude Code plugin and one of a Copilot CLI plugin each run as a subagent in opencode, end to end
- [ ] Ids match the names each CLI gives, behind the plugin's name
- [ ] Allowed and disallowed tools become permission rules, for both harnesses, parts of a tool and MCP tools included
- [ ] The tool limits hold against a global rule that allows more, and against one under the agent's id (ADR 0006)
- [ ] An unknown tool name grants nothing, and `list` names it
- [ ] An agent that names a model runs on the session's model, and `list` shows the model it names
- [ ] A field the user sets under the agent's id in opencode wins, and `disabled: true` turns the agent off
- [ ] `maxTurns` limits the agent's steps
- [ ] Disabling a plugin in its harness removes its agents, without a restart
- [ ] A repository can't add an agent of a plugin that the user didn't enable (ADR 0002)
- [ ] `agents: false` adds none
- [ ] The README says how to change, turn off or widen an agent, and which fields are ignored
- [ ] Agents leave the README's "Not yet" row and `list`'s "not carried over"

## Comments

The decisions are in the spec, under Implementation Decisions, and in ADR 0006.

Observed with throwaway probes, not yet pinned in `e2e/`.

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

To check while building:

- Whether an agent with only `Read` can read its plugin's files, which lie outside the project (`external_directory`).
- That the hook covers a call made inside `execute`, and a session that still runs an agent after its plugin was disabled: it should keep its limits.
- What each harness does with `Bash(git *)` in `tools`. Claude Code lists `Bash`; whether it holds the agent to the pattern wasn't tested.
- Whether the manifest's `agents` field adds to the default folder or replaces it, in each harness, and where an Agent Plugins 1.x package keeps its agents.

Prior art, both MIT: claude-4-opencode and opencode-rosetta.
