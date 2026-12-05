import { Pool } from 'pg';

function makeTaggedSql(queryFn) {
  const sql = async (strings, ...values) => {
    const text = strings.reduce(
      (acc, part, index) => acc + part + (index < values.length ? `$${index + 1}` : ''),
      '',
    );
    const result = await queryFn(text, values);
    return result.rows;
  };
  sql.query = async (text, values = []) => {
    const result = await queryFn(text, values);
    return result.rows;
  };
  return sql;
}

/**
 * Adapts node-postgres Pool to the tagged-template `sql` interface used across
 * the application, with `.query(text, values)` and `.transaction(fn)`.
 */
export function createSql(pool) {
  const sql = makeTaggedSql((text, values) => pool.query(text, values));
  sql.transaction = async (fn) => {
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
  return sql;
}

/**
 * Adapts a PGlite instance (single connection) to the same `sql` interface.
 */
export function createPgliteSql(db) {
  const sql = makeTaggedSql((text, values) => db.query(text, values));
  sql.transaction = async (fn) => {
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
  return sql;
}

export function createPool(connectionString) {
  return new Pool({
    connectionString,
    max: Number(process.env.PG_POOL_MAX || 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
}
