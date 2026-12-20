import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { devApiPlugin } from './dev/dev-api.ts';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [react(), devApiPlugin(env)],
    build: {
      outDir: 'dist',
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'react-vendor',
                test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
                priority: 30,
              },
              {
                name: 'katex-vendor',
                test: /[\\/]node_modules[\\/]katex[\\/]/,
                priority: 20,
              },
              {
                name: 'jsxgraph-vendor',
                test: /[\\/]node_modules[\\/]jsxgraph[\\/]/,
                priority: 15,
                includeDependenciesRecursively: false,
              },
              {
                name: 'excalidraw-vendor',
                test: /[\\/]node_modules[\\/]@excalidraw[\\/]/,
                priority: 14,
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
