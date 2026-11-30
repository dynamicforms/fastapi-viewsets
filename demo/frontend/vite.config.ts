import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

// every vuetify/components/<Name> entry point
const vuetifyComponentsDir = join(dirname(createRequire(import.meta.url).resolve('vuetify')), 'components');
const vuetifyComponentEntries = readdirSync(vuetifyComponentsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => `vuetify/components/${entry.name}`);

// Overridable so the e2e run can start its own backend on a port of its own rather than colliding
// with whatever the developer already has running.
const api = `http://127.0.0.1:${process.env.DEMO_API_PORT ?? 8000}`;

// GitHub Codespaces serves the dev server at https://<codespace name>-<port>.<forwarding domain> on port 443.
// There it listens on all addresses: the default binds only the first address `localhost` resolves to.
const forwardingDomain = process.env.CODESPACES ? process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN : undefined;

export default defineConfig({
  plugins: [vue()],
  optimizeDeps: {
    // all Vuetify entry points in one pre-bundle, so that the vuetify/components/<Name> imports of vuetify-inputs and
    // vue-grid share one Vuetify instance with the application
    include: ['vuetify', 'vuetify/components', 'vuetify/directives', ...vuetifyComponentEntries],
  },
  server: {
    port: Number(process.env.DEMO_FE_PORT ?? 5173),
    ...(forwardingDomain ? { host: true, allowedHosts: [`.${forwardingDomain}`], hmr: { clientPort: 443 } } : {}),
    proxy: {
      '/music': api,
      '/music-db': api,
      '/backends': api,
      '/benchmark': api,
      '/events': api,
      '/redoc': api,
      '/docs': api,
      '/openapi.json': api,
      '/ws': { target: api.replace('http', 'ws'), ws: true },
    },
  },
});
