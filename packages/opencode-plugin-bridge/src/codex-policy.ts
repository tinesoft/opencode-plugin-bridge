import path from 'node:path';
import type { CodexConfig } from './codex-config.ts';
import { trimmed } from './codex-text.ts';
import { real, record } from './files.ts';
import type { CodexServer } from './codex-servers.ts';
import { isRecord } from './frontmatter.ts';

type Source =
    | { path: string }
    | { url: string; ref?: string }
    | { host: RegExp };

/**
 * Whether the managed requirements allow the marketplace of a plugin. They can limit them to some
 * sources. As in Codex CLI, one rule that can't be read allows nothing, and so does a marketplace that the
 * config doesn't tell the source of.
 */
export function marketplacePolicy({
    marketplaces,
}: Pick<CodexConfig, 'marketplaces'>): (marketplace: unknown) => boolean {
    const { restrict_to_allowed_sources: isLimited, allowed_sources: rules } =
        marketplaces;
    if (isLimited === undefined || isLimited === false) return () => true;
    const allowed = isRecord(rules)
        ? Object.values(rules).map((rule) => readRule(record(rule)))
        : [];
    if (allowed.includes(undefined)) return () => false;
    return (marketplace) => {
        const source = readSource(record(marketplace));
        return (
            source !== undefined &&
            allowed.some((rule) => rule && matches(rule, source))
        );
    };
}

function matches(rule: Source, source: Source): boolean {
    if ('path' in source)
        return 'path' in rule && real(rule.path) === real(source.path);
    if (!('url' in source)) return false;
    if ('url' in rule)
        return (
            rule.url === source.url &&
            (rule.ref === undefined || rule.ref === source.ref)
        );
    const host = 'host' in rule ? hostOf(source.url) : undefined;
    return host !== undefined && 'host' in rule && rule.host.test(host);
}

function readRule(rule: Record<string, unknown>): Source | undefined {
    const text = (name: string) =>
        typeof rule[name] === 'string' ? trimmed(rule[name]) : '';
    if (rule.source === 'local')
        return typeof rule.path === 'string' && path.isAbsolute(rule.path)
            ? { path: rule.path }
            : undefined;
    if (rule.source === 'git')
        return rule.ref !== undefined && !text('ref')
            ? undefined
            : gitSource(text('url'), text('ref'));
    if (rule.source !== 'host_pattern' || !text('host_pattern'))
        return undefined;
    try {
        return { host: new RegExp(text('host_pattern')) };
    } catch {
        return undefined;
    }
}

/** Where a marketplace in the user's config comes from. */
function readSource({
    source_type: type,
    source,
    ref,
}: Record<string, unknown>): Source | undefined {
    if (typeof source !== 'string') return undefined;
    if (type === 'local')
        return path.isAbsolute(source) ? { path: source } : undefined;
    return type === 'git'
        ? gitSource(trimmed(source), typeof ref === 'string' ? ref : '')
        : undefined;
}

/** Git sources in one spelling, with the branch or tag that can follow them. */
function gitSource(given: string, ref: string): Source | undefined {
    const isUrl = /^(?:https?|ssh):\/\/|^git@.*:/.test(given);
    const at = given.includes('#')
        ? given.lastIndexOf('#')
        : isUrl
          ? -1
          : given.lastIndexOf('@');
    const base = at < 0 ? given : given.slice(0, at);
    const named = ref || (at < 0 ? '' : trimmed(given.slice(at + 1)));
    let plain = base;
    while (plain.endsWith('/')) plain = plain.slice(0, -1);
    const url = isUrl
        ? plain.startsWith('https://github.com/') && !plain.endsWith('.git')
            ? `${plain}.git`
            : plain
        : /^[\w.-]+\/[\w.-]+$/.test(base) && !/^\.{1,2}\//.test(base)
          ? `https://github.com/${base}.git`
          : undefined;
    return url === undefined
        ? undefined
        : { url, ...(named ? { ref: named } : {}) };
}

