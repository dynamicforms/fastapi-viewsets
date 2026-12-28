# restViewSet / muxwsViewSet — API Reference

```ts
import { restViewSet, muxwsViewSet } from '@dynamicforms/fastapi-viewsets';
```

The ViewSet class factory — the FE counterpart of listing mixins in a BE viewset's bases. It hands back a class to extend:

```ts
import {
  restViewSet, ReadOnlyViewSetMixin, LookupMixin, CursorListMixin, RetrieveMixin,
} from '@dynamicforms/fastapi-viewsets';

interface Item { id: number; name: string }

class ItemApi extends restViewSet<Item>()('id', [ReadOnlyViewSetMixin, LookupMixin]) {
  async count(): Promise<number> {
    return this.request<number>('GET', '/count');
  }
}

const api = new ItemApi({ basePath: '/items' });
await api.list();
await api.count();
await api.create({ name: 'x' }); // TS2339: create was not declared
```

The mixin list is written once, as values, and does three jobs: it decides which actions the class exposes to callers,
it types them, and it is handed to the proxy so the schema check can compare it against the BE.

## Signatures

```ts
function restViewSet<T, L = LookupItem, TInput = T, TCreate = never>(): ViewSetFactory<T, L, TInput, TCreate, RestProxyOptions>;
function muxwsViewSet<T, L = LookupItem, TInput = T, TCreate = never>(): ViewSetFactory<T, L, TInput, TCreate, MuxwsProxyOptions>;

interface ViewSetFactory<T, L, TInput, TCreate, O extends ProxyBaseOptions> {
  <PK extends PkFieldName<T> & keyof T, D extends readonly ViewSetMixinClass[]>(
    pkFieldName: PK,
    declares: D,
    options?: ViewSetFactoryOptions<T, L>,
  ): ViewSetClass<T, PK, D, O, L, TInput, CreateInput<TCreate, TInput, PK>>;
  <D extends readonly ViewSetMixinClass[]>(
    declares: D,
    options?: ViewSetFactoryOptions<T, L>,
  ): ViewSetClassWithoutPk<T, D, O, L, TInput, CreateInput<TCreate, TInput, never>>;
}

interface ViewSetFactoryOptions<T, L = LookupItem> {
  record?: RecordSpec<T>;
  lookupItem?: RecordSpec<L>;
  defaultSort?: string;
}

/** `TCreate`, or `TInput` without the pk when `TCreate` is left at `never`. */
type CreateInput<TCreate, TInput, PK extends PropertyKey> = [TCreate] extends [never] ? Omit<TInput, PK> : TCreate;
```

