"""
The Django ORM backend against SQLite: an absorbed stage is not redone in memory, a declined stage still
answers correctly, and paging a queryset reads a page rather than the table.
"""

import asyncio

from dataclasses import dataclass
from typing import ClassVar

import pytest


# Django is configured once per session in the repo-root conftest.py.
from django.db import connection, models
from django.utils import translation
from django.utils.translation import gettext_lazy
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, Field, model_validator

from ..cursor import CursorPredicate, decode_cursor
from ..decorators.celery_viewset.transport import ActionCodec
from ..filters import Filter, make_filter_model, register_operator
from ..list_query import build_list_query, ListQuery
from ..mixins import (
    BulkDestroyMixin,
    CursorListMixin,
    LookupFilter,
    LookupItem,
    LookupMixin,
    make_all_optional,
    PaginatedListMixin,
    SortStateColumn,
)
from .django_orm import _cursor_condition, DjangoORMViewSet


class TrackModel(models.Model):
    title = models.CharField(max_length=200)
    artist = models.CharField(max_length=200)
    year = models.IntegerField()

    class Meta:
        app_label = "backends"


class Track(BaseModel):
    id: int
    title: str
    artist: str
    year: int


TrackFilter = make_filter_model(
    Track,
    {
        "title": ["exact", "icontains"],
        "artist": ["exact"],
        "year": ["exact", "gte", "lte", "in"],
    },
)


class _Tagged(BaseModel):
    id: int
    title: str
    tags: list[str]


TaggedFilter = make_filter_model(_Tagged, {"tags": ["overlaps"], "title": ["exact"]})

LegacyTrackFilter = make_all_optional(Track)
"""A hand-made filter model, with no declaration for the backend to translate."""


class TrackViewSet(DjangoORMViewSet[int, Track], PaginatedListMixin[Track, TrackFilter]):
    model = TrackModel
    schema = Track
    default_page_size = 10


@pytest.fixture(scope="module", autouse=True)
def _database():
    with connection.schema_editor() as editor:
        editor.create_model(TrackModel)
    TrackModel.objects.bulk_create(
        TrackModel(title=f"Track {n:03d}", artist=f"Artist {n % 5}", year=2000 + (n % 5)) for n in range(1, 31)
    )
    yield
    with connection.schema_editor() as editor:
        editor.delete_model(TrackModel)


@pytest.fixture
def viewset() -> TrackViewSet:
    return TrackViewSet()


# ---------------------------------------------------------------------------
# Laziness
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_perform_list_returns_an_unevaluated_queryset(viewset):
    """If this ever materialises, every push-down below it has nothing left to push into."""
    from django.db.models import QuerySet

    records = await viewset.perform_list(None)
    assert isinstance(records, QuerySet)
    assert records._result_cache is None


@pytest.mark.asyncio
async def test_paging_reads_a_page_not_a_table(viewset):
    """
    Asserted on the compiled SQL: the async ORM runs on a worker thread, whose per-thread
    connection's query log is not visible here.
    """
    query = ListQuery(offset=5, limit=3)
    page = await viewset.get_list(None, query)
    assert [track.title for track in page.results] == ["Track 006", "Track 007", "Track 008"]
    assert "pagination" in query.applied

    sql = str((await viewset.perform_list(None))[5:9].query).upper()
    assert "LIMIT" in sql


@pytest.mark.asyncio
async def test_count_is_a_real_total_not_a_null(viewset):
    """A lazy source would report None; a queryset can answer with one extra COUNT(*)."""
    page = await viewset.get_list(None, ListQuery(offset=0, limit=3))
    assert page.count == 30
    assert page.has_more is True


# ---------------------------------------------------------------------------
# Push-down
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_an_exact_filter_is_pushed_into_sql(viewset):
    query = ListQuery(fltr=TrackFilter(year=2003), limit=50)
    page = await viewset.get_list(None, query)
    assert "filter" in query.applied
    assert page.results
    assert all(track.year == 2003 for track in page.results)


@pytest.mark.asyncio
async def test_an_ascending_sort_is_pushed_into_sql(viewset):
    query = ListQuery(sort=[SortStateColumn(column_name="year")], limit=5)
    page = await viewset.get_list(None, query)
    assert "sort" in query.applied
    assert [track.year for track in page.results] == sorted(track.year for track in page.results)


@pytest.mark.asyncio
async def test_a_descending_sort_is_pushed_into_sql_too(viewset):
    """Both `nulls` directions reach SQL and agree with the in-memory comparison."""
    query = ListQuery(sort=[SortStateColumn(column_name="year", direction="desc")], limit=5)
    page = await viewset.get_list(None, query)
    assert "sort" in query.applied
    assert [track.year for track in page.results] == sorted((track.year for track in page.results), reverse=True)


@dataclass(frozen=True)
class EndsWith(Filter):
    """An operator defined outside the library with only `matches()` and no backend compiler."""

    lookup: ClassVar[str] = "endswith_demo"

    def matches(self, record) -> bool:
        actual = self.read(record)
        return actual is not None and str(actual).endswith(str(self.value))


register_operator(EndsWith)


@pytest.mark.asyncio
async def test_an_operator_with_no_compiler_leaves_the_whole_stage_alone(viewset):  # noqa: ARG001
    """One untranslatable operator sends the whole filter set to the in-memory pass."""
    extended = make_filter_model(Track, {"title": ["icontains", "endswith_demo"]})
    query = ListQuery(fltr=extended(title__icontains="track", title__endswith_demo="007"), limit=50)
    page = await viewset.get_list(None, query)
    assert "filter" not in query.applied
    assert [track.title for track in page.results] == ["Track 007"]


@pytest.mark.asyncio
async def test_a_declared_operator_is_pushed_down_once_every_filter_has_a_compiler(viewset):
    """The same declaration minus the uncompilable operator does reach SQL."""
    query = ListQuery(fltr=TrackFilter(title__icontains="track 007"), limit=50)
    page = await viewset.get_list(None, query)
    assert "filter" in query.applied
    assert [track.title for track in page.results] == ["Track 007"]


@pytest.mark.asyncio
async def test_a_hand_made_filter_model_still_uses_filter_list():
    """No declaration means nothing declarative to translate, and the older path takes it."""

    class LegacyViewSet(TrackViewSet):
        async def filter_list(self, fltr, records):
            return [track for track in records if fltr.title is None or fltr.title == track.title]

    query = ListQuery(fltr=LegacyTrackFilter(title="Track 007"), limit=50)
    page = await LegacyViewSet().get_list(None, query)
    assert "filter" not in query.applied
    assert [track.title for track in page.results] == ["Track 007"]


@pytest.mark.asyncio
async def test_a_range_of_operators_compiles_into_one_query(viewset):
    query = ListQuery(fltr=TrackFilter(year__gte=2002, year__lte=2003, title__icontains="0"), limit=50)
    page = await viewset.get_list(None, query)
    assert "filter" in query.applied
    assert page.results
    assert all(2002 <= track.year <= 2003 for track in page.results)


