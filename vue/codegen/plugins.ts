/** The built-in plugins. */

import { staticPathMethod } from './emit';
import { refSchemaName } from './naming';
import type { CodegenPlugin } from './types';

/**
 * Types `lookup()` with the viewset's `x-viewset.lookup_item` schema and materializes its items when the schema has a
 * registered class. A viewset answering the library's `LookupItem` keeps the factory default.
 */
export function lookupPlugin(): CodegenPlugin {
  return {
    name: 'lookup',
    transform(model, ctx) {
      for (const viewset of model.viewsets) {
        const item = viewset.meta.lookup_item;
        if (!item || !viewset.mixins.includes('LookupMixin')) continue;
        if (typeof item.$ref === 'string' && refSchemaName(item.$ref) === 'LookupItem') continue;
        viewset.lookupType = ctx.typeFor(item, 'output');
        const record = ctx.recordOf(item);
        if (record) viewset.factoryOptions.lookupItem = record;
      }
    },
  };
}

/**
 * Adds `static topic(params)` to every viewset publishing change events (`x-viewset.events`): the path the BE
 * publishes them under, which is the ViewSet's `topic` option when the client's `basePath` differs from it.
 */
export function eventsPlugin(): CodegenPlugin {
  return {
    name: 'events',
    transform(model) {
      for (const viewset of model.viewsets) {
        const events = viewset.meta.events;
        if (!events) continue;
        const scope = typeof events.scope === 'string' ? ` (scope \`${events.scope}\`)` : '';
        const doc = `The change events topic of the viewset${scope}: \`${viewset.documentBasePath}\`.`;
        const params = viewset.basePathParams;
        viewset.extraMembers.push(staticPathMethod('topic', doc, viewset.documentBasePath, params, { encode: false }));
      }
    },
  };
}
