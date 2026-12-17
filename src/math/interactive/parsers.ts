import { validateCheckCore } from './checkVerifier.ts';
import type {
  CheckCoreSpec,
  InteractiveParseError,
  MatchPairSpec,
  ParsedCheckBlock,
  ParsedMatchBlock,
  ParsedOrderBlock,
  ParsedStepsBlock,
  StepItemSpec,
} from './types.ts';
import {
  FORBIDDEN_CONTROL_RE,
  isRecord,
  parseSourceToObject,
  readOptionalText,
  readRequiredText,
} from './yamlMini.ts';

export function parseCheckBlock(source: string): ParsedCheckBlock | InteractiveParseError {
  const raw = parseSourceToObject(source);
  if (!raw.ok) return { ok: false, kind: 'check', error: raw.error };

  const titleRes = readOptionalText(raw.data, 'title', 160, 'title');
  if (!titleRes.ok) return { ok: false, kind: 'check', error: titleRes.error };

  const core = validateCheckCore(raw.data);
  if (!core.ok) return { ok: false, kind: 'check', error: core.error };

  return {
    ok: true,
    kind: 'check',
    ...(titleRes.value ? { title: titleRes.value } : {}),
    ...core.spec,
  };
}

export function parseStepsBlock(source: string): ParsedStepsBlock | InteractiveParseError {
  const raw = parseSourceToObject(source);
  if (!raw.ok) return { ok: false, kind: 'steps', error: raw.error };

  const titleRes = readOptionalText(raw.data, 'title', 160, 'title');
  if (!titleRes.ok) return { ok: false, kind: 'steps', error: titleRes.error };

  const promptRes = readOptionalText(raw.data, 'prompt', 2000, 'prompt');
  if (!promptRes.ok) return { ok: false, kind: 'steps', error: promptRes.error };

  const rawSteps = raw.data.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length < 2 || rawSteps.length > 12) {
    return {
      ok: false,
      kind: 'steps',
      error: 'Поле «steps» должно быть массивом от 2 до 12 шагов',
    };
  }

  const steps: StepItemSpec[] = [];
  for (let i = 0; i < rawSteps.length; i += 1) {
    const item = rawSteps[i];
    if (!isRecord(item)) {
      return { ok: false, kind: 'steps', error: `Шаг ${i + 1} должен быть объектом` };
    }
    const stepTitle = readOptionalText(item, 'title', 160, `steps[${i}].title`);
    if (!stepTitle.ok) return { ok: false, kind: 'steps', error: stepTitle.error };

    const bodyRes = readRequiredText(item, 'body', 2000, `steps[${i}].body`);
    if (!bodyRes.ok) return { ok: false, kind: 'steps', error: bodyRes.error };

    let microCheck: CheckCoreSpec | undefined;
    if (item.check !== undefined && item.check !== null) {
      if (!isRecord(item.check)) {
        return {
          ok: false,
          kind: 'steps',
          error: `Шаг ${i + 1}: поле «check» должно быть объектом`,
        };
      }
      const validated = validateCheckCore(item.check, `Шаг ${i + 1}`);
      if (!validated.ok) return { ok: false, kind: 'steps', error: validated.error };
      microCheck = validated.spec;
    }

    steps.push({
      ...(stepTitle.value ? { title: stepTitle.value } : {}),
      body: bodyRes.value,
      ...(microCheck ? { check: microCheck } : {}),
    });
  }

  return {
    ok: true,
    kind: 'steps',
    ...(titleRes.value ? { title: titleRes.value } : {}),
    ...(promptRes.value ? { prompt: promptRes.value } : {}),
    steps,
  };
}