@pytest.mark.asyncio
async def test_filter_and_sort_compose_in_one_query(viewset):
    query = ListQuery(
        fltr=TrackFilter(artist="Artist 3"),
        sort=[SortStateColumn(column_name="year")],
        limit=3,
    )
    page = await viewset.get_list(None, query)
    assert query.applied == {"filter", "sort", "pagination"}
    assert all(track.artist == "Artist 3" for track in page.results)


# ---------------------------------------------------------------------------
# Lookup limit
# ---------------------------------------------------------------------------


class TrackLookupViewSet(TrackViewSet, LookupMixin):
    lookup_limit = 3
    lookup_count_limit = 10

    async def perform_lookup(self, context):
        return (await self.perform_list(context)).order_by("id")

    async def apply_lookup_filter(self, _context, query, records):
        if query.fltr is not None and query.fltr.q is not None:
            query.mark_applied("filter")
            return records.filter(title__icontains=query.fltr.q)
        return records

    def to_lookup_item(self, raw):
        return LookupItem(pk=raw.pk, title=raw.title)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("q", "titles", "total", "capped"),
    [
        (None, ["Track 001", "Track 002", "Track 003"], 10, True),
        ("Track 00", ["Track 001", "Track 002", "Track 003"], 9, False),
        ("Track 02", ["Track 020", "Track 021", "Track 022"], 10, False),
        ("Track 03", ["Track 030"], 1, False),
    ],
)
async def test_a_limited_lookup_reads_and_counts_in_sql_up_to_the_cap(monkeypatch, q, titles, total, capped):
    viewset = TrackLookupViewSet()
    counted = []
    count_records = viewset.count_records

    async def spy(context, query, records):
        counted.append(str(records.query).upper())
        return await count_records(context, query, records)

    monkeypatch.setattr(viewset, "count_records", spy)
    page = await viewset.get_lookup(None, ListQuery(fltr=LookupFilter(q=q)))
    assert [item.title for item in page.items] == titles
    assert (page.total, page.total_capped) == (total, capped)
    # A count runs only when a row follows the page, over the query set cut at the cap + 1.
    assert len(counted) == (0 if total < 3 else 1)
    assert all("LIMIT 11" in sql for sql in counted)


# ---------------------------------------------------------------------------
# Conversion and single-record operations
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_rows_are_converted_to_the_response_model(viewset):
    page = await viewset.get_list(None, ListQuery(limit=1))
    assert isinstance(page.results[0], Track)


@pytest.mark.asyncio
async def test_retrieve_create_update_and_destroy(viewset):
    created = await viewset.perform_create(None, Track(id=0, title="New", artist="A", year=1999))
    assert created.title == "New"
    assert created.id  # assigned by the database, not taken from the request body

    fetched = await viewset.perform_retrieve(None, created.id)
    assert fetched.title == "New"

    renamed = Track(id=created.id, title="Renamed", artist="A", year=1999)
    updated = await viewset.perform_update(None, created.id, renamed)
    assert updated.title == "Renamed"

    assert await viewset.perform_destroy(None, created.id) == {created.id: None}


class DestroyingTrackViewSet(TrackViewSet, BulkDestroyMixin[int, Track]):
    pass


@pytest.mark.asyncio
async def test_the_destroy_results_encode_as_declared():
    """A `celery_viewset` worker encodes a result by the action's return annotation; a result that
    does not encode as it answers 500 `fastapi-viewsets.action_failed`."""
    viewset = DestroyingTrackViewSet()
    first = await viewset.perform_create(None, Track(id=0, title="One", artist="A", year=1999))
    second = await viewset.perform_create(None, Track(id=0, title="Two", artist="A", year=1999))
    third = await viewset.perform_create(None, Track(id=0, title="Three", artist="A", year=1999))

    destroyed = await viewset.perform_destroy(None, first.id)
    ActionCodec(DestroyingTrackViewSet, DestroyingTrackViewSet.destroy).encode_result(destroyed)

    bulk_destroyed = await viewset.perform_bulk_destroy(None, [second.id, 999_999, third.id])
    assert bulk_destroyed[second.id] is None
    assert bulk_destroyed[third.id] is None
    assert bulk_destroyed[999_999].detail_code == "fastapi-viewsets.not_found"
    assert not await TrackModel.objects.filter(pk__in=[second.id, third.id]).aexists()
    ActionCodec(DestroyingTrackViewSet, DestroyingTrackViewSet.bulk_destroy).encode_result(bulk_destroyed)


@pytest.mark.asyncio
async def test_a_partial_update_writes_only_the_fields_the_request_stated(viewset):
    """The body of `PATCH {pk}` as `route_viewset` hands it to `perform_update`: a `Track` that has
    set only the fields the request stated."""
    from fastapi_viewsets.decorators.primary_key_model_helper import create_partial_model, partial_to_original_model

    created = await viewset.perform_create(None, Track(id=0, title="Partial", artist="A", year=1999))
    body = create_partial_model(Track, "id").model_validate({"year": 1990})
    updated = await viewset.perform_update(None, created.id, partial_to_original_model(body, Track), partial=True)
    assert (updated.title, updated.artist, updated.year) == ("Partial", "A", 1990)
    await viewset.perform_destroy(None, created.id)


@pytest.mark.asyncio
async def test_a_missing_record_is_a_404_not_a_crash(viewset):
    from fastapi import HTTPException

    with pytest.raises(HTTPException) as raised:
        await viewset.perform_retrieve(None, 999999)
    assert raised.value.status_code == 404


@pytest.mark.asyncio
async def test_the_primary_key_in_the_body_cannot_overwrite_another_row(viewset):
    """`id` is not writable: the database assigns it, and honouring it would let a create land on
    top of an existing row."""
    created = await viewset.perform_create(None, Track(id=1, title="Impostor", artist="A", year=1999))
    assert created.id != 1
    assert (await viewset.perform_retrieve(None, 1)).title == "Track 001"
    await viewset.perform_destroy(None, created.id)


# ---------------------------------------------------------------------------
# Updates under a row lock
# ---------------------------------------------------------------------------


class DatedTrack(Track):
    """A track whose title may not say "Modern" before 2000: a rule over two fields."""

    @model_validator(mode="after")
    def _modern_after_2000(self):
        if self.year < 2000 and self.title.startswith("Modern"):
            raise ValueError("a modern title needs a year from 2000 on")
        return self


class DatedTrackViewSet(DjangoORMViewSet[int, DatedTrack]):
    model = TrackModel
    schema = DatedTrack


def _patch(**fields) -> Track:
    """The body of `PATCH {pk}` as `route_viewset` hands it to `perform_update`."""
    from fastapi_viewsets.decorators.primary_key_model_helper import create_partial_model, partial_to_original_model

    return partial_to_original_model(create_partial_model(DatedTrack, "id").model_validate(fields), DatedTrack)


