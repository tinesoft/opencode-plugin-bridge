import { defineConfig } from 'vitest/config';

// Compares the bridge with the real Claude Code over many settings. Each test starts a session.
export default defineConfig({
    test: {
        include: ['e2e/**/*.compare.ts'],
        testTimeout: 60_000,
        hookTimeout: 180_000,
        maxConcurrency: 8,
    },
});
