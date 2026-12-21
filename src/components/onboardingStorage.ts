export type OnboardingScope = 'student' | 'guest' | 'teacher';

export interface OnboardingShortcut {
  keys: readonly string[];
  label: string;
}

export interface OnboardingStep {
  id: string;
  title: string;
  description: string;
  /** Comma-separated CSS selectors; first visible element in viewport gets spotlighted. */
  targetSelector?: string;
  /** Compact keyboard shortcuts or feature facts shown as paper chips. */
  highlights?: readonly OnboardingShortcut[];
  /** Optional quick navigation action button inside the step card. */
  action?: {
    label: string;
    href: string;
  };
}

export const ONBOARDING_STORAGE_VERSION = 'v1';
const STORAGE_PREFIX = `anymath:onboarding:${ONBOARDING_STORAGE_VERSION}:`;

export function onboardingStorageKey(scope: OnboardingScope, accountId?: string | null): string {
  const normalized = accountId && accountId.trim() ? accountId.trim() : 'guest';
  return `${STORAGE_PREFIX}${scope}:${normalized}`;
}

export interface OnboardingStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getBrowserStorage(): OnboardingStorageLike | null {
  const g = globalThis as unknown as { localStorage?: OnboardingStorageLike };
  return g.localStorage ?? null;
}

function getBrowserSearch(): string {
  const g = globalThis as unknown as { location?: { search?: string } };
  return g.location?.search ?? '';
}

export function hasSeenOnboarding(
  scope: OnboardingScope,
  accountId?: string | null,
  storage?: Pick<OnboardingStorageLike, 'getItem'> | null,
): boolean {
  const store = storage ?? getBrowserStorage();
  if (!store) return true;
  try {
    return store.getItem(onboardingStorageKey(scope, accountId)) === 'done';
  } catch {
    return false;
  }
}