@pytest.fixture
def dated_rows():
    rows = [
        TrackModel.objects.create(title=title, artist="A", year=year)
        for title, year in [("Old", 2005), ("Old", 2005), ("Modern", 2005)]
    ]
    yield rows
    TrackModel.objects.filter(pk__in=[row.pk for row in rows]).delete()


@pytest.mark.asyncio
async def test_concurrent_updates_of_different_fields_keep_both(dated_rows):
    viewset = DatedTrackViewSet()
    pk = dated_rows[0].pk
    await asyncio.gather(
        viewset.perform_update(None, pk, _patch(title="New")),
        viewset.perform_update(None, pk, _patch(year=2010)),
    )
    row = await TrackModel.objects.aget(pk=pk)
    assert (row.title, row.year) == ("New", 2010)


@pytest.mark.asyncio
async def test_a_partial_update_is_validated_with_the_stored_fields(dated_rows):
    viewset = DatedTrackViewSet()
    with pytest.raises(RequestValidationError) as raised:
        await viewset.perform_update(None, dated_rows[2].pk, _patch(year=1999))
    assert [entry["loc"] for entry in raised.value.errors()] == [("body",)]
    # `input` would be the row as `to_record` reads it, which the 422 body cannot encode
    assert all("input" not in entry for entry in raised.value.errors())
    assert (await TrackModel.objects.aget(pk=dated_rows[2].pk)).year == 2005


@pytest.mark.asyncio
async def test_concurrent_updates_cannot_combine_into_an_invalid_row(dated_rows):
    """Each update is valid against the row it was sent for; together they break the rule. The
    second one is validated against the first one's result and refused."""
    viewset = DatedTrackViewSet()
    pk = dated_rows[0].pk
    results = await asyncio.gather(
        viewset.perform_update(None, pk, _patch(title="Modern")),
        viewset.perform_update(None, pk, _patch(year=1999)),
        return_exceptions=True,
    )
    assert sum(isinstance(result, RequestValidationError) for result in results) == 1
    row = await TrackModel.objects.aget(pk=pk)
    assert not (row.title == "Modern" and row.year == 1999)


@pytest.mark.asyncio
async def test_a_bulk_update_with_an_invalid_record_writes_none(dated_rows):
    viewset = DatedTrackViewSet()
    first, second, modern = (row.pk for row in dated_rows)
    with pytest.raises(RequestValidationError) as raised:
        await viewset.perform_bulk_update(
            None, {first: _patch(title="Renamed"), modern: _patch(year=1999), second: _patch(title="Modern", year=1)}
        )
    assert sorted(entry["loc"] for entry in raised.value.errors()) == [("body", second), ("body", modern)]
    assert [row.title async for row in TrackModel.objects.filter(pk__in=[first, second]).order_by("pk")] == [
        "Old",
        "Old",
    ]


def _full_clean_on_save(monkeypatch):
    """`TrackModel.save()` raises Django's `ValidationError` for the title "Taken" and for a year below 1900."""
    from django.core.exceptions import ValidationError as DjangoValidationError

    original = TrackModel.save

    def save(self, *args, **kwargs):
        errors = {}
        if self.title == "Taken":
            errors["title"] = DjangoValidationError("Title taken", code="unique", params={"unique_check": ("title",)})
        if self.year < 1900:
            errors["__all__"] = DjangoValidationError("Too old", code="app.too_old")
        if errors:
            raise DjangoValidationError(errors)
        original(self, *args, **kwargs)

    monkeypatch.setattr(TrackModel, "save", save)


@pytest.mark.asyncio
async def test_a_bulk_update_reports_every_rows_django_validation_error_by_pk_and_writes_none(dated_rows, monkeypatch):
    from ..error_responses import field_errors

    _full_clean_on_save(monkeypatch)
    viewset = DatedTrackViewSet()
    first, second, modern = (row.pk for row in dated_rows)
    with pytest.raises(RequestValidationError) as raised:
        await viewset.perform_bulk_update(
            None, {first: _patch(year=1800), second: _patch(title="Taken"), modern: _patch(title="Renamed")}
        )
    assert field_errors(raised.value.errors()) == {
        f"{second}.title": [
            {"code": "fastapi-viewsets.unique", "params": {"fields": ["title"]}, "detail": "Title taken"}
        ],
        f"{first}": [{"code": "app.too_old", "params": {}, "detail": "Too old"}],
    }
    assert (await TrackModel.objects.aget(pk=modern)).title == "Modern"


@pytest.mark.asyncio
async def test_a_bulk_update_saves_the_rows_after_a_validation_error_raised_inside_a_save(dated_rows, monkeypatch):
    """A field's `pre_save` raises inside Django's `mark_for_rollback_on_error`; the next row's save still runs."""
    from django.core.exceptions import ValidationError as DjangoValidationError

    from ..error_responses import field_errors

    title = TrackModel._meta.get_field("title")
    original = title.pre_save

    def pre_save(instance, add):
        if instance.title == "Taken":
            raise DjangoValidationError("Title taken", code="app.taken")
        return original(instance, add)

    monkeypatch.setattr(title, "pre_save", pre_save)
    first, second, _ = (row.pk for row in dated_rows)
    with pytest.raises(RequestValidationError) as raised:
        await DatedTrackViewSet().perform_bulk_update(
            None, {first: _patch(title="Taken"), second: _patch(title="Fine")}
        )
    assert list(field_errors(raised.value.errors())) == [str(first)]
    assert (await TrackModel.objects.aget(pk=second)).title == "Old"


@pytest.mark.asyncio
async def test_an_update_reports_the_django_validation_error_of_save_without_a_pk(dated_rows, monkeypatch):
    from ..error_responses import field_errors

    _full_clean_on_save(monkeypatch)
    with pytest.raises(RequestValidationError) as raised:
        await DatedTrackViewSet().perform_update(None, dated_rows[0].pk, _patch(title="Taken"))
    assert list(field_errors(raised.value.errors())) == ["title"]
    assert (await TrackModel.objects.aget(pk=dated_rows[0].pk)).title == "Old"


@pytest.mark.asyncio
async def test_a_bulk_destroy_reports_a_django_validation_error_for_its_key_and_destroys_the_others(
    dated_rows, monkeypatch
):
    from django.core.exceptions import ValidationError as DjangoValidationError

    first, second, modern = (row.pk for row in dated_rows)
    original = TrackModel.adelete

    async def adelete(self, *args, **kwargs):
        if self.pk == second:
            raise DjangoValidationError("Still referenced", code="app.referenced")
        return await original(self, *args, **kwargs)

    monkeypatch.setattr(TrackModel, "adelete", adelete)
    results = await DatedTrackViewSet().perform_bulk_destroy(None, [first, second, modern])
    assert (results[first], results[modern]) == (None, None)
    assert results[second].detail_code == "fastapi-viewsets.validation_failed"
    assert results[second].model_dump()["field_errors"] == {
        "": [{"code": "app.referenced", "params": {}, "detail": "Still referenced"}]
    }
    assert [row.pk async for row in TrackModel.objects.filter(pk__in=[first, second, modern])] == [second]


