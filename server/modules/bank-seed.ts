import { readFileSync } from 'node:fs';
import { isQuestionGroup, validateHomework, type LeafQuestion } from '../../lib.ts';
import type { SqlClient } from '../types.ts';

const STARTER_BANK_URL = new URL('../../content/bank/starter-bank.json', import.meta.url);

export interface StarterBankItem {
  id: string;
  topic: string;
  difficulty: number;
  question: LeafQuestion;
}

export interface SeedStarterBankOptions {
  ownerId?: string | null;
  force?: boolean;
  minExisting?: number;
}

export interface SeedStarterBankResult {
  seeded: boolean;
  inserted: number;
  existing: number;
  total: number;
}

let cachedStarterBank: StarterBankItem[] | null = null;

function validateStarterItem(entry: unknown, index: number): StarterBankItem {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`Starter bank item #${index + 1} must be an object`);
  }
  const rec = entry as Record<string, unknown>;
  const id = typeof rec.id === 'string' ? rec.id.trim() : '';
  if (!id || id.length > 80) {
    throw new Error(`Starter bank item #${index + 1} has invalid id`);
  }
  const topic = typeof rec.topic === 'string' ? rec.topic.trim().slice(0, 60) : '';
  if (!topic) {
    throw new Error(`Starter bank item ${id} is missing topic`);
  }
  const difficulty = Number(rec.difficulty ?? 2);
  if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 5) {
    throw new Error(`Starter bank item ${id} has invalid difficulty: ${String(rec.difficulty)}`);
  }
  if (!rec.question || typeof rec.question !== 'object' || Array.isArray(rec.question)) {
    throw new Error(`Starter bank item ${id} is missing question object`);
  }

  const rawQuestion = rec.question as Record<string, unknown>;
  if (isQuestionGroup(rawQuestion)) {
    throw new Error(`Starter bank item ${id} must be a leaf question, not a group`);
  }
  const question = {
    ...rawQuestion,
    id: typeof rawQuestion.id === 'string' && rawQuestion.id.trim() ? rawQuestion.id.trim() : id,
    topic,
  } as LeafQuestion;

  const err = validateHomework({ title: 'starter-bank', questions: [question] });
  if (err) {
    throw new Error(`Starter bank item ${id} failed validation: ${err}`);
  }

  return { id, topic, difficulty, question };
}

/**
 * Loads and validates all starter question bank entries from content/bank/starter-bank.json.
 */
export function loadStarterBank(): StarterBankItem[] {
  if (cachedStarterBank) return cachedStarterBank;
  const raw: unknown = JSON.parse(readFileSync(STARTER_BANK_URL, 'utf8'));
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('Starter bank JSON must be a non-empty array');
  }
  const seenIds = new Set<string>();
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
  sql: SqlClient,
  { ownerId = null, force = false, minExisting = 10 }: SeedStarterBankOptions = {},
): Promise<SeedStarterBankResult> {
  const items = loadStarterBank();
  const countRows = await sql<{ cnt: number | string }>`SELECT COUNT(*)::int AS cnt FROM question_bank`;
  const existing = Number(countRows[0]?.cnt || 0);

  if (!force && existing >= minExisting) {
    return { seeded: false, inserted: 0, existing, total: items.length };
  }

  let inserted = 0;
  for (const item of items) {
    const rows = await sql<{ id: string }>`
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
