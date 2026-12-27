import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { MINIMAL_PDF, applyAuth, loginTeacherViaUi, markOnboardingDone } from './support/helpers.ts';

const journey = {
  createdTitle: '',
  createdId: '',
  assignedTitle: '',
  assignmentId: '',
  homeworkTitle: '',
  submissionId: '',
  resubmissionId: '',
  studentAnswer: '',
  correctedAnswer: '',
  questionRevisionComment: '',
  summaryRevisionComment: '',
  questionFinalComment: '',
  summaryFinalComment: '',
  lessonNoteText: '',
  chatMessage: '',
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(() => {
  const tag = `${test.info().project.name}-${randomUUID().slice(0, 8)}`;
  journey.createdTitle = `E2E контрольная ${tag}`;
  journey.createdId = '';
  journey.assignedTitle = `Назначение E2E ${tag}`;
  journey.assignmentId = '';
  journey.homeworkTitle = '';
  journey.submissionId = '';
  journey.resubmissionId = '';
  journey.studentAnswer = `x = 7, перенос слагаемых (${tag})`;
  journey.correctedAnswer = `x = 7, проверка: 2 * 7 + 4 = 18 (${tag})`;
  journey.questionRevisionComment = `Проверьте перенос слагаемых (${tag}).`;
  journey.summaryRevisionComment = `Вернул на доработку: проверьте шаги (${tag}).`;
  journey.questionFinalComment = `Верное решение после исправления (${tag}).`;
  journey.summaryFinalComment = `Работа зачтена (${tag}).`;
  journey.lessonNoteText = `Личная заметка к уроку: знаменатель не равен нулю (${tag}).`;
  journey.chatMessage = `Подскажите, пожалуйста, по работе ${tag}: как проверить ответ?`;
});

test('1. teacher signs in and creates a homework with an open question', async ({ page }) => {
  await markOnboardingDone(page.context());
  await loginTeacherViaUi(page);
  await expect(page.getByRole('link', { name: 'Открыть профиль и настройки' })).toContainText('Мария Петровна');

  await page.goto('/teacher/homeworks');
  await expect(page.getByRole('button', { name: 'Новая работа' })).toBeVisible();
  await page.getByRole('button', { name: 'Новая работа' }).click();
  await expect(page.getByRole('heading', { name: 'Новая работа' })).toBeVisible();

  await page.getByRole('tab', { name: 'JSON' }).click();
  const homeworkPayload = {
    title: journey.createdTitle,
    description: 'Синтетическая работа для сквозного сценария.',
    isPublic: true,
    allowAttachments: true,
    questions: [
      {
        id: 'q1',
        type: 'open',
        topic: 'Алгебра',
        prompt: 'Решите уравнение $2x + 4 = 18$ и объясните шаги.',
        answer: '$x = 7$',
        rubric: '2 балла за верное решение и проверку.',
        maxPoints: 2,
      },
    ],
  };
  await page.getByLabel('JSON работы').fill(JSON.stringify(homeworkPayload, null, 2));

  const [publishResponse] = await Promise.all([
    page.waitForResponse(
      (response) => response.url().endsWith('/api/teacher/homework') && response.request().method() === 'POST',
    ),
    page.locator('.editor-json__actions').getByRole('button', { name: 'Опубликовать' }).click(),
  ]);
  expect(publishResponse.status(), await publishResponse.text()).toBe(201);
  const published = (await publishResponse.json()) as { id: string; homework: { title: string } };
  expect(published.homework.title).toBe(journey.createdTitle);
  journey.createdId = published.id;
  expect(journey.createdId).toBeTruthy();

  await expect(page.getByText('Работа опубликована')).toBeVisible();
  const createdRow = page.locator('.admin-hw__row').filter({ hasText: journey.createdTitle });
  await expect(createdRow).toBeVisible();
  await expect(createdRow).toContainText('С решением');

  const saved = await page.request.get('/api/teacher/homework');
  expect(saved.ok()).toBeTruthy();
  const savedBody = (await saved.json()) as {
    homeworks: Array<{
      id: string;
      title: string;
      is_public: boolean;
      data: { questions: Array<{ type: string }> };
    }>;
  };
  const stored = savedBody.homeworks.find((item) => item.id === journey.createdId);
  expect(stored?.title).toBe(journey.createdTitle);
  expect(stored?.is_public).toBe(true);
  expect(stored?.data.questions[0]?.type).toBe('open');
});

test('2. teacher assigns a published homework to a linked student', async ({ page, request }) => {
  await applyAuth(page.context(), request, 'teacher');
  await page.goto('/teacher/students/dev-student-2');
  await expect(page.getByRole('heading', { name: 'Иван Кузнецов' })).toBeVisible();

  const panel = page.getByRole('region', { name: 'Назначить домашнюю работу' });
  await expect(panel).toBeVisible();
  await panel.locator('.app-select__trigger').click();
  await page.locator('.app-select__item', { hasText: journey.createdTitle }).click();
  await panel.getByLabel('Своё название').fill(journey.assignedTitle);

  const [assignResponse] = await Promise.all([
    page.waitForResponse(
      (response) => response.url().endsWith('/api/teacher/assignments') && response.request().method() === 'POST',
    ),
    panel.getByRole('button', { name: 'Назначить работу' }).click(),
  ]);
  expect(assignResponse.status(), await assignResponse.text()).toBe(201);
  const assigned = (await assignResponse.json()) as { assignment: { id: string; title: string } };
  journey.assignmentId = assigned.assignment.id;
  journey.homeworkTitle = journey.assignedTitle;
  expect(journey.assignmentId).toBeTruthy();
  expect(assigned.assignment.title).toBe(journey.assignedTitle);

  await expect(page.getByText('Работа назначена ученику')).toBeVisible();
  await expect(panel.locator('.teacher-flat-row__title').filter({ hasText: journey.assignedTitle })).toBeVisible();
});

test('3. student draft survives a reload and is restored from the server on a fresh session', async ({
  page,
  request,
  browser,
}) => {
  await applyAuth(page.context(), request, 'student2');
  await page.goto(`/assignment/${journey.assignmentId}`);
  await expect(page.getByRole('heading', { name: journey.homeworkTitle })).toBeVisible();

  const answerInput = page.locator('[data-question-id="q1"] textarea');
  await expect(answerInput).toBeVisible();
  const draftUrl = `**/api/assignments/${journey.assignmentId}/draft`;
  const retrySave = page.getByRole('button', { name: 'Повторить сохранение' });
  await page.route(draftUrl, (route) => route.abort(), { times: 1 });
  await answerInput.fill('x = 7');
  await expect(page.getByRole('status').filter({ hasText: 'Черновик не синхронизирован' })).toBeVisible();
  await expect(answerInput).toHaveValue('x = 7');
  const [manualSave] = await Promise.all([page.waitForResponse(draftUrl), retrySave.click()]);
  expect(manualSave.ok()).toBe(true);
  expect(manualSave.request().postDataJSON().answers.q1).toBe('x = 7');
  await expect(page.getByText('Черновик сохранён')).toBeVisible();

  await page.route(draftUrl, (route) => route.abort(), { times: 1 });
  await answerInput.fill(journey.studentAnswer);
  await expect(retrySave).toBeVisible();
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      response.url().endsWith(`/api/assignments/${journey.assignmentId}/draft`),
  );
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  expect((await saved).ok()).toBe(true);
  await expect(page.getByText('Черновик сохранён')).toBeVisible({ timeout: 15_000 });

  await page.reload();
  await expect(page.getByRole('heading', { name: journey.homeworkTitle })).toBeVisible();
  await expect(page.locator('[data-question-id="q1"] textarea')).toHaveValue(journey.studentAnswer);

  // Fresh context keeps only the session cookie (no localStorage), proving server draft restore.
  const freshContext = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    viewport: page.viewportSize(),
    isMobile: (page.viewportSize()?.width ?? 1440) <= 768,
    hasTouch: (page.viewportSize()?.width ?? 1440) <= 768,
  });
  await markOnboardingDone(freshContext);
  await freshContext.addCookies(await page.context().cookies());
  const freshPage = await freshContext.newPage();
  await freshPage.goto(`/assignment/${journey.assignmentId}`);
  await expect(freshPage.getByRole('heading', { name: journey.homeworkTitle })).toBeVisible();
  await expect(freshPage.locator('[data-question-id="q1"] textarea')).toHaveValue(journey.studentAnswer);
  await freshContext.close();
});

