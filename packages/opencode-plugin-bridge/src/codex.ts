import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import {
    readCodexConfig,
    readRepositoryConfig,
    type CodexConfig,
} from './codex-config.ts';
import { loadCodexPlugin } from './codex-plugin.ts';
import { marketplacePolicy } from './codex-policy.ts';
import { entries, real, record } from './files.ts';
import type { Discovery, Machine } from './types.ts';

/**
 * Finds the Codex CLI plugins that are installed on this machine and enabled by the user. As with the other
 * harnesses, a repository's config can only turn a plugin off (docs/adr/0002). Codex CLI obeys it in a
 * project the user trusts; here an off switch always counts.
 */
export function discoverCodex(
    machine: Machine,
    projectDirs: string[],
): Discovery {
    const { env, home } = machine;
    const store = env.CODEX_HOME || path.join(home, '.codex');
    const cache = path.join(store, 'plugins', 'cache');
    const watched: string[] = [];
    const read = (file: string, load = readCodexConfig) => {
        watched.push(file);
        return { file, ...load(file) };
    };
    const user = read(path.join(store, 'config.toml'));
    const directory = managedDirectory(machine);
    // The first gives defaults, which the user's config beats. The other two beat the user's.
    const system = read(path.join(directory, 'config.toml'));
    const requirements = read(path.join(directory, 'requirements.toml'));
    const managed = read(path.join(directory, 'managed_config.toml'));
    const repository = repositoryFolders(projectDirs)
        .map((folder) => path.join(folder, '.codex', 'config.toml'))
        .map((file) => read(file, readRepositoryConfig));

    const result: Discovery = { plugins: [], off: [], skipped: [], watched };
    // Read as empty, a broken file would lose what it turns off.
    for (const { file } of [system, user, requirements, managed].filter(
        ({ broken }) => broken,
    ))
        result.skipped.push({
            harness: 'codex',
            key: file,
            reason: 'not a valid config, so nothing is loaded from Codex CLI',
        });
    if (result.skipped.length) return result;

    const isAllowed = marketplacePolicy(requirements, directory);
    const marketplaceOf = (name: string) =>
        Object.assign(
            {},
            ...[system, user, managed].map((config) =>
                record(config.marketplaces[name]),
            ),
        ) as unknown;
    // Codex CLI also turns on a plugin that only `system` or `managed` lists. Whether the bridge should is
    // open; to do so, add their keys here (.scratch/codex/issues/01-skills-and-commands.md, "Decisions").
    const listed = new Set(user.plugins.keys());
    const whyOff = (key: string): string | undefined => {
        const isBlocked = [requirements, managed].some(
            (config) => isNotOn(config.feature) || isOff(config, key),
        );
        if (isBlocked || !isAllowed(marketplaceOf(split(key).market)))
            return 'blocked by managed settings';
        const features = [user.feature ?? system.feature];
        const defaults = [user.byDefault ?? system.byDefault];
        for (const { feature, byDefault } of [managed, ...repository]) {
            features.push(feature);
            defaults.push(byDefault);
        }
        if (features.some(isNotOn))
            return 'the plugins feature is off in Codex CLI';
        const own =
            user.plugins.get(key)?.enabled ?? system.plugins.get(key)?.enabled;
        return isNotOn(own) ||
            repository.some((config) => isOff(config, key)) ||
            (own === undefined && defaults.some(isNotOn))
            ? 'disabled in Codex CLI'
            : undefined;
    };

    for (const key of [...listed].sort()) {
        const { name, market } = split(key);
        const folder = isKey(key) ? path.join(cache, market, name) : undefined;
        // An update changes nothing but this folder.
        if (folder) watched.push(folder);
        const version = folder && versionInUse(folder);
        const reason =
            whyOff(key) ?? (version ? undefined : 'enabled but not installed');
        const root = path.join(folder ?? '', version ?? '');
        const loaded = reason
            ? undefined
            : loadCodexPlugin(root, name, skillSwitch(user, store, home));
        if (!loaded) {
            result.skipped.push({
                harness: 'codex',
                key,
                reason:
                    reason ??
                    'Codex CLI does not load it: its plugin.json is missing or not valid',
            });
            continue;
        }
        const { isStandard, ...components } = loaded;
        result.plugins.push({
            harness: 'codex',
            ...components,
            key,
            root,
            dataDir: path.join(
                store,
                'plugins',
                'data',
                ...(isStandard
                    ? ['agent-plugins', sha256(`${market}\0${name}`)]
                    : [`${name}-${market}`]),
            ),
            userConfig: {},
            secrets: {},
            mcpServers: [],
            skippedServers: [],
        });
    }
    result.skipped.push(
        ...others(cache, listed, [system, managed], repository),
    );
    return result;
}