@pytest.mark.asyncio
async def test_a_null_on_the_merged_row_is_required(dated_rows):
    from ..error_responses import field_errors

    pk = dated_rows[0].pk
    record = DatedTrack.model_construct(_fields_set={"year"}, year=None)
    with pytest.raises(RequestValidationError) as raised:
        await DatedTrackViewSet().perform_bulk_update(None, {pk: record})
    assert field_errors(raised.value.errors()) == {
        f"{pk}.year": [{"code": "fastapi-viewsets.required", "params": {}, "detail": "Input should be a valid integer"}]
    }


def test_the_errors_of_an_update_over_http_are_named_by_error_field(dated_rows, monkeypatch):
    from fastapi import APIRouter, FastAPI
    from fastapi.testclient import TestClient

    from ..decorators import route_viewset
    from ..mixins import BulkViewSetMixin

    _full_clean_on_save(monkeypatch)
    calls = []
    router = APIRouter()

    @route_viewset(router, "/tracks", pk_field_name="id")
    class RenamingViewSet(DjangoORMViewSet[int, DatedTrack], BulkViewSetMixin[int, DatedTrack]):
        model = TrackModel
        schema = DatedTrack

        def error_field(self, context, field, code):
            calls.append((context.action_name, field, code))
            if field == "title":
                return "name"
            return "year" if code in ("app.too_old", "pydantic.value_error") else field

    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    first, second, modern = (row.pk for row in dated_rows)

    bulk = client.patch("/tracks/bulk", json={str(first): {"year": 1800}, str(second): {"title": "Taken"}})
    assert bulk.json()["field_errors"] == {
        f"{second}.name": [
            {"code": "fastapi-viewsets.unique", "params": {"fields": ["title"]}, "detail": "Title taken"}
        ],
        f"{first}.year": [{"code": "app.too_old", "params": {}, "detail": "Too old"}],
    }
    single = client.patch(f"/tracks/{modern}", json={"year": 1999})
    assert list(single.json()["field_errors"]) == ["year"]
    assert calls == [
        ("bulk_partial_update", "", "app.too_old"),
        ("bulk_partial_update", "title", "django.unique"),
        ("partial_update", "", "pydantic.value_error"),
    ]


@pytest.mark.asyncio
async def test_a_bulk_update_with_a_missing_row_writes_none(dated_rows):
    from fastapi import HTTPException

    viewset = DatedTrackViewSet()
    with pytest.raises(HTTPException) as raised:
        await viewset.perform_bulk_update(None, {dated_rows[0].pk: _patch(title="Renamed"), 999999: _patch(year=2001)})
    assert raised.value.status_code == 404
    assert (await TrackModel.objects.aget(pk=dated_rows[0].pk)).title == "Old"


@pytest.mark.asyncio
async def test_a_bulk_update_returns_the_records_in_the_order_given(dated_rows):
    viewset = DatedTrackViewSet()
    first, second, _ = (row.pk for row in dated_rows)
    updated = await viewset.perform_bulk_update(None, {second: _patch(title="B"), first: _patch(title="A")})
    assert [(record.id, record.title) for record in updated] == [(second, "B"), (first, "A")]


@pytest.mark.asyncio
async def test_an_update_of_a_row_get_queryset_excludes_is_a_404(dated_rows):
    from fastapi import HTTPException

    class ScopedViewSet(DatedTrackViewSet):
        def get_queryset(self, context):
            return super().get_queryset(context).exclude(title="Modern").distinct()

    with pytest.raises(HTTPException) as raised:
        await ScopedViewSet().perform_update(None, dated_rows[2].pk, _patch(year=2001))
    assert raised.value.status_code == 404
    updated = await ScopedViewSet().perform_update(None, dated_rows[0].pk, _patch(year=2001))
    assert updated.year == 2001


class TagModel(models.Model):
    title = models.CharField(max_length=200)
    tags = models.TextField()

    class Meta:
        app_label = "backends"


class TaggedViewSet(DjangoORMViewSet[int, _Tagged], PaginatedListMixin[_Tagged, TaggedFilter]):
    model = TagModel
    schema = _Tagged

    def to_record(self, raw):
        if isinstance(raw, _Tagged):
            return raw
        return _Tagged(id=raw.id, title=raw.title, tags=raw.tags.split(",") if raw.tags else [])


@pytest.fixture
def tagged_rows():
    """Sync, because Django refuses schema and ORM calls from inside a running event loop."""
    with connection.schema_editor() as editor:
        editor.create_model(TagModel)
    TagModel.objects.bulk_create(
        [
            TagModel(title="one", tags="jazz,bop"),
            TagModel(title="two", tags="rock"),
        ]
    )
    yield
    with connection.schema_editor() as editor:
        editor.delete_model(TagModel)


@pytest.mark.asyncio
async def test_the_in_memory_fallback_sees_response_models_not_raw_rows(tagged_rows):  # noqa: ARG001
    """
    The in-memory fallback filters on the response-model value (a list of words), not on the stored
    comma-joined string.
    """
    query = ListQuery(fltr=TaggedFilter(tags__overlaps=["jazz"]), limit=10)
    page = await TaggedViewSet().get_list(None, query)
    assert "filter" not in query.applied  # overlaps has no compiler, so this is the fallback
    assert [record.title for record in page.results] == ["one"]
    assert page.results[0].tags == ["jazz", "bop"]


# ---------------------------------------------------------------------------
# Cursor pagination
# ---------------------------------------------------------------------------


class CursorTrackViewSet(DjangoORMViewSet[int, Track], CursorListMixin[Track, TrackFilter]):
    model = TrackModel
    schema = Track
    default_page_size = 4


async def _walk(viewset, sort):
    """
    Follows `next` to the end, returning every page's titles. Async: asyncio.run() would close its loop
    and leave later tests without one.
    """
    pages, cursor = [], None
    while True:
        query = build_list_query(None, sort, limit=4)
        query.cursor = cursor
        page = await viewset.get_list(None, query)
        pages.append([record.title for record in page.results])
        cursor = page.next
        if not cursor:
            return pages


def test_a_uniform_ascending_cursor_uses_a_row_value_comparison():
    """The fast path: one row-value predicate a composite index can seek with."""
    keys = (("year", False), ("id", False))
    predicate = CursorPredicate(
        field="", value={}, keys=keys, position={"year": 2003, "id": 5}, backwards=False, inclusive=False
    )
    sql = str(TrackModel.objects.filter(_cursor_condition(CursorTrackViewSet(), predicate)).query)
    assert '("backends_trackmodel"."year", "backends_trackmodel"."id") > (2003, 5)' in sql


def test_mixed_directions_fall_back_to_the_segment_union():
    """A row constructor cannot say `a ASC, b DESC`, so this one has to be spelled out."""
    keys = (("year", True), ("id", False))
    predicate = CursorPredicate(
        field="", value={}, keys=keys, position={"year": 2003, "id": 5}, backwards=False, inclusive=False
    )
    sql = str(TrackModel.objects.filter(_cursor_condition(CursorTrackViewSet(), predicate)).query)
    assert ") > (" not in sql
    assert "OR" in sql


