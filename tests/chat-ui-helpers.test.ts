import { describe, expect, test } from 'bun:test';
import {
  normalizeContextRef,
  normalizeMentionCandidatesResponse,
  normalizeMessage,
  normalizeMentions,
} from '../src/platform/chatApi.ts';
import type {
  ChatContextRef,
  ChatGroupThread,
  ChatMessage,
  ChatThread,
} from '../src/platform/chatApi.ts';
import {
  CHAT_DRAFTS_STORAGE_KEY,
  CHAT_MATH_SNIPPETS,
  MAX_STORED_DRAFTS,
  applyOptimisticReaction,
  applyTriggerReplacement,
  buildChatLink,
  buildUnifiedThreads,
  detectComposerTrigger,
  filterActiveMentions,
  formatGroupSubtitle,
  formatStudentCount,
  groupThreadSnippetText,
  insertMathSnippet,
  loadChatDrafts,
  parseChatSearchParams,
  resolveContextRefUrl,
  resolvePaginationCursor,
  saveChatDraft,
  splitTextWithMentions,
  updateGroupThreadsAfterSend,
} from '../src/platform/chat/chatFormat.ts';
import type { StorageLike } from '../src/platform/chat/chatFormat.ts';
import { parseChatWsEvent } from '../src/platform/chat/chatWsProtocol.ts';

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

function makeMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'm1',
    teacherId: 't1',
    studentId: 's1',
    groupId: null,
    senderId: 't1',
    senderName: 'Преподаватель',
    senderRole: 'teacher',
    body: 'Привет',
    replyToId: null,
    replyTo: null,
    contextRef: null,
    mentions: [],
    editedAt: null,
    deletedAt: null,
    readAt: null,
    createdAt: '2026-05-01T10:00:00.000Z',
    attachments: [],
    reactions: [],
    ...overrides,
  };
}

describe('detectComposerTrigger & applyTriggerReplacement', () => {
  test('detects @ mention at start and after whitespace', () => {
    expect(detectComposerTrigger('@', 1)).toEqual({
      kind: 'mention',
      query: '',
      start: 0,
      end: 1,
    });
    expect(detectComposerTrigger('Привет @Иван Пет', 16)).toEqual({
      kind: 'mention',
      query: 'Иван Пет',
      start: 7,
      end: 16,
    });
  });

  test('ignores @ inside email addresses or after 2+ words', () => {
    expect(detectComposerTrigger('user@example.com', 16)).toBeNull();
    expect(detectComposerTrigger('@Иван Петров привет', 19)).toBeNull();
    expect(detectComposerTrigger('@ пробел', 8)).toBeNull();
  });

  test('detects / slash trigger and category shortcuts', () => {
    expect(detectComposerTrigger('/', 1)).toEqual({
      kind: 'slash',
      query: '',
      categoryFilter: null,
      searchQuery: '',
      start: 0,
      end: 1,
    });

    expect(detectComposerTrigger('Посмотри /урок квадрат', 22)).toEqual({
      kind: 'slash',
      query: 'урок квадрат',
      categoryFilter: 'lesson',
      searchQuery: 'квадрат',
      start: 9,
      end: 22,
    });

    expect(detectComposerTrigger('/hw 5', 5)).toEqual({
      kind: 'slash',
      query: 'hw 5',
      categoryFilter: 'assignment',
      searchQuery: '5',
      start: 0,
      end: 5,
    });

    expect(detectComposerTrigger('/доска', 6)).toEqual({
      kind: 'slash',
      query: 'доска',
      categoryFilter: 'whiteboard',
      searchQuery: '',
      start: 0,
      end: 6,
    });

    expect(detectComposerTrigger('/exam 13', 8)).toEqual({
      kind: 'slash',
      query: 'exam 13',
      categoryFilter: 'exam_variant',
      searchQuery: '13',
      start: 0,
      end: 8,
    });

    expect(detectComposerTrigger('/шаблон знаки', 13)).toEqual({
      kind: 'slash',
      query: 'шаблон знаки',
      categoryFilter: 'template',
      searchQuery: 'знаки',
      start: 0,
      end: 13,
    });
  });

  test('ignores slash inside URLs', () => {
    expect(detectComposerTrigger('https://example.com/lesson', 26)).toBeNull();
  });

  test('replaces trigger range cleanly and returns updated cursor', () => {
    const trigger = detectComposerTrigger('Привет @Ив, как дела', 10);
    expect(trigger).not.toBeNull();
    const res = applyTriggerReplacement('Привет @Ив, как дела', trigger!, '@Иван Петров ');
    expect(res.text).toBe('Привет @Иван Петров , как дела');
    expect(res.cursor).toBe(20);
  });
});

