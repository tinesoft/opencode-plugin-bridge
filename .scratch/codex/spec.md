# Bridge Codex CLI plugins into opencode v2

**Status:** ready-for-agent

This spec covers only what Codex CLI adds or does differently. Everything else follows the bridge's own spec (`.scratch/bridge/spec.md`), whose rules hold for every harness.

## Problem Statement

I installed plugins with Codex CLI, and I also work in opencode. The bridge brings my Claude Code and Copilot CLI plugins there, but not those of Codex CLI. I would have to install them again with another harness, and switch them on and off in two places.

## Solution

The bridge reads Codex CLI's store as a third harness. A plugin I installed and enabled there is usable in opencode under `plugin:component`, with nothing more to set up. My switches and my trust in hooks, given in Codex CLI, keep counting. `list` shows what comes from Codex CLI, and why anything is skipped.

## User Stories

Every component

1. As a Codex CLI user, I want the plugins I installed there to work in opencode, so that I don't install them twice.
2. As a Codex CLI user, I want a plugin I disable there to be off in opencode within seconds, so that I have one switch.
3. As a Codex CLI user, I want the version that Codex CLI itself uses, so that both behave the same.
4. As a Codex CLI user, I want a plugin I removed to be gone even if files of it remain, so that nothing old keeps running.
5. As a user of several harnesses, I want a plugin installed in more than one to load once, so that I don't see everything double.
6. As a current user of the bridge, I want nothing to change for my Claude Code and Copilot CLI plugins, so that an update is safe.
7. As an opencode user, I want an option that turns off everything from Codex CLI, so that I choose what the bridge adds.
8. As an opencode user, I want to leave out one plugin of Codex CLI only, so that another harness's copy can load.
9. As a security-conscious user, I want a repository's Codex config to be unable to turn a plugin on, so that opening it runs no third-party code.
10. As a team member, I want a repository's Codex config to be able to turn a plugin off, so that a project can opt out.
11. As an administrator, I want Codex CLI's managed settings to count as they do there, so that a blocked plugin stays blocked.
12. As a security-conscious user, I want nothing else of my Codex config to be shown or logged, so that a token in it stays private.
13. As a security-conscious user, I want the bridge never to open Codex CLI's sign-in, so that it can't leak.
14. As a Codex CLI user, I want the bridge never to write to its store, so that it can't break Codex CLI.
15. As a Codex CLI user with a broken config, I want nothing loaded from there and a reason, so that no switch is silently lost.

Skills and commands

16. As a Codex CLI user, I want a plugin's skills under the names I know from there, so that I find them.
17. As a Codex CLI user, I want the commands that Codex CLI made into skills, so that I have in opencode what I have there.
18. As a Codex CLI user, I want `list` to say why a command is missing, so that I don't think the bridge lost it.
19. As a Codex CLI user, I want a skill I turned off there to be off here, so that I have one switch.
20. As a Codex CLI user, I want `list` to name the agents and apps that aren't carried over, so that I know what is missing.

MCP servers

21. As a Codex CLI user, I want the MCP servers of my plugins to start in opencode as they do there, so that their tools are there without configuration.
22. As a Codex CLI user, I want a server I turned off there to stay off, so that nothing starts against my will.
23. As a Codex CLI user, I want a server that can't start in Codex CLI to be skipped with a reason, so that I don't look for a fault in the bridge.

Hooks

24. As a Codex CLI user, I want the hooks I trust there to run in opencode, so that a plugin's checks keep working.
25. As a security-conscious user, I want a hook I haven't trusted to stay off, so that no unapproved code runs.
26. As a security-conscious user, I want a changed plugin to lose its trust, so that an update can't bring a hook I never saw.
27. As a Codex CLI user, I want `list` to say that a hook isn't trusted, so that I know to approve it in Codex CLI.
28. As a plugin author, I want my hooks to get Codex CLI's tool names, fields and variables, so that they run unchanged.

## Implementation Decisions

Discovery

