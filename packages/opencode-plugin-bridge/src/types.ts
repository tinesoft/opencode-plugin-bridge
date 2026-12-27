/** The tool a plugin was installed with. */
export type Harness = 'claude' | 'copilot' | 'codex';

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
    /** Set for one that Codex CLI made of a command. */
    fromCommand?: boolean;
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

/** In milliseconds. */
interface McpTimeout {
    startup?: number;
    execution?: number;
}

/** An MCP server as opencode configures one. */
export type McpConfig =
    | {
          type: 'local';
          command: string[];
          cwd?: string;
          environment: Record<string, string>;
          timeout?: McpTimeout;
      }
    | {
          type: 'remote';
          url: string;
          headers?: Record<string, string>;
          timeout?: McpTimeout;
          oauth?: {
              client_id?: string;
              client_secret?: string;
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
    /** Which of its tools need the user's yes for each call. Without it, opencode's rules decide alone. */
    approval?: {
        byDefault: boolean;
        /** By name, as opencode writes it. */
        tools: Record<string, boolean>;
    };
}

/** A permission rule, as opencode writes one. The last that matches counts. */
export interface Rule {
    action: string;
    resource: string;
    effect: 'allow' | 'deny' | 'ask';
}

export interface AgentDef {
    /** What opencode calls it: `<plugin>:<agent>`. */
    id: string;
    description?: string;
    /** Absolute path of its Markdown file. */
    path: string;
    prompt: string;
    /** The model it names. It runs on the session's. */
    model?: string;
    /** How many turns it may take. */
    steps?: number;
    /** The tools it allows, in its harness's words. Without it, all of them. */
    tools?: string[];
    disallowedTools: string[];
    /** The same, as rules of opencode. */
    limits: Rule[];
    /** Names in its tool limits that the bridge can't carry over. */
    notes: string[];
}

export type HookType = 'command' | 'http' | 'mcp_tool' | 'prompt' | 'agent';

/**
 * How a hook is spoken to: Claude Code's way, Codex CLI's, or one of Copilot CLI's two. Which of those depends
 * on how the event is spelt: `preToolUse`, or `PreToolUse` as in Claude Code.
 */
export type HookFormat = 'claude' | 'codex' | 'camel' | 'pascal';

/** What the user approved of a hook in Codex CLI. It is compared again each time the hook runs (ADR 0009). */
export interface HookApproval {
    /** The hook's key in Codex CLI. */
    key: string;
    /** The plugin's folder, which holds one for each version. */
    folder: string;
    /** The hash of the plugin's files. */
    content: string;
    /** Why it fails whatever the files are: it is another hook than the approved one, or that can't be told. */
    failure?: string;
    /** For a hook of a plugin that the bridge refuses: how the user gets rid of it, when it blocks. */
    wayOut?: string;
}

export interface HookDef {
    /** The event, as its plugin spells it. */
    event: string;
    /** The same event in Claude Code's words. */
    moment: string;
    type: HookType;
    format: HookFormat;
    matcher?: string;
    /** Its fields, checked. They can hold secrets: never print them. */
    handler: Record<string, unknown>;
    /** The folder of the file it is written in. */
    directory: string;
    /** Only a hook of Codex CLI has one, and always. */
    approval?: HookApproval;
}

/** A part of a plugin the bridge found and left out, and why. */
export interface SkippedComponent {
    id: string;
    reason: string;
}

/** The skills, commands, agents and hooks found in one plugin directory. */
export interface Components {
    /** The plugin's own name, which prefixes every component. */
    name: string;
    skills: SkillDef[];
    skippedSkills: SkippedComponent[];
    commands: CommandDef[];
    /** Those that Codex CLI made no skill of. */
    skippedCommands: SkippedComponent[];
    agents: AgentDef[];
    skippedAgents: SkippedComponent[];
    hooks: HookDef[];
    /** By event. */
    skippedHooks: SkippedComponent[];
    /** Parts of the plugin the bridge does not carry over, such as `LSP servers`. */
    notCarriedOver: string[];
    /** Problems that left something out. The rest of the plugin still loads. */
    issues: string[];
    /** Why nothing of it may load, if the bridge refused to go through one of its files. */
    refused?: string;
    /** Set when such a file declares hooks that the user approved in Codex CLI, so that nobody knows them here. */
    losesHooks?: boolean;
}

/**
 * What Claude Code's settings allow an `http` hook. Each list counts by itself, so an address or variable
 * has to be in all of them.
 */
export interface HttpLimits {
    /** Addresses, with `*` for any text. */
    urls: string[][];
    /** Variables that a header may hold. */
    variables: string[][];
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
    /** The sensitive ones, as the user gave them to the bridge. Never print them. */
    secrets: Record<string, unknown>;
    /** For its hooks. Only Claude Code has such settings. */
    httpLimits?: HttpLimits;
    mcpServers: McpServerDef[];
    skippedServers: SkippedComponent[];
}

/** A plugin the bridge found and left out, and why. */
export interface SkippedPlugin {
    harness: Harness;
    key: string;
    reason: string;
}

/** What is found in the store of one harness. */
export interface Findings {
    plugins: BridgedPlugin[];
    /**
     * Installed, but off in some way. opencode gets nothing of these: they only tell which limits hold
     * for an agent the user configured under the id of one of theirs.
     */
    off: BridgedPlugin[];
    skipped: SkippedPlugin[];
    /** Files that decide the result. A change to any of them calls for a new discovery. */
    watched: string[];
}

export interface Discovery extends Findings {
    /**
     * Skipped since a file was refused, and with nothing left but hooks that the user approved in Codex CLI. These
     * never run, and count as hooks that fail (docs/adr/0009).
     */
    guards: BridgedPlugin[];
}

/** Where to look. Tests point it at a fake home. */
export interface Machine {
    home: string;
    env: Record<string, string | undefined>;
    platform: NodeJS.Platform;
}
