import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createTestEnvironment } from './helpers/app-env.ts';
import { createHomework, registerInvitedUser, registerUser, uploadTestFile } from './helpers/factories.ts';
import { createMcpCall } from './helpers/http.ts';
import type { TestHttpResult, TestRequester } from './helpers/http-types.ts';

process.env.NODE_ENV = 'test';

const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

interface McpToolResult {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, any>;
}

interface McpCaller {
  <T = any>(token: string, method: string, params?: Record<string, unknown>): Promise<TestHttpResult<T>>;
}

async function callMcpTool(
  mcpCall: McpCaller,
  token: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<McpToolResult> {
  const res = await mcpCall(token, 'tools/call', { name, arguments: args });
  assert.equal(res.status, 200, res.text);
  return res.json.result;
}

function toolText(result: McpToolResult): string {
  return (result.content || [])
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
}

async function issueMcpToken(req: TestRequester, cookie: string, label: string): Promise<string> {
  const res = await req<{ token: string }>('POST', '/api/me/mcp-tokens', {
    cookie,
    body: { label },
  });
  assert.equal(res.status, 201, res.text);
  assert.ok(typeof res.json.token === 'string' && res.json.token.length >= 32);
  return res.json.token;
}

async function bootstrapAccessUsers(req: TestRequester) {
  const admin = await registerUser(req, 'admin@access-matrix.test', 'password123', 'Администратор');
  const teacher1 = await registerInvitedUser(req, {
    inviterCookie: admin.cookie,
    role: 'teacher',
    email: 'teacher1@access-matrix.test',
    fullName: 'Учитель Первый',
  });
  const teacher2 = await registerInvitedUser(req, {
    inviterCookie: admin.cookie,
    role: 'teacher',
    email: 'teacher2@access-matrix.test',
    fullName: 'Учитель Второй',
  });
  const student1 = await registerInvitedUser(req, {
    inviterCookie: teacher1.cookie,
    role: 'student',
    email: 'student1@access-matrix.test',
    fullName: 'Ученик Первый',
  });
  const student2 = await registerInvitedUser(req, {
    inviterCookie: teacher2.cookie,
    role: 'student',
    email: 'student2@access-matrix.test',
    fullName: 'Ученик Второй',
  });
  return { admin, teacher1, teacher2, student1, student2 };
}

test('linked teachers keep assignment, submission, and attachment access while unlinked teachers are denied across API and real MCP tokens', async () => {
  const env = await createTestEnvironment({ prefix: 'anymath-access-matrix-teachers-' });
  const req = env.req;
  const mcpCall = createMcpCall(req);
  try {
    const { teacher1, teacher2, student1, student2 } = await bootstrapAccessUsers(req);

    const hw1 = await createHomework(req, {
      cookie: teacher1.cookie,
      title: 'Смешанная работа первого ученика',
      gradingMode: 'mixed',
      allowAttachments: true,
      questions: [
        { id: 'q1', type: 'number', topic: 'Алгебра', prompt: 'Решите $2x = 8$', answer: 4, maxPoints: 1 },
        {
          id: 'q2',
          type: 'open',
          topic: 'Геометрия',
          prompt: 'Докажите равенство треугольников',
          answer: 'Секретный эталонный ответ',
          rubric: 'Секретный критерий проверки',
          modelAnswer: 'Секретное эталонное решение',
          maxPoints: 2,
        },
      ],
    });
    const hw1Id = hw1.json.id as string;

    const hw2 = await createHomework(req, {
      cookie: teacher2.cookie,
      title: 'Работа второго ученика',
      gradingMode: 'manual',
      questions: [
        {
          id: 'q1',
          type: 'open',
          topic: 'Алгебра',
          prompt: 'Объясните решение',
          answer: 'Ответ второго ученика',
          rubric: 'Критерий второго учителя',
          maxPoints: 2,
        },
      ],
    });
    const hw2Id = hw2.json.id as string;

    const assign1Res = await req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: {
        studentId: student1.user.id,
        homeworkId: hw1Id,
        titleOverride: 'Задание ученика 1',
        maxAttempts: 3,
      },
    });
    assert.equal(assign1Res.status, 201, assign1Res.text);
    const assign1Id = assign1Res.json.assignment.id as string;

    const assign2Res = await req('POST', '/api/teacher/assignments', {
      cookie: teacher2.cookie,
      body: {
        studentId: student2.user.id,
        homeworkId: hw2Id,
        titleOverride: 'Задание ученика 2',
        maxAttempts: 3,
      },
    });
    assert.equal(assign2Res.status, 201, assign2Res.text);
    const assign2Id = assign2Res.json.assignment.id as string;

    // Student 1 prepares a draft and uploads an attachment before submitting.
    const saveDraft = await req('PUT', `/api/assignments/${assign1Id}/draft`, {
      cookie: student1.cookie,
      body: { payload: { answers: { q2: 'Черновик ученика' } } },
    });
    assert.equal(saveDraft.status, 200, saveDraft.text);

    const upload = await uploadTestFile(req, {
      cookie: student1.cookie,
      bytes: VALID_PNG,
      fileName: 'solution.png',
      mimeType: 'image/png',
      assignmentId: assign1Id,
      questionId: 'q2',
    });
    assert.equal(upload.status, 201, upload.text);
    const attachmentId = upload.json.attachment.id as string;

    // API assignment list/filter is restricted to teacher_students links.
    const t1List = await req<{ assignments: Array<{ id: string }> }>('GET', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
    });
    assert.equal(t1List.status, 200);
    assert.deepEqual(
      t1List.json.assignments.map((a) => a.id),
      [assign1Id],
    );

    const t2List = await req<{ assignments: Array<{ id: string }> }>('GET', '/api/teacher/assignments', {
      cookie: teacher2.cookie,
    });
    assert.equal(t2List.status, 200);
    assert.deepEqual(
      t2List.json.assignments.map((a) => a.id),
      [assign2Id],
    );

    assert.equal(
      (await req('GET', `/api/teacher/assignments?studentId=${student1.user.id}`, { cookie: teacher1.cookie })).status,
      200,
    );
    assert.equal(
      (await req('GET', `/api/teacher/assignments?studentId=${student2.user.id}`, { cookie: teacher1.cookie })).status,
      403,
    );
    assert.equal(
      (await req('GET', `/api/teacher/assignments?studentId=${student2.user.id}`, { cookie: teacher2.cookie })).status,
      200,
    );
    assert.equal(
      (await req('GET', `/api/teacher/assignments?studentId=${student1.user.id}`, { cookie: teacher2.cookie })).status,
      403,
    );

    // Assignment detail: linked teacher gets full homework and draft, unlinked teacher and peer student get 403.
    const t1Detail = await req('GET', `/api/assignments/${assign1Id}`, { cookie: teacher1.cookie });
    assert.equal(t1Detail.status, 200, t1Detail.text);
    assert.equal(t1Detail.json.homework.questions[0].answer, 4);
    assert.equal(t1Detail.json.homework.questions[1].rubric, 'Секретный критерий проверки');
    assert.equal(t1Detail.json.draft.payload.answers.q2, 'Черновик ученика');
    assert.equal(t1Detail.json.attachments.length, 1);

    const s1Detail = await req('GET', `/api/assignments/${assign1Id}`, { cookie: student1.cookie });
    assert.equal(s1Detail.status, 200, s1Detail.text);
    assert.equal('answer' in s1Detail.json.homework.questions[0], false);
    assert.equal('rubric' in s1Detail.json.homework.questions[1], false);
    assert.equal(s1Detail.json.draft.payload.answers.q2, 'Черновик ученика');

    assert.equal((await req('GET', `/api/assignments/${assign1Id}`, { cookie: teacher2.cookie })).status, 403);
    assert.equal((await req('GET', `/api/assignments/${assign1Id}`, { cookie: student2.cookie })).status, 403);

    // Draft and draft-attachment reads follow the same linked-student boundary.
    const t1Draft = await req('GET', `/api/assignments/${assign1Id}/draft`, { cookie: teacher1.cookie });
    assert.equal(t1Draft.status, 200, t1Draft.text);
    assert.equal(t1Draft.json.draft.payload.answers.q2, 'Черновик ученика');
    assert.equal((await req('GET', `/api/assignments/${assign1Id}/draft`, { cookie: teacher2.cookie })).status, 403);
    assert.equal((await req('GET', `/api/assignments/${assign1Id}/draft`, { cookie: student2.cookie })).status, 403);

    const t1DraftAttachments = await req('GET', `/api/media/draft?assignmentId=${assign1Id}`, {
      cookie: teacher1.cookie,
    });
    assert.equal(t1DraftAttachments.status, 200, t1DraftAttachments.text);
    assert.equal(t1DraftAttachments.json.attachments.length, 1);
    assert.equal(
      (await req('GET', `/api/media/draft?assignmentId=${assign1Id}`, { cookie: teacher2.cookie })).status,
      403,
    );
    assert.equal(
      (await req('GET', `/api/media/draft?assignmentId=${assign1Id}`, { cookie: student2.cookie })).status,
      403,
    );

    // Submit both assignments so review queue and submission scoping can be exercised.
    const submit1 = await req('POST', `/api/assignments/${assign1Id}/submit`, {
      cookie: student1.cookie,
      body: { answers: { q1: 4, q2: 'Ответ ученика 1' }, attachmentIds: [attachmentId] },
    });
    assert.equal(submit1.status, 201, submit1.text);
    const sub1Id = submit1.json.submission.id as string;

    const submit2 = await req('POST', `/api/assignments/${assign2Id}/submit`, {
      cookie: student2.cookie,
      body: { answers: { q1: 'Ответ ученика 2' } },
    });
    assert.equal(submit2.status, 201, submit2.text);
    const sub2Id = submit2.json.submission.id as string;

    // Unsigned submission attachment download: only the owner and linked teacher pass.
    for (const [actor, expectedStatus] of [
      [student1, 200],
      [teacher1, 200],
      [teacher2, 403],
      [student2, 403],
    ] as const) {
      const fileRes = await req('GET', `/api/media/${attachmentId}/file`, { cookie: actor.cookie });
      assert.equal(fileRes.status, expectedStatus);
      if (expectedStatus === 200) assert.deepEqual(fileRes.buffer, VALID_PNG);
    }

    // Direct submission read and annotation deletion are denied to the unlinked teacher.
    assert.equal((await req('GET', `/api/submissions/${sub1Id}`, { cookie: teacher2.cookie })).status, 403);

    const annotationRes = await req('POST', `/api/attachments/${attachmentId}/annotations`, {
      cookie: teacher1.cookie,
      body: { kind: 'pin', geometry: { x: 0.25, y: 0.5 }, commentMd: 'Проверьте шаг' },
    });
    assert.equal(annotationRes.status, 201, annotationRes.text);
    const annotationId = annotationRes.json.annotation.id as string;

    assert.equal(
      (
        await req('DELETE', `/api/attachments/${attachmentId}/annotations/${annotationId}`, {
          cookie: teacher2.cookie,
        })
      ).status,
      403,
    );
    assert.equal((await env.sql`SELECT id FROM attachment_annotations WHERE id = ${annotationId}`).length, 1);

    // Assignment update/delete are denied to an unlinked teacher and allowed to the linked teacher.
    const tempAssignRes = await req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { studentId: student1.user.id, homeworkId: hw1Id, maxAttempts: 3 },
    });
    assert.equal(tempAssignRes.status, 201, tempAssignRes.text);
    const tempAssignId = tempAssignRes.json.assignment.id as string;

    assert.equal(
      (
        await req('PUT', `/api/teacher/assignments/${tempAssignId}`, {
          cookie: teacher2.cookie,
          body: { titleOverride: 'Чужая правка', maxAttempts: 9 },
        })
      ).status,
      403,
    );
    const [tempAfterForeignUpdate] = await env.sql<{
      max_attempts: number;
      title_override: string;
      archived_at: unknown;
    }>`
      SELECT max_attempts, title_override, archived_at FROM assignments WHERE id = ${tempAssignId}
    `;
    assert.equal(Number(tempAfterForeignUpdate.max_attempts), 3);
    assert.equal(tempAfterForeignUpdate.title_override, '');
    assert.equal(tempAfterForeignUpdate.archived_at, null);

    assert.equal(
      (await req('DELETE', `/api/teacher/assignments/${tempAssignId}`, { cookie: teacher2.cookie })).status,
      403,
    );
    assert.equal((await env.sql`SELECT id FROM assignments WHERE id = ${tempAssignId}`).length, 1);

    const linkedUpdate = await req('PUT', `/api/teacher/assignments/${tempAssignId}`, {
      cookie: teacher1.cookie,
      body: { titleOverride: 'Правка связанного учителя', maxAttempts: 5 },
    });
    assert.equal(linkedUpdate.status, 200, linkedUpdate.text);
    assert.equal(linkedUpdate.json.assignment.maxAttempts, 5);
    assert.equal(
      (await req('DELETE', `/api/teacher/assignments/${tempAssignId}`, { cookie: teacher1.cookie })).status,
      200,
    );
    assert.equal((await env.sql`SELECT id FROM assignments WHERE id = ${tempAssignId}`).length, 0);

    // Real personal MCP tokens use the same linked/unlinked teacher boundary.
    const t1Token = await issueMcpToken(req, teacher1.cookie, 'teacher1-matrix');
    const t2Token = await issueMcpToken(req, teacher2.cookie, 'teacher2-matrix');

    const t1Queue = await callMcpTool(mcpCall, t1Token, 'list_review_queue');
    assert.equal(t1Queue.isError, undefined, toolText(t1Queue));
    const t1QueueItems = t1Queue.structuredContent?.items;
    assert.equal(t1QueueItems.length, 1);
    assert.equal(t1QueueItems[0].id, sub1Id);
    assert.equal(t1QueueItems[0].student_id, student1.user.id);

    const t2Queue = await callMcpTool(mcpCall, t2Token, 'list_review_queue');
    assert.equal(t2Queue.isError, undefined, toolText(t2Queue));
    const t2QueueItems = t2Queue.structuredContent?.items;
    assert.equal(t2QueueItems.length, 1);
    assert.equal(t2QueueItems[0].id, sub2Id);
    assert.equal(t2QueueItems[0].student_id, student2.user.id);

    const t1Submission = await callMcpTool(mcpCall, t1Token, 'get_submission', { submission_id: sub1Id });
    assert.equal(t1Submission.isError, undefined, toolText(t1Submission));
    const t1SubmissionPayload = t1Submission.structuredContent?.submission;
    assert.equal(t1SubmissionPayload.id, sub1Id);
    assert.equal(t1SubmissionPayload.studentId, student1.user.id);
    assert.equal(t1SubmissionPayload.answers.q1, 4);

    const t1Photos = await callMcpTool(mcpCall, t1Token, 'get_submission_photos', { submission_id: sub1Id });
    assert.equal(t1Photos.isError, undefined, toolText(t1Photos));
    const t1PhotoAttachments = t1Photos.structuredContent?.attachments;
    assert.equal(t1PhotoAttachments.length, 1);
    assert.equal(t1PhotoAttachments[0].id, attachmentId);
    assert.equal(t1PhotoAttachments[0].imageIncluded, true);

    const t2Submission = await callMcpTool(mcpCall, t2Token, 'get_submission', { submission_id: sub1Id });
    assert.equal(t2Submission.isError, true);
    assert.ok(toolText(t2Submission).includes('Нет доступа'), toolText(t2Submission));

    const t2Photos = await callMcpTool(mcpCall, t2Token, 'get_submission_photos', { submission_id: sub1Id });
    assert.equal(t2Photos.isError, true);
    assert.ok(toolText(t2Photos).includes('Нет доступа'), toolText(t2Photos));

    const t2Annotate = await callMcpTool(mcpCall, t2Token, 'annotate_submission_photo', {
      attachment_id: attachmentId,
      kind: 'pin',
      x: 0.5,
      y: 0.5,
      comment_md: 'Чужая пометка',
    });
    assert.equal(t2Annotate.isError, true);
    assert.ok(toolText(t2Annotate).includes('Нет доступа'), toolText(t2Annotate));
    assert.equal(
      (await env.sql`SELECT id FROM attachment_annotations WHERE attachment_id = ${attachmentId}`).length,
      1,
    );

    const t2UpdateAssignment = await callMcpTool(mcpCall, t2Token, 'update_assignment', {
      assignment_id: assign1Id,
      max_attempts: 9,
    });
    assert.equal(t2UpdateAssignment.isError, true);
    assert.ok(toolText(t2UpdateAssignment).includes('Нет доступа'), toolText(t2UpdateAssignment));
    const [assignAfterForeignMcpUpdate] = await env.sql<{ max_attempts: number }>`
      SELECT max_attempts FROM assignments WHERE id = ${assign1Id}
    `;
    assert.equal(Number(assignAfterForeignMcpUpdate.max_attempts), 3);

    const t2DeleteAssignment = await callMcpTool(mcpCall, t2Token, 'delete_assignment', {
      assignment_id: assign1Id,
    });
    assert.equal(t2DeleteAssignment.isError, true);
    assert.ok(toolText(t2DeleteAssignment).includes('Нет доступа'), toolText(t2DeleteAssignment));
    assert.equal((await env.sql`SELECT id FROM assignments WHERE id = ${assign1Id}`).length, 1);
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('student personal MCP token remains self-scoped for private lessons, lesson notes, and submission photos', async () => {
  const env = await createTestEnvironment({ prefix: 'anymath-access-matrix-student-' });
  const req = env.req;
  const mcpCall = createMcpCall(req);
  try {
    const { teacher1, teacher2, student1, student2 } = await bootstrapAccessUsers(req);
    const s1Token = await issueMcpToken(req, student1.cookie, 'student1-matrix');
    const s2Token = await issueMcpToken(req, student2.cookie, 'student2-matrix');

    // Private standalone lesson: hidden from guests/students and their real MCP tokens, visible to teachers.
    const privateNoteRes = await req('POST', '/api/teacher/notes', {
      cookie: teacher1.cookie,
      body: {
        title: 'Закрытый конспект матрицы',
        topic: 'Секретная тема',
        summary: 'Только для явного плана',
        content: '## Раздел\nТЕКСТ_ЗАКРЫТОГО_УРОКА_МАТРИЦЫ',
        isPublic: false,
      },
    });
    assert.equal(privateNoteRes.status, 201, privateNoteRes.text);
    const privateLessonId = privateNoteRes.json.note.id as string;

    assert.equal((await req('GET', `/api/notes/${encodeURIComponent(privateLessonId)}`)).status, 403);
    assert.equal(
      (await req('GET', `/api/notes/${encodeURIComponent(privateLessonId)}`, { cookie: student1.cookie })).status,
      403,
    );
    assert.equal(
      (await req('GET', `/api/notes/${encodeURIComponent(privateLessonId)}`, { cookie: student2.cookie })).status,
      403,
    );
    const anonCatalog = await req('GET', '/api/notes?slim=1');
    assert.equal(anonCatalog.status, 200);
    assert.ok(!anonCatalog.json.notes.some((n: { id: string }) => n.id === privateLessonId));

    for (const teacherCookie of [teacher1.cookie, teacher2.cookie]) {
      const teacherNote = await req('GET', `/api/notes/${encodeURIComponent(privateLessonId)}`, {
        cookie: teacherCookie,
      });
      assert.equal(teacherNote.status, 200, teacherNote.text);
      assert.ok(String(teacherNote.json.note.content).includes('ТЕКСТ_ЗАКРЫТОГО_УРОКА_МАТРИЦЫ'));
    }

    const s1LessonsBefore = await callMcpTool(mcpCall, s1Token, 'list_lessons');
    assert.equal(s1LessonsBefore.isError, undefined, toolText(s1LessonsBefore));
    const s1LessonIdsBefore = (s1LessonsBefore.structuredContent?.lessons || []).map(
      (lesson: { id: string }) => lesson.id,
    );
    assert.ok(!s1LessonIdsBefore.includes(privateLessonId));

    const s1PrivateBefore = await callMcpTool(mcpCall, s1Token, 'get_lesson', { id: privateLessonId });
    assert.equal(s1PrivateBefore.isError, true);
    const s1PrivateNoteBefore = await callMcpTool(mcpCall, s1Token, 'save_my_lesson_note', {
      lesson_id: privateLessonId,
      content: 'Нельзя до назначения в план',
    });
    assert.equal(s1PrivateNoteBefore.isError, true);

    // Explicit study-plan item grants student 1 only.
    const planRes = await req('POST', '/api/teacher/plans', {
      cookie: teacher1.cookie,
      body: {
        studentId: student1.user.id,
        title: 'План с закрытым уроком',
        items: [{ kind: 'lesson', lessonId: privateLessonId, title: 'Изучить закрытый урок' }],
      },
    });
    assert.equal(planRes.status, 201, planRes.text);

    assert.equal(
      (await req('GET', `/api/notes/${encodeURIComponent(privateLessonId)}`, { cookie: student1.cookie })).status,
      200,
    );
    assert.equal(
      (await req('GET', `/api/notes/${encodeURIComponent(privateLessonId)}`, { cookie: student2.cookie })).status,
      403,
    );

    const s1LessonsAfter = await callMcpTool(mcpCall, s1Token, 'list_lessons');
    assert.equal(s1LessonsAfter.isError, undefined, toolText(s1LessonsAfter));
    const s1LessonIdsAfter = (s1LessonsAfter.structuredContent?.lessons || []).map(
      (lesson: { id: string }) => lesson.id,
    );
    assert.ok(s1LessonIdsAfter.includes(privateLessonId));

    const s1PrivateAfter = await callMcpTool(mcpCall, s1Token, 'get_lesson', { id: privateLessonId });
    assert.equal(s1PrivateAfter.isError, undefined, toolText(s1PrivateAfter));
    assert.ok(
      String(s1PrivateAfter.structuredContent?.lesson?.content || '').includes('ТЕКСТ_ЗАКРЫТОГО_УРОКА_МАТРИЦЫ'),
    );

    const s1NoteCreate = await callMcpTool(mcpCall, s1Token, 'save_my_lesson_note', {
      lesson_id: privateLessonId,
      content: 'Личная заметка ученика 1',
      quote: 'ТЕКСТ_ЗАКРЫТОГО_УРОКА_МАТРИЦЫ',
    });
    assert.equal(s1NoteCreate.isError, undefined, toolText(s1NoteCreate));
    const s1NoteId = s1NoteCreate.structuredContent?.note?.id;

    const s1Notes = await callMcpTool(mcpCall, s1Token, 'list_my_lesson_notes');
    assert.equal(s1Notes.isError, undefined, toolText(s1Notes));
    const s1NoteList = s1Notes.structuredContent?.notes || [];
    assert.equal(s1NoteList.length, 1);
    assert.equal(s1NoteList[0].id, s1NoteId);
    assert.equal(s1NoteList[0].lesson_id, privateLessonId);

    const s2Lessons = await callMcpTool(mcpCall, s2Token, 'list_lessons');
    assert.equal(s2Lessons.isError, undefined, toolText(s2Lessons));
    const s2LessonIds = (s2Lessons.structuredContent?.lessons || []).map((lesson: { id: string }) => lesson.id);
    assert.ok(!s2LessonIds.includes(privateLessonId));
    const s2Private = await callMcpTool(mcpCall, s2Token, 'get_lesson', { id: privateLessonId });
    assert.equal(s2Private.isError, true);
    const s2PrivateNote = await callMcpTool(mcpCall, s2Token, 'save_my_lesson_note', {
      lesson_id: privateLessonId,
      content: 'Чужая закрытая заметка',
    });
    assert.equal(s2PrivateNote.isError, true);
    const s2Notes = await callMcpTool(mcpCall, s2Token, 'list_my_lesson_notes');
    assert.equal(s2Notes.isError, undefined, toolText(s2Notes));
    assert.equal((s2Notes.structuredContent?.notes || []).length, 0);

    // Private teacher content remains visible to linked/unlinked staff as shared curriculum.
    assert.equal(
      (await req('GET', `/api/notes/${encodeURIComponent(privateLessonId)}`, { cookie: teacher2.cookie })).status,
      200,
    );

    // Student MCP photo access is bound to the owning submission and token user.
    const hw = await createHomework(req, {
      cookie: teacher1.cookie,
      title: 'Работа с фото для матрицы доступа',
      gradingMode: 'mixed',
      allowAttachments: true,
      questions: [
        { id: 'q1', type: 'number', topic: 'Алгебра', prompt: 'Решите $x = 2$', answer: 2, maxPoints: 1 },
        { id: 'q2', type: 'open', topic: 'Геометрия', prompt: 'Опишите построение', maxPoints: 2 },
      ],
    });
    const assignRes = await req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: { studentId: student1.user.id, homeworkId: hw.json.id, maxAttempts: 2 },
    });
    assert.equal(assignRes.status, 201, assignRes.text);
    const assignmentId = assignRes.json.assignment.id as string;

    const upload = await uploadTestFile(req, {
      cookie: student1.cookie,
      bytes: VALID_PNG,
      fileName: 'student-private.png',
      mimeType: 'image/png',
      assignmentId,
      questionId: 'q2',
    });
    assert.equal(upload.status, 201, upload.text);
    const attachmentId = upload.json.attachment.id as string;

    const submitRes = await req('POST', `/api/assignments/${assignmentId}/submit`, {
      cookie: student1.cookie,
      body: { answers: { q1: 2, q2: 'Фото решения' }, attachmentIds: [attachmentId] },
    });
    assert.equal(submitRes.status, 201, submitRes.text);
    const submissionId = submitRes.json.submission.id as string;

    const ownPhoto = await callMcpTool(mcpCall, s1Token, 'get_my_submission_photo', {
      submission_id: submissionId,
      attachment_id: attachmentId,
    });
    assert.equal(ownPhoto.isError, undefined, toolText(ownPhoto));
    assert.equal(ownPhoto.structuredContent?.attachmentId, attachmentId);
    assert.equal(ownPhoto.structuredContent?.imageIncluded, true);

    const peerPhoto = await callMcpTool(mcpCall, s2Token, 'get_my_submission_photo', {
      submission_id: submissionId,
      attachment_id: attachmentId,
    });
    assert.equal(peerPhoto.isError, true);
    assert.ok(toolText(peerPhoto).includes('Работа не найдена'), toolText(peerPhoto));
  } finally {
    await env.cleanup();
  }
}, 30_000);

