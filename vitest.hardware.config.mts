import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

/** Opt-in tests that talk to a real controller: `ROBOT_PORT=COM5 npm run test:hardware`. */
export default defineConfig({
  resolve: { alias: { '@shared': resolve(import.meta.dirname, 'src/shared') } },
  test: {
    include: ['tests/hardware/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30000,
    fileParallelism: false
  }
});
