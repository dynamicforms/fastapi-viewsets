/**
 * Public types of the code generator: configuration, plugins and the intermediate model the `transform` stage edits.
 * Guide: docs/guide/code-generation.md.
 */

/** A JSON Schema object of an OpenAPI 3.1 document. */
export type JsonSchema = { [key: string]: any };

/** The parts of an OpenAPI document the generator reads; other keys pass through unread. */
export interface OpenAPIDocument {
  openapi?: string;
  paths?: Record<string, Record<string, any>>;
  components?: { schemas?: Record<string, JsonSchema>; [key: string]: any };
  [key: string]: any;
}

/**
 * Where the OpenAPI document comes from: a JSON file, or a command run through the shell whose standard output is the
 * document (e.g. `fastapi-viewsets openapi dump --app myproject.main:app`). `cwd` defaults to the configuration file's
 * directory. A command exiting with another status than 0 stops the generator with its standard error.
 */
export type SchemaSource = string | { command: string; cwd?: string };

/** The transport a generated client uses. */
export type Transport = 'rest' | 'muxws';

/** An application class registered for a component schema. */
export interface RecordClassRef {
  /** The module the class is imported from; a path starting with `.` is relative to the configuration file. */
  import: string;
  /** The exported name of the class. */
  name: string;
}

/** Settings of one viewset in `CodegenConfig.viewsets`. */
export interface ViewSetConfig {
  /** The generated file, relative to `out`. Default `<kebab-case name>.gen.ts`. */
  out?: string;
  /** Default `'rest'` when the viewset is routed on REST. Must be one of the viewset's `x-viewset.transports`. */
  transport?: Transport;
}

/** The configuration in `viewsets.codegen.ts`. Relative paths are relative to the configuration file. */
export interface CodegenConfig {
  /** The OpenAPI document: a JSON file or a command printing it. */
  schema: SchemaSource;
  /** The output directory. */
  out: string;
  /** The file with the component schemas and the file registering record plans, both relative to `out`. */
  records?: { file?: string; plans?: string };
  /** The file with the clients of operations outside a viewset, relative to `out`. Default `operations.ts`. */
  operations?: { file?: string };
  /**
   * Left out of the output, added to the defaults (viewsets `Events` and `Taskwire`, content type `text/html`).
   * `operations` entries name an `operationId`, an `x-viewset-action` or `<viewset>.<action>`. An operation whose
   * success responses have only excluded content types is left out.
   */
  exclude?: { viewsets?: string[]; operations?: string[]; contentTypes?: string[] };
  /** The viewsets to generate, by `x-viewset.name`. */
  viewsets?: Record<string, ViewSetConfig>;
  /**
   * Application classes by component schema name (`Email`, or `BillingRecord` for `BillingRecord-Output`): generated
   * clients type and materialize the schema's values as this class.
   */
  recordClasses?: Record<string, RecordClassRef>;
  /** Runs in list order; see `CodegenPlugin`. */
  plugins?: CodegenPlugin[];
  /**
   * Default `false`. `true` gives every record class `static fields`: `label`, `blank`, `nullable` and `required` of
   * each field, and the entries plugins add.
   */
  fieldMeta?: boolean;
  /**
   * A label key prefix by viewset name (applied to the fields of its item schema) or by schema name: a field without
   * `x-label` gets `label: '<prefix>.<field>'` in `static fields`. Needs `fieldMeta`.
   */
  labelKeyPrefix?: Record<string, string>;
  /** A viewset missing from `viewsets`: `'error'` (default) stops, `'skip'` leaves it out, `'generic'` emits its
   * operations as operations outside a viewset. */
  unlisted?: 'error' | 'skip' | 'generic';
  /** Removed from the start of every path the generated code sends, e.g. the axios `baseURL` part `/api/v1`. */
  stripPathPrefix?: string;
  /**
   * Default `true`: every field of a record class whose schema is in an answer is required. pydantic's serialization
   * schema leaves a field with a default out of `required`, though the answer always holds it. A schema also in a
   * request body gets the `<Name>Body` type, its fields optional as declared, for the write signatures.
   */
  answersRequired?: boolean;
}

