import pytest

from fastapi import APIRouter, FastAPI, HTTPException
from fastapi.testclient import TestClient
from pydantic import BaseModel

from fastapi_viewsets.action_configuration import action_configuration
from fastapi_viewsets.conf import settings
from fastapi_viewsets.context import Context
from fastapi_viewsets.decorators import route_viewset
from fastapi_viewsets.middleware import ViewSetResult
from fastapi_viewsets.middleware.auth.authorization import Authorization
from fastapi_viewsets.mixins import ListMixin, RetrieveMixin


@pytest.fixture(autouse=True)
def reset_settings():
    yield
    settings.viewsets_context_processors = []
    settings.viewsets_command_middleware = []


async def _final_ok():
    return ViewSetResult(body="ok")


@pytest.mark.asyncio
async def test_unconfigured_passes_through_and_context_authorization_is_none():
    context = Context({})
    assert await Authorization().depends(None, object, context) is None

    result = await Authorization()(None, object(), context, _final_ok)
    assert result.body == "ok"
    assert await context.authorization is None


@pytest.mark.asyncio
async def test_non_callable_config_is_exposed_but_not_enforced():
    context = Context({}, action_configuration={Authorization: "owner-only"})
    assert await Authorization().depends(None, object, context) is None

    result = await Authorization()(None, object(), context, _final_ok)
    assert result.body == "ok"
    assert await context.authorization == "owner-only"


@pytest.mark.asyncio
async def test_callable_config_is_not_exposed_via_context_authorization():
    context = Context({}, action_configuration={Authorization: lambda _r, _c, _ctx: True})

    result = await Authorization()(None, object(), context, _final_ok)

    assert result.body == "ok"
    assert "authorization" not in context


@pytest.mark.asyncio
async def test_callable_config_returning_true_passes_through():
    context = Context({}, action_configuration={Authorization: lambda _r, _c, _ctx: True})
    assert await Authorization().depends(None, object, context) is None


@pytest.mark.asyncio
async def test_callable_config_returning_false_rejects_with_403():
    context = Context({}, action_configuration={Authorization: lambda _r, _c, _ctx: False})

    with pytest.raises(HTTPException) as exc_info:
        await Authorization().depends(None, object, context)

    assert exc_info.value.status_code == 403
    assert exc_info.value.detail == "Not authorized to perform this action"
    assert exc_info.value.code == "fastapi-viewsets.not_authorized"


@pytest.mark.asyncio
async def test_async_callable_config_is_awaited():
    async def check(_request, _cls, _context):
        return False

    context = Context({}, action_configuration={Authorization: check})

    with pytest.raises(HTTPException) as exc_info:
        await Authorization().depends(None, object, context)

    assert exc_info.value.status_code == 403


@pytest.mark.asyncio
async def test_callable_config_receives_request_cls_context():
    received = {}

    def check(request, cls, context):
        received["request"] = request
        received["cls"] = cls
        received["context"] = context
        return True

    sentinel_request, sentinel_cls = object(), object()
    context = Context({}, action_configuration={Authorization: check})
    await Authorization().depends(sentinel_request, sentinel_cls, context)

    assert received == {"request": sentinel_request, "cls": sentinel_cls, "context": context}


# ---------------------------------------------------------------------------
# End-to-end: middleware-level rejection (callable config) via a real route
# ---------------------------------------------------------------------------


class Item(BaseModel):
    id: int
    name: str
    owner: str


_DATABASE = {1: Item(id=1, name="Widget", owner="jure")}


def test_callable_config_rejects_a_real_route_with_403():
    settings.viewsets_command_middleware = [Authorization()]

    router = APIRouter()

    @route_viewset(router, base_path="/admin-items")
    @action_configuration({Authorization: lambda _request, _cls, _context: False})
    class AdminItemViewSet(ListMixin[Item]):
        async def perform_list(self, _context: Context) -> list[Item]:
            return list(_DATABASE.values())

    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)

    response = client.get("/admin-items")
    assert response.status_code == 403
    assert response.json() == {
        "detail": "Not authorized to perform this action",
        "detail_code": "fastapi-viewsets.not_authorized",
        "detail_params": {},
        "field_errors": {},
    }


