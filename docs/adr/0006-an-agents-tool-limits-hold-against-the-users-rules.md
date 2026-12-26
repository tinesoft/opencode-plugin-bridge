# An agent's tool limits hold against the user's own rules

opencode adds the user's global permission rules after an agent's, and the last match wins. A global "allow shell" therefore gives a read-only agent the shell. opencode's own `explore` agent has the same gap. A plugin's author wrote the agent, and often its prompt, on the promise that it can't do more than its tool limits say.

The bridge writes the limits as permission rules, and also enforces them in opencode's `permission.evaluate` hook: a call outside the limits is denied, whatever the rules say. The user can still tighten an agent, never widen it.

We considered leaving it to the rules, as opencode does for its own agents. That breaks the promise without telling anyone. We also considered an exception for rules the user sets under that agent's own id. The bridge sees one merged list, so it would have to read the user's opencode config to tell those rules from the global ones.

## Consequences

To get a wider agent, the user defines their own under another name. A rule under the plugin agent's id that allows more has no effect, which the README must say.

A tool that a global rule allows can still appear in the agent's tool list. Calling it is refused.

Only tools are limited. opencode's own rules for folders outside the project and for `.env` files stay as they are.
