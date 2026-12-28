/** Builds the intermediate model from an OpenAPI document. */

import {
  baseName,
  camelCase,
  identifier,
  isInputSchemaName,
  kebabCase,
  recordClassName,
  refSchemaName,
  wrapperKind,
} from './naming';
import {
  LIBRARY_MODULE,
  LIBRARY_TYPES,
  LIBRARY_VALUES,
  MATERIALIZE,
  planEntry,
  quote,
  RESERVED_MEMBERS,
} from './runtime';
import { builtinTypeFor, literal } from './type-mapping';
import type {
  CodegenContext,
  CodegenModel,
  CodegenPlugin,
  JsonSchema,
  MethodModel,
  OpenAPIDocument,
  ParamModel,
  PlanFunctionModel,
  RecordClassRef,
  RecordModel,
  RecordPlanModel,
  ResolvedCodegenConfig,
  SymbolModel,
  TypeContext,
  TypePosition,
  ViewSetModel,
} from './types';

/** A generator failure; the message names the plugin when a plugin raised it. */
export class CodegenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CodegenError';
  }
}

/** Runs a plugin point; an error other than a `CodegenError` is rethrown as one prefixed with the plugin name. */
export function inPlugin<R>(plugin: CodegenPlugin, run: () => R): R {
  const wrap = (error: unknown): CodegenError =>
    error instanceof CodegenError
      ? error
      : new CodegenError(`[${plugin.name}] ${error instanceof Error ? error.message : String(error)}`);
  try {
    const result = run();
    return result instanceof Promise
      ? (result.catch((error: unknown) => {
          throw wrap(error);
        }) as R)
      : result;
  } catch (error) {
    throw wrap(error);
  }
}

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

/** BE mixin actions → the FE actions they serve. `list_items` is resolved through `list_shapes`. */
const STANDARD_ACTIONS: Record<string, string[]> = {
  create: ['create'],
  bulk_create: ['bulkCreate'],
  retrieve: ['retrieve'],
  update: ['update'],
  partial_update: ['update'],
  bulk_update: ['bulkUpdate'],
  bulk_partial_update: ['bulkUpdate'],
  destroy: ['destroy'],
  bulk_destroy: ['bulkDestroy'],
  lookup: ['lookup'],
  list_items: [],
  schema: [],
};

/** BE mixin actions sending a record. */
const WRITE_ACTIONS = ['create', 'bulk_create', 'update', 'partial_update', 'bulk_update', 'bulk_partial_update'];

const FORM_MEDIA = ['multipart/form-data', 'application/x-www-form-urlencoded'];

const LIST_SHAPE_ACTIONS: Record<string, string> = { plain: 'list', paginated: 'listPage', cursor: 'listCursor' };

/** Mixins by the FE actions they declare, the composites first. */
const MIXINS: [string, string[]][] = [
  ['BulkViewSetMixin', ['list', 'retrieve', 'create', 'update', 'destroy', 'bulkCreate', 'bulkUpdate', 'bulkDestroy']],
  ['ViewSetMixin', ['list', 'retrieve', 'create', 'update', 'destroy']],
  ['ReadOnlyViewSetMixin', ['list', 'retrieve']],
  ['BulkCreateMixin', ['create', 'bulkCreate']],
  ['BulkUpdateMixin', ['update', 'bulkUpdate']],
  ['BulkDestroyMixin', ['destroy', 'bulkDestroy']],
  ['ListMixin', ['list']],
  ['PaginatedListMixin', ['listPage']],
  ['CursorListMixin', ['listCursor']],
  ['RetrieveMixin', ['retrieve']],
  ['CreateMixin', ['create']],
  ['BulkOnlyCreateMixin', ['bulkCreate']],
  ['UpdateMixin', ['update']],
  ['BulkOnlyUpdateMixin', ['bulkUpdate']],
  ['DestroyMixin', ['destroy']],
  ['BulkOnlyDestroyMixin', ['bulkDestroy']],
  ['LookupMixin', ['lookup']],
];

/** Keywords whose value maps names to schemas: its keys are names, not keywords. */
const SCHEMA_MAPS = new Set(['properties', 'patternProperties', 'dependentSchemas', '$defs', 'definitions']);

/** `schema` as a string independent of key order and without the `title` and `description` annotations. */
function canonicalSchema(schema: unknown): string {
  const canonical = (value: unknown, names: boolean): unknown => {
    if (Array.isArray(value)) return value.map((item) => canonical(item, false));
    if (value === null || typeof value !== 'object') return value;
    const entries = Object.entries(value)
      .filter(([key]) => names || (key !== 'title' && key !== 'description'))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, nested]) => [key, canonical(nested, !names && SCHEMA_MAPS.has(key))]);
    return Object.fromEntries(entries);
  };
  return JSON.stringify(canonical(schema, false));
}

/**
 * The component schemas with every schema holding own `properties` next to an `allOf` of object schemas (FastAPI's
 * `Body_…` of a `Form()` model with a file) replaced by one object schema: the members' properties, then its own, and
 * their `required` fields; of a property in several parts with different schemas (`title` and `description` aside) the
 * last one is kept and `warn` names it. A schema with an `allOf` member that is not an object schema is kept.
 */
function mergeObjectAllOf(
  schemas: Record<string, JsonSchema>,
  warn: (message: string) => void,
): Record<string, JsonSchema> {
  const merged: Record<string, JsonSchema> = { ...schemas };
  const merging = new Set<string>();
  const done = new Set<string>();
  const objectOf = (member: JsonSchema): JsonSchema | null => {
    const name = typeof member?.$ref === 'string' ? refSchemaName(member.$ref) : null;
    if (name !== null && !(name in schemas)) return null;
    const schema = name === null ? member : mergeOne(name);
    if (!schema || typeof schema !== 'object' || schema.$ref || schema.allOf || schema.anyOf || schema.oneOf)
      return null;
    return (schema.type === 'object' || schema.type === undefined) && schema.properties ? schema : null;
  };
  const mergeOne = (name: string): JsonSchema => {
    const schema = schemas[name];
    const members: JsonSchema[] | undefined = schema?.allOf;
    if (!Array.isArray(members) || !schema.properties || schema.anyOf || schema.oneOf) return merged[name];
    if (merging.has(name) || done.has(name)) return merged[name];
    done.add(name);
    merging.add(name);
    const objects = members.map(objectOf);
    merging.delete(name);
    if (objects.some((object) => object === null)) return merged[name];
    const rest = { ...schema };
    delete rest.allOf;
    const parts = [...(objects as JsonSchema[]), schema];
    const properties: Record<string, JsonSchema> = {};
    for (const part of parts) {
      for (const [property, propertySchema] of Object.entries<JsonSchema>(part.properties)) {
        if (property in properties && canonicalSchema(properties[property]) !== canonicalSchema(propertySchema)) {
          warn(`${name}: allOf property '${property}' has different schemas; the last one is used`);
        }
        properties[property] = propertySchema;
      }
    }
    merged[name] = {
      ...rest,
      type: 'object',
      properties,
      required: [...new Set(parts.flatMap((part) => part.required ?? []))],
    };
    return merged[name];
  };
  for (const name of Object.keys(schemas)) mergeOne(name);
  return merged;
}