export function parseOrderBlock(source: string): ParsedOrderBlock | InteractiveParseError {
  const raw = parseSourceToObject(source);
  if (!raw.ok) return { ok: false, kind: 'order', error: raw.error };

  const titleRes = readOptionalText(raw.data, 'title', 160, 'title');
  if (!titleRes.ok) return { ok: false, kind: 'order', error: titleRes.error };

  const promptRes = readRequiredText(raw.data, 'prompt', 2000, 'prompt');
  if (!promptRes.ok) return { ok: false, kind: 'order', error: promptRes.error };

  const hintRes = readOptionalText(raw.data, 'hint', 1000, 'hint');
  if (!hintRes.ok) return { ok: false, kind: 'order', error: hintRes.error };

  const explainRes = readOptionalText(raw.data, 'explain', 2000, 'explain');
  if (!explainRes.ok) return { ok: false, kind: 'order', error: explainRes.error };

  const rawItems = raw.data.items;
  if (!Array.isArray(rawItems) || rawItems.length < 3 || rawItems.length > 8) {
    return {
      ok: false,
      kind: 'order',
      error: 'Поле «items» должно содержать от 3 до 8 шагов в правильном порядке',
    };
  }

  const items: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < rawItems.length; i += 1) {
    const it = rawItems[i];
    if (typeof it !== 'string' || FORBIDDEN_CONTROL_RE.test(it)) {
      return { ok: false, kind: 'order', error: `Элемент items[${i}] должен быть корректной строкой` };
    }
    const clean = it.trim();
    if (!clean || clean.length > 400) {
      return { ok: false, kind: 'order', error: `Элемент items[${i}] не должен быть пустым или длиннее 400 символов` };
    }
    if (seen.has(clean)) {
      return { ok: false, kind: 'order', error: 'Пункты в «items» не должны повторяться' };
    }
    seen.add(clean);
    items.push(clean);
  }

  return {
    ok: true,
    kind: 'order',
    ...(titleRes.value ? { title: titleRes.value } : {}),
    prompt: promptRes.value,
    items,
    ...(hintRes.value ? { hint: hintRes.value } : {}),
    ...(explainRes.value ? { explain: explainRes.value } : {}),
  };
}

export function parseMatchBlock(source: string): ParsedMatchBlock | InteractiveParseError {
  const raw = parseSourceToObject(source);
  if (!raw.ok) return { ok: false, kind: 'match', error: raw.error };

  const titleRes = readOptionalText(raw.data, 'title', 160, 'title');
  if (!titleRes.ok) return { ok: false, kind: 'match', error: titleRes.error };

  const promptRes = readRequiredText(raw.data, 'prompt', 2000, 'prompt');
  if (!promptRes.ok) return { ok: false, kind: 'match', error: promptRes.error };

  const hintRes = readOptionalText(raw.data, 'hint', 1000, 'hint');
  if (!hintRes.ok) return { ok: false, kind: 'match', error: hintRes.error };

  const explainRes = readOptionalText(raw.data, 'explain', 2000, 'explain');
  if (!explainRes.ok) return { ok: false, kind: 'match', error: explainRes.error };

  const rawPairs = raw.data.pairs;
  if (!Array.isArray(rawPairs) || rawPairs.length < 3 || rawPairs.length > 6) {
    return {
      ok: false,
      kind: 'match',
      error: 'Поле «pairs» должно содержать от 3 до 6 пар { left, right }',
    };
  }

  const pairs: MatchPairSpec[] = [];
  const seenLeft = new Set<string>();
  const seenRight = new Set<string>();

  for (let i = 0; i < rawPairs.length; i += 1) {
    const p = rawPairs[i];
    if (!isRecord(p)) {
      return { ok: false, kind: 'match', error: `Пара pairs[${i}] должна быть объектом { left, right }` };
    }
    const leftRes = readRequiredText(p, 'left', 300, `pairs[${i}].left`);
    if (!leftRes.ok) return { ok: false, kind: 'match', error: leftRes.error };
    const rightRes = readRequiredText(p, 'right', 300, `pairs[${i}].right`);
    if (!rightRes.ok) return { ok: false, kind: 'match', error: rightRes.error };

    if (seenLeft.has(leftRes.value)) {
      return { ok: false, kind: 'match', error: 'Левые элементы пар «pairs» не должны повторяться' };
    }
    if (seenRight.has(rightRes.value)) {
      return { ok: false, kind: 'match', error: 'Правые элементы пар «pairs» не должны повторяться' };
    }
    seenLeft.add(leftRes.value);
    seenRight.add(rightRes.value);
    pairs.push({ left: leftRes.value, right: rightRes.value });
  }

  return {
    ok: true,
    kind: 'match',
    ...(titleRes.value ? { title: titleRes.value } : {}),
    prompt: promptRes.value,
    pairs,
    ...(hintRes.value ? { hint: hintRes.value } : {}),
    ...(explainRes.value ? { explain: explainRes.value } : {}),
  };
}
