/**
 * The limit, in milliseconds, for what must not take ages. It takes less than 100 now, and took 8,000 or more before it
 * was mended. As a busy runner can be ten times slower, the limit is far from both.
 */
export const GOOD_TIME = 5_000;
