import path from 'node:path';
import { Budget } from './budget.ts';
import { loadClaudePlugin, type MarketplaceEntry } from './components.ts';
import {
    contains,
    entries,
    isBroken,
    isDirectory,
    mainCheckout,
    mergeEnabled,
    readObject,
    readRepositorySettings,
    real,
    record,
} from './files.ts';
import { isRecord } from './frontmatter.ts';
import { httpLimits, turnsHooksOff, withoutHooks } from './hooks/settings.ts';
import { localSource, openMarketplace } from './marketplace.ts';
import { resolveServers } from './mcp.ts';
import { DEFAULTS, type Options } from './options.ts';
import { mcpPolicy } from './policy.ts';
import type { BridgedPlugin, Discovery, Machine } from './types.ts';

const MARKETPLACE = ['.claude-plugin/marketplace.json'];

/**
 * Finds the Claude Code plugins that are installed on this machine and enabled for the project.
 *
 * A repository's own settings can turn a plugin off, never on: opencode has no trust prompt in
 * front of them. The one exception is a plugin the user installed for this very project, which
 * Claude Code records in the user's home (docs/adr/0002). A worktree counts as its main checkout.
 */
export function discoverClaude(
    machine: Machine,
    projectDirs: string[],
    options: Options = DEFAULTS,
): Discovery {
    const { env, home } = machine;
    const config = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
    const store =
        env.CLAUDE_CODE_PLUGIN_CACHE_DIR || path.join(config, 'plugins');
    const watched: string[] = [];
    const read = (file: string, load = readObject) => {
        watched.push(file);
        return record(load(file));
    };

    const registry = record(
        read(path.join(store, 'installed_plugins.json')).plugins,
    );
    const known = read(path.join(store, 'known_marketplaces.json'));
    const userSettings = read(path.join(config, 'settings.json'));
    const user = record(userSettings.enabledPlugins);
    const checkouts = projectDirs.map((directory) => ({
        directory,
        main: mainCheckout(directory),
    }));
    const repoSettings: Record<string, unknown>[] = [];
    const repo = mergeEnabled(
        checkouts.map(({ directory, main }) => {
            const enabled: Record<string, unknown> = {};
            for (const file of [
                path.join(directory, '.claude', 'settings.json'),
                path.join(directory, '.claude', 'settings.local.json'),
                // In a worktree, Claude Code lets the main checkout's local settings win.
                ...(main
                    ? [path.join(main, '.claude', 'settings.local.json')]
                    : []),
            ]) {
                // At home, the "project" file is the user's own settings file.
                if (real(file) === real(path.join(config, 'settings.json')))
                    continue;
                const settings = read(file, readRepositorySettings);
                repoSettings.push(settings);
                Object.assign(enabled, settings.enabledPlugins);
            }
            return enabled;
        }),
    );
    const result: Discovery = { plugins: [], off: [], skipped: [], watched };
    const managedSettings = readManaged(machine, read);
    // Read as empty, a broken file would lose what it turns off.
    for (const file of [
        path.join(config, 'settings.json'),
        ...managedSettings.map((managed) => managed.file),
    ])
        if (isBroken(file))
            result.skipped.push({
                harness: 'claude',
                key: file,
                reason: 'not valid JSON, so nothing is loaded from Claude Code',
            });
    const broken = result.skipped.length > 0;
    const managed: Record<string, unknown> = Object.assign(
        {},
        ...managedSettings.map(({ settings }) => settings.enabledPlugins),
    );
    const policy = mcpPolicy(
        userSettings,
        managedSettings.map(({ settings }) => settings),
        repoSettings,
        env,
    );

    // A repository can turn hooks off, not on again (ADR 0002).
    const allOff = [
        userSettings,
        ...managedSettings.map(({ settings }) => settings),
        ...repoSettings,
    ].some(turnsHooksOff);
    const limits = httpLimits(
        [userSettings, ...managedSettings.map(({ settings }) => settings)],
        repoSettings,
    );
    const onlyManaged = managedSettings.some(
        ({ settings }) => settings.allowManagedHooksOnly === true,
    );
    const hooksOff = (key: string) =>
        allOff
            ? 'turned off by disableAllHooks in the settings'
            : onlyManaged && managed[key] !== true
              ? 'managed settings allow only their own hooks'
              : '';

    const keys = new Set([
        ...Object.keys(registry),
        ...Object.keys(managed),
        ...Object.keys(user),
        ...Object.keys(repo),
    ]);
    for (const key of [...keys].sort()) {
        const skip = (reason: string) => {
            if (!broken)
                result.skipped.push({ harness: 'claude', key, reason });
        };
        const at = key.lastIndexOf('@');
        const name = at > 0 ? key.slice(0, at) : key;
        const origin = record(known[key.slice(at + 1)]);

        const records = (
            Array.isArray(registry[key]) ? registry[key] : []
        ).filter(isRecord);
        const forProject = records.find(
            ({ projectPath }) =>
                typeof projectPath === 'string' &&
                checkouts.some(({ directory, main }) =>
                    [directory, main ?? directory].some(
                        (folder) => real(folder) === real(projectPath),
                    ),
                ),
        );
        const installed =
            forProject ??
            records.find(
                ({ scope }) => scope === 'user' || scope === 'managed',
            );

        // Claude Code adds a record for the project by itself when it runs in a repository whose settings
        // enable the plugin. So a record doesn't undo the user's own off switch.
        const own =
            forProject && user[key] !== false
                ? (repo[key] ?? user[key])
                : user[key];
        const wanted = managed[key] ?? (repo[key] === false ? false : own);
        const marketplace =
            typeof origin.installLocation === 'string'
                ? openMarketplace(origin.installLocation, MARKETPLACE)
                : undefined;
        const listed = marketplace?.entries.get(name);
        const kind = record(origin.source).source;
        const live =
            marketplace && (kind === 'directory' || kind === 'file')
                ? localSource(marketplace, listed)
                : undefined;
        // Claude Code loads a plugin of a local marketplace in place, with nothing to install.
        const files = wanted === true && live ? live : installed?.installPath;
        let reason: string | undefined;
        if (wanted === false)
            reason =
                managed[key] === false
                    ? 'blocked by managed settings'
                    : 'disabled in Claude Code';
        else if (typeof files !== 'string')
            reason =
                records.length > 0
                    ? 'installed for another project only'
                    : repo[key] === true
                      ? 'enabled by this repository but not installed by you'
                      : 'enabled but not installed';
        // Installing a plugin also enables it, unless it is off by default.
        else if (wanted !== true) reason = 'not enabled in Claude Code';
        else if (!isDirectory(files))
            reason = `its files are missing: ${files}`;
        if (reason) skip(reason);
        const on = !broken && !reason;
        // A repository can name any plugin. Only the user's own have agents to hold to their limits.
        const mine =
            records.length > 0 || Object.hasOwn({ ...managed, ...user }, key);
        const root = on
            ? files
            : [
                  live,
                  installed?.installPath,
                  ...records.map(({ installPath }) => installPath),
              ].find(
                  (folder) =>
                      mine && typeof folder === 'string' && isDirectory(folder),
              );
        if (typeof root !== 'string') continue;
        // The registry's snapshot describes the installed version; the marketplace may have moved on.
        const entry = marketplaceEntry(
            live
                ? listed
                : ((installed ?? records[0])?.entryDeclarations ?? listed),
        );
        const manifest = record(
            readObject(
                path.join(root, '.claude-plugin', 'plugin.json'),
                new Budget(),
            ) ?? listed,
        );
        const { declared, unusable, ...components } = loadClaudePlugin(
            root,
            name,
            entry,
            live && marketplace && contains(marketplace.root, root)
                ? marketplace.root
                : root,
        );
        const plugin = {
            harness: 'claude' as const,
            ...components,
            key,
            root,
            dataDir: path.join(
                store,
                'data',
                key.replace(/[^A-Za-z0-9_-]/g, '-'),
            ),
            userConfig: savedConfig(userSettings, key, manifest),
            secrets: {},
        };
        // One that is refused is held against its copies in other harnesses first.
        const isUnusable = unusable && !plugin.refused;
        if (on && isUnusable) skip(unusable);
        if (!on || isUnusable) {
            result.off.push({ ...plugin, mcpServers: [], skippedServers: [] });
            continue;
        }
        const sensitive = Object.entries(record(manifest.userConfig))
            .filter(([, spec]) => record(spec).sensitive === true)
            .map(([field]) => field);
        const secrets = record(options.userConfig[key]);
        for (const field of Object.keys(secrets))
            if (!sensitive.includes(field))
                plugin.issues.push(
                    `the bridge option userConfig has "${field}", which is not a sensitive value of this plugin`,
                );
        for (const field of plugin.hooks.length ? sensitive : [])
            if (secrets[field] === undefined)
                plugin.issues.push(
                    `its hooks run without the sensitive value "${field}": give it in the bridge option userConfig, under "${key}"`,
                );
        result.plugins.push({
            ...plugin,
            secrets: Object.fromEntries(
                Object.entries(secrets).filter(([field]) =>
                    sensitive.includes(field),
                ),
            ),
            ...(plugin.hooks.some(({ type }) => type === 'http')
                ? { httpLimits: limits }
                : {}),
            ...(hooksOff(key) ? withoutHooks(plugin, hooksOff(key)) : {}),
            ...resolveServers(plugin, declared, {
                env,
                projectDir: projectDirs.at(-1) ?? '',
                sensitive,
                secrets,
                blocked: (server, config) =>
                    policy(`plugin:${plugin.name}:${server}`, config),
            }),
        });
    }
    return result;
}

