import katex from 'katex';
import { convertToExcalidrawElements } from '@excalidraw/excalidraw';
import type { BinaryFileData, DataURL } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement, ExcalidrawImageElement, FileId } from '@excalidraw/excalidraw/element/types';

export interface FormulaPreset {
  id: string;
  label: string;
  latex: string;
}

export const FORMULA_PRESETS: readonly FormulaPreset[] = [
  { id: 'frac', label: 'Дробь', latex: '\\frac{a}{b}' },
  { id: 'sqrt', label: 'Корень', latex: '\\sqrt{x^2 + y^2}' },
  { id: 'quad', label: 'Квадратное ур.', latex: 'x_{1,2} = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}' },
  { id: 'system', label: 'Система', latex: '\\begin{cases} 2x + y = 7 \\\\ x - y = 2 \\end{cases}' },
  { id: 'integral', label: 'Интеграл', latex: '\\int_{a}^{b} f(x)\\,dx' },
  { id: 'sum', label: 'Сумма', latex: '\\sum_{k=1}^{n} a_k' },
  { id: 'lim', label: 'Предел', latex: '\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1' },
  { id: 'vec', label: 'Вектор', latex: '\\vec{a} \\cdot \\vec{b} = |\\vec{a}|\\,|\\vec{b}|\\cos\\varphi' },
];

export interface FormulaColorOption {
  id: string;
  label: string;
  color: string;
}

export const FORMULA_COLORS: readonly FormulaColorOption[] = [
  { id: 'ink', label: 'Графит', color: '#151b20' },
  { id: 'cobalt', label: 'Кобальт', color: '#1f4fd8' },
  { id: 'forest', label: 'Изумруд', color: '#1d6b46' },
  { id: 'terracotta', label: 'Терракота', color: '#a24a28' },
];

export type FormulaSizePreset = 'normal' | 'large' | 'display';

export const FORMULA_FONT_SIZES: Record<FormulaSizePreset, number> = {
  normal: 22,
  large: 30,
  display: 40,
};

function encodeBase64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function measureMathMlBox(mathHtml: string, fontSizePx: number): { width: number; height: number } {
  if (typeof document === 'undefined') {
    return { width: 220, height: Math.round(fontSizePx * 2.4) };
  }
  const probe = document.createElement('div');
  probe.style.position = 'fixed';
  probe.style.left = '-99999px';
  probe.style.top = '-99999px';
  probe.style.visibility = 'hidden';
  probe.style.pointerEvents = 'none';
  probe.style.display = 'inline-block';
  probe.style.padding = '12px 16px';
  probe.style.fontSize = `${fontSizePx}px`;
  probe.style.lineHeight = '1.35';
  probe.style.fontFamily =
    '"Cambria Math", "STIX Two Math", "Latin Modern Math", "Times New Roman", serif';
  probe.style.whiteSpace = 'nowrap';
  // Uses KaTeX's trusted mathml output (trust: false) strictly for offscreen measurement.
  const parser = new DOMParser();
  const parsed = parser.parseFromString(mathHtml, 'text/html');
  while (parsed.body.firstChild) {
    probe.appendChild(document.adoptNode(parsed.body.firstChild));
  }
  document.body.appendChild(probe);
  try {
    const rect = probe.getBoundingClientRect();
    const width = Math.max(64, Math.ceil(rect.width + 16));
    const height = Math.max(44, Math.ceil(rect.height + 12));
    return { width, height };
  } finally {
    probe.remove();
  }
}

export interface RenderedFormulaAsset {
  file: BinaryFileData;
  width: number;
  height: number;
}

/**
 * Renders a LaTeX expression to a self-contained SVG data URL using KaTeX MathML output
 * so Excalidraw canvas images render crisply offline without external font dependencies.
 */
export function buildFormulaSvgAsset(
  latex: string,
  options: {
    fontSize?: number;
    color?: string;
    fileId?: string;
  } = {},
): RenderedFormulaAsset {
  const cleanLatex = latex.trim();
  const fontSize = options.fontSize ?? FORMULA_FONT_SIZES.large;
  const color = options.color ?? '#151b20';
  const mathml = katex.renderToString(cleanLatex, {
    output: 'mathml',
    displayMode: true,
    throwOnError: false,
    trust: false,
    strict: 'ignore',
  });

  const { width, height } = measureMathMlBox(mathml, fontSize);
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<foreignObject x="0" y="0" width="${width}" height="${height}">`,
    `<div xmlns="http://www.w3.org/1999/xhtml" style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;padding:8px 12px;box-sizing:border-box;color:${color};font-size:${fontSize}px;line-height:1.3;font-family:'Cambria Math','STIX Two Math','Latin Modern Math','Times New Roman',serif;">`,
    mathml,
    '</div>',
    '</foreignObject>',
    '</svg>',
  ].join('');

  const dataURL = `data:image/svg+xml;base64,${encodeBase64Utf8(svg)}` as DataURL;
  const id = (options.fileId || `formula-${crypto.randomUUID()}`) as FileId;

  return {
    file: {
      id,
      mimeType: 'image/svg+xml',
      dataURL,
      created: Date.now(),
    },
    width,
    height,
  };
}

