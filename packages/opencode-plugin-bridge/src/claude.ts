import path from 'node:path';
import { loadClaudePlugin, type MarketplaceEntry } from './components.ts';
import {
    contains,
    entries,
    isBroken,
    isDirectory,
    mainCheckout,
    readObject,
    real,
    record,
} from './files.ts';
import { isRecord } from './frontmatter.ts';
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
    const read = (file: string) => {
        watched.push(file);
        return record(readObject(file));
    };

    const registry = record(
        read(path.join(store, 'installed_plugins.json')).plugins,
    );
    const known = read(path.join(store, 'known_marketplaces.json'));
    const userSettings = read(path.join(config, 'settings.json'));
    const user = record(userSettings.enabledPlugins);
    const repo: Record<string, unknown> = {};
    const repoSettings: Record<string, unknown>[] = [];
    const checkouts = projectDirs.map(
        (directory) => mainCheckout(directory) ?? directory,
    );
    for (const [name, directories] of [
        ['settings.json', projectDirs],
        // Claude Code reads a worktree's from the main checkout.
        ['settings.local.json', checkouts],
    ] as const)
        for (const directory of directories) {
            // At home, the "project" file is the user's own settings file.
            const file = path.join(directory, '.claude', name);
            if (real(file) === real(path.join(config, 'settings.json')))
                continue;
            const settings = read(file);
            repoSettings.push(settings);
            Object.assign(repo, settings.enabledPlugins);
        }
    const result: Discovery = { plugins: [], skipped: [], watched };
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
    if (result.skipped.length > 0) return result;
    const managed: Record<string, unknown> = Object.assign(
        {},
        ...managedSettings.map(({ settings }) => settings.enabledPlugins),
    );
    const policy = mcpPolicy(
        userSettings,
        managedSettings.map(({ settings }) => settings),
        repoSettings,
    );

    const keys = new Set([
        ...Object.keys(registry),
        ...Object.keys(managed),
        ...Object.keys(user),
        ...Object.keys(repo),
    ]);
    for (const key of [...keys].sort()) {
        const skip = (reason: string) =>
            result.skipped.push({ harness: 'claude', key, reason });
        const at = key.lastIndexOf('@');
        const name = at > 0 ? key.slice(0, at) : key;
        const origin = record(known[key.slice(at + 1)]);

        const records = (
            Array.isArray(registry[key]) ? registry[key] : []
        ).filter(isRecord);
        const forProject = records.filter(
            ({ projectPath }) =>
                typeof projectPath === 'string' &&
                [...projectDirs, ...checkouts].some(
                    (directory) => real(directory) === real(projectPath),
                ),
        );
        const installed =
            forProject[0] ??
            records.find(
                ({ scope }) => scope === 'user' || scope === 'managed',
            );

        // Claude Code adds a local record by itself when it runs in a repository whose local settings
        // enable the plugin, so that record alone doesn't undo the user's off switch.
        const chosen =
            forProject.some(({ scope }) => scope !== 'local') ||
            (forProject.length > 0 && user[key] !== false);
        const own = chosen ? (repo[key] ?? user[key]) : user[key];
        const wanted = managed[key] ?? (repo[key] === false ? false : own);
        if (wanted === false) {
            skip(
                managed[key] === false
                    ? 'blocked by managed settings'
                    : 'disabled in Claude Code',
            );
            continue;
        }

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
        const root = wanted === true && live ? live : installed?.installPath;
        if (typeof root !== 'string') {
            if (records.length > 0) skip('installed for another project only');
            else if (repo[key] === true)
                skip('enabled by this repository but not installed by you');
            else skip('enabled but not installed');
            continue;
        }
        // Installing a plugin also enables it, unless it is off by default.
        if (wanted !== true) {
            skip('not enabled in Claude Code');
            continue;
        }
        if (!isDirectory(root)) {
            skip(`its files are missing: ${root}`);
            continue;
        }
        // The registry's snapshot describes the installed version; the marketplace may have moved on.
        const entry = marketplaceEntry(
            live ? listed : (installed?.entryDeclarations ?? listed),
        );
        const manifest = record(
            readObject(path.join(root, '.claude-plugin', 'plugin.json')) ??
                listed,
        );
        const { declared, ...components } = loadClaudePlugin(
            root,
            name,
            entry,
            live && marketplace && contains(marketplace.root, root)
                ? marketplace.root
                : root,
        );
        const plugin = {
            ...components,
            key,
            root,
            dataDir: path.join(
                store,
                'data',
                key.replace(/[^A-Za-z0-9_-]/g, '-'),
            ),
            userConfig: savedConfig(userSettings, key, manifest),
        };
        const sensitive = Object.entries(record(manifest.userConfig))
            .filter(([, spec]) => record(spec).sensitive === true)
            .map(([field]) => field);
        const secrets = record(options.userConfig[key]);
        for (const field of Object.keys(secrets))
            if (!sensitive.includes(field))
                plugin.issues.push(
                    `the bridge option userConfig has "${field}", which is not a sensitive value of this plugin`,
                );
        result.plugins.push({
            harness: 'claude',
            ...plugin,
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
        ...(entry.mcpServers === undefined
            ? {}
            : { mcpServers: entry.mcpServers }),
        ...(entry.strict === false ? { strict: false } : {}),
        isMarketplaceRoot:
            typeof source === 'string' && path.normalize(`${source}/`) === './',
    };
}

/** The managed settings files. Policy delivered any other way isn't visible here. */
function readManaged(
    { platform, env }: Machine,
    read: (file: string) => Record<string, unknown>,
): { file: string; settings: Record<string, unknown> }[] {
    const directory =
        env.OPENCODE_PLUGIN_BRIDGE_MANAGED_DIR ??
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
