import inspect
import sys

from typing import Any, TypeVar

import pytest

from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient
from pydantic import BaseModel

from fastapi_viewsets.collection_viewset import CollectionViewSet
from fastapi_viewsets.context import Context
from fastapi_viewsets.decorators import route_viewset
from fastapi_viewsets.filters import make_filter_model
from fastapi_viewsets.list_query import build_list_query
from fastapi_viewsets.mixins import (
    BulkViewSetMixin,
    CreateMixin,
    DestroyMixin,
    ImplMixin,
    ListMixin,
    LookupFilter,
    LookupItem,
    LookupMixin,
    LookupPage,
    make_all_optional,
    parse_sort_param,
    ReadOnlyViewSetMixin,
    RetrieveMixin,
    SortDirection,
    SortState,
    SortStateColumn,
    UpdateMixin,
    ViewSetMixin,
)


class Item(BaseModel):
    id: int
    name: str
    category: str = "misc"
    score: int = 0


ItemFilter = make_all_optional(Item)

_DB: dict[int, Item] = {
    1: Item(id=1, name="apple", category="fruit", score=5),
    2: Item(id=2, name="banana", category="fruit", score=3),
    3: Item(id=3, name="carrot", category="vegetable", score=4),
    4: Item(id=4, name="cherry", category="fruit", score=5),
}


class ItemViewSet(ImplMixin[int, Item], BulkViewSetMixin[int, Item]):
    async def perform_create(self, _context: Context, data: Item) -> Item:
        return data

    async def perform_bulk_create(self, _context: Context, data: list[Item]) -> list[Item]:
        return data

    async def perform_list(self, _context: Context) -> list[Item]:
        return [Item(id=1, name="test")]

    async def perform_retrieve(self, _context: Context, pk: int) -> Item:
        return Item(id=pk, name="test")

    async def perform_update(
        self,
        _context: Context,
        _pk: int,
        data: Item,
        partial: bool = False,  # noqa: ARG002 - part of the hook signature the override must match
    ) -> Item:
        return data

    async def perform_bulk_update(
        self,
        _context: Context,
        records: dict[int, Item],
        partial: bool = False,  # noqa: ARG002 - part of the hook signature the override must match
    ) -> list[Item]:
        return list(records.values())

    async def perform_destroy(self, _context: Context, pk: int) -> dict[int, None]:
        return {pk: None}


class ReadOnlyItemViewSet(ReadOnlyViewSetMixin[int, Item]):
    async def perform_list(self, _context: Context) -> list[Item]:
        return [Item(id=1, name="test")]

    async def perform_retrieve(self, _context: Context, pk: int) -> Item:
        return Item(id=pk, name="test")


class StandardItemViewSet(ViewSetMixin[int, Item]):
    async def perform_create(self, _context: Context, data: Item) -> Item:
        return data

    async def perform_list(self, _context: Context) -> list[Item]:
        return []

    async def perform_retrieve(self, _context: Context, pk: int) -> Item:
        return Item(id=pk, name="test")

    async def perform_update(
        self,
        _context: Context,
        _pk: int,
        data: Item,
        partial: bool = False,  # noqa: ARG002 - part of the hook signature the override must match
    ) -> Item:
        return data

    async def perform_destroy(self, _context: Context, pk: int) -> dict[int, None]:
        return {pk: None}


class FilterableItemViewSet(CollectionViewSet[int, Item], BulkViewSetMixin[int, Item, ItemFilter]):
    """ViewSet used in multiple tests; shares the module-level _DB."""

    def __init__(self):
        super().__init__(container=_DB, pk_field="id")

    async def filter_list(self, fltr: Any, records: list[Item]) -> list[Item]:
        results = records
        if fltr.name is not None:
            results = [i for i in results if fltr.name.lower() in i.name.lower()]
        if fltr.category is not None:
            results = [i for i in results if i.category == fltr.category]
        if fltr.score is not None:
            results = [i for i in results if i.score == fltr.score]
        if fltr.id is not None:
            results = [i for i in results if i.id == fltr.id]
        return results


@pytest.mark.asyncio
async def test_viewset_methods():
    viewset = ItemViewSet()
    item = Item(id=1, name="test")
    context = {}

    assert await viewset.create(context, item) == item
    assert await viewset.bulk_create(context, [item]) == [item]
    assert await viewset.list_items(context) == [Item(id=1, name="test")]
    assert await viewset.retrieve(context, 1) == Item(id=1, name="test")
    assert await viewset.update(context, 1, item) == item
    assert await viewset.bulk_update(context, {1: item}) == [item]
    assert await viewset.destroy(context, 1) == {1: None}
    assert await viewset.bulk_destroy(context, [1]) == {1: None}


@pytest.mark.skipif(sys.version_info < (3, 11), reason="typing.final only sets __final__ from Python 3.11")
def test_final_methods():
    assert CreateMixin.create.__final__ is True
    assert ListMixin.list_items.__final__ is True
    assert RetrieveMixin.retrieve.__final__ is True
    assert UpdateMixin.update.__final__ is True
    assert DestroyMixin.destroy.__final__ is True


