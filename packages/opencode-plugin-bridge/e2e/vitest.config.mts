import { defineConfig } from 'vitest/config';

// Drives the real opencode, Claude Code and Copilot CLIs, so it is slow and runs one file at a time.
export default defineConfig({
    test: {
        include: ['e2e/**/*.e2e.ts'],
        testTimeout: 60_000,
        hookTimeout: 180_000,
        fileParallelism: false,
    },
});
