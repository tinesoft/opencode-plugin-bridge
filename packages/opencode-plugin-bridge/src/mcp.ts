import path from 'node:path';
import { contains } from './files.ts';
import { asString, isRecord } from './frontmatter.ts';
import type {
    BridgedPlugin,
    Machine,
    McpConfig,
    McpServerDef,
    SkippedComponent,
} from './types.ts';
import { replaceBraces } from './variables.ts';

/** The MCP servers a plugin declares, and whose rules they follow. */
export interface DeclaredServers {
    /** `standard` is an Agent Plugins 1.x package, installed with Copilot CLI. */
    rules: 'claude' | 'copilot' | 'standard';
    servers: Record<string, unknown>;
}

interface Surroundings {
    env: Machine['env'];
    /** `${CLAUDE_PROJECT_DIR}`. */
    projectDir: string;
    /** Names of the plugin's sensitive `userConfig` values. */
    sensitive: string[];
    /** Those the user gave in the bridge's options. The bridge never reads them from a store (ADR 0004). */
    secrets: Record<string, unknown>;
    /** Why the harness's settings leave a server out, if they do. */
    blocked: (name: string, config: McpConfig) => string | undefined;
}

type Owner = Pick<
    BridgedPlugin,
    'key' | 'name' | 'root' | 'dataDir' | 'userConfig'
>;

/** Why a server is left out. */
export class Skip extends Error {}
export const INVALID = 'its definition is not valid';

/** Turns the servers a plugin declares into opencode's configuration, as its harness would start them. */
export function resolveServers(
    owner: Owner,
    { rules, servers }: DeclaredServers,
    surroundings: Surroundings,
): { mcpServers: McpServerDef[]; skippedServers: SkippedComponent[] } {
    const mcpServers: McpServerDef[] = [];
    const skippedServers: SkippedComponent[] = [];
    for (const [name, spec] of Object.entries(servers)) {
        const id = `${owner.name}:${name}`;
        try {
            const config = toConfig(owner, rules, spec, surroundings);
            const reason = surroundings.blocked(name, config);
            if (reason) throw new Skip(reason);
            mcpServers.push({ id, config });
        } catch (error) {
            if (!(error instanceof Skip)) throw error;
            skippedServers.push({ id, reason: error.message });
        }
    }
    return { mcpServers, skippedServers };
}

function toConfig(
    owner: Owner,
    rules: DeclaredServers['rules'],
    spec: unknown,
    surroundings: Surroundings,
): McpConfig {
    if (!isRecord(spec)) throw new Skip(INVALID);
    if (spec.headersHelper !== undefined)
        throw new Skip(
            'its headers come from a command (headersHelper), which opencode does not support',
        );
    if (rules === 'copilot' && spec.disabled === true)
        throw new Skip('disabled by the plugin');
    // Offering every tool instead would hand the model what the plugin's author held back.
    if (
        rules !== 'claude' &&
        Array.isArray(spec.tools) &&
        !spec.tools.includes('*')
    )
        throw new Skip(
            'it offers only some of its tools, a limit opencode cannot keep',
        );

    const { root, dataDir } = owner;
    const fill = (value: unknown) => {
        if (typeof value !== 'string') throw new Skip(INVALID);
        return FILL[rules](value, owner, surroundings);
    };
    const each = (value: unknown = {}, convert = fill) => {
        if (!isRecord(value)) throw new Skip(INVALID);
        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, convert(item)]),
        );
    };

    if (transport(rules, spec) === 'remote') {
        // The standard fills in nothing here.
        const convert = rules === 'standard' ? asIs : fill;
        const oauth = rules === 'claude' ? toOAuth(spec.oauth) : undefined;
        return {
            type: 'remote',
            url: convert(spec.url),
            ...(spec.headers === undefined
                ? {}
                : { headers: each(spec.headers, convert) }),
            ...(oauth ? { oauth } : {}),
        };
    }

    const args = spec.args ?? [];
    if (!Array.isArray(args)) throw new Skip(INVALID);
    const command = [
        rules === 'standard'
            ? standardCommand(spec.command, root)
            : fill(spec.command),
        ...args.map(fill),
    ];
    if (rules === 'claude')
        return {
            type: 'local',
            command,
            // Claude Code starts every server in the project, and ignores `cwd`.
            environment: {
                CLAUDE_PLUGIN_ROOT: root,
                CLAUDE_PLUGIN_DATA: dataDir,
                CLAUDE_PROJECT_DIR: surroundings.projectDir,
                ...each(spec.env),
            },
        };
    return {
        type: 'local',
        command,
        cwd: spec.cwd === undefined ? root : fill(spec.cwd),
        environment: {
            PLUGIN_ROOT: root,
            CLAUDE_PLUGIN_ROOT: root,
            COPILOT_PLUGIN_ROOT: root,
            ...(rules === 'standard'
                ? {
                      PLUGIN_DATA: dataDir,
                      CLAUDE_PLUGIN_DATA: dataDir,
                      COPILOT_PLUGIN_DATA: dataDir,
                      ...each(spec.env),
                  }
                : // Copilot CLI also takes a value that is just the name of a variable as that variable.
                  each(
                      spec.env,
                      (value) =>
                          lookUp(surroundings.env, asIs(value)) ?? fill(value),
                  )),
        },
    };
}