test('4. upload keeps submit disabled while in flight, then the student submits with a PDF attachment', async ({
  page,
  request,
}, testInfo) => {
  await applyAuth(page.context(), request, 'student2');
  await page.goto(`/assignment/${journey.assignmentId}`);
  await expect(page.getByRole('heading', { name: journey.homeworkTitle })).toBeVisible();
  await page.locator('[data-question-id="q1"] textarea').fill(journey.studentAnswer);

  const pdfPath = testInfo.outputPath('solution.pdf');
  writeFileSync(pdfPath, MINIMAL_PDF, 'latin1');

  let releaseUpload!: () => void;
  const uploadGate = new Promise<void>((resolve) => {
    releaseUpload = resolve;
  });
  const uploadStarted = page.waitForRequest('**/api/media/upload');
  await page.route('**/api/media/upload', async (route) => {
    await uploadGate;
    await route.continue();
  });

  const fileInput = page.locator('.solution-upload-card input[type="file"]');
  await fileInput.setInputFiles(pdfPath);
  await uploadStarted;

  const submitButton = page.locator('.submit-bar button[type="submit"]');
  await expect(submitButton).toBeDisabled();
  await expect(submitButton).toHaveText('Загружаем файлы…');
  await expect(page.getByText('Загружаем файлы, отправка откроется после завершения…')).toBeVisible();

  releaseUpload();
  await expect(page.locator('.uploader__card-name', { hasText: 'solution.pdf' })).toBeVisible();
  await expect(submitButton).toBeEnabled();
  await expect(submitButton).toHaveText('Отправить ответы');
  await page.unroute('**/api/media/upload');

  // Commit on the real server, then lose the response before the browser sees it.
  const submitUrl = `**/api/assignments/${journey.assignmentId}/submit`;
  let committedId = '';
  let firstKey = '';
  await page.route(
    submitUrl,
    async (route) => {
      firstKey = route.request().headers()['idempotency-key'];
      const committed = await route.fetch();
      expect(committed.status(), await committed.text()).toBe(201);
      committedId = (await committed.json()).submission.id;
      await route.abort();
    },
    { times: 1 },
  );
  await submitButton.click();
  const retrySubmit = page.getByRole('button', { name: 'Повторить', exact: true });
  await expect(retrySubmit).toBeVisible();
  await expect(page.locator('[data-question-id="q1"] textarea')).toHaveValue(journey.studentAnswer);
  await expect(page.locator('.uploader__card-name', { hasText: 'solution.pdf' })).toBeVisible();
  expect(firstKey).toBeTruthy();
  const [submitResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().includes(`/api/assignments/${journey.assignmentId}/submit`) &&
        response.request().method() === 'POST',
    ),
    retrySubmit.click(),
  ]);
  expect(submitResponse.status(), await submitResponse.text()).toBeLessThan(300);
  expect(submitResponse.request().headers()['idempotency-key']).toBe(firstKey);
  const submitted = (await submitResponse.json()) as { idempotent: boolean; submission: { id: string } };
  expect(submitted.idempotent).toBe(true);
  expect(submitted.submission.id).toBe(committedId);
  journey.submissionId = submitted.submission.id;
  expect(journey.submissionId).toBeTruthy();

  await expect(page.getByRole('heading', { name: 'Работа отправлена' })).toBeVisible();
  await expect(page.getByText('Прикреплено файлов: 1.')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const detail = await page.request.get(`/api/assignments/${journey.assignmentId}`);
  expect(await detail.json()).toMatchObject({
    assignment: { attemptsUsed: 1 },
    submissions: [{ id: committedId, attemptNo: 1 }],
    draft: { updatedAt: null },
  });
  await page.getByRole('button', { name: 'Открыть отправленную работу' }).click();
  await expect(page.getByRole('heading', { name: journey.homeworkTitle })).toBeVisible();
  await expect(page.locator('.review-head .status-pill')).toContainText('На проверке');
  await expect(page.locator('.review-pdf-row', { hasText: 'solution.pdf' })).toBeVisible();
});

