#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../server/shared/storage.ts';

function loadEnv(): void {
  for (const file of ['.env.local', '.env']) {
    let raw: string;
    try {
      raw = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of raw.split(/\r?\n/)) {
      const match = /^([A-Za-z0-9_]+)=(.*)$/.exec(line.trim());
      if (!match) continue;
      let value = match[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (!(match[1] in process.env)) process.env[match[1]] = value;
    }
  }
}

loadEnv();

const storage = createStorage();
console.log(`Storage driver: ${storage.driver}${storage.engine ? ` (${storage.engine})` : ''}`);
if (storage.driver === 's3') {
  console.log(`Endpoint: ${storage.endpoint}, bucket: ${storage.bucket}${storage.prefix ? `, prefix: ${storage.prefix}` : ''}`);
} else {
  console.log(`Local directory: ${storage.rootDir}`);
}

const health = await storage.checkHealth();
console.log('Health:', JSON.stringify(health));
if (!health.ok) {
  console.error('Storage health check failed.');
  process.exit(1);
}

const key = `_smoke/${randomUUID()}.txt`;
const payload = Buffer.from(`anymath-s3-smoke-${Date.now()}`, 'utf8');

await storage.put(key, payload, { contentType: 'text/plain; charset=utf-8' });
const existsBefore = await storage.exists(key);
if (!existsBefore) throw new Error('exists() returned false after put()');

const loaded = await storage.get(key);
if (!loaded || !loaded.buffer.equals(payload)) {
  throw new Error('get() payload mismatch after put()');
}

const deleted = await storage.delete(key);
if (!deleted) throw new Error('delete() returned false');

const existsAfter = await storage.exists(key);
if (existsAfter) throw new Error('exists() still true after delete()');

console.log(`Smoke check passed (put -> exists -> get -> delete on ${key}).`);
