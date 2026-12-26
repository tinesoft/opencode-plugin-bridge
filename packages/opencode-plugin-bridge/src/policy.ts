import { isDeepStrictEqual } from 'node:util';
import { isRecord } from './frontmatter.ts';
import type { Machine, McpConfig } from './types.ts';

type Settings = Record<string, unknown>;

/**
 * Applies Claude Code's `deniedMcpServers` and `allowedMcpServers`. A plugin's server is named
 * `plugin:<plugin>:<server>` there, and only a command or a URL can allow one. A repository can deny a
 * server, and never allow more than the user and the managed settings do (docs/adr/0002).
 */
export function mcpPolicy(
    user: Settings,
    managed: Settings[],
    repository: Settings[],
    env: Machine['env'],
) {
    const entriesOf = (settings: Settings, field: string) => {
        const value = settings[field];
        return Array.isArray(value)
            ? value.filter(isRecord).map((entry) => toEntry(entry, env))
            : undefined;
    };
    const denied = [user, ...managed, ...repository].flatMap(
        (settings) => entriesOf(settings, 'deniedMcpServers') ?? [],
    );
    const managedOnly = managed.some(
        (settings) => settings.allowManagedMcpServersOnly === true,
    );
    const allowed = [managedOnly ? managed : [user, ...managed], repository]
        .map((files) =>
            files.flatMap((settings) => {
                const found = entriesOf(settings, 'allowedMcpServers');
                return found ? [found] : [];
            }),
        )
        .filter((found) => found.length > 0)
        .map((found) => found.flat());
    return (name: string, config: McpConfig): string | undefined => {
        const isDenied = denied.some(
            (entry) => entry.name === name || matches(entry, config, denies),
        );
        if (isDenied) return 'blocked by deniedMcpServers in Claude Code';
        const isAllowed = allowed.every((list) =>
            list.some((entry) => matches(entry, config, allows)),
        );
        return isAllowed
            ? undefined
            : 'not in allowedMcpServers in Claude Code';
    };
}

interface Entry {
    name?: unknown;
    command?: unknown;
    url?: Pattern;
}

function toEntry(
    { serverName, serverCommand, serverUrl }: Settings,
    env: Machine['env'],
): Entry {
    return {
        name: serverName,
        command: Array.isArray(serverCommand)
            ? serverCommand.map((part: unknown) =>
                  typeof part === 'string' ? fillIn(part, env) : part,
              )
            : undefined,
        ...(typeof serverUrl === 'string'
            ? { url: toPattern(fillIn(serverUrl, env).trim()) }
            : {}),
    };
}

/** `${NAME}` and `${NAME:-default}`. A default ends before a `$` or `{`, to be quick with any text. */
const fillIn = (text: string, env: Machine['env']) =>
    text.replace(
        /\$\{(\w+)(?::-([^{}$]*))?\}/g,
        (whole, name: string, preset: string | undefined) =>
            (Object.hasOwn(env, name) ? env[name] : undefined) ??
            preset ??
            whole,
    );

function matches(
    entry: Entry,
    config: McpConfig,
    matchesUrl: (pattern: Pattern, url: string) => boolean,
): boolean {
    if (config.type === 'local')
        return isDeepStrictEqual(entry.command, config.command);
    return entry.url !== undefined && matchesUrl(entry.url, config.url);
}

interface Pattern {
    text: string;
    /** As `address` writes it. Undefined when its scheme or port isn't clear. */
    address?: string;
}

function toPattern(text: string): Pattern {
    const match = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]*)([^]*)$/i.exec(text);
    if (!match) return { text };
    const [, start = '', rest = ''] = match;
    // A host that ends in a wildcard covers its ports too.
    const anyPort = start.endsWith('*');
    const found = address(
        // Without a path, the pattern is for the whole host.
        start.replace(/:\*$/, '') + (rest || '/*'),
        anyPort ? '*' : undefined,
    );
    return found === undefined ? { text } : { text, address: found };
}

const PORTS: Record<string, string> = { 'http:': '80', 'https:': '443' };

/** A URL in one spelling: with its port, and without user info or fragment. */
function address(url: string, port?: string): string | undefined {
    const parsed = URL.parse(url);
    if (!parsed) return undefined;
    const { protocol, hostname, pathname, search } = parsed;
    return `${protocol}//${hostname}:${port ?? (parsed.port || PORTS[protocol] || '')}${pathname}${search}`;
}

function denies({ text, address: known }: Pattern, url: string): boolean {
    const target = address(url);
    const parsed = URL.parse(url);
    if (parsed) parsed.username = parsed.password = '';
    return (
        blocks(text, parsed?.href ?? url) ||
        (known !== undefined && target !== undefined && blocks(known, target))
    );
}

/**
 * A pattern without a query also blocks the URL with any query, with a trailing slash added or, if its
 * path has no wildcard, with one removed.
 */
function blocks(pattern: string, url: string): boolean {
    const text = pattern.toLowerCase();
    const target = url.toLowerCase();
    if (wildcard(text, target)) return true;
    if (text.includes('?')) return false;
    const bare = target.replace(/[?#][^]*$/, '');
    const [, path = ''] = split(text);
    return (
        wildcard(text, bare) ||
        (bare.endsWith('/') && wildcard(text, bare.slice(0, -1))) ||
        (!path.includes('*') && wildcard(text, `${bare}/`))
    );
}

/** Matches the host by itself: `https://*.example.com/*` must not allow `https://evil.com/.example.com/`. */
function allows({ text, address: known }: Pattern, url: string): boolean {
    if (text === '*') return true;
    const target = address(url);
    if (known === undefined || target === undefined) return false;
    const [host, path] = split(known);
    const [urlHost, urlPath] = split(target);
    return wildcard(host, urlHost) && wildcard(path, urlPath);
}

/** `https://host` and `/path?query`. */
function split(url: string): [host: string, path: string] {
    const start = url.indexOf('://');
    const slash = url.indexOf('/', start < 0 ? 0 : start + 3);
    return slash < 0 ? [url, ''] : [url.slice(0, slash), url.slice(slash)];
}

/** `*` stands for any text. Not a RegExp: a repository's pattern could make one run for hours. */
function wildcard(pattern: string, text: string): boolean {
    const parts = pattern.split('*');
    const first = parts.shift() ?? '';
    const last = parts.pop();
    if (last === undefined) return text === first;
    const end = text.length - last.length;
    let at = first.length;
    if (at > end || !text.startsWith(first) || !text.endsWith(last))
        return false;
    for (const part of parts) {
        const found = text.indexOf(part, at);
        if (found < 0 || found + part.length > end) return false;
        at = found + part.length;
    }
    return true;
}
