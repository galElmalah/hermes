import path from 'node:path';
import { defineConfig } from 'vitest/config';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, 'migrations'));
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: '../../wrangler.jsonc' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            DEMO_MODE: '1',
            SESSION_SECRET: 'test-session-secret',
            ENCRYPTION_KEY: 'test-encryption-key',
          },
        },
      }),
    ],
    // `@/…` = the SPA's src (tsconfig.app.json paths), for *.web.test.ts that import UI modules
    resolve: { alias: { '@': path.join(import.meta.dirname, 'src') } },
    test: {
      include: ['test/**/*.test.ts'],
      setupFiles: ['./test/apply-migrations.ts'],
    },
  };
});
