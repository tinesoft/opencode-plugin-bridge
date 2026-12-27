# 03: Hooks

**What to build:** the hooks of my enabled plugins run on the matching opencode events, as their harness would run them. `list` names every event that isn't carried over. A `hooks` option turns them all off.

**Blocked by:** 01, 02

**Status:** resolved

- [x] Hooks in Claude Code's format run, then hooks in Copilot CLI's (camelCase events, PascalCase aliases)
- [x] Tool names and input fields are translated to the harness's vocabulary, both ways
- [x] A hook that can't run or times out before a tool call is handled as its harness handles it (ADR 0007)
- [x] Every hook type of each harness runs: `command`, `http`, `prompt`, `agent` and `mcp_tool`
- [x] A hook's `allow` doesn't skip an `ask` rule of the user, nor lift a `deny`
- [x] `list` names every event that isn't carried over
- [x] A repository can't run a hook of a plugin that the user didn't enable (ADR 0002)
- [x] `hooks: false` runs none
- [x] Hooks leave the README's "Not yet" row and `list`'s "not carried over"

## Comments

Decided: a hook that can't run or times out before a tool call does what its harness does in that case (ADR 0007). Observe each kind of failure in both CLIs and pin it in `e2e/` first.

Decided: a hook's `allow` before a tool call means that it has no objection. The user's own `ask` rule still prompts.

Decided: all hook types are carried over, not only `command`.

Decided: the portable hooks of Agent Plugins 1.1 (a root `hooks.json` with its own schema) are ticket 04. Until then `list` names them as not carried over.

Decided: a `prompt` or `agent` hook uses the model it names if exactly one of the user's own providers has it, else the session's model. It never uses one of opencode's free models that the user didn't choose, since the tool's input is sent to it.

Decided: hooks in the frontmatter of skills and agents are ticket 05. Until then `list` names them as not carried over.

Decided while building (the rest is in the spec):

- A Claude Code `prompt` hook on `PermissionRequest` isn't carried over: its answer has no effect there. Neither is `PreSkillShellCommand`: the bridge runs embedded shell itself (ADR 0003) without asking a hook.
- Copilot CLI runs `preMcpToolCall` hooks and ignores what they answer. So does the bridge.
- Claude Code's hooks run first, then Copilot CLI's on the input they left. A Claude Code hook doesn't see what a Copilot CLI hook changed after it. opencode's rules and an agent's limits do.
- With `onFailure: "block"`, the refusal of an `mcp_tool` hook leaves out the reason, which is in the log: the server can have written it, as Claude Code says too.
- The addresses that Copilot CLI refuses for `http` hooks, and private ones in Claude Code, come from the CLIs' own messages. Only local and link-local ones were tried: a test may not send to a private network.

Decided while fixing the review's findings:

- The model of the session comes from what the user chose (spec). `ctx.model.default()` can't tell that from opencode's own pick, and a transform registered at the start runs before the user's config, so `defaultModel` (`src/hooks/models.ts`) looks each time.
- Decided by the maintainer: with no model chosen anywhere, a hook uses the model the session last ran on, unless it is of opencode's own provider.
- `src/hooks/hidden.ts` holds the bridge's own agents. opencode applies a transform that is registered at the start before the config, and one registered later after it. So `register` adds them early, to get the user's rules, and `close` takes every permission from them by the first request.
- A `fetch` in `execute` is checked in `permission.evaluate`. opencode's hook for a tool call never sees its address.
- The first review ticked "both ways" and "handled as its harness handles it" too early: `~`, direct MCP calls and errors of the bridge were open. They have tests now, in `e2e/hook-guards.e2e.ts` and `test/hook-engine.test.ts`.

Known limits:

- A form that an MCP server opens during a check belongs to no session: the user sees it, and the check waits.
- `if` rules for `Glob` and `Grep` weren't compared with Claude Code: it had no such tools in the compared sessions. Some lines that Claude Code can take apart count as a match here, so a hook can run once too often.
- A program that leaves its process group (`setsid`) isn't stopped.
- Hooks get no `CLAUDE_ENV_FILE`, `effort` or `context_window`. Copilot CLI's get no `transcriptPath`. Its `modifiedResponse` on `subagentStop` has no effect.
- A session starts as `startup`, `resume` or `compact`, never as `clear` or `fork`. `SessionEnd` runs when a session is deleted or opencode stops, with 1.5 s for all.
- A call that a hook wants to ask about waits until someone answers.
- `http` hooks don't use a proxy.
- When opencode is killed during an `agent` hook, its session stays behind, titled "Check by a hook of a plugin".

Names for tickets 04 and 05:

- `src/hooks/declare.ts`: `readClaudeHooks` and `readCopilotHooks` take a `HookSource` and return `DeclaredHooks`. `isPortable` recognises a portable file. `finish` (`src/components.ts`) names both kinds in `skippedHooks` until they are carried over.
- `HookDef` (`src/types.ts`) has `event` as spelt, `moment` in Claude Code's words, and `format`, which decides how a hook is spoken to.
- `Engine.matching` (`src/hooks/engine.ts`) picks the hooks of a moment. Hooks that count only while a skill or an agent is active can be selected there: a `Moment` has its session in `source`. `HookMoments` (`src/hooks/moments.ts`) keeps a `State` per session, with its agent.
- In the rig: `HookRig` (`e2e/hooks-rig.ts`) runs one plugin in its CLI (`inCli`) and in opencode (`inOpencode`) with the same answers of the model. `record(name)` keeps what a hook was given, `check` answers a hook's model, `reload()` waits for changed hooks.

Not tested: real models, Windows and macOS, managed settings against the real CLI, Copilot CLI's `preCompact` and `errorOccurred`, `PermissionRequest`, `Notification` and `PreCompact` in Claude Code itself, hooks over real `https`.

Prior art, both MIT: claude-4-opencode and @harnesstap/opencode-agent-plugin-support.
