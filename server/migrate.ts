import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunMigrationsOptions, RunMigrationsResult, SqlClient } from './types.ts';

export interface AppliedMigrationRow {
  version: string;
  applied_at: string | Date;
}

const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL('./migrations', import.meta.url));

/**
 * Splits a SQL script into individual statements, ignoring semicolons inside
 * single-quoted strings, dollar-quoted blocks, line comments, and block comments.
 */
export function splitSqlStatements(sqlText: string): string[] {
  const statements: string[] = [];
  let current = '';
  let i = 0;
  const len = sqlText.length;

  while (i < len) {
    const ch = sqlText[i];
    const next = sqlText[i + 1];

    // Single-line comment
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < len && sqlText[i] !== '\n') i += 1;
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(sqlText[i] === '*' && sqlText[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }

    // Single-quoted string
    if (ch === "'") {
      current += ch;
      i += 1;
      while (i < len) {
        current += sqlText[i];
        if (sqlText[i] === "'") {
          if (sqlText[i + 1] === "'") {
            current += sqlText[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Double-quoted identifier
    if (ch === '"') {
      current += ch;
      i += 1;
      while (i < len) {
        current += sqlText[i];
        if (sqlText[i] === '"') {
          if (sqlText[i + 1] === '"') {
            current += sqlText[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Dollar-quoted string ($tag$...$tag$)
    if (ch === '$') {
      const rest = sqlText.slice(i);
      const tagMatch = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(rest);
      if (tagMatch) {
        const tag = tagMatch[0];
        const closeIdx = sqlText.indexOf(tag, i + tag.length);
        if (closeIdx !== -1) {
          current += sqlText.slice(i, closeIdx + tag.length);
          i = closeIdx + tag.length;
          continue;
        }
      }
    }

    if (ch === ';') {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = '';
      i += 1;
      continue;
    }

    current += ch;
    i += 1;
  }

  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

async function execRaw(sql: SqlClient, statement: string): Promise<unknown> {
  if (typeof sql.query === 'function') {
    return sql.query(statement, []);
  }
  const strings = Object.assign([statement], { raw: [statement] }) as unknown as TemplateStringsArray;
  return sql(strings);
}

export async function getAppliedMigrations(sql: SqlClient): Promise<AppliedMigrationRow[]> {
  await sql`CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
  const rows = await sql<AppliedMigrationRow>`SELECT version, applied_at FROM schema_migrations ORDER BY version ASC`;
  return rows;
}

/**
 * Runs all unapplied `.sql` migrations in `migrationsDir` in lexicographic order.
 * Compatible with both `pg` Pool (`createSql`) and `PGlite` (`createPgliteSql` or raw tagged template).
 */
export async function runMigrations(
  sql: SqlClient,
  { migrationsDir = DEFAULT_MIGRATIONS_DIR, logger = null }: RunMigrationsOptions = {},
): Promise<RunMigrationsResult> {
  await sql`CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
  const appliedRows = await sql<{ version: string }>`SELECT version FROM schema_migrations`;
  const applied = new Set(appliedRows.map((row) => row.version));

  const files = readdirSync(migrationsDir)
    .filter((file) => /^\d+_.*\.sql$/i.test(file))
    .sort((a, b) => a.localeCompare(b, 'en'));

  const newlyApplied: string[] = [];

  for (const file of files) {
    const version = file.replace(/\.sql$/i, '');
    if (applied.has(version)) continue;

    const fullPath = path.join(migrationsDir, file);
    const content = readFileSync(fullPath, 'utf8');
    const statements = splitSqlStatements(content);

    const applyInTx = async (txSql: SqlClient): Promise<void> => {
      for (const stmt of statements) {
        await execRaw(txSql, stmt);
      }
      await txSql`INSERT INTO schema_migrations (version) VALUES (${version}) ON CONFLICT (version) DO NOTHING`;
    };

    if (typeof sql.transaction === 'function') {
      await sql.transaction(applyInTx);
    } else {
      await execRaw(sql, 'BEGIN');
      try {
        await applyInTx(sql);
        await execRaw(sql, 'COMMIT');
      } catch (error) {
        try {
          await execRaw(sql, 'ROLLBACK');
        } catch {
          // ignore rollback error
        }
        throw error;
      }
    }

    newlyApplied.push(version);
    logger?.info?.('migration_applied', { version, statements: statements.length });
  }

  return { applied: newlyApplied, total: files.length };
}
