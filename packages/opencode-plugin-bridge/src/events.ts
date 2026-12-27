import { setTimeout } from 'node:timers/promises';
import type { Plugin } from '@opencode/plugin';

type Subscribe = Plugin.Context['event']['subscribe'];
type Options = NonNullable<Parameters<Subscribe>[0]>;
type Type = NonNullable<Options['types']>[number];

const RETRY_MS = 1000;

/** Follows events of opencode until `signal` aborts, also after their stream has failed or ended. */
export async function followEvents(
    ctx: Plugin.Context,
    types: readonly Type[],
    signal: AbortSignal,
    /** The next event waits until this has settled. */
    onEvent: (event: { type: string; data?: unknown }) => unknown,
    onError: (error: unknown) => void,
): Promise<void> {
    while (!signal.aborted) {
        try {
            for await (const event of ctx.event.subscribe({ types, signal }))
                if ((types as readonly string[]).includes(event.type))
                    await onEvent(event);
        } catch (error) {
            if (!signal.aborted) onError(error);
        }
        await setTimeout(RETRY_MS, undefined, { signal, ref: false }).catch(
            () => undefined,
        );
    }
}
