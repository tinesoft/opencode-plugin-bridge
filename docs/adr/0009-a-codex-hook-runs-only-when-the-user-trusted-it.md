# A Codex CLI hook runs only when the user trusted it in Codex CLI

Codex CLI asks the user to approve each hook of a plugin, and saves a hash of the hook's declaration and one of the plugin's files. The bridge computes both and runs a hook only when they match. Running any other would bypass an approval that the user counts on.

A hook without a match is one of two things, as in Codex CLI:

- **Never approved:** it isn't there. `list` names it, and says to approve it in Codex CLI.
- **Approved, and the plugin has changed since:** it doesn't run, and counts as a hook that fails (ADR 0007). Mostly the call goes on. A hook with `onFailure: "block"` blocks it until the user approves the hook again. `list` says so. Taking it for absent would let an update, or whoever can write to the store, silently switch off a check that the user relies on.

The files are hashed right before each run, with nothing between the check and the start of the hook: a store can change after discovery.

This is an exception to "everything enabled in its harness is active by default". The other two harnesses have no such approval, so nothing changes for them.

## Considered options

- **Run the hooks of every enabled plugin**, as for the other harnesses. Simpler, but code that Codex CLI holds back would run in opencode.
- **Accept any saved approval without comparing.** An update could then bring a hook nobody approved.

## Consequences

The hashes aren't documented. `e2e/` compares them with those of the real CLI. When a new version changes them, no hook runs until the bridge follows: it fails towards not running. The same goes for a hash that the bridge can't reproduce for certain, such as that of a number whose spelling it can't read.

An update of a plugin ends the trust in its hooks, as in Codex CLI. The user approves them again there, since the bridge never writes to a store.

Each run of a hook reads all files of its plugin. The bridge does that in small steps, so that opencode goes on, and up to 512 MB or 50,000 files. Beyond that the hook fails. The time counts as the hook's own, as in Codex CLI.

Trust counts only for a plugin loaded from Codex CLI. When Claude Code or Copilot CLI has the same plugin, that copy is the one loaded, and its hooks run although the user may not have trusted them in Codex CLI: the user enabled that copy in a harness without such an approval.