def test_an_inclusive_cursor_falls_back_and_keeps_its_own_anchor():
    keys = (("year", False), ("id", False))
    predicate = CursorPredicate(
        field="", value={}, keys=keys, position={"year": 2003, "id": 5}, backwards=False, inclusive=True
    )
    condition = _cursor_condition(CursorTrackViewSet(), predicate)
    sql = str(TrackModel.objects.filter(condition).query)
    assert ") > (" not in sql  # the anchor row has to be OR-ed back in, so no row-value fast path


@pytest.mark.asyncio
async def test_the_cursor_predicate_reaches_sql(viewset):  # noqa: ARG001
    query = build_list_query(None, "id:asc", limit=4)
    page = await CursorTrackViewSet().get_list(None, query)
    assert [record.title for record in page.results] == ["Track 001", "Track 002", "Track 003", "Track 004"]

    second = build_list_query(None, "id:asc", limit=4)
    second.cursor = page.next
    page_two = await CursorTrackViewSet().get_list(None, second)
    assert "filter" in second.applied  # translated, not filtered in memory
    assert [record.title for record in page_two.results] == [
        "Track 005",
        "Track 006",
        "Track 007",
        "Track 008",
    ]


@pytest.mark.asyncio
async def test_walking_a_table_by_cursor_visits_every_row_once():
    pages = await _walk(CursorTrackViewSet(), "id:asc")
    titles = [title for page in pages for title in page]
    assert titles == [f"Track {n:03d}" for n in range(1, 31)]


@pytest.mark.asyncio
async def test_walking_a_multi_key_ordering_with_ties_visits_every_row_once():
    """`year` takes five values across thirty rows, so every page boundary lands inside a tie."""
    pages = await _walk(CursorTrackViewSet(), "year:asc")
    titles = [title for page in pages for title in page]
    assert sorted(titles) == [f"Track {n:03d}" for n in range(1, 31)]
    assert len(titles) == len(set(titles))


@pytest.mark.asyncio
@pytest.mark.parametrize("direction", ["asc", "desc"])
async def test_the_database_orders_and_pages_without_a_collation(direction):
    """The sort and the cursor compile to SQL, so the database's collation applies."""

    class Raising:
        def sort_key(self, text):
            raise AssertionError(f"sort_key called for {text!r}")

    class Uncalled(CursorTrackViewSet):
        async def collation_for(self, context, column_name):  # noqa: ARG002
            return Raising()

    pages = await _walk(Uncalled(), f"title:{direction}")
    titles = [title for page in pages for title in page]
    expected = [f"Track {n:03d}" for n in range(1, 31)]
    assert titles == (expected if direction == "asc" else expected[::-1])


@pytest.fixture
def mixed_case_rows():
    rows = [TrackModel.objects.create(title=title, artist="Mixed", year=2000) for title in "bBaAČcZ"]
    yield
    TrackModel.objects.filter(pk__in=[row.pk for row in rows]).delete()


@pytest.mark.asyncio
@pytest.mark.usefixtures("mixed_case_rows")
@pytest.mark.parametrize("direction", ["asc", "desc"])
async def test_the_in_memory_fallback_keeps_the_order_of_the_sql_walk(direction):
    """
    An untranslatable filter moves the sort and the cursor to memory; strings compare by code point,
    whatever `collation` says.
    """
    extended = make_filter_model(Track, {"title": ["endswith_demo"], "artist": ["exact"]})

    class Folding:
        def sort_key(self, text):
            return text.casefold()

    class Collated(CursorTrackViewSet):
        collation = Folding()

    async def walk(fltr):
        titles, cursor = [], None
        while True:
            query = build_list_query(None, f"title:{direction}", limit=2)
            query.fltr = fltr
            query.cursor = cursor
            page = await Collated().get_list(None, query)
            titles += [record.title for record in page.results]
            cursor = page.next
            if not cursor:
                return titles, query

    in_sql, sql_query = await walk(TrackFilter(artist="Mixed"))
    in_memory, memory_query = await walk(extended(artist="Mixed", title__endswith_demo=""))
    assert "sort" in sql_query.applied
    assert "filter" not in memory_query.applied
    expected = sorted("bBaAČcZ")
    assert in_sql == in_memory == (expected if direction == "asc" else expected[::-1])


# ---------------------------------------------------------------------------
# A primary key that is not called `id`
# ---------------------------------------------------------------------------
# The cursor orders and filters by the primary key, and a filter set pushes down only when every name is
# a concrete model field. These viewsets declare no `pk_field_name`; the backend takes it from the model.


class CodedTrackModel(models.Model):
    code = models.CharField(max_length=20, primary_key=True)
    title = models.CharField(max_length=200)
    year = models.IntegerField()

    class Meta:
        app_label = "backends"


class CodedTrack(BaseModel):
    code: str
    title: str
    year: int


CodedTrackFilter = make_filter_model(CodedTrack, {"title": ["icontains"], "year": ["gte"]})


class CodedTrackViewSet(DjangoORMViewSet[str, CodedTrack], CursorListMixin[CodedTrack, CodedTrackFilter]):
    model = CodedTrackModel
    schema = CodedTrack
    default_page_size = 4


@pytest.fixture
def coded_rows():
    """Sync, because Django refuses schema and ORM calls from inside a running event loop."""
    with connection.schema_editor() as editor:
        editor.create_model(CodedTrackModel)
    CodedTrackModel.objects.bulk_create(
        [CodedTrackModel(code=f"T{n:03d}", title=f"Track {n:03d}", year=2000 + (n % 5)) for n in range(1, 31)]
    )
    yield
    with connection.schema_editor() as editor:
        editor.delete_model(CodedTrackModel)


def test_the_primary_key_name_comes_from_the_model():
    assert CodedTrackViewSet().pk_field_name == "code"


def test_an_explicit_primary_key_name_still_wins():
    """A response schema that renames the primary key is the case the model cannot answer."""

    class OverriddenViewSet(CodedTrackViewSet):
        pk_field_name = "title"

    assert OverriddenViewSet().pk_field_name == "title"


def test_an_abstract_viewset_with_no_model_yet_keeps_the_default():
    """A base that leaves the model to its subclasses has to survive being defined and read."""

    class AbstractCodedViewSet(DjangoORMViewSet[str, CodedTrack], CursorListMixin[CodedTrack, CodedTrackFilter]):
        schema = CodedTrack

    assert AbstractCodedViewSet().pk_field_name == "id"


@pytest.mark.asyncio
async def test_a_renamed_primary_key_joins_the_ordering_and_reaches_sql(coded_rows):  # noqa: ARG001
    """The derived primary key joins the ordering on page one, where no cursor exists yet, and the
    sort and the page still reach SQL."""
    query = build_list_query(None, "title:asc", limit=4)
    page = await CodedTrackViewSet().get_list(None, query)
    assert query._cursor_keys == (("title", False), ("code", False))
    assert query.applied == {"sort", "pagination"}
    assert [record.title for record in page.results] == [
        "Track 001",
        "Track 002",
        "Track 003",
        "Track 004",
    ]


