import functools

from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable
from contextvars import ContextVar
from dataclasses import dataclass
from enum import Enum
from typing import Annotated, Any, final, Generic, get_args, get_origin, Union

from fastapi import APIRouter, Header, Query
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, ConfigDict, create_model, Field
from pydantic.alias_generators import to_camel
from starlette.exceptions import HTTPException
from typing_extensions import TypeVar

from fastapi_viewsets.collation import Collation, get_collation
from fastapi_viewsets.conf import settings
from fastapi_viewsets.context import Context
from fastapi_viewsets.cursor import (
    compare_in_order,
    cursor_keys,
    CursorError,
    CursorKeys,
    CursorPage,
    CursorState,
    decode_cursor,
    fingerprint,
    make_predicate,
    position_of,
)
from fastapi_viewsets.error_responses import (
    _is_validation_error,
    ApiErrorBody,
    error_body,
    FieldNames,
    translate_error,
)
from fastapi_viewsets.exceptions import CursorRequestError, UnsupportedListShapeError
from fastapi_viewsets.filters import filters_from, FilterSet
from fastapi_viewsets.list_query import (
    build_list_query,
    ListQuery,
    ListRecords,
    materialize,
    PaginatedList,
    take_page,
)
from fastapi_viewsets.list_shapes import resolve_shapes
from fastapi_viewsets.middleware import ViewSetResult
from fastapi_viewsets.response_classes import BULK_NOT_FOUND_RESPONSE, CURSOR_ERROR_RESPONSES, NOT_FOUND_RESPONSE

T = TypeVar("T")
K = TypeVar("K")


def _body_description(description: str) -> dict:
    """`openapi_extra` describing an endpoint's request body."""
    return {"requestBody": {"description": description}}


BULK_UPDATE_BODY = _body_description('An object mapping each primary key to its record: `{"<pk>": {...}, ...}`.')
TFilter = TypeVar("TFilter", default=None)

_list_context: ContextVar[Context | None] = ContextVar("viewsets_list_context", default=None)
"""The context of the running `get_list`; None outside it."""


@functools.cache
def _item_type(cls: type) -> Any:
    """The viewset's list item type `T`; `Any` when unbound. A page of it encodes as the declared result."""
    from fastapi_viewsets.decorators.route_viewset import build_type_map

    item = build_type_map(cls).get(T, Any)
    return Any if isinstance(item, TypeVar) else item


ROW_KEYED_ACTIONS = frozenset({"bulk_create", "bulk_update", "bulk_partial_update", "bulk_destroy"})
"""The actions whose body holds one entry per row: a list, or an object keyed by primary key."""


class ViewSetBase:
    """The hooks of every viewset mixin."""

    def error_field(self, context: Context, field: str, code: str) -> str:  # noqa: ARG002
        """
        The key a field error goes under in `field_errors`. `field` is the error's key (`''` for the body or a
        non-field error; in a bulk action the part after the row's key, which stays in front of the result);
        `code` is its code before the package's field error codes apply: `pydantic.<type>`, `django.<code>`,
        or a namespaced custom type as is. Returns `field`; `''` puts the error on the form (on the row in
        a bulk action).
        """
        return field


def field_names_of(viewset: Any, context: Context, row_keyed: bool | None = None) -> FieldNames | None:
    """
    The `FieldNames` of `viewset`'s `error_field` for the action of `context`; None for a viewset without it.
    `row_keyed` defaults to whether the action is in `ROW_KEYED_ACTIONS`.
    """
    error_field = getattr(viewset, "error_field", None)
    if error_field is None:
        return None
    if row_keyed is None:
        row_keyed = context.action_name in ROW_KEYED_ACTIONS
    return FieldNames(functools.partial(error_field, context), row_keyed)


class ImplMixin(ViewSetBase, Generic[K, T], ABC):
    @abstractmethod
    async def perform_create(self, context: Context, data: T) -> T:
        """
        Subclasses should implement this method to perform the actual creation.
        """
        raise NotImplementedError("Method 'perform_create' must be implemented.")

    @abstractmethod
    async def perform_bulk_create(self, context: Context, data: list[T]) -> list[T]:
        """
        Subclasses should implement this method to perform the actual bulk creation.
        """
        raise NotImplementedError("Method 'perform_bulk_create' must be implemented.")

    @abstractmethod
    async def perform_list(self, context: Context) -> ListRecords:
        """
        Returns the list source. A lazy one (generator, unevaluated QuerySet) lets overridden stages push
        filtering, sorting and paging into the backend. Rows are the backend's own type until `to_record`.
        """
        raise NotImplementedError("Method 'perform_list' must be implemented.")

    @abstractmethod
    async def perform_retrieve(self, context: Context, pk: K) -> T:
        """
        Subclasses should implement this method to perform the actual retrieval.
        """
        raise NotImplementedError("Method 'perform_retrieve' must be implemented.")

    @abstractmethod
    async def perform_update(self, context: Context, pk: K, data: T, partial: bool = True) -> T:
        """
        Subclasses should implement this method to perform the actual update.
        """
        raise NotImplementedError("Method 'perform_update' must be implemented.")

    @abstractmethod
    async def perform_bulk_update(self, context: Context, records: dict[K, T], partial: bool = True) -> list[T]:
        """
        Subclasses should implement this method to perform the actual bulk update.
        """
        raise NotImplementedError("Method 'perform_bulk_update' must be implemented.")

    @abstractmethod
    async def perform_destroy(self, context: Context, pk: K) -> dict[K, None]:
        """
        Destroys record `pk` and returns `{pk: None}`; raises `NotFoundError` for a missing record.
        """
        raise NotImplementedError("Method 'perform_destroy' must be implemented.")

    async def perform_bulk_destroy(self, context: Context, pk: list[K]) -> dict[K, ApiErrorBody | None]:
        """
        Destroys each key with `perform_destroy`, independently of the others: None for a destroyed key, the
        `ApiErrorBody` of an `HTTPException`, `RequestValidationError` or Django or adorm `ValidationError` raised
        while destroying the key, or of the error `translate_error()` turns an exception into, its field names from
        `error_field`. Any other exception propagates. A repeated key is destroyed once.
        """
        results: dict[K, ApiErrorBody | None] = {}
        for one in pk:
            if one in results:
                continue
            try:
                await self.perform_destroy(context, one)
            except Exception as caught:
                error = translate_error(caught)
                if not isinstance(error, (HTTPException, RequestValidationError)) and not _is_validation_error(error):
                    raise
                results[one] = ApiErrorBody.model_validate(error_body(error, field_names_of(self, context, False)))
            else:
                results[one] = None
        return results


