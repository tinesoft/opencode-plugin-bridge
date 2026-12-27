import { trimmed } from './codex-text.ts';
import { existsSync } from 'node:fs';
import { parse } from 'smol-toml';
import { isOversized, readText, record } from './files.ts';
import { readIdentity } from './codex-policy.ts';
import { isRecord } from './frontmatter.ts';

/** One entry of `[[skills.config]]`. It names a skill, or gives the path of its SKILL.md. */
export interface SkillSwitch {
    name?: string;
    path?: string;
    enabled: boolean;
}

/** What a config says about a server of a plugin. A plugin can ship the same fields. */
export interface ServerSetting {
    enabled?: boolean;
    enabled_tools?: string[];
    disabled_tools?: string[];
    default_tools_approval_mode?: string;
    tools?: Record<string, { approval_mode?: string }>;
    /** No longer supported by Codex CLI, which turns the server off. */
    ema_auth?: unknown;
}

/** What the user said of a hook. */
export interface HookState {
    enabled?: boolean;
    trusted_hash?: string;
    trusted_content_hash?: string;
}

/**
 * What the bridge uses of a config of Codex CLI. The rest can hold secrets, so it is dropped as soon as
 * the file is read (docs/adr/0008).
 */
export interface CodexConfig {
    /**
     * Set when the file is no TOML, or has a wrong type in the sections that the bridge reads: Codex CLI
     * refuses it then. It also refuses faults elsewhere, such as `profile = "p"`, which go unnoticed here.
     * Never says why: that could quote the file.
     */
    broken: boolean;
    /** By key, as written. */
    plugins: Map<string, Record<string, unknown>>;
    /** `[plugins._default]`: whether a plugin without a switch of its own is on. */
    byDefault?: unknown;
    /** By name, as written. In the requirements, the rules for them. */
    marketplaces: Record<string, unknown>;
    skills: SkillSwitch[];
    /** Whether plugins are on at all. */
    feature?: unknown;
    /** Whether hooks are, by either name of the switch. */
    hookFeatures: unknown[];
    /** `[hooks.state]`, by the key of a hook. Only the user's counts. */
    hookStates: Map<string, HookState>;
    /** In the requirements: only hooks of the administrator may run. */
    allowsOnlyManagedHooks?: unknown;
    /** The names of the servers in `[mcp_servers]`, which can hold secrets. Undefined without that section. */
    servers?: Set<string>;
}

/** Reads a config of Codex CLI, or the requirements. One that isn't there is empty. */
export function readCodexConfig(
    file: string,
    isRequirements = false,
): CodexConfig {
    const text = readText(file);
    let toml: Record<string, unknown> = {};
    let broken = text === undefined && existsSync(file);
    try {
        // A number that is too large for JavaScript is no fault of the file.
        toml = parse((text ?? '').replace(/^\uFEFF/, ''), {
            integersAsBigInt: 'asNeeded',
        });
    } catch {
        broken = true;
    }
    const plugins = new Map(Object.entries(record(toml.plugins)));
    const byDefault = plugins.get('_default');
    plugins.delete('_default');
    const features = toml.features ?? toml.feature_requirements;
    const { config: skills = [] } = record(toml.skills);
    // Codex CLI takes any other value than a table for none.
    const { state: states } = isRequirements ? {} : record(toml.hooks);
    const { allow_managed_hooks_only: onlyManaged } = toml;
    broken ||= !(
        isTable(toml.plugins, () => true) &&
        isTable(
            byDefault,
            (value, name) => name !== 'enabled' || is(value, 'boolean'),
        ) &&
        [...plugins.values()].every((entry) =>
            isPlugin(entry, isRequirements ? hasIdentity : isServerSetting),
        ) &&
        isTable(toml.mcp_servers, isRequirements ? hasIdentity : isRecord) &&
        isTable(
            toml.marketplaces,
            (value) => isRequirements || isMarketplace(value),
        ) &&
        isTable(features, (value, name) =>
            isFeature(value, name, isRequirements),
        ) &&
        isTable(toml.skills, isSkillSetting) &&
        isTable(states, isHookState) &&
        (!isRequirements ||
            onlyManaged === undefined ||
            is(onlyManaged, 'boolean'))
    );
    return {
        broken,
        plugins: new Map(
            [...plugins].map(([key, entry]) => [key, record(entry)]),
        ),
        byDefault: record(byDefault).enabled,
        marketplaces: record(toml.marketplaces),
        skills: Array.isArray(skills) ? skills.filter(isSkillSwitch) : [],
        feature: record(features).plugins,
        hookFeatures: ['hooks', 'codex_hooks']
            .map((name) => record(features)[name])
            .filter((value) => value !== undefined),
        hookStates: readStates(record(states)),
        ...(isRequirements && onlyManaged !== undefined
            ? { allowsOnlyManagedHooks: onlyManaged }
            : {}),
        ...(toml.mcp_servers === undefined
            ? {}
            : { servers: new Set(Object.keys(record(toml.mcp_servers))) }),
    };
}

/** The same for a config that a repository can bring. */
export const readRepositoryConfig = (file: string): CodexConfig =>
    readCodexConfig(isOversized(file) ? '' : file);

const is = (value: unknown, type: 'boolean' | 'string') =>
    typeof value === type;

