# Changelog

All notable changes to `fastapi-viewsets` — published as `dynamicforms-fastapi-viewsets` on PyPI
and `@dynamicforms/fastapi-viewsets` on npm — will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.17.0] - 2026-12-28

### Added

- OpenAPI extensions for client generators (docs guide *OpenAPI extensions and the dump command*): `x-viewset` on
  each routing's `GET {base_path}/schema` operation (name, effective pk field, record, input and lookup item schemas,
  list shapes, lookup limit, transports, event scope, parent and sub-viewsets, path parameters, `extra`), and
  `x-viewset` (the routing's name), `x-transports` and, with the new `@endpoint_docs` key `client_name`,
  `x-viewset-method` on each of its operations. `x-response: "void"` on an action annotated `-> None`.
- `route_viewset(..., name=, openapi_extra=)` and `sub_viewset(..., name=, openapi_extra=)`: the routing's name in
  `x-viewset` (default: the class name without `ViewSet`) and the application's metadata as `x-viewset.extra`. A
  `name` that is not a name of letters, digits and `_` raises `ValueError`.
- `fastapi_viewsets.openapi_extensions`: `complete_viewset_document(document)` fills in the schemas of `x-viewset` and
  raises `ValueError` for two routings of one name; every viewset's `/schema` answer applies it.
  `viewset_operation_id`, a `generate_unique_id_function` naming viewset operations `<name>_<action>`.
  `EnumVarNames`, an `Enum` mixin publishing the member names as `x-enum-varnames`.
- `fastapi-viewsets openapi dump --app module:attribute [--out path] [--check] [--processor module:function ...]`
  (`[project.scripts]`): writes the completed OpenAPI document as JSON to the file or, without `--out` or with
  `--out -`, to standard output (the application's prints go to standard error), or with `--check` exits with 1 when
  the file differs; exits with 2 when the document has no `x-viewset`.
- `DjangoORMViewSet` publishes `x-label` (`verbose_name`) and `x-blank` (`blank`) on each `schema` field named as a
  concrete model field (`label_fields(schema, model)`); values the field sets in `json_schema_extra` are kept.
- npm `bin` `fastapi-viewsets-codegen [--check] [--config path]` and entry `@dynamicforms/fastapi-viewsets/codegen`
  (Node 22.18 or later, `engines.node`): generates from an OpenAPI document the component schemas the generated code
  names, also through other schemas (record classes, `XBody` / `XNoPK` / `XInput` types derived from them with `BodyOf`,
  an `XPartial` only where the code names it: `partialUpdate()` sends `Partial<TInput>`; enums, aliases; `static fields`
  with `x-label`, `x-blank`, `nullable` and `required` of each field under `fieldMeta: true`, labelled by
  `labelKeyPrefix`), a `restViewSet` / `muxwsViewSet` base class per viewset described by `x-viewset` (mixins, typed
  custom actions, `static basePath()`, `record` of registered classes, the list's `defaultSort`, record plans) and a
  client of the operations outside a viewset; path parameters are percent-encoded (`encodeURIComponent()`), except in
  `static topic()` of `eventsPlugin()`. `--check` compares with the files on disk and reports stale generated files.
  Configuration `viewsets.codegen.ts` typed by `defineCodegenConfig`; its `schema` is a JSON file or `{ command, cwd }`,
  a shell command whose standard output is the document (its standard error is forwarded; e.g. `fastapi-viewsets openapi
  dump`), so an application does not store its own document. Plugins run in list order with the points `preprocess`,
  `transform` (the exported `CodegenModel`), `typeFor` and `format` chains with `next()`, and `postprocess` (a record
  `ctx.typeFor` names in `transform` is emitted); built-in `lookupPlugin()` and `eventsPlugin()`. `answersRequired`
  (default `true`): record classes of schemas in an answer declare every field required, and a schema also sent in a
  request body (the request body of an operation, or the item or an input schema of a viewset with a write action) gets
  an `XBody` type with the fields optional as declared for the write signatures. Fields of a record class in an answer
  name the registered classes (`recordClasses`), so answers type nested values as the classes they are materialized as;
  a schema also sent that holds a registered class gets an `XBody` type naming the generated classes.
- TS `BodyOf<R, Required, Omitted>`: the fields of a record type as a request body sends them (the keys `Required` as
  `R` declares them, the others optional, the keys `Omitted` left out), keeping their documentation.
- TS factory option `defaultSort` (`ViewSetFactoryOptions`, `ProxyBaseOptions`): the BE list's `default_sort` as the
  `sort` parameter writes it, `''` for none; `defaultSort()` resolves to it parsed without a `/schema` request.
- TS record classes: the factory's third argument `{ record, lookupItem }` (`ViewSetFactoryOptions`) and
  `RequestOptions.record` make decoded answers instances of a class (`Object.setPrototypeOf`, no copy) or the result
  of a `(raw) => T` function, on both transports: lists and pages, `retrieve`, the write actions' answers, `lookup` /
  `lookupPage`, custom actions and `watch()` with `fetch: true`. `materialize(data, plan)` for data from other
  sources; `registerRecordPlan(Class, plans)` names the record classes of nested fields (`MaterializePlan`: a class
  or function, `{ values }`, `{ discriminator, mapping }`, `{ fields }`; arrays element by element).
- TS separate write bodies: `restViewSet<T, L, TInput, TCreate>()` and `muxwsViewSet` (new generics appended, defaults
  `TInput = T`, `TCreate` = `TInput` without the pk) type `create`, `bulkCreate`, `update`, `partialUpdate` and the
  bulk updates by them; also on the mixins, `ViewSetClass` and `ActionSurface`.
- TS factory without a pk field: `restViewSet<T>()([ListMixin, LookupMixin, CreateMixin])` declares the actions that
  need no pk (`PkLessAction`) and custom endpoints; no `pkFieldName`, no `watch()`.
- TS schema check: a custom endpoint carrying `x-viewset-method` needs a method of exactly that name.
- TS `setViewSetDefaults({ validateSchema })` (`ViewSetDefaults`): the application-wide default of the constructor
  option `validateSchema` (`true` until set), for every ViewSet; read at an instance's first request, overridden by the
  constructor option; a key given as `undefined` keeps its default.
  `setViewSetDefaults({ validateSchema: import.meta.env.DEV })` runs the schema check in development only.

### Fixed

- muxws: a command's `:path` is percent-decoded as an ASGI server decodes an HTTP request path, so a path parameter
  binds the same value on both transports (`/emails/a%40b.si` → pk `a@b.si`) and a write publishes its change events
  to the decoded path.
- TS `retrieve`, `update`, `partialUpdate` and `destroy` percent-encode the pk (`encodeURIComponent(String(pk))`);
  `watch()` subscribes the `basePath` percent-decoded when neither `topic` option is given.
- Events: a viewset topic is `/` followed by any characters, and a scope key any non-empty string, so a path
  parameter or scope key holding whitespace or a control character (`/clubs/a%20b/tracks`) publishes, subscribes and
  polls on the decoded path (`/clubs/a b/tracks`) instead of failing every write with `ValueError` and refusing the
  topic with `fastapi-viewsets.event_topic_invalid`. A write to a path that Starlette routes with a final `%0A`
  (`POST /tracks%0A` on the create route of `/tracks`) publishes to the routed base path (`/tracks`); `match_viewset`
  matches a topic only as a whole, so `/tracks\n` is not that viewset's topic.
- `celery_viewset`: a fork in a worker process waits, up to 5 seconds, for the `executor_started()` and
  `on_transition()` listeners the process runs, so a pool process the prefork supervisor starts, e.g. after a hard time
  limit, does not inherit a lock a listener holds; a listener still running after 5 seconds can leave its lock held in
  the child. A listener holding the lock of a redis-py connection pool it shares with the pool processes left a
  pool process blocked forever on its first command.

## [0.16.10] - 2026-12-16

### Added

- `LookupMixin.lookup_limit` (default `None`): a lookup search answers at most the first N choices after filtering
  and sends the number of matching choices in the `X-Total-Count` response header: their number when no more than N
  match, otherwise counted up to `lookup_count_limit` (default 100; more are sent as `<cap>+`, e.g. `100+`; `None`
  counts all, `0` sends no header). A request with `ids` is not limited. `DjangoORMViewSet` and `AdormViewSet` read
  the rows with LIMIT and count with `count_records` over the query set cut at the cap; other sources are counted in
  memory. New hooks `limit_lookup` and `lookup_page`. The OpenAPI document describes the header on the lookup's 200
  response.
- `LookupPage(items, total=None, total_capped=False)`: an overridden `get_lookup` returns it to send `X-Total-Count`
  with its items.
- TS `lookupPage(params?)` on `LookupMixin` (REST and muxws): the lookup's items with `total` and `totalCapped` from
  `X-Total-Count`, through `lookup(params, options)`; `lookup()` takes `LookupOptions` (`onResponseHeaders`).
  `parseTotalCount(value)`. `RequestOptions.onResponseHeaders` receives the response headers of a call's answer.
- TS `lookupChoicesWithTotal()`, the forms of `lookupChoices()`: a search calls the viewset's `lookupPage()` and
  resolves to `{ choices, total, totalCapped }` (`LookupChoicesPage`, the page shape of a
  `@dynamicforms/vuetify-inputs` `df-select` that accepts it) when the lookup reports more matches than it answered;
  otherwise, and for ids, to the choices (`FetchLookupChoicesWithTotal`). A lookup function may return a
  `LookupPage`.
- `followRecords(api, options)` and `followPage(api, options)` (npm, no Vue import): a list or a page kept current by
  a ViewSet's `watch()`. `followRecords` reads the list once the subscription is answered, applies changes that
  arrive during a read to its answer, keeps the latest read's answer and reads again on a resync; `fetch` (default
  `true`, or a `FetchRows` function that applies the list's filter), `onLoading`, handle `records`, `apply()`,
  `reload()`, `settled()`, `close()`. `followPage` reads the page again after a change or a resync, at most one read
  after the one in flight; `debounceMs`, `paused`, handle `reload()`, `refresh()`, `pause()`, `resume()`, `paused`,
  `settled()`, `close()`. Re-reads caused by events run as background calls. Both read only after the
  subscription's `ready` settles (`reload()` before then resolves with the first read); `close()` reports
  `onLoading(false)` when it drops a read in flight. A `fetch` function during which a read starts is called again
  with the latest read's filter. `pause()` also holds the re-read of a change that arrived during the read in flight;
  a read started while paused clears it.
- `Middleware.openapi_responses` and `Middleware.openapi_responses_for(viewset, action, configuration)`: `responses`
  entries a middleware answers, merged into every operation it runs on (not `/schema`), over the mixins' entries and
  under `@endpoint_docs`; `"2XX"` merges into the operation's success response (e.g. a response header). Middleware
  injected by `@action_configuration` and a parent's checks on a sub-viewset's operations are included.
  `Session` declares `401` where a session is required, `Authorization` `403` where a check is configured.
  `fastapi_viewsets.middleware.middleware_openapi_responses(middlewares, viewset, action, action_configuration)`.
- `AdormViewSet.before_save(context, instance, creating)`: sets the server's values on each row of a create, update,
  partial update and their bulk variants, after the request's fields and before validation, `full_clean()` and the
  save, inside the write's transaction. A `ValidationError` it raises becomes a field error of that row.
- `AdormViewSet.constraint_fields`: database constraint name → field; a violation of a mapped constraint (unique,
  check, NOT NULL, foreign key, also from `full_clean()` with `clean_on_save`) is reported under that field.
- `AdormViewSet.sort_columns`: sort column → query set path (`"club__name"`, an annotation) or adorm expression; the
  sort and the cursor over such a column run in SQL. A value of another type raises `TypeError` at class creation.
- `fastapi_viewsets.docs_pages.docs_routes(app, ...)`: Swagger UI and ReDoc pages for an app created with
  `docs_url=None, redoc_url=None`; every ReDoc operation links to its operation in Swagger UI (`try_links`,
  `try_link_text`), the served schema carries no links. Paths, title, schema URL, asset URLs and favicon are
  configurable; a path another route already answers raises `ValueError`. Helpers `swagger_ui_anchor()`,
  `operation_try_links()`, `redoc_html()`.
- `@dynamicforms/fastapi-viewsets/vue-forms`: `applyErrorBody(root, error)` writes an `ApiErrorBody` (or a failed
  call's error) to a vue-forms form: removes the earlier `'server'` errors, puts each field error on the element its
  key names (a `Group` member, a `List` row), the rest on `root`, and returns the errors written to `root`.
  `@dynamicforms/vue-forms` `^3.0.0-alpha.4` is an optional peer dependency.
- `settings.viewsets_error_translators` (`ErrorTranslator`: `Exception` → `DfViewSetError | None`): application
  exceptions are answered as the first translation, in actions, command middleware, context processors, route
  dependencies, `celery_viewset` workers, bulk destroy, the events scope gate, idempotency records and
  `install_error_handlers` routes; `error_body()`, `error_status()`, `error_response()` and `error_entry()` translate
  first. `translate_error(error)` and `translating_errors()` in `fastapi_viewsets.error_responses`.

- Authentication backends declare their OpenAPI security scheme with `AuthBackend.openapi_security_scheme()`. The
  Django session, static and JWT backends declare `sessionCookie`, `sessionToken` and `bearerAuth` (HTTP bearer,
  format JWT); `scheme_name=` renames them, also on the static backends' `from_json_file()`.
  `DjangoSessionCookieAuthBackend` reads `SESSION_COOKIE_NAME` for its scheme when the OpenAPI document is generated.
- The `@action_configuration` key `Authentication` and the decorator `@authentication_classes(*backends)`
  (`fastapi_viewsets.context.auth`) replace `settings.viewsets_auth_processors` for a viewset or a single action. A
  backend not in the list does not resolve `context.user` for that action. An empty list authenticates nobody;
  `route_viewset` raises `ValueError` for an action with an empty list where `Session` requires a user.
  `backends_for(action_configuration, action_name)`; a context processor with a `configuration_key` attribute reads
  its configuration under that key.
- Every viewset operation's OpenAPI `security` follows the backends in effect for its action: the schemes as
  alternatives when `Session` requires a user, preceded by `{}` for `Session.OPTIONAL` or without `Session`, and `[]`
  for `{Session: False}` or an empty `Authentication` list. A sub-viewset's operation requires a credential of its
  parents' checks and of its own: each alternative combines one alternative of every set of checks in one requirement
  object, repeated and redundant alternatives left out. `components.securitySchemes` lists every declared scheme. A
  `security` declared in `@endpoint_docs` replaces it.
- `Session.OPTIONAL`: the call needs no user, and the operation is documented with optional authentication.
- A `celery_viewset` worker verifies a JWT from a backend outside `settings.viewsets_auth_processors` with the
  `JWTAuthBackend` it constructed under the same `scheme_name`.

### Changed

- FastAPI 0.108 or later is required (`fastapi>=0.108`); the package does not import on earlier versions.
- `settings.viewsets_security_scheme` is superseded: it applies only to routes whose backends declare no scheme.
- Stacked `@action_configuration` decorators on the same class or method merge, the outer one winning per key; the
  outer one no longer replaces the inner one.
- Class-level `@action_configuration` merges along the MRO, the nearest class winning per key: a subclass that
  declares its own keeps its base classes' other keys instead of replacing their configuration.

### Fixed

- `AdormViewSet` paged lists (paginated and cursor) end their ordering with the primary key, so offset pages over
  equal sort values return every row once. A paged list without a sort, `default_sort` or `order_by()` is ordered by
  the Django model's `Meta.ordering` followed by the primary key (by the primary key alone without `Meta.ordering`); a
  query set read for in-memory filtering or sorting is read in that order. A query set whose rows are not one per
  primary key (`distinct()`, `values()` with an aggregate annotation, a set operation) keeps its own ordering.

## [0.16.9] - 2026-12-16

### Added

- `@endpoint_docs` entry key `replace_responses`: `responses` entries by status that replace the endpoint's entries of
  the same status (the mixin's, the package's) instead of merging with them; `None` removes the status. A status it
  names drops the earlier entries' `responses` of that status along the MRO; the entry's own `responses` merge over
  the replacement. Statuses are error statuses (not `2XX`: the success response comes from the route's response
  model). A value that is not a dict of entries or `None` by error status, a status given twice (`404` and `"404"`),
  and removing all of `422`, `4XX` and `default` (FastAPI would add its own `422`) raise `ValueError`.

### Fixed

- `/schema` builds its OpenAPI document once per endpoint, off the event loop: concurrent first requests, on any
  thread or event loop, get the same complete document instead of a 500 or an incomplete document kept for later
  requests. A failed build is not kept; the next request builds it again. `schema_for()` shares the same behaviour.
- `defaultSort()` called inside `inBackground` sends its repeated `/schema` request, issued after the first one
  fails, as a background call too.

## [0.16.8] - 2026-12-12

### Added

- `@endpoint_docs` entry key `body` (`BodyDoc`): `description` describes the operation's request body, and `name`
  renames the body schema FastAPI generates from several body, form or file parameters (`Body_<operation id>`, e.g.
  a multipart upload), with `description` as that schema's description, in the application's OpenAPI document and
  in `/schema`. `body` of an action without a request body, `name` under `'*'`, `name` on a body FastAPI does not
  generate, and `name` of a body with another schema or of another schema of the viewset raise `ValueError`.

## [0.16.7] - 2026-12-04

### Added

- `RequestOptions.tracked` (default `true`) and `tracked` on the `start` `CallEvent`: `false` marks a call the BE
  runs no work for under its key, so an `onCallActivity` listener that follows that work by the call's key leaves the
  call out. `issueCall()` takes it as a fourth argument.

### Changed

- The `/schema` request of the schema check and of `defaultSort()` is an untracked call (`tracked: false`).

## [0.16.6] - 2026-12-02

### Changed

- Both packages are published from GitHub Actions through trusted publishing. The npm package carries a provenance
  statement and the PyPI files carry PEP 740 attestations, both linking the package to this repository's workflow
  run and commit.

## [0.16.5] - 2026-11-30

### Added

- `attachCallLiveness(source)` (npm): a `CallLivenessSource` reports signs of life (`CallLiveness` `{ key, waiting? }`)
  of the work behind calls, such as the progress reports of the server-side operation a call runs. Each signal restarts
  the repeat window (`repeat.withinMs`) of the unsettled calls with that `Idempotency-Key` and the idle timeout
  (`attemptTimeoutMs`) of their current REST attempt, so a call whose action runs longer than `withinMs` and keeps
  reporting resolves with its answer. `waiting: true` holds the window until the source signals the key again or is
  detached. A muxws attempt keeps its `timeoutMs` from its start.

## [0.16.4] - 2026-11-28

### Added

- `RequestOptions.body` may be a `FormData`: the REST transport sends it as `multipart/form-data` as it is, with the
  boundary axios sets, also on a repeat.
- `RequestOptions.onUploadProgress(loaded, total)` (REST): called as the request body is sent; a repeated attempt
  reports from `0` again.
- `RequestOptions.responseType: 'blob'` (REST): the call resolves to a `FileDownload` (`blob`, `filename`,
  `contentType`, `headers`), and `request()` types it as `ViewSetCall<FileDownload>`. An error answer with a JSON body
  is decoded before the failure is classified, so `errorBodyOf(error)` reads its `ApiErrorBody` and a `502`–`504` with
  one is not repeated.
- `contentDispositionFilename(header)`: the file name of a `Content-Disposition` value, `filename*` (RFC 5987) before
  `filename`.
- The muxws transport rejects a call with a `FormData` body, `onUploadProgress` or `responseType: 'blob'` with an
  `Error` naming the option.
- `celery_viewset(..., include=, exclude=)` (also on `celery_viewset_client` and `celery_viewset_server`) chooses
  which actions of a viewset run in the Celery worker; the others run in the FastAPI process, with the same route
  table, `/schema` and URLs. An entry is an action name or a `re.Pattern` matched whole. Both parameters together, an
  entry that matches no action, and a method-level `TimeLimits` on an action that runs in the FastAPI process raise
  `ValueError` at decoration.

### Changed

- `attemptTimeoutMs` counts from the attempt's start or its last upload or download progress event, whichever is
  later: an attempt times out after `attemptTimeoutMs` without progress, so an upload whose bytes keep flowing does not
  time out. It applies to every REST call.

## [0.16.3] - 2026-11-23

### Fixed

- The TS client's FE/BE schema check treats an operation on a mixin path (root, `/{pk}`, `/bulk`, `/lookup`) whose
  `x-viewset-action` names a method other than a mixin's as a custom endpoint, matched by that method's name; it no
  longer reports such an endpoint as a missing `create` / `destroy` / … mixin.

- `stop_result_reader` stops a reader waiting in BLPOP on Python 3.10 and 3.11; there it could miss the cancel and
  keep reading, so a FastAPI shutdown never finished.

## [0.16.2] - 2026-11-20

### Fixed

- A request routed to a viewset whose client disconnects while the request is read (`ClientDisconnect`, e.g. when
  `Idempotency` reads the body for its fingerprint) ends without an answer and without an error; it no longer
  reaches the server as an unhandled exception.

## [0.16.1] - 2026-11-18

### Added

- `AdormViewSet` (`fastapi_viewsets.backends.adorm`): a viewset over an adorm model, whose records are the model
  itself (a model `adorm generate` writes) or another pydantic `schema`. Filters, the sort with its NULL placement,
  the page, the count and the cursor become SQL of adorm query sets, awaited on adorm's pool; a stage it cannot
  translate falls back to the in-memory pass. Clients sort, filter and receive field errors by a field's alias
  (`copy` for the generated `copy_`). Creates and updates answer the rows as stored; updates check `get_queryset`
  before locking their rows in key order, and save every field. Every write runs in a transaction of the call's
  session. `DoesNotExist` answers `fastapi-viewsets.not_found`; a violated unique, `NOT NULL` or foreign key
  constraint answers a field error under the model field of the column PostgreSQL reports (a unique key of several
  columns, and any other constraint, on the form); `PROTECT` and `RESTRICT` answer `fastapi-viewsets.protected` and
  `fastapi-viewsets.restricted`. `async get_session(context)` and `async get_queryset(context)` choose and scope the
  call's session; `using` and `session_name` name it; `clean_on_save` runs `full_clean()` before saving;
  `lookup_title` and `lookup_group` make `LookupMixin` choices and filter the default `LookupFilter` in SQL.
- The extra `adorm` (Python 3.11+): adorm with its `asyncpg` and `django` drivers.
- `celery_viewset` tasks carry an async implementation (`__celery_async__`) for Celery with async tasks
  (`velis74/celery`): a worker started with `--aconcurrency` runs the actions on the event loop of its async
  processes, many at a time; a soft or hard time limit and `revoke(..., terminate=True)` cancel the execution and reach
  `execute()` as `ActionInterruptedError`. Other Celery versions and pools run the actions as before.
- A worker of Celery with async tasks logs a warning, once per process and viewset class, when it executes a
  `DjangoORMViewSet` action in an async process: its queries run one at a time on one thread of the process
  (`sync_to_async(thread_sensitive=True)`), whatever `--aconcurrency` is.
- `AdormSession(atomic=False)`: the command middleware that makes an `AdormViewSet`'s session current while its
  action runs, in one `atomic()` block with `atomic` (per action: `@action_configuration({AdormSession: ...})`).
  adorm's `ObjectDoesNotExist` and `IntegrityError` raised anywhere in the action answer as the viewset's own
  operations do; a foreign key checked at the block's commit goes under the field of the row that holds the value.
- Field error codes `fastapi-viewsets.protected` and `fastapi-viewsets.restricted` (no params) in
  `FIELD_ERROR_PARAMS` and TS `FieldErrorParams`: a delete refused by a `PROTECT` or `RESTRICT` reference.
- `segment_condition(keys, position, backwards, inclusive, nulls_first, lookup)` in `fastapi_viewsets.cursor`: the
  cursor predicate as a union of per-key conditions of a backend's `Q`.
- adorm's `ValidationError` answers 422 `fastapi-viewsets.validation_failed` wherever Django's does: viewset routes,
  `install_error_handlers`, muxws, `celery_viewset` workers and `perform_bulk_destroy`.
- Demo: the music library on PostgreSQL through `AdormViewSet` at `/music-adorm` (`demo.py --adorm-db URL`,
  `--adorm-driver`), with the typed TS client; `GET /backends` says whether it is available.

### Changed

- A `celery_viewset` call publishes its task with `Celery.asend_task` when the Celery app has it (`velis74/celery`):
  with a Redis broker from the event loop, the tasks published in one iteration of the event loop in one pipeline.
  Other Celery versions publish with `send_task` in a worker thread as before.
- The task message of a `celery_viewset` call carries `argsrepr` `(...)` (`()` without arguments) and only the call's
  correlation id as `kwargsrepr`: the arguments are not rendered for the worker's log or for monitoring tools.
- The result reader waits for results with `BLPOP` and takes every result already in the list with `LPOP` and a
  count (Redis 6.2+; one `LPOP` per result on older servers) instead of polling. It holds one connection of its client
  while it waits, two seconds at a time; a `socket_timeout` of the client must be longer. `poll_interval` of
  `start_result_reader` and `result_reader_loop` is the pause after a Redis error.
- A worker pushes a result with `RPUSH` and `EXPIRE` in one round trip. In the async processes of Celery with async
  tasks it pushes from the event loop with a `redis.asyncio` client built from the connection settings of the
  `redis_client` given to `celery_viewset`, one per event loop.
- Demo: the benchmark viewsets run in uvicorn processes of their own (`--bench-processes`, `DEMO_BENCH_PROCESSES`, 2;
  ports from `DEMO_BENCH_PORT`), the load generator in several processes (`DEMO_LOADGEN_PROCESSES`, 4), and the
  benchmark's Celery workers run with `ack_emulation` off. The Benchmark tab shows the process counts and the CPU time
  of the busiest load generator process.

## [0.16.0] - 2026-11-16

### Added

- `FIELD_ERROR_PARAMS` in `fastapi_viewsets` (and `fastapi_viewsets.error_responses`): the field error codes the
  package declares, each with the names of its params.
- `ERROR_NAMESPACE_DJANGO` (`"django"`) in `fastapi_viewsets`: the namespace of Django's validation codes in field
  errors that have no field error code (`django.<code>`, with Django's params).
- `DjangoORMViewSet` updates convert a Django `ValidationError` raised by `save()` to a `RequestValidationError`. A bulk
  update reports the errors of every failing row under `<pk>.<field>`.
- `error_field(context, field, code)` on `ViewSetBase`, the base of `ImplMixin`, of every operation mixin and of
  `LookupMixin`: returns the key of each field error of the viewset's endpoints. It receives the error's key and its
  code before the package's field error codes apply (`pydantic.<type>`, `django.<code>`, a namespaced type as it is).
  The default returns the key; `''` puts the error on the form. In bulk actions the row's key stays in front.
- TS: `FieldErrorParams` (the params of each field error code), `FieldErrorCode`, `FieldErrorOf<C>`,
  `FIELD_ERROR_PARAM_NAMES`, `FIELD_ERROR_CODES`, `isFieldErrorCode(code)` and `ERROR_NAMESPACE_DJANGO`.
- `LookupFilter.ids`: primary keys of the choices to return, read from a repeated key (`ids=1&ids=5`). The default
  `filter_lookup` keeps the items matching both `q` and `ids`, comparing each id as a string with `str(item.pk)`. The
  OpenAPI of every lookup with the default filter documents `ids` as an array of integers or strings.
- TS: `lookupChoices(viewset)`, `lookupChoices(viewset, toChoice)` and `lookupChoices(lookup, toChoice)` build the
  `fetchChoices` of a `@dynamicforms/vuetify-inputs` `df-select` from a lookup: a search sends `q`, resolving the
  select's value sends `ids`. Types `LookupChoice`, `FetchLookupChoices`, `LookupChoicesParams`,
  `LookupChoicesSource`. `LookupParams` declares `ids`.
- `error_entry(status, description, *errors, as_ref=False, **named_errors)` in `fastapi_viewsets.response_classes`:
  an OpenAPI `responses` entry whose body is `ApiErrorBody`, with one example per exception built with `error_body()`;
  a positional exception's example is named after its code and summarised by its detail, a keyword exception's by its
  keyword. The body is `model: ApiErrorBody`, or with `as_ref=True` a `$ref` to `#/components/schemas/ApiErrorBody`.
- `merge_responses(*responses)` in `fastapi_viewsets.response_classes`: merges OpenAPI `responses` entries by status,
  joining descriptions, merging `examples` by name (a lone `example` becomes a named one) and `headers` by name.
- `EndpointDoc` fields `responses` and `openapi_extra`. `responses` entries are merged with `merge_responses()` into
  the endpoint's entries of the same status, the package's and the mixin's included; `openapi_extra` is merged into the
  route's (`parameters` lists concatenated, dicts merged per key, other values replaced), followed by the middleware
  parameters. `merge_openapi_extra(base, extra)` in `fastapi_viewsets.endpoint_docs` is that merge. A declared list
  other than the top-level `parameters` replaces the generated operation's: a declared `security` replaces that of
  `settings.viewsets_security_scheme`, and `security: []` documents a public endpoint.
- The `@endpoint_docs` key `'*'` (`EVERY_ACTION`): its entry documents every action of the viewset except `schema`,
  merged before the action's own entry in each class along the MRO. A name in its `parameters` that an endpoint does
  not have is skipped for that endpoint.
- `get_collation(locale=None, on_mismatch="warn")`, `Collation` and `CollationWarning` in `fastapi_viewsets.collation`.
  `get_collation()` returns the default collation. `get_collation(locale)` returns an ICU collator of the locale with
  numeric collation, through the new `icu` extra (PyICU); legacy codes such as `iw` load their canonical locale's
  collation. `on_mismatch` (`"use"`, `"warn"`, `"fallback"`) decides what a locale ICU collates with its root collation
  returns. A string ICU does not read as a locale raises `ValueError`. Without PyICU a locale returns the default
  collation.
  One instance per `(locale, on_mismatch)`; its `CollationWarning` is issued once, when it is created. A collation is
  any object with `sort_key(text)` (the `Collation` protocol).
- `collation` and `async collation_for(context, column_name)` on `ListMixin`: the collation of the strings the default
  `sort_list` and the in-memory cursor predicate compare. `collation_for` returns `collation`; override it for an order
  per column or per request. For the primary key column a string's raw value follows its key.
  `DjangoORMViewSet.collation_for` returns code point order, which its in-memory fallback uses.
- `CursorPredicate` and `make_predicate()` take an optional `sort_value(column_name, value)`.
- `ChangeEvents` option `op` (`"created"`, `"updated"` or `"deleted"`), accepted in `@action_configuration` on an
  action method or its `perform_*` method: the action publishes one `RecordsChanged` with that `op`. A custom action
  with a `pk` parameter publishes the `pk` argument, any other custom action the pk of its returned record; `destroy`
  and `bulk_destroy` publish the `pk` argument whatever the `op`. An `op` on a class or in
  `settings.default_action_configuration`, or of another value, raises `TypeError`. A custom action without a `pk`
  parameter whose return annotation is a list, tuple or set type, alone or in a union, raises `TypeError` before it
  runs; a custom action that writes several records publishes through `write_topic()`.
- `ChangeEvents.op_for(execution)`: the hook that returns the `op` an execution publishes, `None` for none.
- `settings.viewsets_tag_name`: a function that returns the OpenAPI tag of a viewset class. Its result tags the
  viewset's routes and those of its sub-viewsets, the operations of `/schema`, the tag description and the muxws
  registration. `None` (the default) uses `default_tag_name(cls)`. Read when a viewset is decorated.
- `default_tag_name(cls)` in `fastapi_viewsets.decorators`: the default OpenAPI tag of a viewset class. A
  `settings.viewsets_tag_name` function returns it for the classes it does not name.

### Changed

- **Breaking:** the default OpenAPI tag of a viewset is its class name without the `ViewSet` suffix split into words,
  with acronyms kept and the other words lowercased: `ProfileEmailViewSet` → `Profile email`, `APIKeyViewSet` →
  `API key`. It was the class name without the suffix (`ProfileEmail`). The new tag names the OpenAPI operation groups
  and their tag descriptions, the Swagger UI deep-link anchors of their operations, the tags of `/schema`
  and of the muxws registration, and the keys `apply_viewset_tags(extra=...)` matches. A custom route that passes the
  old tag in `tags=[...]` (`tags=["ProfileEmail"]`) forms a group of its own; to join its viewset's group it passes
  the new tag. Single-word names (`Item`) are unchanged.
- **Breaking:** the in-memory sort and cursor compare strings case-insensitively, with digit runs by value
  (`apple, Banana, Cesta, cesta, file2, file10`). They compared by code point. Strings compare by the code points of
  their `str.casefold()` form, so accented letters sort after `z`. Ordering in the database is unchanged.
- **Breaking:** field errors use the package's field error codes (`fastapi-viewsets.<code>`, camelCase params) for
  the pydantic types and Django codes that map to them. For example, `pydantic.string_too_short` `{min_length}` becomes
  `fastapi-viewsets.min_length` `{minLength}`. A type or choice error whose input is null becomes
  `fastapi-viewsets.required`. Other pydantic types remain `pydantic.<type>` with `ctx` as params. The
  full list is in the [migration guide](./docs/guide/migration.md#upgrading-to-v0-16-0-from-v0-15-x).
- **Breaking:** the field error code of a `PydanticCustomError` whose type has a namespace (`app.slug_taken`) is that
  type, and its params are the error's `ctx`. The code was `pydantic.custom_error` with params `{type, ctx}`. A type
  without a namespace still becomes `pydantic.custom_error`.
- The package's own error `responses` entries (`NOT_FOUND_RESPONSE`, `VIEWSET_ERROR_RESPONSES`, …) are built with
  `error_entry()`: each example's summary is the error's `detail`. Example names and bodies are unchanged.
- `@endpoint_docs` raises `ValueError` for a key of an entry outside `EndpointDoc`.
- `ChangeEvents` reads its configuration on every action, so an invalid value raises `TypeError` on read actions and
  custom actions as well as on the eight write actions.
- TS: the schema check of a ViewSet starts with the instance's first call that reaches the BE (`request()`,
  `defaultSort()`, `watch()`), once per instance, as a background call that does not delay or fail that call.
  Constructing a ViewSet sends no request and does not call a muxws `peer` function, so a ViewSet can be a module-level
  constant. When the check's `/schema` request fails with no response, or with status 401, 403, 502, 503 or 504, the
  next call starts the check again. A method that reaches the BE without `request()` starts the check with the
  protected `ensureSchemaCheck()`. A transport implements `request()` as a class method; a `request` class field gets
  no schema check. `initSchemaValidation()` does nothing and is deprecated; a transport need not call it.

### Fixed

- A Django `ValidationError` raised during a request returned 500 `unhandled_error` or `action_failed`. It now
  returns 422 `fastapi-viewsets.validation_failed`, with `field_errors` keyed by Django field name, on viewset routes,
  routes under `install_error_handlers`, muxws and `celery_viewset` actions. In `bulk_destroy` it becomes the failing
  key's `ApiErrorBody`. An idempotent repeat returns the first call's 422.
- `@endpoint_docs` `responses` replaced every response of the operation, the package's error responses and the
  mixin's 404 included; it merges with them now.
- `@endpoint_docs` `openapi_extra` or `tags` raised `TypeError` (`got multiple values for keyword argument`) when the
  viewset was routed.

## [0.15.4] - 2026-11-12

### Fixed

- A path, query or header parameter declared with its `Param` as the default (`pk: int = Path(description=...)`) is
  treated as the `Annotated` form: `route_viewset` no longer fails at import with "Path parameters cannot have default
  values" on such a `pk`, the parameter keeps its description, and `@endpoint_docs` `parameters` describes it by name.
- A model parameter annotated with `Form()` or `Body()` (`data: Annotated[Model, Form()]`) is the request body. It was
  read from the query string as a filter model; only `Query()` and `FilterParam()` make a model a query parameter now.
- `<Model>NoPK` and `<Model>Partial`, the create and partial-update bodies derived from a viewset's model, carry the
  model's docstring as their OpenAPI description.

## [0.15.3] - 2026-11-12

### Added

- `Middleware.openapi_parameters_for(viewset, action, configuration)`: the OpenAPI parameters of one operation, called by
  `route_viewset` for each operation with the middleware's `@action_configuration` value for that action (`ByAction`
  resolved). It returns `openapi_parameters`; a middleware overrides it to leave its parameters out of the operations it
  does not read, e.g. those configured `False`. A function middleware's `openapi_parameters` still applies to every
  operation.

## [0.15.2] - 2026-11-12

### Added

- `Middleware.openapi_parameters`: OpenAPI parameter objects of the request values a middleware reads itself.
  `route_viewset` adds those of `settings.viewsets_command_middleware` to every operation; `Idempotency` declares the
  optional `Idempotency-Key` header.
- `response_classes`: `BULK_NOT_FOUND_RESPONSE`, `CURSOR_ERROR_RESPONSES`, `SUBSCRIBE_ERROR_RESPONSES`,
  `POLL_ERROR_RESPONSES`.

### Changed

- The common OpenAPI error responses no longer name `unsupported_list_shape`, `event_topic_invalid` and
  `event_cursors_exceeded`: the cursor codes, by name, are on the list endpoint of a viewset serving the cursor shape,
  `event_topic_invalid` on `subscribe`, `event_cursors_exceeded` on `poll`. Each middleware or collection code names
  what answers it.
- Every mixin operation has a description and a success response description; the bulk request bodies are described.
- `PUT` and `PATCH {base}/bulk` declare the 404 `fastapi-viewsets.not_found`.
- Every query parameter of a `make_filter_model` filter model is described by its field and operator.
- `PaginatedList[T]`, `CursorPage[T]` and `ListOf[T]` carry a description in the schema; `LookupItem.pk` and
  `LookupItem.group` state their JSON types.
- The events models and the `poll` description say `null` or absent for values the client does not receive.

## [0.15.1] - 2026-11-12

### Added

- Every parameter the package declares is described in the OpenAPI document: `pk` with the `Field(description=...)`
  of the model's primary key field, else `Primary key of the record.`; `offset`, `cursor` (`OFFSET_DESCRIPTION`,
  `CURSOR_DESCRIPTION`); `limit` with the viewset's `default_page_size` and `max_page_size`.
- `@endpoint_docs` key `parameters`: descriptions of an endpoint's path, query and header parameters by their schema
  name, merged per parameter along the MRO. A name the endpoint does not have raises `ValueError`.
- `GET {base}/schema` answers the named schema `OpenAPIDocument` (`fastapi_viewsets.routing`), with a description of
  the endpoint and its response; `@endpoint_docs` documents it under the action name `schema`.
- Field descriptions on `PaginatedList`, `CursorPage`, `LookupItem`, `LookupFilter`, `SortStateColumn`, `Change`,
  `RecordsChanged` and the events viewset models.

### Fixed

- A list without a filter model no longer publishes a `fltr` query parameter of type `null`.

## [0.15.0] - 2026-11-12

### Changed

- `bulk_destroy` deletes each key independently of the others and answers 200 with one object keyed by pk:
  `null` for a deleted record, the failure's `ApiErrorBody` otherwise (`fastapi-viewsets.not_found` for a
  missing record). The answer was a list of `{pk: ...}` objects, and a missing key answered 404 for the whole
  request with the keys before it already deleted. `perform_bulk_destroy` returns `dict[K, ApiErrorBody | None]`.
- `ImplMixin.perform_bulk_destroy` has a default: `perform_destroy` for each distinct key, an `HTTPException` or
  `RequestValidationError` as that key's `ApiErrorBody`, any other exception propagated. `CollectionViewSet` and
  `DjangoORMViewSet` use it.
- `destroy` and `perform_destroy` return `dict[K, None]`, `{pk: None}`.
- `ChangeEvents` publishes a `bulk_destroy` with the deleted pks only.
- TS: `DestroyReturnData<K>` is `Record<K, null>`; `bulkDestroy()` returns `BulkDestroyReturnData<K>`,
  `Record<K, ApiErrorBody | null>`, in place of `DestroyReturnData[]`.

### Fixed

- `DjangoORMViewSet.perform_destroy` returns `{pk: None}`. It returned `{"id": pk}`: over REST the response failed
  validation with 500, and through a `celery_viewset` worker it did not encode as the declared result and answered
  500 `fastapi-viewsets.action_failed` (`reason: result`).

## [0.14.2] - 2026-10-27

### Fixed

- `PaginatedListMixin` and `CursorListMixin` return a page parameterised with the viewset's item type,
  `PaginatedList[T]` / `CursorPage[T]`, in place of `PaginatedList[Any]` / `CursorPage[Any]`. A
  `celery_viewset` worker encodes such a page as the declared result of `list_items`; a page of `Any`
  does not encode as it and the list answered 500 `fastapi-viewsets.action_failed` (`reason: result`).

## [0.14.1] - 2026-10-27

### Added

- `ViewSetResult.set_cookie(key, value, max_age=, expires=, path=, domain=, secure=, httponly=, samesite=,
  partitioned=)` and `ViewSetResult.delete_cookie(key, path=, domain=, secure=, httponly=, samesite=)`, with the
  parameters and defaults of Starlette's `Response` methods of the same name. They store a `Cookie` / `DeleteCookie`
  (`fastapi_viewsets.middleware`) in `ViewSetResult.cookies`, which the HTTP transport applies with Starlette's
  `set_cookie()` / `delete_cookie()`. Any other value in `cookies` is set as before, `str(value)` with Starlette's
  default options. An action or a command middleware sets an `HttpOnly`, `Secure`, `SameSite` session cookie with a
  `Max-Age`, and deletes it, without putting it in the body and without `modifies_response_shape`.
- `Cookie` and `DeleteCookie` cross the Celery/Redis boundary with all of their options, in a `ViewSetResult` a
  `celery_viewset` action returns and in `ViewSetResult`'s own serialization.

## [0.14.0] - 2026-10-27

### Added

- `ViewSetRouter` (`fastapi_viewsets.decorators`), an `APIRouter` a viewset declares as its
  `__router` to mount other viewsets under sub-paths of its base path:
  `__router.sub_viewset("members", MembersViewSet)` routes `MembersViewSet` at
  `{base_path}/members` as a viewset of its own, with its own endpoints, `/schema`, muxws
  registration and `__viewset_metadata__` (full `base_path`, `parent`). `sub_viewset(path, viewset,
  *, lifecycle, pk_field_name, register_muxws, register_rest, action_configuration)` takes a class
  or an instance, used as the singleton, and returns a `SubViewSet`. Sub-viewsets nest. A plain
  `APIRouter` keeps working for a viewset that mounts nothing.
- A sub-viewset is routed ahead of the parent's own routes, so `{base_path}/{pk}` never takes its
  path, over REST and muxws alike. A request to it passes the parent's checks first, with the parent
  class and the mount's path as the action name (`settings.viewsets_security_scheme`, the context
  processors and `Middleware.depends()`; configuration: the parent's class-level
  `@action_configuration` with the mount's `action_configuration` over it), then its own. The
  parent's checks are route dependencies carrying `SUB_VIEWSET_GATE_ATTRIBUTE`, so they also run in
  the events gate run of the sub-viewset's topic.
- A sub-viewset's operations are listed in the OpenAPI tag group of the viewset at the top of its
  mounts, and its class docstring registers no tag. A route without a summary of its own is
  summarised with the mount's path in front of FastAPI's default (`Members: List Items`).
- `event_scope` accepts a scope name another class declared for a class mounted under that class or
  mounting it, directly or through further sub-viewsets, and for a subclass of such a class, so a
  sub-viewset declaring its parent's scope name shares its store topics. An unrelated class still
  raises `ValueError`.
- `route_viewset` adds `parent` and `sub_viewsets` to `__viewset_metadata__`.
- TS: `watch({ fetch })` takes a function `(pks) => Promise<readonly Row[]>` (`FetchRows`), called
  once per event with the pks of the changes without a record; its rows are matched by
  `pkFieldName`, and a pk without a row is reported as deleted. `onChange` receives the rows it
  returns, so a ViewSet's events can be completed with the rows of a sub-viewset.

### Changed

- **Breaking:** the `in` and `overlaps` operators of a filter model built by `make_filter_model`
  read their values from a repeated query parameter (`?year__in=1999&year__in=2000`), the form the
  TS client sends an array in, instead of a comma-separated string. `?year__in=1999,2000` is one
  value, `"1999,2000"`, which does not validate as an integer (422); a value of a string field may
  contain a comma. The parameter is documented in the schema as an array of the field's item type.
  The model field is `list[<item type>] | None`; code that builds such a model directly passes a
  list.

### Fixed

- `celery_viewset`: an action's arguments and result cross between the FastAPI process and the
  worker as the types its annotations declare, `Annotated` metadata included, encoded and decoded
  with a pydantic `TypeAdapter` of each annotation. A `date`, `datetime`, `UUID`, `Decimal`, enum
  member, `set`, a class declaring `__get_pydantic_core_schema__` or a type annotated with its own
  validator and serializer arrives as that type; `bytes` cross as base64. An `UploadFile` argument
  (also `list[UploadFile]`) is read in the FastAPI process and arrives in the worker as an
  `UploadFile` with its filename, headers, content type, size and content. A returned `Response`,
  `JSONResponse`, `HTMLResponse`, `PlainTextResponse` or `RedirectResponse` arrives with its class,
  status code, raw headers and body; a `ViewSetResult`'s body arrives as the type of its
  `ViewSetResult[X]` annotation. A value without an annotation or annotated `Any`, a `None` and a
  `SerializableObject` cross in their JSON form, with every `SerializableObject` in it rebuilt.
- `celery_viewset`: an argument annotated with a type pydantic cannot validate, or whose value the
  annotation does not describe (a `datetime` declared `date`), fails the call with
  `ActionDispatchError` (reason `serialization`), and so does a `WebSocket` or `BackgroundTasks`
  argument. A result that does not encode by the return annotation, a `StreamingResponse`, a
  `FileResponse` and a response with a background task fail it with `ActionFailedError` (reason
  `result`). The `__cause__` is a `TypeError` naming the action, the parameter or the result, the
  declared type and the value's type, or the reason the value does not cross.
- `ListMixin.list_items` declares `list[T]` for the plain shape, the value it returns.
- `route_viewset`: an endpoint annotated to return a `Response` class has no response model and its
  response is sent as it is.
- A class routed a second time, by another `route_viewset` or another mount, serves its new routes
  with that routing's base path and singleton instead of the first routing's.
- The filter model of a list or lookup endpoint is read from the query string field by field: a
  sequence-typed field (`ids: list[int]`) is a query parameter read from a repeated key
  (`?ids=1&ids=2`), not a request body field. Every field is documented in the schema as a query
  parameter with its type, default, description and constraints, under its alias when it has one.
  A field the request does not send takes the model's default; a value that does not validate,
  against its field or a model validator, is a 422 `fastapi-viewsets.validation_failed` with the
  failure in `field_errors` under the parameter name (`ids.1`).

## [0.13.1] - 2026-10-21

### Added

- `ListMixin.default_sort`: the ordering of a list request that sends no `sort`, in the `sort`
  parameter's syntax (`"name:asc"`). Published as the `sort` parameter's default in `/schema`. An
  empty `sort=` leaves the list unordered. `route_viewset` raises `ValueError` for an empty entry, an
  unrecognised direction or a column that is neither a field nor a computed field of the response
  model (`check_declared_sort`).
- The `sort` parameter of every list endpoint has a description in the schema.
- TS: `defaultSort(): Promise<SortState>` on a ViewSet declaring `list`, `listPage` or `listCursor`
  (`ListDefaultSort`), read from the viewset's `/schema`; the ViewSet fetches `/schema` once and
  shares it with the startup schema check. `RestProxy<M>` and `MuxwsProxy<M>` carry it when `M` has a
  list action (`DefaultSortOf`, `ListAction`). `SortState` / `SortStateColumn` have the shape of
  `@dynamicforms/vue-grid`'s. `parseSort(sort)` and `formatSort(state)` convert between a
  `SortState` and the `sort` parameter.

### Fixed

- `PerLoopRedis.client()` no longer deadlocks when the garbage collector, running inside it,
  destroys the client-closing task of a loop that was closed without cancelling its tasks.

## [0.13.0] - 2026-10-21

### Added

- `LookupMixin[TLookupFilter, TLookupItem]`: the item type is a type parameter, default `LookupItem`;
  the endpoint's response model is `list[TLookupItem]`.
- Lookup pipeline, the filter stage of the list pipeline: `get_lookup(context, query)` runs
  `perform_lookup(context)`, `apply_lookup_filter(context, query, records)` and `land_lookup(query,
  records)`. The filter is `query.fltr`; an override of `apply_lookup_filter` filters in the backend
  and marks the stage applied. `perform_lookup` may return a lazy source. `to_lookup_item(raw)`
  converts rows to `TLookupItem`.
- A lookup filter model built with `make_filter_model` is applied without code.
- TS: `lookup(params?: LookupParams)` sends the lookup filter as query parameters. `restViewSet<T, L>()`
  and `muxwsViewSet<T, L>()` take the lookup item type as `L`, default `LookupItem`; `LookupMixin<L>`,
  `ActionSurface<..., L>` and `ViewSetClass<..., L>` carry it. `LookupParams` is exported.

### Changed

- `filter_lookup` receives the converted `TLookupItem` items; its default matches `q` against the
  item's `title`.
- TS: `ViewSetProxyBase.lookup` is `lookup<I = LookupItem>(params?: LookupParams): ViewSetActionCall<I[]>`; an
  override in a hand-written proxy takes that signature.

### Removed

- `setup_lookup_filter(fltr)`: override `apply_lookup_filter`, which receives the filter in `query`.

### Fixed

- TS REST transport: an array query parameter goes out as a repeated key (`ids=1&ids=2`), which
  FastAPI reads into a list, instead of axios' `ids[]=1&ids[]=2`.

## [0.12.1] - 2026-10-21

### Fixed

- TS schema check: a ViewSet whose `basePath` carries the `include_router` prefix (`/api/v1/tags`) or
  a substituted path parameter no longer reports its `{pk}` actions (`retrieve`, `update`,
  `partialUpdate`, `destroy`) as missing on the BE, and reports actual mismatches. The base is read
  from the document's own `/schema` path.
- The `/schema` document served over muxws lists `/schema` itself, as the REST one does.

## [0.12.0] - 2026-10-20

### Added

- `ERROR_NAMESPACE` (`"fastapi-viewsets"`) and `ERROR_NAMESPACE_PYDANTIC` (`"pydantic"`), exported
  from `fastapi_viewsets` and from `@dynamicforms/fastapi-viewsets`: the namespaces of the error
  codes the package's errors carry.
- One error body, `ApiErrorBody` (`fastapi_viewsets.error_responses`): `detail`, `detail_code`,
  `detail_params` and `field_errors`. The routes of a viewset answer every error with it over REST and
  muxws without a handler registered by the application; a handler the application registered for an
  exception class, a status, `HTTPException`, or `Exception` / 500 takes precedence.
- `install_error_handlers(app)`: answers the errors of the application's other routes, and Starlette's
  404 and 405, with `ApiErrorBody`.
- `error_body(error)`, `error_response(error)`, `error_status(error)` and `field_errors(errors)` in
  `fastapi_viewsets.error_responses`, and the models `ApiErrorBody` and `ApiFieldError`.
- Codes `fastapi-viewsets.validation_failed` (422, failures in `field_errors`), `fastapi-viewsets.http_error`
  (an `HTTPException` without a code, `params.status`), `fastapi-viewsets.unhandled_error` (500, raised as
  `UnhandledError`) and `fastapi-viewsets.command_invalid` (400, `CommandInvalidError`, a muxws command
  whose headers no route can be matched against).
- Every operation of a viewset documents 422, 500 and `default` with the schema `ApiErrorBody`, with
  examples (`fastapi_viewsets.response_classes.VIEWSET_ERROR_RESPONSES`).
- TS: `errorBodyOf(error)`, the `ApiErrorBody` of what a call threw, `fastapi-viewsets.no_response` or
  `fastapi-viewsets.unexpected_response` for a call the BE did not answer; `isApiErrorBody(data)`;
  `ApiFieldError`.

### Changed

- Every error code the package declares is `<namespace>.<code>` in the namespace
  `fastapi-viewsets`: `DfViewSetError.code` of the built-in errors, `CursorError.code`,
  `detail_code` of a response and of a poll's `TopicAnswer.error`, and `code` of
  `toErrorDescription()`:

  | 0.11.4 | 0.12.0 |
  | --- | --- |
  | `not_found` | `fastapi-viewsets.not_found` |
  | `read_only` | `fastapi-viewsets.read_only` |
  | `session_expired` | `fastapi-viewsets.session_expired` |
  | `not_authorized` | `fastapi-viewsets.not_authorized` |
  | `rate_limited` | `fastapi-viewsets.rate_limited` |
  | `result_timeout` | `fastapi-viewsets.result_timeout` |
  | `result_reader_stopped` | `fastapi-viewsets.result_reader_stopped` |
  | `action_dispatch_failed` | `fastapi-viewsets.action_dispatch_failed` |
  | `action_interrupted` | `fastapi-viewsets.action_interrupted` |
  | `action_failed` | `fastapi-viewsets.action_failed` |
  | `idempotency_key_invalid` | `fastapi-viewsets.idempotency_key_invalid` |
  | `idempotency_key_reused` | `fastapi-viewsets.idempotency_key_reused` |
  | `unsupported_list_shape` | `fastapi-viewsets.unsupported_list_shape` |
  | `event_topic_invalid` | `fastapi-viewsets.event_topic_invalid` |
  | `event_topic_refused` | `fastapi-viewsets.event_topic_refused` |
  | `event_scope_missing` | `fastapi-viewsets.event_scope_missing` |
  | `event_subscriptions_exceeded` | `fastapi-viewsets.event_subscriptions_exceeded` |
  | `event_cursors_exceeded` | `fastapi-viewsets.event_cursors_exceeded` |
  | `cursor_unreadable` | `fastapi-viewsets.cursor_unreadable` |
  | `cursor_missing_position` | `fastapi-viewsets.cursor_missing_position` |
  | `cursor_stale` | `fastapi-viewsets.cursor_stale` |
  | `cursor_missing_keys` | `fastapi-viewsets.cursor_missing_keys` |
  | `cursor_value_mismatch` | `fastapi-viewsets.cursor_value_mismatch` |

- Field errors carry pydantic's own `type` as `pydantic.<type>`: `string_too_short` is
  `pydantic.string_too_short`.
- The code of an application's own `DfViewSetError` is used as given.
- The JSON fields of an error in a `celery_viewset` result payload and in an idempotency record carry
  the full code, and the reader reads it as given; a record 0.11 wrote replays with its bare code.
- A request that fails validation is answered with `fastapi-viewsets.validation_failed` and its
  failures in `field_errors`, keyed by field name, each `{code: "pydantic.<type>", params, detail}`
  without pydantic's `input`, in place of FastAPI's list of errors.
- An exception without a handler is answered with a 500 `ApiErrorBody` that names no part of it, in
  place of plain-text `Internal Server Error`; it is re-raised after the response.
- muxws: a command whose headers cannot be parsed is answered with `fastapi-viewsets.command_invalid`;
  an exception before the response with `fastapi-viewsets.unhandled_error`, in place of a `null`
  payload.
- `TopicAnswer.error` of a poll is the refusal's `ApiErrorBody`; an authorizer's `HTTPException`
  without a code refuses with `fastapi-viewsets.http_error`.
- A `celery_viewset` worker pushes a `RequestValidationError` as it is, with `class`
  `"RequestValidationError"`, and the FastAPI process raises it as a `RequestValidationError`; an
  idempotency record of an exception without a handler holds the fields of `UnhandledError`.
- A field error of a type pydantic does not declare (`pydantic_core.core_schema.ErrorType`) is
  `pydantic.custom_error` with `params` `{type, ctx}`; the primary key in a create's body is
  `fastapi-viewsets.pk_assigned_by_server`.
- `NOT_FOUND_RESPONSE` documents the 404 with `ApiErrorBody`.
- TS: `ApiErrorBody` is the body above, every field required. `toErrorDescription()` and
  `toFieldErrors()` take an `ApiErrorBody`; `toFieldErrors()` reads `field_errors`. The event client
  reports a topic error with the server's body and the answer's `status`, and leaves an answer whose
  `error` is not an `ApiErrorBody` or that has no `status` unanswered. A gateway status is the
  application's answer only with an `ApiErrorBody`.

### Removed

- `df_viewset_exception_handler`; `install_error_handlers(app)` replaces it.
- `NotFoundResponse` (`fastapi_viewsets.response_classes`).
- TS: `FieldErrorEntry` and `FieldErrorsBody`.

## [0.11.4] - 2026-10-19

### Added

- `RedisEventStore.from_url(url, key_prefix="events:", *, subscribe_timeout=5.0, read_timeout=1.0,
  **options)`: a store on `PerLoopRedis(url, **options)`, one `redis.asyncio.Redis` client per event
  loop, so that one store serves the server's loop, the loops of a Celery worker's executions and
  the loops `async_to_sync()` opens. A loop's client is closed when the loop's tasks are cancelled
  at its end.
- `fastapi_viewsets.events.redis.PerLoopRedis(url, **options)`, with `DEFAULT_CLIENT_OPTIONS`
  (`socket_connect_timeout=2.0`, `socket_timeout=5.0`) under the given options.
- `RedisEventStore(..., subscribe_timeout=5.0, read_timeout=1.0)`: the seconds `start()` waits for the
  `SUBSCRIBE` confirmation and the reader waits for a message (`DEFAULT_SUBSCRIBE_TIMEOUT`,
  `DEFAULT_READ_TIMEOUT`).
- `settings.viewsets_event_listeners` (`EventListener`): functions called with every event, in
  list order, in every process whose store is started, whether or not the process holds a
  subscription of its topic, before the event's pushes. A listener that calls `drop_subscriptions`
  removes subscriptions in every process.
- Event client: `EventClientOptions.peer` may be a function that returns the peer or a promise of it
  (`EventPeerSource`). The client calls it on its first subscription; when the peer closes for good
  it polls over axios, calls the function on the ladder's next rung, registers for the new peer and
  subscribes every followed topic on it. A function that throws or rejects is called again on each
  later rung.
- `MuxwsPeerLike.isClosed`: a muxws ViewSet's peer source is called again once its peer's
  `isClosed` is true, and the event client does not adopt such a peer.

### Changed

- Requires `muxws` ≥ 0.4.3 (npm peer dependency): `Peer.isClosed`, and an `onClose` handler
  registered on a closed peer is called at once.

### Fixed

- Event client: `refresh()` of a topic whose first answer is pending refreshes the topic once that
  answer arrives, and a scoped topic whose first answer was sent with other headers than `headers()`
  returns on its arrival is refreshed. Without an open peer, a refresh polls at once also while a
  poll is in flight.

## [0.11.3] - 2026-10-19

### Removed

- `fastapi_viewsets.mux_ws.origin_allowed`. The `Origin` check of a WebSocket endpoint is muxws's
  `accept(websocket, allowed_origins=...)` (muxws ≥ 0.4.2), which takes a list of exact origins or a
  callable and answers a refused handshake with HTTP 403. It has no mode that compares the origin
  with the request's host; an endpoint lists its origins.

### Changed

- Requires `muxws` ≥ 0.4.2 (Python extra `muxws`, npm peer dependency).

## [0.11.2] - 2026-10-19

### Added

- Event scopes: `@event_scope(resolver, name=None)` on a viewset class stores and delivers its
  events under the store topic `@{name}:{key}`, the key resolved by the server from the request: on
  `subscribe` and `poll` in a gate run of the subscribing request (route dependencies, context
  processors, `depends()` and `__call__` of the middleware chain of the gate action, then the
  resolver), on a write by `ChangeEvents`, after the whole command chain (before the dispatch of
  every `celery_viewset` action, custom endpoints included, whose task carries the key; the worker,
  `write_topic()` included, does not call the resolver). One class and its subclasses on several routes (a header
  route and a path-parameter route) share the store topic of a key; a subscriber of another key
  receives nothing. New in `fastapi_viewsets.events`: `EventScope`, `ResolvedTopic`, `ScopeKey`,
  `ScopeResolver`, `GATE_RUN_SCOPE_KEY`, `SCOPE_CONTEXT_KEY`, `event_scope`, `scope_of`,
  `resolve_scope`, `resolve_topic`, `reset_event_scopes`, `scoped_topic`, `is_scoped_topic`,
  `split_scoped_topic`, `drop_subscriptions`, `write_topic` (the topic of a custom endpoint that
  publishes itself). Classes a function defines need `event_scope(name=...)` each.
- `Subscription.store_topic`, `.scope`, `.authorized_at`, `.reauthorize`; `subscribe()` takes
  `store_topic=`, `scope=` and `reauthorize=`. Delivery filters receive the client topic.
- `settings.viewsets_event_reauthorize_after` (default `300.0` seconds): a push to a subscription of
  a scoped topic runs its gate again once that long has passed. A refusal (an `HTTPException` of a
  status from 400 to 499 other than 429) removes the subscription; a 429 or 5xx keeps it.
- Wire: `SubscribeAnswer.scope`, `PollRequest.scopes`, `TopicAnswer.status` (on every error answer)
  and `TopicAnswer.scope`, the push header `:scope`. Unscoped success answers are unchanged.
- `EventScopeMissingError` (403, `event_scope_missing`): a scoped topic whose resolver answers
  `None` for the caller.
- `fastapi_viewsets.mux_ws.origin_allowed(connection, allowed_origins=None)`, the `Origin` check of
  a WebSocket endpoint before `accept()`.
- `fastapi_viewsets.routing.GATE_RUN_SCOPE_KEY`.
- `Context.action_name`, the read-only name of the action a context represents.
- FE: `WatchOptions.topic` and `ProxyBaseOptions.topic`, the client topic `watch()` subscribes;
  `EventClientOptions.headers`, the headers of the event client's calls; `EventClient.refresh(topic?)`;
  `EventMeta.scope`; the scope rules of the event client (held scope per topic, `scopes` in every
  poll, resync on a scope change); `inBackground(fn)`; `error` on the `settle` `CallEvent`.

### Fixed

- `watch()` subscribed `basePath`, which differs from the BE topic when `basePath` carries a
  Starlette `Mount` prefix or the application's `root_path`; `topic` sets it.
- The retrieves of `watch({ fetch: true })` are background calls.
- `Idempotency` stored a `Response` body as the dict `jsonable_encoder` made of its attributes and
  replayed that dict. A buffered `Response` is stored as its status, headers and body and replayed
  as a new `Response`; a `StreamingResponse` or `FileResponse` is not stored.
- A muxws proxy whose `peer` is a function called it once for its lifetime. It calls it again after
  the peer closed for good, and after the function threw or its promise rejected.
- A refused `subscribe` of a topic the socket held left the old subscription in place; it removes
  it for a status from 400 to 499 other than 429, and keeps it for a 429 or 5xx. A poll over muxws
  that refuses a topic with a status from 400 to 499 other than 429 removes the socket's subscription
  to it; a 429 or a status of 500 or above keeps it.
- `route_viewset` on a subclass of a routed class reused the parent's endpoints, which then carried
  the subclass as `__viewset_class__`; the subclass gets endpoints of its own.
- The muxws endpoint examples check `Origin` before `accept()`.
- FE: a `subscribe` that failed with 429, a status of 500 or above, or without a status was sent
  again only on the next reconnect, while the peer stayed open the topic was only polled. It is sent
  again on every rung of the ladder while the peer is open; the subscription stays, and a refusal of
  the repeated `subscribe` is reported through `onError` and `ready`.

## [0.11.1] - 2026-10-18

### Fixed

- An execution suspended at an `await` when its process exits reaches `Middleware.execute()` as
  `SystemExit` (or `KeyboardInterrupt`) from `call_next()`, as one running synchronous code does,
  instead of as `asyncio.CancelledError`. The action itself still sees `asyncio.CancelledError`.
- A process exit in a worker process no supervisor outlives (any pool but `prefork`, e.g. `solo`)
  is reported to `Middleware.on_transition()` as `interrupted` with reason `terminated`. A prefork
  pool child leaves its exit to the supervisor, as before.

## [0.11.0] - 2026-10-17

### Added

- `ActionInterruptedError` (`action_interrupted`; 504 for reason `time_limit`, 503 for `terminated`
  and `lost`): the executor ended an execution of a deferred action that had started.
- `ActionFailedError` (500, `action_failed`, reasons `error`, `result`, `executor`): a deferred
  action failed with an error that is not an `HTTPException`. `detail` names the task only.
- `ActionOutcomeUnknownError`, the base of `ResultTimeoutError` and `ResultReaderStoppedError`.
- `ActionDispatchError` takes a `reason` param: `send`, `serialization`, `unknown_task`,
  `rejected`, `revoked`, `expired`.
- `Middleware.executor_started()`, awaited in every process of a `celery_viewset` worker before it
  uses the middleware there, once on each event loop the process uses, in every pool type.
- `Middleware.on_transition(transition)` and `ActionTransition`: a deferred call that was
  dispatched, did not run, was interrupted from outside its execution, or failed in the worker's
  own machinery. The worker's supervisor reports a hard time limit, a termination, a lost process,
  a revoked or expired call, an unknown task and a rejected message to the caller at once, instead
  of after `result_timeout`.
- `TimeLimits(soft=, hard=)`, an `@action_configuration` key: the time limits `celery_viewset`
  sends with each call of the action.
- `push_result(..., task=)` names the task in the `ActionFailedError` it pushes for an error that
  is not an `HTTPException`.

### Changed

- **Breaking.** No Celery, billiard or kombu exception reaches `Middleware.execute()`, the caller
  or the application. A soft time limit reaches `execute()` as `ActionInterruptedError`, whether
  the action was running or suspended at an `await`; the caller receives the same error. In a
  `gevent` pool a hard time limit does the same and is reported to `on_transition()`. Any other
  Celery exception the action raises (`Retry`, `Ignore`, `Reject`) becomes `ActionFailedError`.
- **Breaking.** An error a deferred action raises that is not an `HTTPException` reaches the caller
  as `ActionFailedError` (500, JSON body) instead of a bare `Exception`. A `DfViewSetError` the
  worker raises reaches the caller as its own class when `fastapi_viewsets.exceptions` defines it,
  with its `code`, `params` and headers; an `HTTPException` keeps its headers.
- **Breaking.** Arguments, context or request that cannot be serialized raise
  `ActionDispatchError` (reason `serialization`) before the task is sent. A model argument that
  fails validation in the worker raises `ActionFailedError`.
- **Breaking.** A call the worker revokes, rejects or does not know ends with `ActionDispatchError`,
  so `Idempotency` deletes its record and a repeat runs the call again.
- **Breaking.** `redis_client` is required by `celery_viewset` in worker mode and by
  `celery_viewset_server`; without it they raise `ValueError`.
- **Breaking.** `celery_viewset_server` registers its tasks with `acks_late=False`,
  `reject_on_worker_lost=False` and `store_errors_even_if_ignored=False`, overriding a global
  `task_acks_late`: a call is never delivered to the worker twice.
- The result payload carries the error encoded with its class, `code`, `params` and headers, plus
  `task`; `http_status_code` and `http_detail` stay for a reader that does not decode it.
- `Idempotency` replays a recorded `DfViewSetError` as its own class when
  `fastapi_viewsets.exceptions` defines it.

### Fixed

- A result the caller cannot deserialize fails the call with `ActionFailedError` (reason `result`)
  instead of leaving it to wait for `result_timeout`.
- An exception that is not an `Exception` (a `BaseException` subclass) raised by a deferred action
  is pushed to the caller; `SystemExit` and `KeyboardInterrupt` are pushed as
  `ActionInterruptedError` (reason `terminated`) and still end the process.

## [0.10.0] - 2026-10-17

### Added

- npm: `onCallActivity(listener)` reports every call issued through a proxy as `start`, `retry` and
  `settle` events under its key; `RequestOptions.background` marks a call a busy indicator leaves
  out; `pendingCalls()` and `pendingCallCount()` list and count the calls that have not settled;
  `retryNow()` sends every waiting repeat at once. `issueCall()` takes `background` as a third
  argument.
- npm: the event client sends a check poll of every subscribed topic over the open peer once per
  `checkIntervalMs` (`DEFAULT_CHECK_INTERVAL_MS`, 60 s; `0` sends none) while the ladder is held,
  so a lost push of a topic's last event is caught without a later event of the topic.

### Changed

- **Breaking.** Events: `RedisEventStore` publishes every event on one channel, `{prefix}events`,
  which `start()` subscribes once and returns after Redis has confirmed; `deliver()` pushes an event
  to the sockets of the process that hold its topic. `EventStore.watch` and `EventStore.unwatch` are
  removed, as are `RedisEventStore.watch`, `unwatch` and `channel(topic)`; `RedisEventStore.channel`
  is the channel's name. `subscribe` no longer calls the store, and a failed or slow Redis
  `SUBSCRIBE` no longer fails a subscribe or leaves a channel subscribed. `start()` raises
  `asyncio.TimeoutError` when Redis does not confirm the SUBSCRIBE within 5 seconds.
- npm: `watch({ fetch: true })` passes the changes whose `retrieve` answers 404 to a second
  `onChange` with `op: 'deleted'`, after the event's other changes, instead of dropping them, so a
  displayed record that is gone or no longer visible to the reader is removed.
- `Idempotency` extends a running record to `viewsets_idempotency_lock_ttl` every third of the lock
  TTL while the call runs, and the `:attached` key with it. A call that runs longer than the lock TTL
  keeps its record, and a repeat attaches to it instead of running the action again; the record
  expires only once the process running the call stops extending it.

### Fixed

- Events: `poll` runs `viewsets_event_delivery_filters` on every event it answers, over REST and
  over muxws, and leaves out the events a filter refuses. Each polled event's `prev` is the rev of
  the event before it in the answer, the cursor for the first; the answer's `rev` covers the events
  left out. `Subscription.peer` is the socket a muxws poll arrived on, `None` for a poll over REST.
  `passes_filters()` runs the filters. An event a filter refused on its push is no longer delivered
  by the gap poll that the next push triggers, and a REST-only client receives the same events as a
  subscribed socket.
- npm: the event client applies a polled event whose `prev` is below the held rev and whose rev is
  above it, and moves the held rev to a poll answer's `rev` after its events, so a poll answer that
  leaves out filtered events neither resyncs the topic nor polls it again.

## [0.9.1] - 2026-10-16

### Added

- Events, `fastapi_viewsets.events` and the npm event client: the backend publishes an event to a
  topic, and every frontend following the topic receives it as a muxws push or on its next poll.
  - A viewset's topic is its routed base path; custom topics are declared with `source()`.
  - Every event is written to a store before it is pushed: `MemoryEventStore` for one process,
    `RedisEventStore` for several. Each event carries a `rev`, the `prev` it follows and an
    `event_version`; a frontend that misses events polls the short log or re-reads its state.
  - `register_events()` serves `subscribe`, `unsubscribe` and `poll`. Authorizers admit topics
    (`ViewsetTopics()` applies the viewset's own checks); delivery filters decide per socket.
  - `ChangeEvents`, a command middleware, publishes the pks of every create, update and destroy of
    a viewset, globally or per viewset, also from a Celery worker.
  - npm: `createEventClient()`, `defineEvent()`, `watch()` on every ViewSet with `applyChanges()`,
    and the polling ladder the client polls with.
  - See [Events](https://docs.velis.si/dynamicforms/fastapi-viewsets/guide/events) and
    [Events (Vue)](https://docs.velis.si/dynamicforms/fastapi-viewsets/guide/vue-events).
- `process_command(..., peer=)` puts the socket in the request scope.
- The demo's grid follows its viewset in every open tab.

### Changed

- `CollectionViewSet.pk_field_name` is the viewset's `pk_field`; the cursor list shape orders by it.
- The `muxws` floor is 0.4.1 on PyPI and npm.
- npm: the positional form of `route_rest` returns `ViewSetCalls<M>`, without `watch()`.

## [0.9.0] - 2026-10-16

### Added

- `fastapi_viewsets.middleware.idempotency.Idempotency(redis_client=None, key_prefix="idempotency:")`:
  a command middleware that answers a call repeated with the same `Idempotency-Key` (a Structured
  Field string, `draft-ietf-httpapi-idempotency-key-header-07`) with the outcome of the first call.
  A repeat of a running call attaches to it. Records live in the instance, or in Redis with
  `redis_client`. `GET` and `HEAD` outcomes are stored only when a repeat attached; an outcome that
  sets a cookie is never stored.
- `parse_idempotency_key`, `read_idempotency_key`, `request_fingerprint` and
  `IDEMPOTENCY_KEY_HEADER` in `fastapi_viewsets.middleware.idempotency`.
- `settings.viewsets_idempotency_ttl` (seconds, default 86400) and
  `settings.viewsets_idempotency_lock_ttl` (seconds, default 600).
- `IdempotencyKeyInvalidError` (400, `idempotency_key_invalid`) and `IdempotencyKeyReusedError`
  (422, `idempotency_key_reused`, param `key`).
- `Middleware.execute(execution, call_next)`: an optional onion layer around the call of the viewset
  method, below every `__call__`, run once per execution where the action executes: in the FastAPI
  process for an in-process action, in the Celery worker for a `celery_viewset` action. Default:
  passes through.
- `ActionExecution` (`viewset_class`, `viewset`, `action`, `args`, `kwargs`, `context`, `request`,
  `parent`) and `ExecutionRef` (`viewset_class`, `action`, `parent`) in `fastapi_viewsets.middleware`.
- `ActionDispatchError` (503, `action_dispatch_failed`, param `task`): a `celery_viewset` call whose
  task could not be sent. `Idempotency` does not store it; a repeat runs the call again.
- A `celery_viewset` task carries the call's context whether or not the action declares `context`,
  the call's request scope without the body, and the execution it was dispatched in (`_context`,
  `_request`, `_parent`). An action declaring `request` receives a `Request` built from the scope in
  the worker. A call made inside another action's execution carries that execution's context and
  request unless it passes a `context` of its own.
- A `celery_viewset` task interrupted by Celery (a time limit) while the action awaits is cancelled
  and run until it has unwound, so its `finally` blocks and `execute()` see the interruption.
- npm: every call through a proxy, REST and muxws, sends `Idempotency-Key`, a new UUID per call as a
  Structured Field string. `RequestOptions.key` sets it for one call.
- npm: `ViewSetCall<R>`, a `Promise<R>` with the call's `key`. `request()` returns it, and every
  method of a proxy sets `key` on its promise when it issues a request before its first `await`.
  `ViewSetActionCall<R>` (the type of a declared action, `key` optional) and `ViewSetCalls<M>`.
- npm: a call whose attempt ends without an answer is repeated with the same key and with the headers
  of its first attempt — REST: an axios error without `response`, or `502`, `503`, `504` whose body
  is not a JSON object with `detail`; muxws: `ConnectionLost`, `StreamTimeout`, `StreamRefused`, and
  `ConnectionClosed` or `ConnectionGoingAway` thrown by `open()` while the peer has not closed for
  good, after the peer has reconnected. The repeated attempt is aborted (REST) or its stream
  cancelled (muxws). Options `repeat: RepeatOptions` (`withinMs`, default 600000, `0` turns
  repeating off; `delayMs`, default 1000, doubled per repeat up to 30000) on every proxy and on
  `RequestOptions`, and `attemptTimeoutMs` (default 30000) on REST proxies.
- npm: `IDEMPOTENCY_KEY_HEADER`, `newCallKey()`, `idempotencyKeyHeader(key)` and
  `issueCall(promise, key)`.
- npm: `MuxwsStreamLike.cancel`, `MuxwsStreamLike.headers` and `MuxwsPeerLike.isOpen`,
  `onReconnect`, `onClose`, all optional.

### Removed

- **Breaking:** `set_celery_dispatch_hook` and `set_celery_kwargs_hook`. `Middleware.execute()`
  runs where the action executes, and the call's context reaches the worker for every action.

### Changed

- **Breaking:** a `celery_viewset` task carries the call's context as `_context`, no longer as the
  `context` kwarg. A worker and a FastAPI process of different versions do not understand each
  other's tasks.
- **Breaking (muxws):** `process_command` runs the request as a task of its own. When the stream
  ends before the answer (the peer cancels it or the socket is lost), the request runs to completion
  and its answer is discarded; cancelling the stream no longer cancels the request.
- **Breaking (npm):** a call that gets no answer is repeated, for up to 10 minutes by default, and a
  REST attempt times out after 30 s (`attemptTimeoutMs`); before, a REST call had no timeout of its
  own and no call was repeated. Without `Idempotency` on the backend a repeat runs the action again.
- **Breaking (npm):** `MuxwsProxyOptions.timeoutMs` bounds one attempt; an attempt that reaches it is
  repeated, up to `repeat.withinMs`, instead of rejecting the call with `StreamTimeout`.
- **Breaking:** the `muxws` extra requires `muxws>=0.4.0`, which requires `websockets>=14`.
- **Breaking (npm):** the optional peer dependency `muxws` is `^0.4.0`. A repeat over muxws carries
  the headers that the peer's open interceptors (`Peer.interceptOpen`, muxws 0.4.0) added to the
  first stream.
- **Breaking (npm):** `Idempotency-Key` is sent on every call; a cross-origin REST backend has to
  allow the header, and every call to it is preflighted.
- **Breaking (npm):** the actions of the mixin interfaces and of `ViewSetProxyBase` return
  `ViewSetActionCall<R>`, `request()` returns `ViewSetCall<R>`, and `RestProxy<M>` and
  `MuxwsProxy<M>` are `ViewSetCalls<M>`. A transport of one's own returns
  `issueCall(promise, key)` from `request()`.
- npm: `MuxwsProxyImpl.request()` opens its stream synchronously once the peer has resolved.
- npm: `ViewSetProxyBase`'s constructor binds every method of the instance's class chain as an own,
  non-enumerable property, which sets `key` on the method's promise.

## [0.8.0] - 2026-10-13

### Added

- `RateLimiter(key_prefix=...)`: the prefix of its Redis keys, default `"ratelimit:"`.
- `toErrorDescription(body)` converts a failed request's body into an `ErrorDescription`
  (`code`, `params`, `detail`, `origin: 'server'`), the shape of `ErrorDescription` in
  `@dynamicforms/vue-forms`: `detail_code` becomes `code` (`''` where the body has none),
  `detail_params` becomes `params`, and `detail` is kept.
- `toFieldErrors(body)` converts FastAPI's 422 validation body into `ErrorDescription`s keyed by
  field name (`loc` without its source element, joined with `.`), with pydantic's `type` as `code`,
  `ctx` as `params` and `msg` as `detail`.
- The `ErrorDescription`, `FieldErrorEntry` and `FieldErrorsBody` types.
- Every operation in a viewset's `/schema` (REST and muxws) carries `x-viewset-action`, the name of
  the viewset method that serves it.
- `restViewSet<T>()(pk, [])` and `muxwsViewSet<T>()(pk, [])` build a ViewSet with no standard
  action, for a BE viewset with custom endpoints only. An empty `declares` was a compile error
  (TS2507).
- `ReadOnlyCollectionError` (405, code `read_only`), raised by a write to a `CollectionViewSet`
  over an immutable container.
- The API reference has pages for `route_muxws` and `settings`, and lists the request, error-body,
  muxws, filter and Celery helpers.
- `celery_viewset` and `celery_viewset_client` take `result_timeout` (seconds, default 3600; `None`
  waits without a limit). A call whose result does not arrive in time raises `ResultTimeoutError`
  (504, `result_timeout`, params `task` and `timeout`).
- `get_process_queue_key(queue_key)`: the Redis list the calling process receives a queue key's
  results on.
- `RequestOptions.headers`: headers for a single `request()` call, sent by both transports; over
  muxws they override the proxy's `headers`.
- `ListShapeMismatchError` and the `ListShape` type.
- `ResultReaderStoppedError` (503, `result_reader_stopped`, param `queue_key`): a `celery_viewset`
  call pending when the result reader of its `queue_key` stops.

### Changed

- **Breaking (muxws):** a command goes through the application that serves the WebSocket endpoint
  (`connection.scope["app"]`, or `app=`), as an HTTP request to the same path does: its middleware,
  exception handlers (`df_viewset_exception_handler` included), router dependencies, `app.state`,
  lifespan state and `dependency_overrides` apply to both transports. The library no longer builds
  an app of its own for muxws; `get_dispatch_app` is removed. `process_command` without
  `connection` or `app` raises `ValueError`.
- **Breaking (muxws):** a command's `:path` is the path the application routes, `include_router`
  prefixes included, so a client uses one `basePath` for both transports.
- **Breaking (muxws):** each viewset endpoint is one route on the router given to `route_viewset`,
  matching only the transports it is published on (`fastapi_viewsets.routing.TransportRoute`); the
  request's transport is `scope["fastapi_viewsets.transport"]`. The router also holds the routes
  published on muxws only; those are left out of the application's OpenAPI document.
- A muxws command does not inherit the handshake's `connection`, `upgrade`, `sec-websocket-*` and
  `accept-encoding` headers, so a compression middleware leaves the reply uncompressed.
- An exception the application raises after it has started its response is logged, and over muxws
  the reply is that response (the application's own 500 handler included), as an HTTP client
  receives it.
- **Breaking:** requires Pydantic 2.11 or later.
- The body of `PATCH {pk}` and `PATCH bulk` is a partial model: every field optional, the primary
  key left out, a stated field validated by its annotation, its constraints and the model's
  `@field_validator`s. `@model_validator`s are not applied to it. `perform_update` and
  `perform_bulk_update` receive the model holding the stated fields only, so
  `data.model_dump(exclude_unset=True)` is what the request stated; on a `celery_viewset` the worker
  receives the same.
- **Breaking (Celery):** the JWT user crosses to a worker as the token and the position of its
  `JWTAuthBackend` in `settings.viewsets_auth_processors`, not the secret. The worker verifies the
  token with its own configured backend, so it needs the same `viewsets_auth_processors`.
- A filter value that will not convert (`?year__in=1999,abc`) is a 422 with `loc`
  `["query", parameter, index]`, on a `celery_viewset` as well.
- `limit` below 1 and `offset` below 0 are a 422.
- A muxws command whose `:method`, `:path` or `:query` is malformed is answered with a 400.
- `timeoutMs` of a muxws ViewSet bounds the wait for the reply headers as well as the body.
- `route_viewset` raises `ValueError` for an unknown `lifecycle`.
- **npm:** `vue` and `lodash-es` are no longer peer dependencies; the package imports neither.
- **Breaking (Django):** a relation field (`ForeignKey`, `OneToOneField`) appears in a
  `DjangoORMViewSet`'s `schema` under its name and carries the related row's key (`owner: int`). The
  backend reads, writes, filters and sorts it on the `owner_id` column. A `schema` declaring
  `owner_id` raises `TypeError` when the viewset class is defined, and `pk_field_name` for a
  one-to-one primary key is the relation's name (`artist`).

### Fixed

- `GET {base_path}/schema` over REST lists only the endpoints published on REST; it listed the
  endpoints published on muxws only as well.
- muxws commands carry the WebSocket connection's client and server address (`request.client`)
  when `process_command` is given `connection=`. Every command had the client `("muxws", 0)`, so
  `RateLimiter`'s default key counted all muxws callers of a viewset as one.
- `RateLimiter` with `redis_client` increments and sets the window's expiry in one Lua script and
  sets the expiry on any key that has none. A call interrupted between `INCR` and `EXPIRE` left a
  key that never expired, and a `window_seconds` below 1 set an expiry of 0, which deleted the
  key. The expiry is in milliseconds. Keys are prefixed with `key_prefix` (default `"ratelimit:"`).
- `RateLimiter`'s in-memory storage removes entries whose window has passed; it kept one entry for
  every identity key ever seen.

- `list()`, `listPage()` and `listCursor()` send `X-List-Shape` with the shape they return, so each
  receives its own envelope from a viewset with `list_shapes`. A reply in another shape throws
  `ListShapeMismatchError`; it was returned as the method's type with the envelope fields
  `undefined`.
- `DjangoORMViewSet` updates run in one transaction that reads each row with `SELECT ... FOR
  UPDATE`, sets the stated fields on it, validates it as `schema` (`@model_validator`s included)
  and saves it. Two concurrent updates of different fields of a row kept only the later one's
  fields, and a partial update was not checked by `@model_validator`s against the stored fields;
  an invalid row answers 422 with `loc` `["body", field]` (`["body", pk, field]` in bulk). A bulk
  update with a missing or invalid row writes none of its rows. A row `get_queryset` excludes is a
  404 for an update as for a retrieve.
- `DjangoORMViewSet` create and update write relation fields; a create writes a natural or
  relation primary key from the body and leaves out only a key the database or Django assigns.
- `celery_viewset` encodes an action's result like REST and muxws do: a dict is encoded
  recursively, and a value that is not JSON-native (`datetime`, `Decimal`, `UUID`, ...) takes the
  form FastAPI's response serialization gives it. A result such as `{"record": Item(...)}` failed
  with `TypeError: Object of type Item is not JSON serializable`. A `SerializableObject` nested in
  a dict or list, including in a `ViewSetResult` body, is reconstructed in the FastAPI process.
- `celery_viewset` with more than one FastAPI process sharing a Redis (several workers or replicas):
  each process receives its results on its own list, `{queue_key}:{host name}:{process id}`. All
  processes read one list per prefix, and a process that popped another process's result discarded
  it, leaving that request waiting indefinitely. The worker renews a result list's expiry to one
  hour on every push, so the list of an exited process is removed.
- `celery_viewset` client: a call cancelled while it awaits its result removes its pending entry,
  which stayed in the registry. `send_task` runs in a worker thread instead of blocking the event
  loop while it publishes to the broker.
- The body of a create with `pk_field_name` set is validated as the model declares it: `Field`
  constraints, aliases, `model_config` (e.g. `extra="forbid"`) and the model's validators apply, and
  the OpenAPI schema carries them. A body breaking them was accepted and passed to `perform_create`
  unvalidated. A primary key the body gives as anything but null answers 422 with
  `pk_assigned_by_server`; it was ignored. `perform_create` receives the model with its fields as
  validated, without the primary key unless the model gives it a default, and `model_fields_set`
  names the fields the body stated.
- `celery_viewset` worker: a model argument is validated as its model, reading fields by name, where
  a value failing validation was passed on unvalidated through `model_construct` with nested models
  as dicts; a model with an aliased field always took that path. A partial update stating an
  aliased field failed on the worker. A create body without its primary key is validated as on the
  FastAPI side.

- The schema check matches a custom endpoint to a ViewSet method by the BE method's name
  (`x-viewset-action`), in camelCase or as it is, where it read the first path segment: an endpoint
  under a path parameter (`POST /items/{pk}/approve`) asked for a `{pk}()` method and one with a
  hyphen (`GET /items/top-rated`) for a `top-rated()` method, and both were reported as missing. An
  operation without `x-viewset-action` is not checked.
- A route whose endpoint declares no `context` parameter builds its context for the command
  middleware chain; with `Authorization` (or any middleware reading the context) configured it
  answered 500.
- `PATCH` accepts a body that leaves fields out; it answered 422 for any field missing.
- A custom endpoint that declares `request: Request` receives the request; the call raised
  `TypeError` (`got multiple values for keyword argument 'request'`).
- `CollectionViewSet`: a partial update of a pydantic model item answered 500; a delete from a set
  never found the item; a partial update of a set's item replaced it with the request body.
- `SerializeStateSlots.deserialize_state` while nothing is stored (None) raised.
- The demo shows a failed call's server `detail` and `code` through `toErrorDescription`.

### Removed

- **Breaking (npm):** `translateApiError`, `translateStrings` and `translatableStrings`, and the
  `@dynamicforms/translatable` peer dependency. The package holds no translations; the application
  translates an error by its `code`.

## [0.7.3] - 2026-10-04

### Removed

- `@dynamicforms/vue-forms` is no longer a peer dependency of the npm package, which imports nothing
  from it.

## [0.7.2] - 2026-09-25

### Changed

- The npm package is ESM only: the UMD build is dropped. `exports["."]` points at the ES module and
  states a `types` condition first, so TypeScript with `bundler` or `node16` module resolution finds
  `dist/index.d.ts`.

### Removed

- The `./styles.css` export, which named a file the package does not ship.

## [0.7.1] - 2026-09-24

### Added

- A registered route endpoint can return a `ViewSetResult` directly instead of a plain body, to
  reach `status_code`/`headers`/`cookies` itself without writing a command middleware - a
  `perform_*` hook cannot, since it isn't itself a registered route.
- `ViewSetResult` is now generic (`ViewSetResult[T]`) - an endpoint declared `-> ViewSetResult[X]`
  documents/validates exactly like a plain `-> X`; `route_viewset`/`build_schema` unwrap it to `X`
  for the OpenAPI `response_model`.
- `ViewSetResult` is now a `SerializableObject`, so a `celery_viewset`-dispatched action that
  returns one directly survives the worker boundary the same way any other `SerializableObject`
  does.
- `fastapi_viewsets.context.serialize_value`/`deserialize_value` - the tagged-payload convention
  `serialize_context`/`deserialize_context` already use per context key, now available for a single
  `SerializableObject` value outside a context dict.
- `fastapi_viewsets.context.to_jsonable` - the shared JSON-safe conversion (Pydantic model dumped,
  list/tuple recursed into, `SerializableObject` tagged) `ViewSetResult`'s own serialization and
  `celery_viewset`'s worker/client both use, replacing three near-duplicate copies of the same
  logic. `celery_viewset_client`'s call-argument serialization now also tags a bare
  `SerializableObject` argument (not just one wrapped in a `Context`), which it previously did not.

## [0.7.0] - 2026-09-13

### Added

- `Middleware.modifies_response_shape` (also settable as a plain attribute on a function-based
  middleware) lets a command middleware declare whether it changes the shape of
  `ViewSetResult.body` - defaults to `False`.

### Fixed

- Command middleware no longer disables a route's `response_model` for the whole application just
  because *any* middleware is configured in `settings.viewsets_command_middleware`. Previously, even
  a middleware that only attaches a cookie or header (never touching `ViewSetResult.body`) caused
  every route's OpenAPI response schema to go untyped and FastAPI's own response validation to be
  skipped. `response_model` is now only disabled when a configured middleware declares
  `modifies_response_shape=True`.

## [0.6.3] - 2026-09-03

### Fixed

- `celery_viewset_client` now sends its Celery task with `ignore_result=True` explicitly.
  `celery_viewset_server` already registers every task with `ignore_result=True`, but Celery's
  `send_task()` defaults that setting to `False` per call, and a request-level value overrides the
  task's own - so every task's return value was still handed to Celery's own result backend, which
  raises a Kombu `EncodeError` for any non-JSON-safe value such as a raw Pydantic model.
- `celery_viewset_server`'s task no longer returns the endpoint's raw result to Celery once that
  result has been pushed to the Redis queue - `celery_viewset_client` never reads a task's own
  Celery retval, only that queue entry, so handing the raw value (e.g. a Pydantic model) to Celery
  a second time served no purpose and is exactly what `ignore_result=True` above should, but isn't
  guaranteed everywhere (e.g. worker task-succeeded events) to prevent Celery from trying to encode.
- `celery_viewset_server`'s kwarg reconstruction now recurses into `list[Model]` and
  `tuple[Model, ...]` (including their `Optional` form), not just a bare `Model` hint. A parameter
  typed as a list of Pydantic models previously arrived at the endpoint as a list of plain `dict`s.

## [0.6.2] - 2026-09-03

### Fixed

- `celery_viewset_client` no longer raises a Kombu `EncodeError` when an action argument is a
  `list[BaseModel]` or `dict[str, BaseModel]`. Serialization now recurses into `list`, `tuple`,
  and `dict` values so nested `BaseModel` instances are converted at any depth before being
  handed to `send_task()`.

## [0.6.1] - 2026-09-03

### Fixed

- `typecast_to_original_model` no longer raises a 500 for a body parameter annotated as
  `Model | None` (or `Optional[Model]`): the union was previously passed straight into
  `isinstance()` and `model_validate()`/`model_construct()`, none of which a union object
  supports. It is now unwrapped to its `BaseModel` member first.

## [0.6.0] - 2026-09-01

### Added

- `fastapi_viewsets.exceptions`: every `HTTPException` this package raises on its own behalf -
  `NotFoundError`, `SessionExpiredError`, `NotAuthorizedError`, `RateLimitedError`,
  `UnsupportedListShapeError`, `CursorRequestError` - now carries a stable `code` and the `params`
  its English `detail` was interpolated with, as attributes on the exception itself. `detail`
  stays a plain string, exactly as it always was - nothing changes in the response body by
  default.
- `df_viewset_exception_handler`, an opt-in exception handler for `DfViewSetError` (the common
  base every class above descends from). Registered once -
  `app.add_exception_handler(DfViewSetError, df_viewset_exception_handler)` - it adds
  `detail_code` and `detail_params` alongside `detail` in the response body, so a frontend can
  translate or switch on `detail_code` without parsing English prose out of `detail`. An
  application that does not register it sees exactly what it always has.
- The Vue client gains `translateApiError()`, which looks up `detail_code` in a
  `@dynamicforms/translatable` table of English defaults and interpolates `detail_params` into
  it - returning `detail` unchanged when `detail_code` is absent (the handler above was not
  registered, or the error is a view's own plain-string `HTTPException`) or names a code the
  table does not cover. Call `translateStrings()` (also exported) to supply translations for as
  many codes as the application has.
- A new docs page, [Error codes](https://docs.velis.si/dynamicforms/fastapi-viewsets/guide/error-codes),
  covers the design and the frontend translation recipe in full.

### Changed

- Bumps the `@dynamicforms/vue-forms` peer range to `^1.0.0` and adds `@dynamicforms/translatable`
  (`^0.1.0`) as a peer dependency.
- `NotFoundError` moves from `fastapi_viewsets.response_classes` to `fastapi_viewsets.exceptions`,
  alongside the other exception classes above.

## [0.5.7] - 2026-08-26

### Fixed

- `muxws` is no longer imported at module load time. `fastapi_viewsets.decorators` (and therefore
  the whole package) now imports cleanly without the `muxws` extra installed; code that actually
  builds a muxws response payload still requires the package and raises `ModuleNotFoundError` if
  it's missing.
- `Authorization` no longer puts a callable `@action_configuration` value into
  `context.authorization`. A callable config is a `depends()`-only gate and was never meant to
  reach `perform_*` or cross into a `celery_viewset` worker; doing so unconditionally made every
  request to a callable-gated, celery-served viewset fail with `TypeError: Object of type function
  is not JSON serializable` once `context` was serialized for the worker.

## [0.5.5] - 2026-08-24

### Changed

- `ViewSetProxyBase.pkFieldName` is now public instead of protected, so a caller holding a
  ViewSet instance without knowing its concrete class — a grid or table component asking which
  field identifies a row — can read it. A factory-built class's constructed instance type now
  includes `pkFieldName`, typed as the literal field name (e.g. `'id'`) rather than widened to
  `string`.

## [0.5.4] - 2026-08-23

### Changed

- `set_celery_dispatch_hook` now receives the call's current kwargs (a `Context`, if the action
  declares one, included), instead of taking no arguments. This lets a registered hook read what a
  context processor already put there instead of needing its own request-level plumbing.

## [0.5.3] - 2026-08-23

### Changed

- `route_rest` and `route_muxws` now fail to compile when passed a factory-built ViewSet class,
  instead of silently handing back an object missing that class's own methods. The error surfaces
  as `TS2339` on the first property or method accessed on the result, not on the `route_rest` /
  `route_muxws` call itself.
- Restating `static declares` on a subclass of a factory-built class (already a compile error)
  reports a shorter, clearer `TS2417` that stops at `declares` itself instead of drilling into
  which mixin method is missing.
- `STANDARD_FE_METHODS` in `proxy-base.ts` is now derived from a `Record<ActionName, true>`
  object literal, so an action added to (or removed from) `ActionName` without a matching update
  fails to compile instead of silently narrowing what the FE/BE schema mismatch check can report.

### Fixed

- `vite.config.ts` no longer uses `__dirname`, which `vite`'s native config loader warns is
  unsupported and slated to become the default loader in a future major version.

## [0.5.2] - 2026-08-23

### Added

- `celery_viewset_server` and `celery_viewset_client` each expose a hook slot for external
  packages to attach dispatch/execute logic without this repo depending on them.
  `set_celery_kwargs_hook` registers a `Callable[[Callable, dict], tuple[Callable, dict]]` run on
  the worker side just before `_reconstruct_kwargs`, receiving the run-callable and the raw kwargs
  and returning both, possibly changed. `set_celery_dispatch_hook` registers a
  `Callable[[], Awaitable[dict]]` awaited on the client side just before `send_task`, its returned
  dict merged into the task kwargs. Both default to `None`, leaving current behavior unchanged.

## [0.5.1] - 2026-08-22

### Changed

- `vuetify-inputs` in the demo moves to `^0.9.1` and `vue-grid` to `^0.3.1`. Dev dependencies
  `@types/node` and `eslint-config-velis` move to `^26` and `^3`.

## [0.5.0] - 2026-08-22

### Changed

- The `@dynamicforms/vue-forms` peer dependency moves to `^0.17.1`, `vue-grid` in the demo to
  `^0.3.0`, and `vuetify-inputs` to `^0.9.2`. Build, lint and the Vue test suite pass unchanged
  against the new versions.

## [0.4.0] - 2026-08-16

### Added

- **muxws transport.** A viewset registered with `route_viewset` is now also reachable over a
  [muxws](https://docs.velis.si/muxws) WebSocket alongside REST. A command is dispatched into a
  FastAPI app the library builds from the endpoints published on muxws, each carrying the same
  route kwargs `route_viewset` built for the REST router — so validation, dependencies, response
  models and `settings.viewsets_command_middleware` behave identically on both transports. That
  dispatch app is the library's own, not the application object you created: middleware installed
  on your app, exception handlers beyond the framework's defaults for `HTTPException` and
  `RequestValidationError`, `app.state` and `app.dependency_overrides` are not reached by a command
  unless you pass `app=` to `process_command`. Registration is resolved at three levels, each free
  to defer to the next: `@transports(...)` per endpoint, `register_rest`/`register_muxws` on
  `route_viewset`, and `settings.viewsets_register_muxws` (default `True`). The response status
  arrives on the first data frame a peer sends, read by awaiting `replyHeadersArrived` before
  consuming the body, so a caller does not have to read a whole streaming response before learning
  it failed. `fastapi_viewsets.mux_ws` exports `process_command`, `transports`, `register_viewset`
  and the resolvers behind the three registration levels; the registry warns when two viewset
  classes register the same `base_path`, since the later one's endpoints become unreachable.
  Requires the new `muxws` extra (`pip install "dynamicforms-fastapi-viewsets[muxws]"`, npm peer
  `muxws@^0.3.1`, needed for response headers on data frames).
- **Vue client support for muxws.** `route_muxws`, alongside `route_rest`, builds a `MuxwsProxyImpl`
  that sends the same ViewSet calls over a muxws stream — the request line as pseudo-headers, the
  body as payload, the status read off the reply headers. The transport-independent parts of the
  proxy (bulk operations, lookup, request building) are factored into a shared `ViewSetProxyBase`,
  so `RestProxyImpl` and `MuxwsProxyImpl` implement every ViewSet method identically and a proxy
  instance speaks exactly one transport. `ViewSetRequestError`, thrown on a failed call over muxws
  (there is no axios to raise anything there), mirrors `AxiosError`'s shape —
  `error.response.status`, `.data`, `.headers` — so error-handling code written against one
  transport keeps working against the other; unlike `AxiosError.response`, it is always set. A
  custom endpoint method should call the shared `this.request()` rather than `this.http`, so the
  same body works on either transport (`this.http` is unchanged on `RestProxyImpl`).
- **A lazy list pipeline.** `perform_list` may return any iterable or async iterable instead of a
  materialised list, so a source that cannot be cheaply enumerated no longer has to be built in
  memory up front. Filtering, sorting and paging are `apply_filter`/`apply_sort`/`apply_pagination`
  stages a subclass overrides and chains via `super()`; a stage that answers part of the query
  itself calls `query.mark_applied(...)`, and only what nothing marks applied still runs in memory:

  ```python
  async def apply_sort(self, context, query: ListQuery, records: ListRecords) -> ListRecords:
      if query.has_sort:
          records = self.db.order_by(*(c.column_name for c in query.sort))
          query.mark_applied("sort")
      return await super().apply_sort(context, query, records)
  ```

  `ListRecords`, `materialize()` and `take_page()` are generic in the item type
  (`ListRecords[TItem]`), so a stage's return type states what its items are instead of erasing them
  to `Any`; `perform_list` itself stays annotated bare (`ListRecords[Any]`), since what a backend
  yields is its own row type and records are `T` only once `to_record()` has run over them.
- **Three list response shapes.** A viewset declares `list_shape` (`"plain"`, `"paginated"` or
  `"cursor"`, defaulting to `settings.default_list_shape`, itself `"plain"`) and, optionally,
  `list_shapes` — the shapes a client may additionally request per call with an `X-List-Shape`
  header. `route_viewset` builds the endpoint's parameters and response model from these: query
  parameters no allowed shape uses are dropped, the header is kept only when there is a genuine
  choice, and the response narrows to a union of exactly the models the viewset can produce — one
  model, no header, when only one shape is declared. `PaginatedListMixin` and `CursorListMixin` are
  one-line shorthands for `list_shape = "paginated"` / `"cursor"`. A plain-array response is now
  `ListOf[T]`, a named `RootModel`, so its OpenAPI schema gets a real component name instead of an
  auto-generated one; the JSON payload is unchanged, still a bare array. `ListOf` also synthesizes a
  one-row OpenAPI example from the item model's schema, and a viewset declaring more than one shape
  gets one named example per shape, keyed by the `X-List-Shape` value that produces it.
- **Offset pagination.** `PaginatedListMixin` answers `{results, offset, limit, count, has_more,
  has_previous}`; pagination is opt-in per request, so an endpoint without `limit` still answers a
  plain list. Paging a lazy source reads only `limit + 1` rows regardless of source size, and
  `count` is `null` where the source cannot be counted without draining it — a backend that can
  count cheaply overrides `count_records()`.
- **Cursor pagination.** `CursorListMixin` pages by position: reaching a distant page does not
  re-read the rows in front of it, and a row inserted or deleted behind the client cannot make the
  next page repeat or skip a row. The cursor carries the full ordering-key tuple with the primary
  key appended, travels as real JSON values, and is coerced back through the response model's field
  types on read; it is fingerprinted against the ordering and the active filters, and a stale or
  mismatched cursor is a 400. The envelope exposes `next`/`previous` (the page's edges, read
  exclusively) and `first`/`last` (the same two edges, read inclusively, present whenever the page
  is non-empty) rather than anchoring outside the page, so the anchors survive concurrent inserts;
  there is no total, since producing one would require draining the source. NULL placement follows
  `ListMixin.nulls` (`"first"`, the default, or `"last"`) under an ascending sort — descending
  reverses it — and the in-memory sort, the cursor's row comparison and a backend's own SQL agree on
  the same rule, which is what keeps a cursor walk from skipping NULL rows. The cursor predicate is
  itself a filter and reaches a backend through the same compilation registry as any other one.
  `CursorListMixin`/`listCursor()` is mirrored on the Vue client.
- **Declarative filters.** A filter is data — a registered operator name plus a value — evaluated in
  memory by a single `matches()` implementation that is always available.
  `fastapi_viewsets.filters.make_filter_model(model, declaration)` builds a filter model from a
  field/operator declaration, and `@compiles(backend, filter_type)` lets a backend register its own
  translation of a given filter, keyed on `(backend, filter)`: a new operator needs no backend
  release, a new backend needs no filter changes. Built-in operators: `exact`, `iexact`, `contains`,
  `icontains`, `startswith`, `gt`, `gte`, `lt`, `lte`, `in`, `isnull`, `overlaps`. Push-down is
  all-or-nothing per filter — a backend either translates it fully into its own query or declines
  and lets the in-memory fallback run. `in` and `overlaps` take a comma-separated string rather than
  a repeated query parameter, matching `sort`'s existing convention, since FastAPI silently drops a
  list-typed field from a `Depends()`-expanded model.
- **`DjangoORMViewSet`**, a second concrete `ImplMixin` backend, in
  `fastapi_viewsets.backends.django_orm`. `perform_list` returns the queryset itself, unevaluated;
  `apply_filter` translates the
  filter model into `.filter(**criteria)` for every field that maps onto a concrete model field or
  its attribute name, and declines otherwise; sort pushes both directions down, including the
  correct `nulls_first`/`nulls_last` placement, rather than only ascending. `to_record()`, an
  overridable hook converting a Django row to the response model, runs on the final page alone for
  as long as no stage has landed the source — a declined filter or sort still runs it over whatever
  reached that stage, which can be the whole table. `pk_field_name` is derived from the model's
  primary key rather than defaulting to the literal `"id"`; a composite primary key raises
  `TypeError` naming the class and asking for `pk_field_name` to be set explicitly. Requires the
  existing `django` extra.
- **`@endpoint_docs({...})`** attaches a per-viewset summary, description, response_description,
  `deprecated` flag and tags to an individual mixin-provided endpoint (`list_items`, `create`,
  `retrieve`, …), since those endpoints' own docstrings are shared library code and otherwise
  describe every viewset identically. It must sit below `@route_viewset` on the class — decorators
  apply bottom-up — and raises `ValueError` if placed above, or if it names an action the viewset
  does not have. A viewset's own docstring, where it declares one rather than inheriting a mixin's,
  becomes the OpenAPI tag description for its endpoint group; `apply_viewset_tags(app, extra=...)`
  applies the collected descriptions to a `FastAPI` app, needed because `get_openapi()` does not read
  `app.openapi_tags` once an application has replaced `app.openapi`.
- **Vue: mixin classes carry their action names.** `CreateMixin`, `ListMixin`, `BulkViewSetMixin` and
  the rest export a `static actions: readonly string[]` naming the frontend method(s) they
  contribute, as real values rather than types, so a `ViewSet` can list them in a
  `static declares = [Mixin, ...]` array read at runtime. `restViewSet<T>()(pkFieldName,
  [Mixin, ...])` and `muxwsViewSet<T>()(...)` return a class to extend whose methods are both
  narrowed to the declared actions and actually callable — unlike `route_rest`'s narrowed type,
  which could name a method the bare-proxy object it returned did not have:

  ```ts
  import { restViewSet, CursorListMixin } from '@dynamicforms/fastapi-viewsets';

  class TrackViewSet extends restViewSet<Track>()('id', [CursorListMixin]) {}
  const tracks = new TrackViewSet({ basePath: '/tracks' });
  const first = await tracks.listCursor({ limit: 50 });
  ```

  `route_rest` and `route_muxws` remain supported unchanged. A `ViewSet` that declares nothing is not
  schema-checked and does not pay for the schema request.

### Changed

- **Breaking:** `ListMixin.setup_filter`/`setup_sort`, the pre-filter/pre-sort hooks that mutated
  instance state ahead of `perform_list`, are removed. Override `apply_filter`/`apply_sort` instead
  — both now receive the query and the records together, so nothing needs to be stashed on the
  instance beforehand.
- Vue: the internal endpoint-to-method table used by the startup schema check maps each REST
  path/method pair to the set of frontend action names that can satisfy it (`list`, `listPage` and
  `listCursor` all answer `GET {base}`, since the three list shapes are one backend endpoint) rather
  than a single fixed name.

### Fixed

- `RestProxyImpl`'s startup schema check no longer warns about a backend endpoint being "missing"
  whenever a ViewSet is built from one mixin, or none. `typeof this[action] === 'function'` is true
  for every action on every proxy regardless of what the ViewSet actually declares, so the check
  always restated the schema it had just fetched; it is now driven by the ViewSet's own `static
  declares` list. It also now checks `listPage`/`listCursor` in both directions and no longer
  misclassifies a nested path under `/{pk}` as `retrieve`.
- `route_rest`/`route_muxws` were dropping the ViewSet class parameter, so no declaration reached the
  proxy for the schema check to read; the declaration is now carried across.
- TypeVar resolution recognizes a parameterised pydantic generic. Pydantic's `M[X]` is a class, not a
  typing alias, so `get_origin` did not see it and `PaginatedList[T]` reached the OpenAPI schema
  unresolved.

### Documentation

- muxws is documented as dispatching into the library's own app rather than your application object
  — see the Added entry above for exactly what that leaves unreached, and `app=` on
  `process_command` for reaching your application anyway.
- `route_viewset`'s reference page documents `register_rest` alongside `register_muxws`;
  `ViewSetRequestError` is named on both the Python and Vue references, and its docstring no longer
  claims both transports throw it.
- NULL placement is documented as first under an ascending sort by default, not last; the Python
  reference gains `PaginatedListMixin`, `CursorListMixin`, and everything this release adds to
  `ListMixin` — the class attributes, the `offset`/`limit`/`cursor`/`X-List-Shape` parameters and the
  pipeline hooks.
- A backend-authoring guide states the contract a `@compiles` implementation follows:
  `filter_set_for`, `filters_from`, `can_compile_all`/`compile_all`, `mark_applied`/`needs`, and
  `land()` as the call that ends the lazy part.
- New guide pages: [muxws transport](https://docs.velis.si/dynamicforms/fastapi-viewsets/guide/muxws)
  and [The list pipeline](https://docs.velis.si/dynamicforms/fastapi-viewsets/guide/list-pipeline)
  (filters, offset pagination, cursor pagination).

## [0.3.6] - 2026-08-01

### Fixed

- A `BaseModel` field holding a `date` or `datetime` no longer breaks a `celery_viewset` call. Both
  the client, serializing an argument before `send_task()`, and the server, serializing a result
  before pushing it to Redis, call `model_dump(mode="json")` rather than `model_dump()`, so a
  `date`/`datetime` value becomes a JSON string instead of an object `json.dumps()` — what Kombu's
  transport uses — cannot encode.
- A positional argument to a `celery_viewset_client`-wrapped method is serialized the same way a
  keyword argument already was. Only `kwargs` were passed through the serializer; a `BaseModel` or
  `Context` passed positionally reached `send_task()` unconverted.

## [0.3.5] - 2026-07-30

### Added

- `check_result_readers()` compares every `queue_key` registered by a `celery_viewset_client`
  decorator against the ones with a running result reader and logs a warning for each mismatch.
  Call it once, right after starting readers in the FastAPI `lifespan`, so a missing reader shows up
  as a log line at startup instead of a silent hang on the first request.
  `get_registered_queue_keys()` and `get_running_queue_keys()` are exported alongside it from
  `fastapi_viewsets.decorators.celery_viewset`.
- A [Django Integration](https://docs.velis.si/dynamicforms/fastapi-viewsets/guide/django-integration)
  guide page: initializing Django in both the FastAPI and Celery worker processes,
  `autodiscover_tasks` for a `celery_viewset`-decorated class outside a conventional `tasks.py`, and
  the `sync_to_async` convention for Django ORM access from `perform_*`.

### Changed

- `start_result_reader(redis_client, queue_key)` and `stop_result_reader(queue_key=None)` take a
  `queue_key` and keep one reader task per key instead of a single global one, so an app with more
  than one `celery_viewset` prefix runs a reader for each. `stop_result_reader()` with no argument
  stops every running reader; passed a `queue_key` it stops only that one.

### Documentation

- [Combining both decorators](https://docs.velis.si/dynamicforms/fastapi-viewsets/guide/routers#combining-both-decorators)
  states the two valid ways to apply `celery_viewset` and `route_viewset` to the same viewset —
  subclassing in `main.py` versus stacking both decorators on one class — and the order stacking
  requires: `celery_viewset` inner, `route_viewset` outer. The reverse order leaves `celery_viewset`
  iterating `route_viewset`'s FastAPI-wrapped routes instead of the raw viewset methods, registering
  a bogus `schema` Celery task.

## [0.3.2] - 2026-07-13

### Changed

- **Breaking:** the context serializer's type-tagging keys are `__fpv_type__` and `__fpv_value__`,
  replacing `__type__`/`__value__`. The prefix avoids colliding with Kombu's own `__type__`/
  `__value__` convention for its JSON codec — without it, a Celery worker's `object_hook` intercepted
  a `SerializableObject` payload before it reached `deserialize_context()`.

## [0.1.0] - 2026-07-13

### Added

- Initial implementation: Python mixin classes (`CreateMixin`, `ListMixin`, `RetrieveMixin`,
  `UpdateMixin`, `DestroyMixin`, and bulk counterparts) that compose into FastAPI CRUD/bulk
  endpoints; the `route_viewset` decorator, registering a mixin-composed ViewSet on a FastAPI
  `APIRouter` in one call and building its OpenAPI schema; `CollectionViewSet`, a zero-boilerplate
  in-memory ViewSet backed by a list, set or dict; a `celery_viewset` decorator moving a ViewSet's
  execution to a Celery worker — task dispatch plus a Redis-backed result reader — with no changes
  to the ViewSet body; three instance lifecycle modes (singleton, per-request, instance-key) with
  optional `load_state`/`save_state` hooks; a Vue/TypeScript client counterpart (`route_rest` and
  `RestProxyImpl`) mirroring the mixin method names against a typed Axios client; a documentation
  site and a runnable demo app.
- `RestProxyImpl` validates its declared methods against the backend's OpenAPI schema at
  construction: it fetches `<basePath>/schema` and cross-checks the standard CRUD/bulk/lookup paths
  against the frontend method set, logging a `console.warn` for a frontend method with no matching
  backend endpoint, a backend endpoint with no frontend method, or a non-standard backend endpoint.
  This costs one extra `GET` request per instantiation; a failure fetching the schema is swallowed
  and never affects normal proxy operation.
- **Context processors.** `settings.viewsets_context_processors` is a list of async callables run on
  every request to build a per-request `Context`, injected into any ViewSet method that declares a
  `context: Context` parameter. Field access on `Context` (`context.foo` / `context["foo"]`) is
  always awaitable, whether the underlying value is a plain eager one or a `LazyObject` — resolved on
  first `await`, memoized, sync or async. A `SerializableObject`/`LazyObject` value can define
  `__serialize__`/`__deserialize__`, or for `LazyObject` a recipe it can re-resolve from, so it
  survives the JSON round trip through Celery/Redis when the action it belongs to runs via
  `celery_viewset`.
- **Command middleware.** `settings.viewsets_command_middleware` is an ordered list of
  `CommandMiddleware` — a plain async function, or a `Middleware` subclass — forming an onion-style
  chain around every ViewSet action. Each layer receives `(request, viewset, context, call_next)` and
  returns a `ViewSetResult` (`body`, `headers`, `cookies`, `status_code`); once the chain finishes,
  `headers`/`cookies` are applied to the real `Response` and `status_code` overrides the response
  status. A `Middleware` subclass may additionally implement `depends()`, bridged onto FastAPI's own
  `Depends()` so it runs — and can reject with an `HTTPException` — before the request body is
  parsed. Middleware only runs for HTTP-routed requests; a Celery worker executing an action via
  `celery_viewset` has no live `Response` and skips the chain.
- **`@action_configuration({...})`** attaches per-viewset or per-method configuration, keyed by an
  identifier (a context-processor callable or a `Middleware` (sub)class), read at request time via
  `Context.configuration_for`/`Middleware.config_from`. Configuration merges in priority order:
  `settings.default_action_configuration` → class-level `@action_configuration` → method-level
  `@action_configuration`. A value can vary by action name via `ByAction(default=..., **by_action)`,
  or itself be a `Middleware` instance, injecting an extra middleware for just that call.
- **Authentication.** `AuthBackend` is an abstract base for recognizing credentials in a request;
  `settings.viewsets_auth_processors` is tried in order, and `auth_context_processor` wires the first
  backend that claims a request into `context.user` (or `None`). Three backends ship:
  `StaticUserAuthBackend`/`StaticUserCookieAuthBackend` (a fixed token-to-user mapping, via header or
  cookie), `DjangoSessionAuthBackend` (resolves a Django session key against
  `django.contrib.auth.get_user`, requiring the new `django` extra), and `JWTAuthBackend` (verifies
  a Bearer JWT's
  signature and expiry locally, requiring the new `jwt` extra). The `Session` command middleware
  rejects a request with 401 when `context.user` is `None`; a viewset or method opts out with
  `@action_configuration({Session: False})`.
- **Authorization.** The `Authorization` command middleware evaluates a configured check — a callable
  `check(request, cls, context)` rejects with 403 in `depends()` before the action runs, or a plain
  value is exposed as `context.authorization` for a `perform_*` method to inspect and reject on its
  own once it has the fetched record.
- **Rate limiting.** The `RateLimiter` command middleware enforces a fixed-window request count per
  identity key (default `"<ViewSetClassName>:<client IP>"`, overridable via `key_func`), backed by
  an in-memory dict or a shared `redis.asyncio.Redis` client for multi-process correctness; exceeding
  the limit rejects with 429 in `depends()`. The per-viewset/method limit is set via
  `@action_configuration({RateLimiter: <n>})`.
- `settings.viewsets_security_scheme` attaches a FastAPI security scheme as an extra dependency on
  every viewset route, so Swagger/OpenAPI shows an Authorize lock icon and a testable flow; it has no
  other effect on request handling.
- New optional install extras: `django` (`django`, `asgiref`) for `DjangoSessionAuthBackend`, and
  `jwt` (`PyJWT`) for `JWTAuthBackend`.
- Packaging for publishing: a full `hatchling` build configuration in `pyproject.toml`, `__version__`
  in `fastapi_viewsets/__init__.py`, a `py.typed` marker, and a `README.md`.

### Changed

- **Breaking:** every `perform_*` method (`perform_create`, `perform_list`, `perform_retrieve`,
  `perform_update`, `perform_bulk_create`, `perform_bulk_update`, `perform_destroy`,
  `perform_bulk_destroy`) takes `context: Context` as its first parameter, ahead of the existing ones —
  `perform_retrieve(self, context: Context, pk: K) -> T`. `CollectionViewSet`'s built-in
  implementations already do; a hand-written override adds the parameter.
- **Breaking:** the npm package is renamed from `@dynamicforms/viewsets` to
  `@dynamicforms/fastapi-viewsets`, and the GitHub repository from `dynamicforms/viewsets` to
  `dynamicforms/fastapi-viewsets`; imports change accordingly — `import { route_rest } from
  '@dynamicforms/fastapi-viewsets'`.
- Response-level side effects, such as setting a cookie, are produced by the command middleware chain
  rather than a per-viewset hook: a middleware sets `ViewSetResult.headers`/`cookies`/`status_code`,
  applied to the real `Response` once the chain completes. `route_viewset` always injects a
  `response` parameter, and disables automatic `response_model` inference for every route as soon as
  any command middleware is configured globally.
- `route_viewset` attaches a middleware-bridging `Depends()` to every registered route, so a
  `Middleware.depends()` hook — session, authorization, rate-limit — runs before FastAPI parses the
  request body.

### Fixed

- `route_sort_key`, used to order registered routes, no longer raises `TypeError: '<' not supported
  between instances of 'int' and 'tuple'` for a viewset with custom action paths of different depths
  sharing a common prefix (`account/register` alongside `account/register/verify/resend`). The path
  portion of the sort key is kept as a nested tuple instead of being flattened, so it compares
  consistently regardless of path depth.

### Removed

- The unused `CeleryViewSet` class (`fastapi_viewsets.celery_viewset`) and its documentation pages.
  It was never wired into `route_viewset`, and its `perform_*` methods returned raw,
  non-JSON-serializable Celery `AsyncResult` objects directly, so it could not serve as an HTTP
  viewset. The `celery_viewset` decorator is the supported way to back a viewset with Celery.