- Codex CLI is a further harness, `codex`, beside `claude` and `copilot`: in the options, in `disable` (`codex:name`) and in `list`. Its reader is a module of its own with the interface of the other two, and discovery combines all three.
- The store is `$CODEX_HOME`, or else `~/.codex`. Codex CLI takes an empty one for unset, and resolves a relative one against the folder it runs in, which would let a repository bring a store of its own (ADR 0002). With a relative one the bridge loads nothing from Codex CLI, and `list` names the variable: in the usual store, a plugin can be on that is off in the one Codex CLI uses. The same goes for the variables of the other harnesses, and for a relative `OPENCODE_PLUGIN_BRIDGE_MANAGED_DIR`, for Claude Code and Codex CLI.
- With the option `codex` off, nothing of Codex CLI is read: its plugins have no agents, whose limits would hold all the same.
- A fault of the bridge in one plugin, or in the reader for Codex CLI, leaves the other plugins and harnesses alone. `list` says so, without the message, which could quote the config.
- A plugin is on when the config of the user or an administrator has an entry for its key that isn't `enabled = false`. An entry without `enabled` counts as on. Without an entry it is off, even if its files are in the cache.
- A plugin's files are in the cache, by marketplace, name and version. A version called `local` wins, then the highest one. Plugins of a local marketplace are copied there too, so Codex CLI has no live plugins.
- A repository's `.codex/config.toml` can turn a plugin off, never on (ADR 0002). Codex CLI obeys that file only in a project the user trusts; here the off switch counts in any project, as for the other harnesses. Only `managed_config.toml` beats it. The limit on the size of a repository's settings files holds.
- Every folder from the project's root down to the one that is open can have such a config, as in Codex CLI.
- `[plugins._default]` and `[features] plugins` count too: the first for entries without `enabled`, the second for all plugins.
- Codex CLI's managed settings count. `/etc/codex/config.toml` gives defaults, which the user's config beats. `managed_config.toml` and `requirements.toml` there beat the user's. A plugin that only the system's or the managed config lists is on, as in Codex CLI. `managed_config.toml` also turns on a plugin that the user or a repository turned off. These files are the administrator's, so ADR 0002 holds. The requirements can limit the marketplaces to some sources.
- When a user's or managed config is broken, nothing is loaded from Codex CLI.
- When several harnesses have a plugin, the order is Claude Code, Copilot CLI, Codex CLI. The reason in `list` names the harness whose copy is loaded.
- The config is read with `smol-toml`, a new runtime dependency. Only the settings for plugins and their servers, marketplaces, skills and hooks, the switch for plugins as a whole, and the names of the user's own MCP servers are used. Nothing else of it is printed or logged, not even in a parser's error message (ADR 0008).

Skills and commands

- A skill's id uses the `name` in its frontmatter, as in Codex CLI, not the name of its folder. The part before the colon is the manifest's `name`. For a manifest without one, Codex CLI uses the folder, which is the version, as in `local:skill`. The bridge uses the plugin's name in its key there, on purpose: unrelated plugins would share a name otherwise.
- What Codex CLI refuses in a SKILL.md is left out, with the reason in `list`: a `name` or `description` that is a list or there twice, `metadata` that is no map, a byte order mark, no frontmatter.
- The limits on the size of a plugin's files (the bridge's own spec) hold for an `openai.yaml` as for a frontmatter.
- Commands appear only as the skills Codex CLI converted them to, under its names: `plugin:source-command-list`. The bridge converts nothing itself. `list` names a command that Codex CLI left out. It does so for one that uses arguments, embedded shell or `@file`, has no description or too long a name or text, is a README, or shares its name with another.
- Skills the user turned off in the config are off: by `name = "plugin:skill"` or by the path of the SKILL.md. The last entry that fits counts. A repository's entries don't, as in Codex CLI.
- Codex CLI changes nothing in a skill's text (seen in the real CLI): path variables, `$ARGUMENTS`, `$1`, embedded shell and `@file` reach the model as they are written. A skill typed with `$plugin:skill` comes in a message of its own, and what is typed after it stays in the user's prompt. The bridge does the same: it fills in nothing, and attaches the skill beside the typed text. This differs from Copilot CLI's plugins, whose path variables the bridge fills in.
- Codex CLI ignores `disable-model-invocation` and `user-invocable`, so the bridge does for its plugins. `policy` in a skill's `agents/openai.yaml` counts: `allow_implicit_invocation: false` keeps the skill from the model, and `products` without `codex` leaves it out.
- An Agent Plugins package has only the skills right below `skills/`, and no commands.
- A converted command is a skill and a command: the option `skills` or `commands` turns it off.
- Agents and apps aren't carried over, and `list` says so. Codex CLI doesn't load a plugin's agents: confirmed end to end.

MCP servers

- A server is started as Codex CLI starts it. Codex CLI fills in path variables only for an Agent Plugins package. In another plugin's file they stay as text. Codex CLI starts such a server all the same, with the text in an argument or in `env`. The bridge skips it, with the reason in `list`, since it can't work as its plugin means it to.
- A server is looked up in the one place Codex CLI takes: the manifest's `mcpServers`, as an object or as the path of a file, or else `.mcp.json`. For an Agent Plugins package it is `mcp.json`. A `.codex-plugin/plugin.json` beside it only adds `env_vars` to its servers.
- Most servers start in the project's folder, those of an Agent Plugins package in the plugin's, and a `cwd` changes either (ADR 0005). A server whose folder isn't there is skipped, and so is one whose command is a relative path without a `cwd`.
- A server's environment is limited to what Codex CLI gives (decided by the maintainer): a short list of variables, the user's certificates, those in `env_vars`, and `env`. opencode starts a server with all of its own variables and has no option against it. On Linux and macOS the bridge starts it through a script for `/bin/sh`, which withholds every variable that isn't allowed, whatever its name, when the server starts and each time it starts again. The server then takes the script's place, with its arguments as they are. No value is in the list of processes, only names of variables. On Windows there is no such program, and the limit holds only in part: the variables that opencode had at the last discovery become empty, and one set after that reaches a server that starts later.
- A remote server gets the headers that Codex CLI sends: `http_headers`, `env_http_headers` and `bearer_token_env_var`. Codex CLI ignores the field `headers` outside an Agent Plugins package. The bridge registers the server without them, and `list` says so without the values.
- The user's settings for a plugin's single servers count, over those the plugin ships. A server limited to some of its tools is skipped, as for Copilot CLI, since opencode would offer them all.
- A tool with the approval mode `prompt` or `writes` asks in opencode before each call (decided by the maintainer), also when a rule allows it or the user once chose "always". A rule that denies it stays. opencode doesn't tell which tools only read, so `writes` asks for all of them. Nor does it tell `a.b` from `a_b`: when one of them asks, both do. With the default `auto`, and with `approve`, opencode's own rules decide.
- A repository's config can turn a server off, limit it (so it is skipped) or have its tools ask, in any project. It can't do the opposite.
- Codex CLI has each server name once. Of two plugins with one, the first by key counts, even when its server is off. A plugin that is off, or that the option `disable` leaves out, doesn't count. One whose copy from another harness is loaded does: it is on in Codex CLI, which gives its server the name. The user's own server of the name beats both. The bridge follows, and `list` names the reason.
- The managed requirements count. Once they name a server of a plugin, each server of a plugin has to be named, with the right command or URL.