###################################################################################################
# CREATE
###################################################################################################
class CreateMixin(ViewSetBase, Generic[K, T], ABC):
    """
    Create a model instance.
    """

    __router = APIRouter()

    @final
    @__router.post("", response_description="The created record.")
    async def create(self: "ImplMixin[K, T] | CreateMixin[K ,T]", context: Context, data: T) -> T:
        """Create one record from the body. Answers the record as stored."""
        return await self.perform_create(context, data)


class BulkOnlyCreateMixin(ViewSetBase, Generic[K, T], ABC):
    """
    Create model instances in bulk.
    """

    __router = APIRouter()

    @final
    @__router.post(
        "bulk", response_description="The created records.", openapi_extra=_body_description("The records to create.")
    )
    async def bulk_create(
        self: "ImplMixin[K, T] | BulkOnlyCreateMixin[K ,T]",
        context: Context,
        data: list[T],
    ) -> list[T]:
        """Create the records of the body, a list. Answers the records as stored."""
        return await self.perform_bulk_create(context, data)


class BulkCreateMixin(CreateMixin[K, T], BulkOnlyCreateMixin[K, T]):
    """
    Create model instances (single or bulk).
    """


###################################################################################################
# LIST
###################################################################################################
def make_all_optional(model: type[BaseModel]) -> type[BaseModel]:
    """Returns a copy of `model`, named `<Model>Filter`, with every field nullable and defaulting to None."""
    fields = {}
    for field_name, field_info in model.model_fields.items():
        ann = field_info.annotation
        if not (get_origin(ann) is Union and type(None) in get_args(ann)):
            ann = ann | None
        fields[field_name] = (ann, None)
    return create_model(f"{model.__name__}Filter", **fields)


class FilterParam:
    pass


def filter_set_for(query: ListQuery) -> FilterSet:
    """
    The request's declared filters plus the pipeline's own (the cursor predicate), as one set that a
    backend compiles or declines as a whole.
    """
    declared = filters_from(query.fltr)
    return FilterSet(list(declared or []) + list(query.extra_filters))


###################################################################################################
# SORT
###################################################################################################
class SortDirection(str, Enum):
    asc = "asc"
    desc = "desc"


class SortStateColumn(BaseModel):
    """One column of a sort order; mirrors the TS `SortStateColumn` (camelCase in JSON)."""

    model_config = ConfigDict(populate_by_name=True, alias_generator=to_camel)

    column_name: str = Field(description="Name of the field to order by.")
    direction: SortDirection = Field(SortDirection.asc, description="`asc` or `desc`.")


SortState = list[SortStateColumn]


OFFSET_DESCRIPTION = "Number of records to skip before the page."
"""The `offset` parameter's description on every paginated list endpoint."""

CURSOR_DESCRIPTION = (
    "Position to read from: `next`, `previous`, `first` or `last` of a page returned by the same ordering and"
    " filter. Omit for the first page."
)
"""The `cursor` parameter's description on every cursor list endpoint."""

SORT_DESCRIPTION = (
    "Ordering: comma-separated `column:direction` entries in priority order (`name:asc,score:desc`)."
    " The direction is `asc` or `desc`, `asc` when omitted; an entry with any other direction is"
    " ignored. Without the parameter the list is ordered by its default value, where the endpoint"
    " declares one; an empty value leaves the list unordered."
)
"""The `sort` parameter's description on every list endpoint."""


def parse_sort_param(sort_csv: str | None) -> SortState:
    """
    Parses the `sort` query parameter (`title:asc,artist:desc`; direction defaults to asc) into a
    SortState. Entries with an unrecognised direction are skipped.
    """
    if not sort_csv:
        return []
    result: SortState = []
    for param in sort_csv.split(","):
        param = param.strip()
        if not param:
            continue
        column, _, raw_direction = param.rpartition(":")
        if not column:
            column, raw_direction = param, SortDirection.asc.value
        try:
            result.append(SortStateColumn(column_name=column, direction=SortDirection(raw_direction)))
        except ValueError:
            pass  # skip entries with an unrecognised direction
    return result


