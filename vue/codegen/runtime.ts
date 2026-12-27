/**
 * The names of the runtime API the generated code calls, and the shapes it passes them. Every name the generated code
 * imports from the library is listed here.
 */

/** The module the generated code imports the runtime from. */
export const LIBRARY_MODULE = '@dynamicforms/fastapi-viewsets';

/** Library exports the generated code imports as values. */
export const LIBRARY_VALUES = [
  'restViewSet',
  'muxwsViewSet',
  'materialize',
  'registerRecordPlan',
  'BulkCreateMixin',
  'BulkDestroyMixin',
  'BulkOnlyCreateMixin',
  'BulkOnlyDestroyMixin',
  'BulkOnlyUpdateMixin',
  'BulkUpdateMixin',
  'BulkViewSetMixin',
  'CreateMixin',
  'CursorListMixin',
  'DestroyMixin',
  'ListMixin',
  'LookupMixin',
  'PaginatedListMixin',
  'ReadOnlyViewSetMixin',
  'RetrieveMixin',
  'UpdateMixin',
  'ViewSetMixin',
] as const;

/** Library exports the generated code imports as types. */
export const LIBRARY_TYPES = [
  'BodyOf',
  'CursorPage',
  'FileDownload',
  'HttpMethod',
  'LookupItem',
  'PaginatedList',
  'RequestOptions',
] as const;

/**
 * The ViewSet factories by transport: `restViewSet<T, L, TInput, TCreate>()(pk, mixins, options)`; a viewset without
 * pk paths leaves out the pk argument.
 */
export const FACTORY = { rest: 'restViewSet', muxws: 'muxwsViewSet' } as const;

/** Keys of the factory's third argument: the record class of the items and of the lookup items. */
export const FACTORY_RECORD = 'record';
export const FACTORY_LOOKUP_ITEM = 'lookupItem';

/** The `RequestOptions` key that materializes a response: a class or a `(raw) => T` function. */
export const REQUEST_RECORD = 'record';

/** `BodyOf<R, Required, Omitted>`: the generated `Body`, `NoPK` and `Partial` types derived from a record class. */
export const BODY_OF = 'BodyOf';

/** `materialize(data, entry)`: applies a record plan entry to data from another source. */
export const MATERIALIZE = 'materialize';

/**
 * `registerRecordPlan(Class, () => ({ field: entry }))`: the record classes of a registered class's nested values; the
 * function form lets a plan name classes of modules evaluated later.
 */
export const REGISTER_RECORD_PLAN = 'registerRecordPlan';

/**
 * Plan entry expressions: a record class (`Email`, also for the elements of an array: the runtime materializes arrays
 * element by element), values of a map, a discriminated union and an object without its own class whose fields hold
 * record classes.
 */
export const planEntry = {
  values: (entry: string) => `{ values: ${entry} }`,
  union: (propertyName: string, mapping: [string, string][]) =>
    `{ discriminator: ${quote(propertyName)}, mapping: { ${mapping.map(([k, v]) => `${key(k)}: ${v}`).join(', ')} } }`,
  fields: (fields: [string, string][]) => `{ fields: { ${fields.map(([k, v]) => `${key(k)}: ${v}`).join(', ')} } }`,
};

/**
 * Members of a factory-built ViewSet class (its actions, `ViewSetInternals` and both transports' members). A custom
 * method of the same name is a collision.
 */
export const RESERVED_MEMBERS: ReadonlySet<string> = new Set([
  'adoptPeer',
  'answer',
  'attempt',
  'attemptTimeoutMs',
  'basePath',
  'bulkCreate',
  'bulkDestroy',
  'bulkPartialUpdate',
  'bulkUpdate',
  'constructor',
  'create',
  'declaredMixins',
  'declares',
  'defaultSort',
  'destroy',
  'ensureSchemaCheck',
  'eventClient',
  'eventClientOption',
  'headers',
  'http',
  'initSchemaValidation',
  'list',
  'listCursor',
  'listPage',
  'lookup',
  'lookupItemOption',
  'lookupPage',
  'partialUpdate',
  'peer',
  'peerPromise',
  'peerSource',
  'pkFieldName',
  'recordOption',
  'repeatOptions',
  'request',
  'requestList',
  'resolvedPeer',
  'retrieve',
  'schemaCheck',
  'schemaDocument',
  'schemaRequest',
  'schemaValidationEnabled',
  'timeoutMs',
  'topicOption',
  'update',
  'validateAgainstSchema',
  'watch',
]);

/** A TS string literal in single quotes. */
export function quote(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;
}

/** A property key: the name when it is an identifier, a string literal otherwise. */
export function key(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : quote(name);
}
