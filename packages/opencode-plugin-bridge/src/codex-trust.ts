import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';
import type { HookState } from './codex-config.ts';
import { contentHash } from './codex-content.ts';
import type { CodexHook } from './codex-hooks.ts';
import { versionInUse } from './codex-version.ts';
import { aborted } from './time.ts';
import type { HookApproval, HookDef, SkippedComponent } from './types.ts';

/** What Codex CLI says of a hook whose approval has ended. */
const ENDED = 'plugin contents changed; hook approval required';
const APPROVE = 'Approve it in Codex CLI, with /hooks';
const UNREADABLE = "Codex CLI's record of the approval cannot be read";

/**
 * Sorts the hooks of a plugin by what the user said of them in Codex CLI. One that was approved and has
 * changed since stays among the hooks: it doesn't run, but counts as one that fails (docs/adr/0009).
 */
export function settleHooks(
    declared: CodexHook[],
    {
        key,
        folder,
        states,
        baseline,
    }: {
        /** The plugin's. */
        key: string;
        folder: string;
        /** The user's, by the key of a hook. */
        states: Map<string, HookState>;
        /** The file of an approval by an older Codex CLI. */
        baseline: string;
    },
): { hooks: HookDef[]; skippedHooks: SkippedComponent[] } {
    const hooks: HookDef[] = [];
    const skipped = new Map<string, SkippedComponent>();
    for (const { place, hook, hash, reason } of declared) {
        const own = `${key}:${place}`;
        const {
            enabled,
            trusted_hash: approved,
            trusted_content_hash: files,
        } = states.get(own) ?? {};
        const isKnown = hash !== undefined && approved !== undefined;
        const isChanged = isKnown && hash !== approved;
        const old = isKnown && !isChanged ? readBaseline(baseline) : undefined;
        // The bridge writes no baseline, unlike Codex CLI. So a missing one approves nothing.
        const content = files ?? old ?? undefined;
        const failure = isChanged
            ? ENDED
            : old === null
              ? `${UNREADABLE}: ${baseline}`
              : undefined;
        const why =
            reason ??
            (enabled === false
                ? 'disabled in Codex CLI'
                : approved === undefined
                  ? `not approved. ${APPROVE}`
                  : hash === undefined
                    ? 'the bridge cannot tell whether it is the approved one'
                    : failure === undefined && content === undefined
                      ? `it was approved by an older Codex CLI, which kept no hash of the plugin's files. ${APPROVE}`
                      : undefined);
        if (why === undefined)
            hooks.push({
                ...hook,
                approval: {
                    key: own,
                    folder,
                    content: content ?? '',
                    ...(failure === undefined ? {} : { failure }),
                },
            });
        else {
            const id =
                hook.type === 'command'
                    ? hook.event
                    : `${hook.event} (${hook.type})`;
            skipped.set(`${id} ${why}`, { id, reason: why ?? '' });
        }
    }
    return { hooks, skippedHooks: [...skipped.values()] };
}

/** Where Codex CLI keeps the hash of a plugin's files for approvals that have none. */
export function baselineOf(config: string, key: string): string {
    const hash = createHash('sha256');
    for (const part of [config, key]) {
        const bytes = Buffer.from(part);
        const length = Buffer.alloc(8);
        length.writeBigUInt64LE(BigInt(bytes.length));
        hash.update(length).update(bytes);
    }
    return path.join(path.dirname(config), '.hook-trust', hash.digest('hex'));
}

/** Far more than any hash. Codex CLI takes any text, as long as it is one. */
const MAX_BASELINE = 1024 * 1024;

/**
 * What a baseline says. Undefined when there is none, and `null` when it can't be read. Then Codex CLI has the hook
 * fail, whatever else it knows of the approval.
 */
function readBaseline(file: string): string | null | undefined {
    try {
        lstatSync(file);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
            return undefined;
        return null;
    }
    try {
        const { size } = statSync(file);
        // Only a plain file ends for sure.
        if (!statSync(file).isFile() || size > MAX_BASELINE) return null;
        return new TextDecoder('utf-8', {
            fatal: true,
            ignoreBOM: true,
        }).decode(readFileSync(file));
    } catch {
        return null;
    }
}

/** The checks that are about to begin, by folder. */
const starting = new Map<
    string,
    { signals: (AbortSignal | undefined)[]; result: Promise<string> }
>();

/**
 * The hash of a plugin's files, read once for all hooks that ask in the same turn. No file is read before the last
 * of them has asked, so what a hook gets is never older than its own check would be. Several at once would take
 * longer, each from its first file to its end.
 */
async function hashNow(root: string, signal?: AbortSignal): Promise<string> {
    let check = starting.get(root);
    if (!check) {
        const signals: (AbortSignal | undefined)[] = [];
        const throwIfAborted = () => {
            // It goes on for as long as one of them waits.
            if (signals.every((item) => item?.aborted))
                throw new Error('no hook waits for the check any more');
        };
        const result = turn().then(() => {
            starting.delete(root);
            return contentHash(root, { throwIfAborted });
        });
        check = { signals, result };
        starting.set(root, check);
    }
    check.signals.push(signal);
    return signal
        ? Promise.race([check.result, aborted(signal)])
        : check.result;
}

/**
 * The folder to run an approved hook from: that of the version in use now, which can be another than at the
 * discovery. Undefined when the plugin is gone. It throws when the approval doesn't hold any more, or can't be
 * checked. Nothing may come between this and the start of the hook.
 */
export async function approvedRoot(
    { folder, content, failure }: HookApproval,
    signal?: AbortSignal,
): Promise<string | undefined> {
    const version = versionInUse(folder);
    if (version === undefined) return undefined;
    const root = path.join(folder, version);
    if (failure !== undefined) throw new Error(failure);
    if ((await hashNow(root, signal)) !== content) throw new Error(ENDED);
    return root;
}

/**
 * Why an approved hook counts as one that fails, as things are now. Undefined when it runs. One of a plugin that
 * is gone has no reason either: it is just not there.
 */
export async function failingBecause({
    approval,
}: HookDef): Promise<string | undefined> {
    if (!approval) return undefined;
    try {
        await approvedRoot(approval);
        return undefined;
    } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        if (why !== ENDED) return `it counts as a hook that fails: ${why}`;
        const cause =
            approval.failure === undefined && !approval.content
                ? "Codex CLI's record of the approval holds no hash of the plugin's files"
                : 'the plugin has changed since you approved it';
        return `${cause}, so it counts as a hook that fails. ${APPROVE.replace('it', 'it again')}`;
    }
}
