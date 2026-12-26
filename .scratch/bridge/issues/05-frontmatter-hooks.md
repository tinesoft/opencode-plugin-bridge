# 05: Hooks in frontmatter

**What to build:** the hooks that a plugin's skill or agent declares in its frontmatter run in opencode while that skill or agent is active, where their harness runs them.

**Blocked by:** 03

**Status:** needs-triage

- [ ] The hooks of a Claude Code plugin's skill run once the skill is invoked
- [ ] The hooks of a Copilot CLI plugin's agent run while the agent does
- [ ] A repository can't run a hook of a plugin that the user didn't enable (ADR 0002)
- [ ] `hooks: false` runs none
- [ ] `list` names those that their harness ignores, and no longer names the others as not carried over

## Comments

Split from ticket 03 by the maintainer.

Observed in real sessions of Claude Code 2.1.358 and Copilot CLI 1.0.129: Claude Code runs the hooks of a plugin's skill and ignores those of a plugin's agent. Copilot CLI does the reverse. In Claude Code a skill's hooks start once it is invoked, don't apply in subagents, and were gone after `--continue`.