/** Whether it is missing, or a table whose values all pass. */
const isTable = (
    value: unknown,
    passes: (value: unknown, name: string) => boolean,
) =>
    value === undefined ||
    (isRecord(value) &&
        Object.entries(value).every(([name, item]) => passes(item, name)));

/** The features with settings of their own. Codex CLI refuses a table for any other, also for one it doesn't know. */
const FEATURE_TABLES = new Set([
    'apps_mcp_path_override',
    'async_compaction',
    'code_mode',
    'code_mode_host',
    'context_management',
    'current_time_reminder',
    'guardianv2',
    'guardianv3',
    'multi_agent_v2',
    'network_proxy',
    'non_prefixed_mcp_tool_names',
    'rollout_budget',
    'runtime_agent_instances',
    'send_message_to_user_async',
    'sleep_tool',
    'token_budget',
    'tool_registry',
]);
/** Those that are no switch as well. */
const NO_SWITCH = new Set(['rollout_budget', 'tool_registry']);

const isFeature = (value: unknown, name: string, isRequirements: boolean) => {
    if (isRequirements)
        return (
            is(value, 'boolean') ||
            (name === 'runtime_agent_instances' && isRecord(value))
        );
    return isRecord(value)
        ? FEATURE_TABLES.has(name)
        : is(value, 'boolean') && !NO_SWITCH.has(name);
};

const isApp = (value: unknown) =>
    isRecord(value) &&
    isTable(
        value,
        (item, name) => !/(?:^|_)enabled$/.test(name) || is(item, 'boolean'),
    );

const hasIdentity = (value: unknown) => readIdentity(value) !== undefined;

const isPlugin = (entry: unknown, isServer: (value: unknown) => boolean) =>
    isRecord(entry) &&
    isTable(entry, (value, name) => {
        if (name === 'enabled' || name === 'auto_provision')
            return is(value, 'boolean');
        if (name === 'remote_plugin_id' || name === 'release_id')
            return is(value, 'string') || value instanceof Date;
        if (name === 'mcp_servers') return isTable(value, isServer);
        return name !== 'apps' || isTable(value, isApp);
    });

const APPROVAL_MODES = ['auto', 'prompt', 'writes', 'approve'];
const isMode = (value: unknown) =>
    value === undefined || APPROVAL_MODES.some((mode) => mode === value);
const areTexts = (value: unknown) =>
    value === undefined ||
    (Array.isArray(value) && value.every((item) => is(item, 'string')));

/** Whether Codex CLI takes these settings of a server. It lets a field that it doesn't know pass. */
export const isServerSetting = (value: unknown): value is ServerSetting =>
    isRecord(value) &&
    (value.enabled === undefined || is(value.enabled, 'boolean')) &&
    areTexts(value.enabled_tools) &&
    areTexts(value.disabled_tools) &&
    isMode(value.default_tools_approval_mode) &&
    isTable(
        value.tools,
        (tool) => isRecord(tool) && isMode(tool.approval_mode),
    );

const isMarketplace = (entry: unknown) =>
    isRecord(entry) &&
    isTable(entry, (value, name) => {
        if (name === 'source_type') return value === 'git' || value === 'local';
        if (name === 'auto_update') return is(value, 'boolean');
        if (name === 'sparse_paths')
            return (
                Array.isArray(value) &&
                value.every((item) => is(item, 'string'))
            );
        return (
            !['source', 'ref', 'last_updated', 'last_revision'].includes(
                name,
            ) ||
            is(value, 'string') ||
            // Codex CLI takes a date for a text.
            value instanceof Date
        );
    });

const LAYOUTS = ['legacy', 'descriptions', 'descriptions_and_names'];

const isSkillSetting = (value: unknown, name: string) => {
    if (name === 'config')
        return Array.isArray(value) && value.every(isSkillSwitch);
    if (name === 'include_instructions') return is(value, 'boolean');
    if (name === 'max_context_tokens')
        return typeof value === 'bigint'
            ? value > 0n && value < 2n ** 63n
            : Number.isInteger(value) && Number(value) > 0;
    if (name === 'catalog_layout')
        return LAYOUTS.some((item) => item === value);
    return (
        name !== 'bundled' ||
        (isRecord(value) &&
            isTable(
                value,
                (item, key) => key !== 'enabled' || is(item, 'boolean'),
            ))
    );
};

const isHookState = (value: unknown): value is HookState =>
    isRecord(value) &&
    (value.enabled === undefined || is(value.enabled, 'boolean')) &&
    isText(value.trusted_hash) &&
    isText(value.trusted_content_hash);

/** By key. Codex CLI ignores spaces around one, and joins entries of the same key. */
function readStates(states: Record<string, unknown>): Map<string, HookState> {
    const result = new Map<string, HookState>();
    for (const [name, state] of Object.entries(states))
        if (isHookState(state)) {
            const key = trimmed(name);
            result.set(key, { ...result.get(key), ...state });
        }
    return result;
}

const isText = (value: unknown) =>
    value === undefined || typeof value === 'string';

const isSkillSwitch = (value: unknown): value is SkillSwitch =>
    isRecord(value) &&
    typeof value.enabled === 'boolean' &&
    isText(value.name) &&
    isText(value.path);
