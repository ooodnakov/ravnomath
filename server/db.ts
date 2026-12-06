import { Pool } from 'pg';
import type { DbRow, ManagedSqlClient, SqlClient } from './types.ts';

type QueryResultLike = { rows: DbRow[] };
type QueryFn = (text: string, values?: unknown[]) => Promise<QueryResultLike>;

export interface PgliteTxLike {
  query(text: string, values?: unknown[]): Promise<QueryResultLike>;
}

export interface PgliteLike {
  query(text: string, values?: unknown[]): Promise<QueryResultLike>;
  transaction?: <T>(fn: (tx: PgliteTxLike) => Promise<T>) => Promise<T>;
  close?: () => Promise<void>;
}

function makeTaggedSql(queryFn: QueryFn): SqlClient {
  const sql = (async <T extends DbRow = DbRow>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T[]> => {
    const text = strings.reduce(
      (acc, part, index) => acc + part + (index < values.length ? `$${index + 1}` : ''),
      '',
    );
    const result = await queryFn(text, values);
    return result.rows as T[];
  }) as SqlClient;

  const rawQuery = async <T extends DbRow = DbRow>(
    text: string,
    values: unknown[] = [],
  ): Promise<T[]> => {
    const result = await queryFn(text, values);
    return result.rows as T[];
  };

  sql.query = rawQuery;
  sql.unsafe = rawQuery;
  return sql;
}

/**
 * Adapts node-postgres Pool to the tagged-template `sql` interface used across
 * the application, with `.query(text, values)` / `.unsafe(...)`, `.transaction(fn)` / `.begin(fn)`, and `.end()`.
 */
export function createSql(pool: Pool): ManagedSqlClient {
  const sql = makeTaggedSql((text, values) => pool.query(text, values)) as ManagedSqlClient;
  const transaction = async <T>(fn: (txSql: SqlClient) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    const txSql = makeTaggedSql((text, values) => client.query(text, values));
    try {
      await client.query('BEGIN');
      const result = await fn(txSql);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback failure on broken connection
      }
      throw error;
    } finally {
      client.release();
    }
  };
  sql.transaction = transaction;
  sql.begin = transaction;
  sql.end = async () => {
    await pool.end();
  };
  return sql;
}

/**
 * Adapts a PGlite instance (single connection) to the same `sql` interface.
 */
export function createPgliteSql(db: PgliteLike): ManagedSqlClient {
  const sql = makeTaggedSql((text, values) => db.query(text, values)) as ManagedSqlClient;
  const transaction = async <T>(fn: (txSql: SqlClient) => Promise<T>): Promise<T> => {
    if (typeof db.transaction === 'function') {
      return db.transaction(async (tx) => {
        const txSql = makeTaggedSql((text, values) => tx.query(text, values));
        return fn(txSql);
      });
    }
    try {
      await db.query('BEGIN');
      const result = await fn(sql);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await db.query('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw error;
    }
  };
  sql.transaction = transaction;
  sql.begin = transaction;
  sql.end = async () => {
    if (typeof db.close === 'function') {
      await db.close();
    }
  };
  return sql;
}

export function createPool(connectionString: string): Pool {
  return new Pool({
    connectionString,
    max: Number(process.env.PG_POOL_MAX || 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
}