export function createFormulaImageElement(params: {
  latex: string;
  color: string;
  sizePreset: FormulaSizePreset;
  centerX: number;
  centerY: number;
  existingElement?: ExcalidrawImageElement | null;
}): { element: ExcalidrawImageElement; file: BinaryFileData } {
  const fontSize = FORMULA_FONT_SIZES[params.sizePreset];
  const asset = buildFormulaSvgAsset(params.latex, {
    fontSize,
    color: params.color,
  });

  const x = params.existingElement
    ? params.existingElement.x
    : Math.round(params.centerX - asset.width / 2);
  const y = params.existingElement
    ? params.existingElement.y
    : Math.round(params.centerY - asset.height / 2);

  const now = Date.now();
  const baseVersion = params.existingElement ? params.existingElement.version + 1 : 1;
  const element: ExcalidrawImageElement = {
    id: params.existingElement ? params.existingElement.id : crypto.randomUUID(),
    type: 'image',
    x,
    y,
    width: asset.width,
    height: asset.height,
    angle: params.existingElement?.angle ?? 0,
    strokeColor: 'transparent',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 1,
    strokeStyle: 'solid',
    roughness: 0,
    opacity: 100,
    groupIds: params.existingElement?.groupIds ?? [],
    frameId: params.existingElement?.frameId ?? null,
    index: params.existingElement?.index ?? null,
    roundness: null,
    seed: Math.floor(Math.random() * 2_000_000_000),
    version: baseVersion,
    versionNonce: Math.floor(Math.random() * 2_000_000_000),
    isDeleted: false,
    boundElements: params.existingElement?.boundElements ?? null,
    updated: now,
    link: null,
    locked: false,
    status: 'saved',
    fileId: asset.file.id,
    scale: [1, 1],
    crop: null,
    customData: {
      kind: 'anymath-formula',
      latex: params.latex.trim(),
      color: params.color,
      sizePreset: params.sizePreset,
    },
  };

  return { element, file: asset.file };
}

/**
 * Generates a clean grouped Cartesian coordinate plane (axes + tick marks + labels)
 * centered at the current viewport coordinates.
 * Uses pure `line` elements (never `arrow`) so Excalidraw's arrow auto-binding can
 * never pull an axis crooked when nearby text labels change font size.
 */
export function createCartesianAxesElements(centerX: number, centerY: number): ExcalidrawElement[] {
  const cx = Math.round(centerX / 20) * 20;
  const cy = Math.round(centerY / 20) * 20;
  const half = 200;
  const step = 40;
  const headLen = 12;
  const headHalf = 6;
  const groupId = `axes-${crypto.randomUUID()}`;

  const skeletons: Array<Record<string, unknown>> = [
    // X axis shaft
    {
      type: 'line',
      x: cx - half,
      y: cy,
      width: half * 2,
      height: 0,
      points: [
        [0, 0],
        [half * 2, 0],
      ],
      strokeColor: '#151b20',
      strokeWidth: 2,
      roughness: 0,
      roundness: null,
      groupIds: [groupId],
    },
    // X axis arrowhead
    {
      type: 'line',
      x: cx + half - headLen,
      y: cy - headHalf,
      width: headLen,
      height: headHalf * 2,
      points: [
        [0, 0],
        [headLen, headHalf],
        [0, headHalf * 2],
      ],
      strokeColor: '#151b20',
      strokeWidth: 2,
      roughness: 0,
      roundness: null,
      groupIds: [groupId],
    },
    // Y axis shaft (top-to-bottom so all coordinates are non-negative)
    {
      type: 'line',
      x: cx,
      y: cy - half,
      width: 0,
      height: half * 2,
      points: [
        [0, 0],
        [0, half * 2],
      ],
      strokeColor: '#151b20',
      strokeWidth: 2,
      roughness: 0,
      roundness: null,
      groupIds: [groupId],
    },
    // Y axis arrowhead
    {
      type: 'line',
      x: cx - headHalf,
      y: cy - half,
      width: headHalf * 2,
      height: headLen,
      points: [
        [0, headLen],
        [headHalf, 0],
        [headHalf * 2, headLen],
      ],
      strokeColor: '#151b20',
      strokeWidth: 2,
      roughness: 0,
      roundness: null,
      groupIds: [groupId],
    },
    // Labels x, y, 0 positioned clear of shafts and arrowheads even at large font sizes
    {
      type: 'text',
      x: cx + half + 12,
      y: cy + 8,
      text: 'x',
      fontSize: 20,
      fontFamily: 3,
      textAlign: 'left',
      strokeColor: '#151b20',
      groupIds: [groupId],
    },
    {
      type: 'text',
      x: cx + 16,
      y: cy - half - 8,
      text: 'y',
      fontSize: 20,
      fontFamily: 3,
      textAlign: 'left',
      strokeColor: '#151b20',
      groupIds: [groupId],
    },
    {
      type: 'text',
      x: cx - 24,
      y: cy + 8,
      text: '0',
      fontSize: 16,
      fontFamily: 3,
      textAlign: 'right',
      strokeColor: '#4a5562',
      groupIds: [groupId],
    },
  ];

  // Tick marks along X and Y axes
  for (let i = -4; i <= 4; i += 1) {
    if (i === 0) continue;
    skeletons.push(
      {
        type: 'line',
        x: cx + i * step,
        y: cy - 5,
        width: 0,
        height: 10,
        points: [
          [0, 0],
          [0, 10],
        ],
        strokeColor: '#4a5562',
        strokeWidth: 1,
        roughness: 0,
        roundness: null,
        groupIds: [groupId],
      },
      {
        type: 'line',
        x: cx - 5,
        y: cy - i * step,
        width: 10,
        height: 0,
        points: [
          [0, 0],
          [10, 0],
        ],
        strokeColor: '#4a5562',
        strokeWidth: 1,
        roughness: 0,
        roundness: null,
        groupIds: [groupId],
      },
    );
  }

  return convertToExcalidrawElements(
    skeletons as Parameters<typeof convertToExcalidrawElements>[0],
    { regenerateIds: true },
  );
}