@pytest.mark.asyncio
async def test_the_cursor_carries_the_real_primary_key_value(coded_rows):  # noqa: ARG001
    viewset = CodedTrackViewSet()
    query = build_list_query(None, "title:asc", limit=4)
    page = await viewset.get_list(None, query)

    state = decode_cursor(page.next, query._cursor_keys, query._cursor_query, viewset._cursor_annotations())
    assert state.position == {"title": "Track 004", "code": "T004"}


@pytest.mark.asyncio
async def test_walking_a_renamed_primary_key_visits_every_row_once(coded_rows):  # noqa: ARG001
    """
    Sorted by the tie-heavy `year` so comparisons reach the appended primary key; a unique key would
    hide a wrong primary key name.
    """
    pages = await _walk(CodedTrackViewSet(), "year:asc")
    titles = [title for page in pages for title in page]
    assert sorted(titles) == [f"Track {n:03d}" for n in range(1, 31)]
    assert len(titles) == len(set(titles))


@pytest.mark.asyncio
async def test_a_client_filter_survives_the_cursor_on_a_renamed_primary_key(coded_rows):  # noqa: ARG001
    """
    The cursor predicate shares the filter set with `year__gte`; with the key taken from the model the
    whole set stays in SQL on page two.
    """
    viewset = CodedTrackViewSet()
    first = build_list_query(CodedTrackFilter(year__gte=2002), "title:asc", limit=4)
    page = await viewset.get_list(None, first)

    second = build_list_query(CodedTrackFilter(year__gte=2002), "title:asc", limit=4)
    second.cursor = page.next
    page_two = await viewset.get_list(None, second)

    assert second.applied == {"filter", "sort", "pagination"}
    assert all(record.year >= 2002 for record in page_two.results)
    assert [record.title for record in page_two.results] == [
        "Track 008",
        "Track 009",
        "Track 012",
        "Track 013",
    ]


@pytest.mark.asyncio
async def test_a_renamed_primary_key_retrieves_updates_and_destroys(coded_rows):  # noqa: ARG001
    """Lookup by key uses Django's `pk` alias; the destroy response is keyed by the primary key."""
    viewset = CodedTrackViewSet()
    assert (await viewset.perform_retrieve(None, "T005")).title == "Track 005"

    updated = await viewset.perform_update(None, "T005", CodedTrack(code="T005", title="Renamed", year=1999))
    assert updated.title == "Renamed"

    assert await viewset.perform_destroy(None, "T005") == {"T005": None}


# ---------------------------------------------------------------------------
# Primary keys the model and the response schema call different things
# ---------------------------------------------------------------------------
# `_meta.pk` is a relation on both: an inherited model's parent link and a one-to-one key. The cursor
# reads its ordering from the model and its position from the schema, so it needs a name both have.


class MediaModel(models.Model):
    title = models.CharField(max_length=200)

    class Meta:
        app_label = "backends"


class SongModel(MediaModel):
    year = models.IntegerField()

    class Meta:
        app_label = "backends"


class Song(BaseModel):
    id: int
    title: str
    year: int


SongFilter = make_filter_model(Song, {"title": ["icontains"], "year": ["gte"]})


class SongViewSet(DjangoORMViewSet[int, Song], CursorListMixin[Song, SongFilter]):
    model = SongModel
    schema = Song
    default_page_size = 4


class ArtistModel(models.Model):
    name = models.CharField(max_length=50)

    class Meta:
        app_label = "backends"


class ArtistProfileModel(models.Model):
    artist = models.OneToOneField(ArtistModel, primary_key=True, on_delete=models.CASCADE)
    title = models.CharField(max_length=200)
    year = models.IntegerField()

    class Meta:
        app_label = "backends"


class ArtistProfile(BaseModel):
    artist: int
    title: str
    year: int


ArtistProfileFilter = make_filter_model(ArtistProfile, {"title": ["icontains"], "year": ["gte"]})


class ArtistProfileViewSet(DjangoORMViewSet[int, ArtistProfile], CursorListMixin[ArtistProfile, ArtistProfileFilter]):
    model = ArtistProfileModel
    schema = ArtistProfile
    default_page_size = 4


@pytest.fixture
def song_rows():
    """Nine rows on one year, so the sort key ties on every pair and the appended key decides."""
    with connection.schema_editor() as editor:
        editor.create_model(MediaModel)
        editor.create_model(SongModel)
    for n in range(1, 10):
        SongModel.objects.create(title=f"Song {n:03d}", year=2000)
    yield
    with connection.schema_editor() as editor:
        editor.delete_model(SongModel)
        editor.delete_model(MediaModel)


@pytest.fixture
def artist_profile_rows():
    """Nine rows on one year, so the sort key ties on every pair and the appended key decides."""
    with connection.schema_editor() as editor:
        editor.create_model(ArtistModel)
        editor.create_model(ArtistProfileModel)
    for n in range(1, 10):
        artist = ArtistModel.objects.create(name=f"Artist {n:03d}")
        ArtistProfileModel.objects.create(artist=artist, title=f"Profile {n:03d}", year=2000)
    yield
    with connection.schema_editor() as editor:
        editor.delete_model(ArtistProfileModel)
        editor.delete_model(ArtistModel)


def test_an_inherited_model_keys_on_the_name_its_schema_carries():
    """`SongModel._meta.pk` is the concrete parent link `mediamodel_ptr`, absent from the response model."""
    assert SongModel._meta.pk.name == "mediamodel_ptr"
    assert SongViewSet().pk_field_name == "id"


@pytest.mark.asyncio
async def test_walking_an_inherited_model_on_a_tied_key_visits_every_row_once(song_rows):  # noqa: ARG001
    pages = await _walk(SongViewSet(), "year:asc")
    titles = [title for page in pages for title in page]
    assert sorted(titles) == [f"Song {n:03d}" for n in range(1, 10)]
    assert len(titles) == len(set(titles))


def test_a_relation_primary_key_keys_on_the_relation_name():
    assert ArtistProfileModel._meta.pk.name == "artist"
    assert ArtistProfileViewSet().pk_field_name == "artist"


@pytest.mark.asyncio
async def test_walking_a_relation_primary_key_on_a_tied_key_visits_every_row_once(
    artist_profile_rows,  # noqa: ARG001
):
    pages = await _walk(ArtistProfileViewSet(), "year:asc")
    titles = [title for page in pages for title in page]
    assert sorted(titles) == [f"Profile {n:03d}" for n in range(1, 10)]
    assert len(titles) == len(set(titles))


