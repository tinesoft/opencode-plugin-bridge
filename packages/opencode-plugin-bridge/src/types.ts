/** The tool a plugin was installed with. */
export type Harness = 'claude' | 'copilot';

export interface SkillDef {
    /** What opencode calls it: `<plugin>:<skill>`. */
    id: string;
    description?: string;
    /** Absolute path of its SKILL.md. */
    path: string;
    body: string;
    frontmatter: Record<string, unknown>;
    /** False when only the user may start it (`disable-model-invocation: true`). */
    modelInvocable: boolean;
    /** False when only the model may start it (`user-invocable: false`). */
    userInvocable: boolean;
}

export interface CommandDef {
    /** What the user types after the slash: `<plugin>:<command>`. */
    id: string;
    description?: string;
    /** Absolute path of its Markdown file. Unset for a command written inline in a manifest. */
    path?: string;
    body: string;
    frontmatter: Record<string, unknown>;
}

/** The skills and commands found in one plugin directory. */
export interface Components {
    /** The plugin's own name, which prefixes every skill and command. */
    name: string;
    skills: SkillDef[];
    commands: CommandDef[];
    /** Parts of the plugin the bridge does not carry over, such as `hooks`. */
    notCarriedOver: string[];
    /** Problems that left something out. The rest of the plugin still loads. */
    issues: string[];
}

/** A plugin whose skills and commands are available in opencode. */
export interface BridgedPlugin extends Components {
    harness: Harness;
    /** The id its harness uses in `enabledPlugins`: `<plugin>@<marketplace>`. */
    key: string;
    /** The directory its files are read from. */
    root: string;
    /** Its persistent data directory, `${CLAUDE_PLUGIN_DATA}`. */
    dataDir: string;
    /** Saved, non-sensitive `userConfig` values. */
    userConfig: Record<string, unknown>;
}

/** A plugin the bridge found and left out, and why. */
export interface SkippedPlugin {
    harness: Harness;
    key: string;
    reason: string;
}

export interface Discovery {
    plugins: BridgedPlugin[];
    skipped: SkippedPlugin[];
    /** Files that decide the result. A change to any of them calls for a new discovery. */
    watched: string[];
}

/** Where to look. Tests point it at a fake home. */
export interface Machine {
    home: string;
    env: Record<string, string | undefined>;
    platform: NodeJS.Platform;
}
