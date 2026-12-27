import { createHash } from 'node:crypto';
import path from 'node:path';
import type { HookState } from './codex-config.ts';
import { contentHash } from './codex-content.ts';
import type { CodexHook } from './codex-hooks.ts';
import { versionInUse } from './codex-version.ts';
import { readText } from './files.ts';
import type { HookApproval, HookDef, SkippedComponent } from './types.ts';

const APPROVE = 'Approve it in Codex CLI, with /hooks';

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
        // The bridge writes no baseline, unlike Codex CLI. So a missing one approves nothing.
        const content = files ?? (approved && readText(baseline));
        const why =
            reason ??
            (enabled === false
                ? 'disabled in Codex CLI'
                : approved === undefined
                  ? `not approved. ${APPROVE}`
                  : !content
                    ? `it was approved by an older Codex CLI, which kept no hash of the plugin's files. ${APPROVE}`
                    : hash === undefined
                      ? 'the bridge cannot tell whether it is the approved one'
                      : undefined);
        if (why === undefined && approved !== undefined && content)
            hooks.push({
                ...hook,
                approval: {
                    key: own,
                    folder,
                    content,
                    isChanged: hash !== approved,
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

/** What Codex CLI says of a hook whose approval has ended. */
const ENDED = 'plugin contents changed; hook approval required';

/**
 * The folder to run an approved hook from: that of the version in use now, which can be another than at the
 * discovery. Undefined when the plugin is gone. It throws when the approval doesn't hold any more, or can't be
 * checked. Nothing may come between this and the start of the hook.
 */
export async function approvedRoot(
    { folder, content, isChanged }: HookApproval,
    signal?: AbortSignal,
): Promise<string | undefined> {
    const version = versionInUse(folder);
    if (version === undefined) return undefined;
    const root = path.join(folder, version);
    if (isChanged || (await contentHash(root, signal)) !== content)
        throw new Error(ENDED);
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
        return why === ENDED
            ? `the plugin has changed since you approved it, so it counts as a hook that fails. ${APPROVE.replace('it', 'it again')}`
            : `it counts as a hook that fails: ${why}`;
    }
}
