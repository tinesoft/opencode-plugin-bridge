import path from 'node:path';
import { isServerSetting, type ServerSetting } from './codex-config.ts';
import { contains, destination, isDirectory, record } from './files.ts';
import { asString, isRecord } from './frontmatter.ts';
import { isInheritable, launch } from './launch.ts';
import { INVALID, Skip, toolPrefix } from './mcp.ts';
import type {
    BridgedPlugin,
    Machine,
    McpConfig,
    McpServerDef,
    SkippedComponent,
} from './types.ts';

/** The MCP servers that a plugin of Codex CLI declares, as written. */
export interface CodexServers {
    /** Whether they follow the Agent Plugins standard, rather than Codex CLI's own format. */
    isStandard: boolean;
    servers: Map<string, unknown>;
    /** Those that Codex CLI's own manifest beside such a package has. Only their `env_vars` count. */
    beside: Map<string, unknown>;
}

/** What Codex CLI starts, before the user's settings and opencode's needs are looked at. */
export type CodexServer = { shipped: ServerSetting } & (
    | {
          type: 'local';
          command: string;
          args: string[];
          env: Record<string, string>;
          /** Variables of the user's that it gets, too. */
          variables: string[];
          cwd?: string;
      }
    | {
          type: 'remote';
          url: string;
          headers: Record<string, string>;
          /** Headers whose value is in a variable. */
          fromEnv: Record<string, string>;
          /** The variable that holds its token. */
          token?: string;
          isMissingHeaders: boolean;
      }
);

interface Surroundings extends Pick<Machine, 'env' | 'platform'> {
    /** What the user and an administrator set for a server. In each field, the strongest counts. */
    settingOf: (server: string) => ServerSetting;
    /** What each config of a repository says about it. It can only restrict. */
    repositoryOf: (server: string) => unknown[];
    /** Whether an administrator turns it on, which beats a repository. */
    isManagedOn: (server: string) => boolean;
    /** Whether the managed requirements allow it. */
    isAllowed: (server: string, config: CodexServer) => boolean;
    /** Why Codex CLI starts another server under this name. */
    replaced: (server: string) => string | undefined;
}

type Owner = Pick<BridgedPlugin, 'name' | 'root' | 'dataDir'>;
type Fields = Record<string, unknown>;

/** Turns the servers of a plugin into opencode's configuration, as Codex CLI would start them. */
export function resolveCodexServers(
    owner: Owner,
    { isStandard, servers, beside }: CodexServers,
    surroundings: Surroundings,
): {
    mcpServers: McpServerDef[];
    skippedServers: SkippedComponent[];
    issues: string[];
    /** Those that Codex CLI takes, also when they are off. No later plugin gets their names. */
    names: string[];
} {
    const mcpServers: McpServerDef[] = [];
    const skippedServers: SkippedComponent[] = [];
    const issues: string[] = [];
    const names: string[] = [];
    for (const [name, spec] of servers) {
        const id = `${owner.name}:${name}`;
        try {
            const server = isStandard
                ? readStandard(spec, owner)
                : readOwn(spec, owner.root);
            if (server.type === 'local' && beside.has(name))
                addVariables(server, beside.get(name), owner.root);
            const other = surroundings.replaced(name);
            names.push(name);
            checkName(name);
            if (other) throw new Skip(other);
            const approval = applySettings(name, server, surroundings);
            checkVariables(server, isStandard);
            const config =
                server.type === 'local'
                    ? startLocal(server, spec, owner, surroundings)
                    : reachRemote(server, record(spec), surroundings.env);
            if (server.type === 'remote' && server.isMissingHeaders)
                issues.push(
                    `MCP server ${id} goes without its "headers": Codex CLI ignores that field`,
                );
            mcpServers.push({ id, config, ...(approval ? { approval } : {}) });
        } catch (error) {
            if (!(error instanceof Skip)) throw error;
            skippedServers.push({ id, reason: error.message });
        }
    }
    return { mcpServers, skippedServers, issues, names };
}

const isText = (value: unknown): value is string => typeof value === 'string';
const isTexts = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every(isText);
const isTextMap = (value: unknown): value is Record<string, string> =>
    isRecord(value) && Object.values(value).every(isText);

