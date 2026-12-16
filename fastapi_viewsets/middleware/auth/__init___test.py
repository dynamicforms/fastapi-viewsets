import pytest

from fastapi import APIRouter, FastAPI, HTTPException
from fastapi.testclient import TestClient
from pydantic import BaseModel

from fastapi_viewsets.action_configuration import action_configuration
from fastapi_viewsets.conf import settings
from fastapi_viewsets.context import Context
from fastapi_viewsets.decorators import route_viewset
from fastapi_viewsets.middleware import Middleware, ViewSetResult
from fastapi_viewsets.middleware.auth import Session


@pytest.fixture(autouse=True)
def reset_settings():
    yield
    settings.viewsets_context_processors = []
    settings.viewsets_command_middleware = []
    settings.viewsets_auth_processors = []


def test_session_is_a_middleware():
    assert isinstance(Session(), Middleware)


@pytest.mark.asyncio
async def test_call_is_a_trivial_passthrough():
    """All of Session's logic lives in depends(); __call__ only calls call_next()."""

    async def final_handler():
        return ViewSetResult(body="ok")

    context = Context({"user": None})
    result = await Session()(None, object(), context, final_handler)

    assert result.body == "ok"
    assert result.status_code is None


@pytest.mark.asyncio
async def test_depends_raises_401_when_user_is_none():
    context = Context({"user": None})

    with pytest.raises(HTTPException) as exc_info:
        await Session().depends(None, object, context)

    assert exc_info.value.status_code == 401
    assert exc_info.value.detail == "Session expired or invalid"
    assert exc_info.value.code == "fastapi-viewsets.session_expired"


@pytest.mark.asyncio
async def test_depends_passes_through_when_user_resolves():
    context = Context({"user": {"id": 1}})
    assert await Session().depends(None, object, context) is None


@pytest.mark.asyncio
async def test_action_configuration_false_or_optional_opts_out():
    for value in (False, Session.OPTIONAL):
        context = Context({"user": None}, action_configuration={Session: value})
        assert await Session().depends(None, object, context) is None


@pytest.mark.asyncio
async def test_default_is_required_when_not_configured():
    context = Context({"user": None})

    with pytest.raises(HTTPException) as exc_info:
        await Session().depends(None, object, context)

    assert exc_info.value.status_code == 401


# ---------------------------------------------------------------------------
# End-to-end: auth_context_processor + Session middleware wired into a real route
# ---------------------------------------------------------------------------


class Item(BaseModel):
    id: int
    name: str


def _make_app():
    from fastapi_viewsets.context.auth import auth_context_processor
    from fastapi_viewsets.context.auth.static import StaticUserAuthBackend
    from fastapi_viewsets.mixins import ListMixin

    settings.viewsets_context_processors = [auth_context_processor]
    settings.viewsets_command_middleware = [Session()]
    settings.viewsets_auth_processors = [StaticUserAuthBackend({"tok-jure": {"id": 1, "username": "jure"}})]

    router = APIRouter()

    @route_viewset(router, base_path="/items")
    class ItemViewSet(ListMixin[Item]):
        async def perform_list(self, context: Context) -> list[Item]:
            user = await context.user
            return [Item(id=1, name=user["username"])]

    app = FastAPI()
    app.include_router(router)
    return app


def test_valid_session_token_reaches_endpoint():
    client = TestClient(_make_app())
    response = client.get("/items", headers={"x-session-token": "tok-jure"})
    assert response.status_code == 200
    assert response.json() == [{"id": 1, "name": "jure"}]


def test_missing_session_token_gets_401():
    client = TestClient(_make_app())
    response = client.get("/items")
    assert response.status_code == 401
    assert response.json() == {
        "detail": "Session expired or invalid",
        "detail_code": "fastapi-viewsets.session_expired",
        "detail_params": {},
        "field_errors": {},
    }


def test_invalid_session_token_gets_401():
    client = TestClient(_make_app())
    response = client.get("/items", headers={"x-session-token": "tok-unknown"})
    assert response.status_code == 401
    assert response.json() == {
        "detail": "Session expired or invalid",
        "detail_code": "fastapi-viewsets.session_expired",
        "detail_params": {},
        "field_errors": {},
    }


def test_action_configuration_opts_out_a_real_route_without_a_session():
    """@action_configuration({Session: False}) on perform_list opts a single action out of the
    session check, through the full route_viewset pipeline."""
    from fastapi_viewsets.context.auth import auth_context_processor
    from fastapi_viewsets.mixins import ListMixin

    settings.viewsets_context_processors = [auth_context_processor]
    settings.viewsets_command_middleware = [Session()]

    router = APIRouter()

    @route_viewset(router, base_path="/public-items")
    class PublicItemViewSet(ListMixin[Item]):
        @action_configuration({Session: False})
        async def perform_list(self, _context: Context) -> list[Item]:
            return [Item(id=1, name="public")]

    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)

    response = client.get("/public-items")
    assert response.status_code == 200
    assert response.json() == [{"id": 1, "name": "public"}]


# ---------------------------------------------------------------------------
# OpenAPI: the 401 of the operations the session check applies to
# ---------------------------------------------------------------------------


def _session_openapi(decorate=lambda cls: cls) -> dict:
    from fastapi_viewsets.mixins import ListMixin

    settings.viewsets_command_middleware = [Session()]
    router = APIRouter()

    class ItemViewSet(ListMixin[Item]):
        __router = APIRouter()

        async def perform_list(self, _context: Context) -> list[Item]:
            return []

        @__router.post("login")
        @action_configuration({Session: False})
        async def login(self) -> Item:
            return Item(id=1, name="")

    route_viewset(router, base_path="/items")(decorate(ItemViewSet))
    app = FastAPI()
    app.include_router(router)
    return app.openapi()["paths"]


def test_openapi_declares_401_where_a_session_is_required():
    paths = _session_openapi()

    unauthorized = paths["/items"]["get"]["responses"]["401"]
    assert unauthorized["content"]["application/json"]["examples"]["session_expired"]["value"]["detail_code"] == (
        "fastapi-viewsets.session_expired"
    )
    assert "401" not in paths["/items/login"]["post"]["responses"]


def test_openapi_declares_401_of_a_celery_viewset_action():
    from unittest.mock import MagicMock

    from fastapi_viewsets.decorators.celery_viewset import celery_viewset_client

    paths = _session_openapi(
        celery_viewset_client(celery_app=MagicMock(), task_prefix="items", redis_client=MagicMock())
    )

    assert "401" in paths["/items"]["get"]["responses"]
    assert "401" not in paths["/items/login"]["post"]["responses"]
