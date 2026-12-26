# 04: Portable hooks

**What to build:** the portable hooks of an Agent Plugins 1.1 package (a root `hooks.json` with the schema `https://agent-plugins.org/schemas/1.1.0/hooks.schema.json`) run in opencode, as Copilot CLI runs them.

**Blocked by:** 03

**Status:** needs-triage

- [ ] Portable hooks run on the matching opencode events, with their own input and answers
- [ ] A portable hook that fails does what Copilot CLI does in that case (ADR 0007)
- [ ] A repository can't run a hook of a plugin that the user didn't enable (ADR 0002)
- [ ] `hooks: false` runs none
- [ ] `list` no longer names them as not carried over

## Comments

Split from ticket 03 by the maintainer.

Copilot CLI 1.0.129, observed in real sessions: portable hooks run together with the package's namespaced hooks file, which goes first. Every failure tried before a tool call lets the call through, exit code 2 included, unlike its native hooks.