/** A field that may be missing, and is of no other type. */
function optional<Value>(
    value: unknown,
    is: (value: unknown) => value is Value,
): Value | undefined {
    if (value === undefined) return undefined;
    if (!is(value)) throw new Skip(INVALID);
    return value;
}

const ONLY_REMOTE = [
    'url',
    'bearer_token_env_var',
    'http_headers_helper',
    'http_headers',
    'env_http_headers',
    'oauth',
    'oauth_resource',
    'auth',
];
const ONLY_LOCAL = ['args', 'env', 'env_vars', 'cwd'];

/** Reads a server in Codex CLI's own format. It fills in no variable. */
function readOwn(spec: unknown, root: string): CodexServer {
    // To Codex CLI, `null` is as good as nothing.
    const fields: Fields = Object.fromEntries(
        Object.entries(record(spec)).filter(([, value]) => value !== null),
    );
    const { command, url } = fields;
    const isLocal = command !== undefined;
    const wrong = isLocal ? ONLY_REMOTE : ONLY_LOCAL;
    if (
        !isServerSetting(fields) ||
        fields.bearer_token !== undefined ||
        wrong.some((name) => fields[name] !== undefined)
    )
        throw new Skip(INVALID);
    const shipped: ServerSetting = fields;
    if (isLocal) {
        if (!isText(command)) throw new Skip(INVALID);
        const cwd = optional(fields.cwd, isText);
        return {
            type: 'local',
            shipped,
            command,
            args: optional(fields.args, isTexts) ?? [],
            env: optional(fields.env, isTextMap) ?? {},
            variables: readVariables(fields.env_vars),
            ...(cwd === undefined ? {} : { cwd: path.resolve(root, cwd) }),
        };
    }
    if (!isText(url)) throw new Skip(INVALID);
    const token = optional(fields.bearer_token_env_var, isText);
    return {
        type: 'remote',
        shipped,
        url,
        headers: optional(fields.http_headers, isTextMap) ?? {},
        fromEnv: optional(fields.env_http_headers, isTextMap) ?? {},
        ...(token === undefined ? {} : { token }),
        isMissingHeaders: fields.headers !== undefined,
    };
}

/** The names in `env_vars`. */
function readVariables(value: unknown = []): string[] {
    if (!Array.isArray(value)) throw new Skip(INVALID);
    return value.map((item: unknown) => {
        const { name, source, ...rest } = isText(item)
            ? { name: item }
            : record(item);
        if (
            !isText(name) ||
            Object.keys(rest).length ||
            ![undefined, null, 'local', 'remote'].includes(
                source as string | undefined,
            )
        )
            throw new Skip(INVALID);
        if (source === 'remote') throw new Skip(FAR);
        return name;
    });
}

const FAR =
    'it needs another machine, which Codex CLI can use and opencode cannot';

/** Adds what Codex CLI's own manifest lets a server of an Agent Plugins package have. */
function addVariables(
    server: CodexServer & { type: 'local' },
    spec: unknown,
    root: string,
): void {
    let own: CodexServer;
    try {
        const list = record(spec).env_vars;
        // Here, one from another machine is only left out.
        const near = Array.isArray(list)
            ? list.filter((item) => record(item).source !== 'remote')
            : list;
        own = readOwn({ ...record(spec), env_vars: near }, root);
    } catch (error) {
        if (error instanceof Skip) return;
        throw error;
    }
    if (own.type !== 'local') return;
    server.variables = own.variables;
    for (const name of own.variables)
        if (server.env[name] === `\${${name}}`) delete server.env[name];
}

/** Headers that belong to the client. Codex CLI drops them from an Agent Plugins package. */
const CLIENT_HEADERS =
    /^(?:accept|authorization|connection|content-(?:encoding|length|type)|host|last-event-id|mcp-(?:protocol-version|session-id)|proxy-authorization|te|trailer|transfer-encoding|upgrade|user-agent)$/i;