/** `CodegenConfig` with defaults applied. */
export interface ResolvedCodegenConfig {
  schema: SchemaSource;
  out: string;
  records: { file: string; plans: string };
  operations: { file: string };
  exclude: { viewsets: string[]; operations: string[]; contentTypes: string[] };
  viewsets: Record<string, ViewSetConfig>;
  recordClasses: Record<string, RecordClassRef>;
  plugins: CodegenPlugin[];
  fieldMeta: boolean;
  labelKeyPrefix: Record<string, string>;
  unlisted: 'error' | 'skip' | 'generic';
  stripPathPrefix: string;
  answersRequired: boolean;
  /** The directory relative paths are resolved against: the configuration file's directory. */
  root: string;
}

/** Where a type is used: `output` types name registered application classes, `input` types the generated ones. */
export type TypePosition = 'input' | 'output';

/** What every plugin point receives. */
export interface CodegenContext {
  readonly config: ResolvedCodegenConfig;
  /** The plugin's `options`. */
  readonly options: unknown;
  /** The OpenAPI document after `preprocess`. */
  readonly document: OpenAPIDocument;
  warn(message: string): void;
  /** Stops the generator with the message, prefixed by the plugin name. */
  error(message: string): never;
  /**
   * The TS type of a schema, through the whole `typeFor` chain. Default position `output`. In `transform`, a record
   * the type names and no generated code reaches is emitted (`exclude: false`), with the records it names.
   */
  typeFor(schema: JsonSchema, position?: TypePosition): string;
  /** The schema a `$ref` names; any other schema as it is. */
  resolve(schema: JsonSchema): JsonSchema;
  /**
   * The `record` value that materializes a value of the schema (a registered class name or a `(raw) => …` function),
   * or null when the value holds no registered class.
   */
  recordOf(schema: JsonSchema): string | null;
}

/** What `typeFor` receives besides the schema; its `typeFor` defaults to the same position. */
export interface TypeContext extends CodegenContext {
  readonly position: TypePosition;
  /**
   * Set while a field of a component schema used as a `multipart/form-data` request body is typed, also for the
   * schemas nested in the field; the built-in mapping types a string of raw bytes there as `Blob`. False for a body
   * schema also held by a JSON answer.
   */
  readonly formField: boolean;
}

/** One output file; `path` is relative to `out`, with `/` separators. */
export interface OutputFile {
  path: string;
  content: string;
}

/**
 * A plugin: every point is optional and runs in the order of `CodegenConfig.plugins`. `preprocess`, `transform`,
 * `postprocess` and `format` may return a promise; `typeFor` is synchronous.
 */
export interface CodegenPlugin {
  name: string;
  /** Passed to the plugin's points as `ctx.options`. */
  options?: unknown;
  /** Edits or replaces the OpenAPI document before it is read. */
  preprocess?(document: OpenAPIDocument, ctx: CodegenContext): OpenAPIDocument | void | Promise<OpenAPIDocument | void>;
  /** Edits the model after it is built and before files are written from it. */
  transform?(model: CodegenModel, ctx: CodegenContext): void | Promise<void>;
  /** The TS type of a schema; `next` asks the next plugin, the last one the built-in mapping. */
  typeFor?(schema: JsonSchema, ctx: TypeContext, next: (schema: JsonSchema) => string): string;
  /** Edits the output files before they are formatted; may add or remove files. */
  postprocess?(files: Map<string, string>, ctx: CodegenContext): void | Promise<void>;
  /** The formatted content of a file; `next` runs the next formatter, the last one the built-in formatter. */
  format?(file: OutputFile, ctx: CodegenContext, next: (file: OutputFile) => Promise<string>): string | Promise<string>;
}

// ---------------------------------------------------------------------------
// The intermediate model
// ---------------------------------------------------------------------------

/**
 * A name the generated files import when their code uses it: from the library, from a generated file (`file`,
 * relative to `out`) or from an application module (`module`, as given in `recordClasses`).
 */
export interface SymbolModel {
  from: { file: string } | { module: string };
  /** Imported with `type`: an interface or type alias. */
  typeOnly: boolean;
}

/** A field of a record class or input interface. */
export interface FieldModel {
  /** The property name in the JSON. */
  name: string;
  /** The TS type. */
  type: string;
  /** `?` on the declaration: the property is not in `required` (see `answersRequired` for record classes). */
  optional: boolean;
  doc: string | null;
  /** The entry in the class's `static fields` (`fieldMeta`): `label`, `blank`, `nullable`, `required`, plugin ones. */
  meta: Record<string, unknown>;
  schema: JsonSchema;
}

