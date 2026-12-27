import { expect } from '@playwright/test';
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test';
import type { WhiteboardDetail } from '../../src/whiteboard/whiteboardApi.ts';

type E2ERole = 'teacher' | 'student' | 'student2';

type E2EStorageCookie = Awaited<ReturnType<BrowserContext['cookies']>>[number];

const ACCOUNTS: Record<E2ERole, { email: string; password: string; userId: string }> = {
  teacher: {
    email: 'teacher@math.local',
    password: 'demo1234',
    userId: 'dev-teacher',
  },
  student: {
    email: 'student@math.local',
    password: 'demo1234',
    userId: 'dev-student-1',
  },
  student2: {
    email: 'student2@math.local',
    password: 'demo1234',
    userId: 'dev-student-2',
  },
};

const cookieCache = new Map<E2ERole, E2EStorageCookie[]>();

export async function markOnboardingDone(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    try {
      localStorage.setItem('anymath:onboarding:v1:student:dev-student-1', 'done');
      localStorage.setItem('anymath:onboarding:v1:student:dev-student-2', 'done');
      localStorage.setItem('anymath:onboarding:v1:teacher:dev-teacher', 'done');
    } catch {
      // Ignore unavailable storage before the first real navigation.
    }
  });
}

async function authCookies(request: APIRequestContext, role: E2ERole): Promise<E2EStorageCookie[]> {
  const cached = cookieCache.get(role);
  if (cached) return cached;

  const account = ACCOUNTS[role];
  const response = await request.post('/api/auth/login', {
    data: { email: account.email, password: account.password },
  });
  expect(
    response.ok(),
    `API sign-in failed for ${account.email}: ${response.status()} ${await response.text()}`,
  ).toBeTruthy();
  const state = await request.storageState();
  cookieCache.set(role, state.cookies);
  return state.cookies;
}

export async function applyAuth(context: BrowserContext, request: APIRequestContext, role: E2ERole): Promise<void> {
  await markOnboardingDone(context);
  await context.addCookies(await authCookies(request, role));
}

export async function createPrivateStudentBoard(page: Page, request: APIRequestContext): Promise<string> {
  await applyAuth(page.context(), request, 'student');
  // The page request context also has the session when applyAuth reused a cached cookie.
  const response = await page.request.post('/api/whiteboards', {
    data: { title: 'E2E личная доска', shareWithTeacher: false },
  });
  expect(response.status()).toBe(201);
  const { board } = (await response.json()) as { board: WhiteboardDetail };
  expect(board).toMatchObject({
    ownerId: ACCOUNTS.student.userId,
    teacherId: null,
    isShared: false,
    sceneData: { elements: [] },
  });
  expect(board.id).toBeTruthy();
  return board.id;
}

export async function loginTeacherViaUi(page: Page): Promise<void> {
  await page.goto('/teacher');
  await page.getByLabel('Электронная почта').fill(ACCOUNTS.teacher.email);
  await page.getByLabel('Пароль').fill(ACCOUNTS.teacher.password);
  await page.getByRole('button', { name: 'Войти в кабинет' }).click();
  await expect(page.getByRole('link', { name: 'Открыть профиль и настройки' })).toContainText('Мария Петровна', {
    timeout: 15_000,
  });
}

export const MINIMAL_PDF = [
  '%PDF-1.4',
  '1 0 obj',
  '<< /Type /Catalog /Pages 2 0 R >>',
  'endobj',
  '2 0 obj',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  'endobj',
  '3 0 obj',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
  'endobj',
  'trailer',
  '<< /Root 1 0 R >>',
  '%%EOF',
  '',
].join('\n');
