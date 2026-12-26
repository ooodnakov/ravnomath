import { relative } from 'node:path';
import type { Plugin } from 'vite';

const ORDINARY_CHUNK_BUDGET_BYTES = 500_000;
const MAX_REPORTED_MODULES = 8;

const EXCALIDRAW_PROD_MODULE = /(?:^|\/)@excalidraw\/excalidraw\/dist\/prod\/.+\.js(?:\?|$)/;
const EXCALIDRAW_CHUNK_NAME = /(?:^|\/)excalidraw-/;
const JSXGRAPH_MODULE = /(?:^|\/)node_modules\/jsxgraph\//;
const MERMAID_PARSER_MODULE = /(?:^|\/)node_modules\/(?:.+\/)?@mermaid-js\/parser\//;
const WHITEBOARD_CANVAS_MODULE = /(?:^|\/)src\/whiteboard\/WhiteboardCanvas\.tsx(?:\?|$)/;

interface ChunkBudgetAllowance {
  readonly name: string;
  readonly maxBytes: number;
  readonly rationale: string;
  readonly modulePatterns: readonly RegExp[];
  readonly requiredModulePattern?: RegExp;
}

/**
 * Narrow, module-path-checked exceptions for prebuilt/unsplittable payloads.
 * Every real module in a chunk must match the allowance; anything else is
 * held to the ordinary 500,000-byte budget.
 */
const CHUNK_BUDGET_ALLOWANCES: readonly ChunkBudgetAllowance[] = [
  {
    name: 'excalidraw-font-subset',
    maxBytes: 2_000_000,
    rationale:
      'Single prebuilt Excalidraw module (dist/prod/chunk-EIO257PC.js, 1.82 MB) with an embedded font-subsetting WASM payload; only loaded by the lazy subset worker used when exporting/processing images.',
    modulePatterns: [/\/node_modules\/@excalidraw\/excalidraw\/dist\/prod\/chunk-EIO257PC\.js$/],
  },
  {
    name: 'jsxgraph',
    maxBytes: 1_100_000,
    rationale:
      'JSXGraph is a single tightly cyclic JXG registry: src/index.js side-effect imports every element/parser/renderer module, all mutating the same singleton. Splitting its modules risks initialization-order regressions. It is loaded only by the lazy GeometryModel.',
    modulePatterns: [/\/node_modules\/jsxgraph\/src\/.+\.js$/],
  },
  {
    name: 'mermaid-parser-core',
    maxBytes: 750_000,
    rationale:
      'Prebuilt @mermaid-js/parser 1.2.1 chunk-FOHPRMQF.mjs bundles the generated Mermaid parser core with its Langium/Chevrotain runtime; only loaded by lazy Mermaid diagram chunks.',
    modulePatterns: [
      /\/node_modules\/mermaid\/node_modules\/@mermaid-js\/parser\/dist\/(?:mermaid-parser\.core\.mjs|chunks\/mermaid-parser\.core\/chunk-[^/]+\.mjs)$/,
    ],
    requiredModulePattern:
      /\/node_modules\/mermaid\/node_modules\/@mermaid-js\/parser\/dist\/chunks\/mermaid-parser\.core\/chunk-FOHPRMQF\.mjs$/,
  },
];

function formatModules(modules: readonly string[]): string {
  if (modules.length === 0) return '(virtual only)';
  const listed = modules.slice(0, MAX_REPORTED_MODULES).map((id) => relative(process.cwd(), id).replaceAll('\\', '/'));
  const extra = modules.length - listed.length;
  return extra > 0 ? `${listed.join(', ')} (+${extra} more)` : listed.join(', ');
}

const MAX_CHUNK_BUDGET_BYTES = Math.max(
  ORDINARY_CHUNK_BUDGET_BYTES,
  ...CHUNK_BUDGET_ALLOWANCES.map((allowance) => allowance.maxBytes),
);

/**
 * Vite's generic chunk-size reporter runs at this ceiling. Our plugin below
 * enforces the real 500,000-byte budget for every ordinary chunk, so raising
 * the reporter ceiling does not relax the build rule.
 */
export const CHUNK_SIZE_WARNING_LIMIT_KB = Math.ceil(MAX_CHUNK_BUDGET_BYTES / 1000);