function asIs(value: unknown): string {
    if (typeof value !== 'string') throw new Skip(INVALID);
    return value;
}

/** The standard allows the bare name of an executable, or a `./` path inside the plugin. */
function standardCommand(value: unknown, root: string): string {
    const command = asIs(value);
    if (command && !/[\\/]/.test(command)) return command;
    const file = path.join(root, command);
    if (!command.startsWith('./') || !contains(root, file))
        throw new Skip(INVALID);
    return file;
}

/** How opencode reaches the server. Each harness has its own names for that, and its own default. */
function transport(
    rules: DeclaredServers['rules'],
    { type, url }: Record<string, unknown>,
): McpConfig['type'] {
    if (type === 'sse') throw new Skip('opencode does not support SSE servers');
    if (type === 'ws' && rules === 'claude')
        throw new Skip('opencode does not support WebSocket servers');
    if (type === 'stdio') return 'local';
    if (type === 'streamable-http') return 'remote';
    if (type === 'http' && rules !== 'standard') return 'remote';
    if (type === 'local' && rules === 'copilot') return 'local';
    if (type === undefined && rules === 'copilot')
        return url === undefined ? 'local' : 'remote';
    if (type === undefined && rules === 'claude' && url === undefined)
        return 'local';
    throw new Skip(INVALID);
}

/** The OAuth client a Claude Code plugin brings for a server that can't register one by itself. */
function toOAuth(value: unknown) {
    if (!isRecord(value)) return undefined;
    const { clientId, callbackPort, scopes, authServerMetadataUrl } = value;
    return {
        ...(typeof clientId === 'string' ? { client_id: clientId } : {}),
        ...(typeof callbackPort === 'number'
            ? { callback_port: callbackPort }
            : {}),
        ...(typeof scopes === 'string' ? { scope: scopes } : {}),
        ...(typeof authServerMetadataUrl === 'string'
            ? { auth_server_metadata_url: authServerMetadataUrl }
            : {}),
    };
}

type Fill = (text: string, owner: Owner, surroundings: Surroundings) => string;

/**
 * Fills in variables in one pass, so a value is never searched for further variables. As in both CLIs,
 * a variable without a value or default stays as text.
 */