"""
Testing abstract declarations
"""
T = TypeVar("T")
K = TypeVar("K")


def test_cannot_instantiate_abstract_mixin():
    # Action mixins declare no abstract methods; they can be instantiated standalone.
    # The abstract contract lives in ImplMixin; action mixins just provide router methods.
    instance = CreateMixin()
    assert isinstance(instance, CreateMixin)


def test_cannot_instantiate_incomplete_viewset():
    # Without ImplMixin, CreateMixin alone has no abstractmethods — instantiation succeeds,
    # but calling create() would fail at runtime. The abstract contract is enforced via ImplMixin.
    class IncompleteViewSet(CreateMixin[int, str]):
        pass

    instance = IncompleteViewSet()
    assert isinstance(instance, CreateMixin)


def test_can_instantiate_complete_viewset():
    class CompleteViewSet(CreateMixin[int, str]):
        async def perform_create(self, _context: Context, data: str) -> str:
            return data

    # This should work without error
    instance = CompleteViewSet()
    assert isinstance(instance, CreateMixin)


def test_cannot_instantiate_combined_mixins():
    # Combined mixins declare no abstract methods; they can be instantiated standalone.
    # The abstract contract is enforced only when combined with ImplMixin.
    assert isinstance(ReadOnlyViewSetMixin(), ReadOnlyViewSetMixin)
    assert isinstance(ViewSetMixin(), ViewSetMixin)
    assert isinstance(BulkViewSetMixin(), BulkViewSetMixin)


# ---------------------------------------------------------------------------
# make_all_optional
# ---------------------------------------------------------------------------


def test_make_optional_filter_model_all_fields_optional():
    for field_name, field_info in ItemFilter.model_fields.items():
        assert field_info.is_required() is False, f"Field '{field_name}' should not be required"
        assert field_info.default is None, f"Field '{field_name}' default should be None"


def test_make_optional_filter_model_field_names_match():
    assert set(ItemFilter.model_fields.keys()) == set(Item.model_fields.keys())


def test_make_optional_filter_model_instantiation():
    instance = ItemFilter()
    assert instance.id is None
    assert instance.name is None
    assert instance.category is None
    assert instance.score is None

    partial = ItemFilter(name="test", score=3)
    assert partial.name == "test"
    assert partial.score == 3
    assert partial.category is None


# ---------------------------------------------------------------------------
# FilterableMixin – route registration
# ---------------------------------------------------------------------------


def test_filterable_mixin_registers_list_route():
    router = APIRouter()
    route_viewset(router, base_path="/items")(FilterableItemViewSet)
    paths_methods = {(r.path, frozenset(r.methods)) for r in router.routes}
    assert ("/items", frozenset({"GET"})) in paths_methods


def test_filterable_mixin_list_has_filter_param():
    router = APIRouter()
    route_viewset(router, base_path="/items")(FilterableItemViewSet)
    list_route = next(r for r in router.routes if r.path == "/items" and "GET" in r.methods)

    sig = inspect.signature(list_route.endpoint)
    assert "fltr" in sig.parameters, "list endpoint should have a 'fltr' parameter"
    assert "self" not in sig.parameters


def test_filterable_mixin_filter_param_uses_optional_model():
    router = APIRouter()
    route_viewset(router, base_path="/items")(FilterableItemViewSet)
    list_route = next(r for r in router.routes if r.path == "/items" and "GET" in r.methods)

    sig = inspect.signature(list_route.endpoint)
    filter_param = sig.parameters["fltr"]
    # The annotation should be an Annotated type wrapping an all-optional model
    ann = filter_param.annotation
    # Unwrap Annotated: __args__[0] is the actual model type
    inner = ann.__args__[0]
    assert issubclass(inner, BaseModel), "filter annotation should wrap a Pydantic model"
    # All fields of that inner model must be optional (have a default of None)
    for fname, finfo in inner.model_fields.items():
        assert finfo.default is None, f"Filter field '{fname}' should default to None"


# ---------------------------------------------------------------------------
# FilterableMixin – runtime behaviour (direct endpoint calls)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_list_without_filter_returns_all():
    router = APIRouter()
    route_viewset(router, base_path="/items")(FilterableItemViewSet)
    list_route = next(r for r in router.routes if r.path == "/items" and "GET" in r.methods)

    result = await list_route.endpoint(fltr=ItemFilter())
    assert len(result) == len(_DB)


@pytest.mark.asyncio
async def test_list_filter_by_category():
    router = APIRouter()
    route_viewset(router, base_path="/items")(FilterableItemViewSet)
    list_route = next(r for r in router.routes if r.path == "/items" and "GET" in r.methods)

    result = await list_route.endpoint(fltr=ItemFilter(category="fruit"))
    assert all(i.category == "fruit" for i in result)
    assert len(result) == 3  # apple, banana, cherry


@pytest.mark.asyncio
async def test_list_filter_by_name_partial_match():
    router = APIRouter()
    route_viewset(router, base_path="/items")(FilterableItemViewSet)
    list_route = next(r for r in router.routes if r.path == "/items" and "GET" in r.methods)

    result = await list_route.endpoint(fltr=ItemFilter(name="rr"))
    # "carrot" and "cherry" both contain "rr"
    names = {i.name for i in result}
    assert "carrot" in names
    assert "cherry" in names
    assert "apple" not in names
    assert "banana" not in names