/**
 * The host that Git would connect to. Undefined for an address that Git and a URL parser could read
 * differently: Codex CLI allows some of those.
 */
function hostOf(url: string): string | undefined {
    const ssh = /^git@([\w.][\w.-]*):(?!.*@\[)/.exec(url)?.[1];
    if (ssh) return ssh.toLowerCase();
    if (
        !/^(?:https?|ssh):\/\/(?:[\w.~+-]+(?::[^@/\\]*)?@)?[\w.][\w.-]*(?::\d+)?\/[^\\]*$/.test(
            url,
        )
    )
        return undefined;
    if (/@\[|%/.test(url)) return undefined;
    return URL.parse(url)?.hostname.toLowerCase();
}

type Matches = (text: string) => boolean;

/**
 * What a managed requirement wants of a server, as a check. Undefined when Codex CLI can't read it. It
 * compares the server as it is started, so with the variables of an Agent Plugins package filled in.
 */
export function readIdentity(
    requirement: unknown,
): ((server: CodexServer) => boolean) | undefined {
    const { command, url, ...rest } = record(record(requirement).identity);
    if (typeof command === 'string')
        return (server) =>
            server.type === 'local' && server.command === command;
    if (typeof url === 'string')
        return (server) => server.type === 'remote' && server.url === url;
    if (Object.keys(rest).length) return undefined;
    if (isRecord(command) && url === undefined) {
        const { executable, args, ...others } = command;
        const matchers = Array.isArray(args)
            ? args.map(readMatcher)
            : [undefined];
        if (
            typeof executable !== 'string' ||
            Object.keys(others).length ||
            matchers.includes(undefined)
        )
            return undefined;
        return (server) =>
            server.type === 'local' &&
            server.command === executable &&
            server.args.length === matchers.length &&
            server.args.every((arg, index) => matchers[index]?.(arg));
    }
    const matcher = command === undefined ? readMatcher(url) : undefined;
    return (
        matcher && ((server) => server.type === 'remote' && matcher(server.url))
    );
}

function readMatcher(value: unknown): Matches | undefined {
    const { match, value: text, expression, ...rest } = record(value);
    if (Object.keys(rest).length) return undefined;
    if (match === 'regex')
        return typeof expression === 'string' && text === undefined
            ? readExpression(expression)
            : undefined;
    if (typeof text !== 'string' || expression !== undefined) return undefined;
    if (match === 'exact') return (given) => given === text;
    return match === 'prefix' ? (given) => given.startsWith(text) : undefined;
}

/** Looking around, going back to a group, and signs that combine sets of characters in Codex CLI's kind. */
const READ_OTHERWISE = /\(\?<?[=!]|\\[0-9ck]|&&|--|~~/;

/**
 * A regular expression that has to match the whole text. JavaScript knows another kind than Codex CLI. What it
 * refuses, such as `[[:alpha:]]`, or reads otherwise allows nothing here. Beyond ASCII, both differ in `\W`.
 */
function readExpression(expression: string): Matches {
    try {
        // On its own first: a `)` too many would close the group.
        new RegExp(expression, 'u');
        const pattern = new RegExp(`^(?:${expression})$`, 'u');
        if (READ_OTHERWISE.test(expression)) return () => false;
        return (given) => /^[\0-\x7f]*$/.test(given) && pattern.test(given);
    } catch {
        return () => false;
    }
}

/** Whether the managed requirements allow a server of a plugin. Once they name one, they have to name each. */
export function serverPolicy({
    plugins,
    servers: own,
}: Pick<CodexConfig, 'plugins' | 'servers'>): (
    key: string,
    name: string,
    server: CodexServer,
) => boolean {
    if (own?.size === 0) return () => false;
    const rules = new Map(
        [...plugins].map(([key, { mcp_servers: servers }]) => [
            key,
            new Map(Object.entries(record(servers))),
        ]),
    );
    if (![...rules.values()].some(({ size }) => size > 0)) return () => true;
    return (key, name, server) =>
        readIdentity(rules.get(key)?.get(name))?.(server) === true;
}
