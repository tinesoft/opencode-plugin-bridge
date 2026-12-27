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

/** A time limit that can stand still. */
export class Countdown {
    private readonly controller = new AbortController();
    readonly signal: AbortSignal = this.controller.signal;
    private startedAt = 0;
    private timer?: NodeJS.Timeout;

    private left: number | undefined;

    constructor(ms: number | undefined) {
        this.left = ms;
        this.start();
    }

    private start(): void {
        if (this.left === undefined) return;
        this.startedAt = Date.now();
        this.timer = setTimeout(
            () => this.controller.abort(),
            waitable(this.left),
        );
        this.timer.unref();
    }

    stop(): void {
        clearTimeout(this.timer);
    }

    /** Does something that doesn't count. */
    async without<Value>(run: () => Promise<Value>): Promise<Value> {
        this.stop();
        if (this.left !== undefined)
            this.left = Math.max(1, this.left - (Date.now() - this.startedAt));
        try {
            return await run();
        } finally {
            if (!this.signal.aborted) this.start();
        }
    }
}
