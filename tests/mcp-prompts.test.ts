import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../server/mcp.ts';
import { createMigratedTestDb } from './helpers/db.ts';

const STAFF_PROMPTS = ['explain-mistakes', 'plan-week', 'review-photo-homework'];
const STUDENT_PROMPTS = ['homework-help', 'lesson-review'];
const RESOURCE_URIS = [
  'anymath://methodology/grading',
  'anymath://schema/homework',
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
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
    await db.close();
  }
}, 30000);
