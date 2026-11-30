import 'vuetify/styles';
import '@mdi/font/css/materialdesignicons.css';
import '@dynamicforms/vuetify-inputs/styles.css';
import '@dynamicforms/vue-grid/styles.css';
import './reset.css';

import { DynamicFormsVueGrid } from '@dynamicforms/vue-grid';
import { createApp } from 'vue';
import { createVuetify } from 'vuetify';
import * as components from 'vuetify/components';
import * as directives from 'vuetify/directives';

import App from './app.vue';

const vuetify = createVuetify({
  components,
  directives,
  theme: { defaultTheme: 'dark' },
});

const app = createApp(App);
app.use(vuetify);
app.use(DynamicFormsVueGrid, { registerComponents: true });
app.mount('#app');