@pytest.mark.asyncio
async def test_a_relation_primary_key_still_pushes_the_cursor_down(artist_profile_rows):  # noqa: ARG001
    """The cursor's predicate on `artist` goes into SQL, on the `artist_id` column."""
    viewset = ArtistProfileViewSet()
    first = build_list_query(None, "year:asc", limit=4)
    page = await viewset.get_list(None, first)

    second = build_list_query(None, "year:asc", limit=4)
    second.cursor = page.next
    await viewset.get_list(None, second)

    assert second._cursor_keys == (("year", False), ("artist", False))
    assert second.applied == {"filter", "sort", "pagination"}


@pytest.mark.asyncio
async def test_a_relation_primary_key_is_written_on_create_and_kept_on_update(artist_profile_rows):  # noqa: ARG001
    viewset = ArtistProfileViewSet()
    artist = await ArtistModel.objects.acreate(name="Artist new")

    created = await viewset.perform_create(None, ArtistProfile(artist=artist.pk, title="New", year=2001))
    assert created.artist == artist.pk

    updated = await viewset.perform_update(
        None, artist.pk, ArtistProfile(artist=1, title="Renamed", year=2001), partial=False
    )
    assert updated.artist == artist.pk
    assert (await viewset.perform_retrieve(None, 1)).title == "Profile 001"


def test_a_composite_primary_key_says_so():
    """No single `pk_field_name` names a composite key, and a silent fallback would page wrongly."""
    composite = pytest.importorskip("django.db.models.fields.composite")

    class CompositeKeyModel(models.Model):
        pk = composite.CompositePrimaryKey("label", "revision")
        label = models.CharField(max_length=20)
        revision = models.IntegerField()

        class Meta:
            app_label = "backends"

    class CompositeKey(BaseModel):
        label: str
        revision: int

    class CompositeKeyViewSet(
        DjangoORMViewSet[str, CompositeKey],
        CursorListMixin[CompositeKey, make_filter_model(CompositeKey, {"label": ["exact"]})],
    ):
        model = CompositeKeyModel
        schema = CompositeKey

    with pytest.raises(TypeError, match="composite primary key"):
        _ = CompositeKeyViewSet().pk_field_name


# ---------------------------------------------------------------------------
# Relation fields
# ---------------------------------------------------------------------------


class OwnerModel(models.Model):
    name = models.CharField(max_length=50)

    class Meta:
        app_label = "backends"
        ordering = ["-name"]


class NoteModel(models.Model):
    owner = models.ForeignKey(OwnerModel, on_delete=models.CASCADE)
    reviewer = models.ForeignKey(OwnerModel, null=True, on_delete=models.SET_NULL, related_name="+")
    title = models.CharField(max_length=200)

    class Meta:
        app_label = "backends"


class Note(BaseModel):
    id: int
    owner: int
    reviewer: int | None = None
    title: str


NoteFilter = make_filter_model(Note, {"owner": ["exact", "in"], "reviewer": ["isnull"]})


class NoteViewSet(DjangoORMViewSet[int, Note], CursorListMixin[Note, NoteFilter]):
    model = NoteModel
    schema = Note
    default_page_size = 3


@pytest.fixture
def note_rows():
    """Owners named so `OwnerModel.Meta.ordering` (by name, descending) is the reverse of their keys."""
    with connection.schema_editor() as editor:
        editor.create_model(OwnerModel)
        editor.create_model(NoteModel)
    owners = [OwnerModel.objects.create(name=f"Owner {n}") for n in range(1, 4)]
    for n in range(1, 10):
        NoteModel.objects.create(owner=owners[n % 3], title=f"Note {n:03d}")
    yield owners
    with connection.schema_editor() as editor:
        editor.delete_model(NoteModel)
        editor.delete_model(OwnerModel)


@pytest.mark.asyncio
async def test_a_relation_field_reads_the_related_key(note_rows):
    """Reading `owner` off the instance would load the related row, which raises in an async context."""
    record = await NoteViewSet().perform_retrieve(None, 1)
    assert record.owner == note_rows[1].pk
    assert record.reviewer is None


@pytest.mark.asyncio
async def test_a_relation_field_is_written_on_create(note_rows):
    viewset = NoteViewSet()
    created = await viewset.perform_create(
        None, Note(id=0, owner=note_rows[2].pk, reviewer=note_rows[0].pk, title="New")
    )
    row = await NoteModel.objects.aget(pk=created.id)
    assert (row.owner_id, row.reviewer_id) == (note_rows[2].pk, note_rows[0].pk)
    assert (created.owner, created.reviewer) == (note_rows[2].pk, note_rows[0].pk)


@pytest.mark.asyncio
async def test_bulk_create_writes_relation_fields(note_rows):
    created = await NoteViewSet().perform_bulk_create(
        None, [Note(id=0, owner=note_rows[0].pk, title="A"), Note(id=0, owner=note_rows[1].pk, title="B")]
    )
    rows = [row async for row in NoteModel.objects.filter(title__in=["A", "B"]).order_by("title")]
    assert [row.owner_id for row in rows] == [note_rows[0].pk, note_rows[1].pk]
    assert [record.owner for record in created] == [note_rows[0].pk, note_rows[1].pk]


@pytest.mark.asyncio
async def test_a_relation_field_is_written_on_update(note_rows):
    viewset = NoteViewSet()
    updated = await viewset.perform_update(None, 1, Note(id=1, owner=note_rows[0].pk, title="Moved"), partial=False)
    assert updated.owner == note_rows[0].pk
    assert (await NoteModel.objects.aget(pk=1)).owner_id == note_rows[0].pk


@pytest.mark.asyncio
async def test_a_partial_update_leaves_an_unstated_relation_alone(note_rows):
    viewset = NoteViewSet()
    body = Note.model_construct(title="Renamed")
    body.__pydantic_fields_set__ = {"title"}
    updated = await viewset.perform_update(None, 1, body, partial=True)
    assert (updated.title, updated.owner) == ("Renamed", note_rows[1].pk)


@pytest.mark.asyncio
async def test_a_filter_on_a_relation_field_is_pushed_into_sql(note_rows):
    viewset = NoteViewSet()
    query = build_list_query(NoteFilter(owner__in=[note_rows[0].pk, note_rows[2].pk]), "id:asc", limit=10)
    page = await viewset.get_list(None, query)
    assert "filter" in query.applied
    assert [record.id for record in page.results] == [2, 3, 5, 6, 8, 9]


@pytest.mark.asyncio
async def test_a_sort_on_a_relation_field_orders_by_the_key_in_sql(note_rows):  # noqa: ARG001
    """The sort is by the related row's key, not by `OwnerModel.Meta.ordering`."""
    viewset = NoteViewSet()
    query = build_list_query(None, "owner:asc", limit=10)
    page = await viewset.get_list(None, query)
    assert "sort" in query.applied
    owners = [record.owner for record in page.results]
    assert owners == sorted(owners)


