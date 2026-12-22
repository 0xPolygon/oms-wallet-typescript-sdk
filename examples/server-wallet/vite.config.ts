import { fileURLToPath } from 'node:url';
import { defineConfig, defaultClientConditions } from 'vite';
import react from '@vitejs/plugin-react';
import { reactAliasesForExample } from '../shared/vite-react-aliases';

// The browser app never imports the SDK: it only talks to server/main.ts, which mounts Vite.
export default defineConfig({
  plugins: [react()],
  resolve: {
    conditions: ['@polygonlabs/source', ...defaultClientConditions],
    alias: reactAliasesForExample(import.meta.url)
  },
  server: {
    fs: {
      // The example root holds secrets and the server's and Wrangler's data. Setting `deny`
      // replaces Vite's defaults, which are the first four entries.
      deny: [
        '.env',
        '.env.*',
        '*.{crt,pem}',
        '**/.git/**',
        '.dev.vars',
        '**/.data/**',
        'secrets.json',
        '**/.wrangler/**'
      ]
    }
  },
  // Two pages: the demo, and the SDK overview at /overview/.
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('index.html', import.meta.url)),
        overview: fileURLToPath(new URL('overview/index.html', import.meta.url))
      }
    }
  }
});