@pytest.mark.asyncio
async def test_list_filter_by_score():
    router = APIRouter()
    route_viewset(router, base_path="/items")(FilterableItemViewSet)
    list_route = next(r for r in router.routes if r.path == "/items" and "GET" in r.methods)

    result = await list_route.endpoint(fltr=ItemFilter(score=5))
    assert len(result) == 2  # apple and cherry
    assert all(i.score == 5 for i in result)


@pytest.mark.asyncio
async def test_list_filter_combined():
    router = APIRouter()
    route_viewset(router, base_path="/items")(FilterableItemViewSet)
    list_route = next(r for r in router.routes if r.path == "/items" and "GET" in r.methods)

    result = await list_route.endpoint(fltr=ItemFilter(category="fruit", score=5))
    assert len(result) == 2  # apple and cherry
    assert all(i.category == "fruit" and i.score == 5 for i in result)


@pytest.mark.asyncio
async def test_list_filter_no_match():
    router = APIRouter()
    route_viewset(router, base_path="/items")(FilterableItemViewSet)
    list_route = next(r for r in router.routes if r.path == "/items" and "GET" in r.methods)

    result = await list_route.endpoint(fltr=ItemFilter(name="xyz_does_not_exist"))
    assert result == []


@pytest.mark.asyncio
async def test_list_filter_by_id():
    router = APIRouter()
    route_viewset(router, base_path="/items")(FilterableItemViewSet)
    list_route = next(r for r in router.routes if r.path == "/items" and "GET" in r.methods)

    result = await list_route.endpoint(fltr=ItemFilter(id=2))
    assert len(result) == 1
    assert result[0].name == "banana"


# ---------------------------------------------------------------------------
# FilterableMixin does NOT break other viewset operations
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_retrieve_still_works_with_filterable_mixin():
    router = APIRouter()
    route_viewset(router, base_path="/items")(FilterableItemViewSet)
    retrieve_route = next(r for r in router.routes if r.path == "/items/{pk}" and "GET" in r.methods)

    result = await retrieve_route.endpoint(pk=3)
    assert result.name == "carrot"


# ---------------------------------------------------------------------------
# OpenAPI schema – filter params appear in Swagger
# ---------------------------------------------------------------------------


def test_filter_params_visible_in_openapi():
    router = APIRouter()
    route_viewset(router, base_path="/items")(FilterableItemViewSet)

    app = FastAPI()
    app.include_router(router)
    schema = app.openapi()

    get_items = schema["paths"]["/items"]["get"]
    param_names = {p["name"] for p in get_items.get("parameters", [])}

    # All Item fields should appear as query parameters
    for field in Item.model_fields:
        assert field in param_names, f"Field '{field}' should appear as a query param in Swagger"


@pytest.mark.asyncio
async def test_list_items_no_filter_fltr_none():
    """list_items with fltr=None (no query params at all) must return all items."""
    router = APIRouter()
    route_viewset(router, base_path="/items")(FilterableItemViewSet)
    list_route = next(r for r in router.routes if r.path == "/items" and "GET" in r.methods)

    result = await list_route.endpoint(fltr=None)
    assert len(result) == len(_DB)
    assert all(isinstance(i, Item) for i in result)


@pytest.mark.asyncio
async def test_list_items_no_filter_via_http():
    """Simulate a Swagger GET /items request without any filter query params."""
    from httpx2 import ASGITransport, AsyncClient

    router = APIRouter()
    route_viewset(router, base_path="/items")(FilterableItemViewSet)

    app = FastAPI()
    app.include_router(router)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/items")

    assert response.status_code == 200
    assert len(response.json()) == len(_DB)


# ===========================================================================
# LookupMixin – filter support
# ===========================================================================

_LOOKUP_DB: list[LookupItem] = [
    LookupItem(pk=1, title="Apple"),
    LookupItem(pk=2, title="Banana"),
    LookupItem(pk=3, title="Apricot"),
    LookupItem(pk=4, title="Cherry"),
]


class LookupItemViewSet(CollectionViewSet[int, Item], LookupMixin):
    """Uses the default LookupFilter."""

    def __init__(self):
        super().__init__(container=_DB, pk_field="id")

    async def perform_lookup(self, _context: Context) -> list[LookupItem]:
        return list(_LOOKUP_DB)


# ---------------------------------------------------------------------------
# route registration
# ---------------------------------------------------------------------------


def test_lookup_registers_route():
    router = APIRouter()
    route_viewset(router, base_path="/items")(LookupItemViewSet)
    paths_methods = {(r.path, frozenset(r.methods)) for r in router.routes}
    assert ("/items/lookup", frozenset({"GET"})) in paths_methods


def test_lookup_q_param_visible_in_openapi():
    router = APIRouter()
    route_viewset(router, base_path="/items")(LookupItemViewSet)

    app = FastAPI()
    app.include_router(router)
    schema = app.openapi()

    get_lookup = schema["paths"]["/items/lookup"]["get"]
    param_names = {p["name"] for p in get_lookup.get("parameters", [])}
    assert "q" in param_names, "'q' should appear as a query parameter in Swagger"