test('5. teacher opens the submission and returns it for revision with feedback', async ({ page, request }) => {
  await applyAuth(page.context(), request, 'teacher');
  await page.goto('/teacher/queue');
  const queueRow = page.locator('.queue-row__btn').filter({ hasText: journey.homeworkTitle }).first();
  await expect(queueRow).toBeVisible({ timeout: 15_000 });
  await queueRow.click();
  await expect(page.getByRole('heading', { name: journey.homeworkTitle })).toBeVisible();
  await expect(page.locator('.split-review__sub')).toContainText('Иван Кузнецов');

  await expect(page.locator('.split-question__index')).toContainText('Задание 1');
  await page
    .getByRole('group', { name: 'Вердикт по заданию' })
    .getByRole('button', { name: 'На доработку', exact: true })
    .click();
  await page.locator('#review-question-comment').fill(journey.questionRevisionComment);
  await page.locator('#review-summary-comment').fill(journey.summaryRevisionComment);

  const [saveResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().includes(`/api/teacher/submissions/${journey.submissionId}/review`) &&
        response.request().method() === 'POST',
    ),
    page.getByRole('button', { name: 'Сохранить оценку' }).click(),
  ]);
  expect(saveResponse.ok(), await saveResponse.text()).toBeTruthy();
  await expect(page.locator('.split-grade-actions')).toContainText('Оценка сохранена');

  const [finalizeResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().includes(`/api/teacher/submissions/${journey.submissionId}/finalize`) &&
        response.request().method() === 'POST',
    ),
    page.getByRole('button', { name: 'Вернуть на доработку' }).click(),
  ]);
  expect(finalizeResponse.ok(), await finalizeResponse.text()).toBeTruthy();
  await expect(page.getByText('Работа возвращена на доработку')).toBeVisible();
  await expect(page.locator('.split-review__topbar .teacher-status')).toContainText('На доработке');
});