function marketplaceEntry(value: unknown): MarketplaceEntry {
    const entry = record(value);
    const source = entry.relativeSource ?? entry.source;
    return {
        ...(entry.skills === undefined ? {} : { skills: entry.skills }),
        ...(entry.commands === undefined ? {} : { commands: entry.commands }),
        ...(entry.agents === undefined ? {} : { agents: entry.agents }),
        ...(entry.mcpServers === undefined
            ? {}
            : { mcpServers: entry.mcpServers }),
        ...(entry.hooks === undefined ? {} : { hooks: entry.hooks }),
        ...(entry.strict === false ? { strict: false } : {}),
        isMarketplaceRoot:
            typeof source === 'string' &&
            path.posix.normalize(`${source}/`) === './',
    };
}

/** The managed settings files. Policy delivered any other way isn't visible here. */
function readManaged(
    { platform, env }: Machine,
    read: (file: string) => Record<string, unknown>,
): { file: string; settings: Record<string, unknown> }[] {
    const directory =
        env.OPENCODE_PLUGIN_BRIDGE_MANAGED_DIR ||
        (platform === 'darwin'
            ? '/Library/Application Support/ClaudeCode'
            : platform === 'win32'
              ? 'C:\\Program Files\\ClaudeCode'
              : '/etc/claude-code');
    const dropIns = path.join(directory, 'managed-settings.d');
    const files = [
        path.join(directory, 'managed-settings.json'),
        ...entries(dropIns)
            .filter((name) => name.endsWith('.json'))
            .map((name) => path.join(dropIns, name)),
    ];
    return files.map((file) => ({ file, settings: read(file) }));
}

/** Saved options over the manifest's defaults. Sensitive ones are left out: they never reach text. */
function savedConfig(
    settings: Record<string, unknown>,
    key: string,
    manifest: Record<string, unknown>,
): BridgedPlugin['userConfig'] {
    const saved = record(record(record(settings.pluginConfigs)[key]).options);
    return Object.fromEntries(
        Object.entries(record(manifest.userConfig))
            .filter(([, spec]) => record(spec).sensitive !== true)
            .map(([name, spec]) => [name, saved[name] ?? record(spec).default]),
    );
}