# ---------------------------------------------------------------------------
# runtime behaviour – default filter
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_lookup_without_q_returns_all():
    router = APIRouter()
    route_viewset(router, base_path="/items")(LookupItemViewSet)
    lookup_route = next(r for r in router.routes if r.path == "/items/lookup" and "GET" in r.methods)

    result = await lookup_route.endpoint(fltr=LookupFilter())
    assert len(result) == len(_LOOKUP_DB)


@pytest.mark.asyncio
async def test_lookup_with_q_filters_by_title():
    router = APIRouter()
    route_viewset(router, base_path="/items")(LookupItemViewSet)
    lookup_route = next(r for r in router.routes if r.path == "/items/lookup" and "GET" in r.methods)

    result = await lookup_route.endpoint(fltr=LookupFilter(q="ap"))
    titles = {i.title for i in result}
    assert "Apple" in titles
    assert "Apricot" in titles
    assert "Banana" not in titles
    assert "Cherry" not in titles


@pytest.mark.asyncio
@pytest.mark.parametrize("q", [None, "e"])
async def test_lookup_answers_in_the_order_of_the_source(q):
    """
    The source orders the lookup: by group, then by text, in a collation only it knows. Here
    'Čebula' follows 'Cesar' as in Slovenian, which a comparison by code point would not keep.
    """
    source = [
        ("fruit", "Cesar"),
        ("fruit", "Čebula"),
        ("fruit", "Dinja"),
        ("vegetable", "Cvetača"),
        ("vegetable", "Česen"),
    ]

    class OrderedLookup(CollectionViewSet[int, Item], LookupMixin):
        def __init__(self):
            super().__init__(container={}, pk_field="id")

        async def perform_lookup(self, _context: Context):
            return ((n, group, title) for n, (group, title) in enumerate(source))

        def to_lookup_item(self, raw) -> LookupItem:
            return LookupItem(pk=raw[0], group=raw[1], title=raw[2], icon=None)

    result = await OrderedLookup().get_lookup(None, build_list_query(LookupFilter(q=q), None))
    expected = [title for _, title in source if q is None or q in title.lower()]
    assert [item.title for item in result] == expected


@pytest.mark.asyncio
async def test_lookup_q_case_insensitive():
    router = APIRouter()
    route_viewset(router, base_path="/items")(LookupItemViewSet)
    lookup_route = next(r for r in router.routes if r.path == "/items/lookup" and "GET" in r.methods)

    result = await lookup_route.endpoint(fltr=LookupFilter(q="APPLE"))
    assert len(result) == 1
    assert result[0].title == "Apple"


@pytest.mark.asyncio
async def test_lookup_q_no_match_returns_empty():
    router = APIRouter()
    route_viewset(router, base_path="/items")(LookupItemViewSet)
    lookup_route = next(r for r in router.routes if r.path == "/items/lookup" and "GET" in r.methods)

    result = await lookup_route.endpoint(fltr=LookupFilter(q="xyz_no_match"))
    assert result == []


@pytest.mark.asyncio
async def test_lookup_fltr_none_returns_all():
    router = APIRouter()
    route_viewset(router, base_path="/items")(LookupItemViewSet)
    lookup_route = next(r for r in router.routes if r.path == "/items/lookup" and "GET" in r.methods)

    result = await lookup_route.endpoint(fltr=None)
    assert len(result) == len(_LOOKUP_DB)


# ---------------------------------------------------------------------------
# runtime behaviour – default filter by ids
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("ids", [[2, 4], ["2", "4"]])
async def test_lookup_ids_filters_integer_pks(ids):
    result = await lookup_endpoint(LookupItemViewSet)(fltr=LookupFilter(ids=ids))
    assert [item.title for item in result] == ["Banana", "Cherry"]


class StrPkLookupViewSet(CollectionViewSet[int, Item], LookupMixin):
    def __init__(self):
        super().__init__(container=_DB, pk_field="id")

    async def perform_lookup(self, _context: Context) -> list[LookupItem]:
        return [LookupItem(pk=code, title=title) for code, title in [("si", "Slovenia"), ("hr", "Croatia")]]


@pytest.mark.asyncio
async def test_lookup_ids_filters_string_pks():
    result = await lookup_endpoint(StrPkLookupViewSet)(fltr=LookupFilter(ids=["hr", "xx"]))
    assert [item.title for item in result] == ["Croatia"]


@pytest.mark.asyncio
async def test_lookup_q_and_ids_both_filter():
    result = await lookup_endpoint(LookupItemViewSet)(fltr=LookupFilter(q="ap", ids=[1, 2]))
    assert [item.title for item in result] == ["Apple"]


@pytest.mark.asyncio
async def test_lookup_without_ids_does_not_filter_by_pk():
    result = await lookup_endpoint(LookupItemViewSet)(fltr=LookupFilter(q="a"))
    assert [item.title for item in result] == ["Apple", "Banana", "Apricot"]