def check_declared_sort(sort_csv: str, model: Any = None) -> SortState:
    """
    Parses `ListMixin.default_sort`. Raises ValueError for an empty entry, an unrecognised direction,
    and, when `model` is a pydantic model, a column that is neither a field nor a computed field.
    """
    entries = [entry.strip() for entry in sort_csv.split(",")]
    if not all(entries):
        raise ValueError(f"default_sort {sort_csv!r} has an empty entry")
    result: SortState = []
    for entry in entries:
        column, _, raw_direction = entry.rpartition(":")
        if not column:
            column, raw_direction = entry, SortDirection.asc.value
        if raw_direction not in SortDirection.__members__:
            raise ValueError(f"default_sort {sort_csv!r}: direction of {column!r} is not 'asc' or 'desc'")
        fields = getattr(model, "model_fields", None)
        if isinstance(fields, dict) and column not in fields and column not in model.model_computed_fields:
            raise ValueError(f"default_sort {sort_csv!r}: {model.__name__} has no field {column!r}")
        result.append(SortStateColumn(column_name=column, direction=SortDirection(raw_direction)))
    return result


###################################################################################################
# LIST
###################################################################################################
class ListMixin(ViewSetBase, Generic[T, TFilter], ABC):
    """
    List endpoint in the shape(s) set by `list_shape` / `list_shapes` (see list_shapes.py). More than one
    shape adds the `X-List-Shape` header and makes the response a union of those models.
    """

    __router = APIRouter()

    list_shape: str | None = None
    """This endpoint's shape. None defers to `settings.default_list_shape`."""

    list_shapes: tuple[str, ...] | None = None
    """Shapes a client may request with `X-List-Shape`. None means only the default."""

    default_page_size: int = 100
    """Page size when a paged shape is asked for without one."""

    max_page_size: int = 1000
    """Ceiling on `limit`."""

    pk_field_name: str = "id"
    """
    Appended to the cursor ordering to make every key tuple unique. `DjangoORMViewSet` uses the model's
    primary key instead, unless the response model does not have that field.
    """

    nulls: str = "first"
    """
    Where NULLs sit when sorting ascending: `"first"` or `"last"`; descending reverses it (unlike SQL
    `NULLS LAST`). The in-memory sort, the cursor comparison and backend SQL must all agree on it, or a
    cursor skips the NULL rows.
    """

    default_sort: str | None = None
    """
    Ordering of a request without `sort`, in its syntax (`"category:asc,score:desc"`); None, or an empty
    `sort=`, leaves it unordered. Published as the parameter default in the schema; `route_viewset` validates it
    with `check_declared_sort`.
    """

    collation: Collation = get_collation()
    """Text order of the in-memory sort and cursor; `collation_for` returns it for every column."""

    @property
    def nulls_first(self) -> bool:
        return self.nulls != "last"

    @classmethod
    def resolve_shapes(cls) -> tuple:
        return resolve_shapes(cls.list_shape, cls.list_shapes, settings.default_list_shape)

    @final
    @__router.get(
        "",
        responses=CURSOR_ERROR_RESPONSES,
        response_description="The records, in the list shape the request asked for.",
    )
    async def list_items(
        self: "ImplMixin[Any, T] | ListMixin[T]",
        context: Context,
        fltr: Annotated[TFilter, Query()] = None,
        sort: Annotated[str | None, Query(description=SORT_DESCRIPTION)] = None,
        offset: Annotated[int, Query(ge=0, description=OFFSET_DESCRIPTION)] = 0,
        limit: Annotated[int | None, Query(ge=1, description="Page size.")] = None,
        cursor: Annotated[str | None, Query(description=CURSOR_DESCRIPTION)] = None,
        x_list_shape: Annotated[str | None, Header()] = None,
    ) -> Union[list[T], PaginatedList[T], CursorPage[T]]:  # noqa: UP007 - see list_shapes.response_model
        """List the collection."""
        # route_viewset prunes these parameters and the return union to what this viewset's shapes use.
        # The docstring is the OpenAPI description on every viewset; per-viewset text goes in @endpoint_docs.
        default, allowed = self.resolve_shapes()
        shape = x_list_shape or default
        if shape not in allowed:
            raise UnsupportedListShapeError(shape, list(allowed))

        query = build_list_query(
            fltr,
            self.default_sort if sort is None else sort,
            offset=offset,
            limit=(
                None
                if shape == "plain"
                else min(limit if limit is not None else self.default_page_size, self.max_page_size)
            ),
        )
        query.shape = shape
        query.cursor = cursor if shape == "cursor" else None
        return await self.get_list(context, query)

    list_items.__list_shape_aware__ = True
    """Tells route_viewset to prune this signature and compute its response model per viewset."""

    async def get_list(self: "ImplMixin[Any, T] | ListMixin[T]", context: Context, query: ListQuery) -> Any:
        """The list pipeline: source, filter, sort, pagination. Each stage is overridable on its own."""
        if query.shape is None:
            query.shape = self.resolve_shapes()[0]
        if query.shape == "cursor":
            if query.limit is None:
                query.limit = self.default_page_size
            await self._prepare_cursor(context, query)
        token = _list_context.set(context)
        try:
            records = await self.perform_list(context)
            records = await self.apply_filter(context, query, records)
            records = await self.apply_sort(context, query, records)
            return await self.apply_pagination(context, query, records)
        finally:
            _list_context.reset(token)

    async def apply_filter(
        self: "ImplMixin[Any, T] | ListMixin[T]",
        context: Context,  # noqa: ARG002 - part of the hook signature, for overrides to use
        query: ListQuery,
        records: ListRecords,
    ) -> ListRecords:
        """
        Narrows `records` to those the filter accepts, in memory: by a `make_filter_model` declaration,
        otherwise through `filter_list`. An override filtering in the backend calls
        `query.mark_applied("filter")` so this default skips the work.
        """
        if not query.has_filter or not query.needs("filter"):
            return records

        declared = filters_from(query.fltr)
        combined = filter_set_for(query)
        if combined:
            records = combined.apply(await self.land(query, records))

        # A hand-made filter model carries no declaration and goes through filter_list.
        if query.fltr is not None and declared is None:
            materialized = await self.land(query, records)
            filtered = await self.filter_list(query.fltr, materialized)
            # The default filter_list returns None; answering with null would hide the missing override.
            records = materialized if filtered is None else filtered
        return records

    async def apply_sort(
        self: "ImplMixin[Any, T] | ListMixin[T]",
        context: Context,  # noqa: ARG002 - part of the hook signature, for overrides to use
        query: ListQuery,
        records: ListRecords,
    ) -> ListRecords:
        """
        Orders `records`. Override to sort in the backend and mark the stage applied; the default
        delegates to the `sort_list` hook.
        """
        if not query.has_sort or not query.needs("sort"):
            return records
        return await self.sort_list(query.sort, await self.land(query, records))

    async def land(self: "ImplMixin[Any, T] | ListMixin[T]", query: ListQuery, records: ListRecords) -> list:
        """
        Materialises the source and converts it to the response model, which in-memory filters are
        declared against. Idempotent (marks the "conversion" stage); `to_record` must therefore accept
        an already-converted record.
        """
        materialized = await materialize(records)
        if query.needs("conversion"):
            query.mark_applied("conversion")
            return self._to_records(materialized)
        return materialized

    async def _prepare_cursor(self, context: Context, query: ListQuery) -> None:
        """
        Rewrites the ordering to the cursor keys (client sort plus primary key), reversed when reading
        backwards, and adds the cursor predicate to the query's filters.
        """
        keys = cursor_keys(query.sort, self.pk_field_name)
        fingerprint_value = fingerprint(keys, query.fltr)
        state = None
        if query.cursor:
            try:
                state = decode_cursor(query.cursor, keys, fingerprint_value, self._cursor_annotations())
            except CursorError as error:
                # A client error (typically a stale cursor after a sort change), not a server one.
                raise CursorRequestError(error) from None
            values = {name: await self._sort_value(context, name) for name, _ in keys}
            query.extra_filters.append(
                make_predicate(state, keys, self.nulls_first, lambda name, value: values[name](value))
            )

        backwards = bool(state and state.backwards)
        query.sort = [
            SortStateColumn(
                column_name=name,
                direction=SortDirection.desc if descending != backwards else SortDirection.asc,
            )
            for name, descending in keys
        ]
        query._cursor_keys = keys
        query._cursor_query = fingerprint_value
        query._cursor_backwards = backwards

    def _cursor_annotations(self) -> dict[str, Any]:
        """The response model's field types, to coerce cursor values from JSON (e.g. numbers, not strings)."""
        model = getattr(self, "schema", None)
        if model is None or not hasattr(model, "model_fields"):
            return {}
        return {name: field_info.annotation for name, field_info in model.model_fields.items()}

    def _cursor_anchors(self, results: list, keys: CursorKeys, fingerprint_value: str) -> dict[str, str | None]:
        """
        Cursors from the page's edge rows: exclusive `next`/`previous`, and inclusive `first`/`last`,
        which repeat their row but survive inserts at that edge (for polling a live list).
        """
        if not results or not keys:
            return dict.fromkeys(("next", "previous", "first", "last"))

        head = position_of(results[0], keys)
        tail = position_of(results[-1], keys)
        return {
            "next": CursorState(tail, backwards=False, inclusive=False, query=fingerprint_value).encode(),
            "previous": CursorState(head, backwards=True, inclusive=False, query=fingerprint_value).encode(),
            "first": CursorState(head, backwards=True, inclusive=True, query=fingerprint_value).encode(),
            "last": CursorState(tail, backwards=False, inclusive=True, query=fingerprint_value).encode(),
        }

    async def _cursor_page(self, query: ListQuery, records: ListRecords) -> "CursorPage[T]":
        page, has_more = await self.take_page(query, records)
        backwards = getattr(query, "_cursor_backwards", False)
        if backwards:
            # The query ran reversed; return the page in reading order.
            page = list(reversed(page))
        results = page if not query.needs("conversion") else self._to_records(page)

        keys = getattr(query, "_cursor_keys", ())
        anchors = self._cursor_anchors(results, keys, getattr(query, "_cursor_query", ""))

        # Reading backwards, "more in the reading direction" means more *before* the page.
        has_more_forward = has_more if not backwards else bool(query.cursor)
        has_previous = bool(query.cursor) if not backwards else has_more

        return CursorPage[_item_type(type(self))](
            results=results,
            limit=query.limit,
            has_more=has_more_forward,
            has_previous=has_previous,
            next=anchors["next"] if has_more_forward else None,
            previous=anchors["previous"] if has_previous else None,
            first=anchors["first"],
            last=anchors["last"],
        )

    async def apply_pagination(
        self: "ImplMixin[Any, T] | ListMixin[T]",
        context: Context,  # noqa: ARG002 - part of the hook signature, for overrides to use
        query: ListQuery,
        records: ListRecords,
    ) -> "list[T] | PaginatedList[T]":
        """
        Cuts one page out of `records` (or returns all for the plain shape) and converts only that page
        to the response model, unless an earlier in-memory stage already did.
        """
        if query.shape == "cursor":
            return await self._cursor_page(query, records)
        if not query.is_paginated:
            # A plain list: FastAPI validates it into the declared RootModel; direct callers get a list.
            return await self.land(query, records)

        count = await self.count_records(context, query, records)
        page, has_more = await self.take_page(query, records)
        # Already converted if an in-memory stage had to land the source earlier; see land().
        results = page if not query.needs("conversion") else self._to_records(page)
        return PaginatedList[_item_type(type(self))](
            results=results,
            offset=query.offset,
            limit=query.limit,
            count=count,
            has_more=has_more,
            has_previous=query.offset > 0,
        )

    async def take_page(
        self: "ImplMixin[Any, T] | ListMixin[T]", query: ListQuery, records: ListRecords
    ) -> tuple[list, bool]:
        """
        Reads one page out of `records`, and whether anything follows it. The default walks past `offset`
        rows; a backend with LIMIT/OFFSET overrides it and marks the "pagination" stage applied.
        """
        return await take_page(records, query.offset, query.limit)

    async def count_records(
        self: "ImplMixin[Any, T] | ListMixin[T]",
        context: Context,  # noqa: ARG002 - part of the hook signature, for overrides to use
        query: ListQuery,
        records: ListRecords,
    ) -> int | None:
        """
        Total record count, or None when unknown without draining the source (a generator) or for the
        cursor shape. Override where counting is cheap (e.g. `queryset.acount()`).
        """
        if query.shape == "cursor":
            return None
        return len(records) if isinstance(records, (list, tuple)) else None

    def to_record(self, raw: Any) -> T:
        """
        Converts one backend row into the response model; identity by default. Synchronous: per-row I/O
        belongs in `perform_list` as prefetching.
        """
        return raw

    def _to_records(self, rows: list) -> list:
        """Applies `to_record` to `rows`, skipping the pass when `to_record` is not overridden."""
        if type(self).to_record is ListMixin.to_record:
            return rows
        return [self.to_record(row) for row in rows]

    async def filter_list(self, fltr: TFilter, records: list[T]) -> list[T]:
        """In-memory filter hook for a hand-made filter model. No default implementation (returns None)."""

    async def collation_for(self, context: Context | None, column_name: str) -> Collation:  # noqa: ARG002
        """
        The collation of `column_name`'s strings in the in-memory sort and cursor. Returns `collation`;
        override for an order per column or per request. `context` is None when `sort_list` runs outside
        `get_list`.
        """
        return self.collation

    async def _sort_value(self, context: Context | None, column_name: str) -> Callable[[Any], Any]:
        """
        Maps a non-NULL value of `column_name` to the value the in-memory sort and cursor compare: a string
        to its collation key, anything else to itself. A primary key string keeps its raw value after the
        key, so distinct primary keys never compare equal and the cursor's key tuples stay unique.
        """
        sort_key = (await self.collation_for(context, column_name)).sort_key
        if column_name == getattr(self, "pk_field_name", None):
            return lambda value: (sort_key(value), value) if isinstance(value, str) else value
        return lambda value: sort_key(value) if isinstance(value, str) else value

    async def sort_list(self, sort: SortState, records: list[T]) -> list[T]:
        """
        In-memory sort hook. The default is a stable multi-key sort in the order of the cursor's
        `compare_in_order`, strings by `collation_for`, so the order and NULL placement match the cursor's.
        """
        context = _list_context.get()
        columns = [
            (col.column_name, col.direction == SortDirection.desc, await self._sort_value(context, col.column_name))
            for col in sort
        ]

        def key(name: str, sort_value: Callable[[Any], Any], record: T) -> Any:
            value = getattr(record, name, None)
            return None if value is None else sort_value(value)

        decorated = [([key(name, value, record) for name, _, value in columns], record) for record in records]
        try:
            ordered = list(decorated)
            # One stable pass per column, last column first; NULLs rank by `nulls_first`.
            for index in reversed(range(len(columns))):
                ordered.sort(
                    key=lambda item, i=index: ((item[0][i] is None) != self.nulls_first, item[0][i]),
                    reverse=columns[index][1],
                )
        except TypeError:
            # Incomparable values: compare_in_order treats them as equal.
            def compare(a: tuple[list, T], b: tuple[list, T]) -> int:
                for (_, descending, _), left, right in zip(columns, a[0], b[0], strict=True):
                    order = compare_in_order(left, right, descending, self.nulls_first)
                    if order != 0:
                        return order
                return 0

            ordered = sorted(decorated, key=functools.cmp_to_key(compare))
        return [record for _, record in ordered]