/** The arguments a generated method has besides its path parameters. */
const METHOD_ARGUMENTS = ['body', 'query', 'options'];

const PK_ACTIONS = ['retrieve', 'update', 'destroy', 'bulkUpdate', 'bulkDestroy'];

interface DocumentOperation {
  path: string;
  method: (typeof HTTP_METHODS)[number];
  operation: Record<string, any>;
}

function isJsonMedia(media: string): boolean {
  return media === 'application/json' || /\+json$/.test(media);
}

function isEmptySchema(schema: JsonSchema | undefined): boolean {
  return !schema || Object.keys(schema).filter((k) => !['title', 'description'].includes(k)).length === 0;
}

function isNullSchema(schema: JsonSchema): boolean {
  return schema?.type === 'null';
}

function isNullable(schema: JsonSchema): boolean {
  if (schema.nullable === true) return true;
  if (Array.isArray(schema.type)) return schema.type.includes('null');
  const alternatives = schema.anyOf ?? schema.oneOf;
  return Array.isArray(alternatives) && alternatives.some(isNullSchema);
}

function placeholders(path: string): string[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
}

/** The model builder; one instance per `generate()` run. */
export class Builder {
  readonly warnings: string[] = [];
  readonly schemas: Record<string, JsonSchema>;
  private readonly recordNames = new Map<string, string>();
  private readonly registered = new Map<string, RecordClassRef>();
  private readonly typeChain: CodegenPlugin[];
  private readonly contexts = new Map<CodegenPlugin | null, CodegenContext>();
  /** The model's `planFunctions` and `symbols`; filled while plan entries are built, also by plugins' `recordOf`. */
  private readonly planFunctions: PlanFunctionModel[] = [];
  private readonly planFunctionNames = new Map<string, string>();
  private symbols = new Map<string, SymbolModel>();
  /**
   * Set by `build`: the schemas the generated code reaches and the records by schema name. A schema a plugin names
   * through `typeFor` afterwards is reached too, with the schemas it reaches.
   */
  private reached: { schemas: Set<string>; records: Map<string, RecordModel> } | null = null;
  /** Schemas reached again while their plan entry is built; `lazy`: the second pass names their plan function. */
  private readonly cyclic = new Set<string>();
  private readonly lazy = new Set<string>();
  /**
   * Schemas in an answer; their record classes type the fields with the registered classes, and with
   * `answersRequired` declare every field required.
   */
  private readonly answered = new Set<string>();
  /** `<Name>Body` types by schema name; `input` types name them while `bodyTypes` is set. */
  private readonly bodyNames = new Map<string, string>();
  /** Unset while the fields of a record class are typed: they name the record classes, not the `Body` types. */
  private bodyTypes = true;
  /** Set while the fields of a record class in an answer are typed: they name the registered classes. */
  private answerFields = false;
  /** The component schemas of `multipart/form-data` request bodies not in an answer. */
  private readonly formSchemas = new Set<string>();
  /** Set while the fields of a schema in `formSchemas` are typed: `TypeContext.formField`. */
  private formField = false;
  /** The schemas `refuseAllOfCycle` found to name no cycle through `allOf`. */
  private readonly allOfAcyclic = new Set<string>();

  constructor(
    readonly document: OpenAPIDocument,
    readonly config: ResolvedCodegenConfig,
  ) {
    this.schemas = mergeObjectAllOf(document.components?.schemas ?? {}, (message) => this.warnings.push(message));
    this.typeChain = config.plugins.filter((plugin) => plugin.typeFor);
    this.registerRecordClasses();
    for (const name of Object.keys(this.schemas)) if (!wrapperKind(name)) this.recordNames.set(name, this.nameOf(name));
    this.findAnswerSchemas();
    this.findFormSchemas();
  }

  /** The context of a plugin's points; `null` for the generator's own. */
  contextFor(plugin: CodegenPlugin | null): CodegenContext {
    let ctx = this.contexts.get(plugin);
    if (ctx) return ctx;
    const prefix = plugin ? `[${plugin.name}] ` : '';
    ctx = {
      config: this.config,
      options: plugin?.options,
      document: this.document,
      warn: (message) => this.warnings.push(prefix + message),
      error: (message) => {
        throw new CodegenError(prefix + message);
      },
      typeFor: (schema, position = 'output') => this.typeFor(schema, position),
      resolve: (schema) => this.resolve(schema),
      recordOf: (schema) => this.recordOf(schema),
    };
    this.contexts.set(plugin, ctx);
    return ctx;
  }

  private fail(message: string): never {
    throw new CodegenError(message);
  }

  // -------------------------------------------------------------------------
  // Names and types
  // -------------------------------------------------------------------------

  private nameOf(schemaName: string): string {
    return this.recordKind(schemaName) === 'class' ? recordClassName(schemaName) : baseName(schemaName);
  }

  private recordKind(schemaName: string): RecordModel['kind'] {
    const schema = this.schemas[schemaName];
    if (Array.isArray(schema['x-enum-varnames']) && Array.isArray(schema.enum)) return 'enum';
    const isObject = (schema.type === 'object' || schema.type === undefined) && schema.properties;
    if (isObject && !schema.allOf && !schema.anyOf && !schema.oneOf) {
      return isInputSchemaName(schemaName) ? 'interface' : 'class';
    }
    return 'alias';
  }