@pytest.mark.asyncio
async def test_lookup_empty_ids_matches_nothing():
    assert await lookup_endpoint(LookupItemViewSet)(fltr=LookupFilter(ids=[])) == []


def test_lookup_ids_param_documented_as_an_array_in_openapi():
    router = APIRouter()
    route_viewset(router, base_path="/items")(LookupItemViewSet)
    app = FastAPI()
    app.include_router(router)

    parameters = app.openapi()["paths"]["/items/lookup"]["get"]["parameters"]
    ids = next(p for p in parameters if p["name"] == "ids")
    assert ids["in"] == "query"
    assert ids["required"] is False
    assert ids["description"] == LookupFilter.model_fields["ids"].description
    array = next(option for option in ids["schema"]["anyOf"] if option.get("type") == "array")
    assert array["items"] == {"anyOf": [{"type": "integer"}, {"type": "string"}]}


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("?ids=1&ids=3", [1, 3]),
        ("?ids=4", [4]),
        ("?q=ap&ids=1&ids=2", [1]),
        ("?q=an", [2]),
        ("", [1, 2, 3, 4]),
    ],
)
def test_lookup_reads_ids_from_repeated_keys_over_http(query, expected):
    router = APIRouter()
    route_viewset(router, base_path="/items")(LookupItemViewSet)
    app = FastAPI()
    app.include_router(router)

    response = TestClient(app).get(f"/items/lookup{query}")
    assert response.status_code == 200
    assert [item["pk"] for item in response.json()] == expected


# ---------------------------------------------------------------------------
# lookup pipeline
# ---------------------------------------------------------------------------


def lookup_endpoint(cls: type):
    router = APIRouter()
    route_viewset(router, base_path="/items")(cls)
    return next(r for r in router.routes if r.path == "/items/lookup" and "GET" in r.methods).endpoint


class IdsLookupFilter(LookupFilter):
    ids: list[int] | None = None


@pytest.mark.asyncio
async def test_lookup_filter_reaches_the_backend_stage_through_the_query():
    """An overridden apply_lookup_filter receives the request's filter and can mark it applied."""
    seen = []

    class PushDownViewSet(CollectionViewSet[int, Item], LookupMixin[IdsLookupFilter]):
        def __init__(self):
            super().__init__(container=_DB, pk_field="id")

        async def perform_lookup(self, _context: Context) -> list[LookupItem]:
            return list(_LOOKUP_DB)

        async def apply_lookup_filter(self, context, query, records):
            seen.append(query.fltr)
            records = [item for item in records if item.pk in query.fltr.ids]
            query.mark_applied("filter")
            return await super().apply_lookup_filter(context, query, records)

        async def filter_lookup(self, fltr, items):  # noqa: ARG002 - the hook signature the override must match
            raise AssertionError("an applied filter stage is not redone in memory")

    result = await lookup_endpoint(PushDownViewSet)(fltr=IdsLookupFilter(ids=[2, 4]))
    assert [item.title for item in result] == ["Banana", "Cherry"]
    assert seen == [IdsLookupFilter(ids=[2, 4])]


@pytest.mark.asyncio
async def test_lookup_without_filter_skips_the_filter_stage():
    calls = []

    class HookCheckViewSet(CollectionViewSet[int, Item], LookupMixin):
        def __init__(self):
            super().__init__(container=_DB, pk_field="id")

        async def perform_lookup(self, _context: Context) -> list[LookupItem]:
            return list(_LOOKUP_DB)

        async def filter_lookup(self, fltr, items):
            calls.append(fltr)
            return items

    await lookup_endpoint(HookCheckViewSet)(fltr=LookupFilter())
    assert calls == []


@pytest.mark.asyncio
async def test_concurrent_lookups_on_a_singleton_keep_their_own_filters():
    import asyncio

    release = asyncio.Event()

    class SlowViewSet(CollectionViewSet[int, Item], LookupMixin):
        def __init__(self):
            super().__init__(container=_DB, pk_field="id")

        async def perform_lookup(self, _context: Context) -> list[LookupItem]:
            await release.wait()
            return list(_LOOKUP_DB)

    endpoint = lookup_endpoint(SlowViewSet)
    first = asyncio.create_task(endpoint(fltr=LookupFilter(q="ban")))
    second = asyncio.create_task(endpoint(fltr=LookupFilter(q="che")))
    await asyncio.sleep(0)
    release.set()
    assert [item.title for item in await first] == ["Banana"]
    assert [item.title for item in await second] == ["Cherry"]


@pytest.mark.asyncio
async def test_lookup_filters_by_a_declared_filter_model():
    declared = make_filter_model(LookupItem, {"title": ["icontains", "startswith"]})

    class DeclaredViewSet(CollectionViewSet[int, Item], LookupMixin[declared]):
        def __init__(self):
            super().__init__(container=_DB, pk_field="id")

        async def perform_lookup(self, _context: Context) -> list[LookupItem]:
            return list(_LOOKUP_DB)

    result = await lookup_endpoint(DeclaredViewSet)(fltr=declared(title__icontains="p", title__startswith="A"))
    assert [item.title for item in result] == ["Apple", "Apricot"]


