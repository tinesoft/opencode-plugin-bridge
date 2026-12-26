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

/** An MCP server as opencode configures one. */
export type McpConfig =
    | {
          type: 'local';
          command: string[];
          cwd?: string;
          environment: Record<string, string>;
      }
    | {
          type: 'remote';
          url: string;
          headers?: Record<string, string>;
          oauth?: {
              client_id?: string;
              callback_port?: number;
              scope?: string;
              auth_server_metadata_url?: string;
          };
      };

export interface McpServerDef {
    /** What opencode calls it: `<plugin>:<server>`. */
    id: string;
    /** Ready to start, so it can hold secrets: never print it. */
    config: McpConfig;
}

/** An MCP server the bridge found and left out, and why. */
export interface SkippedServer {
    id: string;
    reason: string;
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

/** A plugin whose components are available in opencode. */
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
    mcpServers: McpServerDef[];
    skippedServers: SkippedServer[];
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