test('6. student revises and resubmits, then teacher finalizes as reviewed', async ({ page, request, browser }) => {
  await applyAuth(page.context(), request, 'student2');
  await page.goto(`/submission/${journey.submissionId}`);
  await expect(page.getByRole('heading', { name: journey.homeworkTitle })).toBeVisible();
  await expect(page.locator('.review-head .status-pill')).toContainText('На доработке');
  await expect(page.locator('.review-view').getByText(journey.summaryRevisionComment)).toBeVisible();
  await expect(page.locator('.review-view').getByText(journey.questionRevisionComment)).toBeVisible();

  await page.getByRole('button', { name: 'Исправить и отправить заново' }).click();
  await expect(page).toHaveURL(new RegExp(`/assignment/${journey.assignmentId}`));
  await expect(page.getByText(/Доработка после попытки 1\./)).toBeVisible();
  const revisionAnswer = page.locator('[data-question-id="q1"] textarea');
  await expect(revisionAnswer).toHaveValue(journey.studentAnswer);
  await revisionAnswer.fill(journey.correctedAnswer);

  const submitButton = page.locator('.submit-bar button[type="submit"]');
  await expect(submitButton).toHaveText('Отправить заново');
  const [resubmitResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().includes(`/api/assignments/${journey.assignmentId}/submit`) &&
        response.request().method() === 'POST',
    ),
    submitButton.click(),
  ]);
  expect(resubmitResponse.status(), await resubmitResponse.text()).toBeLessThan(300);
  const resubmitted = (await resubmitResponse.json()) as { submission: { id: string } };
  journey.resubmissionId = resubmitted.submission.id;
  expect(journey.resubmissionId).toBeTruthy();
  await expect(page.getByRole('heading', { name: 'Работа отправлена' })).toBeVisible();

  const teacherContext = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    viewport: page.viewportSize(),
    isMobile: (page.viewportSize()?.width ?? 1440) <= 768,
    hasTouch: (page.viewportSize()?.width ?? 1440) <= 768,
  });
  await applyAuth(teacherContext, request, 'teacher');
  const teacherPage = await teacherContext.newPage();
  await teacherPage.goto(`/teacher/submissions/${journey.resubmissionId}`);
  await expect(teacherPage.getByRole('heading', { name: journey.homeworkTitle })).toBeVisible();
  await expect(teacherPage.getByText('Попытка 2').first()).toBeVisible();

  await teacherPage
    .getByRole('group', { name: 'Вердикт по заданию' })
    .getByRole('button', { name: 'Верно', exact: true })
    .click();
  await teacherPage.locator('#review-question-comment').fill(journey.questionFinalComment);
  await teacherPage.locator('#review-summary-comment').fill(journey.summaryFinalComment);
  const [finalizeResponse] = await Promise.all([
    teacherPage.waitForResponse(
      (response) =>
        response.url().includes(`/api/teacher/submissions/${journey.resubmissionId}/finalize`) &&
        response.request().method() === 'POST',
    ),
    teacherPage.getByRole('button', { name: 'Завершить проверку' }).click(),
  ]);
  expect(finalizeResponse.ok(), await finalizeResponse.text()).toBeTruthy();
  await expect(teacherPage.getByText('Проверка завершена')).toBeVisible();
  await expect(teacherPage.locator('.split-review__topbar .teacher-status')).toContainText('Проверено');
  await teacherContext.close();

  await page.goto(`/submission/${journey.resubmissionId}`);
  await expect(page.getByRole('heading', { name: journey.homeworkTitle })).toBeVisible();
  await expect(page.locator('.review-head .status-pill')).toContainText('Проверено');
  await expect(page.locator('.review-score-value')).toContainText('из');
  await expect(page.locator('.review-view').getByText(journey.summaryFinalComment)).toBeVisible();
  await expect(page.locator('.review-view').getByText(journey.questionFinalComment)).toBeVisible();
});

