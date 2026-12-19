import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { isQuestionGroup, validateHomework, type HomeworkQuestion } from '../../lib.ts';
import { TEXTBOOK_ID_RE } from '../../shared/contracts/textbooks.ts';
import { resolveStarterBankPath } from '../shared/content-paths.ts';
import type { SqlClient } from '../types.ts';

export interface StarterBankItem {
  id: string;
  topic: string;
  difficulty: number;
  grade?: number | null;
  subject?: string;
  tags?: string[];
  source?: string;
  fingerprint?: string | null;
  verified?: boolean;
  textbookId?: string | null;
  sectionRef?: string | null;
  exerciseNumber?: string | null;
  question: HomeworkQuestion;
}

export interface SeedStarterBankOptions {
  ownerId?: string | null;
  force?: boolean;
  minExisting?: number;
  bankPath?: string;
}

export interface SeedStarterBankResult {
  seeded: boolean;
  inserted: number;
  existing: number;
  total: number;
}

interface StarterBankCacheEntry {
  mtimeMs: number;
  size: number;
  items: StarterBankItem[];
}

const starterBankCache = new Map<string, StarterBankCacheEntry>();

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

  let grade: number | null = null;
  if (rec.grade !== undefined && rec.grade !== null && rec.grade !== '') {
    const parsedGrade = Number(rec.grade);
    if (!Number.isInteger(parsedGrade) || parsedGrade < 5 || parsedGrade > 11) {
      throw new Error(`Starter bank item ${id} has invalid grade: ${String(rec.grade)}`);
    }
    grade = parsedGrade;
  }

  let subject = '';
  if (rec.subject !== undefined) {
    if (typeof rec.subject !== 'string' || rec.subject.trim().length > 80) {
      throw new Error(`Starter bank item ${id} has invalid subject`);
    }
    subject = rec.subject.trim();
  }

  let tags: string[] = [];
  if (rec.tags !== undefined) {
    if (!Array.isArray(rec.tags)) {
      throw new Error(`Starter bank item ${id} tags must be an array`);
    }
    const seen = new Set<string>();
    const cleanTags: string[] = [];
    for (const rawTag of rec.tags) {
      if (typeof rawTag !== 'string' || rawTag.trim().length > 40) {
        throw new Error(`Starter bank item ${id} has invalid tag`);
      }
      const trimmed = rawTag.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        cleanTags.push(trimmed);
      }
    }
    if (cleanTags.length > 20) {
      throw new Error(`Starter bank item ${id} exceeds max 20 tags`);
    }
    tags = cleanTags;
  }

  let source = '';
  if (rec.source !== undefined) {
    if (typeof rec.source !== 'string' || rec.source.trim().length > 60) {
      throw new Error(`Starter bank item ${id} has invalid source`);
    }
    source = rec.source.trim();
  }

  let fingerprint: string | null = null;
  if (rec.fingerprint !== undefined && rec.fingerprint !== null) {
    if (typeof rec.fingerprint !== 'string' || rec.fingerprint.trim().length > 80) {
      throw new Error(`Starter bank item ${id} has invalid fingerprint`);
    }
    const trimmedFp = rec.fingerprint.trim();
    fingerprint = trimmedFp ? trimmedFp : null;
  }

  const verified = Boolean(rec.verified);

  let textbookId: string | null = null;
  if (rec.textbookId !== undefined && rec.textbookId !== null) {
    if (typeof rec.textbookId !== 'string') {
      throw new Error(`Starter bank item ${id} has invalid textbookId`);
    }
    const trimmedTb = rec.textbookId.trim().toLowerCase();
    if (trimmedTb) {
      if (!TEXTBOOK_ID_RE.test(trimmedTb)) {
        throw new Error(`Starter bank item ${id} has invalid textbookId: ${trimmedTb}`);
      }
      textbookId = trimmedTb;
    }
  }

  let sectionRef: string | null = null;
  if (rec.sectionRef !== undefined && rec.sectionRef !== null) {
    if (typeof rec.sectionRef !== 'string' || rec.sectionRef.trim().length > 200) {
      throw new Error(`Starter bank item ${id} has invalid sectionRef`);
    }
    const trimmedSec = rec.sectionRef.trim();
    sectionRef = trimmedSec ? trimmedSec : null;
  }

  let exerciseNumber: string | null = null;
  if (rec.exerciseNumber !== undefined && rec.exerciseNumber !== null) {
    if (typeof rec.exerciseNumber !== 'string' || rec.exerciseNumber.trim().length > 60) {
      throw new Error(`Starter bank item ${id} has invalid exerciseNumber`);
    }
    const trimmedEx = rec.exerciseNumber.trim();
    exerciseNumber = trimmedEx ? trimmedEx : null;
  }

  const rawQuestion = rec.question as Record<string, unknown>;
  const qId = typeof rawQuestion.id === 'string' && rawQuestion.id.trim() ? rawQuestion.id.trim() : id;

  let question: HomeworkQuestion;
  if (isQuestionGroup(rawQuestion)) {
    const rawSubs = Array.isArray(rawQuestion.subquestions) ? rawQuestion.subquestions : [];
    const normalizedSubs = rawSubs.map((sub, subIdx) => {
      if (!sub || typeof sub !== 'object' || Array.isArray(sub)) return sub;
      const subRec = sub as unknown as Record<string, unknown>;
      return {
        ...subRec,
        id:
          typeof subRec.id === 'string' && subRec.id.trim()
            ? subRec.id.trim()
            : `${qId}-${subIdx + 1}`,
      };
    });
    question = {
      ...rawQuestion,
      id: qId,
      type: 'group',
      topic,
      subquestions: normalizedSubs,
    } as HomeworkQuestion;
  } else {
    question = {
      ...rawQuestion,
      id: qId,
      topic,
    } as HomeworkQuestion;
  }

  const err = validateHomework({ title: 'starter-bank', questions: [question] });
  if (err) {
    throw new Error(`Starter bank item ${id} failed validation: ${err}`);
  }

  return {
    id,
    topic,
    difficulty,
    ...(grade !== null ? { grade } : {}),
    ...(subject ? { subject } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    ...(source ? { source } : {}),
    ...(fingerprint ? { fingerprint } : {}),
    ...(verified ? { verified } : {}),
    ...(textbookId ? { textbookId } : {}),
    ...(sectionRef ? { sectionRef } : {}),
    ...(exerciseNumber ? { exerciseNumber } : {}),
    question,
  };
}

