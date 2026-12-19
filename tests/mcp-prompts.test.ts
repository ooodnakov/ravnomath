import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../server/mcp.ts';
import { createMigratedTestDb } from './helpers/db.ts';

const STAFF_PROMPTS = ['explain-mistakes', 'plan-week', 'review-photo-homework', 'write-lesson'];
const STUDENT_PROMPTS = ['homework-help', 'lesson-review'];
const RESOURCE_URIS = [
  'anymath://methodology/grading',
  'anymath://schema/homework',
  'anymath://schema/lesson',
  'anymath://schema/review',
];

function promptText(messages: { content: { type: string; text?: string } }[]): string {
  return messages
    .map((message) => (message.content.type === 'text' ? (message.content.text ?? '') : ''))
    .join('\n');
}

test('MCP prompts are role-scoped and shared resources are readable in both modes', async () => {
  const { db, sql } = await createMigratedTestDb();
  const clients: Client[] = [];
  try {
    async function connect(role: 'teacher' | 'student'): Promise<Client> {
      const server = createMcpServer({
        sql,
        mcpActor: {
          isTutorSecret: false,
          role,
          userId: role === 'student' ? 'student-prompts-test' : 'teacher-prompts-test',
        },
      });
      const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: `mcp-${role}-test`, version: '1.0.0' });
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      clients.push(client);
      return client;
    }

    const staff = await connect('teacher');
    const student = await connect('student');

    const staffPromptNames = (await staff.listPrompts()).prompts.map((prompt) => prompt.name).sort();
    const studentPromptNames = (await student.listPrompts()).prompts.map((prompt) => prompt.name).sort();
    assert.deepEqual(staffPromptNames, STAFF_PROMPTS);
    assert.deepEqual(studentPromptNames, STUDENT_PROMPTS);

    const reviewPrompt = await staff.getPrompt({
      name: 'review-photo-homework',
      arguments: { submission_id: 'submission-42' },
    });
    const reviewText = promptText(reviewPrompt.messages);
    assert.ok(reviewText.includes('get_submission_photos'));
    assert.ok(reviewText.includes('review_submission'));
    assert.ok(reviewText.includes('submission-42'));

    for (const client of [staff, student]) {
      const uris = (await client.listResources()).resources.map((resource) => resource.uri);
      for (const uri of RESOURCE_URIS) {
        assert.ok(uris.includes(uri), `missing resource ${uri}`);
      }
    }

    const grading = await student.readResource({ uri: 'anymath://methodology/grading' });
    const gradingContent = grading.contents[0];
    assert.ok(gradingContent);
    assert.ok('text' in gradingContent);
    assert.ok(gradingContent.text.includes('needs_revision'));
    assert.equal(gradingContent.mimeType, 'text/markdown');

    const lessonSchema = await staff.readResource({ uri: 'anymath://schema/lesson' });
    const lessonSchemaContent = lessonSchema.contents[0];
    assert.ok(lessonSchemaContent && 'text' in lessonSchemaContent);
    assert.equal(lessonSchemaContent.mimeType, 'text/markdown');
    for (const token of [
      '[!proof]-',
      '{#eq:quad}',
      '@eq:quad',
      '[[42]]',
      '```reactive',
      '```explore',
      'geometry-interactive',
      'triangle-altitudes',
      'validate_note',
    ]) {
      assert.ok(lessonSchemaContent.text.includes(token), `schema/lesson missing ${token}`);
    }

    const writePrompt = await staff.getPrompt({
      name: 'write-lesson',
      arguments: { topic: 'Теорема Виета', grade: '8', subject: 'Алгебра' },
    });
    const writeText = promptText(writePrompt.messages);
    assert.ok(writeText.includes('anymath://schema/lesson'));
    assert.ok(writeText.includes('validate_note'));
    assert.ok(writeText.includes('publish_note'));
    assert.ok(writeText.includes('Теорема Виета'));
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
    await db.close();
  }
}, 30000);

