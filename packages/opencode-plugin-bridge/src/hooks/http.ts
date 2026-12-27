import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { BridgedPlugin, HookDef } from '../types.ts';
import {
    claudeReply,
    copilotAnswer,
    type Answer,
    type Reply,
} from './answers.ts';
import { copilotPaths, labelOf, type Surroundings } from './command.ts';
import { allowsLocal } from './declare.ts';

const MAX_ANSWER = 16 * 1024 * 1024;

const blocked = (ranges: string[]) => {
    const list = new BlockList();
    for (const range of ranges) {
        const [address = '', bits] = range.split('/');
        list.addSubnet(
            address,
            Number(bits),
            isIP(address) === 6 ? 'ipv6' : 'ipv4',
        );
    }
    return (address: string) => {
        // One of IPv4 in the form of IPv6 leads to the same place.
        const plain = /^::ffff:(\d+(?:\.\d+){3})$/i.exec(address)?.[1];
        const value = plain ?? address;
        return list.check(value, isIP(value) === 6 ? 'ipv6' : 'ipv4');
    };
};

const RESERVED = [
    '0.0.0.0/8',
    // Link-local, where clouds keep the credentials of a machine.
    '169.254.0.0/16',
    '100.100.100.200/32',
    '192.0.0.0/24',
    '224.0.0.0/4',
    '240.0.0.0/4',
    '::/128',
    'fe80::/10',
    'fd00:ec2::254/128',
    'ff00::/8',
    // Ways to write an address of IPv4 that a gateway translates.
    '64:ff9b::/96',
    '64:ff9b:1::/48',
    '2002::/16',
];
const isReserved = blocked(RESERVED);
const isLoopback = blocked(['127.0.0.0/8', '::1/128']);
const isPrivate = blocked([
    '10.0.0.0/8',
    '100.64.0.0/10',
    '172.16.0.0/12',
    '192.168.0.0/16',
    'fc00::/7',
]);

/** Whether a hook of this harness may send to an address. */
export function mayReach(
    address: string,
    format: HookDef['format'],
    env: Surroundings['env'],
): boolean {
    if (isReserved(address)) return false;
    if (format === 'claude') return true;
    return isLoopback(address) ? allowsLocal(env) : !isPrivate(address);
}

/** Whether every list has a pattern for the address. */
export function isListed(url: URL, lists: string[][]): boolean {
    const host = url.hostname.replace(/\.$/, '');
    const text = `${url.protocol}//${host}${url.port && `:${url.port}`}${url.pathname}${url.search}`;
    // A password would show in place of the host.
    if (lists.length && (url.username || url.password)) return false;
    return lists.every((patterns) =>
        patterns.some((pattern) => {
            const lower = pattern.replace(
                /^([a-z][a-z0-9+.-]*:\/\/[^/]*)/i,
                (start) => start.toLowerCase(),
            );
            const wanted = new RegExp(
                `^${lower
                    .split('*')
                    .map((part) => part.replace(/[\\^$.+?()[\]{}|]/g, '\\$&'))
                    .join('.*')}$`,
                's',
            );
            return wanted.test(text) || wanted.test(text.replace(/\/$/, ''));
        }),
    );
}

/** Fills in the variables that a header may have. Any other becomes empty, as in both CLIs. */
const fillHeaders = (
    headers: unknown,
    value: (name: string) => string | undefined,
) =>
    Object.fromEntries(
        Object.entries((headers ?? {}) as Record<string, string>).map(
            ([name, text]) => [
                name,
                text.replace(
                    /\$\{(\w+)\}|\$(\w+)/g,
                    (_, braced?: string, plain?: string) =>
                        value(braced ?? plain ?? '') ?? '',
                ),
            ],
        ),
    );

/** Runs an `http` hook as its harness does, and reads its answer. */
export async function runHttp(
    owner: BridgedPlugin,
    hook: HookDef,
    input: object,
    { env, signal, timeoutMs }: Surroundings,
): Promise<Answer> {
    const { handler, format } = hook;
    const isClaude = format === 'claude';
    const { urls = [], variables = [] } = owner.httpLimits ?? {};
    const paths = isClaude ? {} : copilotPaths(owner);
    const allowed = (
        Array.isArray(handler.allowedEnvVars) ? handler.allowedEnvVars : []
    ).filter((name) => variables.every((list) => list.includes(String(name))));
    const isOwn = (name: string) => Object.hasOwn(paths, name);
    const headers = fillHeaders(handler.headers, (name) =>
        isOwn(name)
            ? paths[name]
            : allowed.includes(name)
              ? env[name]
              : undefined,
    );
    // Nothing else is filled in here: it would show in the logs of the server.
    const address = String(handler.url).replace(
        /\$\{(\w+)\}/g,
        (whole, name: string) => (isOwn(name) ? (paths[name] ?? '') : whole),
    );
    const timeout =
        timeoutMs === undefined
            ? undefined
            : AbortSignal.timeout(Math.min(timeoutMs, 2 ** 31 - 1));
    let reply: Reply;
    try {
        const url = new URL(address);
        if (!isListed(url, urls))
            throw new Error('the settings do not allow its address');
        reply = {
            code: 0,
            stdout: await send(url, headers, JSON.stringify(input), {
                signal: AbortSignal.any([
                    signal,
                    ...(timeout ? [timeout] : []),
                ]),
                mayReach: (ip) => mayReach(ip, format, env),
            }),
        };
    } catch (error) {
        const timedOut = timeout?.aborted === true;
        reply = {
            error: timedOut
                ? 'timed out'
                : error instanceof Error
                  ? error.message
                  : String(error),
            timedOut,
        };
    }
    if (signal.aborted) return {};
    const about = { label: labelOf(hook), key: owner.key };
    return isClaude
        ? claudeReply(hook, about, reply)
        : copilotAnswer(hook, about, reply);
}

interface Sending {
    signal: AbortSignal;
    mayReach: (address: string) => boolean;
}

/** Sends JSON and gives the answer's text. It follows no redirect: that could lead anywhere. */
async function send(
    url: URL,
    headers: Record<string, string>,
    body: string,
    { signal, mayReach }: Sending,
): Promise<string> {
    if (!/^https?:$/.test(url.protocol))
        throw new Error(`it cannot send to ${url.protocol}`);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const found = isIP(host)
        ? [{ address: host, family: isIP(host) }]
        : await lookup(host, { all: true });
    if (!found.length || !found.every(({ address }) => mayReach(address)))
        throw new Error('hooks may not reach its address');
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const request = (url.protocol === 'https:' ? https : http).request(
            url,
            {
                method: 'POST',
                headers: {
                    ...headers,
                    'content-type': 'application/json',
                    'content-length': Buffer.byteLength(body),
                },
                signal,
                agent: false,
                // The addresses that were checked, not what the name leads to by now.
                lookup: (_, options, done) => {
                    const [first] = found;
                    if (options.all) done(null, found);
                    else done(null, first?.address ?? '', first?.family);
                },
            },
            (response) => {
                const { statusCode = 0 } = response;
                const parts: Buffer[] = [];
                let size = 0;
                response.on('data', (part: Buffer) => {
                    size += part.length;
                    if (size > MAX_ANSWER)
                        request.destroy(new Error('its answer is too long'));
                    else parts.push(part);
                });
                response.on('error', reject);
                response.on('end', () => {
                    if (statusCode >= 200 && statusCode < 300)
                        resolve(Buffer.concat(parts).toString());
                    else reject(new Error(`HTTP ${statusCode}`));
                });
            },
        );
        request.on('error', reject);
        request.end(body);
    });
}