class PaginatedListMixin(ListMixin[T, TFilter], ABC):
    """Shorthand for `ListMixin` with `list_shape = "paginated"`."""

    list_shape = "paginated"


class CursorListMixin(ListMixin[T, TFilter], ABC):
    """Shorthand for `ListMixin` with `list_shape = "cursor"`."""

    list_shape = "cursor"


###################################################################################################
# RETRIEVE
###################################################################################################
class RetrieveMixin(ViewSetBase, Generic[K, T], ABC):
    """
    Retrieve a model instance.
    """

    __router = APIRouter()

    @final
    @__router.get("/{pk}", responses=NOT_FOUND_RESPONSE, response_description="The record.")
    async def retrieve(self: "ImplMixin[K, T] | RetrieveMixin[K, T]", context: Context, pk: K) -> T:
        """Read one record. 404 `fastapi-viewsets.not_found` for a missing record."""
        return await self.perform_retrieve(context, pk)


###################################################################################################
# UPDATE
###################################################################################################
class UpdateMixin(ViewSetBase, Generic[K, T], ABC):
    """
    Update a model instance.
    """

    __router = APIRouter()

    @final
    @__router.put("/{pk}", responses=NOT_FOUND_RESPONSE, response_description="The updated record.")
    async def update(self: "ImplMixin[K, T] | UpdateMixin[K, T]", context: Context, pk: K, data: T) -> T:
        """
        Replace every field of one record with the body. Answers the record as stored; 404
        `fastapi-viewsets.not_found` for a missing record.
        """
        return await self.perform_update(context, pk, data, partial=False)

    @final
    @__router.patch(
        "/{pk}", name="partial_update", responses=NOT_FOUND_RESPONSE, response_description="The updated record."
    )
    async def partial_update(self: "ImplMixin[K, T] | UpdateMixin[K, T]", context: Context, pk: K, data: T) -> T:
        """
        Write the fields the body states to one record; the other fields keep their values. Answers the
        record as stored; 404 `fastapi-viewsets.not_found` for a missing record.
        """
        return await self.perform_update(context, pk, data, partial=True)


