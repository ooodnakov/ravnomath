import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT = path.resolve(import.meta.dir, '..');

function scanFiles(pattern: string): string[] {
  const glob = new Bun.Glob(pattern);
  const files: string[] = [];
  for (const rel of glob.scanSync({ cwd: ROOT })) {
    files.push(rel.replace(/\\/g, '/'));
  }
  return files.sort();
}

function readRel(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

/**
 * Strip CSS block comments while preserving newlines so match offsets map to
 * exact 1-based line numbers in the original file.
 */
function stripCssComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
}

function parseSourceFile(relPath: string, source: string): ts.SourceFile {
  const kind = relPath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, false, kind);
}

function getJsxAttrName(prop: ts.JsxAttribute, sf: ts.SourceFile): string {
  return ts.isIdentifier(prop.name) ? prop.name.text : prop.name.getText(sf);
}

function getJsxStringAttr(
  attrs: ts.JsxAttributes,
  attrName: string,
  sf: ts.SourceFile,
): string | null {
  for (const prop of attrs.properties) {
    if (!ts.isJsxAttribute(prop)) continue;
    if (getJsxAttrName(prop, sf) !== attrName) continue;
    if (prop.initializer && ts.isStringLiteral(prop.initializer)) {
      return prop.initializer.text;
    }
  }
  return null;
}

function hasJsxAttr(
  attrs: ts.JsxAttributes,
  attrName: string,
  sf: ts.SourceFile,
): boolean {
  return attrs.properties.some(
    (prop) => ts.isJsxAttribute(prop) && getJsxAttrName(prop, sf) === attrName,
  );
}

