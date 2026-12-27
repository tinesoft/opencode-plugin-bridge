import { existsSync } from 'node:fs';
import { parse } from 'smol-toml';
import { isOversized, readText, record } from './files.ts';
import { isRecord } from './frontmatter.ts';

/** One entry of `[[skills.config]]`. It names a skill, or gives the path of its SKILL.md. */
export interface SkillSwitch {
    name?: string;
    path?: string;
    enabled: boolean;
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
    broken ||= !(
        isTable(toml.plugins, () => true) &&
        isTable(
            byDefault,
            (value, name) => name !== 'enabled' || is(value, 'boolean'),
        ) &&
        [...plugins.values()].every(isPlugin) &&
        isTable(
            toml.marketplaces,
            (value) => isRequirements || isMarketplace(value),
        ) &&
        isTable(
            features,
            (value, name) =>
                is(value, 'boolean') || (name !== 'plugins' && isRecord(value)),
        ) &&
        isTable(toml.skills, isSkillSetting)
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

const isPlugin = (entry: unknown) =>
    isRecord(entry) &&
    isTable(entry, (value, name) => {
        if (name === 'enabled' || name === 'auto_provision')
            return is(value, 'boolean');
        if (name === 'remote_plugin_id' || name === 'release_id')
            return is(value, 'string') || value instanceof Date;
        return !['mcp_servers', 'apps'].includes(name) || isRecord(value);
    });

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

const isText = (value: unknown) =>
    value === undefined || typeof value === 'string';

const isSkillSwitch = (value: unknown): value is SkillSwitch =>
    isRecord(value) &&
    typeof value.enabled === 'boolean' &&
    isText(value.name) &&
    isText(value.path);
