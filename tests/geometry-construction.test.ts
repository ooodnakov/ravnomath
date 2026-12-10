import { test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createMigratedTestDb } from './helpers/db.ts';
import { syncRepoNotes } from '../server/notes-sync.ts';
import assert from 'node:assert/strict';
import { parseGeometryBlock } from '../src/math/geometry.ts';
import { parseInteractiveBlock } from '../src/math/interactive.ts';
import { renderMarkdownToTelegramHtml } from '../server/modules/telegram/markdown.ts';
import { parseMarkdown } from '../src/math/markdown.ts';
import { validateInteractiveBlock } from '../scripts/lessons/interactive-schema.ts';

test('geometry construction: accepts the supported schema and optional prose', () => {
  const minimal = parseGeometryBlock('{"construction":"triangle-altitudes"}');
  assert.equal(minimal.ok, true);
  if (minimal.ok) assert.equal(minimal.value.construction, 'triangle-altitudes');

  const full = parseGeometryBlock(JSON.stringify({
    construction: 'triangle-altitudes',
    title: 'Высоты треугольника',
    prompt: 'Переместите вершину',
  }));
  assert.equal(full.ok, true);
  if (full.ok) {
    assert.equal(full.value.title, 'Высоты треугольника');
    assert.equal(full.value.prompt, 'Переместите вершину');
  }
});

test('geometry construction: rejects malformed, unsupported and unsafe descriptions', () => {
  const invalid = [
    '', '{bad json', 'null', '[]', '42',
    '{}', '{"construction":"other"}', '{"construction":42}',
    '{"construction":"triangle-altitudes","extra":true}',
    '{"construction":"triangle-altitudes","title":"  "}',
    '{"construction":"triangle-altitudes","prompt":null}',
    JSON.stringify({ construction: 'triangle-altitudes', title: 'x'.repeat(121) }),
    JSON.stringify({ construction: 'triangle-altitudes', prompt: 'x'.repeat(501) }),
    JSON.stringify({ construction: 'triangle-altitudes', title: 'bad' + String.fromCharCode(1) }),
    '{"construction":"triangle-altitudes","__proto__":{"polluted":true}}',
  ];
  for (const source of invalid) {
    const result = parseGeometryBlock(source);
    assert.equal(result.ok, false, `accepted ${source}`);
    if (!result.ok) assert.ok(result.error.length > 0);
  }
});

test('geometry construction: runtime and authoring CLI support all lesson models', () => {
  for (const construction of [
    'triangle-altitudes',
    'pythagorean-squares',
    'similar-triangles',
    'inscribed-angle',
  ]) {
    const source = JSON.stringify({ construction, prompt: 'Сделайте наблюдение' });
    const runtime = parseInteractiveBlock('geometry-interactive', source);
    assert.ok(runtime.ok && runtime.kind === 'geometry-interactive');
    assert.equal(runtime.construction, construction);
    assert.deepEqual(validateInteractiveBlock('geometry-interactive', source).proseStrings, ['Сделайте наблюдение']);
  }
});

test('geometry construction: legacy geometry diagrams still parse as diagrams', () => {
  const blocks = parseMarkdown('```geometry\npoint: A 0 0\npoint: B 1 1\nsegment: A B\n```');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'diagram');
});

test('geometry construction: interactive fence reaches its runtime parser', () => {
  const source = '{"construction":"triangle-altitudes","title":"Высоты"}';
  const blocks = parseMarkdown(`\`\`\`geometry-interactive\n${source}\n\`\`\``);
  assert.equal(blocks.length, 1);
  const block = blocks[0];
  assert.equal(block.type, 'interactive');
  if (block.type !== 'interactive') return;
  assert.equal(block.kind, 'geometry-interactive');
  const result = parseInteractiveBlock(block.kind, block.source);
  assert.equal(result.ok, true);
  if (result.ok && result.kind === 'geometry-interactive') {
    assert.equal(result.construction, 'triangle-altitudes');
    assert.equal(result.title, 'Высоты');
  }
});

test('geometry construction: Telegram displays prose and a link without raw JSON', () => {
  const source = JSON.stringify({ construction: 'triangle-altitudes', title: 'Высоты', prompt: 'Переместите вершину' });
  const html = renderMarkdownToTelegramHtml(`\`\`\`geometry-interactive\n${source}\n\`\`\``, {
    diagramLink: 'https://example.com/notes/triangle',
  });
  assert.ok(html.includes('Высоты'));
  assert.ok(html.includes('Переместите вершину'));
  assert.ok(html.includes('https://example.com/notes/triangle'));
  assert.ok(html.includes('открыть на сайте'));
  assert.ok(!html.includes('triangle-altitudes'));
});

test('bundled geometry lesson sync is opt-in, idempotent and yields to external content', async () => {
  const { db, sql } = await createMigratedTestDb();
  const notesDir = mkdtempSync(path.join(tmpdir(), 'anymath-geometry-notes-'));
  try {
    const omitted = await syncRepoNotes({ sql, notesDir });
    assert.equal(omitted.scanned, 0);
    const first = await syncRepoNotes({ sql, notesDir, includeBundledNotes: true });
    assert.equal(first.inserted, 1);
    const rows = await sql<{ id: string; title: string }>`SELECT id, title FROM notes WHERE id = 'repo:examples/triangle-altitudes'`;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].title, 'Высоты треугольника и ортоцентр');
    const second = await syncRepoNotes({ sql, notesDir, includeBundledNotes: true });
    assert.equal(second.inserted, 0);
    assert.equal(second.updated, 0);

    const bundled = readFileSync(path.join(process.cwd(), 'server/lessons/triangle-altitudes.md'), 'utf8');
    writeFileSync(path.join(notesDir, 'external.md'), bundled.replace('title: Высоты треугольника и ортоцентр', 'title: Внешний урок'));
    await syncRepoNotes({ sql, notesDir, includeBundledNotes: true });
    const external = await sql<{ title: string }>`SELECT title FROM notes WHERE id = 'repo:examples/triangle-altitudes'`;
    assert.equal(external[0].title, 'Внешний урок');
    const repeated = await syncRepoNotes({ sql, notesDir, includeBundledNotes: true });
    assert.equal(repeated.updated, 0);
  } finally {
    await db.close();
    rmSync(notesDir, { recursive: true, force: true });
  }
});