  private registerRecordClasses(): void {
    for (const [key, ref] of Object.entries(this.config.recordClasses)) {
      const schemaName = key in this.schemas && !/-Input$/.test(key) ? key : `${key}-Output`;
      if (!(schemaName in this.schemas)) {
        const inputOnly = key in this.schemas || `${key}-Input` in this.schemas;
        this.fail(
          inputOnly
            ? `recordClasses.${key}: '${key}' is an input schema; register the record schema`
            : `recordClasses.${key}: no component schema '${key}'`,
        );
      }
      if (this.recordKind(schemaName) !== 'class') {
        this.fail(`recordClasses.${key}: schema '${schemaName}' is not an object schema with properties`);
      }
      this.registered.set(schemaName, ref);
    }
  }

  /** The TS name of a component schema at `position`. */
  refType(schemaName: string, position: TypePosition): string {
    const schema = this.schemas[schemaName];
    if (!schema) this.fail(`$ref to a missing component schema '${schemaName}'`);
    const wrapper = wrapperKind(schemaName);
    if (wrapper === 'ListOf') return this.typeFor(schema, position);
    if (wrapper) {
      const results = schema.properties?.results?.items;
      return `${wrapper}<${results ? this.typeFor(results, position) : 'unknown'}>`;
    }
    if (this.reached) {
      for (const added of this.reachSchema(schemaName, this.reached.schemas)) {
        const record = this.reached.records.get(added);
        if (record) record.exclude = false;
      }
    }
    const registered = position === 'output' || this.answerFields ? this.registered.get(schemaName) : undefined;
    if (registered) return registered.name;
    const body = position === 'input' && this.bodyTypes ? this.bodyNames.get(schemaName) : undefined;
    return body ?? this.recordNames.get(schemaName)!;
  }

  /** The TS type of `schema`, through the plugins' `typeFor` chain. */
  typeFor(schema: JsonSchema, position: TypePosition): string {
    const step = (index: number, current: JsonSchema): string => {
      const plugin = this.typeChain[index];
      const ctx: TypeContext = {
        ...this.contextFor(plugin ?? null),
        position,
        formField: this.formField,
        typeFor: (nested, nestedPosition = position) => this.typeFor(nested, nestedPosition),
      };
      if (!plugin) return builtinTypeFor(current, ctx, (name) => this.refType(name, position));
      return inPlugin(plugin, () => plugin.typeFor!(current, ctx, (next) => step(index + 1, next)));
    };
    return step(0, schema);
  }

  resolve(schema: JsonSchema): JsonSchema {
    const name = typeof schema?.$ref === 'string' ? refSchemaName(schema.$ref) : null;
    return name && this.schemas[name] ? this.resolve(this.schemas[name]) : schema;
  }

  private resolveComponent<T>(value: any, section: string): T {
    const ref = typeof value?.$ref === 'string' ? new RegExp(`^#/components/${section}/(.+)$`).exec(value.$ref) : null;
    return ref ? this.document.components?.[section]?.[ref[1]] : value;
  }

  // -------------------------------------------------------------------------
  // Answers and request bodies
  // -------------------------------------------------------------------------

  /**
   * The component schemas the generated code names, also through other schemas: those of the generated viewsets' item,
   * lookup item, `update` and `create` input schemas, base path parameters and custom methods, of the operations
   * outside a viewset, and the registered ones. A partial update sends a `Partial` of the update input type.
   */
  private reachableSchemas(
    anchors: ReturnType<Builder['viewsetAnchors']>,
    viewsets: ViewSetModel[],
    operations: MethodModel[],
  ): Set<string> {
    const found = new Set<string>();
    const reach = (value: unknown): void => this.reachFrom(value, found);
    const content = (holder: any) => Object.values<any>(holder?.content ?? {}).map((media) => media?.schema);
    const operationSchemas = (operation: Record<string, any>) => [
      this.parameters(operation).map((parameter) => parameter.schema),
      content(this.resolveComponent(operation.requestBody, 'requestBodies')),
      Object.entries<any>(operation.responses ?? {})
        .filter(([status]) => /^2/.test(status))
        .map(([, response]) => content(this.resolveComponent(response, 'responses'))),
    ];
    for (const name of this.registered.keys()) this.reachSchema(name, found);
    for (const viewset of viewsets) {
      const { item, input, lookup_item: lookupItem } = viewset.meta;
      reach([item, input?.update, input?.create, viewset.mixins.includes('LookupMixin') ? lookupItem : null]);
      reach(this.parameters(anchors.get(viewset.name)!.operation).map((parameter) => parameter.schema));
      for (const method of viewset.methods) reach(operationSchemas(method.operation));
    }
    for (const operation of operations) reach(operationSchemas(operation.operation));
    return found;
  }

  /** Adds to `found` the component schemas `value` names through `$ref`, and those they name. */
  private reachFrom(value: unknown, found: Set<string>): void {
    if (Array.isArray(value)) for (const item of value) this.reachFrom(item, found);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    for (const [key, nested] of Object.entries(value)) {
      const name = key === '$ref' && typeof nested === 'string' ? refSchemaName(nested) : null;
      if (name === null) this.reachFrom(nested, found);
      else this.reachSchema(name, found);
    }
  }

  /** Stops the generator when schema `name` names itself through `allOf` members: its alias names itself. */
  private refuseAllOfCycle(name: string, path: string[]): void {
    if (this.allOfAcyclic.has(name)) return;
    if (path.includes(name)) {
      this.fail(`allOf cycle: ${[...path.slice(path.indexOf(name)), name].join(' → ')}`);
    }
    const members = (schema: JsonSchema): string[] =>
      Array.isArray(schema?.allOf)
        ? schema.allOf.flatMap((member: JsonSchema) => {
            const ref = typeof member?.$ref === 'string' ? refSchemaName(member.$ref) : null;
            return ref === null ? members(member) : [ref];
          })
        : [];
    for (const member of members(this.schemas[name])) {
      if (this.schemas[member]) this.refuseAllOfCycle(member, [...path, name]);
    }
    this.allOfAcyclic.add(name);
  }

  /** Adds schema `name` to `found` with the schemas it names; returns the names added. */
  private reachSchema(name: string, found: Set<string>): string[] {
    if (!this.schemas[name] || found.has(name)) return [];
    this.refuseAllOfCycle(name, []);
    const before = new Set(found);
    found.add(name);
    this.reachFrom(this.schemas[name], found);
    return [...found].filter((added) => !before.has(added));
  }