/**
 * Loads and validates all starter question bank entries from `bankPath`
 * (defaults to `STARTER_BANK_PATH` or `<CONTENT_DIR>/bank/starter-bank.json`).
 * Returns an empty array when the external file is not mounted.
 */
export function loadStarterBank(bankPath = resolveStarterBankPath()): StarterBankItem[] {
  const resolved = path.resolve(bankPath);
  if (!existsSync(resolved)) return [];

  const stat = statSync(resolved);
  const cached = starterBankCache.get(resolved);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.items;
  }

  const raw: unknown = JSON.parse(readFileSync(resolved, 'utf8'));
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
  starterBankCache.set(resolved, { mtimeMs: stat.mtimeMs, size: stat.size, items: validated });
  return validated;
}

/**
 * Idempotently seeds starter questions into `question_bank` if fewer than `minExisting`
 * rows currently exist (or when `force` is true). Uses deterministic IDs + ON CONFLICT DO NOTHING.
 */
export async function seedStarterBankIfEmpty(
  sql: SqlClient,
  { ownerId = null, force = false, minExisting = 10, bankPath }: SeedStarterBankOptions = {},
): Promise<SeedStarterBankResult> {
  const items = loadStarterBank(bankPath);
  const countRows = await sql<{ cnt: number | string }>`SELECT COUNT(*)::int AS cnt FROM question_bank`;
  const existing = Number(countRows[0]?.cnt || 0);

  if (items.length === 0 || (!force && existing >= minExisting)) {
    return { seeded: false, inserted: 0, existing, total: items.length };
  }

  let inserted = 0;
  for (const item of items) {
    const rows = await sql<{ id: string }>`
      INSERT INTO question_bank (
        id, topic, difficulty, grade, subject, tags, source, fingerprint, verified, textbook_id, section_ref, exercise_number, question, created_by
      )
      VALUES (
        ${item.id},
        ${item.topic},
        ${item.difficulty},
        ${item.grade ?? null},
        ${item.subject ?? ''},
        ${JSON.stringify(item.tags ?? [])}::jsonb,
        ${item.source ?? ''},
        ${item.fingerprint || null},
        ${Boolean(item.verified)},
        ${item.textbookId || null},
        ${item.sectionRef || null},
        ${item.exerciseNumber || null},
        ${JSON.stringify(item.question)}::jsonb,
        ${ownerId}
      )
      ON CONFLICT DO NOTHING
      RETURNING id
    `;
    if (rows.length) inserted += 1;
  }

  return { seeded: true, inserted, existing, total: items.length };
}