# ---------------------------------------------------------------------------
# End-to-end: object-level rejection - perform_* reads context.authorization itself
# ---------------------------------------------------------------------------


async def _current_user_processor(request, _viewset) -> dict:
    return {"user": request.headers.get("x-user")}


def test_perform_method_reads_authorization_and_rejects_itself():
    settings.viewsets_context_processors = [_current_user_processor]
    settings.viewsets_command_middleware = [Authorization()]

    router = APIRouter()

    @route_viewset(router, base_path="/items", pk_field_name="id")
    @action_configuration({Authorization: "owner-only"})
    class ItemViewSet(RetrieveMixin[int, Item]):
        async def perform_retrieve(self, context: Context, pk: int) -> Item:
            item = _DATABASE[pk]
            authz = await context.authorization
            user = await context.user
            if authz == "owner-only" and item.owner != user:
                raise HTTPException(status_code=403, detail="Not your item")
            return item

    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)

    owner_response = client.get("/items/1", headers={"x-user": "jure"})
    assert owner_response.status_code == 200
    assert owner_response.json()["owner"] == "jure"

    other_response = client.get("/items/1", headers={"x-user": "someone-else"})
    assert other_response.status_code == 403
    assert other_response.json() == {
        "detail": "Not your item",
        "detail_code": "fastapi-viewsets.http_error",
        "detail_params": {"status": 403},
        "field_errors": {},
    }


# ---------------------------------------------------------------------------
# End-to-end: an endpoint that declares no `context` parameter
# ---------------------------------------------------------------------------


def _make_contextless_app(check):
    settings.viewsets_command_middleware = [Authorization()]

    router = APIRouter()

    @route_viewset(router, base_path="/reports")
    class ReportViewSet:
        __router = APIRouter()

        @__router.get("ping")
        @action_configuration({Authorization: check})
        async def ping(self) -> str:
            return "pong"

    app = FastAPI()
    app.include_router(router)
    return TestClient(app)


def test_an_endpoint_without_context_runs_the_chain_and_answers():
    client = _make_contextless_app(lambda _request, _cls, _context: True)
    response = client.get("/reports/ping")
    assert response.status_code == 200
    assert response.json() == "pong"


def test_an_endpoint_without_context_is_rejected_by_its_authorization():
    client = _make_contextless_app(lambda _request, _cls, _context: False)
    response = client.get("/reports/ping")
    assert response.status_code == 403


def test_an_endpoint_without_context_hands_the_request_to_the_chain():
    seen = []

    def check(request, _cls, _context):
        seen.append(request.url.path if request is not None else None)
        return True

    client = _make_contextless_app(check)
    assert client.get("/reports/ping").status_code == 200
    assert seen
    assert all(path == "/reports/ping" for path in seen)


def test_openapi_declares_403_where_a_check_is_configured():
    settings.viewsets_command_middleware = [Authorization()]
    router = APIRouter()

    @route_viewset(router, base_path="/items", pk_field_name="id")
    @action_configuration({Authorization: "owner-only"})
    class ItemViewSet(ListMixin[Item], RetrieveMixin[int, Item]):
        async def perform_list(self, _context: Context) -> list[Item]:
            return []

        @action_configuration({Authorization: lambda _r, _c, _ctx: False})
        async def perform_retrieve(self, _context: Context, pk: int) -> Item:
            return _DATABASE[pk]

    app = FastAPI()
    app.include_router(router)
    paths = app.openapi()["paths"]

    forbidden = paths["/items/{pk}"]["get"]["responses"]["403"]
    assert forbidden["content"]["application/json"]["examples"]["not_authorized"]["value"]["detail_code"] == (
        "fastapi-viewsets.not_authorized"
    )
    assert "403" not in paths["/items"]["get"]["responses"]
