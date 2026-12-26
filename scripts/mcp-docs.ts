#!/usr/bin/env bun
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { createMcpServer } from '../server/mcp.ts';
import type { McpActor, SqlClient } from '../server/types.ts';

const DOC_PATH = resolve(import.meta.dir, '../docs/mcp.md');
const START_MARKER = '<!-- MCP_TOOLS_START -->';
const END_MARKER = '<!-- MCP_TOOLS_END -->';

interface ToolSchema {
  properties?: Record<string, unknown>;
  required?: string[];
}

const forbidSql = (() => {
  throw new Error('Генератор документации MCP не должен обращаться к базе данных');
}) as unknown as SqlClient;

async function listToolsFromServer(mcpActor: McpActor): Promise<Tool[]> {
  const server = createMcpServer({ sql: forbidSql, mcpActor });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'anymath-mcp-docs', version: '1.0.0' });
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const listed = await client.listTools();
    return listed.tools;
  } finally {
    await client.close().catch(() => {});
    await server.close().catch(() => {});
  }
}

function normalizeText(value: string | undefined): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function annotationLabel(tool: Tool): string {
  if (tool.annotations?.destructiveHint) return 'удаление';
  if (tool.annotations?.readOnlyHint) return 'только чтение';
  return 'изменение';
}

function formatArguments(tool: Tool): string {
  const schema = (tool.inputSchema ?? {}) as ToolSchema;
  const names = Object.keys(schema.properties ?? {});
  if (!names.length) return 'без аргументов';
  const required = new Set(schema.required ?? []);
  const mandatory = names.filter((name) => required.has(name));
  const optional = names.filter((name) => !required.has(name));
  const parts: string[] = [];
  if (mandatory.length) parts.push(`обязательные: ${mandatory.map((name) => `\`${name}\``).join(', ')}`);
  if (optional.length) parts.push(`необязательные: ${optional.map((name) => `\`${name}\``).join(', ')}`);
  return parts.join('; ');
}

function renderTool(tool: Tool): string[] {
  const title = normalizeText(tool.title) || tool.name;
  const description = normalizeText(tool.description);
  const lines = [
    `- **\`${tool.name}\`** — «${title}» · ${annotationLabel(tool)} · аргументы: ${formatArguments(tool)}.`,
  ];
  if (description) lines.push(`  ${description}`);
  return lines;
}

function renderRole(label: string, tools: Tool[], sharedCount: number): string[] {
  const counts = { read: 0, write: 0, delete: 0 };
  for (const tool of tools) {
    if (tool.annotations?.destructiveHint) counts.delete += 1;
    else if (tool.annotations?.readOnlyHint) counts.read += 1;
    else counts.write += 1;
  }
  const lines = [
    `### ${label} (инструментов: ${tools.length})`,
    '',
    `Всего: **${tools.length}** · только чтение: **${counts.read}** · изменение: **${counts.write}** · удаление: **${counts.delete}** · общих с другой ролью: **${sharedCount}**.`,
    '',
  ];
  for (const tool of tools) lines.push(...renderTool(tool));
  lines.push('');
  return lines;
}

async function buildToolsBlock(): Promise<string> {
  const [adminTools, teacherTools, studentTools] = await Promise.all([
    listToolsFromServer({ isTutorSecret: true, role: 'admin', userId: null }),
    listToolsFromServer({
      isTutorSecret: false,
      role: 'teacher',
      userId: '00000000-0000-4000-8000-000000000001',
    }),
    listToolsFromServer({
      isTutorSecret: false,
      role: 'student',
      userId: '00000000-0000-4000-8000-000000000002',
    }),
  ]);
  const adminNames = adminTools.map((tool) => tool.name);
  const teacherNames = teacherTools.map((tool) => tool.name);
  if (adminNames.join('\n') !== teacherNames.join('\n')) {
    throw new Error('Списки инструментов администратора и преподавателя различаются — уточните разделы ролей');
  }
  const staff = adminTools;
  const studentNames = new Set(studentTools.map((tool) => tool.name));
  const sharedCount = staff.filter((tool) => studentNames.has(tool.name)).length;

  const lines = [
    START_MARKER,
    '<!-- Раздел сгенерирован командой `bun run docs:mcp` из runtime tools/list; не редактируйте вручную. -->',
    '',
    'Доступ зависит от роли токена. Преподаватель и администратор получают общий список инструментов, а права администратора и привязка преподавателя к ученикам (`teacher_students`) проверяются при каждом вызове. Ученик видит только личные инструменты и общие инструменты чата.',
    '',
    ...renderRole('Преподаватель и администратор', staff, sharedCount),
    ...renderRole('Ученик', studentTools, sharedCount),
    END_MARKER,
  ];
  return lines.join('\n');
}

function applyBlock(source: string, block: string): string {
  const start = source.indexOf(START_MARKER);
  const end = source.indexOf(END_MARKER);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(
      `В docs/mcp.md не найдены маркеры ${START_MARKER} … ${END_MARKER}. Добавьте их перед генерацией.`,
    );
  }
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const normalizedBlock = block.replace(/\r\n/g, '\n').replace(/\n/g, eol);
  return `${source.slice(0, start)}${normalizedBlock}${source.slice(end + END_MARKER.length)}`;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== '--check');
  if (unknown.length) {
    throw new Error(`Неизвестные аргументы: ${unknown.join(' ')}. Использование: bun scripts/mcp-docs.ts [--check]`);
  }
  const checkOnly = args.includes('--check');
  const source = readFileSync(DOC_PATH, 'utf8');
  const expected = applyBlock(source, await buildToolsBlock());
  if (checkOnly) {
    if (source !== expected) {
      console.error('docs/mcp.md устарел. Выполните `bun run docs:mcp` и закоммитьте обновлённый список инструментов.');
      process.exitCode = 1;
      return;
    }
    console.log('docs/mcp.md актуален: список инструментов совпадает с runtime tools/list.');
    return;
  }
  if (source === expected) {
    console.log('docs/mcp.md уже актуален.');
    return;
  }
  writeFileSync(DOC_PATH, expected, 'utf8');
  console.log('docs/mcp.md обновлён из runtime tools/list.');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