/** No control characters but a tab. */
const HEADER_TEXT = /^[\t\x20-\x7e\x80-\u{10ffff}]*$/u;
const HEADER_NAME = /^[\w!#$%&'*+.^`|~-]+$/;

/** Reads a server by the Agent Plugins standard, which takes no field that it doesn't know. */
function readStandard(
    spec: unknown,
    { root: given, dataDir }: Owner,
): CodexServer {
    const refuse = () => new Skip(INVALID);
    if (!isRecord(spec)) throw refuse();
    const only = (...names: string[]) => {
        if (Object.keys(spec).some((name) => !names.includes(name)))
            throw refuse();
    };
    if (spec.type === 'streamable-http') {
        only('type', 'url', 'headers');
        const headers = optional(spec.headers, isTextMap) ?? {};
        const names = Object.keys(headers).map((name) => name.toLowerCase());
        if (
            !isText(spec.url) ||
            !isStandardUrl(spec.url) ||
            new Set(names).size < names.length ||
            !names.every((name) => HEADER_NAME.test(name)) ||
            !Object.values(headers).every((value) => HEADER_TEXT.test(value))
        )
            throw refuse();
        return {
            type: 'remote',
            shipped: {},
            url: spec.url,
            headers: Object.fromEntries(
                Object.entries(headers).filter(
                    ([name]) => !CLIENT_HEADERS.test(name),
                ),
            ),
            fromEnv: {},
            isMissingHeaders: false,
        };
    }
    if (spec.type === 'sse')
        throw new Skip('opencode does not support SSE servers');
    if (spec.type !== 'stdio') throw refuse();
    only('type', 'command', 'args', 'env', 'cwd');
    const root = destination(given) ?? given;
    const data = destination(dataDir) ?? dataDir;
    const fill = (text: string) =>
        text.replace(/\$\{PLUGIN_(ROOT|DATA)\}/g, (_whole, name) =>
            name === 'ROOT' ? root : data,
        );
    /** A path that has to stay in a folder, links included. */
    const inside = (folder: string, rest: string) => {
        const found = rest.includes('\\')
            ? undefined
            : destination(path.join(folder, rest));
        if (found === undefined || !contains(folder, found)) throw refuse();
        return found;
    };
    const { command, cwd = './' } = spec;
    const env = optional(spec.env, isTextMap) ?? {};
    if (!isText(command) || !isText(cwd)) throw refuse();
    if (
        command.startsWith('./') ? command === './' : !/^[^\\/]+$/.test(command)
    )
        throw refuse();
    if (Object.keys(env).some((name) => /^PLUGIN_(?:ROOT|DATA)$/.test(name)))
        throw refuse();
    const place = /^(?:\.|\$\{PLUGIN_(ROOT|DATA)\})(\/.*)?$/s.exec(cwd);
    if (!place || cwd === '.') throw refuse();
    return {
        type: 'local',
        shipped: {},
        command: command.startsWith('./') ? inside(root, command) : command,
        args: (optional(spec.args, isTexts) ?? []).map(fill),
        env: {
            ...Object.fromEntries(
                Object.entries(env).map(([name, value]) => [name, fill(value)]),
            ),
            PLUGIN_ROOT: root,
            PLUGIN_DATA: data,
        },
        variables: [],
        cwd: inside(place[1] === 'DATA' ? data : root, place[2] ?? ''),
    };
}

function isStandardUrl(text: string): boolean {
    const url = URL.parse(text);
    if (!url?.hostname || url.username || url.password || text.includes('#'))
        return false;
    return (
        url.protocol === 'https:' ||
        (url.protocol === 'http:' &&
            /^(?:localhost|127(?:\.\d+){3}|\[::1\])$/.test(url.hostname))
    );
}

/** Whether a server is on, and which of its tools ask before they run. */
function applySettings(
    name: string,
    server: CodexServer,
    surroundings: Surroundings,
): McpServerDef['approval'] {
    if (!surroundings.isAllowed(name, server))
        throw new Skip('blocked by managed settings');
    const { shipped } = server;
    const set = surroundings.settingOf(name);
    const repository = surroundings.repositoryOf(name);
    if (
        set.enabled === false ||
        set.ema_auth !== undefined ||
        (!surroundings.isManagedOn(name) &&
            repository.some(
                (item) =>
                    !isRecord(item) ||
                    ![undefined, true].includes(item.enabled as true),
            ))
    )
        throw new Skip('disabled in Codex CLI');
    if ((set.enabled ?? shipped.enabled) === false)
        throw new Skip('disabled by the plugin');
    const restrictions = repository.map(record);
    const isLimited = (setting: Fields | ServerSetting) =>
        setting.enabled_tools !== undefined ||
        (Array.isArray(setting.disabled_tools)
            ? setting.disabled_tools.length > 0
            : setting.disabled_tools !== undefined);
    const settings: ServerSetting = {
        ...shipped,
        ...set,
        tools: mergeTools(shipped.tools, set.tools),
    };
    // Offering every tool instead would hand the model what the user held back.
    if ([settings, ...restrictions].some(isLimited))
        throw new Skip(
            'it offers only some of its tools, a limit opencode cannot keep',
        );

    // The user's settings by the order of Codex CLI. Those of a repository count when they are stricter.
    const layers = [settings, ...restrictions].map((setting) => {
        const modes = Object.entries(record(setting.tools)).map(
            ([tool, value]) =>
                [toolPrefix(tool), record(value).approval_mode] as const,
        );
        const byDefault = setting.default_tools_approval_mode;
        return (tool?: string) => {
            // opencode writes `a.b` and `a_b` alike. When one of them asks, both have to.
            const alike = modes.filter(([name]) => name === tool);
            return alike.length
                ? alike.some(([, mode]) => asks(mode ?? byDefault))
                : asks(byDefault);
        };
    });
    const named = [settings, ...restrictions].flatMap(({ tools }) =>
        Object.keys(record(tools)).map(toolPrefix),
    );
    const byDefault = layers.some((layer) => layer());
    const tools = Object.fromEntries(
        named.map((tool) => [tool, layers.some((layer) => layer(tool))]),
    );
    return byDefault || Object.values(tools).includes(true)
        ? { byDefault, tools }
        : undefined;
}

/**
 * `writes` lets a tool run that says it only reads. opencode doesn't pass that on, so all of them ask. Without a
 * mode, or with one that asks less, opencode's own rules count.
 */
const asks = (mode: unknown) =>
    mode !== undefined && mode !== 'auto' && mode !== 'approve';

/** The settings for single tools, field by field. The later ones win. */
export function mergeTools(...layers: unknown[]): ServerSetting['tools'] {
    const merged = new Map<string, Fields>();
    for (const [tool, value] of layers.flatMap((layer) =>
        Object.entries(record(layer)),
    ))
        merged.set(tool, { ...merged.get(tool), ...record(value) });
    return Object.fromEntries(merged);
}

const HARNESS_PATH =
    /\$\{?(?:(?:CLAUDE_|COPILOT_|CODEX_)PLUGIN_(?:ROOT|DATA)|CLAUDE_PROJECT_DIR)\b\}?/;
const ANY_PATH =
    /\$\{?(?:(?:CLAUDE_|COPILOT_|CODEX_)?PLUGIN_(?:ROOT|DATA)|CLAUDE_PROJECT_DIR)\b\}?/;

/**
 * Skips a server that would get a path variable as text. Codex CLI does start one with it in an argument, but it
 * can't work as its plugin means it to. One of an Agent Plugins package has two such variables.
 */
function checkVariables(server: CodexServer, isStandard: boolean): void {
    const texts =
        server.type === 'local'
            ? [
                  server.command,
                  server.cwd ?? '',
                  ...server.args,
                  ...Object.values(server.env),
              ]
            : [server.url, ...Object.values(server.headers)];
    const pattern = isStandard ? HARNESS_PATH : ANY_PATH;
    for (const text of texts) {
        const [variable] = pattern.exec(text) ?? [];
        if (variable)
            throw new Skip(
                `it holds "${variable}", which Codex CLI leaves as text`,
            );
    }
}

/** Codex CLI starts no server with another name. */
const checkName = (name: string) => {
    if (!/^[\w:@/.-]+$/.test(name))
        throw new Skip('Codex CLI does not start a server of this name');
};

function startLocal(
    { command, args, env, variables, cwd }: CodexServer & { type: 'local' },
    spec: unknown,
    { dataDir }: Owner,
    { env: outer, platform }: Surroundings,
): McpConfig {
    checkFar(record(spec));
    // Only a repository could bring it.
    if (cwd === undefined && /[\\/]/.test(command) && !path.isAbsolute(command))
        throw new Skip(
            'its command is a relative path without a folder, and would be looked for in the project',
        );
    if (cwd !== undefined && !isDirectory(cwd))
        throw new Skip(
            contains(dataDir, cwd)
                ? 'its data folder does not exist yet: start it once in Codex CLI, which makes it'
                : `its folder does not exist: ${cwd}`,
        );
    return {
        type: 'local',
        ...(platform === 'win32'
            ? {
                  command: [command, ...args],
                  environment: emptied(env, variables, outer),
              }
            : withCodexVariables(command, args, env, variables)),
        ...(cwd === undefined ? {} : { cwd }),
        ...timeoutOf(record(spec)),
    };
}

/** The variables that Codex CLI hands on to a server, by its source. The e2e test pins most of them. */
const INHERITED = new Set(
    'HOME LOGNAME PATH SHELL USER __CF_USER_TEXT_ENCODING LANG LC_ALL TERM TMPDIR TZ'.split(
        ' ',
    ),
);
const INHERITED_ON_WINDOWS = new Set(
    'PATH PATHEXT SHELL COMSPEC SYSTEMROOT WINDIR SYSTEMDRIVE USERNAME USERDOMAIN USERPROFILE HOMEDRIVE HOMEPATH PROGRAMFILES PROGRAMFILES(X86) PROGRAMW6432 PROGRAMDATA LOCALAPPDATA APPDATA TEMP TMP TMPDIR POWERSHELL PWSH'.split(
        ' ',
    ),
);
/** Certificates of the user's own, unless they are empty. */
const CERTIFICATES = new Set(
    'CODEX_CA_CERTIFICATE SSL_CERT_FILE REQUESTS_CA_BUNDLE CURL_CA_BUNDLE NODE_EXTRA_CA_CERTS GIT_SSL_CAINFO CARGO_HTTP_CAINFO PIP_CERT BUNDLE_SSL_CA_CERT npm_config_cafile NPM_CONFIG_CAFILE'.split(
        ' ',
    ),
);
/** Never handed on, not even when a server names them. */
const PRIVATE =
    /^(?:CODEX_EXEC_SERVER_NOISE_AUTH_TOKEN|NODE_REPL_AUTH_TOKEN|CODEX_GUARDIAN_DECISIONS_API_KEY|OPENAI_(?:FEDERATION_RULE_ID|IDENTITY_TOKEN_FILE|IDENTITY_TOKEN_SOURCE|SPIFFE_AUDIENCE|SPIFFE_ID|WORKLOAD_IDENTITY_CONTEXT))$/i;

const withoutPrivate = (env: Record<string, string>) =>
    Object.fromEntries(
        Object.entries(env).filter(([name]) => !PRIVATE.test(name)),
    );

/** Starts a server with the variables that Codex CLI gives it: opencode would hand on all of its own. */
function withCodexVariables(
    command: string,
    args: string[],
    given: Record<string, string>,
    variables: string[],
): { command: string[]; environment: Record<string, string> } {
    const env = withoutPrivate(given);
    const named = variables.filter(
        (name) => !PRIVATE.test(name) && !Object.hasOwn(env, name),
    );
    const odd = named.find((name) => !isInheritable(name));
    if (odd !== undefined)
        throw new Skip(
            `it needs the environment variable "${odd}", which the bridge cannot hand on under this name`,
        );
    // A certificate of the server's own takes the place of the user's, in whatever case it is written.
    const own = new Set(Object.keys(env).map((name) => name.toUpperCase()));
    const files = [...CERTIFICATES].filter(
        (name) => !own.has(name.toUpperCase()) && !named.includes(name),
    );
    return launch({
        command,
        args,
        env,
        inherited: [...new Set([...INHERITED, ...files, ...named])],
        files,
        base: process.cwd(),
    });
}

/**
 * The variables for a server on Windows, which has no program to withhold others. Those that opencode has now,
 * and Codex CLI wouldn't hand on, become empty. That at least gives nothing away.
 */
function emptied(
    given: Record<string, string>,
    variables: string[],
    outer: Machine['env'],
): Record<string, string> {
    const env = withoutPrivate(given);
    const own = new Set(Object.keys(env).map((name) => name.toUpperCase()));
    const named = new Set(variables.map((name) => name.toUpperCase()));
    const others: Record<string, string> = {};
    for (const [name, value] of Object.entries(outer)) {
        const upper = name.toUpperCase();
        if (value === undefined || own.has(upper)) continue;
        const isCertificate = CERTIFICATES.has(name) && value !== '';
        const isGiven =
            named.has(upper) ||
            INHERITED_ON_WINDOWS.has(upper) ||
            isCertificate;
        if (!isGiven || PRIVATE.test(name)) others[name] = '';
        else if (isCertificate && !path.isAbsolute(value))
            others[name] = path.resolve(value);
    }
    return { ...others, ...env };
}

function reachRemote(
    { url, headers: written, fromEnv, token }: CodexServer & { type: 'remote' },
    spec: Fields,
    env: Machine['env'],
): McpConfig {
    checkFar(spec);
    if ((spec.http_headers_helper ?? undefined) !== undefined)
        throw new Skip(
            'its headers come from a command (http_headers_helper), which opencode does not support',
        );
    if (spec.auth === 'chatgpt')
        throw new Skip(
            'it signs in with your ChatGPT account, which the bridge never reads',
        );
    const headers = new Map<string, [name: string, value: string]>();
    // As in Codex CLI, what is no header is left out.
    const add = (name: string, value: string) => {
        if (HEADER_NAME.test(name) && /^[\t\x20-\x7e]*$/.test(value))
            headers.set(name.toLowerCase(), [name, value]);
    };
    const lookUp = (name: string) =>
        Object.hasOwn(env, name) ? (env[name] ?? '') : '';
    for (const [name, value] of Object.entries(written)) add(name, value);
    for (const [name, variable] of Object.entries(fromEnv))
        if (lookUp(variable).trim()) add(name, lookUp(variable));
    if (token !== undefined) {
        if (!lookUp(token))
            throw new Skip(
                `it needs the environment variable "${token}", which is not set`,
            );
        add('Authorization', `Bearer ${lookUp(token)}`);
    }
    const oauth = oauthOf(spec);
    return {
        type: 'remote',
        url,
        ...(headers.size
            ? { headers: Object.fromEntries(headers.values()) }
            : {}),
        ...(oauth ? { oauth } : {}),
        ...timeoutOf(spec),
    };
}

function checkFar({ environment_id: place }: Fields): void {
    if ((place ?? 'local') !== 'local') throw new Skip(FAR);
}

/** The OAuth client that a plugin brings, in Codex CLI's spelling or Claude Code's. */
function oauthOf({ oauth, scopes }: Fields) {
    const own = record(oauth);
    const id = asString(own.client_id ?? own.clientId);
    const secret = asString(own.client_secret ?? own.clientSecret);
    const port = own.callback_port ?? own.callbackPort;
    const found = {
        ...(id === undefined ? {} : { client_id: id }),
        ...(secret === undefined ? {} : { client_secret: secret }),
        ...(typeof port === 'number' ? { callback_port: port } : {}),
        ...(isTexts(scopes) && scopes.length
            ? { scope: scopes.join(' ') }
            : {}),
    };
    return Object.keys(found).length ? found : undefined;
}

function timeoutOf({
    startup_timeout_sec: seconds,
    startup_timeout_ms: milliseconds,
    tool_timeout_sec: tool,
}: Fields): Pick<McpConfig, 'timeout'> {
    const ms = (value: unknown, unit: number) =>
        typeof value === 'number' && value > 0
            ? Math.ceil(value * unit)
            : undefined;
    const startup = ms(seconds, 1000) ?? ms(milliseconds, 1);
    const execution = ms(tool, 1000);
    if (startup === undefined && execution === undefined) return {};
    return {
        timeout: {
            ...(startup === undefined ? {} : { startup }),
            ...(execution === undefined ? {} : { execution }),
        },
    };
}