  /** Fills `answered`, and `bodyNames` for the record classes in an answer and in a request body. */
  private findAnswerSchemas(): void {
    const sent = new Set<string>();
    const reach = (value: unknown, into: Set<string>): void => {
      if (Array.isArray(value)) for (const item of value) reach(item, into);
      if (!value || typeof value !== 'object' || Array.isArray(value)) return;
      for (const [key, nested] of Object.entries(value)) {
        const name = key === '$ref' && typeof nested === 'string' ? refSchemaName(nested) : null;
        if (name === null) reach(nested, into);
        else if (this.schemas[name] && !into.has(name)) {
          into.add(name);
          reach(this.schemas[name], into);
        }
      }
    };
    const jsonSchemas = (holder: any) =>
      Object.entries<any>(holder?.content ?? {})
        .filter(([media]) => isJsonMedia(media))
        .map(([, content]) => content?.schema);
    const writing = new Set(
      this.documentOperations()
        .filter(({ operation }) => WRITE_ACTIONS.includes(operation['x-viewset-action']))
        .map(({ operation }) => operation['x-viewset']),
    );
    for (const { operation } of this.documentOperations()) {
      for (const response of Object.values<any>(operation.responses ?? {})) {
        reach(jsonSchemas(this.resolveComponent(response, 'responses')), this.answered);
      }
      reach(jsonSchemas(this.resolveComponent(operation.requestBody, 'requestBodies')), sent);
      const meta = operation['x-viewset'];
      if (!meta || typeof meta !== 'object') continue;
      reach([meta.item, meta.lookup_item], this.answered);
      // without input.update the item schema is the update body of a viewset writing records
      reach([meta.input, meta.input?.update || !writing.has(meta.name) ? null : meta.item], sent);
    }

    // a schema needs a Body type for an optional field (`answersRequired`), for a field holding a registered class or
    // for a nested schema needing one, also through a cycle
    const candidates = [...this.recordNames.keys()].filter(
      (name) => this.answered.has(name) && sent.has(name) && this.recordKind(name) === 'class',
    );
    const nested = new Map(candidates.map((name) => [name, this.nestedClasses(this.schemas[name].properties)]));
    const needing = new Set(
      candidates.filter((name) => {
        if ([...nested.get(name)!].some((inner) => this.registered.has(inner))) return true;
        const required = new Set<string>(this.schemas[name].required ?? []);
        const optional = Object.keys(this.schemas[name].properties).some((field) => !required.has(field));
        return this.config.answersRequired && optional;
      }),
    );
    let grown: boolean;
    do {
      grown = false;
      for (const name of candidates) {
        if (!needing.has(name) && [...nested.get(name)!].some((inner) => needing.has(inner))) {
          needing.add(name);
          grown = true;
        }
      }
    } while (grown);
    for (const name of needing) this.bodyNames.set(name, `${baseName(name)}Body`);
  }

  /**
   * Fills `formSchemas`; an `application/x-www-form-urlencoded` body carries no file, and a schema also in an answer
   * keeps the JSON types.
   */
  private findFormSchemas(): void {
    for (const { operation } of this.documentOperations()) {
      const body = this.resolveComponent<any>(operation.requestBody, 'requestBodies');
      for (const [media, content] of Object.entries<any>(body?.content ?? {})) {
        const name = typeof content?.schema?.$ref === 'string' ? refSchemaName(content.schema.$ref) : null;
        if (name !== null && media === 'multipart/form-data' && !this.answered.has(name)) this.formSchemas.add(name);
      }
    }
  }