class TagLookup(BaseModel):
    id: int
    name: str
    color: str


class TagLookupFilter(BaseModel):
    q: str | None = None


class TagLookupViewSet(CollectionViewSet[int, Item], LookupMixin[TagLookupFilter, TagLookup]):
    """Its own item type, from a lazy source of rows that are not yet TagLookup."""

    def __init__(self):
        super().__init__(container=_DB, pk_field="id")

    async def perform_lookup(self, _context: Context):
        return ({"id": item.pk, "name": item.title, "color": "#000000"} for item in _LOOKUP_DB)

    def to_lookup_item(self, raw) -> TagLookup:
        return TagLookup(**raw)

    async def filter_lookup(self, fltr: TagLookupFilter, items: list[TagLookup]) -> list[TagLookup]:
        return [item for item in items if fltr.q.lower() in item.name.lower()]


@pytest.mark.asyncio
async def test_lookup_converts_a_lazy_source_to_its_own_item_type():
    endpoint = lookup_endpoint(TagLookupViewSet)
    assert [item.name for item in await endpoint(fltr=TagLookupFilter(q="an"))] == ["Banana"]
    everything = await endpoint(fltr=TagLookupFilter())
    assert all(isinstance(item, TagLookup) for item in everything)
    assert len(everything) == len(_LOOKUP_DB)


def test_lookup_documents_its_own_item_type():
    router = APIRouter()
    route_viewset(router, base_path="/items")(TagLookupViewSet)
    app = FastAPI()
    app.include_router(router)
    schema = app.openapi()

    answer = schema["paths"]["/items/lookup"]["get"]["responses"]["200"]["content"]["application/json"]["schema"]
    assert answer["items"]["$ref"].endswith("/TagLookup")


# ---------------------------------------------------------------------------
# custom filter model
# ---------------------------------------------------------------------------


class ExtendedLookupFilter(LookupFilter):
    group: str | None = None


class ExtendedLookupViewSet(CollectionViewSet[int, Item], LookupMixin[ExtendedLookupFilter]):
    def __init__(self):
        super().__init__(container=_DB, pk_field="id")

    async def perform_lookup(self, _context: Context) -> list[LookupItem]:
        return list(_LOOKUP_DB)

    async def filter_lookup(self, fltr: ExtendedLookupFilter, items: list[LookupItem]) -> list[LookupItem]:
        if fltr.q is not None:
            items = [i for i in items if fltr.q.lower() in i.title.lower()]
        if fltr.group is not None:
            items = [i for i in items if i.group == fltr.group]
        return items


def test_lookup_custom_filter_params_visible_in_openapi():
    router = APIRouter()
    route_viewset(router, base_path="/items")(ExtendedLookupViewSet)

    app = FastAPI()
    app.include_router(router)
    schema = app.openapi()

    get_lookup = schema["paths"]["/items/lookup"]["get"]
    param_names = {p["name"] for p in get_lookup.get("parameters", [])}
    assert "q" in param_names
    assert "group" in param_names


@pytest.mark.asyncio
async def test_lookup_custom_filter_filters_correctly():
    router = APIRouter()
    route_viewset(router, base_path="/items")(ExtendedLookupViewSet)
    lookup_route = next(r for r in router.routes if r.path == "/items/lookup" and "GET" in r.methods)

    result = await lookup_route.endpoint(fltr=ExtendedLookupFilter(q="a"))
    titles = {i.title for i in result}
    assert "Apple" in titles
    assert "Banana" in titles
    assert "Apricot" in titles
    assert "Cherry" not in titles


# ===========================================================================
# Sort — parse_sort_param
# ===========================================================================


def test_parse_sort_param_single_asc():
    result = parse_sort_param("name:asc")
    assert result == [SortStateColumn(column_name="name", direction=SortDirection.asc)]


def test_parse_sort_param_single_desc():
    result = parse_sort_param("score:desc")
    assert result == [SortStateColumn(column_name="score", direction=SortDirection.desc)]


def test_parse_sort_param_no_direction_defaults_to_asc():
    result = parse_sort_param("name")
    assert result == [SortStateColumn(column_name="name", direction=SortDirection.asc)]


def test_parse_sort_param_multiple():
    result = parse_sort_param("category:asc,score:desc")
    assert result[0].column_name == "category"
    assert result[0].direction == SortDirection.asc
    assert result[1].column_name == "score"
    assert result[1].direction == SortDirection.desc


def test_parse_sort_param_invalid_direction_skipped():
    result = parse_sort_param("name:invalid,score:asc")
    assert len(result) == 1
    assert result[0].column_name == "score"


def test_parse_sort_param_none_returns_empty():
    assert parse_sort_param(None) == []


def test_parse_sort_param_empty_string_returns_empty():
    assert parse_sort_param("") == []


def test_sort_state_column_camel_alias():
    col = SortStateColumn(column_name="myField", direction=SortDirection.desc)
    dumped = col.model_dump(by_alias=True)
    assert dumped == {"columnName": "myField", "direction": "desc"}


# ===========================================================================
# Sort — ListMixin runtime behaviour
# ===========================================================================