test('7. lesson resizes on desktop and stores a personal selection note for the student', async ({ page, request }) => {
  await applyAuth(page.context(), request, 'student');
  const viewportWidth = page.viewportSize()?.width ?? 1440;
  const isMobileProject = viewportWidth <= 768;

  await page.goto('/notes/initial-note-01');
  await expect(page.getByRole('heading', { name: 'Дроби и проценты' })).toBeVisible();

  const handles = page.getByRole('separator', { name: 'Изменить ширину текста урока' });
  if (isMobileProject) {
    await expect(handles).toHaveCount(0);
  } else {
    await expect(handles).toHaveCount(2);
    const rightHandle = page.locator('[data-resize-side="right"]');
    const initialWidth = Number(await rightHandle.getAttribute('aria-valuenow'));
    expect(initialWidth).toBeGreaterThanOrEqual(600);
    await rightHandle.focus();
    await rightHandle.press('ArrowRight');
    await expect(rightHandle).toHaveAttribute('aria-valuenow', String(initialWidth + 24));

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Дроби и проценты' })).toBeVisible();
    const persistedHandle = page.locator('[data-resize-side="right"]');
    await expect(persistedHandle).toHaveAttribute('aria-valuenow', String(initialWidth + 24));
    await persistedHandle.focus();
    await persistedHandle.press('Home');
    await expect(persistedHandle).toHaveAttribute('aria-valuenow', String(initialWidth));
  }

  await page.getByRole('button', { name: /^Заметки/ }).click();
  const drawer = page.locator('.note-notes-drawer');
  await expect(drawer).toBeVisible();

  const quoteParagraph = page.locator('.note-body p').filter({ hasText: 'Знаменатель дроби не равен нулю' }).first();
  await quoteParagraph.scrollIntoViewIfNeeded();
  await quoteParagraph.selectText();
  const addNoteButton = page.getByRole('button', { name: 'Добавить заметку' });
  await expect(addNoteButton).toBeVisible();
  await addNoteButton.click();

  const composer = page.getByRole('dialog', { name: 'Новая заметка к выделенному тексту' });
  await expect(composer).toBeVisible();
  await composer.getByLabel('Текст заметки').fill(journey.lessonNoteText);
  await composer.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(composer).toBeHidden();
  await expect(page.getByRole('button', { name: /^Заметки · \d+/ })).toBeVisible();
  await expect(drawer.getByText(journey.lessonNoteText)).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Дроби и проценты' })).toBeVisible();
  await page.getByRole('button', { name: /^Заметки/ }).click();
  const reloadedDrawer = page.locator('.note-notes-drawer');
  await expect(reloadedDrawer.getByText(journey.lessonNoteText)).toBeVisible();
  if (!isMobileProject) {
    await expect(page.getByRole('button', { name: /^Заметка \d+:/ }).first()).toBeVisible();
  }
});

