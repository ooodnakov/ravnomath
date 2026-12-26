import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { bundleBudgetPlugin, CHUNK_SIZE_WARNING_LIMIT_KB } from './dev/bundle-budget.ts';
import { devApiPlugin } from './dev/dev-api.ts';
import { jsxgraphInterpreter } from './dev/jsxgraph-interpreter.ts';
import { readConfig } from './server/shared/config.ts';

// Excalidraw publishes prebuilt chunks; keep each one (and its lazy locales)
// on its own instead of re-merging the whole package into one 3.9 MB chunk.
const EXCALIDRAW_PROD_MODULE =
  /[\\/]node_modules[\\/]@excalidraw[\\/]excalidraw[\\/]dist[\\/]prod[\\/](?!locales[\\/])([^\\/]+)\.js$/;

// Excalidraw's prebuilt chunks import these packages statically. Grouping them
// separately keeps their CommonJS wrappers out of WhiteboardCanvas (which
// imports Excalidraw), avoiding an initialization cycle. Lazy-only imports
// (pica, image-blob-reduce, mermaid, canvas-roundrect-polyfill, locales and the
// subset WASM worker) are deliberately excluded so they stay out of this chunk.
const EXCALIDRAW_STATIC_VENDOR_MODULE =
  /[\\/]node_modules[\\/](?:@braintree[\\/]sanitize-url|@excalidraw[\\/]laser-pointer|@radix-ui[\\/]react-(?:popover|tabs)|browser-fs-access|clsx|es6-promise-pool|fractional-indexing|fuzzy|jotai(?:-scope)?|lodash\.(?:debounce|throttle)|nanoid|open-color|pako|perfect-freehand|png-chunk-text|png-chunks-encode|png-chunks-extract|points-on-curve|roughjs|tunnel-rat)[\\/]/;

export default defineConfig(({ mode, command }) => {
  const env = command === 'serve' ? readConfig(loadEnv(mode, process.cwd(), ''), 'dev') : {};
  return {
    plugins: [react(), jsxgraphInterpreter(), devApiPlugin(env), bundleBudgetPlugin()],
    build: {
      outDir: 'dist',
      // The reporter ceiling only accommodates budgeted, module-checked
      // exceptions; dev/bundle-budget.ts enforces 500,000 bytes on everything else.
      chunkSizeWarningLimit: CHUNK_SIZE_WARNING_LIMIT_KB,
      rolldownOptions: {
        onwarn(warning) {
          const code = warning.code;
          throw new Error(`Production build warning${code ? ` [${code}]` : ''}: ${warning.message}`);
        },
        output: {
          codeSplitting: {
            groups: [
              // Vite's virtual preload helper is imported by every async chunk
              // (including index/GeometryModel/StudyWorkbench via the Vite
              // `V` helper). Isolate it at a priority above the recursive
              // excalidraw-deps closure so it stays a tiny shared chunk instead
              // of being absorbed into excalidraw-deps and preloaded at startup.
              {
                name: 'vite-preload-helper',
                test: /(?:^|\0|\/)vite[\\/]preload-helper(?:\.js)?$/,
                priority: 40,
                includeDependenciesRecursively: false,
              },
              {
                name: 'react-vendor',
                test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
                priority: 30,
              },
              {
                debugName: 'excalidraw-vendor',
                name: (id) => {
                  const match = EXCALIDRAW_PROD_MODULE.exec(id);
                  return match ? `excalidraw-${match[1].toLowerCase()}` : null;
                },
                test: EXCALIDRAW_PROD_MODULE,
                priority: 18,
                includeDependenciesRecursively: false,
              },
              // Below react/lucide/base-ui so shared transitive packages stay
              // with those groups; its recursive closure covers Excalidraw's
              // static third-party graph only.
              {
                name: 'excalidraw-deps',
                test: EXCALIDRAW_STATIC_VENDOR_MODULE,
                priority: 9,
                includeDependenciesRecursively: true,
              },
              {
                name: 'jsxgraph-vendor',
                test: /[\\/]node_modules[\\/]jsxgraph[\\/]/,
                priority: 15,
                includeDependenciesRecursively: false,
              },
              {
                name: 'lucide-vendor',
                test: /[\\/]node_modules[\\/]lucide-react[\\/]/,
                priority: 12,
              },
              {
                name: 'base-ui-vendor',
                test: /[\\/]node_modules[\\/]@base-ui[\\/]/,
                priority: 10,
              },
            ],
          },
        },
      },
    },
    server: { port: 5173 },
  };
});
