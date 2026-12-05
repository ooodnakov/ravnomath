import { Pool } from 'pg';

/**
 * Adapts node-postgres to the tagged-template `sql` interface used by the
 * request handler and the MCP server. Values are always parameterised.
 */
export function createSql(pool) {
  return async (strings, ...values) => {
    const text = strings.reduce(
      (acc, part, index) => acc + part + (index < values.length ? `$${index + 1}` : ''),
      '',
    );
    const result = await pool.query(text, values);
    return result.rows;
  };
}

export function createPool(connectionString) {
  return new Pool({
    connectionString,
    max: Number(process.env.PG_POOL_MAX || 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
}
