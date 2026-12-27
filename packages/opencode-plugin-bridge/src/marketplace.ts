import path from 'node:path';
import { Budget } from './budget.ts';
import { contains, isDirectory, isFile, readObject, record } from './files.ts';
import { isRecord } from './frontmatter.ts';

export interface Marketplace {
    /** The directory relative plugin sources start from. */
    root: string;
    /** The marketplace.json it was read from. */
    file: string;
    entries: Map<string, Record<string, unknown>>;
}

/** Opens a marketplace from its directory, or from the path of its marketplace.json. */
export function openMarketplace(
    location: string,
    places: string[],
): Marketplace | undefined {
    const given = path.resolve(location);
    const file = isFile(given)
        ? given
        : places.map((place) => path.join(given, place)).find(isFile);
    const data = file && readObject(file, new Budget());
    if (!file || !data) return undefined;
    // `.claude-plugin/marketplace.json` describes the directory above `.claude-plugin`.
    const place = places
        .map((item) => path.normalize(`/${item}`))
        .filter((item) => file.endsWith(item))
        .sort((a, b) => b.length - a.length)[0];
    const base = place ? file.slice(0, -place.length) : path.dirname(file);
    const pluginRoot = record(data.metadata).pluginRoot;
    const plugins = Array.isArray(data.plugins) ? data.plugins : [];
    return {
        root:
            typeof pluginRoot === 'string'
                ? path.resolve(base, pluginRoot)
                : base,
        file,
        entries: new Map(
            plugins
                .filter(isRecord)
                .map((entry) => [String(entry.name), entry]),
        ),
    };
}

/** Where an entry with a relative source lives. Undefined for any other source. */
export function localSource(
    marketplace: Marketplace,
    entry: Record<string, unknown> | undefined,
): string | undefined {
    if (typeof entry?.source !== 'string') return undefined;
    const target = path.resolve(marketplace.root, entry.source);
    return isDirectory(target) && contains(marketplace.root, target)
        ? target
        : undefined;
}