/** One component schema in the records file. */
export interface RecordModel {
  /** The key in `components.schemas`. */
  schemaName: string;
  /** The exported TS name. */
  name: string;
  /**
   * `class`: record class with `declare` fields (and `static fields` with `fieldMeta`); `interface`: `-Input`, `NoPK`
   * and `Partial` schemas, derived from the record class with `BodyOf`; `enum`: `as const` object and union
   * (`x-enum-varnames`); `alias`: `type X = …`.
   */
  kind: 'class' | 'interface' | 'enum' | 'alias';
  doc: string | null;
  fields: FieldModel[];
  /** The aliased type of an `alias`, the union of an `enum`. */
  type: string | null;
  /** The members of an `enum`. */
  members: { name: string; value: string | number }[];
  /** TS source added to the class body. */
  extraMembers: string[];
  /**
   * The `<Name>Body` type of a record class in an answer (made required by `answersRequired`, or holding a registered
   * class) whose schema is also in a request body: its fields optional as declared and typed with the `Body` types of
   * nested schemas. Request bodies use it.
   */
  body: { name: string; fields: FieldModel[] } | null;
  /** The application class registered for the schema. */
  registered: RecordClassRef | null;
  /** Left out of the records file; set on build for a schema the generated code does not reach. */
  exclude: boolean;
  schema: JsonSchema;
}

/** A path, query or base path parameter. */
export interface ParamModel {
  /** The name in the path template or query. */
  name: string;
  /** The TS identifier of the argument. */
  identifier: string;
  type: string;
  required: boolean;
  doc: string | null;
}

/** A generated method: a custom action of a viewset, or an operation outside a viewset. */
export interface MethodModel {
  name: string;
  httpMethod: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** The path with `{param}` placeholders: relative to the viewset's base path, or the whole (stripped) path. */
  path: string;
  /** The path as the document states it, for the JSDoc. */
  documentPath: string;
  /** Positional arguments, in path order. */
  pathParams: ParamModel[];
  query: ParamModel[];
  /** `form`: `FormData` (multipart or urlencoded), `blob`: another media type. */
  body: { type: string; kind: 'json' | 'form' | 'blob'; required: boolean } | null;
  response: { kind: 'json' | 'void' | 'file'; type: string; record: string | null };
  doc: string | null;
  operationId: string | null;
  action: string | null;
  exclude: boolean;
  operation: Record<string, any>;
}

/** A generated `<Name>ApiBase` class. */
export interface ViewSetModel {
  /** `x-viewset.name`. */
  name: string;
  className: string;
  /** Relative to `out`. */
  file: string;
  transport: Transport;
  /** With `{param}` placeholders, stripped of `stripPathPrefix`. */
  basePath: string;
  /** The base path as the document states it. */
  documentBasePath: string;
  basePathParams: ParamModel[];
  pkFieldName: string | null;
  /** The factory's type arguments `T`, `L`, `TInput`, `TCreate`; null leaves the factory's default. */
  itemType: string;
  lookupType: string | null;
  inputType: string | null;
  createType: string | null;
  /** The mixin class names passed to the factory. */
  mixins: string[];
  /** The factory's third argument: key → TS expression (`record`, `lookupItem`, `defaultSort`). */
  factoryOptions: Record<string, string>;
  methods: MethodModel[];
  /** TS source added to the class body. */
  extraMembers: string[];
  doc: string | null;
  exclude: boolean;
  /** The `x-viewset` object. */
  meta: Record<string, any>;
}

/** The record plan of one registered class: its fields whose values hold registered classes. */
export interface RecordPlanModel {
  /** The registered class name. */
  className: string;
  /** Field name → plan entry expression (see runtime.ts `planEntry`). */
  entries: [string, string][];
}

/**
 * The plan function of an unregistered schema containing itself: `function <name><R>(raw: unknown): R` in the plans
 * file, materializing by `entry`, which names the function for the nested values.
 */
export interface PlanFunctionModel {
  name: string;
  /** A plan entry expression. */
  entry: string;
}

/** What the generator writes, built from the document; `transform` edits it in place. */
export interface CodegenModel {
  /** In order of schema name. */
  records: RecordModel[];
  /** In order of viewset name. */
  viewsets: ViewSetModel[];
  /** Operations outside a viewset, in document order. */
  operations: MethodModel[];
  /** In order of class name. */
  plans: RecordPlanModel[];
  /** In order of first use; also added while `transform` calls `ctx.recordOf`. */
  planFunctions: PlanFunctionModel[];
  /** Importable names; a generated file imports those its code uses. */
  symbols: Map<string, SymbolModel>;
  /** The records, plans and operations files, relative to `out`. */
  files: { records: string; plans: string; operations: string };
}
