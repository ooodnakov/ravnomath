import type { Plugin } from 'vite';

const JSXGRAPH_JESSIECODE_SUFFIX = '/jsxgraph/src/parser/jessiecode.js';

// Anchors from the installed jsxgraph 1.14.4 src/parser/jessiecode.js.
const COMPILER_GUARD = '        if (this.board.options.jc.compile) {\n';
const COMPILER_TO_INTERPRETER =
  '        } else {\n            /** @ignore */\n            fun = (function (_pstack, that, id) {\n';
const COMPILER_EVAL_CALL = '                    fun = eval(str)(jc);\n';
const INTERPRETER_CLOSE = '            }(list, this, scope.id));\n        }\n';
const INTERPRETER_END = '            }(list, this, scope.id));\n';

function requireUniqueAnchor(source: string, anchor: string, label: string, id: string): number {
  const index = source.indexOf(anchor);
  if (index === -1 || source.indexOf(anchor, index + 1) !== -1) {
    throw new Error(
      `jsxgraph-interpreter: expected exactly one ${label} anchor in jsxgraph 1.14.4 ${id}; refusing package drift`,
    );
  }
  return index;
}

function transformJessieCode(source: string, id: string): string {
  const guardStart = requireUniqueAnchor(source, COMPILER_GUARD, 'compiler guard', id);
  const evalCallStart = requireUniqueAnchor(source, COMPILER_EVAL_CALL, 'direct eval call', id);
  const interpreterStart = requireUniqueAnchor(source, COMPILER_TO_INTERPRETER, 'interpreter branch', id);
  const interpreterCloseStart = requireUniqueAnchor(source, INTERPRETER_CLOSE, 'interpreter closing brace', id);

  if (!(guardStart < evalCallStart && evalCallStart < interpreterStart && interpreterStart < interpreterCloseStart)) {
    throw new Error(
      `jsxgraph-interpreter: unexpected compiler/interpreter layout in jsxgraph 1.14.4 ${id}; refusing package drift`,
    );
  }

  const keptInterpreter = source.slice(
    interpreterStart + '        } else {\n'.length,
    interpreterCloseStart + INTERPRETER_END.length,
  );
  const transformed =
    source.slice(0, guardStart) + keptInterpreter + source.slice(interpreterCloseStart + INTERPRETER_CLOSE.length);

  if (transformed.includes('eval(str)')) {
    throw new Error(
      `jsxgraph-interpreter: direct eval compiler survived transformation in jsxgraph 1.14.4 ${id}; refusing output`,
    );
  }

  return transformed;
}

function isJessieCodeModule(id: string): boolean {
  const cleanId = id.split(/[?#]/, 1)[0].replace(/\\/g, '/');
  return cleanId.endsWith(JSXGRAPH_JESSIECODE_SUFFIX);
}

export function jsxgraphInterpreter(): Plugin {
  return {
    name: 'anymath-jsxgraph-interpreter',
    enforce: 'pre',
    config(_config, { command }) {
      if (command !== 'serve') return;
      return {
        optimizeDeps: {
          exclude: ['jsxgraph'],
        },
      };
    },
    transform(code, id) {
      if (!isJessieCodeModule(id)) return null;
      return transformJessieCode(code, id);
    },
  };
}