class BulkOnlyUpdateMixin(ViewSetBase, Generic[K, T], ABC):
    """
    Update model instances in bulk.
    """

    __router = APIRouter()

    @final
    @__router.put(
        "bulk",
        responses=BULK_NOT_FOUND_RESPONSE,
        response_description="The updated records.",
        openapi_extra=BULK_UPDATE_BODY,
    )
    async def bulk_update(
        self: "ImplMixin[K, T] | BulkOnlyUpdateMixin[K, T]",
        context: Context,
        records: dict[K, T],
    ) -> list[T]:
        """
        Replace every field of the records of the keys in the body. Answers the records as stored; 404
        `fastapi-viewsets.not_found` when a key has no record.
        """
        return await self.perform_bulk_update(context, records, partial=False)

    @final
    @__router.patch(
        "bulk",
        name="bulk_partial_update",
        responses=BULK_NOT_FOUND_RESPONSE,
        response_description="The updated records.",
        openapi_extra=BULK_UPDATE_BODY,
    )
    async def bulk_partial_update(
        self: "ImplMixin[K, T] | BulkOnlyUpdateMixin[K, T]",
        context: Context,
        records: dict[K, T],
    ) -> list[T]:
        """
        Write the fields the body states to the records of its keys; the other fields keep their values.
        Answers the records as stored; 404 `fastapi-viewsets.not_found` when a key has no record.
        """
        return await self.perform_bulk_update(context, records, partial=True)


