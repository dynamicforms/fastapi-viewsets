"""`/schema` endpoints: one build per endpoint, shared by every concurrent first call."""

import asyncio
import threading
import time

from concurrent.futures import ThreadPoolExecutor

import pytest

from fastapi import APIRouter, FastAPI
from fastapi.routing import APIRouter as FastAPIRouter
from httpx2 import ASGITransport, AsyncClient
from pydantic import BaseModel

from .collection_viewset import CollectionViewSet
from .decorators import route_viewset
from .mixins import ViewSetMixin
from .mux_ws.registry import reset_registry, schema_for


class Row(BaseModel):
    id: int
    name: str


@pytest.fixture(autouse=True)
def _clean_registry():
    reset_registry()
    yield
    reset_registry()


def rows_app() -> FastAPI:
    router = APIRouter()

    @route_viewset(router, "/rows", pk_field_name="id")
    class RowViewSet(CollectionViewSet[int, Row], ViewSetMixin[int, Row]):
        def __init__(self):
            super().__init__(container={1: Row(id=1, name="a")}, pk_field="id")

    app = FastAPI()
    app.include_router(router)
    return app


def slow_route_adding(monkeypatch, fail_first: bool = False) -> list[FastAPIRouter]:
    """Every route the schema build adds takes 20 ms; returns the routers built (one per build)."""
    original = FastAPIRouter.add_api_route
    builds: list[FastAPIRouter] = []
    lock = threading.Lock()

    def add_api_route(self, path, *args, **kwargs):
        with lock:
            if not any(router is self for router in builds):
                builds.append(self)
                if fail_first and len(builds) == 1:
                    raise RuntimeError("schema build failed")
        time.sleep(0.02)
        return original(self, path, *args, **kwargs)

    monkeypatch.setattr(FastAPIRouter, "add_api_route", add_api_route)
    return builds


REST_PATHS = {"/rows", "/rows/{pk}", "/rows/schema"}


@pytest.mark.asyncio
async def test_concurrent_first_requests_get_one_complete_schema(monkeypatch):
    app = rows_app()
    builds = slow_route_adding(monkeypatch)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        responses = await asyncio.gather(*(client.get("/rows/schema") for _ in range(8)))
        later = await client.get("/rows/schema")

    assert [response.status_code for response in responses] == [200] * 8
    assert set(later.json()["paths"]) >= REST_PATHS
    assert all(response.json() == later.json() for response in responses)
    assert len(builds) == 1


@pytest.mark.asyncio
async def test_failed_build_is_not_kept(monkeypatch):
    app = rows_app()
    builds = slow_route_adding(monkeypatch, fail_first=True)

    async with AsyncClient(
        transport=ASGITransport(app=app, raise_app_exceptions=False), base_url="http://test"
    ) as client:
        failed = await client.get("/rows/schema")
        retried = await client.get("/rows/schema")

    assert failed.status_code == 500
    assert retried.status_code == 200
    assert set(retried.json()["paths"]) >= REST_PATHS
    assert len(builds) == 2


def test_schema_for_from_several_threads_builds_once(monkeypatch):
    rows_app()
    builds = slow_route_adding(monkeypatch)

    with ThreadPoolExecutor(max_workers=8) as pool:
        documents = list(pool.map(lambda _: schema_for("/rows"), range(8)))

    assert all(document == documents[0] for document in documents)
    assert "/rows/schema" in documents[0]["paths"]
    assert len(builds) == 1
