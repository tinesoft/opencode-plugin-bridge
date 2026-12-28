import { realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import {
    readCodexConfig,
    readRepositoryConfig,
    type CodexConfig,
    type ServerSetting,
} from './codex-config.ts';
import { loadCodexPlugin } from './codex-plugin.ts';
import { trimmed } from './codex-text.ts';
import { marketplacePolicy, serverPolicy } from './codex-policy.ts';
import {
    mergeTools,
    resolveCodexServers,
    type CodexServers,
} from './codex-servers.ts';
import { baselineOf, settleHooks } from './codex-trust.ts';
import { versionInUse } from './codex-version.ts';
import { entries, real, record } from './files.ts';
import { withoutHooks } from './hooks/settings.ts';
import type { BridgedPlugin, Findings, Machine } from './types.ts';

/**
 * Finds the Codex CLI plugins that are installed on this machine and enabled by the user or an administrator.
 * As with the other harnesses, a repository's config can only turn a plugin off (docs/adr/0002). Codex CLI
 * obeys it in a project the user trusts; here it counts in any. An administrator's "on" beats it.
 *
 * A fault in the bridge itself costs only the plugin it is met in, or else those of Codex CLI. Its message
 * could quote the config, so it isn't shown.
 */
export function discoverCodex(
    machine: Machine,
    projectDirs: string[],
    isLeftOut: IsLeftOut = () => false,
): Findings {
    const store = machine.env.CODEX_HOME || path.join(machine.home, '.codex');
    const watched: string[] = [];
    try {
        return readStore(machine, projectDirs, store, watched, isLeftOut);
    } catch {
        const skipped = [
            { harness: 'codex' as const, key: store, reason: FAULT },
        ];
        return { plugins: [], off: [], skipped, watched };
    }
}

/** Whether the options of the bridge leave a plugin out. */
type IsLeftOut = (
    plugin: Pick<BridgedPlugin, 'harness' | 'key' | 'name'>,
) => boolean;
type Owner = Pick<BridgedPlugin, 'name' | 'root' | 'dataDir'>;
/** What the files of a plugin and the settings for it give. */
type Loaded = Omit<
    BridgedPlugin,
    'harness' | 'key' | 'root' | 'userConfig' | 'secrets'
>;

const FAULT = 'the bridge failed to read it, which is a fault in the bridge';

/** Adds each file it reads to `watched`, so that they are known whatever happens. */
function readStore(
    machine: Machine,
    projectDirs: string[],
    store: string,
    watched: string[],
    isLeftOut: IsLeftOut,
): Findings {
    const { home } = machine;
    const cache = path.join(store, 'plugins', 'cache');
    const read = (
        file: string,
        load: (file: string) => CodexConfig = (item) => readCodexConfig(item),
    ) => {
        watched.push(file);
        return { file, ...load(file) };
    };
    const user = read(path.join(store, 'config.toml'));
    const directory = managedDirectory(machine);
    // The first gives defaults, which the user's config beats. The other two beat the user's.
    const system = read(path.join(directory, 'config.toml'));
    const requirements = read(
        path.join(directory, 'requirements.toml'),
        (file) => readCodexConfig(file, true),
    );
    const managed = read(path.join(directory, 'managed_config.toml'));
    const repository = repositoryFolders(projectDirs)
        .map((folder) => path.join(folder, '.codex', 'config.toml'))
        .map((file) => read(file, readRepositoryConfig));

    const result: Findings = { plugins: [], off: [], skipped: [], watched };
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

    const isAllowed = marketplacePolicy(requirements);
    const marketplaceOf = (name: string) =>
        Object.assign(
            {},
            ...[system, user, managed].map((config) =>
                record(config.marketplaces[name]),
            ),
        ) as unknown;
    // An entry of an administrator lists a plugin as the user's does. One of a repository never.
    const listed = new Set(
        [user, system, managed].flatMap(({ plugins }) => [...plugins.keys()]),
    );
    /** A switch by the order of Codex CLI. A repository's counts only when it isn't on. */
    const decide = (switchIn: (config: CodexConfig) => unknown) =>
        switchIn(managed) ??
        repository.map(switchIn).find(isNotOn) ??
        switchIn(user) ??
        switchIn(system);
    const whyOff = (key: string): string | undefined => {
        const isBlocked = [requirements, managed].some(
            (config) => isNotOn(config.feature) || isOff(config, key),
        );
        if (isBlocked || !isAllowed(marketplaceOf(split(key).market)))
            return 'blocked by managed settings';
        if (isNotOn(decide(({ feature }) => feature)))
            return 'the plugins feature is off in Codex CLI';
        return isNotOn(
            decide(({ plugins }) => plugins.get(key)?.enabled) ??
                decide(({ byDefault }) => byDefault),
        )
            ? 'disabled in Codex CLI'
            : undefined;
    };

    const hooksSwitch = ({ hookFeatures }: CodexConfig) =>
        hookFeatures.some(isNotOn) ? false : hookFeatures[0];
    const whyNoHooks =
        requirements.allowsOnlyManagedHooks === true
            ? 'managed settings allow only their own hooks'
            : hooksSwitch(requirements) === false ||
                hooksSwitch(managed) === false
              ? 'blocked by managed settings'
              : isNotOn(decide(hooksSwitch))
                ? 'the hooks feature is off in Codex CLI'
                : undefined;
    // Codex CLI resolves the folder only when it is told to use it. On Windows, that also spells out short names.
    const config = path.join(
        machine.env.CODEX_HOME ? real(store, realpathSync.native) : store,
        'config.toml',
    );

    const isServerAllowed = serverPolicy(requirements);
    /**
     * By name, the plugin whose server Codex CLI takes: the first by key, whether the server is on or not. A plugin
     * that the user has left out of the bridge has none, like one that is off in Codex CLI.
     */
    const taken = new Map<string, string>();
    const serversOf = (key: string, plugin: Owner, declared: CodexServers) => {
        const settingIn = ({ plugins }: CodexConfig, server: string) => {
            const all = record(plugins.get(key)?.mcp_servers);
            return Object.hasOwn(all, server) ? all[server] : undefined;
        };
        const replaced = (server: string) => {
            const first = taken.get(server);
            if (first)
                return `Codex CLI has the server of this name from ${first}`;
            return [system, user, managed, ...repository].some(({ servers }) =>
                servers?.has(server),
            )
                ? 'a Codex CLI config has a server of this name, which takes its place there'
                : undefined;
        };
        const { names, ...resolved } = resolveCodexServers(plugin, declared, {
            ...machine,
            settingOf: (server) => {
                const layers = [system, user, managed].map(
                    (config): ServerSetting =>
                        record(settingIn(config, server)),
                );
                return {
                    ...Object.assign({}, ...layers),
                    tools: mergeTools(...layers.map(({ tools }) => tools)),
                };
            },
            repositoryOf: (server) =>
                repository
                    .map((config) => settingIn(config, server))
                    .filter((setting) => setting !== undefined),
            isManagedOn: (server) =>
                record(settingIn(managed, server)).enabled === true,
            isAllowed: (server, config) => isServerAllowed(key, server, config),
            replaced,
        });
        if (!isLeftOut({ harness: 'codex', key, name: plugin.name }))
            for (const name of names)
                if (!taken.has(name)) taken.set(name, key);
        return resolved;
    };

    const isSkillOff = skillSwitch(user, store, home);
    for (const key of [...listed].sort()) {
        const { name, market } = split(key);
        const folder = isKey(key) ? path.join(cache, market, name) : undefined;
        // An update changes nothing but this folder.
        if (folder) watched.push(folder);
        const version = folder && versionInUse(folder);
        let reason =
            whyOff(key) ?? (version ? undefined : 'enabled but not installed');
        const root = path.join(folder ?? '', version ?? '');
        let loaded: Loaded | undefined;
        try {
            const found = reason
                ? undefined
                : loadCodexPlugin(root, name, isSkillOff);
            if (found) {
                const { declared, declaredHooks, ...components } = found;
                const dataDir = path.join(
                    store,
                    'plugins',
                    'data',
                    ...(declared.isStandard
                        ? ['agent-plugins', sha256(`${market}\0${name}`)]
                        : [`${name}-${market}`]),
                );
                const owner = { name: components.name, root, dataDir };
                const { issues, ...servers } = serversOf(key, owner, declared);
                const baseline = baselineOf(config, key);
                const settled = settleHooks(declaredHooks.hooks, {
                    key,
                    folder: folder ?? '',
                    states: user.hookStates,
                    baseline,
                });
                const places = new Set(
                    declaredHooks.hooks.map(({ place }) => `${key}:${place}`),
                );
                const losesHooks =
                    !whyNoHooks &&
                    declaredHooks.isIncomplete &&
                    [...user.hookStates].some(
                        ([id, { enabled, trusted_hash: approved }]) =>
                            id.startsWith(`${key}:`) &&
                            approved !== undefined &&
                            enabled !== false &&
                            !places.has(id),
                    );
                // The version's folder doesn't change when one of its files does.
                watched.push(...declaredHooks.files, baseline);
                loaded = {
                    ...components,
                    ...settled,
                    ...(whyNoHooks
                        ? withoutHooks(
                              {
                                  hooks: declaredHooks.hooks.map(
                                      ({ hook }) => hook,
                                  ),
                              },
                              whyNoHooks,
                          )
                        : {}),
                    ...servers,
                    issues: [...components.issues, ...issues],
                    dataDir,
                    ...(losesHooks ? { losesHooks } : {}),
                };
                // A server can start in it as soon as Codex CLI has made it.
                if (declared.isStandard) watched.push(dataDir);
            }
        } catch {
            reason = FAULT;
        }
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
        result.plugins.push({
            harness: 'codex',
            ...loaded,
            key,
            root,
            userConfig: {},
            secrets: {},
        });
    }
    result.skipped.push(...others(cache, listed, repository));
    return result;
}

/** What else is there or asked for, and why it doesn't load. */
function others(
    cache: string,
    listed: Set<string>,
    repository: CodexConfig[],
): Findings['skipped'] {
    const reasons = new Map<string, string>();
    for (const market of entries(cache))
        for (const name of entries(path.join(cache, market)))
            if (versionInUse(path.join(cache, market, name)))
                reasons.set(
                    `${name}@${market}`,
                    'its files are there, but the config of Codex CLI does not list it',
                );
    for (const config of repository)
        for (const key of config.plugins.keys())
            if (!isOff(config, key))
                reasons.set(
                    key,
                    reasons.has(key)
                        ? 'enabled by this repository but not by you'
                        : 'enabled by this repository but not installed by you',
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
const managedDirectory = ({ env, platform }: Machine) =>
    env.OPENCODE_PLUGIN_BRIDGE_MANAGED_DIR ||
    (platform === 'win32'
        ? path.join(env.ProgramData || 'C:\\ProgramData', 'OpenAI', 'Codex')
        : '/etc/codex');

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
            name: name === undefined ? undefined : trimmed(name),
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

const sha256 = (text: string) =>
    createHash('sha256').update(text).digest('hex');