  /** The object schemas with properties a value of `value` holds, also through other component schemas. */
  private nestedClasses(value: unknown, seen: Set<string> = new Set()): Set<string> {
    const found = new Set<string>();
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) for (const item of node) walk(item);
      if (!node || typeof node !== 'object' || Array.isArray(node)) return;
      for (const [key, nested] of Object.entries(node)) {
        const name = key === '$ref' && typeof nested === 'string' ? refSchemaName(nested) : null;
        if (name === null) walk(nested);
        else if (this.schemas[name] && !seen.has(name)) {
          seen.add(name);
          if (!wrapperKind(name) && this.recordKind(name) === 'class') found.add(name);
          else walk(this.schemas[name]);
        }
      }
    };
    walk(value);
    return found;
  }

  // -------------------------------------------------------------------------
  // Materialization
  // -------------------------------------------------------------------------

  /** The plan entry of a value of `schema`, or null when it holds no registered class. */
  planEntryOf(schema: JsonSchema, visiting: Set<string> = new Set()): string | null {
    if (!schema || typeof schema !== 'object') return null;
    const name = typeof schema.$ref === 'string' ? refSchemaName(schema.$ref) : null;
    if (name) {
      const ref = this.registered.get(name);
      if (ref) return ref.name;
      if (!this.schemas[name]) return null;
      const known = this.planFunctionNames.get(name);
      if (known) return known;
      if (visiting.has(name)) {
        if (this.lazy.has(name)) return this.planFunctionName(name);
        this.cyclic.add(name);
        return null;
      }
      return this.schemaPlanEntry(name, new Set([...visiting, name]));
    }
    const alternatives: JsonSchema[] | undefined = schema.anyOf ?? schema.oneOf;
    if (Array.isArray(alternatives)) {
      const values = alternatives.filter((s) => !isNullSchema(s));
      if (values.length === 1) return this.planEntryOf(values[0], visiting);
      const propertyName: string | undefined = schema.discriminator?.propertyName;
      const mapping = propertyName ? this.discriminatorMapping(schema, values, propertyName, visiting) : [];
      if (!mapping.some(([, entry]) => entry !== 'null')) return null;
      return planEntry.union(
        propertyName!,
        mapping.filter(([, entry]) => entry !== 'null'),
      );
    }
    if (Array.isArray(schema.allOf) && schema.allOf.length === 1) return this.planEntryOf(schema.allOf[0], visiting);
    if (schema.type === 'array' || schema.items) {
      return schema.items ? this.planEntryOf(schema.items, visiting) : null;
    }
    const fields: [string, string][] = [];
    for (const [field, property] of Object.entries<JsonSchema>(schema.properties ?? {})) {
      const entry = this.planEntryOf(property, visiting);
      if (entry) fields.push([field, entry]);
    }
    if (fields.length) return planEntry.fields(fields);
    const extra = schema.additionalProperties;
    const values = extra && typeof extra === 'object' ? this.planEntryOf(extra, visiting) : null;
    return values && planEntry.values(values);
  }

  /**
   * The plan entry of an unregistered component schema. A schema containing itself (`children: Node[]`) gets a plan
   * function in the plans file, which names itself for the nested values.
   */
  private schemaPlanEntry(name: string, visiting: Set<string>): string | null {
    const entry = this.planEntryOf(this.schemas[name], visiting);
    if (!this.cyclic.delete(name) || entry === null) return entry;
    this.lazy.add(name);
    const lazyEntry = this.planEntryOf(this.schemas[name], visiting)!;
    this.lazy.delete(name);
    const functionName = this.planFunctionName(name);
    this.planFunctionNames.set(name, functionName);
    this.planFunctions.push({ name: functionName, entry: lazyEntry });
    this.symbols.set(functionName, { from: { file: this.config.records.plans }, typeOnly: false });
    return functionName;
  }

  private planFunctionName(schemaName: string): string {
    return `materialize${this.recordNames.get(schemaName) ?? identifier(schemaName)}`;
  }

  /** Discriminator value → plan entry (`'null'` for a member holding no registered class). */
  private discriminatorMapping(
    schema: JsonSchema,
    members: JsonSchema[],
    propertyName: string,
    visiting: Set<string>,
  ): [string, string][] {
    const declared: Record<string, string> | undefined = schema.discriminator?.mapping;
    const pairs: [string, JsonSchema][] = declared
      ? Object.entries(declared).map(([value, ref]) => [value, { $ref: ref }])
      : members.flatMap((member): [string, JsonSchema][] => {
          const value = this.resolve(member).properties?.[propertyName]?.const;
          return value === undefined ? [] : [[String(value), member]];
        });
    return pairs.map(([value, member]) => [value, this.planEntryOf(member, visiting) ?? 'null']);
  }

  /** The `record` option for a value of `schema`: a class name, a `(raw) => …` function, or null. */
  recordOf(schema: JsonSchema): string | null {
    const entry = this.planEntryOf(schema);
    if (entry === null) return null;
    if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(entry)) return entry;
    return `(raw: unknown) => ${MATERIALIZE}(raw, ${entry})`;
  }

  // -------------------------------------------------------------------------
  // The model
  // -------------------------------------------------------------------------

  build(): CodegenModel {
    const anchors = this.viewsetAnchors();
    const records = this.buildRecords(anchors);
    const symbols = this.buildSymbols(records);
    this.symbols = symbols;
    const { viewsets, generic } = this.buildViewSets(anchors);
    const operations = this.buildOperations(generic);
    const reachable = this.reachableSchemas(anchors, viewsets, operations);
    for (const record of records) record.exclude = !reachable.has(record.schemaName);
    const plans = this.buildPlans();
    this.reached = { schemas: reachable, records: new Map(records.map((record) => [record.schemaName, record])) };
    const reserved = new Set(['Operations', 'OperationSend', ...viewsets.map((v) => v.className)]);
    for (const name of reserved) if (symbols.has(name)) this.fail(`generated name '${name}' is also a schema name`);
    const files = {
      records: this.config.records.file,
      plans: this.config.records.plans,
      operations: this.config.operations.file,
    };
    return { records, viewsets, operations, plans, planFunctions: this.planFunctions, symbols, files };
  }

  private documentOperations(): DocumentOperation[] {
    const result: DocumentOperation[] = [];
    for (const [path, item] of Object.entries(this.document.paths ?? {})) {
      for (const [method, operation] of Object.entries(item ?? {})) {
        if ((HTTP_METHODS as readonly string[]).includes(method)) {
          result.push({ path, method: method as DocumentOperation['method'], operation });
        }
      }
    }
    return result;
  }

  /** `x-viewset` objects by name, with the path of their `/schema` operation. */
  private viewsetAnchors(): Map<string, { meta: Record<string, any>; path: string; operation: Record<string, any> }> {
    const anchors = new Map<string, { meta: Record<string, any>; path: string; operation: Record<string, any> }>();
    for (const { path, operation } of this.documentOperations()) {
      const meta = operation['x-viewset'];
      if (!meta || typeof meta !== 'object') continue;
      if (typeof meta.name !== 'string') this.fail(`x-viewset at ${path} has no name`);
      if (anchors.has(meta.name)) this.fail(`two viewsets are named '${meta.name}'`);
      if (!path.endsWith('/schema')) this.fail(`x-viewset '${meta.name}' is not on a /schema operation (${path})`);
      anchors.set(meta.name, { meta, path, operation });
    }
    return anchors;
  }

  private buildRecords(anchors: Map<string, { meta: Record<string, any> }>): RecordModel[] {
    const prefixes = new Map<string, string>();
    if (Object.keys(this.config.labelKeyPrefix).length && !this.config.fieldMeta) {
      this.fail('labelKeyPrefix labels the entries of static fields, which only fieldMeta: true emits');
    }
    for (const [name, prefix] of Object.entries(this.config.labelKeyPrefix)) {
      const item = anchors.get(name)?.meta.item?.$ref;
      const schemaName = item ? refSchemaName(item) : name in this.schemas ? name : null;
      if (!schemaName) this.fail(`labelKeyPrefix.${name}: no viewset or schema '${name}'`);
      prefixes.set(schemaName, prefix);
    }
    const byName = new Map<string, string>();
    const records: RecordModel[] = [];
    for (const schemaName of [...this.recordNames.keys()].sort(compare)) {
      for (const name of [this.recordNames.get(schemaName)!, this.bodyNames.get(schemaName)]) {
        if (!name) continue;
        const other = byName.get(name);
        if (other) this.fail(`schemas '${other}' and '${schemaName}' both generate the name '${name}'`);
        byName.set(name, schemaName);
      }
      records.push(this.buildRecord(schemaName, this.recordNames.get(schemaName)!, prefixes.get(schemaName)));
    }
    return records;
  }

  private buildRecord(schemaName: string, name: string, labelPrefix: string | undefined): RecordModel {
    const schema = this.schemas[schemaName];
    const kind = this.recordKind(schemaName);
    const record: RecordModel = {
      schemaName,
      name,
      kind,
      doc: schema.description ?? null,
      fields: [],
      type: null,
      members: [],
      extraMembers: [],
      body: null,
      registered: this.registered.get(schemaName) ?? null,
      exclude: false,
      schema,
    };
    if (kind === 'enum') {
      const names: string[] = schema['x-enum-varnames'];
      if (names.length !== schema.enum.length) this.fail(`${schemaName}: x-enum-varnames and enum differ in length`);
      record.members = schema.enum.map((value: string | number, i: number) => ({ name: identifier(names[i]), value }));
      record.type = schema.enum.map(literal).join(' | ');
    } else if (kind === 'alias') {
      // an alias also in an answer names the record classes
      this.bodyTypes = !this.answered.has(schemaName);
      // the own properties of an allOf intersection are fields of the body
      this.formField = this.formSchemas.has(schemaName);
      try {
        record.type = this.typeFor(schema, 'input');
      } finally {
        this.bodyTypes = true;
        this.formField = false;
      }
    } else {
      const required = new Set<string>(schema.required ?? []);
      const answered = kind === 'class' && this.answered.has(schemaName);
      const allRequired = answered && this.config.answersRequired;
      const bodyName = this.bodyNames.get(schemaName);
      if (bodyName) record.body = { name: bodyName, fields: [] };
      const form = this.formSchemas.has(schemaName);
      for (const [field, property] of Object.entries<JsonSchema>(schema.properties)) {
        const meta: Record<string, unknown> = {};
        const label = property['x-label'] ?? (labelPrefix ? `${labelPrefix}.${field}` : undefined);
        if (label !== undefined) meta.label = label;
        if (property['x-blank'] !== undefined) meta.blank = property['x-blank'];
        meta.nullable = isNullable(property);
        meta.required = required.has(field);
        const doc = property.description ?? null;
        // a record class in an answer names the record and registered classes, one only sent the Body types
        this.bodyTypes = !answered;
        this.answerFields = answered;
        this.formField = form;
        try {
          const type = this.typeFor(property, 'input');
          record.fields.push({
            name: field,
            type,
            optional: !allRequired && !required.has(field),
            doc,
            meta,
            schema: property,
          });
        } finally {
          this.bodyTypes = true;
          this.answerFields = false;
          this.formField = false;
        }
        if (record.body) {
          this.formField = form;
          const type = this.typeFor(property, 'input');
          this.formField = false;
          record.body.fields.push({
            name: field,
            type,
            optional: !required.has(field),
            doc,
            meta: { ...meta },
            schema: property,
          });
        }
      }
    }
    return record;
  }

  private buildSymbols(records: RecordModel[]): Map<string, SymbolModel> {
    const symbols = new Map<string, SymbolModel>();
    const add = (name: string, symbol: SymbolModel) => {
      const existing = symbols.get(name);
      if (existing && JSON.stringify(existing.from) !== JSON.stringify(symbol.from)) {
        this.fail(`the name '${name}' is imported from two modules; rename a record class or a schema`);
      }
      symbols.set(name, symbol);
    };
    for (const name of LIBRARY_VALUES) add(name, { from: { module: LIBRARY_MODULE }, typeOnly: false });
    for (const name of LIBRARY_TYPES) add(name, { from: { module: LIBRARY_MODULE }, typeOnly: true });
    for (const record of records) {
      const typeOnly = record.kind === 'interface' || record.kind === 'alias';
      add(record.name, { from: { file: this.config.records.file }, typeOnly });
      if (record.body) add(record.body.name, { from: { file: this.config.records.file }, typeOnly: true });
      if (record.registered)
        add(record.registered.name, { from: { module: record.registered.import }, typeOnly: false });
    }
    return symbols;
  }

  private isExcluded(operation: Record<string, any>, viewset: string | null): boolean {
    const action = operation['x-viewset-action'];
    const names = [operation.operationId, action, viewset && action ? `${viewset}.${action}` : undefined];
    if (names.some((name) => name && this.config.exclude.operations.includes(name))) return true;
    const media = Object.entries<any>(operation.responses ?? {})
      .filter(([status]) => /^2/.test(status))
      .flatMap(([, response]) => Object.keys(this.resolveComponent<any>(response, 'responses')?.content ?? {}));
    return media.length > 0 && media.every((type) => this.config.exclude.contentTypes.includes(type));
  }

  private buildViewSets(anchors: ReturnType<Builder['viewsetAnchors']>): {
    viewsets: ViewSetModel[];
    generic: DocumentOperation[];
  } {
    const byViewSet = new Map<string, DocumentOperation[]>();
    const generic: DocumentOperation[] = [];
    for (const entry of this.documentOperations()) {
      const tag = entry.operation['x-viewset'];
      const name = typeof tag === 'string' ? tag : tag?.name;
      if (typeof name !== 'string') {
        generic.push(entry);
        continue;
      }
      if (!anchors.has(name)) {
        this.fail(
          `${entry.method.toUpperCase()} ${entry.path}: viewset '${name}' has no x-viewset object on a REST /schema ` +
            'operation (muxws-only viewsets are not supported)',
        );
      }
      byViewSet.set(name, [...(byViewSet.get(name) ?? []), entry]);
    }

    const viewsets: ViewSetModel[] = [];
    const unlisted: string[] = [];
    for (const name of [...anchors.keys()].sort(compare)) {
      if (this.config.exclude.viewsets.includes(name)) continue;
      const settings = this.config.viewsets[name];
      if (!settings) {
        if (this.config.unlisted === 'error') unlisted.push(name);
        else if (this.config.unlisted === 'generic') generic.push(...(byViewSet.get(name) ?? []));
        continue;
      }
      viewsets.push(this.buildViewSet(name, anchors.get(name)!, byViewSet.get(name) ?? []));
    }
    if (unlisted.length) {
      this.fail(`viewsets missing from the configuration's viewsets (or exclude.viewsets): ${unlisted.join(', ')}`);
    }
    for (const name of Object.keys(this.config.viewsets)) {
      if (!anchors.has(name)) this.fail(`viewsets.${name}: the document has no viewset '${name}'`);
    }
    generic.sort((a, b) => this.documentOrder(a) - this.documentOrder(b));
    return { viewsets, generic };
  }

  private order?: Map<Record<string, any>, number>;

  private documentOrder(entry: DocumentOperation): number {
    this.order ??= new Map(this.documentOperations().map((op, i) => [op.operation, i]));
    return this.order.get(entry.operation) ?? 0;
  }

  private stripPrefix(path: string): string {
    const prefix = this.config.stripPathPrefix;
    return prefix && (path === prefix || path.startsWith(`${prefix}/`)) ? path.slice(prefix.length) : path;
  }

  private buildViewSet(
    name: string,
    anchor: { meta: Record<string, any>; path: string; operation: Record<string, any> },
    operations: DocumentOperation[],
  ): ViewSetModel {
    const { meta } = anchor;
    const settings = this.config.viewsets[name];
    const transports: string[] = meta.transports ?? ['rest'];
    const transport = settings.transport ?? (transports.includes('rest') ? 'rest' : null);
    if (!transport || !transports.includes(transport)) {
      this.fail(`viewsets.${name}: transport '${transport ?? 'rest'}' is not one of ${transports.join(', ')}`);
    }

    const documentBasePath = anchor.path.slice(0, -'/schema'.length);
    const pkFieldName: string | null = meta.pk_field_name ?? null;
    const basePathParams = placeholders(documentBasePath).map((param) =>
      this.param(
        param,
        this.parameters(anchor.operation).find((p) => p.in === 'path' && p.name === param),
      ),
    );
    if (pkFieldName && basePathParams.some((param) => param.name === 'pk')) {
      this.fail(`viewset '${name}': base path ${documentBasePath} has the parameter {pk}, as does its record path`);
    }
    const item: JsonSchema | null = meta.item ?? null;
    if (pkFieldName && item) {
      const properties = this.resolve(item).properties ?? {};
      if (!(pkFieldName in properties)) {
        this.fail(
          `viewset '${name}': pk field '${pkFieldName}' is not a field of its item schema ${item.$ref ?? ''}. ` +
            'Name a field of the schema: route_viewset(pk_field_name=) for a key the server assigns, the class ' +
            'attribute pk_field_name for a key the client chooses',
        );
      }
    }

    const actions = new Set<string>();
    const methods: MethodModel[] = [];
    // the list's default sort as `defaultSort()` reads it from /schema: the `sort` query parameter's default
    let defaultSort: string | null = null;
    for (const { path, method, operation } of operations) {
      if (operation === anchor.operation || this.isExcluded(operation, name)) continue;
      const action: string | undefined = operation['x-viewset-action'];
      const label = `${method.toUpperCase()} ${path}`;
      if (!(operation['x-transports'] ?? transports).includes(transport)) {
        this.warnings.push(`${name}: ${label} is not routed on ${transport}; left out`);
        continue;
      }
      if (!path.startsWith(documentBasePath))
        this.fail(`${name}: ${label} is outside the base path ${documentBasePath}`);
      if (action && action in STANDARD_ACTIONS) {
        if (operation['x-viewset-method'])
          this.warnings.push(`${name}: ${label} is a mixin action; x-viewset-method ignored`);
        const shapes: string[] = meta.list_shapes?.allowed ?? [meta.list_shapes?.default ?? 'plain'];
        const fe =
          action === 'list_items' ? shapes.map((shape) => LIST_SHAPE_ACTIONS[shape]) : STANDARD_ACTIONS[action];
        for (const a of fe) actions.add(a);
        if (action === 'list_items') {
          const sort = this.parameters(operation).find((p) => p.name === 'sort' && p.in === 'query');
          defaultSort = typeof sort?.schema?.default === 'string' ? sort.schema.default : '';
        }
        continue;
      }
      const methodName: string = operation['x-viewset-method'] ?? camelCase(action ?? operation.operationId ?? label);
      const built = this.method(methodName, path, method, operation, documentBasePath);
      // the muxws transport sends and answers JSON only
      if (transport === 'muxws' && (built.response.kind === 'file' || (built.body && built.body.kind !== 'json'))) {
        this.warnings.push(`${name}: ${label} sends or answers a file, which muxws does not carry; left out`);
        continue;
      }
      methods.push(built);
    }
    this.checkMethodNames(name, methods);

    const needing = PK_ACTIONS.filter((action) => actions.has(action));
    if (needing.length && !pkFieldName) {
      this.fail(
        `viewset '${name}' has no pk_field_name but serves ${needing.join(', ')}: set route_viewset(pk_field_name=)`,
      );
    }
    if (needing.length && !item) this.fail(`viewset '${name}' serves ${needing.join(', ')} but has no item schema`);
    const mixins: string[] = [];
    const remaining = new Set(actions);
    for (const [mixin, served] of MIXINS) {
      if (served.every((action) => remaining.has(action))) {
        mixins.push(mixin);
        for (const action of served) remaining.delete(action);
      }
    }

    const itemType = item ? this.typeFor(item, 'output') : 'unknown';
    const factoryOptions: Record<string, string> = {};
    const itemRecord = item ? this.recordOf(item) : null;
    if (itemRecord) factoryOptions.record = itemRecord;
    if (defaultSort !== null) factoryOptions.defaultSort = quote(defaultSort);
    const parent = meta.parent;
    return {
      name,
      className: `${identifier(name)}ApiBase`,
      file: settings.out ?? `${kebabCase(name)}.gen.ts`,
      transport,
      basePath: this.stripPrefix(documentBasePath),
      documentBasePath,
      basePathParams,
      // without an item schema the record type is `unknown`, which has no pk field to name
      pkFieldName: item ? pkFieldName : null,
      itemType,
      lookupType: null,
      inputType: meta.input?.update
        ? this.typeFor(meta.input.update, 'input')
        : item && WRITE_ACTIONS.some((action) => actions.has(STANDARD_ACTIONS[action][0]))
          ? this.typeFor(item, 'input')
          : null,
      createType: meta.input?.create ? this.typeFor(meta.input.create, 'input') : null,
      mixins,
      factoryOptions,
      methods,
      extraMembers: [],
      doc: parent ? `Mounted at \`${parent.mount}\` of the \`${parent.name}\` viewset.` : null,
      exclude: false,
      meta,
    };
  }

  private checkMethodNames(viewset: string, methods: MethodModel[]): void {
    const problems: string[] = [];
    const seen = new Map<string, MethodModel>();
    for (const method of methods) {
      const where = `${method.httpMethod} ${method.documentPath} (${method.operationId ?? method.action})`;
      const other = seen.get(method.name);
      if (RESERVED_MEMBERS.has(method.name)) {
        problems.push(`${where}: method name '${method.name}' is a ViewSet member`);
      } else if (other) {
        problems.push(
          `${where}: method name '${method.name}' is also generated for ${other.httpMethod} ${other.documentPath}`,
        );
      }
      seen.set(method.name, method);
    }
    if (problems.length) {
      this.fail(`viewset '${viewset}': ${problems.join('; ')}. Name the method with client_name in @endpoint_docs`);
    }
  }

  private parameters(operation: Record<string, any>): Record<string, any>[] {
    return (operation.parameters ?? []).map((p: any) => {
      const parameter = this.resolveComponent<Record<string, any> | undefined>(p, 'parameters');
      if (!parameter) this.fail(`${operation.operationId ?? 'an operation'}: unresolved parameter ${p?.$ref}`);
      return parameter;
    });
  }

  private param(name: string, parameter: Record<string, any> | undefined): ParamModel {
    return {
      name,
      identifier: identifier(name),
      type: parameter?.schema ? this.typeFor(parameter.schema, 'input') : 'string | number',
      required: parameter?.required ?? true,
      doc: parameter?.description ?? parameter?.schema?.description ?? null,
    };
  }

  /** A method for one operation; `basePath` is the viewset's document base path, `''` for an operation outside one. */
  private method(
    name: string,
    path: string,
    httpMethod: DocumentOperation['method'],
    operation: Record<string, any>,
    basePath: string,
  ): MethodModel {
    const parameters = this.parameters(operation);
    const relative = path.slice(basePath.length);
    const basePlaceholders = new Set(placeholders(basePath));
    const pathParams = placeholders(relative)
      .filter((param) => !basePlaceholders.has(param))
      .map((param) =>
        this.param(
          param,
          parameters.find((p) => p.in === 'path' && p.name === param),
        ),
      );
    // the method's own arguments keep their names; a path parameter of the same name gets `_`
    for (const param of pathParams) if (METHOD_ARGUMENTS.includes(param.identifier)) param.identifier += '_';
    const query = parameters.filter((p) => p.in === 'query').map((p) => this.param(p.name, p));
    return {
      name,
      httpMethod: httpMethod.toUpperCase() as MethodModel['httpMethod'],
      path: basePath ? relative : this.stripPrefix(path),
      documentPath: path,
      pathParams,
      query,
      body: this.body(operation),
      response: this.response(operation),
      doc: operation.summary ?? null,
      operationId: operation.operationId ?? null,
      action: operation['x-viewset-action'] ?? null,
      exclude: false,
      operation,
    };
  }

  private body(operation: Record<string, any>): MethodModel['body'] {
    const body = this.resolveComponent<Record<string, any> | undefined>(operation.requestBody, 'requestBodies');
    const content: Record<string, any> = body?.content ?? {};
    const media = Object.keys(content);
    if (!media.length) return null;
    const required = body?.required === true;
    const json = media.find(isJsonMedia);
    if (json) return { type: this.typeFor(content[json].schema ?? {}, 'input'), kind: 'json', required };
    if (media.some((m) => FORM_MEDIA.includes(m))) {
      return { type: 'FormData', kind: 'form', required };
    }
    return { type: 'Blob', kind: 'blob', required };
  }

  private response(operation: Record<string, any>): MethodModel['response'] {
    const status = Object.keys(operation.responses ?? {})
      .filter((s) => /^2/.test(s))
      .sort(compare)[0];
    if (!status) return { kind: 'json', type: 'unknown', record: null };
    const response = this.resolveComponent<Record<string, any>>(operation.responses[status], 'responses');
    const content: Record<string, any> = response?.content ?? {};
    const media = Object.keys(content).filter((m) => !this.config.exclude.contentTypes.includes(m));
    const declaredVoid = operation['x-response'] === 'void' || response?.['x-response'] === 'void';
    if (!media.length || declaredVoid) return { kind: 'void', type: 'void', record: null };
    const json = media.find(isJsonMedia);
    if (!json) return { kind: 'file', type: 'FileDownload', record: null };
    const schema = content[json].schema;
    if (isEmptySchema(schema)) return { kind: 'json', type: 'unknown', record: null };
    return { kind: 'json', type: this.typeFor(schema, 'output'), record: this.recordOf(schema) };
  }

  private buildOperations(entries: DocumentOperation[]): MethodModel[] {
    const operations: MethodModel[] = [];
    for (const { path, method, operation } of entries) {
      const viewset = typeof operation['x-viewset'] === 'string' ? operation['x-viewset'] : null;
      if (this.isExcluded(operation, viewset)) continue;
      const name = camelCase(operation.operationId ?? `${method}_${path}`);
      operations.push(this.method(name, path, method, operation, ''));
    }
    this.checkOperationNames(operations);
    return operations;
  }

  private checkOperationNames(operations: MethodModel[]): void {
    const seen = new Map<string, string>();
    for (const operation of operations) {
      const { name } = operation;
      const label = `${operation.httpMethod} ${operation.documentPath}`;
      const other = seen.get(name);
      if (other || name === 'send' || name === 'constructor') {
        this.fail(`${label}: operation name '${name}' is ${other ? `also generated for ${other}` : 'reserved'}`);
      }
      seen.set(name, label);
    }
  }

  /**
   * Checks the model after `transform`: method names as on build, and the symbols of records the transform renamed or
   * whose file it moved.
   */
  validate(model: CodegenModel): void {
    for (const viewset of model.viewsets.filter((v) => !v.exclude)) {
      this.checkMethodNames(
        viewset.name,
        viewset.methods.filter((m) => !m.exclude),
      );
    }
    this.checkOperationNames(model.operations.filter((op) => !op.exclude));
    const moved: [string, string][] = [
      [this.config.records.file, model.files.records],
      [this.config.records.plans, model.files.plans],
    ];
    for (const symbol of model.symbols.values()) {
      const target =
        'file' in symbol.from ? moved.find(([from]) => from === (symbol.from as { file: string }).file) : null;
      if (target) symbol.from = { file: target[1] };
    }
    for (const record of model.records.filter((r) => !r.exclude)) {
      const typeOnly = record.kind === 'interface' || record.kind === 'alias';
      if (!model.symbols.has(record.name))
        model.symbols.set(record.name, { from: { file: model.files.records }, typeOnly });
      if (record.body && !model.symbols.has(record.body.name)) {
        model.symbols.set(record.body.name, { from: { file: model.files.records }, typeOnly: true });
      }
    }
  }

  private buildPlans(): RecordPlanModel[] {
    const plans: RecordPlanModel[] = [];
    for (const [schemaName, ref] of this.registered) {
      const entries: [string, string][] = [];
      for (const [field, property] of Object.entries<JsonSchema>(this.schemas[schemaName].properties ?? {})) {
        const entry = this.planEntryOf(property, new Set([schemaName]));
        if (entry) entries.push([field, entry]);
      }
      if (entries.length) plans.push({ className: ref.name, entries });
    }
    return plans.sort((a, b) => compare(a.className, b.className));
  }
}

/** Code point order, independent of the locale. */
export function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
