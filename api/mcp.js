import { neon } from '@neondatabase/serverless';
import { handleMcpRequest } from '../server/mcp.js';

let sql;

function reply(res, status, data) {
  res.statusCode = status;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

export default async (req, res) => {
  if (!process.env.DATABASE_URL) return reply(res, 500, { error: 'DATABASE_URL is missing' });
  if (!sql) sql = neon(process.env.DATABASE_URL);
  return handleMcpRequest({ req, res, sql, key: process.env.TUTOR_SECRET });
};