class BulkUpdateMixin(UpdateMixin[K, T], BulkOnlyUpdateMixin[K, T]):
    """
    Update model instances (single or bulk).
    """


###################################################################################################
# DELETE
###################################################################################################
class DestroyMixin(ViewSetBase, Generic[K, T], ABC):
    """
    Destroy a model instance.
    """

    __router = APIRouter()

    @final
    @__router.delete("/{pk}", responses=NOT_FOUND_RESPONSE, response_description="The primary key, mapped to null.")
    async def destroy(self: "ImplMixin[K, T] | DestroyMixin[K, T]", context: Context, pk: K) -> dict[K, None]:
        """Destroy one record. Answers `{pk: null}`; 404 `fastapi-viewsets.not_found` for a missing record."""
        return await self.perform_destroy(context, pk)


class BulkOnlyDestroyMixin(ViewSetBase, Generic[K, T], ABC):
    """
    Destroy model instances in bulk.
    """

    __router = APIRouter()

    @final
    @__router.delete(
        "bulk",
        response_description="Each primary key, mapped to null when destroyed or to the error otherwise.",
        openapi_extra=_body_description("The primary keys of the records to destroy."),
    )
    async def bulk_destroy(
        self: "ImplMixin[K, T] | BulkOnlyDestroyMixin[K, T]",
        context: Context,
        pk: list[K],
    ) -> dict[K, ApiErrorBody | None]:
        """
        Destroy the records of the keys in the body, each independently of the others. Answers 200 with an
        object keyed by pk: `null` for a destroyed record, the `ApiErrorBody` of the failure otherwise
        (`fastapi-viewsets.not_found` for a missing record). A failed key does not stop the others.
        """
        return await self.perform_bulk_destroy(context, pk)


