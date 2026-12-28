/**
 * FE counterpart of BE mixins.py — the mixins a ViewSet declaration is composed of.
 *
 * Each mixin is an interface (action signatures) merged into a class (the runtime `actions` list the schema
 * check reads). Members are methods, not mapped-type properties, so a subclass can override an action with a
 * method (TS2425). Implementations live in ViewSetProxyBase.
 *
 *   class ItemViewSet extends restViewSet<Item>()('id', [ReadOnlyViewSetMixin, LookupMixin]) {}
 */

/*
 * Declaration merging is intended: ViewSetProxyBase implements the members. The class halves' type parameters
 * are unused but must match their interfaces'.
 */
/* eslint-disable @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-unused-vars */

import type { ViewSetActionCall } from './call';
import type { ApiErrorBody } from './errors';
import type { SortState } from './sort';

export interface LookupItem {
  group: unknown;
  pk: unknown;
  title: string;
  icon: string | null;
}

export type KeyType = string | number;
/** `destroy()`'s answer: `{ [pk]: null }`. */
export type DestroyReturnData<K extends KeyType = KeyType> = Record<K, null>;
/** `bulkDestroy()`'s answer, keyed by pk: `null` for a destroyed record, the failure's `ApiErrorBody` otherwise. */
export type BulkDestroyReturnData<K extends KeyType = KeyType> = Record<K, ApiErrorBody | null>;
// ---------------------------------------------------------------------------
// Individual operation mixins
// ---------------------------------------------------------------------------

/**
 * `TInput` is the body of `update()` (default `T`), `TCreate` the body of `create()` (default `TInput` without the pk);
 * a record class `T` with getters needs its own input type.
 */
export interface CreateMixin<T, PK extends keyof T, TInput = T, TCreate = Omit<TInput, PK>> {
  create(data: TCreate): ViewSetActionCall<T>;
}
export class CreateMixin<T, PK extends keyof T, TInput = T, TCreate = Omit<TInput, PK>> {
  static readonly actions: readonly string[] = ['create'];
}

export interface BulkOnlyCreateMixin<T, PK extends keyof T, TInput = T, TCreate = Omit<TInput, PK>> {
  bulkCreate(data: TCreate[]): ViewSetActionCall<T[]>;
}
export class BulkOnlyCreateMixin<T, PK extends keyof T, TInput = T, TCreate = Omit<TInput, PK>> {
  static readonly actions: readonly string[] = ['bulkCreate'];
}

export interface BulkCreateMixin<T, PK extends keyof T, TInput = T, TCreate = Omit<TInput, PK>>
  extends CreateMixin<T, PK, TInput, TCreate>, BulkOnlyCreateMixin<T, PK, TInput, TCreate> {}
export class BulkCreateMixin<T, PK extends keyof T, TInput = T, TCreate = Omit<TInput, PK>> extends CreateMixin<
  T,
  PK,
  TInput,
  TCreate
> {
  static readonly actions: readonly string[] = [...CreateMixin.actions, ...BulkOnlyCreateMixin.actions];
}

export interface ListMixin<T> {
  list(params?: ListParams): ViewSetActionCall<T[]>;
}
export class ListMixin<T> {
  static readonly actions: readonly string[] = ['list'];
}

/**
 * Query parameters a list call accepts. `sort` is 'column:asc,other:desc' (`formatSort` writes it
 * from a `SortState`); the rest are filters. Without `sort` the BE applies its `default_sort`; `''`
 * leaves the list unordered.
 */
export interface ListParams {
  sort?: string;
  [key: string]: string | number | boolean | null | undefined | Array<string | number>;
}

/** Extra member of a ViewSet declaring a list action; it reads the BE schema rather than an endpoint. */
export interface ListDefaultSort {
  /**
   * The BE viewset's `default_sort` (`[]` when none): `ProxyBaseOptions.defaultSort` when set, which sends no request,
   * else read from the `sort` parameter default in its `/schema`. Rejects when the schema cannot be fetched; the next
   * call fetches again.
   */
  defaultSort(): Promise<SortState>;
}

/** The actions that read the list endpoint. */
export type ListAction = 'list' | 'listPage' | 'listCursor';

/** `ListDefaultSort` when the member names `A` include a list action, `unknown` otherwise. */
export type DefaultSortOf<A> = [Extract<A, ListAction>] extends [never] ? unknown : ListDefaultSort;

/** One page, mirroring the BE PaginatedList. `count` is null when the backend cannot know it cheaply. */
export interface PaginatedList<T> {
  results: T[];
  offset: number;
  limit: number | null;
  count: number | null;
  hasMore: boolean;
  hasPrevious: boolean;
}

