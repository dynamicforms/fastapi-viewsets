import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import vuetify from 'vite-plugin-vuetify';
import { defineConfig, postcssIsolateStyles } from 'vitepress';
import { crosslinksConfig } from 'vitepress-plugin-crosslinks';

// every vuetify/components/<Name> entry point
const vuetifyComponentsDir = join(dirname(createRequire(import.meta.url).resolve('vuetify')), 'components');
const vuetifyComponentEntries = readdirSync(vuetifyComponentsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => `vuetify/components/${entry.name}`);

// VitePress's page stylesheets, the ones postcssIsolateStyles scopes
const pageStyles = [/vp-doc\.css/, /base\.css/];

// joins each selector list of the page stylesheets without whitespace: postcssIsolateStyles inserts its prefix after
// the whitespace that starts a selector on its own line, so `*,\n::before` would become `:not(...) ::before`, which
// matches the pseudo-elements inside the demos as well
const joinSelectorLists = {
  postcssPlugin: 'join-selector-lists',
  Once(root: { source?: { input: { file?: string } }; walkRules: (cb: (rule: any) => void) => void }) {
    const file = root.source?.input.file;
    if (!file || !pageStyles.some((re) => re.test(file))) return;
    root.walkRules((rule) => {
      if (rule.selector) rule.selector = rule.selectors.join(',');
    });
  },
};

export default defineConfig({
  title: 'DynamicForms Viewsets',
  // the directory's own README, for contributors
  srcExclude: ['readme.md'],
  description: 'Django REST Framework-style viewsets for FastAPI: CRUD and bulk endpoints, in-memory, Django ORM or adorm backends, typed TypeScript client, Celery, WebSockets.',
  transformHead({ pageData, siteConfig }) {
    const path = pageData.relativePath.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '.html');
    return [['link', { rel: 'canonical', href: `https://docs.velis.si${siteConfig.site.base}${path}` }]];
  },
  markdown: {
    config: crosslinksConfig({
      projects: {
        'vue-forms': 'https://docs.velis.si/dynamicforms/vue-forms',
        adorm: 'https://docs.velis.si/adorm',
      },
    }),
  },
  themeConfig: {
    logo: '/logo.png',
    nav: [
      { text: 'Home', link: '/' },
      { text: 'Guide', link: '/guide/rationale' },
      { text: 'API Reference', link: '/api/python-mixins' },
    ],
    sidebar: {
      '/guide/': [
        {
          text: 'Rationale',
          link: '/guide/rationale',
        },
        {
          text: 'Getting Started',
          link: '/guide/getting-started',
          items: [
            { text: 'Installation', link: '/guide/getting-started#installation' },
            { text: 'Quick Start', link: '/guide/getting-started#quick-start' },
          ],
        },
        {
          text: 'Python (FastAPI)',
          link: '/guide/architecture',
          items: [
            { text: 'Architecture', link: '/guide/architecture' },
            { text: 'Mixins', link: '/guide/python-mixins' },
            { text: 'Routers & Decorators', link: '/guide/routers' },
            { text: 'ViewSet Lifecycle', link: '/guide/lifecycle' },
            { text: 'CollectionViewSet', link: '/guide/collection-viewset' },
            { text: 'Custom Endpoints', link: '/guide/custom-endpoints' },
            { text: 'Nested Viewsets', link: '/guide/nested-viewsets' },
            { text: 'List Pipeline & Pagination', link: '/guide/list-pipeline' },
            { text: 'Documenting Endpoints', link: '/guide/endpoint-docs' },
            { text: 'muxws Transport', link: '/guide/muxws' },
            { text: 'Context Processors', link: '/guide/context-processors' },
            { text: 'Command Middleware', link: '/guide/command-middleware' },
            { text: 'Action Configuration', link: '/guide/action-configuration' },
            { text: 'Events', link: '/guide/events' },
            { text: 'Django Integration', link: '/guide/django-integration' },
            { text: 'adorm Backend', link: '/guide/adorm-integration' },
          ],
        },
        {
          text: 'Built-in Middleware & Processors',
          link: '/guide/authentication',
          items: [
            { text: 'Authentication', link: '/guide/authentication' },
            { text: 'Authorization', link: '/guide/authorization' },
            { text: 'Rate Limiter', link: '/guide/rate-limiter' },
            { text: 'Idempotent Calls', link: '/guide/idempotency' },
            { text: 'Error Codes', link: '/guide/error-codes' },
          ],
        },
        {
          text: 'Vue / TypeScript',
          link: '/guide/vue-mixins',
          items: [
            { text: 'Declaring a ViewSet', link: '/guide/vue-mixins#declaring-a-viewset-class' },
            { text: 'Mixins', link: '/guide/vue-mixins' },
            { text: 'Custom Endpoints', link: '/guide/vue-custom-endpoints' },
            { text: 'muxws client', link: '/guide/muxws#client' },
            { text: 'Events', link: '/guide/vue-events' },
            { text: 'route_rest (older form)', link: '/guide/route-rest' },
          ],
        },
        {
          text: 'Changelog',
          items: [
            { text: 'Changelog', link: '/guide/changelog' },
            { text: 'Migration guide', link: '/guide/migration' },
          ],
        },
      ],
      '/api/': [
        {
          text: 'API Reference',
          items: [
            { text: 'Python mixins', link: '/api/python-mixins' },
            { text: 'route_viewset', link: '/api/route-viewset' },
            { text: 'CollectionViewSet', link: '/api/collection-viewset' },
            { text: 'Vue mixins', link: '/api/vue-mixins' },
            { text: 'restViewSet / muxwsViewSet', link: '/api/viewset-factory' },
            { text: 'route_rest', link: '/api/route-rest' },
            { text: 'route_muxws', link: '/api/route-muxws' },
            { text: 'Vue events', link: '/api/vue-events' },
            { text: 'Idempotency', link: '/api/idempotency' },
            { text: 'events', link: '/api/events' },
            { text: 'settings', link: '/api/settings' },
          ],
        },
      ],
    },
    socialLinks: [
      { icon: 'github', link: 'https://github.com/dynamicforms/fastapi-viewsets' },
    ],
    footer: {
      message: 'Released under the MIT License.',
      copyright: 'Copyright © 2025 Jure Erznožnik',
    },
  },
  ignoreDeadLinks: [/^http:\/\/localhost/],
  vite: {
    plugins: [vuetify()],
    css: {
      postcss: {
        // a demo renders as in an application: the page's styles (.vp-doc, not layered, and the base reset) do not
        // reach inside it or the overlays it opens
        plugins: [
          joinSelectorLists,
          postcssIsolateStyles({
            prefix: ':not(:where(.demo-container, .demo-container *, .v-overlay-container, .v-overlay-container *))',
          }),
        ],
      },
    },
    optimizeDeps: {
      // all of Vuetify in one pre-bundle: a module served outside it has its own overlay stack in dev, and a menu
      // opened in a dialog then renders behind the dialog
      include: ['vuetify', 'vuetify/components', 'vuetify/directives', ...vuetifyComponentEntries],
    },
    ssr: {
      noExternal: [
        /vuetify/,
      ],
    },
  },
});