class BulkDestroyMixin(DestroyMixin[K, T], BulkOnlyDestroyMixin[K, T]):
    """
    Destroy model instances (single or bulk).
    """


###################################################################################################
# LOOKUP
###################################################################################################
class LookupItem(BaseModel):
    """One choice of a lookup."""

    group: Any = Field(
        None,
        description="Group the choice is listed under; null for an ungrouped choice.",
        json_schema_extra={"anyOf": [{"type": "string"}, {"type": "integer"}, {"type": "null"}]},
    )
    pk: object = Field(
        description="Primary key of the record.",
        json_schema_extra={"anyOf": [{"type": "integer"}, {"type": "string"}]},
    )
    title: str = Field(description="Text shown for the choice.")
    icon: str | None = Field(None, description="Icon shown with the choice; null for none.")


class LookupFilter(BaseModel):
    """Default filter model for LookupMixin: a case-insensitive title search (`q`) and primary keys (`ids`)."""

    q: str | None = Field(None, description="Text the choice's title contains, case-insensitive. Omit for all choices.")
    ids: list[int | str] | None = Field(
        None,
        description="Primary keys of the choices to return, as a repeated key (`ids=1&ids=5`). Omit for all choices.",
    )


TLookupFilter = TypeVar("TLookupFilter", default=LookupFilter)
TLookupItem = TypeVar("TLookupItem", default=LookupItem)


TOTAL_COUNT_HEADER = "X-Total-Count"
"""The lookup response header with the number of matching choices; see `LookupMixin.lookup_limit`."""

_TOTAL_COUNT_RESPONSE = {
    200: {
        "headers": {
            TOTAL_COUNT_HEADER: {
                "description": (
                    "Number of choices matching the filter, sent when the viewset limits its lookup answer "
                    "(`lookup_limit`): a number, or `<cap>+` (e.g. `100+`) when more than `lookup_count_limit` "
                    "match. Absent when the number is unknown or not counted."
                ),
                "schema": {"type": "string", "pattern": "^[0-9]+\\+?$"},
            }
        }
    }
}


@dataclass
class LookupPage(Generic[TLookupItem]):
    """
    A lookup answer with the number of matching choices: `items` are sent as the body, `total` in
    `X-Total-Count` (no header when None), as `<total>+` when `total_capped`.
    """

    items: list[TLookupItem]
    total: int | None = None
    total_capped: bool = False

    @property
    def total_header(self) -> str | None:
        """The `X-Total-Count` value; None for no header."""
        if self.total is None:
            return None
        return f"{self.total}+" if self.total_capped else str(self.total)