export interface PageParams extends ListParams {
  offset?: number;
  limit?: number;
}

/**
 * One cursor page; no total count.
 *
 * `next`/`previous` are exclusive. `first`/`last` are the same edges read inclusively: they repeat their own
 * row but survive inserts at that edge (for polling a live list); present whenever the page is non-empty.
 */
export interface CursorPage<T> {
  results: T[];
  limit: number;
  hasMore: boolean;
  hasPrevious: boolean;
  next: string | null;
  previous: string | null;
  first: string | null;
  last: string | null;
}

export interface CursorParams extends ListParams {
  cursor?: string;
  limit?: number;
}

/** FE counterpart of the BE CursorListMixin. See PaginatedListMixin on declaring several shapes. */
export interface CursorListMixin<T> {
  listCursor(params?: CursorParams): ViewSetActionCall<CursorPage<T>>;
}
export class CursorListMixin<T> {
  static readonly actions: readonly string[] = ['listCursor'];
}

/**
 * FE counterpart of the BE PaginatedListMixin. `list()`, `listPage()` and `listCursor()` read the same
 * `GET {basePath}` and each requests its shape with `X-List-Shape`, so a ViewSet declares one mixin
 * per shape the BE viewset offers through `list_shape` and `list_shapes`.
 */
export interface PaginatedListMixin<T> {
  listPage(params?: PageParams): ViewSetActionCall<PaginatedList<T>>;
}
export class PaginatedListMixin<T> {
  static readonly actions: readonly string[] = ['listPage'];
}

export interface RetrieveMixin<K extends KeyType, T> {
  retrieve(pk: K): ViewSetActionCall<T>;
}
export class RetrieveMixin<K extends KeyType, T> {
  static readonly actions: readonly string[] = ['retrieve'];
}

/** `TInput` is the body of `update()`, default `T`; see `CreateMixin`. */
export interface UpdateMixin<K extends KeyType, T, TInput = T> {
  update(pk: K, data: TInput): ViewSetActionCall<T>;
  partialUpdate(pk: K, data: Partial<TInput>): ViewSetActionCall<T>;
}
export class UpdateMixin<K extends KeyType, T, TInput = T> {
  static readonly actions: readonly string[] = ['update', 'partialUpdate'];
}

export interface BulkOnlyUpdateMixin<K extends KeyType, T, TInput = T> {
  bulkUpdate(records: Record<K, TInput>): ViewSetActionCall<T[]>;
  bulkPartialUpdate(records: Record<K, Partial<TInput>>): ViewSetActionCall<T[]>;
}
export class BulkOnlyUpdateMixin<K extends KeyType, T, TInput = T> {
  static readonly actions: readonly string[] = ['bulkUpdate', 'bulkPartialUpdate'];
}

export interface BulkUpdateMixin<K extends KeyType, T, TInput = T>
  extends UpdateMixin<K, T, TInput>, BulkOnlyUpdateMixin<K, T, TInput> {}
export class BulkUpdateMixin<K extends KeyType, T, TInput = T> extends UpdateMixin<K, T, TInput> {
  static readonly actions: readonly string[] = [...UpdateMixin.actions, ...BulkOnlyUpdateMixin.actions];
}

export interface DestroyMixin<K extends KeyType> {
  destroy(pk: K): ViewSetActionCall<DestroyReturnData<K>>;
}
export class DestroyMixin<K extends KeyType> {
  static readonly actions: readonly string[] = ['destroy'];
}

export interface BulkOnlyDestroyMixin<K extends KeyType> {
  bulkDestroy(pks: K[]): ViewSetActionCall<BulkDestroyReturnData<K>>;
}
export class BulkOnlyDestroyMixin<K extends KeyType> {
  static readonly actions: readonly string[] = ['bulkDestroy'];
}

export interface BulkDestroyMixin<K extends KeyType> extends DestroyMixin<K>, BulkOnlyDestroyMixin<K> {}
export class BulkDestroyMixin<K extends KeyType> extends DestroyMixin<K> {
  static readonly actions: readonly string[] = [...DestroyMixin.actions, ...BulkOnlyDestroyMixin.actions];
}

/**
 * FE counterpart of the BE LookupMixin. `L` is the BE viewset's lookup item type; `params` are the
 * fields of its lookup filter model, sent as query parameters.
 */
export interface LookupMixin<L = LookupItem> {
  lookup(params?: LookupParams, options?: LookupOptions): ViewSetActionCall<L[]>;
  /** `lookup()` with the number of matching choices; see `LookupPage`. */
  lookupPage(params?: LookupParams): ViewSetActionCall<LookupPage<L>>;
}
export class LookupMixin<L = LookupItem> {
  static readonly actions: readonly string[] = ['lookup'];
}

