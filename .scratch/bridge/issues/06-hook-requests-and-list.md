# 06: Clearer hook requests and `list` lines

**What to build:** what I approve and what `list` says about hooks is never misleading. These are the low findings left from the last review of ticket 03.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] When a hook asks about a patch, a deleted file is shown as deleted and a moved one as moved, not as an empty write, and the request's metadata always holds the original patch (`ask()` in `src/hooks/moments.ts`)
- [ ] `list` names an `mcp_tool` hook whose server is disabled in the opencode config (`withoutServer` in `src/cli.ts`)
- [ ] `list` prints a hook's server name so that line breaks and colour codes in it have no effect (`src/cli.ts`)

## Comments

All three were reproduced with opencode 2.6.7. The hooks themselves see the right files, and a rejection holds.

From reading only: `list` would call a server that another opencode plugin adds "not in your opencode config", although a hook can call it.