@pytest.mark.asyncio
async def test_walking_a_relation_field_by_cursor_visits_every_row_once(note_rows):  # noqa: ARG001
    viewset = NoteViewSet()
    seen, cursor = [], None
    while True:
        query = build_list_query(None, "owner:desc", limit=3)
        query.cursor = cursor
        page = await viewset.get_list(None, query)
        seen += [(record.owner, record.id) for record in page.results]
        if cursor is not None:
            assert query.applied == {"filter", "sort", "pagination"}
        if page.next is None:
            break
        cursor = page.next
    assert len(seen) == 9 == len(set(seen))
    assert seen == sorted(seen, key=lambda pair: (-pair[0], pair[1]))


@pytest.mark.asyncio
async def test_walking_a_nullable_relation_field_by_cursor_visits_every_row_once(note_rows):
    await NoteModel.objects.filter(pk__in=[2, 4, 6]).aupdate(reviewer=note_rows[0])
    viewset = NoteViewSet()
    seen, cursor = [], None
    while True:
        query = build_list_query(None, "reviewer:asc", limit=2)
        query.cursor = cursor
        page = await viewset.get_list(None, query)
        seen += [record.id for record in page.results]
        if page.next is None:
            break
        cursor = page.next
    assert sorted(seen) == list(range(1, 10))


def test_a_schema_declaring_a_relation_column_is_refused():
    class NoteByColumn(BaseModel):
        id: int
        owner_id: int
        title: str

    with pytest.raises(TypeError, match=r"declares `owner_id`.*Declare the relation as `owner`"):

        class NoteByColumnViewSet(DjangoORMViewSet[int, NoteByColumn]):
            model = NoteModel
            schema = NoteByColumn


# ---------------------------------------------------------------------------
# A sub-viewset listing annotated rows of its parent's model
# ---------------------------------------------------------------------------


class Owner(BaseModel):
    id: int
    name: str


class OwnerRow(BaseModel):
    id: int
    name: str
    note_count: int


class OwnerRowsViewSet(DjangoORMViewSet[int, OwnerRow], PaginatedListMixin[OwnerRow, make_all_optional(OwnerRow)]):
    model = OwnerModel
    schema = OwnerRow

    async def perform_list(self, context) -> "models.QuerySet":
        return self.get_queryset(context).annotate(note_count=models.Count("notemodel"))


def owners_app():
    from fastapi import APIRouter, FastAPI

    from ..decorators import route_viewset, ViewSetRouter
    from ..mixins import ViewSetMixin

    router = APIRouter()

    @route_viewset(router, "/owners", pk_field_name="id")
    class OwnerViewSet(DjangoORMViewSet[int, Owner], ViewSetMixin[int, Owner]):
        model = OwnerModel
        schema = Owner

        __router = ViewSetRouter()
        __router.sub_viewset("rows", OwnerRowsViewSet, pk_field_name="id")

    app = FastAPI()
    app.include_router(router)
    return app


def test_a_sub_viewset_lists_annotated_rows_of_the_parent_s_model(note_rows):
    from fastapi.testclient import TestClient

    client = TestClient(owners_app())
    page = client.get("/owners/rows", params={"sort": "name:asc", "limit": 2}).json()
    assert page["results"] == [
        {"id": note_rows[0].pk, "name": "Owner 1", "note_count": 3},
        {"id": note_rows[1].pk, "name": "Owner 2", "note_count": 3},
    ]
    assert page["has_more"] is True
    assert client.get(f"/owners/{note_rows[2].pk}").json() == {"id": note_rows[2].pk, "name": "Owner 3"}
    by_count = client.get("/owners/rows", params={"sort": "note_count:desc,id:asc", "note_count": 3}).json()
    assert [row["name"] for row in by_count["results"]] == ["Owner 1", "Owner 2", "Owner 3"]


class LabelledModel(models.Model):
    title = models.CharField("Song title", max_length=200, blank=True)
    year = models.IntegerField()

    class Meta:
        app_label = "backends"


def test_schema_fields_named_as_model_fields_get_label_and_blank():
    class Labelled(BaseModel):
        id: int
        title: str = Field(json_schema_extra={"x-label": "tracks.fields.title"})
        year: int
        plays: int = 0

    class LabelledViewSet(DjangoORMViewSet[int, Labelled]):
        model = LabelledModel
        schema = Labelled

    fields = Labelled.model_json_schema()["properties"]
    assert (fields["title"]["x-label"], fields["title"]["x-blank"]) == ("tracks.fields.title", True)
    assert (fields["year"]["x-label"], fields["year"]["x-blank"]) == ("year", False)
    assert "x-label" not in fields["plays"]
    assert "x-blank" not in fields["plays"]


class TranslatedLabelModel(models.Model):
    username = models.CharField(gettext_lazy("username"), max_length=150)

    class Meta:
        app_label = "backends"


def test_a_translated_verbose_name_is_labelled_with_its_source_text():
    class Account(BaseModel):
        id: int
        username: str

    class AccountViewSet(DjangoORMViewSet[int, Account]):
        model = TranslatedLabelModel
        schema = Account

    with translation.override("sl"):
        assert str(gettext_lazy("username")) != "username"
        fields = Account.model_json_schema()["properties"]
    assert fields["username"]["x-label"] == "username"


class LabelledAlbum(models.Model):
    title = models.CharField("Album title", max_length=200)

    class Meta:
        app_label = "backends"


def test_schema_subclass_over_another_model_gets_that_models_labels():
    from fastapi import APIRouter, FastAPI

    from ..decorators import route_viewset
    from ..mixins import UpdateMixin

    class SongRow(BaseModel):
        id: int
        title: str

    class AlbumRow(SongRow):
        pass

    router = APIRouter()

    @route_viewset(router, "/albums", pk_field_name="id")
    class AlbumViewSet(DjangoORMViewSet[int, AlbumRow], UpdateMixin[int, AlbumRow]):
        model = LabelledAlbum
        schema = AlbumRow

    @route_viewset(router, "/songs", pk_field_name="id")
    class SongViewSet(DjangoORMViewSet[int, SongRow], UpdateMixin[int, SongRow]):
        model = LabelledModel
        schema = SongRow

    app = FastAPI()
    app.include_router(router)
    schemas = app.openapi()["components"]["schemas"]
    labels = {
        name: (schema["properties"]["title"]["x-label"], schema["properties"]["title"]["x-blank"])
        for name, schema in schemas.items()
        if "title" in schema.get("properties", {})
    }
    assert labels["SongRow"] == ("Song title", True)
    assert labels["AlbumRow"] == ("Album title", False)
    assert labels["AlbumRowPartial"] == ("Album title", False)


def test_schema_with_unresolved_forward_reference_defines_its_viewset():
    class TaggedRow(BaseModel):
        id: int
        title: str
        tags: list["RowTag"] = []

    class TaggedViewSet(DjangoORMViewSet[int, TaggedRow]):
        model = LabelledModel
        schema = TaggedRow

    class RowTag(BaseModel):
        name: str

    TaggedRow.model_rebuild(_types_namespace={"RowTag": RowTag})
    fields = TaggedRow.model_json_schema()["properties"]
    assert fields["title"]["x-label"] == "Song title"
    assert TaggedRow(id=1, title="a", tags=[{"name": "x"}]).tags == [RowTag(name="x")]