describe('insertMathSnippet', () => {
  const inlineSpec = CHAT_MATH_SNIPPETS.find((s) => s.id === 'inline')!;
  const fracSpec = CHAT_MATH_SNIPPETS.find((s) => s.id === 'frac')!;

  test('wraps selected text or inserts empty dollars for inline snippet', () => {
    expect(insertMathSnippet('x+1', 0, 3, inlineSpec)).toEqual({
      text: '$x+1$',
      cursor: 5,
    });
    expect(insertMathSnippet('Ответ: ', 7, 7, inlineSpec)).toEqual({
      text: 'Ответ: $$',
      cursor: 8,
    });
  });

  test('wraps latex snippet with $ outside math mode and omits $ inside math mode', () => {
    const outside = insertMathSnippet('Ответ: ', 7, 7, fracSpec);
    expect(outside.text).toBe('Ответ: $\\frac{a}{b}$');
    expect(outside.cursor).toBe(14);

    const inside = insertMathSnippet('$x + $', 5, 5, fracSpec);
    expect(inside.text).toBe('$x + \\frac{a}{b}$');
    expect(inside.cursor).toBe(11);
  });
});

describe('mentions highlighting & filtering', () => {
  test('splits text around known mentions longest-first and ignores partial words', () => {
    const mentions = [
      { userId: 'u1', fullName: 'Иван' },
      { userId: 'u2', fullName: 'Иван Петров' },
    ];
    const segments = splitTextWithMentions(
      'Привет, @Иван Петров и @Иван! Почта test@Иван.ru не трогается.',
      mentions,
    );
    expect(segments).toEqual([
      { type: 'text', value: 'Привет, ' },
      { type: 'mention', value: '@Иван Петров', userId: 'u2' },
      { type: 'text', value: ' и ' },
      { type: 'mention', value: '@Иван', userId: 'u1' },
      { type: 'text', value: '! Почта test@Иван.ru не трогается.' },
    ]);
  });

  test('filters pending mentions down to those still present in body', () => {
    const active = filterActiveMentions('Спроси @Анна Смирнова про задачу', [
      { userId: 'u1', fullName: 'Анна Смирнова' },
      { userId: 'u2', fullName: 'Иван Петров' },
      { userId: 'u1', fullName: 'Анна Смирнова' },
    ]);
    expect(active).toEqual([{ userId: 'u1', fullName: 'Анна Смирнова' }]);
  });
});

describe('localStorage drafts persistence', () => {
  test('saves, loads, clears empty drafts, and caps at MAX_STORED_DRAFTS', () => {
    const storage = createMemoryStorage();
    saveChatDraft('dm:u1', 'Черновик 1', storage);
    saveChatDraft('group:g1', 'Черновик группы', storage);
    expect(loadChatDrafts(storage)).toEqual({
      'dm:u1': 'Черновик 1',
      'group:g1': 'Черновик группы',
    });

    saveChatDraft('dm:u1', '', storage);
    expect(loadChatDrafts(storage)).toEqual({
      'group:g1': 'Черновик группы',
    });

    for (let i = 0; i < MAX_STORED_DRAFTS + 5; i += 1) {
      saveChatDraft(`dm:peer-${i}`, `msg-${i}`, storage);
    }
    const loaded = loadChatDrafts(storage);
    expect(Object.keys(loaded).length).toBe(MAX_STORED_DRAFTS);
    expect(loaded['dm:peer-0']).toBeUndefined();
    expect(loaded[`dm:peer-${MAX_STORED_DRAFTS + 4}`]).toBe(`msg-${MAX_STORED_DRAFTS + 4}`);
  });

  test('tolerates corrupted JSON and storage errors safely', () => {
    const storage = createMemoryStorage();
    storage.setItem(CHAT_DRAFTS_STORAGE_KEY, '{broken');
    expect(loadChatDrafts(storage)).toEqual({});

    const throwingStorage: StorageLike = {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('quota');
      },
    };
    expect(loadChatDrafts(throwingStorage)).toEqual({});
    expect(saveChatDraft('dm:u1', 'abc', throwingStorage)).toEqual({ 'dm:u1': 'abc' });
  });
});