test('MCP validate_note and publish_note enforce lesson markup extensions safely', async () => {
  const { db, sql } = await createMigratedTestDb();
  const clients: Client[] = [];
  try {
    async function connect(role: 'admin' | 'teacher' | 'student'): Promise<Client> {
      const server = createMcpServer({
        sql,
        mcpActor: {
          isTutorSecret: role === 'admin',
          role,
          userId: role === 'admin' ? null : `${role}-lesson-test`,
        },
      });
      const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: `mcp-${role}-lesson-test`, version: '1.0.0' });
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      clients.push(client);
      return client;
    }

    const admin = await connect('admin');
    const teacher = await connect('teacher');
    const student = await connect('student');

    const teacherTools = (await teacher.listTools()).tools.map((tool) => tool.name);
    const studentTools = (await student.listTools()).tools.map((tool) => tool.name);
    assert.ok(teacherTools.includes('validate_note'));
    assert.ok(!studentTools.includes('validate_note'));

    const validContent = [
      '## Уравнение и дискриминант',
      '',
      '> **Правило.** Дискриминант определяет число корней.',
      '',
      '$$ax^2 + bx + c = 0$$ {#eq:quad}',
      '',
      'Подставим коэффициенты в @eq:quad: при $D > 0$ уравнение имеет [[два корня | один корень | нет корней]], а для $x^2 - 4 = 0$ положительный корень равен [[2]].',
      '',
      '> [!proof]- Доказательство формулы',
      '> Выделим полный квадрат в @eq:quad.',
      '',
      '## Интерактивная модель',
      '',
      '```reactive',
      JSON.stringify({
        title: 'Знак дискриминанта',
        sliders: [{ name: 'c', label: '$c$', min: 0, max: 6, step: 1, default: 3 }],
        template: 'При $c = {{c}}$ дискриминант равен $D = 16 - 4 \\cdot {{c}} = {{16 - 4*c}}$.',
        cases: [
          { when: '16 - 4*c > 0', text: 'Два корня.', tone: 'ok' },
          { when: '16 - 4*c == 0', text: 'Один корень.', tone: 'neutral' },
          { when: '16 - 4*c < 0', text: 'Корней нет.', tone: 'warn' },
        ],
      }),
      '```',
      '',
      '```explore',
      JSON.stringify({
        title: 'Окружность радиуса r',
        x: [-4, 4],
        y: [-4, 4],
        equalAxis: true,
        sliders: [{ name: 'r', label: '$r$', min: 1, max: 3, step: 1, default: 2 }],
        circles: [{ cx: 0, cy: 0, r: 'r', dashed: true }],
        vectors: [{ x1: 0, y1: 0, x2: 'r', y2: 0 }],
      }),
      '```',
    ].join('\n');

    const validCheck = await teacher.callTool({
      name: 'validate_note',
      arguments: { title: 'Дискриминант', content: validContent },
    });
    const validStructured = validCheck.structuredContent as {
      ok: boolean;
      errors: unknown[];
      stats: {
        labeledEquationCount: number;
        collapsibleCalloutCount: number;
        inlineInteractiveCount: number;
        interactiveCount: number;
        interactiveByKind: Record<string, number>;
      };
    };
    assert.equal(validStructured.ok, true);
    assert.equal(validStructured.errors.length, 0);
    assert.equal(validStructured.stats.labeledEquationCount, 1);
    assert.equal(validStructured.stats.collapsibleCalloutCount, 1);
    assert.equal(validStructured.stats.inlineInteractiveCount, 2);
    assert.equal(validStructured.stats.interactiveCount, 2);
    assert.equal(validStructured.stats.interactiveByKind.reactive, 1);
    assert.equal(validStructured.stats.interactiveByKind.explore, 1);

    const brokenCheck = await teacher.callTool({
      name: 'validate_note',
      arguments: {
        title: 'Плохой урок!',
        content: 'Ссылка @eq:missing и битый блок:\n```reactive\n{"sliders":[]}\n```',
      },
    });
    const brokenStructured = brokenCheck.structuredContent as {
      ok: boolean;
      errors: Array<{ code: string }>;
    };
    assert.equal(brokenStructured.ok, false);
    const codes = brokenStructured.errors.map((e) => e.code);
    assert.ok(codes.includes('unresolved_eq_ref'));
    assert.ok(codes.includes('invalid_reactive_block'));
    assert.ok(codes.includes('exclamation_forbidden'));

    const brokenPublish = await admin.callTool({
      name: 'publish_note',
      arguments: {
        title: 'Битый урок',
        topic: 'Алгебра',
        content: 'Несуществующая ссылка @eq:nope.',
      },
    });
    assert.equal(brokenPublish.isError, true);

    const okPublish = await admin.callTool({
      name: 'publish_note',
      arguments: {
        title: 'Дискриминант',
        topic: 'Квадратные уравнения',
        grade: 8,
        subject: 'Алгебра',
        content: validContent,
      },
    });
    assert.notEqual(okPublish.isError, true);
    assert.ok((okPublish.structuredContent as { id?: string }).id);
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
    await db.close();
  }
}, 30000);
