import { createHash } from 'node:crypto';
import path from 'node:path';
import { loadCopilotPlugin, type MarketplaceEntry } from './components.ts';
import {
    folderIn,
    isBroken,
    isDirectory,
    mergeEnabled,
    readObject,
    readRepositorySettings,
    record,
} from './files.ts';
import { isRecord } from './frontmatter.ts';
import { turnsHooksOff, withoutHooks } from './hooks/settings.ts';
import { localSource, openMarketplace } from './marketplace.ts';
import { resolveServers } from './mcp.ts';
import type { Discovery, Machine } from './types.ts';

const MARKETPLACE = [
    'marketplace.json',
    '.plugin/marketplace.json',
    '.github/plugin/marketplace.json',
    '.claude-plugin/marketplace.json',
];

/** A repository's settings files. Copilot CLI lets a later one override an earlier one. */
const REPOSITORY_SETTINGS = [
    '.claude/settings.json',
    '.claude/settings.local.json',
    '.github/copilot/settings.json',
    '.github/copilot/settings.local.json',
];

/**
 * Finds the Copilot CLI plugins that are installed on this machine and enabled for the project.
 * As with Claude Code, a repository's settings can only turn a plugin off (docs/adr/0002). Copilot
 * CLI obeys them in a folder the user trusts; here an off switch always counts.
 */
export function discoverCopilot(
    { env, home }: Machine,
    projectDirs: string[],
): Discovery {
    const store = folderIn(env, 'COPILOT_HOME') ?? path.join(home, '.copilot');
    const watched: string[] = [];
    const read = (file: string, load = readObject) => {
        watched.push(file);
        return record(load(file));
    };
    const settings = read(path.join(store, 'settings.json'));
    // Read as empty, it would lose what it turns off.
    const broken = isBroken(path.join(store, 'settings.json'));
    const enabled = record(settings.enabledPlugins);
    const { installedPlugins } = read(path.join(store, 'config.json'));
    const mentioned = new Set<string>();
    const serversOff = [settings.disabledMcpServers];
    let hooksOff = turnsHooksOff(settings);
    const repo = mergeEnabled(
        projectDirs.map((directory) => {
            const own: Record<string, unknown> = {};
            for (const name of REPOSITORY_SETTINGS) {
                const found = read(
                    path.join(directory, name),
                    readRepositorySettings,
                );
                Object.assign(own, found.enabledPlugins);
                // What `.claude` enables is explained with Claude Code's plugins.
                if (name.startsWith('.github/'))
                    for (const key of Object.keys(record(found.enabledPlugins)))
                        mentioned.add(key);
                serversOff.push(found.disabledMcpServers);
                hooksOff ||= turnsHooksOff(found);
            }
            return own;
        }),
    );

    const result: Discovery = { plugins: [], off: [], skipped: [], watched };
    if (broken)
        result.skipped.push({
            harness: 'copilot',
            key: path.join(store, 'settings.json'),
            reason: 'not valid JSON, so nothing is loaded from Copilot CLI',
        });
    const seen = new Set<string>();
    const add = (
        key: string,
        name: string,
        root: string | undefined,
        on: boolean,
        data: [marketplace: string, plugin: string],
        entry: MarketplaceEntry = {},
        boundary = root,
    ) => {
        seen.add(key);
        const skip = (reason: string) => {
            if (!broken)
                result.skipped.push({ harness: 'copilot', key, reason });
        };
        const enabledHere = on && repo[key] !== false;
        if (!enabledHere) skip('disabled in Copilot CLI');
        else if (root === undefined) skip('enabled but not installed');
        else if (!isDirectory(root)) skip(`its files are missing: ${root}`);
        if (root === undefined || !isDirectory(root)) return;
        const { declared, ...components } = loadCopilotPlugin(
            root,
            name,
            entry,
            boundary,
            env,
        );
        const plugin = {
            harness: 'copilot' as const,
            ...components,
            key,
            root,
            dataDir: path.join(store, 'plugin-data', ...data),
            userConfig: {},
            secrets: {},
        };
        if (broken || !enabledHere) {
            result.off.push({ ...plugin, mcpServers: [], skippedServers: [] });
            return;
        }
        result.plugins.push({
            ...plugin,
            ...(hooksOff
                ? withoutHooks(
                      plugin,
                      'turned off by disableAllHooks in the settings',
                  )
                : {}),
            ...resolveServers(plugin, declared, {
                env,
                projectDir: projectDirs.at(-1) ?? '',
                sensitive: [],
                secrets: {},
                blocked: (server) =>
                    serversOff.flat().includes(server)
                        ? 'disabled in Copilot CLI'
                        : undefined,
            }),
        });
    };

    for (const item of Array.isArray(installedPlugins)
        ? installedPlugins
        : []) {
        if (!isRecord(item) || typeof item.name !== 'string') continue;
        // A plugin installed straight from a repository has an empty marketplace.
        const key = item.marketplace
            ? `${item.name}@${item.marketplace}`
            : item.name;
        add(
            key,
            item.name,
            typeof item.cache_path === 'string' ? item.cache_path : undefined,
            (enabled[key] ?? item.enabled) !== false,
            item.marketplace
                ? [String(item.marketplace), item.name]
                : ['_direct', sha256(JSON.stringify(item.source ?? null))],
        );
    }
    // Plugins of a local marketplace are read in place, so only the settings mention them.
    const marketplaces = record(settings.extraKnownMarketplaces);
    for (const [key, value] of Object.entries(enabled)) {
        if (seen.has(key)) continue;
        const at = key.lastIndexOf('@');
        const name = key.slice(0, at);
        const market = key.slice(at + 1);
        const source = record(record(marketplaces[market]).source);
        const marketplace =
            typeof source.path === 'string'
                ? openMarketplace(source.path, MARKETPLACE)
                : undefined;
        const entry = marketplace?.entries.get(name);
        const root = marketplace && localSource(marketplace, entry);
        add(
            key,
            name,
            root,
            value !== false,
            [market, name],
            { mcpServers: entry?.mcpServers },
            marketplace?.root ?? root,
        );
    }
    for (const key of mentioned)
        if (repo[key] === true && !seen.has(key))
            result.skipped.push({
                harness: 'copilot',
                key,
                reason: 'enabled by this repository but not installed by you',
            });
    return result;
}

const sha256 = (text: string) =>
    createHash('sha256').update(text).digest('hex');