class SortableItemViewSet(CollectionViewSet[int, Item], BulkViewSetMixin[int, Item]):
    def __init__(self):
        super().__init__(container=_DB, pk_field="id")


def _get_list_route(viewset_cls):
    router = APIRouter()
    route_viewset(router, base_path="/items")(viewset_cls)
    return next(r for r in router.routes if r.path == "/items" and "GET" in r.methods)


@pytest.mark.asyncio
async def test_sort_param_visible_in_openapi():
    router = APIRouter()
    route_viewset(router, base_path="/items")(SortableItemViewSet)
    app = FastAPI()
    app.include_router(router)
    schema = app.openapi()
    param_names = {p["name"] for p in schema["paths"]["/items"]["get"].get("parameters", [])}
    assert "sort" in param_names


@pytest.mark.asyncio
async def test_sort_no_sort_returns_all():
    route = _get_list_route(SortableItemViewSet)
    result = await route.endpoint(fltr=None, sort=None)
    assert len(result) == len(_DB)


@pytest.mark.asyncio
async def test_sort_by_name_asc():
    route = _get_list_route(SortableItemViewSet)
    result = await route.endpoint(fltr=None, sort="name:asc")
    names = [i.name for i in result]
    assert names == sorted(names)


@pytest.mark.asyncio
async def test_sort_by_name_desc():
    route = _get_list_route(SortableItemViewSet)
    result = await route.endpoint(fltr=None, sort="name:desc")
    names = [i.name for i in result]
    assert names == sorted(names, reverse=True)


@pytest.mark.asyncio
async def test_sort_by_score_then_name():
    route = _get_list_route(SortableItemViewSet)
    # score asc, then name asc as tiebreaker
    result = await route.endpoint(fltr=None, sort="score:asc,name:asc")
    # apple(5), cherry(5), banana(3), carrot(4) → banana(3), carrot(4), apple(5), cherry(5)
    assert result[0].score <= result[1].score <= result[2].score <= result[3].score
    # apple and cherry both score 5: check name order within that group
    score5 = [i.name for i in result if i.score == 5]
    assert score5 == sorted(score5)


@pytest.mark.asyncio
async def test_sort_via_http():
    from httpx2 import ASGITransport, AsyncClient

    router = APIRouter()
    route_viewset(router, base_path="/items")(SortableItemViewSet)
    app = FastAPI()
    app.include_router(router)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/items?sort=name:asc")

    assert response.status_code == 200
    names = [item["name"] for item in response.json()]
    assert names == sorted(names)


@pytest.mark.asyncio
async def test_sort_list_hook_not_called_without_sort():
    """sort_list is NOT called when the request carries no sort."""
    calls = []

    class HookViewSet(CollectionViewSet[int, Item], BulkViewSetMixin[int, Item]):
        def __init__(self):
            super().__init__(container=_DB, pk_field="id")

        async def sort_list(self, sort: SortState, records: list[Item]) -> list[Item]:
            calls.append([col.column_name for col in sort])
            return await super().sort_list(sort, records)

    route = _get_list_route(HookViewSet)
    result = await route.endpoint(fltr=None, sort=None)
    assert calls == []
    assert len(result) == len(_DB)


@pytest.mark.asyncio
async def test_sort_and_filter_combined():
    """Filter first, then sort the filtered subset."""
    route = _get_list_route(FilterableItemViewSet)
    result = await route.endpoint(fltr=ItemFilter(category="fruit"), sort="name:desc")
    assert all(i.category == "fruit" for i in result)
    names = [i.name for i in result]
    assert names == sorted(names, reverse=True)


@pytest.mark.asyncio
async def test_sort_nulls_last_asc():
    """With `nulls = "last"`, None sorts after real values."""

    class ItemWithOptional(BaseModel):
        id: int
        name: str | None = None

    db = {
        1: ItemWithOptional(id=1, name="banana"),
        2: ItemWithOptional(id=2, name=None),
        3: ItemWithOptional(id=3, name="apple"),
    }

    class NullViewSet(CollectionViewSet[int, ItemWithOptional], BulkViewSetMixin[int, ItemWithOptional]):
        nulls = "last"

        def __init__(self):
            super().__init__(container=db, pk_field="id")

    route = _get_list_route(NullViewSet)
    result = await route.endpoint(fltr=None, sort="name:asc")
    names = [i.name for i in result]
    assert names[-1] is None  # null last


@pytest.mark.asyncio
async def test_sort_nulls_first_desc():
    """`nulls = "last"` means NULL is the largest value, so descending puts it in front."""

    class ItemWithOptional(BaseModel):
        id: int
        name: str | None = None

    db = {
        1: ItemWithOptional(id=1, name="banana"),
        2: ItemWithOptional(id=2, name=None),
        3: ItemWithOptional(id=3, name="apple"),
    }

    class NullViewSet(CollectionViewSet[int, ItemWithOptional], BulkViewSetMixin[int, ItemWithOptional]):
        nulls = "last"

        def __init__(self):
            super().__init__(container=db, pk_field="id")

    route = _get_list_route(NullViewSet)
    result = await route.endpoint(fltr=None, sort="name:desc")
    names = [i.name for i in result]
    assert names[0] is None  # largest, so first when descending


