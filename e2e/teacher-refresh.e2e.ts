import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { applyAuth } from './support/helpers.ts';

test('teacher sees a targeted homework failure, recovers, and keeps stale data on refresh errors', async ({
  page,
  request,
}) => {
  await applyAuth(page.context(), request, 'teacher');

  const title = `Проверка обновления ${randomUUID().slice(0, 8)}`;
  const created = await page.request.post('/api/teacher/homework', {
    data: {
      title,
      description: 'Синтетическая работа для проверки частичной ошибки загрузки.',
      isPublic: true,
      allowAttachments: false,
      questions: [
        {
          id: 'q1',
          type: 'open',
          topic: 'Алгебра',
          prompt: 'Решите уравнение $x + 1 = 2$.',
          answer: '$x = 1$',
          rubric: 'Верный ответ без пояснений.',
          maxPoints: 1,
        },
      ],
    },
  });
  expect(created.status(), await created.text()).toBe(201);

  let failHomeworks = true;
  await page.route('**/api/teacher/homework', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    if (!failHomeworks) {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Сервис заданий временно недоступен' }),
    });
  });

  await page.goto('/teacher/homeworks');

  const failure = page.getByRole('alert').filter({ hasText: 'Не получилось загрузить задания' });
  await expect(failure).toBeVisible();
  await expect(failure).toContainText('Сервис заданий временно недоступен');
  await expect(page.getByText('Работ пока нет', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Обновить данные' })).toBeEnabled();

  const row = page.locator('.admin-hw__row').filter({ hasText: title });

  failHomeworks = false;
  const recovered = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/teacher/homework') && response.request().method() === 'GET' && response.ok(),
  );
  await failure.getByRole('button', { name: 'Повторить' }).click();
  await recovered;
  await expect(row).toBeVisible();
  await expect(failure).toHaveCount(0);

  failHomeworks = true;
  const failedRefresh = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/teacher/homework') &&
      response.request().method() === 'GET' &&
      response.status() === 503,
  );
  await page.getByRole('button', { name: 'Обновить данные' }).click();
  await failedRefresh;
  await expect(failure).toBeVisible();
  await expect(row).toBeVisible();
  await expect(page.getByText('Работ пока нет', { exact: true })).toHaveCount(0);

  failHomeworks = false;
  const recoveredAgain = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/teacher/homework') && response.request().method() === 'GET' && response.ok(),
  );
  await failure.getByRole('button', { name: 'Повторить' }).click();
  await recoveredAgain;
  await expect(failure).toHaveCount(0);
  await expect(row).toBeVisible();
});
