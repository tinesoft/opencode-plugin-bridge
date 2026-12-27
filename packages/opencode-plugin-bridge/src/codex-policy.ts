import path from 'node:path';
import type { CodexConfig } from './codex-config.ts';
import { real, record } from './files.ts';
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
export function marketplacePolicy(
    { marketplaces }: Pick<CodexConfig, 'marketplaces'>,
    directory: string,
): (marketplace: unknown) => boolean {
    const { restrict_to_allowed_sources: isLimited, allowed_sources: rules } =
        marketplaces;
    if (isLimited === undefined || isLimited === false) return () => true;
    const allowed = isRecord(rules)
        ? Object.values(rules).map((rule) => readRule(record(rule), directory))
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

function readRule(
    rule: Record<string, unknown>,
    directory: string,
): Source | undefined {
    const text = (name: string) =>
        typeof rule[name] === 'string' ? rule[name].trim() : '';
    if (rule.source === 'local')
        return text('path')
            ? { path: path.resolve(directory, text('path')) }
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
        ? gitSource(source, typeof ref === 'string' ? ref : '')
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
    const named = ref || (at < 0 ? '' : given.slice(at + 1).trim());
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
