/**
 * The ViewSet class factory — FE counterpart of listing mixins in a BE viewset's bases:
 *
 *   class ItemApi extends restViewSet<Item>()('id', [ReadOnlyViewSetMixin, LookupMixin]) { ... }
 *
 * The mixin list selects and types the exposed actions and feeds the schema check; calling
 * an undeclared action is a compile error. Unlike `route_rest`, the object is the consumer's own
 * class, so its custom methods exist.
 *
 * Generics: `T` the record, `L` the lookup item, `TInput` the body of `update()`, `TCreate` the body of `create()`
 * (default `TInput` without the pk). A third argument `{ record, lookupItem }` names the record classes (record.ts).
 * Without a pk field (`restViewSet<T>()([ListMixin])`) the ViewSet has the actions that need no pk (`PkLessAction`) and
 * custom endpoints.
 */

import type { ViewSetWatch } from './events/changes';
import type { ActionName, ActionSurface, DefaultSortOf, KeyType, ListAction, LookupItem } from './mixins';
import { MuxwsProxyImpl, type MuxwsProxyOptions } from './muxws-proxy';
import { FACTORY_BUILT, type ProxyBaseOptions, ViewSetInternals, type ViewSetMixinDeclaration } from './proxy-base';
import type { RecordSpec } from './record';
import { RestProxyImpl, type RestProxyOptions } from './rest-proxy';

/** A mixin class: the runtime `actions` the schema check reads, and the type naming those actions. */
export type ViewSetMixinClass = ViewSetMixinDeclaration & (abstract new (...args: any[]) => object);

/**
 * The actions a mixin class names, read off its instance type (an `as const` actions tuple would
 * break inheritance between mixins, TS2417). `D` is naked so that a union of mixins distributes.
 */
type ActionsOf<D> = D extends abstract new (...args: any[]) => infer I ? Extract<keyof I, ActionName> : never;

/** Whether field `F` of `T` is readonly: a getter of a record class is. */
type IsReadonly<T, F extends keyof T> =
  (<V>() => V extends Pick<T, F> ? 1 : 2) extends <V>() => V extends { -readonly [Q in keyof Pick<T, F>]: T[Q] } ? 1 : 2
    ? false
    : true;

/** The writable fields of `T` that could be a primary key; getters of a record class are left out. */
export type PkFieldName<T> = Extract<
  {
    [F in keyof T]-?: NonNullable<T[F]> extends KeyType ? (IsReadonly<T, F> extends true ? never : F) : never;
  }[keyof T],
  string
>;

/** The factory's third argument: the record classes (or functions) of the ViewSet's records and lookup items. */
export interface ViewSetFactoryOptions<T, L = LookupItem> {
  record?: RecordSpec<T>;
  lookupItem?: RecordSpec<L>;
}

/** The `create()` body: `TCreate`, or `TInput` without the pk when `TCreate` is left at its default `never`. */
export type CreateInput<TCreate, TInput, PK extends PropertyKey> = [TCreate] extends [never]
  ? Omit<TInput, PK>
  : TCreate;

/** Options a factory-built class's constructor takes: the factory fixes the rest. */
type ConstructorOptions<O> = Omit<O, 'pkFieldName' | 'declares' | 'record' | 'lookupItem'>;

type PkType<T, PK extends keyof T> = NonNullable<T[PK]> & KeyType;

/**
 * Brands a factory-built class's `declares`, so a subclass restating it fails with one short "missing
 * property" error. A wrapper record rather than `D & {brand}`, which would make TypeScript recurse
 * into the array. Type-only: at runtime `static declares` is a plain array.
 */
type FactoryDeclares<D extends readonly ViewSetMixinClass[]> = { readonly [FACTORY_BUILT]: D };

/**
 * What the factory hands back: a class to extend. `[]` builds a ViewSet with custom endpoints only.
 * A list annotated `ViewSetMixinClass[]` names no action; this type then resolves to a string stating
 * the fix, which TS2507 prints. `pkFieldName`, `watch()` and, with a list action, `defaultSort()` are
 * added on top of the narrow `ViewSetInternals`.
 */
export type ViewSetClass<
  T,
  PK extends keyof T,
  D extends readonly ViewSetMixinClass[],
  O extends ProxyBaseOptions,
  L = LookupItem,
  TInput = T,
  TCreate = Omit<TInput, PK>,
> = [D[number]] extends [never]
  ? ViewSetClassOf<T, PK, D, O, L, TInput, TCreate>
  : [ActionsOf<D[number]>] extends [never]
    ? 'declares must name at least one action: pass the mixin classes themselves, unannotated'
    : ViewSetClassOf<T, PK, D, O, L, TInput, TCreate>;

type ViewSetClassOf<
  T,
  PK extends keyof T,
  D extends readonly ViewSetMixinClass[],
  O extends ProxyBaseOptions,
  L,
  TInput,
  TCreate,
