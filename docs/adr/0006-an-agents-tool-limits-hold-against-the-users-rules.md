# An agent's tool limits hold against the user's own rules

opencode adds the user's global permission rules after an agent's, and the last match wins. A global "allow shell" therefore gives a read-only agent the shell. opencode's own `explore` agent has the same gap. A plugin's author wrote the agent, and often its prompt, on the promise that it can't do more than its tool limits say.

The bridge writes the limits as permission rules, and also enforces them in opencode's `permission.evaluate` hook: a call outside the limits is denied, whatever the rules say. The user can still tighten an agent, never widen it.

Some of opencode's tools ask for no permission, such as the one that renames a session. So the bridge also checks each call in the `tool.execute.before` hook, and refuses a tool that the limits deny altogether.

The limits are kept for as long as opencode runs. They hold in a session that goes on after the plugin was disabled, and in one that moves to a project where it is off.

We considered leaving it to the rules, as opencode does for its own agents. That breaks the promise without telling anyone. We also considered an exception for rules the user sets under that agent's own id. The bridge sees one merged list, so it would have to read the user's opencode config to tell those rules from the global ones.

## Consequences

To get a wider agent, the user defines their own under another name. A rule under the plugin agent's id that allows more has no effect, which the README must say.

A tool that a global rule allows can still appear in the agent's tool list. Calling it is refused.

An entry under the agent's id in the user's config stays when the plugin is off, as an agent of the user's own. After a restart the bridge no longer knows its limits.

A limit on part of the shell is as exact as opencode's own rules: it compares the commands, not where their output goes. `Bash(git *)` allows `git log > file`. An option of an allowed command can do as much.

Another plugin of opencode whose hook runs after the bridge's can allow a call again.

Only tools are limited. opencode's own rules for folders outside the project and for `.env` files stay as they are.
