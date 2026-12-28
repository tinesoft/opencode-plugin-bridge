import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        include: ['test/**/*.test.ts'],
        // Many tests start programs, which takes seconds on a busy Windows.
        testTimeout: 30_000,
        hookTimeout: 30_000,
    },
});
