/** The longest time that Node can wait. A longer one would count as none. */
const MAX_MS = 2 ** 31 - 1;

export const waitable = (ms: number) => Math.min(ms, MAX_MS);

/** Aborts after a time, if there is one. */
export const timeoutSignal = (
    ms: number | undefined,
): AbortSignal | undefined =>
    ms === undefined ? undefined : AbortSignal.timeout(waitable(ms));

/** Fails once a signal aborts. */
export const aborted = (signal: AbortSignal) =>
    new Promise<never>((_, reject) => {
        const end = () => reject(new Error('timed out'));
        if (signal.aborted) end();
        else signal.addEventListener('abort', end, { once: true });
    });
