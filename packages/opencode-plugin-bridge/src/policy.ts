import { isDeepStrictEqual } from 'node:util';
import { isRecord } from './frontmatter.ts';
import type { McpConfig } from './types.ts';

type Settings = Record<string, unknown>;

/**
 * Applies Claude Code's `deniedMcpServers` and `allowedMcpServers`. A plugin's server is named
 * `plugin:<plugin>:<server>` there, and only a command or a URL can allow one. A repository can deny a
 * server, and never allow more than the user and the managed settings do (docs/adr/0002).
 */
export function mcpPolicy(own: Settings[], repository: Settings[]) {
    const denied = [...own, ...repository].flatMap(
        (settings) => lists(settings, 'deniedMcpServers') ?? [],
    );
    const allowed = [own, repository]
        .map((files) =>
            files.flatMap((settings) => {
                const list = lists(settings, 'allowedMcpServers');
                return list ? [list] : [];
            }),
        )
        .filter((found) => found.length > 0)
        .map((found) => found.flat());
    return (name: string, config: McpConfig): string | undefined => {
        if (
            denied.some(
                (entry) => entry.serverName === name || matches(entry, config),
            )
        )
            return 'blocked by deniedMcpServers in Claude Code';
        if (!allowed.every((list) => list.some((e) => matches(e, config))))
            return 'not in allowedMcpServers in Claude Code';
        return undefined;
    };
}

function lists(settings: Settings, field: string): Settings[] | undefined {
    const value = settings[field];
    return Array.isArray(value) ? value.filter(isRecord) : undefined;
}

function matches(entry: Settings, config: McpConfig): boolean {
    if (config.type === 'local')
        return isDeepStrictEqual(entry.serverCommand, config.command);
    if (typeof entry.serverUrl !== 'string') return false;
    const pattern = new RegExp(
        `^${entry.serverUrl
            .split('*')
            .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
            .join('.*')}$`,
        'i',
    );
    const url = URL.parse(config.url)?.href ?? config.url;
    return pattern.test(url) || pattern.test(config.url);
}