describe('buildChatLink & parseChatSearchParams', () => {
  test('round-trips lesson, assignment, submission, exam_variant, and whiteboard links', () => {
    const cases: Array<{ peerId?: string; groupId?: string; ref: ChatContextRef }> = [
      {
        peerId: 'p1',
        ref: {
          type: 'lesson',
          id: 'les-1',
          slug: 'quadratic-equations',
          title: 'Квадратные уравнения',
          topic: 'Алгебра',
          url: '/notes/quadratic-equations',
        },
      },
      {
        groupId: 'grp-9a',
        ref: {
          type: 'assignment',
          id: 'asg-2',
          homeworkId: 'hw-1',
          title: 'ДЗ по логарифмам',
          questionIndex: 3,
          questionLabel: '4а',
          url: '/assignments/asg-2',
        },
      },
      {
        peerId: 'p2',
        ref: {
          type: 'submission',
          id: 'sub-7',
          assignmentId: 'asg-2',
          title: 'Работа №7',
          status: 'reviewed',
          score: 8,
          maxScore: 10,
          url: '/submissions/sub-7',
        },
      },
      {
        peerId: 'p3',
        ref: {
          type: 'exam_variant',
          id: 'var-12',
          examType: 'ЕГЭ Профиль',
          title: 'Вариант 12',
          taskNumber: 15,
          url: '/exams/var-12',
        },
      },
      {
        groupId: 'grp-11',
        ref: {
          type: 'whiteboard',
          id: 'wb-5',
          title: 'Разбор стереометрии',
          url: '/boards/wb-5',
        },
      },
    ];

    for (const item of cases) {
      const link = buildChatLink({
        basePath: '/messages',
        peerId: item.peerId,
        groupId: item.groupId,
        contextRef: item.ref,
      });
      const query = link.slice(link.indexOf('?'));
      const parsed = parseChatSearchParams(query);
      expect(parsed.peerId).toBe(item.groupId ? null : (item.peerId ?? null));
      expect(parsed.groupId).toBe(item.groupId ?? null);
      expect(parsed.contextRef).toEqual(item.ref);
    }
  });
});