Hooks

- A hook runs only when the user trusted it in Codex CLI and neither its declaration nor the plugin's files have changed since (ADR 0009). The files are checked again each time a hook runs, as Codex CLI does.
- A hook that was approved, and whose declaration or plugin has changed since, never runs and counts as one that fails, as in Codex CLI (decided by the maintainer). With `onFailure: "block"` it blocks the call until the user approves it again, and `list` says so. One that was never approved is simply not there.
- The hooks that the user approved stay as failing ones when their plugin is refused for its size, or because a refused copy holds it back: Codex CLI has no such limits and still asks them. They never run. With `onFailure: "block"` they block, at each event where they do in Codex CLI. `list` names them, and both it and the reason of a blocked call name the way out. When the bridge can't read the declaration of a hook that has an approval, it can't know what the hook guards. `list` then says that approved hooks are missing. A plugin or hook that is off, and the options `hooks`, `disable` and `codex`, leave none.
- A hook the user turned off stays off, trusted or not.
- An approval from an older Codex CLI has no hash of the files. It counts only when the baseline that Codex CLI keeps for it matches. Without a baseline, and with an unchanged declaration, the hook is untrusted: the bridge doesn't create one. A baseline that is empty, can't be read or doesn't match makes the hook a failed one, as a changed declaration does.
- Trust counts only for a plugin loaded from Codex CLI. The hooks of Claude Code's or Copilot CLI's copy run without it.
- Codex CLI skips `prompt` and `agent` hooks. So does the bridge, with the reason in `list`.
- A hook that fails does what it does in Codex CLI (ADR 0007).
- An `mcp_tool` hook calls a server by the name in its plugin's file: its own plugin's, else that of another Codex CLI plugin, never one that the user or a repository gave opencode. Codex CLI never asks for such a call. The bridge does when the user set an approval for the server, for the hooks of every harness (decided by the maintainer).
- All hooks of a moment run at once. The first refusal in the order of their declaration counts, and the last new input to arrive.
- A hook can't allow what opencode's rules ask for or deny, as with the other harnesses.

## Testing Decisions

- A good test checks what a user or the host sees: ids, reasons, prompts, tool calls. It doesn't check how files are read.
- The three seams of the bridge's spec serve here too, and no new one is added:
    - **Discovery on a fake home**, for the store, versions, switches, order, trust and what `list` says.
    - **The real CLI through the end-to-end rig**, with Codex CLI pinned as a dev dependency beside the other two. Its own output is the reference for which plugins and skills there are, and for the hashes.
    - **The plugin on a mock host**, for a store that changes while a hook is about to run.
- Every behaviour of Codex CLI is pinned end to end first, then matched. Where its docs or its source disagree with the CLI, the CLI counts.
- Tests never use the real `~/.codex`.
- ADR 0002 gets a test for each component type: a repository that enables a plugin the user turned off.
- Prior art: the discovery tests of Copilot CLI, and the end-to-end tests that compare names and hooks with the CLIs.

## Out of Scope

- Agents and apps of a Codex CLI plugin.
- Converting commands that Codex CLI leaves out.
- Approving hooks from opencode. The user does that in Codex CLI.
- Installing, updating or configuring plugins of Codex CLI.
- Codex in the IDE, in the ChatGPT app and in the cloud, session-only plugins, and policy delivered by MDM or a server.

## Further Notes

Tickets: skills and commands (01), MCP servers (02), hooks (03).

Plugins from OpenAI's own marketplace are untested: its name is reserved, so it couldn't be added by hand, and it may need a sign-in. The README says so until the maintainer has signed in, installed one, and the store has been compared.

Observed with Codex CLI 0.180.0 on Linux, on a throwaway home with superpowers, hookify and two test plugins. Facts marked "source" in the tickets were read in the code of that version and not seen in a session.
