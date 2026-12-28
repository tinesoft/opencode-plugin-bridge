# 01: Skills and commands from Codex CLI

**What to build:** the skills of the plugins I enabled in Codex CLI are available in opencode, under the names Codex CLI gives them, including the commands it converted. `list` shows them, or says why something is missing. A `codex` option turns the harness off.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] A skill of a plugin installed with the real Codex CLI loads in opencode, end to end
- [x] The bridge's skill names equal those that Codex CLI offers its model, for a Codex plugin, a Claude Code plugin and an Agent Plugins package
- [x] Converted commands appear under Codex CLI's names, and `list` names each command that it left out, with the reason
- [x] An entry that is off, or missing, leaves the plugin out; one without `enabled` counts as on
- [x] The version in use is the one Codex CLI uses: `local` first, then the highest
- [x] Disabling a plugin or a single skill in Codex CLI takes effect without a restart
- [x] A repository's config can turn a plugin off, in a project that Codex CLI doesn't trust too, and can't turn one on (ADR 0002)
- [x] Managed settings that turn off or restrict a plugin count
- [x] A broken config loads nothing from Codex CLI, with a reason that quotes nothing of the file
- [x] No other content of the config appears in `list`, in logs or in errors, and `auth.json` is never opened (ADR 0008)
- [x] A plugin in several harnesses loads once, in the order Claude Code, Copilot CLI, Codex CLI, and the reason names the harness that has it
- [x] `codex: false` and `disable: ["codex:name"]` work
- [x] It is confirmed end to end that Codex CLI doesn't load a plugin's agents. `list` names agents and apps as not carried over, and MCP servers and hooks until their tickets land
- [x] Codex CLI is pinned as a dev dependency, and CI installs it
- [x] The README and the package's description and keywords name Codex CLI, with what isn't there yet and that plugins from OpenAI's own marketplace are untested

## Comments

Codex CLI 0.180.0, observed on a throwaway home:

- `codex plugin marketplace add` and `codex plugin add name@marketplace` work without a sign-in. `codex plugin list --json` gives the installed plugins, and `codex debug prompt-input` prints the skills the model is offered, without calling a model.
- It refuses to create its helper programs when its home is under the system's temporary folder. That is only a warning, on stderr.
- The cache is `plugins/cache/<marketplace>/<plugin>/<version>`. Of 1.2.3, 1.9.0 and 1.10.0, it used 1.10.0. A folder `local` beat them all. Reinstalling a newer version removed the older one.
- A plugin without a version is stored under `1.0.0` (seen with an Agent Plugins package).
- An edit in a local marketplace shows up only after a reinstall.
- In a trusted project, a repository's `enabled = true` turned on a plugin the user had turned off. In an untrusted one its config did nothing.
- A plugin from a Claude Code marketplace is copied as it is. Converted commands are added in `.codex-plugin/migrated-command-skills/`, which can exist without a `plugin.json` beside it.
- A skill is turned off by a `[[skills.config]]` entry with `name = "plugin:skill"`. The source also knows entries by path.

Source: a command is left out when its text holds `$ARGUMENTS`, `$1` and the like, `{{…}}`, embedded shell or a word that starts with `@`, when it has no description, or when its name gets too long.

Found out in the real CLI: it changes nothing in a skill's text, and what is typed after a skill stays in the prompt. The spec says so now, and `e2e/codex.e2e.ts` pins it.

### What was built

- `codex.ts` finds the plugins, `codex-config.ts` reads a config, `codex-frontmatter.ts` a SKILL.md, `codex-plugin.ts` a plugin and `codex-policy.ts` the managed limit on marketplaces.
- `CodexConfig` is the only thing that leaves `readCodexConfig()`. Tickets 02 and 03 add the settings they need there, and to its check of types: a config that Codex CLI refuses has to count as broken. `plugins` has each entry whole, so also its `mcp_servers`.
- `loadCodexPlugin()` tells an Agent Plugins package by `isStandard`. `mcpServers` and `hooks` are empty so far, and named in `notCarriedOver`: remove them there when they come.
- `Rig.codexSkills()` gives the ids that Codex CLI offers its model, `Rig.codexPrompt()` runs a session on the stub model, which knows the Responses API with function calls. It has no namespaces of tools and no `custom_tool_call` yet, which Codex CLI uses for MCP tools and `apply_patch`.
- `dataDir` is `plugins/data/<plugin>-<marketplace>`, or `plugins/data/agent-plugins/<sha256 of marketplace, NUL, plugin>` for an Agent Plugins package. Source only: nothing uses it before tickets 02 and 03, which have to check it.

### Decisions

