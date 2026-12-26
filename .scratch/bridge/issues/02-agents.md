# Agents

Status: needs-triage

Register each plugin's agents as subagents with `ctx.agent.transform`, off with an `agents` option.

- [ ] Claude Code `agents/**/*.md`, Copilot CLI `*.agent.md`
- [ ] `tools` and `disallowedTools` become permission rules. An unknown tool name denies rather than allows
- [ ] `model` aliases: leave out what has no opencode model

Prior art: claude-4-opencode (`src/translate/tools.ts`) and opencode-rosetta, both MIT.
