import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

// Compares the bridge with the real Claude Code over many settings. Each test starts a session.
export default defineConfig({
    test: {
        include: ['e2e/**/*.compare.ts'],
        // A session with thousands of hooks takes minutes on the few cores of CI.
        testTimeout: 600_000,
        hookTimeout: 180_000,
        maxConcurrency: Math.min(8, availableParallelism()),
    },
});
