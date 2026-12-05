import { neon } from '@neondatabase/serverless';
import { createHandler } from '../server/handler.js';

let handler;

function reply(res, status, data) {
  res.statusCode = status;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

export default async (req, res) => {
  if (!process.env.DATABASE_URL) return reply(res, 500, { error: 'DATABASE_URL is missing' });
  if (!handler) {
    const sql = neon(process.env.DATABASE_URL);
    handler = createHandler({ sql, adminSecret: process.env.ADMIN_SECRET, tutorSecret: process.env.TUTOR_SECRET });
  }
  return handler(req, res);
};
