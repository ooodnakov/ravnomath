import { describe, test } from 'bun:test';
import assert from 'node:assert/strict';

import {
  escapeTelegramHtml,
  latexToReadableUnicode,
  paginateTelegramHtml,
  renderMarkdownToTelegramHtml,
  truncateTelegramHtml,
} from '../server/modules/telegram/markdown.ts';
import {
  isAiTutorConfigured,
  streamOpenAiChat,
  streamTelegramText,
} from '../server/modules/telegram/stream.ts';
import type { FetchLike } from '../server/types.ts';

function assertBalancedTelegramHtml(html: string, context: string): void {
  const allowed = new Set(['b', 'i', 'code', 'pre', 'blockquote', 'a']);
  const stack: string[] = [];
  let i = 0;

  while (i < html.length) {
    const ch = html[i];
    if (ch === '<') {
      const close = html.indexOf('>', i + 1);
      assert.notEqual(close, -1, `${context}: broken tag starting at index ${i}`);
      const rawTag = html.slice(i, close + 1);
      const match = /^<(\/?)([a-zA-Z]+)(?:\s[^>]*)?>$/.exec(rawTag);
      assert.ok(match, `${context}: invalid HTML tag ${rawTag}`);
      const isClose = match[1] === '/';
      const tagName = match[2].toLowerCase();
      assert.ok(allowed.has(tagName), `${context}: unsupported Telegram tag ${tagName}`);

      if (isClose) {
        assert.ok(stack.length > 0, `${context}: unexpected closing tag ${rawTag}`);
        const popped = stack.pop();
        assert.equal(popped, tagName, `${context}: mismatched closing tag ${rawTag}, expected </${popped}>`);
      } else {
        stack.push(tagName);
      }
      i = close + 1;
      continue;
    }
    assert.notEqual(ch, '>', `${context}: unescaped '>' at index ${i}`);
    i += 1;
  }

  assert.equal(stack.length, 0, `${context}: unclosed tags remaining: ${stack.join(', ')}`);
}

describe('escapeTelegramHtml', () => {
  test('escapes &, <, and >', () => {
    assert.equal(escapeTelegramHtml('a < b & c > d'), 'a &lt; b &amp; c &gt; d');
  });
});