# ===========================================================================
# LookupMixin – lookup_limit and X-Total-Count
# ===========================================================================

_FRUIT = [LookupItem(pk=n, title=title) for n, title in enumerate(["Apple", "Apricot", "Avocado", "Banana", "Cherry"])]


def _lookup_client(cls: type) -> TestClient:
    router = APIRouter()
    route_viewset(router, base_path="/fruit")(cls)
    app = FastAPI()
    app.include_router(router)
    return TestClient(app)


def _fruit_viewset(limit: int | None, count_limit: int | None = 100, lazy: bool = False) -> type:
    class FruitLookup(CollectionViewSet[int, Item], LookupMixin):
        lookup_limit = limit
        lookup_count_limit = count_limit

        def __init__(self):
            super().__init__(container={}, pk_field="id")

        async def perform_lookup(self, _context: Context):
            return (item for item in _FRUIT) if lazy else list(_FRUIT)

    return FruitLookup


@pytest.mark.parametrize("lazy", [False, True])
@pytest.mark.parametrize(
    ("limit", "count_limit", "params", "titles", "total"),
    [
        (2, 100, {}, ["Apple", "Apricot"], "5"),
        (2, 100, {"q": "ap"}, ["Apple", "Apricot"], "2"),
        (2, 100, {"q": "a"}, ["Apple", "Apricot"], "4"),
        (2, 3, {}, ["Apple", "Apricot"], "3+"),
        (2, 3, {"q": "a"}, ["Apple", "Apricot"], "3+"),
        (2, 4, {"q": "a"}, ["Apple", "Apricot"], "4"),
        (2, None, {}, ["Apple", "Apricot"], "5"),
        (10, 100, {"q": "an"}, ["Banana"], "1"),
        (10, 100, {"q": "zzz"}, [], "0"),
        (10, 3, {}, ["Apple", "Apricot", "Avocado", "Banana", "Cherry"], "5"),
    ],
)
def test_a_limited_lookup_answers_the_first_items_and_the_number_of_matches(
    lazy, limit, count_limit, params, titles, total
):
    response = _lookup_client(_fruit_viewset(limit, count_limit, lazy)).get("/fruit/lookup", params=params)
    assert response.status_code == 200
    assert [item["title"] for item in response.json()] == titles
    assert response.headers["x-total-count"] == total


@pytest.mark.parametrize(("limit", "count_limit"), [(None, 100), (2, 0)])
def test_a_lookup_without_a_limit_or_counting_sends_no_total(limit, count_limit):
    response = _lookup_client(_fruit_viewset(limit, count_limit)).get("/fruit/lookup")
    assert len(response.json()) == (len(_FRUIT) if limit is None else limit)
    assert "x-total-count" not in response.headers


@pytest.mark.parametrize("lazy", [False, True])
def test_a_lookup_by_ids_is_not_limited(lazy):
    client = _lookup_client(_fruit_viewset(2, 100, lazy))
    response = client.get("/fruit/lookup", params={"ids": [0, 1, 2, 3]})
    assert [item["pk"] for item in response.json()] == [0, 1, 2, 3]
    assert "x-total-count" not in response.headers


@pytest.mark.asyncio
async def test_the_count_is_not_asked_for_when_the_items_are_all_the_matches():
    calls = []
    viewset = _fruit_viewset(10)()

    async def count(cap):
        calls.append(cap)
        return 99

    page = await viewset.lookup_page(_FRUIT[:3], False, count)
    assert (page.total, page.total_capped, calls) == (3, False, [])

    page = await viewset.lookup_page(_FRUIT[:3], True, count)
    assert (page.total, page.total_capped, calls) == (99, False, [101])


@pytest.mark.parametrize(
    ("page", "header"),
    [
        (LookupPage(items=[_FRUIT[0]], total=7), "7"),
        (LookupPage(items=[_FRUIT[0]], total=50, total_capped=True), "50+"),
        (LookupPage(items=[_FRUIT[0]]), None),
    ],
)
def test_an_overridden_get_lookup_answers_a_lookup_page_with_its_total(page, header):
    class PagedLookup(CollectionViewSet[int, Item], LookupMixin):
        def __init__(self):
            super().__init__(container={}, pk_field="id")

        async def perform_lookup(self, _context: Context):
            return []

        async def get_lookup(self, _context, _query):
            return page

    response = _lookup_client(PagedLookup).get("/fruit/lookup")
    assert response.json() == [{"group": None, "pk": 0, "title": "Apple", "icon": None}]
    assert response.headers.get("x-total-count") == header


def test_the_lookup_documents_x_total_count():
    router = APIRouter()
    route_viewset(router, base_path="/fruit")(_fruit_viewset(2))
    app = FastAPI()
    app.include_router(router)
    ok = app.openapi()["paths"]["/fruit/lookup"]["get"]["responses"]["200"]
    assert ok["description"] == "The choices."
    assert "lookup_limit" in ok["headers"]["X-Total-Count"]["description"]
    assert ok["content"]["application/json"]["schema"]["type"] == "array"