class LookupMixin(ViewSetBase, Generic[TLookupFilter, TLookupItem], ABC):
    """
    `GET /lookup`: TLookupItem rows for select/autocomplete widgets, filtered by TLookupFilter's fields
    as query parameters. Pipeline: `perform_lookup` -> `apply_lookup_filter` -> `to_lookup_item`. The
    filter travels in `query.fltr`, never on the (singleton) viewset; answers in source order.
    """

    __router = APIRouter()

    lookup_limit: int | None = None
    """
    Most choices a search answers: the first ones after filtering, in source order; None for all. With a
    limit, the response carries `X-Total-Count`. A request with `ids` is not limited.
    """

    lookup_count_limit: int | None = 100
    """
    With `lookup_limit`, matches counted for `X-Total-Count` at most when more than `lookup_limit` match: more
    are reported as `<cap>+`. None counts all; 0 counts none and sends no header.
    """

    @abstractmethod
    async def perform_lookup(self, context: Context) -> ListRecords:
        """
        Returns the lookup source ordered by group, then text, in the source's collation. A lazy source
        lets an overridden `apply_lookup_filter` filter in the backend.
        """
        raise NotImplementedError("Method 'perform_lookup' must be implemented.")

    async def get_lookup(self, context: Context, query: ListQuery) -> list[TLookupItem] | LookupPage[TLookupItem]:
        """
        The lookup pipeline: source, filter, `limit_lookup` with `lookup_limit` (not for a filter with `ids`),
        conversion. Overridable as a whole; an override returns the items, or a `LookupPage` to send
        `X-Total-Count` with them.
        """
        records = await self.perform_lookup(context)
        records = await self.apply_lookup_filter(context, query, records)
        if self.lookup_limit is None or getattr(query.fltr, "ids", None) is not None:
            return await self.land_lookup(query, records)
        return await self.limit_lookup(context, query, records)

    async def limit_lookup(
        self,
        context: Context,  # noqa: ARG002 - part of the hook signature, for overrides to use
        query: ListQuery,
        records: ListRecords,
    ) -> LookupPage[TLookupItem]:
        """
        The first `lookup_limit` items of the filtered `records` and their number, counted in memory over
        the whole materialised source. A backend with a lazy source overrides it to read and count in
        its store.
        """
        items = await self.land_lookup(query, records)
        limit = self.lookup_limit
        return await self.lookup_page(items[:limit], len(items) > limit, lambda cap: _counted(items, cap))

    async def lookup_page(
        self,
        items: list[TLookupItem],
        has_more: bool,
        count: Callable[[int | None], Awaitable[int | None]],
    ) -> LookupPage[TLookupItem]:
        """
        `items` with their total: `len(items)` without more, else `await count(cap)`, which counts at most
        `cap` matches (None: all). `lookup_count_limit` + 1 is passed as `cap`, so a counted result above
        `lookup_count_limit` is reported as `<lookup_count_limit>+`; 0 counts nothing.
        """
        count_limit = self.lookup_count_limit
        if count_limit == 0:
            return LookupPage(items=items)
        if not has_more:
            return LookupPage(items=items, total=len(items))
        total = await count(None if count_limit is None else count_limit + 1)
        if total is not None and count_limit is not None and total > count_limit:
            return LookupPage(items=items, total=count_limit, total_capped=True)
        return LookupPage(items=items, total=total)

    async def apply_lookup_filter(
        self,
        context: Context,  # noqa: ARG002 - part of the hook signature, for overrides to use
        query: ListQuery,
        records: ListRecords,
    ) -> ListRecords:
        """
        Narrows `records` in memory: by a `make_filter_model` declaration, otherwise through
        `filter_lookup`. An override filtering in the backend calls `query.mark_applied("filter")`.
        """
        if not query.has_filter or not query.needs("filter"):
            return records

        items = await self.land_lookup(query, records)
        declared = filters_from(query.fltr)
        if declared is not None:
            return declared.apply(items)
        filtered = await self.filter_lookup(query.fltr, items)
        return items if filtered is None else filtered

    async def filter_lookup(self, fltr: TLookupFilter, items: list[TLookupItem]) -> list[TLookupItem]:
        """
        In-memory filter hook of a hand-written filter model, called with the converted items.
        The default keeps the items matching both `fltr.q`, a case-insensitive substring of the item's
        `title`, and `fltr.ids`, compared as strings with `str(item.pk)`; an unset field does not filter.
        """
        q = getattr(fltr, "q", None)
        ids = getattr(fltr, "ids", None)
        if q is not None:
            needle = q.lower()
            items = [item for item in items if needle in str(getattr(item, "title", "")).lower()]
        if ids is not None:
            wanted = {str(pk) for pk in ids}
            items = [item for item in items if (pk := getattr(item, "pk", None)) is not None and str(pk) in wanted]
        return items

    def to_lookup_item(self, raw: Any) -> TLookupItem:
        """Converts one source row into TLookupItem; identity by default."""
        return raw

    async def land_lookup(self, query: ListQuery, records: ListRecords) -> list[TLookupItem]:
        """Materialises the source and converts it with `to_lookup_item`; idempotent per request."""
        materialized = await materialize(records)
        if query.needs("conversion"):
            query.mark_applied("conversion")
            if type(self).to_lookup_item is not LookupMixin.to_lookup_item:
                return [self.to_lookup_item(row) for row in materialized]
        return materialized

    @final
    @__router.get("lookup", responses=_TOTAL_COUNT_RESPONSE, response_description="The choices.")
    async def lookup(
        self: "LookupMixin",
        context: Context,
        fltr: Annotated[TLookupFilter, Query()] = None,
    ) -> ViewSetResult[list[TLookupItem]]:
        """
        Choices for a select or autocomplete input, filtered by the query parameters, in the source's order.
        A viewset with `lookup_limit` answers at most that many and sends `X-Total-Count`.
        """
        answer = await self.get_lookup(context, build_list_query(fltr, None))
        if not isinstance(answer, LookupPage):
            # A plain list stays the result, also for a direct call of the endpoint.
            return answer
        total = answer.total_header
        return ViewSetResult(body=answer.items, headers={} if total is None else {TOTAL_COUNT_HEADER: total})


async def _counted(items: list, cap: int | None) -> int:
    """The number of `items`, at most `cap` (None: no cap)."""
    return len(items) if cap is None else min(len(items), cap)


###################################################################################################
# COMBINED VIEWSET MIXINS
###################################################################################################
class ReadOnlyViewSetMixin(ListMixin[T], RetrieveMixin[K, T], Generic[K, T], ABC):
    """
    Read-only viewset. Provides 'list' and 'retrieve' actions.
    """


class ViewSetMixin(
    Generic[K, T, TFilter],
    CreateMixin[K, T],
    ListMixin[T, TFilter],
    RetrieveMixin[K, T],
    UpdateMixin[K, T],
    DestroyMixin[K, T],
    ABC,
):
    """
    Standard full viewset. Provides 'create', 'list', 'retrieve', 'update', 'partial_update' and 'destroy' actions.
    """


class BulkViewSetMixin(
    Generic[K, T, TFilter],
    BulkCreateMixin[K, T],
    ListMixin[T, TFilter],
    RetrieveMixin[K, T],
    BulkUpdateMixin[K, T],
    BulkDestroyMixin[K, T],
    ABC,
):
    """
    Full viewset with bulk support. Provides 'create', 'bulk_create', 'list', 'retrieve', 'update', 'partial_update',
    'bulk_update', 'bulk_partial_update', 'destroy' and 'bulk_destroy' actions.
    """