describe('latexToReadableUnicode', () => {
  test('converts Russian decimal commas and nested fractions', () => {
    assert.equal(latexToReadableUnicode('3{,}14 + 0{,}5'), '3,14 + 0,5');
    assert.equal(latexToReadableUnicode('\\frac{1}{2}'), '1/2');
    assert.equal(latexToReadableUnicode('\\frac{x+1}{x-1}'), '(x+1)/(x-1)');
    assert.equal(
      latexToReadableUnicode('x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}'),
      'x = (-b ± √(b² - 4ac))/2a',
    );
    assert.equal(latexToReadableUnicode('\\frac{\\sqrt{x} + 1}{\\frac{1}{2}}'), '(√x + 1)/(1/2)');
  });

  test('converts roots, superscripts, subscripts, and fallbacks', () => {
    assert.equal(latexToReadableUnicode('\\sqrt{x} + \\sqrt{16}'), '√x + √(16)');
    assert.equal(latexToReadableUnicode('\\sqrt[3]{27} = 3'), '³√(27) = 3');
    assert.equal(latexToReadableUnicode('\\sqrt[n]{a^n}'), 'ⁿ√(aⁿ)');
    assert.equal(
      latexToReadableUnicode('x^0 + x^2 + x^3 + x^9 + x^n + f^-1 + y^{12} + z^{2k}'),
      'x⁰ + x² + x³ + x⁹ + xⁿ + f⁻¹ + y¹² + z^(2k)',
    );
    assert.equal(latexToReadableUnicode('a_0 + a_i + a_n + b_{12}'), 'a₀ + aᵢ + aₙ + b₁₂');
  });

  test('converts operators, geometry, sets, text wrappers, and aligned/cases environments', () => {
    assert.equal(
      latexToReadableUnicode(
        '\\alpha + \\beta + \\gamma = 180^\\circ, \\Delta > 0, a \\cdot b \\times c \\div d \\pm e \\mp f',
      ),
      'α + β + γ = 180°, Δ > 0, a · b × c : d ± e ∓ f',
    );
    assert.equal(
      latexToReadableUnicode('x \\le 5 \\ge y \\neq 0 \\approx \\pi \\to \\infty'),
      'x ≤ 5 ≥ y ≠ 0 ≈ π → ∞',
    );
    assert.equal(
      latexToReadableUnicode('\\angle ABC = 90^\\circ, \\triangle ABC, AB \\perp CD, EF \\parallel GH'),
      '∠ ABC = 90°, △ ABC, AB ⊥ CD, EF ∥ GH',
    );
    assert.equal(
      latexToReadableUnicode(
        'x \\in A \\cup B \\cap C \\subset D, x \\notin \\emptyset, P \\Rightarrow Q \\Leftrightarrow R, 50\\%',
      ),
      'x ∈ A ∪ B ∩ C ⊂ D, x ∉ ∅, P ⇒ Q ⇔ R, 50%',
    );
    assert.equal(
      latexToReadableUnicode('\\left( x + 1 \\right)\\quad\\mathrm{см}, \\textbf{Ответ:} \\text{ нет}'),
      '( x + 1 ) см, Ответ: нет',
    );
    assert.equal(
      latexToReadableUnicode('\\begin{aligned} 2x + 1 &= 5 \\\\ x &= 2 \\end{aligned}'),
      '2x + 1 = 5\nx = 2',
    );
    assert.equal(
      latexToReadableUnicode('\\begin{cases} x > 0, & a > 0 \\\\ x < 0, & a < 0 \\end{cases}'),
      'x > 0, a > 0\nx < 0, a < 0',
    );
  });
});