export function bundleBudgetPlugin(): Plugin {
  return {
    name: 'anymath:bundle-budget',
    apply: 'build',
    enforce: 'post',
    generateBundle(_outputOptions, bundle) {
      const violations: string[] = [];
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue;
        const bytes = Buffer.byteLength(output.code, 'utf8');
        if (bytes <= ORDINARY_CHUNK_BUDGET_BYTES) continue;

        const modules = output.moduleIds
          .filter((id) => !id.startsWith('\0') && id !== 'vite/preload-helper')
          .map((id) => id.replaceAll('\\', '/'));
        const matchingAllowance = CHUNK_BUDGET_ALLOWANCES.find(
          ({ modulePatterns, requiredModulePattern }) =>
            modules.length > 0 &&
            modules.every((id) => modulePatterns.some((pattern) => pattern.test(id))) &&
            (!requiredModulePattern || modules.some((id) => requiredModulePattern.test(id))),
        );

        if (matchingAllowance) {
          if (bytes <= matchingAllowance.maxBytes) continue;
          violations.push(
            `${output.fileName} is ${bytes} bytes, above its ${matchingAllowance.name} cap of ${matchingAllowance.maxBytes} bytes (${matchingAllowance.rationale})`,
          );
          continue;
        }

        violations.push(
          `${output.fileName} is ${bytes} bytes, above the ${ORDINARY_CHUNK_BUDGET_BYTES}-byte ordinary chunk budget without a narrow module-path allowance; modules: ${formatModules(modules)}`,
        );
      }

      const staticClosure = (startFileNames: readonly string[]): string[] => {
        const reached = new Set<string>();
        const stack = [...startFileNames];
        while (stack.length > 0) {
          const fileName = stack.pop()!;
          if (reached.has(fileName)) continue;
          const chunk = bundle[fileName];
          if (chunk?.type !== 'chunk') continue;
          reached.add(fileName);
          stack.push(...(chunk.imports ?? []));
        }
        return [...reached];
      };

      const whiteboardChunks = new Set<string>();
      for (const output of Object.values(bundle)) {
        if (
          output.type === 'chunk' &&
          output.moduleIds.some((id) => WHITEBOARD_CANVAS_MODULE.test(id.replaceAll('\\', '/')))
        ) {
          whiteboardChunks.add(output.fileName);
        }
      }

      for (const output of Object.values(bundle)) {
        if (
          output.type !== 'chunk' ||
          !output.moduleIds.some((id) => EXCALIDRAW_PROD_MODULE.test(id.replaceAll('\\', '/')))
        ) {
          continue;
        }
        const reachedWhiteboard = staticClosure(output.imports).find((fileName) => whiteboardChunks.has(fileName));
        if (reachedWhiteboard) {
          violations.push(
            `${output.fileName} statically reaches ${reachedWhiteboard}, which contains src/whiteboard/WhiteboardCanvas.tsx; keep Excalidraw vendor chunks free of static edges into the whiteboard feature`,
          );
        }
      }

      const forbiddenVendor = (fileName: string): string | undefined => {
        const chunk = bundle[fileName];
        if (chunk?.type !== 'chunk') return undefined;
        if (EXCALIDRAW_CHUNK_NAME.test(chunk.fileName)) return 'excalidraw-*';
        for (const id of chunk.moduleIds) {
          const normalized = id.replaceAll('\\', '/');
          if (EXCALIDRAW_PROD_MODULE.test(normalized)) return 'excalidraw-*';
          if (JSXGRAPH_MODULE.test(normalized)) return 'jsxgraph-vendor';
          if (MERMAID_PARSER_MODULE.test(normalized)) return 'mermaid parser';
        }
        return undefined;
      };

      for (const entry of Object.values(bundle)) {
        if (entry.type !== 'chunk' || !entry.isEntry) continue;
        for (const fileName of staticClosure([entry.fileName])) {
          const forbidden = forbiddenVendor(fileName);
          if (!forbidden) continue;
          violations.push(
            `${entry.fileName} statically reaches ${fileName}, which contains the ${forbidden} payload; keep entry chunks and their static import graph free of heavy lazy vendor payloads`,
          );
          break;
        }
      }

      if (violations.length > 0) {
        this.error(`Production JS chunk budget failed:\n${violations.join('\n')}`);
      }
    },
  };
}
