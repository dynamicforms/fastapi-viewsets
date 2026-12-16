# Python Mixins — API Reference

## ViewSetBase

The base of `ImplMixin` and of every operation mixin and `LookupMixin`. It holds the hooks every viewset has.

```python
class ViewSetBase:
    def error_field(self, context: Context, field: str, code: str) -> str: ...
```

- `error_field` returns the key under which a field error of the viewset's endpoint goes into `field_errors`.
  `field` is the error's key (`''` for the body or a non-field error; in `bulk_create`, `bulk_update`,
  `bulk_partial_update` and `bulk_destroy` the part after the row's key, which is put in front of the result; a
  Django `ValidationError` raised by a `perform_*` method or an action has no row's key).
  `code` is the error's code before the package's field error codes apply: `pydantic.<type>`, `django.<code>`,
  a namespaced type as it is, or `pydantic.custom_error`. The default returns `field`; `''` puts the error on
  the form. It is synchronous. An exception it raises answers 500 `fastapi-viewsets.unhandled_error`. See
  [Field names](../guide/error-codes#field-names).

## ImplMixin

Abstract base, a `ViewSetBase`. Subclasses implement every `perform_*` method except `perform_bulk_destroy`, which
has a default.

```python
class ImplMixin(ViewSetBase, Generic[K, T], ABC):
    async def perform_create(self, context: Context, data: T) -> T: ...
    async def perform_bulk_create(self, context: Context, data: list[T]) -> list[T]: ...
    async def perform_list(self, context: Context) -> ListRecords: ...
    async def perform_retrieve(self, context: Context, pk: K) -> T: ...
    async def perform_update(self, context: Context, pk: K, data: T, partial: bool = True) -> T: ...
    async def perform_bulk_update(self, context: Context, records: dict[K, T], partial: bool = True) -> list[T]: ...
    async def perform_destroy(self, context: Context, pk: K) -> dict[K, None]: ...
    async def perform_bulk_destroy(self, context: Context, pk: list[K]) -> dict[K, ApiErrorBody | None]: ...
```

`context` (a [`Context`](../guide/context-processors) instance) is built by `route_viewset` from
`settings.viewsets_context_processors` - see [Architecture](../guide/architecture).

```python
from fastapi_viewsets.list_query import ListRecords
```

`ListRecords` is `Iterable[TItem] | AsyncIterable[TItem]`. Written bare — as `perform_list` and every
pipeline stage write it — it means `ListRecords[Any]`: what a backend yields is its own row type, and
records are `T` only once `to_record` has run over them.

The same module carries the two helpers the pipeline reads a source with.
`async materialize(records: ListRecords[TItem]) -> list[TItem]` drains a lazy source when an in-memory
stage needs a list and returns a list untouched;
`async take_page(records: ListRecords[TItem], offset: int, limit: int) -> tuple[list[TItem], bool]`
walks a lazy source only as far as the page it is cutting. Both are coroutines and hand back the
item type they were given. The `ListMixin.take_page` hook below is the overridable stage of the
same name and delegates to this one.

## Operation mixins

### CreateMixin `[K, T]`

- `POST /` → calls `perform_create(context, data: T) -> T`. With `pk_field_name` set on `route_viewset`, the body leaves
  the primary key out or gives it as null, and `data` is a `T` without it unless `T` gives it a default.

### BulkOnlyCreateMixin `[K, T]`

- `POST /bulk` → calls `perform_bulk_create(context, data: list[T]) -> list[T]`

### BulkCreateMixin `[K, T]`

Combines `CreateMixin` + `BulkOnlyCreateMixin`.

### ListMixin `[T, TFilter=None]`

```python
async def list_items(
    self,
    context: Context,
    fltr: Annotated[TFilter, Query()] = None,
    sort: Annotated[str | None, Query(description=SORT_DESCRIPTION)] = None,
    offset: Annotated[int, Query(ge=0, description=OFFSET_DESCRIPTION)] = 0,
    limit: Annotated[int | None, Query(ge=1, description="Page size.")] = None,
    cursor: Annotated[str | None, Query(description=CURSOR_DESCRIPTION)] = None,
    x_list_shape: Annotated[str | None, Header()] = None,
) -> Union[list[T], PaginatedList[T], CursorPage[T]]: ...
```

- `GET /` → `list_items`, which builds a `ListQuery` out of the parameters and hands it to
  `get_list(context, query)`; `get_list` calls `perform_list(context)` itself, as its first stage.
- `sort` is always exposed (`column:asc,column:desc`, comma-separated). Without it the list is
  ordered by `default_sort`; an empty `sort=` leaves it unordered. When `TFilter` is provided, its
  fields are exposed as individual query parameters; a sequence-typed field is read from a repeated
  key (`?ids=1&ids=2`). Without `TFilter` the endpoint has no filter parameter.
- `route_viewset` narrows both the parameters and the return type per viewset: `offset` survives
  only when `paginated` is among the declared shapes, `cursor` only when `cursor` is, `limit` when
  either is, and the `X-List-Shape` header only when more than one shape is declared. The return
  type becomes the single declared shape's model, or a `Union` of exactly the declared ones.
- The `plain` shape discards `limit` and answers unpaginated; `cursor` is read only by the `cursor`
  shape.
- Where the header survives, it is typed as a `Literal` of the declared shapes plus `None`, so any
  other value is a 422 and never reaches the handler. Where it does not, a header sent anyway is
  ignored, whatever it names, and the endpoint answers in its one declared shape.
- A cursor that does not decode against the current ordering and filters is a 400.

Class attributes:

- `list_shape: str | None = None` — this endpoint's shape, one of `"plain"`, `"paginated"`,
  `"cursor"`. `None` takes `settings.default_list_shape`, which is `"plain"`.
- `list_shapes: tuple[str, ...] | None = None` — shapes a client may ask for with `X-List-Shape`.
  `None` means the default one only.
- `default_page_size: int = 100` — `limit` when a paged shape is asked for without one.
- `max_page_size: int = 1000` — ceiling on `limit`. `limit` is at least 1 and `offset` at least 0; a request outside
  that is a 422.
- `pk_field_name: str = "id"` — appended to the cursor's ordering so every key tuple is unique.
  `DjangoORMViewSet` supplies the model's own primary key instead.
- `default_sort: str | None = None` — the ordering of a request that sends no `sort`, in the `sort`
  parameter's syntax (`"name:asc"`, `"category:asc,score:desc"`). `route_viewset` publishes it as the
  `sort` parameter's default in the schema, which the TS client's `defaultSort()` reads, and raises
  `ValueError` for an empty entry, a direction other than `asc` / `desc`, or a column the response
  model has neither a field nor a computed field for (`check_declared_sort`). It also orders a
  direct `list_items` call without `sort`; `get_list` with a `ListQuery` built by hand takes the
  query's `sort` as given.
- `nulls: str = "first"` — which end NULLs sit at when sorting ascending, `"first"` or `"last"`.
- `nulls_first: bool` — property, `self.nulls != "last"`.
- `resolve_shapes() -> tuple` — classmethod returning `(default shape, shapes allowed)`; the default
  is always first in the allowed tuple.

Pipeline hooks, overridable one at a time — see [the list pipeline](../guide/list-pipeline) for
what pushing a stage into a backend involves:

- `get_list(context: Context, query: ListQuery) -> Any` — the pipeline as a whole:
  `perform_list` → `apply_filter` → `apply_sort` → `apply_pagination`.
- `apply_filter(context: Context, query: ListQuery, records: ListRecords) -> ListRecords` — default
  applies the declared filters plus the cursor predicate, and delegates a hand-written filter model
  to `filter_list`.
- `apply_sort(context: Context, query: ListQuery, records: ListRecords) -> ListRecords` — default
  delegates to `sort_list`.
- `land(query: ListQuery, records: ListRecords) -> list` — materialises the source and converts it
  with `to_record`. Idempotent; every in-memory stage goes through it.
- `apply_pagination(context: Context, query: ListQuery, records: ListRecords) -> list[T] | PaginatedList[T]`
  — returns a `CursorPage[T]` for the `cursor` shape, a `PaginatedList[T]` when `query.limit` is
  set, and the landed list otherwise.
- `take_page(query: ListQuery, records: ListRecords) -> tuple[list, bool]` — one page and whether
  anything follows it; the default reads `limit + 1` rows starting at `offset`.
- `count_records(context: Context, query: ListQuery, records: ListRecords) -> int | None` — default
  is `len(records)` for a list or tuple and `None` for anything else, and always `None` for the
  `cursor` shape.
- `to_record(raw: Any) -> T` — synchronous, identity by default. Must tolerate an already-converted
  record.

In-memory hooks:

- `filter_list(fltr: TFilter, records: list[T]) -> list[T]` — post-filter hook with no default
  implementation; it returns `None`, which `apply_filter` reads as "unfiltered" and answers with the
  records as they stand.
- `sort_list(sort: SortState, records: list[T]) -> list[T]` — post-sort hook. Default is a stable
  multi-key in-memory sort in the order of `compare_in_order`, strings by the keys of `collation_for`,
  placing NULLs where `nulls` says.
- `collation: Collation` — class attribute, default `get_collation()`. The collation `collation_for`
  returns.
- `async collation_for(context: Context | None, column_name: str) -> Collation` — the collation of
  `column_name`'s strings in the default `sort_list` and the in-memory cursor predicate. Default:
  `collation`. `context` is the `get_list` context, `None` when `sort_list` runs outside `get_list`.
  Non-string values and `None` do not reach the collation. For the primary key column a string's raw
  value follows its key. `DjangoORMViewSet.collation_for` returns code point order for its in-memory
  fallback. See [Text order](../guide/python-mixins#text-order).

### Collations (`fastapi_viewsets.collation`)

- `Collation` — `Protocol` (runtime-checkable) with `sort_key(text: str) -> Any`. Any object with that
  method is a collation; keys of one collation compare with each other.
- `get_collation(locale: str | None = None, on_mismatch: Literal["use", "warn", "fallback"] = "warn") -> Collation`
  — `None`: the default collation, case-insensitive (`str.casefold`) with digit runs of up to 640 digits by
  value; key `(parts, text)`. A locale: an ICU collator of `icu.Locale.createCanonical(locale)` with
  `NUMERIC_COLLATION` on, one per
  thread; key `(collator.getSortKey(text), text)`. Needs the `icu` extra; without PyICU it returns the
  default collation with a `CollationWarning`. A mismatch is a valid ICU locale that is root (`""`) while
  the canonical locale's language is not empty: `"use"` uses ICU's collation, `"warn"` uses it with a
  `CollationWarning`, `"fallback"` returns the default collation with a `CollationWarning`. One instance per
  `(locale, on_mismatch)`, created under a lock; its warning is issued at creation. Raises `ValueError` for
  another `on_mismatch`, and with PyICU for a locale ICU cannot read or whose canonical language is empty
  unless it is `""` or has the language `root` or `und`.
- `CollationWarning` — `UserWarning` subclass.

### PaginatedListMixin `[T, TFilter=None]`

`ListMixin` with `list_shape = "paginated"`. `GET /` →
[`PaginatedList[T]`](../guide/list-pipeline#declaring-a-shape), taking `offset` and `limit`.

### CursorListMixin `[T, TFilter=None]`

`ListMixin` with `list_shape = "cursor"`. `GET /` →
[`CursorPage[T]`](../guide/list-pipeline#declaring-a-shape), taking `cursor` and `limit`.

### RetrieveMixin `[K, T]`

- `GET /{pk}` → calls `perform_retrieve(context, pk: K) -> T`

### UpdateMixin `[K, T]`

- `PUT /{pk}` → calls `perform_update(context, pk, data, partial=False) -> T`
- `PATCH /{pk}` → calls `perform_update(context, pk, data, partial=True) -> T`. The body has every field of `T` optional
  and no primary key; `data` is a `T` whose `model_fields_set` names the fields the body stated.

### BulkOnlyUpdateMixin `[K, T]`

- `PUT /bulk` → calls `perform_bulk_update(context, records, partial=False) -> list[T]`
- `PATCH /bulk` → calls `perform_bulk_update(context, records, partial=True) -> list[T]`, each record as `PATCH /{pk}`
  passes `data`.

### BulkUpdateMixin `[K, T]`

Combines `UpdateMixin` + `BulkOnlyUpdateMixin`.

### DestroyMixin `[K, T]`

- `DELETE /{pk}` → calls `perform_destroy(context, pk: K) -> dict[K, None]`; answers `{pk: null}`,
  404 `fastapi-viewsets.not_found` for a missing record

### BulkOnlyDestroyMixin `[K, T]`

- `DELETE /bulk` → calls `perform_bulk_destroy(context, pk: list[K]) -> dict[K, ApiErrorBody | None]`; answers 200
  keyed by pk: `null` for a deleted record, the failure's `ApiErrorBody` otherwise
- `ImplMixin.perform_bulk_destroy` (default): calls `perform_destroy` for each distinct key; an `HTTPException`, a
  `RequestValidationError`, Django's `ValidationError` or an exception an
  [error translator](../guide/error-codes#error-translators) translates becomes that key's `ApiErrorBody`, any other
  exception propagates

### BulkDestroyMixin `[K, T]`

Combines `DestroyMixin` + `BulkOnlyDestroyMixin`.

### Sort types

```python
class SortDirection(str, Enum):
    asc = "asc"
    desc = "desc"

class SortStateColumn(BaseModel):
    column_name: str   # serialises as columnName (camelCase) via model_dump(by_alias=True)
    direction: SortDirection = SortDirection.asc

SortState = list[SortStateColumn]
```

`parse_sort_param(sort_csv: str | None) -> SortState` — parses the `sort` query string into a
`SortState`. Format: `"name:asc,score:desc"`; a bare column name means ascending. Entries with an
unknown direction are skipped.

`check_declared_sort(sort_csv: str, model: Any = None) -> SortState` — parses a declared
`default_sort` and raises `ValueError` for an empty entry, an unknown direction, and, when `model` is
a pydantic model, a column that is neither a field nor a computed field of it. `route_viewset` calls
it with the response model.

`SORT_DESCRIPTION: str` — the `sort` parameter's description on every list endpoint.

`OFFSET_DESCRIPTION: str`, `CURSOR_DESCRIPTION: str` — the descriptions of `offset` and `cursor`.
`route_viewset` replaces the description of `limit` with one stating the viewset's `default_page_size` and
`max_page_size`.

### LookupMixin `[TLookupFilter=LookupFilter, TLookupItem=LookupItem]`

- `GET /lookup` → `get_lookup(context, query: ListQuery) -> list[TLookupItem] | LookupPage[TLookupItem]`, where
  `query.fltr` is the request's `TLookupFilter`, or `None` when no field of it is set. A `LookupPage` answers its
  `items` and sends `X-Total-Count`. Its stages:
  - `perform_lookup(context) -> ListRecords` — abstract; the source, lazy or not, ordered by group,
    then by text. The endpoint answers in this order; no stage reorders it.
  - `apply_lookup_filter(context, query, records) -> ListRecords` — runs when `query.has_filter`
    and the `"filter"` stage is not marked applied. The default filters converted items in memory:
    by the declaration of a `make_filter_model` filter model, otherwise with `filter_lookup`.
  - `filter_lookup(fltr: TLookupFilter, items: list[TLookupItem]) -> list[TLookupItem]` — in-memory
    hook of a hand-written filter model; the default keeps items whose `title` contains `fltr.q`,
    ignoring case, and whose `str(pk)` equals the string of an entry of `fltr.ids`. A field that is
    `None` does not filter.
  - `to_lookup_item(raw) -> TLookupItem` — row conversion; identity by default.
  - `land_lookup(query, records) -> list[TLookupItem]` — materialises the source and converts it,
    once per request.
  - `limit_lookup(context, query, records) -> LookupPage[TLookupItem]` — runs instead of `land_lookup` when
    `lookup_limit` is set and the filter has no `ids`: the first `lookup_limit` converted items and their total
    through `lookup_page`. The default materialises the source and counts it in memory; `DjangoORMViewSet` and
    `AdormViewSet` read `lookup_limit + 1` rows of a query set and count with `count_records` over the query set cut
    at the cap.
- `lookup_page(items, has_more, count) -> LookupPage[TLookupItem]` — `items` with their total: `len(items)` when
  `has_more` is false, otherwise `await count(cap)`, where `cap` is `lookup_count_limit + 1` (`None` without a
  `lookup_count_limit`) and `count` returns the number of matches, at most `cap`, or `None` when unknown. A
  counted total above `lookup_count_limit` becomes `lookup_count_limit` with `total_capped`; `lookup_count_limit = 0`
  gives no total.
- Class attributes: `lookup_limit: int | None = None` — most choices a search answers, `None` for all; a request
  with `ids` is not limited;
  `lookup_count_limit: int | None = 100` — most matches counted for `X-Total-Count`, `None` for all, `0` for no
  header.
- The response model is `list[TLookupItem]`. The 200 response documents the `X-Total-Count` header: the number of
  matching choices, or `<lookup_count_limit>+`; sent only by a limited lookup or a `LookupPage` with a `total`.

```python
class LookupItem(BaseModel):
    group: Any = None
    pk: object
    title: str
    icon: str | None = None

class LookupFilter(BaseModel):
    q: str | None = None
    ids: list[int | str] | None = None
```

`ids` is read from a repeated query key (`?ids=1&ids=5`) and documented in OpenAPI as an array of integers or
strings.

```python
@dataclass
class LookupPage(Generic[TLookupItem]):
    items: list[TLookupItem]
    total: int | None = None      # None: no X-Total-Count
    total_capped: bool = False    # X-Total-Count: "<total>+"

    @property
    def total_header(self) -> str | None: ...

TOTAL_COUNT_HEADER = "X-Total-Count"
```

## Combined viewset mixins

### ReadOnlyViewSetMixin `[K, T]`

Inherits: `ListMixin[T]`, `RetrieveMixin[K, T]`

### ViewSetMixin `[K, T, TFilter=None]`

Inherits: `CreateMixin`, `ListMixin`, `RetrieveMixin`, `UpdateMixin`, `DestroyMixin`

### BulkViewSetMixin `[K, T, TFilter=None]`

Inherits: `BulkCreateMixin`, `ListMixin`, `RetrieveMixin`, `BulkUpdateMixin`, `BulkDestroyMixin`

## NotFoundError

```python
from fastapi_viewsets.exceptions import NotFoundError

raise NotFoundError(pk)
# HTTP 404: {"detail": "Item with pk <pk> not found", "detail_code": "fastapi-viewsets.not_found", "detail_params": {"pk": <pk>}, "field_errors": {}}
```