/** What else is there or asked for, and why it takes an entry in the user's config to load. */
function others(
    cache: string,
    listed: Set<string>,
    managed: CodexConfig[],
    repository: CodexConfig[],
): Discovery['skipped'] {
    const reasons = new Map<string, string>();
    for (const market of entries(cache))
        for (const name of entries(path.join(cache, market)))
            if (versionInUse(path.join(cache, market, name)))
                reasons.set(
                    `${name}@${market}`,
                    'its files are there, but the config of Codex CLI does not list it',
                );
    const ask = (configs: CodexConfig[], reason: (key: string) => string) => {
        for (const config of configs)
            for (const key of config.plugins.keys())
                if (!isOff(config, key)) reasons.set(key, reason(key));
    };
    ask(repository, (key) =>
        reasons.has(key)
            ? 'enabled by this repository but not by you'
            : 'enabled by this repository but not installed by you',
    );
    ask(
        managed,
        () => 'enabled by managed settings only: enable it in Codex CLI too',
    );
    return [...reasons]
        .filter(([key]) => !listed.has(key))
        .map(([key, reason]) => ({ harness: 'codex', key, reason }));
}

const isNotOn = (value: unknown) => value !== undefined && value !== true;

/** Whether a config turns the plugin off, or all of them. */
const isOff = ({ plugins }: CodexConfig, key: string) =>
    isNotOn(plugins.get(key)?.enabled);

/** The folders whose config Codex CLI reads: from the root of the project down to where it is open. */
function repositoryFolders([root, ...others]: string[]): string[] {
    if (root === undefined) return [];
    const folders = new Set([root]);
    for (const other of others) {
        const steps = path.relative(real(root), real(other)).split(path.sep);
        if (steps[0] === '..' || path.isAbsolute(steps.join(path.sep)))
            folders.add(other);
        else
            for (const index of steps.keys())
                folders.add(path.join(root, ...steps.slice(0, index + 1)));
    }
    return [...folders];
}

/** Where an administrator puts settings. Policy delivered any other way isn't visible here. */
function managedDirectory({ env, platform }: Machine): string {
    return (
        env.OPENCODE_PLUGIN_BRIDGE_MANAGED_DIR ??
        (platform === 'win32'
            ? path.join(env.ProgramData ?? 'C:\\ProgramData', 'OpenAI', 'Codex')
            : '/etc/codex')
    );
}

/** The skills that the user turned off. The last entry that fits counts. */
function skillSwitch(
    { skills }: CodexConfig,
    store: string,
    home: string,
): (id: string, file: string) => boolean {
    const switches = skills
        // Codex CLI ignores one that gives both, or neither.
        .filter(
            (item) => (item.name === undefined) !== (item.path === undefined),
        )
        .map(({ name, path: file, enabled }) => ({
            name: name?.trim(),
            file:
                file === undefined
                    ? undefined
                    : real(
                          path.resolve(
                              store,
                              file.replace(/^~(?=[\\/])/, home),
                          ),
                      ),
            enabled,
        }));
    return (id, file) =>
        switches.findLast((item) =>
            item.name === undefined
                ? item.file === real(file)
                : item.name === id,
        )?.enabled === false;
}

function split(key: string): { name: string; market: string } {
    const at = key.lastIndexOf('@');
    return { name: key.slice(0, Math.max(at, 0)), market: key.slice(at + 1) };
}

/** Both parts become folders, so nothing else will do. */
const isKey = (key: string) => /^[\w-]+(?:\.[\w-]+)*@[\w-]+$/.test(key);

/** The version that Codex CLI uses: `local`, or else the highest. */
function versionInUse(folder: string): string | undefined {
    let versions: string[] = [];
    try {
        versions = readdirSync(folder, { withFileTypes: true })
            // A link doesn't count.
            .filter((entry) => entry.isDirectory())
            .map(({ name }) => name)
            .filter((name) => /^[\w.+-]+$/.test(name));
    } catch {
        // Not installed.
    }
    return versions.includes('local')
        ? 'local'
        : versions.sort(compareVersions).at(-1);
}

const VERSION =
    /^(\d+)\.(\d+)\.(\d+)(?:-([\dA-Za-z.-]+))?(?:\+([\dA-Za-z.-]+))?$/;

/** By the rules of semantic versions, or as text when either isn't one. */
function compareVersions(a: string, b: string): number {
    const [left, right] = [VERSION.exec(a), VERSION.exec(b)];
    if (!left || !right) return a < b ? -1 : 1;
    for (const part of [1, 2, 3]) {
        const difference = Number(left[part]) - Number(right[part]);
        if (difference) return difference;
    }
    // A version comes after its previews, and before its own builds.
    if (!left[4] !== !right[4]) return left[4] ? -1 : 1;
    return compareParts(left[4], right[4]) || compareParts(left[5], right[5]);
}

function compareParts(a = '', b = ''): number {
    const [left, right] = [a.split('.'), b.split('.')];
    for (const [index, one] of left.entries()) {
        const other = right[index];
        if (other === undefined) return 1;
        if (one === other) continue;
        const numbers = [one, other].map((part) => /^\d+$/.test(part));
        if (numbers[0] && numbers[1]) return Number(one) - Number(other);
        if (numbers[0] !== numbers[1]) return numbers[0] ? -1 : 1;
        return one < other ? -1 : 1;
    }
    return left.length - right.length;
}

const sha256 = (text: string) =>
    createHash('sha256').update(text).digest('hex');