function lineNumberAt(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (source.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function linePreviewAt(source: string, index: number): string {
  const lineStart = source.lastIndexOf('\n', index) + 1;
  const lineEnd = source.indexOf('\n', index);
  const raw = source.slice(lineStart, lineEnd === -1 ? source.length : lineEnd);
  return raw.trim();
}

function formatFailures(summary: string, violations: readonly string[]): string {
  return `${summary}\n${violations.map((item) => `  - ${item}`).join('\n')}`;
}

function assertNoViolations(summary: string, violations: readonly string[]): void {
  if (violations.length > 0) {
    throw new Error(formatFailures(summary, violations));
  }
  expect(violations).toEqual([]);
}

interface CssRuleBlock {
  selector: string;
  body: string;
  bodyStart: number;
}

/**
 * Extract innermost `{ ... }` declaration blocks along with their selector text
 * and character offset of the block body. Handles `@media` wrappers cleanly
 * because outer at-rule blocks contain `{` inside them and are skipped in favor
 * of leaf rule blocks.
 */
function extractCssRuleBlocks(css: string): CssRuleBlock[] {
  const blocks: CssRuleBlock[] = [];
  const regex = /([^{};@][^{}]*)\{([^{}]*)\}/g;
  for (const match of css.matchAll(regex)) {
    const rawSelector = match[1] ?? '';
    const body = match[2] ?? '';
    const fullIndex = match.index ?? 0;
    const selector = rawSelector.replace(/\s+/g, ' ').trim();
    if (!selector) continue;
    const bodyStart = fullIndex + rawSelector.length + 1;
    blocks.push({ selector, body, bodyStart });
  }
  return blocks;
}

/**
 * Extract the top-level declaration block for a specific `:root` selector in
 * `src/styles.css` (e.g. `:root` or `:root[data-theme='dark']`).
 */
function extractRootBlock(css: string, selector: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`, 'm');
  const match = css.match(pattern);
  return match?.[1] ?? null;
}

const cssFiles = scanFiles('src/**/*.css');
const tsFiles = scanFiles('src/**/*.{ts,tsx}');
const tsxFiles = scanFiles('src/**/*.tsx');

/**
 * Intentional non-white-text uses of `background: var(--accent-strong)`:
 * - Range slider thumbs have no overlaid text and benefit from a lighter hover
 *   fill in dark mode.
 * - `.note-selection-toolbar__btn` pairs `background: var(--accent-strong)`
 *   with `color: var(--surface)`, which inverts cleanly to dark ink on light
 *   accent in dark mode.
 */
const ACCENT_STRONG_BG_ALLOWLIST = new Set<string>([
  'src/math/geometry-lesson.css::.geometry-lesson__range:hover::-webkit-slider-thumb',
  'src/math/geometry-lesson.css::.geometry-lesson__range:hover::-moz-range-thumb',
  'src/notes/notes.css::.note-selection-toolbar__btn:hover',
]);

/**
 * Non-button container `<div>` click handlers (backdrop dismissal or highlight
 * click delegation on rendered lesson HTML) that are not fake interactive
 * buttons.
 */
function isAllowedDivClickContainer(
  relPath: string,
  attrs: ts.JsxAttributes,
  sf: ts.SourceFile,
): boolean {
  if (getJsxStringAttr(attrs, 'aria-hidden', sf) === 'true') return true;
  if (getJsxStringAttr(attrs, 'role', sf) === 'dialog') return true;
  if (
    relPath === 'src/notes/LessonSelectionNotes.tsx' &&
    getJsxStringAttr(attrs, 'className', sf) === 'note-body-stage'
  ) {
    return true;
  }
  return false;
}

describe('UI design-system invariants (DESIGN.md)', () => {
  test('1. zero CSS gradients in src/**/*.css', () => {
    const violations: string[] = [];
    const pattern =
      /\b(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/gi;

    for (const file of cssFiles) {
      const raw = readRel(file);
      const clean = stripCssComments(raw);
      for (const match of clean.matchAll(pattern)) {
        const index = match.index ?? 0;
        violations.push(`${file}:${lineNumberAt(raw, index)}: ${linePreviewAt(raw, index)}`);
      }
    }

    assertNoViolations(
      'CSS gradients are forbidden (use flat paper/surface tokens instead):',
      violations,
    );
  });

  test('2. zero text-transform: uppercase in src/**/*.css', () => {
    const violations: string[] = [];
    const pattern = /\btext-transform\s*:\s*uppercase\b/gi;

    for (const file of cssFiles) {
      const raw = readRel(file);
      const clean = stripCssComments(raw);
      for (const match of clean.matchAll(pattern)) {
        const index = match.index ?? 0;
        violations.push(`${file}:${lineNumberAt(raw, index)}: ${linePreviewAt(raw, index)}`);
      }
    }

    assertNoViolations(
      'text-transform: uppercase is forbidden by the typography contract:',
      violations,
    );
  });

  test('3. zero transition: all in src/**/*.css', () => {
    const violations: string[] = [];
    const pattern = /\btransition(?:-property)?\s*:\s*[^;{}]*\ball\b/gi;

    for (const file of cssFiles) {
      const raw = readRel(file);
      const clean = stripCssComments(raw);
      for (const match of clean.matchAll(pattern)) {
        const index = match.index ?? 0;
        violations.push(`${file}:${lineNumberAt(raw, index)}: ${linePreviewAt(raw, index)}`);
      }
    }

    assertNoViolations(
      'transition: all is forbidden (list explicit properties instead):',
      violations,
    );
  });

  test('4. zero will-change in src/**/*.css', () => {
    const violations: string[] = [];
    const pattern = /\bwill-change\s*:/gi;

    for (const file of cssFiles) {
      const raw = readRel(file);
      const clean = stripCssComments(raw);
      for (const match of clean.matchAll(pattern)) {
        const index = match.index ?? 0;
        violations.push(`${file}:${lineNumberAt(raw, index)}: ${linePreviewAt(raw, index)}`);
      }
    }

    assertNoViolations('will-change is forbidden in src/**/*.css:', violations);
  });

  test('5. zero direct color: var(--accent) in src/**/*.css', () => {
    const violations: string[] = [];
    // Matches `color: var(--accent)` or `color: var(--accent, fallback)` while
    // ignoring `--accent-ink`, `--accent-strong`, and `*-color` properties.
    const pattern = /(?:^|[;{\s])color\s*:\s*var\(\s*--accent\s*(?:,|\))/gm;

    for (const file of cssFiles) {
      const raw = readRel(file);
      const clean = stripCssComments(raw);
      for (const match of clean.matchAll(pattern)) {
        const matchText = match[0];
        const colorOffset = matchText.indexOf('color');
        const index = (match.index ?? 0) + Math.max(0, colorOffset);
        violations.push(`${file}:${lineNumberAt(raw, index)}: ${linePreviewAt(raw, index)}`);
      }
    }

    assertNoViolations(
      'Direct `color: var(--accent)` fails dark-mode contrast (use `color: var(--accent-ink)` instead):',
      violations,
    );
  });

  test('6. zero rgba(var(--ink-rgb)) inside *-backdrop rules in src/**/*.css', () => {
    const violations: string[] = [];
    const inkRgbPattern = /rgba?\(\s*var\(\s*--ink-rgb\b/gi;

    for (const file of cssFiles) {
      const raw = readRel(file);
      const clean = stripCssComments(raw);
      for (const block of extractCssRuleBlocks(clean)) {
        if (!/-backdrop\b/i.test(block.selector)) continue;
        for (const match of block.body.matchAll(inkRgbPattern)) {
          const index = block.bodyStart + (match.index ?? 0);
          violations.push(
            `${file}:${lineNumberAt(raw, index)} (${block.selector}): ${linePreviewAt(raw, index)}`,
          );
        }
      }
    }

    assertNoViolations(
      'Backdrops must use `var(--scrim)` / `var(--scrim-soft)`, never `rgba(var(--ink-rgb), ...)` (flips milky white in dark mode):',
      violations,
    );
  });

  test('7. zero unapproved background: var(--accent-strong) in src/**/*.css', () => {
    const violations: string[] = [];
    const bgAccentStrongPattern =
      /\bbackground(?:-color)?\s*:\s*var\(\s*--accent-strong\b/gi;

    for (const file of cssFiles) {
      const raw = readRel(file);
      const clean = stripCssComments(raw);
      for (const block of extractCssRuleBlocks(clean)) {
        for (const match of block.body.matchAll(bgAccentStrongPattern)) {
          const selectors = block.selector.split(',').map((s) => s.trim());
          const allAllowlisted =
            selectors.length > 0 &&
            selectors.every((sel) => ACCENT_STRONG_BG_ALLOWLIST.has(`${file}::${sel}`));
          if (allAllowlisted) continue;

          const index = block.bodyStart + (match.index ?? 0);
          violations.push(
            `${file}:${lineNumberAt(raw, index)} (${block.selector}): ${linePreviewAt(raw, index)}`,
          );
        }
      }
    }

    assertNoViolations(
      'Use `background: var(--accent-hover)` for filled accent hover behind `#ffffff` text (`--accent-strong` lightens in dark mode):',
      violations,
    );
  });

  test('8. single dangerouslySetInnerHTML boundary (only src/math/MathText.tsx)', () => {
    const violations: string[] = [];
    let mathTextHits = 0;

    for (const file of tsFiles) {
      const raw = readRel(file);
      if (!raw.includes('dangerouslySetInnerHTML')) continue;
      const sf = parseSourceFile(file, raw);

      const visit = (node: ts.Node): void => {
        if (ts.isIdentifier(node) && node.text === 'dangerouslySetInnerHTML') {
          const pos = node.getStart(sf);
          if (file === 'src/math/MathText.tsx') {
            mathTextHits += 1;
          } else {
            violations.push(`${file}:${lineNumberAt(raw, pos)}: ${linePreviewAt(raw, pos)}`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    assertNoViolations(
      'dangerouslySetInnerHTML is ONLY permitted inside src/math/MathText.tsx:',
      violations,
    );
    expect(mathTextHits).toBeGreaterThanOrEqual(1);

    const mathTextSource = readRel('src/math/MathText.tsx');
    expect(mathTextSource).toContain('trust: false');
  });

  test('9. zero exclamation marks in Russian UI copy in src/**/*.tsx', () => {
    const violations: string[] = [];
    const cyrillic = /[А-Яа-яЁё]/;

    for (const file of tsxFiles) {
      const raw = readRel(file);
      if (!raw.includes('!')) continue;
      const sf = parseSourceFile(file, raw);

      const visit = (node: ts.Node): void => {
        if (
          ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddle(node) ||
          ts.isTemplateTail(node) ||
          ts.isJsxText(node)
        ) {
          const text = node.text;
          if (cyrillic.test(text) && text.includes('!')) {
            const pos = node.getStart(sf);
            violations.push(`${file}:${lineNumberAt(raw, pos)}: ${linePreviewAt(raw, pos)}`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    assertNoViolations(
      'Exclamation marks (`!`) are forbidden in Russian UI copy:',
      violations,
    );
  });

  test('10. index.html declares color-scheme and theme-color meta tags', () => {
    const html = readRel('index.html');
    expect(html).toMatch(/<meta\s+name=["']color-scheme["']\s+content=["']light dark["']/i);
    expect(html).toMatch(/<meta\s+name=["']theme-color["']\s+content=["']#[0-9a-f]{6}["']/i);
  });

  test('11. zero clickable <div onClick=...> or <span onClick=...> in src/**/*.tsx', () => {
    const violations: string[] = [];

    for (const file of tsxFiles) {
      const raw = readRel(file);
      if (!raw.includes('onClick')) continue;
      const sf = parseSourceFile(file, raw);

      const visit = (node: ts.Node): void => {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
          const tag = node.tagName.getText(sf);
          if ((tag === 'div' || tag === 'span') && hasJsxAttr(node.attributes, 'onClick', sf)) {
            if (!(tag === 'div' && isAllowedDivClickContainer(file, node.attributes, sf))) {
              const pos = node.getStart(sf);
              violations.push(`${file}:${lineNumberAt(raw, pos)}: ${linePreviewAt(raw, pos)}`);
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    assertNoViolations(
      'Use semantic <button> or <a> elements instead of clickable <div>/<span>:',
      violations,
    );
  });

  test('12. src/styles.css defines required dark/light contrast tokens without blanket animation kill', () => {
    const raw = readRel('src/styles.css');
    const clean = stripCssComments(raw);

    const lightBlock = extractRootBlock(clean, ':root');
    const darkBlock = extractRootBlock(clean, ":root[data-theme='dark']");

    expect(lightBlock).not.toBeNull();
    expect(darkBlock).not.toBeNull();

    const requiredTokens = [
      '--scrim',
      '--scrim-soft',
      '--overlay-control-bg',
      '--overlay-control-fg',
      '--accent-ink',
      '--accent-hover',
      '--danger-fill',
      '--danger-fill-hover',
    ];

    const missing: string[] = [];
    for (const token of requiredTokens) {
      const decl = new RegExp(`(?:^|[;\\s])${token}\\s*:`);
      if (!lightBlock || !decl.test(lightBlock)) {
        missing.push(`src/styles.css (:root) missing ${token}`);
      }
      if (!darkBlock || !decl.test(darkBlock)) {
        missing.push(`src/styles.css (:root[data-theme='dark']) missing ${token}`);
      }
    }
    assertNoViolations('Required contrast tokens missing in src/styles.css:', missing);

    const blanketKillPattern =
      /\*\s*,\s*\*::before\s*,\s*\*::after\s*\{[^}]*\banimation-name\s*:\s*none\b/i;
    const killMatch = clean.match(blanketKillPattern);
    if (killMatch) {
      const line = lineNumberAt(raw, killMatch.index ?? 0);
      throw new Error(
        `src/styles.css:${line} contains a blanket universal animation-name: none kill; use targeted prefers-reduced-motion rules instead.`,
      );
    }
  });
});