- `L` is the item type `lookup()` answers with, the BE viewset's `TLookupItem`.
- `TInput` is the body of `update()`, `partialUpdate()` (`Partial<TInput>`) and the bulk updates; `TCreate` the body of
  `create()` and `bulkCreate()`, by default `TInput` without the pk field. A [record class](#record-classes) with
  getters needs `TInput`: `Omit<T, PK>` of a class keeps the getters as required properties.
- The third argument names the [record classes](#record-classes) of the records and the lookup items, and
  `defaultSort`: the BE list's `default_sort` as the `sort` parameter writes it (`'name:asc'`), `''` for none.
  `defaultSort()` resolves to it parsed and sends no `/schema` request; without it `defaultSort()` reads `/schema`
  ([`ListDefaultSort`](./vue-mixins#listdefaultsort)). The code generator sets it on every ViewSet with a list action.
- Without the pk field, the [ViewSet has list, lookup and create actions only](#viewset-without-a-pk-field).

Supporting types:

```ts
/** A mixin class: the runtime `actions` the schema check reads, and the type naming those actions. */
type ViewSetMixinClass = ViewSetMixinDeclaration & (abstract new (...args: any[]) => object);

/** The fields of `T` that could be a primary key: of type string or number. */
type PkFieldName<T> = Extract<{ [F in keyof T]-?: NonNullable<T[F]> extends KeyType ? F : never }[keyof T], string>;

/** The pk type of the model's pk field. */
type PkType<T, PK extends keyof T> = NonNullable<T[PK]> & KeyType;

type ViewSetClass<
  T,
  PK extends keyof T,
  D extends readonly ViewSetMixinClass[],
  O extends ProxyBaseOptions,
  L = LookupItem,
  TInput = T,
  TCreate = Omit<TInput, PK>,
> =
  // `[]` builds a ViewSet with no standard action; a list whose mixins name no action resolves to
  // its own error message, see TS2507 below.
  [D[number]] extends [never]
    ? ViewSetClassOf<T, PK, D, O, L, TInput, TCreate>
    : [ActionsOf<D[number]>] extends [never]
      ? 'declares must name at least one action: pass the mixin classes themselves, unannotated'
      : ViewSetClassOf<T, PK, D, O, L, TInput, TCreate>;

type ViewSetClassOf<T, PK, D, O, L, TInput, TCreate> = {
  new (options: Omit<O, 'pkFieldName' | 'declares' | 'record' | 'lookupItem' | 'defaultSort'>): ViewSetInternals &
    ActionSurface<PkType<T, PK>, T, PK, ActionsOf<D[number]>, L, TInput, TCreate> &
    ViewSetWatch<T, PkType<T, PK>> & { readonly pkFieldName: PK };
  readonly declares: FactoryDeclares<D>;
};

/** The factory's `declares`, branded so a subclass restating it fails on one line (TS2417). */
type FactoryDeclares<D extends readonly ViewSetMixinClass[]> = { readonly [FACTORY_BUILT]: D };
```

## Record classes

A record class gives the records a ViewSet answers getters and methods. It has no constructor and no own fields: a
decoded record gets its prototype (`Object.setPrototypeOf`), without a copy, so `JSON.stringify` and the record's own
keys stay as decoded, `instanceof` holds, and a Vue `ref` or `reactive` keeps the instance.

```ts
import { materialize, registerRecordPlan, restViewSet, ViewSetMixin, type LookupItem } from '@dynamicforms/fastapi-viewsets';

class EmailRecord {
  declare id: number;
  declare email: string;
  declare primary: boolean;
}
class Email extends EmailRecord {
  get isPrimary(): boolean {
    return this.primary;
  }
}
interface EmailInput { id: number; email: string; primary: boolean }

class EmailApi extends restViewSet<Email, LookupItem, EmailInput>()('id', [ViewSetMixin], { record: Email }) {
  resend(pk: number) {
    return this.request<Email>('POST', `/${encodeURIComponent(String(pk))}/resend`, { record: Email });
  }
}
```

- Fields are `declare`d: under `useDefineForClassFields` a field written `email!: string` would never be assigned, and
  a class field initialiser does not run. `#private` members throw through a Vue proxy (`TypeError`).
- `record` and `lookupItem` materialize the answers of `list()`, `listPage()` and `listCursor()` (`results`),
  `retrieve()`, `create()`, `bulkCreate()`, `update()`, `partialUpdate()`, `bulkUpdate()`, `bulkPartialUpdate()`,
  `lookup()` and `lookupPage()` (`items`), on either transport. `watch()` with `fetch: true` reads through `retrieve()`,
  a `FetchRows` function through the ViewSet it calls.
- A custom endpoint passes `record` in its `RequestOptions`; a `request()` without it answers plain objects.
  `responseType: 'blob'` takes no `record`.
- `null`, `undefined` and primitives are left as they are; an array is materialized element by element.
- `RecordSpec<T>` is a class (its prototype is set) or a function `(raw) => T` (called per object, its result replaces
  the object). A class is a function declared with `class`, one with a registered plan, or one whose prototype has
  members besides `constructor` or inherits from another class (a `Proxy` of a class, an ES5 constructor with
  prototype methods); a wrapped class without members of its own is called as a function.
- `materialize(data, plan)` does the same for data from another source (a cache, a copy). A copy made with `{ ...row }`,
  `structuredClone()` or a JSON round trip loses the prototype.

### Nested records

`registerRecordPlan(cls, fields)` names the nested fields of a class; a function as `fields` is called on the first
materialization, so the plan may name classes declared after it. A subclass without its own plan uses its nearest
ancestor's.

```ts
type MaterializePlan =
  | RecordSpec                                               // the value is that record
  | { readonly values: MaterializePlan }                     // a map (additionalProperties): each value
  | { readonly discriminator: string; readonly mapping: Readonly<Record<string, MaterializePlan>> }   // a union
  | { readonly fields: RecordFieldPlans };                   // an object without a class: its listed fields

registerRecordPlan(Account, () => ({
  emails: Email,                                   // Email[]: an array is materialized element by element
  phones: { values: Phone },                       // Record<string, Phone>
  contact: { discriminator: 'kind', mapping: { email: Email, phone: Phone } },
}));
```

A union member with a discriminator value `mapping` does not name is left as decoded. One decoded object materialized
by two plans keeps the class of the last one.

### BodyOf

```ts
type BodyOf<R, Required extends keyof R = never, Omitted extends keyof R = never> =
  Partial<Omit<R, Required | Omitted>> & Pick<R, Exclude<Required, Omitted>>;
```

The fields of the record type `R` as a request body sends them: the keys `Required` as `R` declares them, every other
key optional, the keys `Omitted` left out; the fields keep the documentation of `R`. The code generator declares the
`XBody`, `XNoPK`, `XPartial` and `XInput` types with it ([Derived types](../guide/code-generation#derived-types)).
`R` is a type with fields only: on a class with getters or methods they become optional keys of the body.

## ViewSet without a pk field

```ts
class BalanceApi extends restViewSet<Balance>()([ListMixin], { record: Balance }) {}
```

Without the pk field the class declares the mixins whose actions need no pk (`PkLessAction`: `ListMixin`,
`PaginatedListMixin`, `CursorListMixin`, `LookupMixin`, `CreateMixin`, `BulkOnlyCreateMixin`) and custom endpoints
only; `create()` takes `TCreate`, default `TInput`. Any other mixin resolves to
`'a ViewSet without a pk field declares list, lookup and create actions only: pass the pk field name first'` (TS2507).
It has no `pkFieldName` and no `watch()`; `watch()` called anyway throws.

## Why the call is curried

The empty `()` in `restViewSet<Item>()('id', [...])` is required. TypeScript has no partial type-argument inference: in
a single call, the model cannot be given explicitly while the pk field and the mixin list are inferred from arguments.
Naming only `T` on a three-parameter signature is `TS2558: Expected 3 type arguments, but got 1`. Two calls is the only
way to have both.

## Parameters

| Parameter | Type | Description |
| --- | --- | --- |
| `T` (type argument) | — | The record model, e.g. `Item`. Explicit, on the first call. |
| `pkFieldName` | `PkFieldName<T> & keyof T` | Name of the PK field on the model, e.g. `'id'`. An argument, not a type argument: it is checked against the model's fields, and the pk *type* is read off `T[PK]`. |
| `declares` | `readonly ViewSetMixinClass[]` | The mixin classes themselves, as values. |

`retrieve`, `update`, `destroy` and the bulk actions take a pk of the type the model gives it — with
`Item['id']: number`, `api.retrieve('1')` is
`TS2345: Argument of type 'string' is not assignable to parameter of type 'number'`.

## Constructor options

The returned class binds `pkFieldName`, `declares`, `record`, `lookupItem` and `defaultSort` itself, so its constructor
takes what is left:

```ts
// restViewSet
interface Options {
  basePath: string;
  validateSchema?: boolean;
  repeat?: RepeatOptions;
  events?: EventClient;
  topic?: string;
  axiosInstance?: AxiosInstance;
  attemptTimeoutMs?: number;
}

// muxwsViewSet
interface Options {
  basePath: string;
  validateSchema?: boolean;
  repeat?: RepeatOptions;
  events?: EventClient;
  topic?: string;
  peer: MuxwsPeerSource;
  timeoutMs?: number;
  headers?: Record<string, string>;
}
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `basePath` | `string` | — | Base path to the resource, e.g. `'/items'`. A trailing slash is stripped. |
| `validateSchema` | `boolean` | [`setViewSetDefaults`](#setviewsetdefaults), else `true` | Set `false` to skip the schema check on the first request (it is advisory and costs one request). |
| `repeat` | [`RepeatOptions`](./idempotency#repeatoptions) | `{ withinMs: 600000, delayMs: 1000 }` | When a call whose attempt ended without an answer is repeated; see [Idempotent Calls](../guide/idempotency#repeats). |
| `events` | `EventClient` | — | The event client [`watch()`](./vue-mixins#watch) subscribes on. Without it, a muxws ViewSet uses the client registered for its peer and a REST ViewSet throws from `watch()`. |
| `topic` | `string` | `basePath` percent-decoded | The client topic `watch()` subscribes: the BE path relative to the application's `root_path`, without a Starlette `Mount` prefix. |
| `axiosInstance` | `AxiosInstance` | global `axios` | REST only. |
| `attemptTimeoutMs` | `number` | `30000` | REST only. Timeout of one attempt without progress, counted from its start or its last upload or download progress event; `0` for none. |
| `peer` | `MuxwsPeerSource` | — | muxws only. A `Peer`, or a function returning one or a promise of one; the function is called again after its peer closed for good, and after it threw or rejected (see [route_muxws](./route-muxws#muxwsproxyoptions)). |
| `timeoutMs` | `number` | — | muxws only. Per-attempt timeout, covering the wait for the reply headers and for the body; muxws resets the stream with `TIMEOUT` when it expires and the call is repeated, or rejects with its `StreamTimeout` when it is not. |
| `headers` | `Record<string, string>` | `{}` | muxws only. Headers added to every request; a call's `RequestOptions.headers` override them. |

## watch()

Every class the factory builds with a pk field has `watch(options)`, whatever `declares` holds, typed as
`ViewSetWatch<T, PkType<T, PK>>`: `onChange` receives `RecordsChanged<T, PkType<T, PK>>`. It
subscribes `basePath` to `records_changed` on the `events` client of the options; without one, a
`muxwsViewSet` class uses the client registered for its peer, and a `restViewSet` class throws. With
`fetch: true` it calls `retrieve(pk)` of the proxy underneath, whether or not `declares` names
`RetrieveMixin`. See [`watch()`](./vue-mixins#watch).

## Inside the class body

A ViewSet's own methods reach `this.request()` and `this.basePath`, inherited from `ViewSetInternals`:

```ts
protected readonly basePath: string;
protected request(method: HttpMethod, path: string, options: BlobRequestOptions): ViewSetCall<FileDownload>;
protected request<R>(method: HttpMethod, path: string, options?: RequestOptions): ViewSetCall<R>;
```

`path` is relative to `basePath` — `''` for the collection, `/1` for a record — and is sent as given: the caller
percent-encodes each value it puts in the path (`` `/${encodeURIComponent(String(pk))}/resend` ``). With
`responseType: 'blob'` the call resolves to a [`FileDownload`](./vue-mixins#filedownload). Writing a custom endpoint against
`request()` rather than against a transport is what lets the same method body serve a REST and a muxws ViewSet.

Both members are `protected`, so a caller cannot touch them: `api.basePath` outside the class is
`TS2445: Property 'basePath' is protected and only accessible within class 'ViewSetInternals' and its subclasses`.

`this.http` is **not** available on a factory-built class — the factory types its result as `ViewSetInternals` plus the
declared actions, and the axios instance is not part of that. A method that needs axios directly extends `RestProxyImpl`
instead:

```ts
import { RestProxyImpl } from '@dynamicforms/fastapi-viewsets';

class DirectAxios extends RestProxyImpl<number, Item, 'id'> {
  async ping(): Promise<void> {
    await this.http.get('/ping');
  }
}
```

## Overriding a declared action

A declared action can be overridden with a method, `super` included:

```ts
class Cached extends restViewSet<Item>()('id', [ReadOnlyViewSetMixin]) {
  override async list(): Promise<Item[]> {
    return super.list();
  }
}
```

## Narrowing a ViewSet

A factory-built class pins `declares` to the exact tuple it was given, so restating it on a subclass does not compile:

```ts
class Narrowed extends ItemApi {
  static declares = [CursorListMixin];   // TS2417
}
```

To point a ViewSet at a smaller BE viewset, call the factory again with the smaller list:

```ts
class ItemDbApi extends restViewSet<Item>()('id', [CursorListMixin, RetrieveMixin]) {}
```

## Compile errors

| Code | Situation | Meaning |
| --- | --- | --- |
| `TS2339` | `api.create(...)` on a ViewSet that did not declare `create` | *Property 'create' does not exist on type 'ItemApi'.* The action is not in the declaration, so it is not on the type — caught at compile time rather than as a 404 at runtime. |
| `TS2339` | `this.http` in a factory-built class body | *Property 'http' does not exist on type 'ItemApi'.* Extend `RestProxyImpl` for direct axios access. |
| `TS2345` | `restViewSet<Item>()('nope', [...])` | *Argument of type '"nope"' is not assignable to parameter of type '"name" \| "id"'.* The pk field must exist on the model and be a `string` or `number` field — a `string[]` field is rejected the same way. |
| `TS2353` | `new ItemApi({ basePath: '/items', pkFieldName: 'id' })` | *'pkFieldName' does not exist in type ….* The factory binds `pkFieldName`, `declares`, `record`, `lookupItem` and `defaultSort`; passing them to the constructor is an error. |
| `TS2417` | `static declares = [...]` on a subclass of a factory-built class | *Class static side incorrectly extends base class static side.* `declares` is pinned to the tuple the factory was given. Call the factory again with the smaller list instead of restating it. |
| `TS2507` | `declares` is an array annotated `ViewSetMixinClass[]`, which erases which mixins are in it | *Type `'declares must name at least one action: pass the mixin classes themselves, unannotated'` is not a constructor function type.* The message is the return type: a ViewSet with no actions would otherwise be built without complaint. An empty literal, `[]`, is accepted: it builds a ViewSet with custom endpoints only. |
| `TS2558` | `restViewSet<Item, 'id', [...]>(...)` | *Expected 1 type arguments, but got 3.* The call is curried; see [above](#why-the-call-is-curried). |

## Schema check

Unless `validateSchema: false`, the first call of a ViewSet instance that reaches the BE starts the check: the ViewSet
fetches `GET {basePath}/schema` over its own transport, as a background, untracked (`tracked: false`) call after that
first call, and compares the
declaration against it, `console.warn`-ing any disagreement: an action declared that the BE does not serve,
an endpoint served that the ViewSet declares no action for, and a custom BE endpoint the ViewSet has no method for — the
BE method's name (`x-viewset-action`) in camelCase, or the name itself; an operation with `x-viewset-method` needs a
method of exactly that name. When `defaultSort()` is the first call, the check
uses the `/schema` request `defaultSort()` sends, which is repeated as any other call is and is a background call only
when `defaultSort()` is called inside `inBackground`. The check is
advisory — failures to fetch or parse are ignored. It does not delay or fail the call that started it. It runs once per
instance; when its `/schema` request fails with no response, or with status 401, 403, 502, 503 or 504, the next call
starts it again. Constructing a ViewSet sends no request, so a ViewSet can be a module-level constant.

### setViewSetDefaults

```ts
function setViewSetDefaults(defaults: Partial<ViewSetDefaults>): ViewSetDefaults;

interface ViewSetDefaults {
  validateSchema: boolean; // default true
}
```

Sets application-wide defaults of the constructor options, for every ViewSet: factory-built, generated by
[code generation](../guide/code-generation) and `route_rest` / `route_muxws` ones. An option given to a constructor
overrides its default; a key given as `undefined` keeps its default. An instance reads the default at its first request,
so ViewSets constructed as module-level constants before the call use it too. Returns the previous defaults.

Call it once at startup with the bundler's development flag, so the check runs in development and not in production
(Vite: `import.meta.env.DEV`; other bundlers: their flag, e.g. `process.env.NODE_ENV !== 'production'`):

```ts
import { setViewSetDefaults } from '@dynamicforms/fastapi-viewsets';

setViewSetDefaults({ validateSchema: import.meta.env.DEV });
```

## Relation to route_rest / route_muxws

[`route_rest`](/api/route-rest) and `route_muxws` are the other form. They return a bare `RestProxyImpl` /
`MuxwsProxyImpl` cast to the mixin interface `M`, so the object is not the consumer's own class: a custom endpoint named
in `M` type-checks and is `undefined` when called. A factory-built ViewSet is the consumer's class, so its own methods
exist.

Passing a factory-built class to either fails to compile rather than silently building an object missing that class's
own methods: the overload that matches a factory-built class returns a self-describing string type instead of a usable
proxy, so the error surfaces as `TS2339` on the first property or method accessed on the result
(`Property 'list' does not exist on type '"route_rest cannot take a factory-built class - extend it directly instead"'`),
not on the `route_rest`/`route_muxws` call itself.