> = {
  new (
    options: ConstructorOptions<O>,
  ): ViewSetInternals &
    ActionSurface<PkType<T, PK>, T, PK, ActionsOf<D[number]>, L, TInput, TCreate> &
    DefaultSortOf<ActionsOf<D[number]>> &
    ViewSetWatch<T, PkType<T, PK>> & { readonly pkFieldName: PK };
  readonly declares: FactoryDeclares<D>;
};

/** The actions a ViewSet without a pk field may declare: lists, lookups and creates. */
export type PkLessAction = ListAction | 'lookup' | 'lookupPage' | 'create' | 'bulkCreate';

/**
 * What the factory hands back for a ViewSet without a pk field: `PkLessAction`s and custom endpoints, no `watch()`.
 * Any other action resolves to a string stating the fix, which TS2507 prints. `create()` takes `TCreate`, default
 * `TInput`.
 */
export type ViewSetClassWithoutPk<
  T,
  D extends readonly ViewSetMixinClass[],
  O extends ProxyBaseOptions,
  L = LookupItem,
  TInput = T,
  TCreate = TInput,
> = [D[number]] extends [never]
  ? ViewSetClassWithoutPkOf<T, D, O, L, TInput, TCreate>
  : [ActionsOf<D[number]>] extends [never]
    ? 'declares must name at least one action: pass the mixin classes themselves, unannotated'
    : [Exclude<ActionsOf<D[number]>, PkLessAction>] extends [never]
      ? ViewSetClassWithoutPkOf<T, D, O, L, TInput, TCreate>
      : 'a ViewSet without a pk field declares list, lookup and create actions only: pass the pk field name first';

type ViewSetClassWithoutPkOf<
  T,
  D extends readonly ViewSetMixinClass[],
  O extends ProxyBaseOptions,
  L,
  TInput,
  TCreate,
> = {
  new (
    options: ConstructorOptions<O>,
  ): ViewSetInternals &
    ActionSurface<KeyType, T, never, ActionsOf<D[number]>, L, TInput, TCreate> &
    DefaultSortOf<ActionsOf<D[number]>>;
  readonly declares: FactoryDeclares<D>;
};

/** The function `restViewSet<T, ...>()` and `muxwsViewSet<T, ...>()` return: with or without a pk field. */
export interface ViewSetFactory<T, L, TInput, TCreate, O extends ProxyBaseOptions> {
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

/** `any` options, as the transports' options differ; the calling factory's return type restores the real type. */
type TransportClass = new (options: any) => any;

/**
 * A subclass of `Impl` with `pkFieldName`, the record classes and `declares` as its `static declares`, named
 * `ViewSet` for stack traces and devtools. `pkFieldName` is `''` for a ViewSet without a pk field.
 */
function bindViewSet(
  Impl: TransportClass,
  pkFieldName: string,
  declares: readonly ViewSetMixinDeclaration[],
  records: ViewSetFactoryOptions<unknown, unknown> = {},
): TransportClass {
  return class ViewSet extends Impl {
    static declares = declares;

    constructor(options: ProxyBaseOptions) {
      // Passed in the options, not assigned after super(): useDefineForClassFields would clobber the
      // base constructor's value. `declares: undefined` makes the check read the static above.
      super({ ...options, pkFieldName, declares: undefined, record: records.record, lookupItem: records.lookupItem });
    }
  };
}

/** The factory over `Impl`, taking `(pk, declares, options?)` or `(declares, options?)`. */
function viewSetFactory(Impl: TransportClass) {
  return (
    first: string | readonly ViewSetMixinClass[],
    second?: readonly ViewSetMixinClass[] | ViewSetFactoryOptions<unknown, unknown>,
    third?: ViewSetFactoryOptions<unknown, unknown>,
  ): TransportClass =>
    typeof first === 'string'
      ? bindViewSet(Impl, first, second as readonly ViewSetMixinClass[], third)
      : bindViewSet(Impl, '', first, second as ViewSetFactoryOptions<unknown, unknown> | undefined);
}

/**
 * A REST ViewSet base class. Curried because TypeScript cannot infer the pk field and mixin list
 * while `T` is given explicitly (TS2558). `L` is the `lookup()` item type, default `LookupItem`;
 * `TInput` and `TCreate` are the write bodies (see the module comment).
 */
export function restViewSet<T, L = LookupItem, TInput = T, TCreate = never>(): ViewSetFactory<
  T,
  L,
  TInput,
  TCreate,
  RestProxyOptions
> {
  return viewSetFactory(RestProxyImpl) as unknown as ViewSetFactory<T, L, TInput, TCreate, RestProxyOptions>;
}

/** A muxws ViewSet base class. See `restViewSet` for why the call is curried and what the generics are. */
export function muxwsViewSet<T, L = LookupItem, TInput = T, TCreate = never>(): ViewSetFactory<
  T,
  L,
  TInput,
  TCreate,
  MuxwsProxyOptions
> {
  return viewSetFactory(MuxwsProxyImpl) as unknown as ViewSetFactory<T, L, TInput, TCreate, MuxwsProxyOptions>;
}
