export interface GeometryBlockSpec {
  construction: 'triangle-altitudes';
  title?: string;
  prompt?: string;
}

type GeometryParseResult =
  | { ok: true; value: GeometryBlockSpec }
  | { ok: false; error: string };

const TEXT_LIMITS = { title: 120, prompt: 500 } as const;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;

export function parseGeometryBlock(source: string): GeometryParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return { ok: false, error: 'Укажите настройки построения в формате JSON' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Настройки построения должны быть объектом JSON' };
  }

  const data = parsed as Record<string, unknown>;
  if (Object.keys(data).some((key) => key !== 'construction' && key !== 'title' && key !== 'prompt')) {
    return { ok: false, error: 'Разрешены только поля «construction», «title» и «prompt»' };
  }
  if (data.construction !== 'triangle-altitudes') {
    return { ok: false, error: 'В поле «construction» укажите «triangle-altitudes»' };
  }

  const value: GeometryBlockSpec = { construction: data.construction };
  for (const key of ['title', 'prompt'] as const) {
    const raw = data[key];
    if (raw === undefined) continue;
    const text = typeof raw === 'string' ? raw.trim() : '';
    const limit = TEXT_LIMITS[key];
    if (!text || text.length > limit || CONTROL_CHARACTERS.test(text)) {
      return { ok: false, error: `Поле «${key}» должно содержать от 1 до ${limit} символов в одной строке` };
    }
    value[key] = text;
  }

  return { ok: true, value };
}
