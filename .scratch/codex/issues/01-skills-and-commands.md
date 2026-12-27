# 01: Skills and commands from Codex CLI

**What to build:** the skills of the plugins I enabled in Codex CLI are available in opencode, under the names Codex CLI gives them, including the commands it converted. `list` shows them, or says why something is missing. A `codex` option turns the harness off.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A skill of a plugin installed with the real Codex CLI loads in opencode, end to end
- [ ] The bridge's skill names equal those that Codex CLI offers its model, for a Codex plugin, a Claude Code plugin and an Agent Plugins package
- [ ] Converted commands appear under Codex CLI's names, and `list` names each command that it left out, with the reason
- [ ] An entry that is off, or missing, leaves the plugin out; one without `enabled` counts as on
- [ ] The version in use is the one Codex CLI uses: `local` first, then the highest
- [ ] Disabling a plugin or a single skill in Codex CLI takes effect without a restart
- [ ] A repository's config can turn a plugin off, in a project that Codex CLI doesn't trust too, and can't turn one on (ADR 0002)
- [ ] Managed settings that turn off or restrict a plugin count
- [ ] A broken config loads nothing from Codex CLI, with a reason that quotes nothing of the file
- [ ] No other content of the config appears in `list`, in logs or in errors, and `auth.json` is never opened (ADR 0008)
- [ ] A plugin in several harnesses loads once, in the order Claude Code, Copilot CLI, Codex CLI, and the reason names the harness that has it
- [ ] `codex: false` and `disable: ["codex:name"]` work
- [ ] It is confirmed end to end that Codex CLI doesn't load a plugin's agents. `list` names agents and apps as not carried over, and MCP servers and hooks until their tickets land
- [ ] Codex CLI is pinned as a dev dependency, and CI installs it
- [ ] The README and the package's description and keywords name Codex CLI, with what isn't there yet and that plugins from OpenAI's own marketplace are untested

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

To find out first, in the real CLI: whether it changes a skill's text at all, such as path variables, and what it does with arguments typed after a skill. Follow what it does, and write that into the spec. Note that for Copilot CLI the bridge fills in path variables although that CLI doesn't.