describe('renderMarkdownToTelegramHtml', () => {
  test('renders lesson markdown, math, tables with pipes, callouts, and diagrams safely', () => {
    const longExampleBody =
      '**Пример.** Решим квадратное уравнение $x^2 - 5x + 6 = 0$. Вычислим дискриминант $D = (-5)^2 - 4 \\cdot 1 \\cdot 6 = 1 > 0$. ' +
      'Находим корни по формуле $x_{1,2} = \\frac{5 \\pm \\sqrt{1}}{2}$, откуда $x_1 = 3$ и $x_2 = 2$. ' +
      'Обязательно выполняем проверку подстановкой обоих найденных корней в исходное уравнение и убеждаемся в точности равенств.';

    const md = [
      '## Квадратные уравнения',
      '',
      'Дискриминант вычисляется по формуле **всегда** при *ненулевом* старшем коэффициенте `a ≠ 0` и $x_1 + x_2 = -\\frac{b}{a}$.',
      '',
      '$$D = b^2 - 4ac, \\quad x_{1,2} = \\frac{-b \\pm \\sqrt{D}}{2a}$$',
      '',
      '> **Правило.** Если $D > 0$, то уравнение имеет два корня.',
      '> Если $D = 0$, то корень единственный.',
      '',
      `> ${longExampleBody}`,
      '',
      '| Функция | Значение | Комментарий |',
      '| --- | --- | --- |',
      '| Модуль | $|x|$ | Всегда $|x| \\ge 0$ |',
      '| Квадрат | $x^2$ | Неотрицательно |',
      '',
      '- Первый шаг: $a \\ne 0$',
      '- Второй шаг: найти $D$',
      '1. Записать ответ',
      '',
      '```plot',
      'title: Парабола y = x^2 - 5x + 6',
      'fn: x^2 - 5*x + 6',
      '```',
      '',
      '```geometry',
      'title: Треугольник ABC',
      '```',
      '',
      '```ts',
      'const ok = a < b && b > 0;',
      '```',
    ].join('\n');

    const html = renderMarkdownToTelegramHtml(md, {
      collapsibleExamples: true,
      diagramLink: 'https://math.example.com/notes/quad',
    });

    assertBalancedTelegramHtml(html, 'lesson markdown');
    assert.ok(!html.includes('!'), 'formatter output must not contain exclamation marks');
    assert.equal(/\p{Extended_Pictographic}/u.test(html), false, 'must not contain emoji');

    assert.ok(html.includes('<b>Квадратные уравнения</b>'));
    assert.ok(html.includes('<b>всегда</b>'));
    assert.ok(html.includes('<i>ненулевом</i>'));
    assert.ok(html.includes('<code>a ≠ 0</code>'));
    assert.ok(html.includes('<code>x₁ + x₂ = -b/a</code>'));
    assert.ok(html.includes('<code>D = b² - 4ac, x_(1,2) = (-b ± √D)/2a</code>'));
    assert.ok(html.includes('<blockquote><b>Правило.</b> Если <code>D &gt; 0</code>'));
    assert.ok(html.includes('<blockquote expandable><b>Пример.</b>'));
    assert.ok(html.includes('<b>Функция — Значение — Комментарий</b>'));
    assert.ok(html.includes('• Модуль — <code>|x|</code> — Всегда <code>|x| ≥ 0</code>'));
    assert.ok(html.includes('• Первый шаг: <code>a ≠ 0</code>'));
    assert.ok(html.includes('1. Записать ответ'));
    assert.ok(
      html.includes(
        '<blockquote><i>График: Парабола y = x^2 - 5x + 6</i> — <a href="https://math.example.com/notes/quad">открыть на сайте</a></blockquote>',
      ),
    );
    assert.ok(
      html.includes(
        '<blockquote><i>Чертёж: Треугольник ABC</i> — <a href="https://math.example.com/notes/quad">открыть на сайте</a></blockquote>',
      ),
    );
    assert.ok(html.includes('<pre>const ok = a &lt; b &amp;&amp; b &gt; 0;</pre>'));
  });

  test('escapes XSS HTML and strips unsafe link schemes', () => {
    const md = [
      'Проверка <script>alert(1)</script> и <img src=x onerror=alert(1)>',
      'Плохая ссылка [нажми](javascript:alert(1)) и [хорошая](https://example.org/test?a=1&b=2)',
    ].join('\n');

    const html = renderMarkdownToTelegramHtml(md);
    assertBalancedTelegramHtml(html, 'xss sanitization');
    assert.ok(!html.includes('<script>'));
    assert.ok(!html.includes('<img'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(!html.includes('javascript:'));
    assert.ok(html.includes('Плохая ссылка нажми и <a href="https://example.org/test?a=1&amp;b=2">хорошая</a>'));
  });

  test('only makes long examples collapsible and requires https diagramLink', () => {
    const shortMd = [
      '> **Пример.** Короткий пример: $2 + 2 = 4$.',
      '',
      '```plot',
      'title: Линия <script>',
      '```',
    ].join('\n');

    const html = renderMarkdownToTelegramHtml(shortMd, {
      collapsibleExamples: true,
      diagramLink: 'http://localhost:5173/notes/1',
    });

    assertBalancedTelegramHtml(html, 'short example + http diagramLink');
    assert.ok(html.includes('<blockquote><b>Пример.</b> Короткий пример: <code>2 + 2 = 4</code>.</blockquote>'));
    assert.ok(!html.includes('<blockquote expandable>'));
    assert.ok(html.includes('<blockquote><i>График: Линия &lt;script&gt;</i></blockquote>'));
    assert.ok(!html.includes('<a href='));
  });

  test('renders Wave 1 math extensions (collapsible proof/solution, eq labels/refs, inline blanks/choices, reactive, explore geometry) cleanly', () => {
    const md = [
      '$$a^2 + b^2 = c^2$$ {#eq:pythagoras}',
      '',
      '$$',
      'D = b^2 - 4ac',
      '$$ {#eq:disc}',
      '',
      'По формуле @eq:pythagoras и @eq:disc гипотенуза равна [[5]], а дробь равна [[frac: 3/4]].',
      '',
      'Функция [[возрастает | убывает]] на всей прямой.',
      '',
      '| Случай | Поведение |',
      '| --- | --- |',
      '| $a > 0$ | [[вверх | вниз]] |',
      '',
      '> [!proof]- Доказательство для $n \\ge 1$',
      '> Используем равенство @eq:pythagoras.',
      '',
      '> [!solution]+',
      '> Находим ответ $x = 5$.',
      '',
      '```reactive',
      JSON.stringify({
        title: 'Дискриминант',
        prompt: 'Изменяй $b$.',
        sliders: [{ name: 'b', min: -4, max: 4, step: 1, default: 2 }],
        template: 'При $b = {{b}}$ получаем $b^2 = {{b^2}}$.',
        cases: [{ when: 'b > 0', text: 'Коэффициент положителен.' }],
      }),
      '```',
      '',
      '```explore',
      JSON.stringify({
        title: 'Окружность',
        sliders: [{ name: 'r', min: 1, max: 4, step: 0.5, default: 2 }],
        circles: [{ cx: 0, cy: 0, r: 'r' }],
      }),
      '```',
    ].join('\n');

    const html = renderMarkdownToTelegramHtml(md, {
      diagramLink: 'https://math.example.com/notes/wave1',
    });

    assertBalancedTelegramHtml(html, 'wave 1 extensions');
    assert.ok(!html.includes('!'), 'Telegram HTML must not leak callout exclamation marks');
    assert.ok(!html.includes('[!proof]'), 'must not leak raw callout tag');
    assert.ok(!html.includes('[!solution]'), 'must not leak raw callout tag');
    assert.ok(!html.includes('{#eq:'), 'must not leak raw equation label');
    assert.ok(!html.includes('@eq:'), 'must not leak raw equation ref');
    assert.ok(!html.includes('[['), 'must not leak raw inline blank/choice syntax');
    assert.ok(!html.includes('frac: 3/4'), 'must not leak inline blank answer');

    assert.ok(html.includes('<code>a² + b² = c²</code> (1)'));
    assert.ok(html.includes('<code>D = b² - 4ac</code> (2)'));
    assert.ok(html.includes('По формуле (1) и (2) гипотенуза равна ___, а дробь равна ___.'));
    assert.ok(html.includes('[возрастает | убывает]') || html.includes('[убывает | возрастает]'));
    assert.ok(
      html.includes('• <code>a &gt; 0</code> — [вверх | вниз]') ||
        html.includes('• <code>a &gt; 0</code> — [вниз | вверх]'),
    );
    assert.ok(
      html.includes(
        '<blockquote expandable><b>Доказательство для <code>n ≥ 1</code></b>\nИспользуем равенство (1).</blockquote>',
      ),
    );
    assert.ok(html.includes('<blockquote><b>Решение.</b>\nНаходим ответ <code>x = 5</code>.</blockquote>'));
    assert.ok(html.includes('<b>Модель: Дискриминант</b>'));
    assert.ok(html.includes('При <code>b = 2</code> получаем <code>b² = 4</code>.'));
    assert.ok(html.includes('Коэффициент положителен.'));
    assert.ok(html.includes('<b>Исследуй модель: Окружность</b>'));
  });
});

describe('paginateTelegramHtml', () => {
  test('splits on paragraph boundaries and rebalances open tags across pages', () => {
    const repeatedLines = Array.from({ length: 12 }, (_, idx) => `Строка номер ${idx + 1} с символами a &lt; b и x²`).join('\n');
    const html = [
      '<b>Введение</b>\n\nКороткий абзац про формулу <code>a² + b² = c²</code>.',
      `<blockquote expandable><b>Пример.</b> ${repeatedLines}</blockquote>`,
      `<b>Итог</b> — <a href="https://example.org/lesson/1">подробный разбор урока на сайте</a> и еще текст ${'слово '.repeat(25)}`,
    ].join('\n\n');

    const pages = paginateTelegramHtml(html, 160);
    assert.ok(pages.length >= 3, `expected >= 3 pages, got ${pages.length}`);

    for (let i = 0; i < pages.length; i += 1) {
      const page = pages[i];
      assert.ok(page.length <= 160, `page ${i} exceeded limit: ${page.length}`);
      assertBalancedTelegramHtml(page, `page ${i}`);
      assert.ok(!/&\w*$/.test(page), `page ${i} ended with truncated entity`);
    }

    assert.ok(pages.some((p) => p.includes('<blockquote expandable>') && p.endsWith('</blockquote>')));
  });

  test('truncateTelegramHtml keeps tags balanced within limit', () => {
    const html = `<b>Важно:</b> <code>${'x + '.repeat(40)}y</code>`;
    const truncated = truncateTelegramHtml(html, 60);
    assert.ok(truncated.length <= 60, `truncated length ${truncated.length} > 60`);
    assertBalancedTelegramHtml(truncated, 'truncateTelegramHtml');
    assert.ok(truncated.includes('…'));
  });
});

describe('streamTelegramText', () => {
  test('uses sendMessageDraft with throttling and sends final sendMessage', async () => {
    const calls: Array<{ method: string; body: Record<string, unknown>; hasSignal: boolean }> = [];

    const mockFetch: FetchLike = async (input, init) => {
      const url = String(input);
      const method = url.split('/').pop() || '';
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      calls.push({ method, body, hasSignal: Boolean(init?.signal) });

      if (method === 'sendMessageDraft') {
        return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
      }
      if (method === 'sendMessage') {
        return new Response(
          JSON.stringify({ ok: true, result: { message_id: 777 } }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: false }), { status: 500 });
    };

    async function* generateChunks() {
      yield 'Привет, ';
      await new Promise((r) => setTimeout(r, 25));
      yield 'формула $x^2 ';
      await new Promise((r) => setTimeout(r, 25));
      yield '+ 1 = 0$';
    }

    const result = await streamTelegramText(generateChunks(), {
      botToken: '123456:SECRET_TOKEN',
      chatId: '998877',
      fetchImpl: mockFetch,
      draftId: 42,
      throttleMs: 15,
      replyMarkup: { inline_keyboard: [[{ text: 'Меню', callback_data: 'cb:menu' }]] },
    });

    assert.equal(result.ok, true);
    assert.equal(result.mode, 'draft');
    assert.equal(result.messageId, 777);
    assert.ok(result.draftsSent >= 2);
    assert.equal(result.text, 'Привет, формула <code>x² + 1 = 0</code>');

    const draftCalls = calls.filter((c) => c.method === 'sendMessageDraft');
    const finalCalls = calls.filter((c) => c.method === 'sendMessage');
    assert.ok(draftCalls.length >= 2);
    assert.equal(finalCalls.length, 1);
    assert.equal(draftCalls[0].body.draft_id, 42);
    assert.equal(draftCalls[0].body.parse_mode, 'HTML');
    assert.equal(finalCalls[0].body.disable_web_page_preview, true);
    assert.deepEqual(finalCalls[0].body.reply_markup, {
      inline_keyboard: [[{ text: 'Меню', callback_data: 'cb:menu' }]],
    });
    assert.ok(calls.every((c) => c.hasSignal));
  });

  test('falls back to sendMessage + editMessageText when sendMessageDraft returns 404/400', async () => {
    const calls: Array<{ method: string; body: Record<string, unknown> }> = [];

    const mockFetch: FetchLike = async (input, init) => {
      const url = String(input);
      const method = url.split('/').pop() || '';
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      calls.push({ method, body });

      if (method === 'sendMessageDraft') {
        return new Response(
          JSON.stringify({ ok: false, error_code: 404, description: 'Not Found' }),
          { status: 404 },
        );
      }
      if (method === 'sendMessage') {
        return new Response(
          JSON.stringify({ ok: true, result: { message_id: 505 } }),
          { status: 200 },
        );
      }
      if (method === 'editMessageText') {
        if (String(body.text).includes('финал')) {
          return new Response(
            JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: message is not modified' }),
            { status: 400 },
          );
        }
        return new Response(JSON.stringify({ ok: true, result: { message_id: 505 } }), { status: 200 });
      }
      return new Response('{}', { status: 500 });
    };

    async function* generateChunks() {
      yield 'Шаг 1 ';
      await new Promise((r) => setTimeout(r, 20));
      yield 'и финал';
    }

    const result = await streamTelegramText(generateChunks(), {
      botToken: '123456:SECRET_TOKEN',
      chatId: '555',
      fetchImpl: mockFetch,
      throttleMs: 10,
    });

    assert.equal(result.ok, true);
    assert.equal(result.mode, 'edit');
    assert.equal(result.messageId, 505);
    assert.equal(result.text, 'Шаг 1 и финал');
    assert.equal(calls.filter((c) => c.method === 'sendMessageDraft').length, 1);
    assert.equal(calls.filter((c) => c.method === 'sendMessage').length, 1);
    assert.equal(calls.filter((c) => c.method === 'editMessageText').length >= 1, true);
  });

  test('handles empty stream cleanly without calling Telegram API', async () => {
    let called = false;
    const mockFetch: FetchLike = async () => {
      called = true;
      return new Response('{}', { status: 200 });
    };

    async function* emptyChunks() {
      yield '';
    }

    const result = await streamTelegramText(emptyChunks(), {
      botToken: '123456:SECRET_TOKEN',
      chatId: '555',
      fetchImpl: mockFetch,
    });

    assert.equal(called, false);
    assert.equal(result.ok, false);
    assert.equal(result.mode, 'single');
    assert.equal(result.text, '');
    assert.equal(result.draftsSent, 0);
  });
});

describe('isAiTutorConfigured & streamOpenAiChat', () => {
  test('isAiTutorConfigured checks TELEGRAM_AI_BASE_URL and TELEGRAM_AI_MODEL', () => {
    assert.equal(isAiTutorConfigured({}), false);
    assert.equal(isAiTutorConfigured({ TELEGRAM_AI_BASE_URL: 'https://api.example.com/v1' }), false);
    assert.equal(
      isAiTutorConfigured({
        TELEGRAM_AI_BASE_URL: 'https://api.example.com/v1',
        TELEGRAM_AI_MODEL: 'gpt-4o-mini',
      }),
      true,
    );
  });

  test('streamOpenAiChat parses fragmented SSE frames and stops at [DONE]', async () => {
    let capturedUrl = '';
    let capturedAuth = '';

    const sseFrames = [
      ': keepalive\n\n',
      'data: {"choices":[{"delta":{"content":"Реш"}}]}\n',
      'data: {"choices":[{"delta":{"content":"ение: "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"$x^2 = 4$"}}]}\n',
      'data: [DONE]\n',
      'data: {"choices":[{"delta":{"content":"IGNORED"}}]}\n',
    ].join('');

    // Slice SSE stream mid-line and mid-JSON to verify buffering across arbitrary chunks.
    const encoder = new TextEncoder();
    const bytes = encoder.encode(sseFrames);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const cuts = [0, 22, 48, 95, 130, bytes.length];
        for (let i = 0; i < cuts.length - 1; i += 1) {
          controller.enqueue(bytes.slice(cuts[i], cuts[i + 1]));
        }
        controller.close();
      },
    });

    const mockFetch: FetchLike = async (input, init) => {
      capturedUrl = String(input);
      const headers = new Headers(init?.headers);
      capturedAuth = headers.get('Authorization') || '';
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    };

    const collected: string[] = [];
    for await (const chunk of streamOpenAiChat({
      baseUrl: 'https://llm.example.com/v1/',
      apiKey: 'sk-test-secret',
      model: 'math-tutor',
      systemPrompt: 'Ты репетитор.',
      userPrompt: 'Реши x^2 = 4',
      fetchImpl: mockFetch,
    })) {
      collected.push(chunk);
    }

    assert.equal(capturedUrl, 'https://llm.example.com/v1/chat/completions');
    assert.equal(capturedAuth, 'Bearer sk-test-secret');
    assert.equal(collected.join(''), 'Решение: $x^2 = 4$');
  });
});
