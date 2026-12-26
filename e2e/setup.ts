import path from 'node:path';
import type { FullConfig } from '@playwright/test';
import react from '@vitejs/plugin-react';
import { createServer } from 'vite';
import { jsxgraphInterpreter } from '../dev/jsxgraph-interpreter.ts';
import { applyIsolatedTestEnvironment, removeTempDir } from '../tests/helpers/env.ts';
import { createTestContentFixtures } from '../tests/helpers/fixtures.ts';

// Run once, not when Playwright reloads the config in each worker. No user .env or shared DB.
export default async function setup(config: FullConfig) {
  const baseURL = new URL(config.projects[0].use.baseURL!);
  const { rootDir, uploadDir } = applyIsolatedTestEnvironment();
  const fixtures = createTestContentFixtures('anymath-e2e-content-');
  Object.assign(process.env, {
    NODE_ENV: 'development',
    APP_URL: baseURL.origin,
    ANYMATH_E2E_BASE_URL: baseURL.origin,
    ANYMATH_DEV_DIR: rootDir,
    UPLOAD_DIR: uploadDir,
    CONTENT_DIR: fixtures.rootDir,
    NOTES_DIR: fixtures.notesDir,
    STARTER_BANK_PATH: fixtures.starterBankPath,
    INITIAL_HOMEWORK_PATH: fixtures.initialHomeworkPath,
    TEXTBOOKS_PATH: fixtures.textbooksPath,
    DEV_EXTERNAL_DELIVERY: '0',
  });
  const { devApiPlugin } = await import('../dev/dev-api.ts');
  const server = await createServer({
    configFile: false,
    envDir: false,
    cacheDir: path.join(rootDir, 'vite-cache'),
    plugins: [react(), jsxgraphInterpreter(), devApiPlugin(process.env)],
    server: { host: baseURL.hostname, port: Number(baseURL.port), strictPort: true },
  });
  const teardown = async () => {
    await server.close();
    fixtures.cleanup();
    removeTempDir(rootDir);
  };
  try {
    await server.listen();
    const response = await fetch(new URL('/api/health', baseURL));
    if (!response.ok || !(await response.json()).ok) throw new Error('E2E server is not ready');
    return teardown;
  } catch (error) {
    await teardown();
    throw error;
  }
}
