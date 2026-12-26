import { createHash } from 'node:crypto';
import path from 'node:path';
import { loadCopilotPlugin } from './components.ts';
import { isDirectory, readObject, record } from './files.ts';
import { isRecord } from './frontmatter.ts';
import { localSource, openMarketplace } from './marketplace.ts';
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
    const store = env.COPILOT_HOME || path.join(home, '.copilot');
    const watched: string[] = [];
    const read = (file: string) => {
        watched.push(file);
        return record(readObject(file));
    };
    const settings = read(path.join(store, 'settings.json'));
    const enabled = record(settings.enabledPlugins);
    const { installedPlugins } = read(path.join(store, 'config.json'));
    const repo: Record<string, unknown> = {};
    for (const name of REPOSITORY_SETTINGS)
        for (const directory of projectDirs)
            Object.assign(
                repo,
                read(path.join(directory, name)).enabledPlugins,
            );

    const result: Discovery = { plugins: [], skipped: [], watched };
    const seen = new Set<string>();
    const add = (
        key: string,
        name: string,
        root: string | undefined,
        on: boolean,
        data: [marketplace: string, plugin: string],
        boundary = root,
    ) => {
        seen.add(key);
        const skip = (reason: string) =>
            result.skipped.push({ harness: 'copilot', key, reason });
        if (!on || repo[key] === false) return skip('disabled in Copilot CLI');
        if (root === undefined) return skip('enabled but not installed');
        if (!isDirectory(root)) return skip(`its files are missing: ${root}`);
        result.plugins.push({
            harness: 'copilot',
            key,
            root,
            dataDir: path.join(store, 'plugin-data', ...data),
            userConfig: {},
            ...loadCopilotPlugin(root, name, boundary),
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
        const root =
            marketplace &&
            localSource(marketplace, marketplace.entries.get(name));
        add(
            key,
            name,
            root,
            value !== false,
            [market, name],
            marketplace?.root ?? root,
        );
    }
    return result;
}

const sha256 = (text: string) =>
    createHash('sha256').update(text).digest('hex');