- Asked: should a plugin load that only `/etc/codex/config.toml` or `managed_config.toml` turns on? **Answered by the maintainer: yes, as in Codex CLI.** Those files are the administrator's, not a repository's, so ADR 0002 holds. `managed_config.toml` also beats an off switch of the user and of a repository, as seen in the CLI.
- `[[skills.config]]` counts only in the user's config: in the system's and the managed one, Codex CLI ignores it.
- `/etc/codex/config.toml` holds defaults that the user's config beats. `managed_config.toml` and `requirements.toml` beat the user's. The spec said that all of them win, and is corrected.
- Where a managed file is odd, the bridge loads less than Codex CLI: it counts `enabled = false` for a plugin in the requirements, which Codex CLI ignores, and takes a wrong type in the system's config for broken, also when the user's config overrides it. `[features] plugins = true` in the requirements keeps plugins on in Codex CLI when the user or a repository turned the feature off; here they stay off.
- A manifest without `name`: the bridge names the plugin by its key, Codex CLI by its version folder. See the spec.
- With a relative path in a variable that leads to a harness's files, nothing is loaded from that harness, and `list` names the variable. This holds for `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_PLUGIN_CACHE_DIR`, `COPILOT_HOME`, `HOME` (also when it is empty) and, on Windows, `ProgramData`. A relative `OPENCODE_PLUGIN_BRIDGE_MANAGED_DIR` stops Claude Code and Codex CLI, since a managed limit might be missed. The usual folder is then read only for the limits of its agents.
- Node on Windows throws for a `USERPROFILE` that is empty or `.`, which stopped the bridge and `list`. It counts as no home folder now, with the same reason.
- An old approval is found on Windows also when `CODEX_HOME` has a short name such as `RUNNER~1`, which Codex CLI spells out. Only the source and Node's documentation say so.
- Limits on what is read of a plugin are in `budget.ts`, for all harnesses. One refused file skips the whole plugin, as the spec says, so that no reader has to handle a part that is missing. The limits for one file prevent a crash. The totals only keep memory bounded: a hostile plugin below them takes up to half a minute, but the user enabled it, and it can run code anyway. The largest public plugin found has 3,805 skills, 2.3 MB of frontmatter and 34 MB of files.
- YAML nested beyond 128 levels is refused, which is also Codex CLI's limit. So is YAML whose aliases stand for too much. For a text that isn't valid either, a repair comes first.
- A marketplace's `marketplace.json` has no limit: it isn't a file of the plugin, and without it the plugin's entry would be missing.
- When Claude Code's name for a refused agent can't be known, the limits of the plugin's other agents count as unknown: one of them could have the same name.
- A skill that a link brings in from outside the plugin is left out, as for the other harnesses, though Codex CLI follows links. `list --json` names it.
- A repository's config with a wrong type for a switch counts as off. One that is no TOML, or over 1 MB, is ignored, as for the other harnesses. Codex CLI itself refuses to start with either in a trusted project.
- `disable-model-invocation` is ignored, as in Codex CLI. A plugin that Claude Code users only start by hand can so be loaded by the model.
- For a source of a marketplace that Git and a URL parser could read differently, the managed limit on hosts allows nothing. Codex CLI allows some of those.
- A refused plugin holds back later copies by the name in its key, and by its manifest's name when that could be read. A copy with only the real name in common still loads when the manifest itself was refused. Closing this would mean to load no later plugin at all.
- In `[features]`, a feature that Codex CLI 0.180.0 knows only as a switch takes no table, and `rollout_budget` and `tool_registry` take no switch, as in Codex CLI. The names are in `codex-features.ts`. `e2e/codex.e2e.ts` compares this for every feature that `codex features list` names. A feature that the bridge doesn't know takes either, although Codex CLI 0.180.0 refuses a table for it: it can be a new one with settings of its own, and a broken config would stop every Codex CLI plugin. The switches that the bridge reads (`plugins`, `hooks`, `codex_hooks`) are strict.
- White space around the names in `[[skills.config]]` and in the managed rules for marketplaces is that of Rust: it includes U+0085, and not U+FEFF. A `path` in such a rule is taken as it is, and has to be absolute. All was compared with the patched binary.
- Frontmatter that is no YAML, even once repaired, is read line by line, for Claude Code and Copilot CLI. A line with a line break of its own (a lone carriage return, U+2028, U+2029) counts only for the switches `disable-model-invocation` and `user-invocable`, and doesn't undo an earlier one. A name or description in such a line doesn't count.

### Known limits

- The bridge doesn't watch the file for which it refused a plugin, for any harness, unless that is a hooks file of a Codex CLI plugin. When you make it smaller by hand, the plugin loads after a restart of opencode, or once something that the bridge does watch changes, such as a setting.
- When a new version gives settings to a feature that was only a switch, a table for it counts as a broken config until the bridge follows. Nothing loads from Codex CLI then, and `list` says so.
- What the fields in a feature's table are, and most of those of an app, isn't checked. Codex CLI refuses its config for a wrong one.
- **No end-to-end test covers managed settings.** Codex CLI reads them only from `/etc/codex`, which takes an administrator. They were compared once by hand, in 53 cases, with a copy of the 0.180.0 binary in which only those paths were changed. The bridge had the same plugins on, except where the decisions above say that it loads less. Unit tests pin the rules. Windows' folder rests on the source.
- That `auth.json` is never opened rests on the code, which doesn't name it. No test can see a read.
- Of the faults for which Codex CLI refuses its config, only no TOML and wrong types in `plugins`, `marketplaces`, `skills` and `features` are noticed. Others, such as `profile = "p"`, are not.
- `max_context_tokens = 5.0` counts as valid, and Codex CLI refuses it: the TOML parser gives the same number as for `5`.
- `[skills] include_instructions = false`, which hides every skill from Codex CLI's model, isn't followed.
- Of two skills of a plugin with one name, the first is loaded and `list` names the other. Codex CLI offers both.
- The reason for a left-out command comes from the rules in the source. That there is no converted skill is what counts.
