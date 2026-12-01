import { afterEach } from 'vitest';

import { checkVueWarnings, recordVueWarnings } from '@/test-utils/vue-warnings';

// a Vue warning fails the test that emits it, unless the test allows it with expectVueWarning
recordVueWarnings();
afterEach(checkVueWarnings);
