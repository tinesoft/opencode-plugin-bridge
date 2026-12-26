# Embedded shell runs only when the user starts it

Claude Code replaces `` !`command` `` in a skill or command with the command's output. The bridge does so only for `/plugin:name`, and only for Claude Code plugins, whose docs define the syntax. When the model loads a skill, or the user mentions it with `@`, the text stays as written: opencode registers a skill as fixed text, and rendering it at load would run code nobody asked for.

These commands skip opencode's permission rules, because a plugin has no API to ask for one. The user started them by name, the README says so, and `"shell": false` turns it off.

Commands are found before arguments are filled in, and arguments are quoted inside them, so typed text can't become a command.