/**
 * A lookup answer with the number of matching choices from the BE's `X-Total-Count` header, which a BE viewset
 * with `lookup_limit` sends. `total` is null without the header; with `totalCapped` more than `total` match.
 */
export interface LookupPage<L = LookupItem> {
  items: L[];
  total: number | null;
  totalCapped: boolean;
}

/**
 * Query parameters a lookup call accepts: `q` and `ids` of the BE default `LookupFilter`, and whatever else the BE
 * lookup filter model declares. `ids` is sent as a repeated key.
 */
/**
 * Call options of `lookup()`. `lookupPage()` calls `lookup()` with them, so an override of `lookup()` passes them on
 * for `lookupPage()` to read the total.
 */
export interface LookupOptions {
  /** See `RequestOptions.onResponseHeaders`. */
  onResponseHeaders?: (headers: Record<string, string>) => void;
}

export interface LookupParams {
  q?: string;
  ids?: Array<string | number>;
  [key: string]: string | number | boolean | null | undefined | Array<string | number>;
}

export interface ReadOnlyViewSetMixin<K extends KeyType, T> extends ListMixin<T>, RetrieveMixin<K, T> {}
export class ReadOnlyViewSetMixin<K extends KeyType, T> extends ListMixin<T> {
  static readonly actions: readonly string[] = [...ListMixin.actions, ...RetrieveMixin.actions];
}

export interface ViewSetMixin<K extends KeyType, T, PK extends keyof T, TInput = T, TCreate = Omit<TInput, PK>>
  extends ReadOnlyViewSetMixin<K, T>, CreateMixin<T, PK, TInput, TCreate>, UpdateMixin<K, T, TInput>, DestroyMixin<K> {}
export class ViewSetMixin<
  K extends KeyType,
  T,
  PK extends keyof T,
  TInput = T,
  TCreate = Omit<TInput, PK>,
> extends ReadOnlyViewSetMixin<K, T> {
  static readonly actions: readonly string[] = [
    ...ReadOnlyViewSetMixin.actions,
    ...CreateMixin.actions,
    ...UpdateMixin.actions,
    ...DestroyMixin.actions,
  ];
}

export interface BulkViewSetMixin<K extends KeyType, T, PK extends keyof T, TInput = T, TCreate = Omit<TInput, PK>>
  extends
    ViewSetMixin<K, T, PK, TInput, TCreate>,
    BulkOnlyCreateMixin<T, PK, TInput, TCreate>,
    BulkOnlyUpdateMixin<K, T, TInput>,
    BulkOnlyDestroyMixin<K> {}
export class BulkViewSetMixin<
  K extends KeyType,
  T,
  PK extends keyof T,
  TInput = T,
  TCreate = Omit<TInput, PK>,
> extends ViewSetMixin<K, T, PK, TInput, TCreate> {
  static readonly actions: readonly string[] = [
    ...ViewSetMixin.actions,
    ...BulkOnlyCreateMixin.actions,
    ...BulkOnlyUpdateMixin.actions,
    ...BulkOnlyDestroyMixin.actions,
  ];
}

// ---------------------------------------------------------------------------
// The action vocabulary
// ---------------------------------------------------------------------------

/**
 * The actions named by `A`, each with its mixin's signature. Composites are absent so each signature exists
 * once; an intersection rather than `Pick<>` keeps the members overridable methods (TS2425).
 */
export type ActionSurface<
  K extends KeyType,
  T,
  PK extends keyof T,
  A,
  L = LookupItem,
  TInput = T,
  TCreate = Omit<TInput, PK>,
> = ('create' extends A ? CreateMixin<T, PK, TInput, TCreate> : unknown) &
  ('bulkCreate' extends A ? BulkOnlyCreateMixin<T, PK, TInput, TCreate> : unknown) &
  ('list' extends A ? ListMixin<T> : unknown) &
  ('listPage' extends A ? PaginatedListMixin<T> : unknown) &
  ('listCursor' extends A ? CursorListMixin<T> : unknown) &
  ('retrieve' extends A ? RetrieveMixin<K, T> : unknown) &
  ('update' extends A ? UpdateMixin<K, T, TInput> : unknown) &
  ('bulkUpdate' extends A ? BulkOnlyUpdateMixin<K, T, TInput> : unknown) &
  ('destroy' extends A ? DestroyMixin<K> : unknown) &
  ('bulkDestroy' extends A ? BulkOnlyDestroyMixin<K> : unknown) &
  ('lookup' extends A ? LookupMixin<L> : unknown);

/** Every action name there is: `A = string` selects all of them. */
export type ActionName = keyof ActionSurface<KeyType, unknown, never, string>;
