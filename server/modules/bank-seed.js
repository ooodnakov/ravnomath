import { readFileSync } from 'node:fs';
import { validateHomework } from '../../lib.js';

const STARTER_BANK_URL = new URL('../../content/bank/starter-bank.json', import.meta.url);

let cachedStarterBank = null;

function validateStarterItem(entry, index) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`Starter bank item #${index + 1} must be an object`);
  }
  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  if (!id || id.length > 80) {
    throw new Error(`Starter bank item #${index + 1} has invalid id`);
  }
  const topic = typeof entry.topic === 'string' ? entry.topic.trim().slice(0, 60) : '';
  if (!topic) {
    throw new Error(`Starter bank item ${id} is missing topic`);
  }
  const difficulty = Number(entry.difficulty ?? 2);
  if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 5) {
    throw new Error(`Starter bank item ${id} has invalid difficulty: ${entry.difficulty}`);
  }
  if (!entry.question || typeof entry.question !== 'object' || Array.isArray(entry.question)) {
    throw new Error(`Starter bank item ${id} is missing question object`);
  }

  const question = {
    ...entry.question,
    id: typeof entry.question.id === 'string' && entry.question.id.trim() ? entry.question.id.trim() : id,
    topic,
  };

  const err = validateHomework({ title: 'starter-bank', questions: [question] });
  if (err) {
    throw new Error(`Starter bank item ${id} failed validation: ${err}`);
  }

  return { id, topic, difficulty, question };
}

/**
 * Loads and validates all starter question bank entries from content/bank/starter-bank.json.
 */
export function loadStarterBank() {
  if (cachedStarterBank) return cachedStarterBank;
  const raw = JSON.parse(readFileSync(STARTER_BANK_URL, 'utf8'));
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('Starter bank JSON must be a non-empty array');
  }
  const seenIds = new Set();
  const validated = raw.map((entry, idx) => {
    const item = validateStarterItem(entry, idx);
    if (seenIds.has(item.id)) {
      throw new Error(`Duplicate starter bank id: ${item.id}`);
    }
    seenIds.add(item.id);
    return item;
  });
  cachedStarterBank = validated;
  return validated;
}

/**
 * Idempotently seeds starter questions into `question_bank` if fewer than `minExisting`
 * rows currently exist (or when `force` is true). Uses deterministic IDs + ON CONFLICT DO NOTHING.
 */
export async function seedStarterBankIfEmpty(
  sql,
  { ownerId = null, force = false, minExisting = 10 } = {},
) {
  const items = loadStarterBank();
  const countRows = await sql`SELECT COUNT(*)::int AS cnt FROM question_bank`;
  const existing = Number(countRows[0]?.cnt || 0);

  if (!force && existing >= minExisting) {
    return { seeded: false, inserted: 0, existing, total: items.length };
  }

  let inserted = 0;
  for (const item of items) {
    const rows = await sql`
      INSERT INTO question_bank (id, topic, difficulty, question, created_by)
      VALUES (
        ${item.id},
        ${item.topic},
        ${item.difficulty},
        ${JSON.stringify(item.question)}::jsonb,
        ${ownerId}
      )
      ON CONFLICT (id) DO NOTHING
      RETURNING id
    `;
    if (rows.length) inserted += 1;
  }

  return { seeded: true, inserted, existing, total: items.length };
}