test('needs_revision hides answers and auto results while reviewed reveals or hides them per assignment across REST and MCP', async () => {
  const env = await createTestEnvironment({ prefix: 'anymath-access-matrix-results-' });
  const req = env.req;
  const mcpCall = createMcpCall(req);
  try {
    const { teacher1, student1 } = await bootstrapAccessUsers(req);
    const teacherToken = await issueMcpToken(req, teacher1.cookie, 'teacher-results-matrix');
    const studentToken = await issueMcpToken(req, student1.cookie, 'student-results-matrix');

    const mixedHomework = await createHomework(req, {
      cookie: teacher1.cookie,
      title: 'Видимость результатов после проверки',
      gradingMode: 'mixed',
      allowAttachments: false,
      questions: [
        { id: 'q1', type: 'number', topic: 'Алгебра', prompt: 'Решите $2x = 8$', answer: 4, maxPoints: 1 },
        {
          id: 'q2',
          type: 'open',
          topic: 'Геометрия',
          prompt: 'Докажите свойство',
          answer: 'Секретный эталонный ответ',
          rubric: 'Секретный критерий проверки',
          modelAnswer: 'Секретное эталонное решение',
          maxPoints: 2,
        },
      ],
    });

    const assignmentRes = await req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: {
        studentId: student1.user.id,
        homeworkId: mixedHomework.json.id,
        titleOverride: 'Проверка видимости',
        maxAttempts: 2,
      },
    });
    assert.equal(assignmentRes.status, 201, assignmentRes.text);
    const assignmentId = assignmentRes.json.assignment.id as string;

    const submitRes = await req('POST', `/api/assignments/${assignmentId}/submit`, {
      cookie: student1.cookie,
      body: { answers: { q1: 3, q2: 'Первая версия доказательства' } },
    });
    assert.equal(submitRes.status, 201, submitRes.text);
    const submissionId = submitRes.json.submission.id as string;

    // Linked teacher uses a real personal MCP token to review and return the work.
    const needsRevisionRes = await callMcpTool(mcpCall, teacherToken, 'review_submission', {
      submission_id: submissionId,
      reviews: [
        {
          question_id: 'q2',
          verdict: 'revision',
          points: 1,
          max_points: 2,
          comment_md: 'Добавьте обоснование шага',
        },
      ],
      status: 'needs_revision',
      summary_comment: 'Нужна доработка',
    });
    assert.equal(needsRevisionRes.isError, undefined, toolText(needsRevisionRes));
    const needsRevisionPayload = needsRevisionRes.structuredContent || {};
    assert.equal(needsRevisionPayload.status, 'needs_revision');
    assert.equal(needsRevisionPayload.manualScore, 1);
    assert.equal(needsRevisionPayload.maxScore, 3);
    assert.equal(needsRevisionPayload.summaryComment, 'Нужна доработка');

    // REST list/detail on needs_revision: feedback visible, answers/results/auto-score hidden.
    const needsListRes = await req('GET', '/api/me/submissions', { cookie: student1.cookie });
    assert.equal(needsListRes.status, 200);
    const needsListRow = needsListRes.json.submissions.find((s: { id: string }) => s.id === submissionId);
    assert.ok(needsListRow);
    assert.equal(needsListRow.status, 'needs_revision');
    assert.equal(needsListRow.autoScore, null);
    assert.equal(needsListRow.manualScore, 1);
    assert.equal(needsListRow.maxScore, 3);
    assert.equal(needsListRow.summaryComment, 'Нужна доработка');

    const needsDetailRes = await req('GET', `/api/submissions/${submissionId}`, { cookie: student1.cookie });
    assert.equal(needsDetailRes.status, 200);
    assert.equal(needsDetailRes.json.submission.status, 'needs_revision');
    assert.equal(needsDetailRes.json.submission.answersVisible, false);
    assert.equal(needsDetailRes.json.submission.results, null);
    assert.equal(needsDetailRes.json.submission.autoScore, null);
    assert.equal(needsDetailRes.json.submission.manualScore, 1);
    assert.equal(needsDetailRes.json.submission.summaryComment, 'Нужна доработка');
    assert.equal(needsDetailRes.json.reviews.length, 1);
    assert.equal(needsDetailRes.json.reviews[0].commentMd, 'Добавьте обоснование шага');
    assert.equal('answer' in needsDetailRes.json.homework.questions[1], false);
    assert.equal('rubric' in needsDetailRes.json.homework.questions[1], false);

    // MCP list/detail on needs_revision mirrors REST.
    const needsMcpList = await callMcpTool(mcpCall, studentToken, 'list_my_submissions', {
      assignment_id: assignmentId,
    });
    assert.equal(needsMcpList.isError, undefined, toolText(needsMcpList));
    const needsMcpRows = needsMcpList.structuredContent?.submissions || [];
    const needsMcpRow = needsMcpRows.find((s: { id: string }) => s.id === submissionId);
    assert.ok(needsMcpRow);
    assert.equal(needsMcpRow.status, 'needs_revision');
    assert.equal(needsMcpRow.auto_score, null);
    assert.equal(needsMcpRow.manual_score, 1);
    assert.equal(needsMcpRow.max_score, 3);
    assert.equal(needsMcpRow.summary_comment, 'Нужна доработка');

    const needsMcpDetail = await callMcpTool(mcpCall, studentToken, 'get_my_submission', {
      submission_id: submissionId,
    });
    assert.equal(needsMcpDetail.isError, undefined, toolText(needsMcpDetail));
    const needsMcpSubmission = needsMcpDetail.structuredContent?.submission || {};
    assert.equal(needsMcpSubmission.status, 'needs_revision');
    assert.equal(needsMcpSubmission.answers_visible, false);
    assert.equal(needsMcpSubmission.results, null);
    assert.equal(needsMcpSubmission.auto_score, null);
    assert.equal(needsMcpSubmission.manual_score, 1);
    assert.equal(needsMcpSubmission.summary_comment, 'Нужна доработка');
    const needsMcpReviews = needsMcpDetail.structuredContent?.reviews || [];
    assert.equal(needsMcpReviews.length, 1);
    assert.equal(needsMcpReviews[0].comment_md, 'Добавьте обоснование шага');
    const needsMcpQuestions = needsMcpDetail.structuredContent?.homework?.questions || [];
    assert.equal('answer' in needsMcpQuestions[1], false);
    assert.equal('rubric' in needsMcpQuestions[1], false);
    assert.equal('modelAnswer' in needsMcpQuestions[1], false);

    // Finalize as reviewed via the same real teacher token.
    const reviewedRes = await callMcpTool(mcpCall, teacherToken, 'review_submission', {
      submission_id: submissionId,
      reviews: [
        {
          question_id: 'q2',
          verdict: 'correct',
          points: 2,
          max_points: 2,
          comment_md: 'Зачтено',
        },
      ],
      status: 'reviewed',
      summary_comment: 'Проверено',
    });
    assert.equal(reviewedRes.isError, undefined, toolText(reviewedRes));
    assert.equal(reviewedRes.structuredContent?.status, 'reviewed');
    assert.equal(reviewedRes.structuredContent?.manualScore, 2);
    assert.equal(reviewedRes.structuredContent?.maxScore, 3);

    // REST reviewed: answers/results/auto-score become visible, rubric stays hidden.
    const reviewedListRes = await req('GET', '/api/me/submissions', { cookie: student1.cookie });
    assert.equal(reviewedListRes.status, 200);
    const reviewedListRow = reviewedListRes.json.submissions.find((s: { id: string }) => s.id === submissionId);
    assert.ok(reviewedListRow);
    assert.equal(reviewedListRow.status, 'reviewed');
    assert.equal(reviewedListRow.autoScore, 0);
    assert.equal(reviewedListRow.manualScore, 2);
    assert.equal(reviewedListRow.summaryComment, 'Проверено');

    const reviewedDetailRes = await req('GET', `/api/submissions/${submissionId}`, {
      cookie: student1.cookie,
    });
    assert.equal(reviewedDetailRes.status, 200);
    assert.equal(reviewedDetailRes.json.submission.status, 'reviewed');
    assert.equal(reviewedDetailRes.json.submission.answersVisible, true);
    assert.equal(reviewedDetailRes.json.submission.results.q1, false);
    assert.equal(reviewedDetailRes.json.submission.autoScore, 0);
    assert.equal(reviewedDetailRes.json.submission.manualScore, 2);
    assert.equal(reviewedDetailRes.json.submission.summaryComment, 'Проверено');
    assert.equal(reviewedDetailRes.json.homework.questions[0].answer, 4);
    assert.equal('rubric' in reviewedDetailRes.json.homework.questions[1], false);
    assert.equal('modelAnswer' in reviewedDetailRes.json.homework.questions[1], false);

    // MCP reviewed: same visibility and score fields.
    const reviewedMcpList = await callMcpTool(mcpCall, studentToken, 'list_my_submissions', {
      assignment_id: assignmentId,
    });
    assert.equal(reviewedMcpList.isError, undefined, toolText(reviewedMcpList));
    const reviewedMcpRows = reviewedMcpList.structuredContent?.submissions || [];
    const reviewedMcpRow = reviewedMcpRows.find((s: { id: string }) => s.id === submissionId);
    assert.ok(reviewedMcpRow);
    assert.equal(reviewedMcpRow.status, 'reviewed');
    assert.equal(reviewedMcpRow.auto_score, 0);
    assert.equal(reviewedMcpRow.manual_score, 2);
    assert.equal(reviewedMcpRow.summary_comment, 'Проверено');

    const reviewedMcpDetail = await callMcpTool(mcpCall, studentToken, 'get_my_submission', {
      submission_id: submissionId,
    });
    assert.equal(reviewedMcpDetail.isError, undefined, toolText(reviewedMcpDetail));
    const reviewedMcpSubmission = reviewedMcpDetail.structuredContent?.submission || {};
    assert.equal(reviewedMcpSubmission.status, 'reviewed');
    assert.equal(reviewedMcpSubmission.answers_visible, true);
    assert.equal(reviewedMcpSubmission.results.q1, false);
    assert.equal(reviewedMcpSubmission.auto_score, 0);
    assert.equal(reviewedMcpSubmission.manual_score, 2);
    assert.equal(reviewedMcpSubmission.summary_comment, 'Проверено');
    const reviewedMcpHomework = reviewedMcpDetail.structuredContent?.homework || { questions: [] };
    assert.equal(reviewedMcpHomework.questions[0].answer, 4);
    assert.equal('rubric' in reviewedMcpHomework.questions[1], false);
    assert.equal('modelAnswer' in reviewedMcpHomework.questions[1], false);

    // show_answers_after_review=false keeps answers/results hidden after review, but REST returns
    // the reviewed auto score; MCP must match that score visibility while still hiding answers.
    const hiddenHomework = await createHomework(req, {
      cookie: teacher1.cookie,
      title: 'Скрытые ответы после проверки',
      gradingMode: 'auto',
      allowAttachments: false,
      questions: [
        { id: 'q1', type: 'number', topic: 'Арифметика', prompt: 'Вычислите $2 + 2$', answer: 4, maxPoints: 2 },
      ],
    });
    const hiddenAssignmentRes = await req('POST', '/api/teacher/assignments', {
      cookie: teacher1.cookie,
      body: {
        studentId: student1.user.id,
        homeworkId: hiddenHomework.json.id,
        titleOverride: 'Скрытые ответы',
        showAnswersAfterReview: false,
      },
    });
    assert.equal(hiddenAssignmentRes.status, 201, hiddenAssignmentRes.text);
    const hiddenAssignmentId = hiddenAssignmentRes.json.assignment.id as string;

    const hiddenSubmitRes = await req('POST', `/api/assignments/${hiddenAssignmentId}/submit`, {
      cookie: student1.cookie,
      body: { answers: { q1: 4 } },
    });
    assert.equal(hiddenSubmitRes.status, 201, hiddenSubmitRes.text);
    assert.equal(hiddenSubmitRes.json.submission.status, 'reviewed');
    assert.equal(hiddenSubmitRes.json.submission.autoScore, 2);
    assert.equal(hiddenSubmitRes.json.submission.answersVisible, false);
    const hiddenSubmissionId = hiddenSubmitRes.json.submission.id as string;

    const hiddenListRes = await req('GET', '/api/me/submissions', { cookie: student1.cookie });
    assert.equal(hiddenListRes.status, 200);
    const hiddenListRow = hiddenListRes.json.submissions.find((s: { id: string }) => s.id === hiddenSubmissionId);
    assert.ok(hiddenListRow);
    assert.equal(hiddenListRow.status, 'reviewed');
    assert.equal(hiddenListRow.autoScore, 2);
    assert.equal(hiddenListRow.manualScore, 2);

    const hiddenDetailRes = await req('GET', `/api/submissions/${hiddenSubmissionId}`, {
      cookie: student1.cookie,
    });
    assert.equal(hiddenDetailRes.status, 200);
    assert.equal(hiddenDetailRes.json.submission.answersVisible, false);
    assert.equal(hiddenDetailRes.json.submission.results, null);
    assert.equal(hiddenDetailRes.json.submission.autoScore, 2);
    assert.equal(hiddenDetailRes.json.submission.manualScore, 2);
    assert.equal('answer' in hiddenDetailRes.json.homework.questions[0], false);

    const hiddenMcpList = await callMcpTool(mcpCall, studentToken, 'list_my_submissions', {
      assignment_id: hiddenAssignmentId,
    });
    assert.equal(hiddenMcpList.isError, undefined, toolText(hiddenMcpList));
    const hiddenMcpRows = hiddenMcpList.structuredContent?.submissions || [];
    const hiddenMcpRow = hiddenMcpRows.find((s: { id: string }) => s.id === hiddenSubmissionId);
    assert.ok(hiddenMcpRow);
    assert.equal(hiddenMcpRow.status, 'reviewed');
    assert.equal(hiddenMcpRow.auto_score, 2);
    assert.equal(hiddenMcpRow.manual_score, 2);

    const hiddenMcpDetail = await callMcpTool(mcpCall, studentToken, 'get_my_submission', {
      submission_id: hiddenSubmissionId,
    });
    assert.equal(hiddenMcpDetail.isError, undefined, toolText(hiddenMcpDetail));
    const hiddenMcpSubmission = hiddenMcpDetail.structuredContent?.submission || {};
    assert.equal(hiddenMcpSubmission.status, 'reviewed');
    assert.equal(hiddenMcpSubmission.answers_visible, false);
    assert.equal(hiddenMcpSubmission.results, null);
    assert.equal(hiddenMcpSubmission.auto_score, 2);
    assert.equal(hiddenMcpSubmission.manual_score, 2);
    const hiddenMcpQuestions = hiddenMcpDetail.structuredContent?.homework?.questions || [];
    assert.equal('answer' in hiddenMcpQuestions[0], false);
  } finally {
    await env.cleanup();
  }
}, 30_000);