const FILL: Record<DeclaredServers['rules'], Fill> = {
    claude: (text, owner, { env, projectDir, sensitive, secrets }) =>
        replaceBraces(text, (whole, inner) => {
            if (inner === 'CLAUDE_PLUGIN_ROOT') return owner.root;
            if (inner === 'CLAUDE_PLUGIN_DATA') return owner.dataDir;
            if (inner === 'CLAUDE_PROJECT_DIR') return projectDir;
            const key = /^user_config\.(\w+)$/.exec(inner)?.[1];
            if (key === undefined) return fromEnv(whole, inner, env);
            if (sensitive.includes(key)) {
                const secret = asString(secrets[key]);
                if (secret === undefined)
                    throw new Skip(
                        `it needs the sensitive value "${key}": give it in the bridge option userConfig, under "${owner.key}"`,
                    );
                return secret;
            }
            // Nobody set it: Claude Code gives an empty text for an option the plugin declares, and
            // leaves the server out for one it forgot to declare.
            const { userConfig } = owner;
            if (Object.hasOwn(userConfig, key))
                return String(userConfig[key] ?? '');
            if (sensitive.length || Object.keys(userConfig).length)
                throw new Skip(
                    `it needs the option "${key}", which its plugin does not declare`,
                );
            return whole;
        }),
    copilot: (text, { root }, { env }) =>
        replaceBraces(
            text,
            (whole, inner) =>
                /^(CLAUDE_|COPILOT_)?PLUGIN_ROOT$/.test(inner)
                    ? root
                    : fromEnv(whole, inner, env),
            (rest) =>
                rest.replace(
                    /\$([A-Za-z_]\w*)/g,
                    (whole, name: string) => lookUp(env, name) ?? whole,
                ),
        ),
    standard: (text, { root, dataDir }) =>
        text.replace(/\$\{PLUGIN_(ROOT|DATA)\}/g, (_whole, name) =>
            name === 'ROOT' ? root : dataDir,
        ),
};

function lookUp(env: Machine['env'], name: string): string | undefined {
    return Object.hasOwn(env, name) ? env[name] : undefined;
}

/** `NAME` or `NAME:-default`. Unlike in a shell, an empty variable counts as set. */
function fromEnv(whole: string, inner: string, env: Machine['env']): string {
    const match = /^([A-Za-z_]\w*)(?::-([^]*))?$/.exec(inner);
    return match?.[1] ? (lookUp(env, match[1]) ?? match[2] ?? whole) : whole;
}

/** What opencode makes of a server's name in front of its tools' names. */
export const toolPrefix = (name: string) =>
    name.replace(/[^a-zA-Z0-9_-]/g, '_');

/**
 * What a plugin calls a server whose tools have the names of one of its own. That can be another in its
 * place, which the user configured: what guards the plugin's tools, or may use them, goes for those too.
 */
export function ownServer(
    {
        name,
        mcpServers,
        skippedServers,
    }: Pick<BridgedPlugin, 'name' | 'mcpServers' | 'skippedServers'>,
    server: string,
): string | undefined {
    const start = `${name}:`;
    if (server.startsWith(start)) return server.slice(start.length);
    return [...mcpServers, ...skippedServers]
        .find(({ id }) => toolPrefix(id) === toolPrefix(server))
        ?.id.slice(start.length);
}

/**
 * Skips each server whose tools would get the names of another's: one the user configured in
 * opencode, or one of an earlier plugin.
 */
export function withoutTaken(
    plugins: BridgedPlugin[],
    configured: string[] = [],
): BridgedPlugin[] {
    const taken = new Map(configured.map((name) => [toolPrefix(name), name]));
    return plugins.map((plugin) => {
        const skippedServers = [...plugin.skippedServers];
        const mcpServers = plugin.mcpServers.filter(({ id }) => {
            const other = taken.get(toolPrefix(id));
            if (other === undefined) {
                taken.set(toolPrefix(id), id);
                return true;
            }
            skippedServers.push({
                id,
                reason: !configured.includes(id)
                    ? `its tools would have the names of those of "${other}"`
                    : 'you configured a server of this name in opencode',
            });
            return false;
        });
        return { ...plugin, mcpServers, skippedServers };
    });
}