export function markOnboardingSeen(
  scope: OnboardingScope,
  accountId?: string | null,
  storage?: Pick<OnboardingStorageLike, 'setItem'> | null,
): void {
  const store = storage ?? getBrowserStorage();
  if (!store) return;
  try {
    store.setItem(onboardingStorageKey(scope, accountId), 'done');
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function resetOnboardingSeen(
  scope: OnboardingScope,
  accountId?: string | null,
  storage?: Pick<OnboardingStorageLike, 'removeItem'> | null,
): void {
  const store = storage ?? getBrowserStorage();
  if (!store) return;
  try {
    store.removeItem(onboardingStorageKey(scope, accountId));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function isOnboardingSuppressedByUrl(search?: string): boolean {
  const raw = search ?? getBrowserSearch();
  if (!raw) return false;
  const params = new URLSearchParams(raw);
  return params.get('noguide') === '1' || params.get('guide') === '0';
}

export function shouldAutoOpenOnboarding(
  scope: OnboardingScope,
  accountId?: string | null,
  search?: string,
  storage?: Pick<OnboardingStorageLike, 'getItem'> | null,
): boolean {
  // Guests can open the guide explicitly from the help control, but should not
  // be interrupted by a first-visit modal before they choose a task.
  if (scope === 'guest') return false;
  if (isOnboardingSuppressedByUrl(search)) return false;
  return !hasSeenOnboarding(scope, accountId, storage);
}

export const ONBOARDING_SCOPE_LABELS: Record<OnboardingScope, string> = {
  student: 'Гид по рабочему пространству',
  guest: 'Знакомство с платформой',
  teacher: 'Гид по кабинету преподавателя',
};

export const ONBOARDING_STEPS: Record<OnboardingScope, readonly OnboardingStep[]> = {
  student: [
    {
      id: 'student-nav',
      title: 'Всё для учёбы в одном пространстве',
      description:
        'Слева или в нижней панели собраны ваш учебный план, курсы, задания, уроки с конспектами, прогресс по темам и чат с преподавателем.',
      targetSelector: '.wb-quick-nav, .wb-mobile-nav, .wb-overview-nav',
    },
    {
      id: 'student-search',
      title: 'Мгновенный поиск по урокам и заданиям',
      description:
        'Нажмите «Поиск» или сочетание клавиш, чтобы за секунду перейти к нужному уроку, теме или домашней работе без прокрутки каталога.',
      targetSelector: '.wb-search-trigger',
      highlights: [
        { keys: ['Ctrl', 'K'], label: 'открыть поиск' },
        { keys: ['Shift', 'Enter'], label: 'открыть во второй панели' },
      ],
    },
    {
      id: 'student-split',
      title: 'Теория и задание рядом',
      description:
        'На широком экране можно открыть урок и домашнюю работу в двух панелях одновременно, чтобы сверяться с формулами прямо во время решения.',
      targetSelector: '.wb-split-toggle',
    },
    {
      id: 'student-lessons',
      title: 'Интерактивные уроки и заметки на полях',
      description:
        'Внутри уроков есть пошаговые разборы, интерактивные 2D/3D-чертежи и проверка формул. Выделяйте любой фрагмент текста, чтобы оставить личную заметку.',
      action: { label: 'Открыть уроки', href: '/notes' },
    },
    {
      id: 'student-submit',
      title: 'Сдача ответов и фото тетради',
      description:
        'Вводите ответы с клавиатуры или прикрепляйте фото тетради с телефона по QR-коду. Преподаватель оставит пометки прямо поверх снимка, а вернуться к этому гиду можно в меню профиля.',
      targetSelector: '.wb-guide-trigger',
      action: { label: 'К учебному плану', href: '/plan' },
    },
  ],
  guest: [
    {
      id: 'guest-catalog',
      title: 'Уроки и задания без регистрации',
      description:
        'В каталоге открыты конспекты по математике за 5–11 классы с формулами, графиками, интерактивными задачами и открытыми домашними работами.',
      targetSelector: '.wb-sidebar__scroll, .wb-mobile-nav, .wb-overview-nav',
      action: { label: 'Перейти к урокам', href: '/notes' },
    },
    {
      id: 'guest-search',
      title: 'Быстрый переход к любой теме',
      description:
        'Ищите по названию темы, классу или номеру задания с клавиатуры — палитра поиска открывается из любого раздела.',
      targetSelector: '.wb-search-trigger',
      highlights: [{ keys: ['Ctrl', 'K'], label: 'быстрый поиск' }],
    },
    {
      id: 'guest-split',
      title: 'Две панели на одном экране',
      description:
        'На компьютере открывайте конспект и тренировочную работу бок о бок, чтобы решать задачи и сразу смотреть нужные правила.',
      targetSelector: '.wb-split-toggle',
    },
    {
      id: 'guest-account',
      title: 'Личный кабинет для прогресса и проверки',
      description:
        'Войдите в аккаунт, чтобы сохранять прогресс по темам, загружать фото решений с телефона и получать разбор от преподавателя. Гид всегда доступен по кнопке «?» в шапке.',
      targetSelector: '.wb-sidebar__login, .wb-topbar__login, .wb-guide-trigger',
      action: { label: 'Войти в кабинет', href: '/login' },
    },
  ],
  teacher: [
    {
      id: 'teacher-sections',
      title: 'Единый кабинет преподавателя',
      description:
        'Все рабочие разделы под рукой: сводка активности, очередь проверки, карточки учеников, личный чат, задания, уроки, банк задач и мониторинг OCR.',
      targetSelector: '.teacher-tablist, .teacher-mobile-nav',
    },
    {
      id: 'teacher-queue',
      title: 'Очередь проверки с фильтрами в ссылке',
      description:
        'Фильтруйте работы по статусу, ученику и теме — выбранные фильтры сохраняются в адресе страницы и не сбрасываются после обновления.',
      targetSelector: '.teacher-queue-filters, .teacher-segmented, .teacher-tablist',
    },
    {
      id: 'teacher-annotator',
      title: 'Быстрая проверка фото тетради с клавиатуры',
      description:
        'В окне проверки доступны пины и рамки прямо на снимке, масштабирование двумя пальцами на планшете и защита черновика от случайного закрытия вкладки.',
      highlights: [
        { keys: ['V'], label: 'просмотр' },
        { keys: ['P'], label: 'пин' },
        { keys: ['R'], label: 'рамка' },
        { keys: ['+', '−', '0'], label: 'масштаб' },
      ],
    },
    {
      id: 'teacher-bank',
      title: 'Банк задач, курсы и интеграция с MCP',
      description:
        'Собирайте домашние работы из банка задач, назначайте учебные планы группам и подключайте внешние инструменты проверки через MCP-ключи.',
    },
    {
      id: 'teacher-header',
      title: 'Настройки и повторный запуск гида',
      description:
        'В шапке можно перейти в профиль, переключить тему оформления или в любой момент открыть этот гид повторно по кнопке «?».',
      targetSelector: '.teacher-header-actions',
    },
  ],
};