describe('pagination cursor, group formatting, reactions, and normalizers', () => {
  test('resolvePaginationCursor prefers nextCursor and falls back to oldest createdAt', () => {
    const msgs = [
      makeMessage({ id: 'm1', createdAt: '2026-05-01T08:00:00.000Z' }),
      makeMessage({ id: 'm2', createdAt: '2026-05-01T09:00:00.000Z' }),
    ];
    expect(resolvePaginationCursor('cursor-abc', msgs)).toBe('cursor-abc');
    expect(resolvePaginationCursor(null, msgs)).toBe('2026-05-01T08:00:00.000Z');
    expect(resolvePaginationCursor(null, [])).toBeUndefined();
  });

  test('Russian pluralization for group student counts', () => {
    expect(formatStudentCount(1)).toBe('1 ученик');
    expect(formatStudentCount(2)).toBe('2 ученика');
    expect(formatStudentCount(5)).toBe('5 учеников');
    expect(formatStudentCount(11)).toBe('11 учеников');
    expect(formatStudentCount(21)).toBe('21 ученик');
    expect(formatGroupSubtitle(8)).toBe('Группа · 8 учеников');
  });

  test('unified thread sorting & group thread updates', () => {
    const dm: ChatThread = {
      peerId: 'p1',
      teacherId: 't1',
      studentId: 'p1',
      peerName: 'Алина',
      peerRole: 'student',
      peerGrade: '10 класс',
      lastMessageId: 'm1',
      lastMessageBody: 'Вопрос',
      lastMessageSenderId: 'p1',
      lastMessageAt: '2026-05-01T09:00:00.000Z',
      lastMessageAttachmentCount: 0,
      unreadCount: 1,
    };
    const grp: ChatGroupThread = {
      groupId: 'g1',
      groupName: 'ОГЭ 9А',
      teacherId: 't1',
      teacherName: 'Ирина',
      memberCount: 8,
      members: [],
      lastMessageId: 'm2',
      lastMessageBody: 'Разбор $x^2$',
      lastMessageSenderId: 't1',
      lastMessageSenderName: 'Ирина',
      lastMessageAt: '2026-05-01T10:00:00.000Z',
      lastMessageAttachmentCount: 1,
      unreadCount: 0,
    };

    expect(groupThreadSnippetText(grp)).toBe('Вложение · Разбор $x^2$');
    const unified = buildUnifiedThreads([dm], [grp]);
    expect(unified.map((u) => u.key)).toEqual(['group:g1', 'dm:p1']);

    const sent = makeMessage({
      id: 'm3',
      groupId: 'g1',
      body: 'Новое сообщение',
      createdAt: '2026-05-01T11:00:00.000Z',
    });
    const updatedGroups = updateGroupThreadsAfterSend([grp], 'g1', sent);
    expect(updatedGroups[0].lastMessageId).toBe('m3');
    expect(updatedGroups[0].lastMessageBody).toBe('Новое сообщение');
  });

  test('applyOptimisticReaction toggles and removes cleanly', () => {
    const base = [makeMessage({ id: 'm1', reactions: [] })];
    const added = applyOptimisticReaction(base, 'm1', 'check');
    expect(added[0].reactions).toEqual([{ reaction: 'check', count: 1, reactedByMe: true }]);
    const removed = applyOptimisticReaction(added, 'm1', 'check');
    expect(removed[0].reactions).toEqual([]);
  });

  test('normalizes legacy and rich messages + WS events safely', () => {
    const legacy = normalizeMessage({
      id: 'm-legacy',
      teacher_id: 't1',
      student_id: 's1',
      sender_id: 's1',
      sender_name: 'Олег',
      sender_role: 'student',
      body: 'Текст',
      created_at: '2026-05-01T10:00:00.000Z',
    });
    expect(legacy.groupId).toBeNull();
    expect(legacy.contextRef).toBeNull();
    expect(legacy.mentions).toEqual([]);

    const ctx = normalizeContextRef({
      type: 'lesson',
      id: 'l1',
      slug: 'vectors',
      title: 'Векторы',
      url: '/notes/vectors',
    });
    expect(ctx?.type).toBe('lesson');

    expect(normalizeMentions([{ user_id: 'u1', full_name: 'Иван' }])).toEqual([
      { userId: 'u1', fullName: 'Иван' },
    ]);

    const typingEvt = parseChatWsEvent({
      type: 'chat:typing',
      scope: 'group',
      id: 'g1',
      userId: 'u2',
      fullName: 'Мария Иванова',
    });
    expect(typingEvt).toEqual({
      type: 'chat:typing',
      scope: 'group',
      id: 'g1',
      userId: 'u2',
      fullName: 'Мария Иванова',
    });

    const unreadEvt = parseChatWsEvent({ type: 'chat:unread', unreadTotal: 4 });
    expect(unreadEvt).toEqual({ type: 'chat:unread', unreadTotal: 4 });
  });

  test('normalizes mention-candidates { people: [...] } payload from server', () => {
    const parsed = normalizeMentionCandidatesResponse({
      people: [
        {
          id: 'u-1',
          fullName: 'Анна Смирнова',
          role: 'student',
          grade: '10 класс',
          inCurrentChat: true,
        },
        {
          userId: 'u-2',
          fullName: 'Иван Петров',
          role: 'student',
          grade: '9 класс',
          inCurrentChat: false,
        },
      ],
    });
    expect(parsed).toEqual([
      {
        id: 'u-1',
        fullName: 'Анна Смирнова',
        role: 'student',
        grade: '10 класс',
        inCurrentChat: true,
      },
      {
        id: 'u-2',
        fullName: 'Иван Петров',
        role: 'student',
        grade: '9 класс',
        inCurrentChat: false,
      },
    ]);
  });

  test('resolves cross-role whiteboard and submission contextRef URLs by viewer mode', () => {
    const teacherBoardRef: ChatContextRef = {
      type: 'whiteboard',
      id: 'wb-42',
      title: 'Доска',
      url: '/teacher/boards/wb-42',
    };
    expect(resolveContextRefUrl(teacherBoardRef, 'student')).toBe('/boards/wb-42');
    expect(resolveContextRefUrl(teacherBoardRef, 'teacher')).toBe('/teacher/boards/wb-42');

    const studentBoardRef: ChatContextRef = {
      type: 'whiteboard',
      id: 'wb-42',
      title: 'Доска',
      url: '/boards/wb-42',
    };
    expect(resolveContextRefUrl(studentBoardRef, 'teacher')).toBe('/teacher/boards/wb-42');
    expect(resolveContextRefUrl(studentBoardRef, 'student')).toBe('/boards/wb-42');

    const submissionRef: ChatContextRef = {
      type: 'submission',
      id: 'sub-9',
      title: 'ДЗ 1',
      url: '/submission/sub-9',
    };
    expect(resolveContextRefUrl(submissionRef, 'teacher')).toBe('/teacher/submissions/sub-9');
    expect(resolveContextRefUrl(submissionRef, 'student')).toBe('/submission/sub-9');

    const lessonRef: ChatContextRef = {
      type: 'lesson',
      id: 'l-1',
      slug: 'vectors',
      title: 'Векторы',
      url: '/notes/vectors',
    };
    expect(resolveContextRefUrl(lessonRef, 'teacher')).toBe('/notes/vectors');
    expect(resolveContextRefUrl(lessonRef, 'student')).toBe('/notes/vectors');
  });
});
