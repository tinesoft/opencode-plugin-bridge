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
    /** Set when Codex CLI would refuse the file. Never says why: that could quote the file. */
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

/** Reads a config, or the requirements, of Codex CLI. One that isn't there is empty. */
export function readCodexConfig(file: string): CodexConfig {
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
    broken ||=
        ![toml.plugins, toml.marketplaces, toml.skills, features].every(
            (value) => value === undefined || isRecord(value),
        ) ||
        ![byDefault ?? {}, ...plugins.values()].every(
            (entry) => isRecord(entry) && isSwitch(entry.enabled),
        ) ||
        !isSwitch(record(features).plugins) ||
        !Array.isArray(skills) ||
        !skills.every(isSkillSwitch);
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

const isSwitch = (value: unknown) =>
    value === undefined || typeof value === 'boolean';

const isText = (value: unknown) =>
    value === undefined || typeof value === 'string';

const isSkillSwitch = (value: unknown): value is SkillSwitch =>
    isRecord(value) &&
    typeof value.enabled === 'boolean' &&
    isText(value.name) &&
    isText(value.path);
