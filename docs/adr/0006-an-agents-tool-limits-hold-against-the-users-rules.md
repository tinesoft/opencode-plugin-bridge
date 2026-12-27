# An agent's tool limits hold against the user's own rules

opencode adds the user's global permission rules after an agent's, and the last match wins. A global "allow shell" therefore gives a read-only agent the shell. opencode's own `explore` agent has the same gap. A plugin's author wrote the agent, and often its prompt, on the promise that it can't do more than its tool limits say.

The bridge writes the limits as permission rules, and also enforces them in opencode's `permission.evaluate` hook: a call outside the limits is denied, whatever the rules say. The user can still tighten an agent, never widen it.

Some of opencode's tools ask for no permission, such as the one that renames a session. So the bridge also checks each call in the `tool.execute.before` hook, and refuses a tool that the limits deny altogether.

The model can call a tool by more than one name (`opencode_session_create`, `opencode.session.create`, and both inside `execute`), so the bridge looks up which tool is meant. It also asks opencode for the MCP servers there are, since a plugin that loads later can add one. The limits change as soon as a plugin does, without waiting for opencode to reload its servers.

An entry under an agent's id in the user's config stays when the plugin is off, as an agent of the user's own. So the bridge also reads the agents of installed plugins that are off, whether in the harness or by a bridge option, and holds such an entry to their limits. It doesn't add the agents. A skipped agent's limits are unknown, so an entry under its id may do nothing.

A folder limit such as `Read(src/**)` counts for the path as written and for where it really leads. Otherwise a repository could bring a link that leads out of the folder.

An `agent` hook checks a call in a session of its own, with the call's input in its prompt. That input can hold instructions, so the session is held to the limits of the agent that it checks too, and to the rules of the session. Otherwise an agent without the shell could reach one through its own check. Where the limits allow the shell, the check has it, and a shell can write files. The bridge's own agents for hooks may do nothing by themselves, and no model can start them.

We considered leaving it to the rules, as opencode does for its own agents. That breaks the promise without telling anyone. We also considered an exception for rules the user sets under that agent's own id. The bridge sees one merged list, so it would have to read the user's opencode config to tell those rules from the global ones.

## Consequences

To get a wider agent, the user defines their own under another name. A rule under the plugin agent's id that allows more has no effect, which the README must say.

A tool that a global rule allows can still appear in the agent's tool list. Calling it is refused.

A server whose name begins like opencode's own tools, such as `opencode` or `browser`, can't be allowed by an agent's `tools`: its tools can't be told from opencode's.

A limit on part of the shell is as exact as opencode's own rules: it compares the commands, not where their output goes. `Bash(git *)` allows `git log > file`. It also allows `cd . > file`, since opencode asks no permission for `cd`. An option of an allowed command can do as much.

Only tools are limited. opencode's own rules for folders outside the project and for `.env` files stay as they are.

## Accepted gaps

The limits don't hold in these cases. The bridge can't reasonably close them, and the maintainer has accepted all three:

- Shell redirection, as above.
- Another plugin of opencode whose `evaluate` hook runs after the bridge's. It can allow the rest of a tool that is allowed in part, when the user's rules allow that tool. A tool that the limits deny altogether stays refused.
- A plugin that was uninstalled. The bridge keeps its limits until opencode restarts. After that, an entry under the id of one of its agents is an agent without them.