test('8. student chat carries the assignment context and the teacher sees it', async ({ page, request, browser }) => {
  await applyAuth(page.context(), request, 'student2');
  await page.goto(`/assignment/${journey.assignmentId}`);
  await expect(page.getByRole('heading', { name: journey.homeworkTitle })).toBeVisible();

  await page.getByRole('link', { name: 'Обсудить в чате' }).click();
  await expect(page).toHaveURL(/\/messages\?.*ctxType=assignment/);

  const composerContext = page.getByRole('region', { name: 'Прикреплённый материал' });
  await expect(composerContext).toBeVisible();
  await expect(composerContext).toContainText(journey.homeworkTitle);

  await page.locator('#chat-composer-textarea').fill(journey.chatMessage);
  await page.getByRole('button', { name: 'Отправить сообщение' }).click();

  const studentMessage = page.locator('.chat-msg').filter({ hasText: journey.chatMessage }).first();
  await expect(studentMessage).toBeVisible();
  const studentCard = studentMessage.locator('.chat-context-card--message');
  await expect(studentCard).toContainText(journey.homeworkTitle);
  await expect(studentCard).toHaveAttribute('href', new RegExp(`/assignment/${journey.assignmentId}`));

  const teacherContext = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    viewport: page.viewportSize(),
    isMobile: (page.viewportSize()?.width ?? 1440) <= 768,
    hasTouch: (page.viewportSize()?.width ?? 1440) <= 768,
  });
  await applyAuth(teacherContext, request, 'teacher');
  const teacherPage = await teacherContext.newPage();
  await teacherPage.goto('/teacher/messages?peer=dev-student-2');
  const teacherMessage = teacherPage.locator('.chat-msg').filter({ hasText: journey.chatMessage }).first();
  await expect(teacherMessage).toBeVisible({ timeout: 15_000 });
  await expect(teacherMessage.locator('.chat-context-card--message')).toContainText(journey.homeworkTitle);
  await teacherContext.close();
});

test('9. a changed public answer starts a new submission, then a lost response replays it', async ({ page }) => {
  await page.goto(`/homework/${journey.createdId}`);
  const answer = page.locator('[data-question-id="q1"] textarea');
  const submit = page.locator('.submit-bar button[type="submit"]');
  const retry = page.getByRole('button', { name: 'Повторить', exact: true });
  const url = '**/api/submit';
  await answer.fill(journey.studentAnswer);
  await page.route(url, (route) => route.abort(), { times: 1 });
  const [first] = await Promise.all([page.waitForRequest(url), submit.click()]);
  await expect(retry).toBeVisible();
  await answer.fill(journey.correctedAnswer);

  let committedId = '';
  await page.route(
    url,
    async (route) => {
      const response = await route.fetch();
      expect(response.status(), await response.text()).toBe(201);
      committedId = (await response.json()).submissionId;
      await route.abort();
    },
    { times: 1 },
  );
  const [changed] = await Promise.all([page.waitForRequest(url), retry.click()]);
  expect(changed.postDataJSON().answers.q1).toBe(journey.correctedAnswer);
  expect(changed.headers()['idempotency-key']).not.toBe(first.headers()['idempotency-key']);
  await expect(retry).toBeVisible();
  const [replay] = await Promise.all([page.waitForResponse(url), retry.click()]);
  expect(replay.request().headers()['idempotency-key']).toBe(changed.headers()['idempotency-key']);
  expect(await replay.json()).toMatchObject({ idempotent: true, submissionId: committedId });
  await expect(page.getByRole('heading', { name: 'Ответы отправлены' })).toBeVisible();
});
