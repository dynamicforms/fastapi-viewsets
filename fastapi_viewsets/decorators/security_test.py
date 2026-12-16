import pytest

from fastapi import APIRouter, FastAPI
from fastapi.security import APIKeyCookie, APIKeyHeader
from fastapi.testclient import TestClient
from pydantic import BaseModel

from fastapi_viewsets.action_configuration import action_configuration
from fastapi_viewsets.conf import settings
from fastapi_viewsets.context import ByAction, Context
from fastapi_viewsets.context.auth import auth_context_processor, Authentication, authentication_classes
from fastapi_viewsets.context.auth.jwt import encode_jwt, JWTAuthBackend
from fastapi_viewsets.context.auth.static import StaticUserAuthBackend, StaticUserCookieAuthBackend
from fastapi_viewsets.decorators import route_viewset
from fastapi_viewsets.decorators.sub_viewsets import ViewSetRouter
from fastapi_viewsets.endpoint_docs import endpoint_docs
from fastapi_viewsets.middleware.auth import Session
from fastapi_viewsets.mixins import ListMixin, RetrieveMixin

USERS = {"tok-jure": {"id": 1, "username": "jure"}}
SECRET = "a-jwt-secret-long-enough-for-hs256-keys"  # noqa: S105
HEADER = StaticUserAuthBackend(USERS)
COOKIE = StaticUserCookieAuthBackend(USERS)
BEARER = JWTAuthBackend(secret=SECRET)
REQUIRED = [{"sessionCookie": []}, {"sessionToken": []}]


class Item(BaseModel):
    id: int
    name: str


@pytest.fixture(autouse=True)
def auth_settings(monkeypatch):
    monkeypatch.setattr(settings, "viewsets_context_processors", [auth_context_processor])
    monkeypatch.setattr(settings, "viewsets_command_middleware", [Session()])
    monkeypatch.setattr(settings, "viewsets_auth_processors", [COOKIE, HEADER])


def build(viewset: type, base_path: str = "/items") -> tuple[TestClient, dict, dict]:
    """The client of an app with `viewset`, its OpenAPI document and the viewset's `/schema`."""
    router = APIRouter()
    route_viewset(router, base_path=base_path)(viewset)
    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    return client, app.openapi(), client.get(f"{base_path}/schema", headers={"x-session-token": "tok-jure"}).json()


class Items(ListMixin[Item], RetrieveMixin[int, Item]):
    async def perform_list(self, context: Context) -> list[Item]:
        user = await context.user
        return [Item(id=1, name=user["username"] if user else "anonymous")]

    async def perform_retrieve(self, context: Context, pk: int) -> Item:
        user = await context.user
        return Item(id=pk, name=user["username"] if user else "anonymous")


def test_the_backends_in_effect_document_the_security_of_every_operation():
    class ItemViewSet(Items):
        pass

    _client, document, schema = build(ItemViewSet)
    for doc in (document, schema):
        for operations in doc["paths"].values():
            assert operations["get"]["security"] == REQUIRED
        schemes = doc["components"]["securitySchemes"]
        assert schemes["sessionCookie"] == {"type": "apiKey", "in": "cookie", "name": "sessionid"}
        assert schemes["sessionToken"] == {"type": "apiKey", "in": "header", "name": "x-session-token"}


def test_the_session_configuration_decides_whether_the_schemes_are_alternatives_or_optional(monkeypatch):
    @action_configuration({Session: ByAction(list_items=Session.OPTIONAL, retrieve=False)})
    class ItemViewSet(Items):
        pass

    client, document, _schema = build(ItemViewSet)
    assert document["paths"]["/items"]["get"]["security"] == [{}, *REQUIRED]
    assert document["paths"]["/items/{pk}"]["get"]["security"] == []
    assert document["paths"]["/items/schema"]["get"]["security"] == REQUIRED
    assert "401" not in document["paths"]["/items"]["get"]["responses"]
    assert client.get("/items").json() == [{"id": 1, "name": "anonymous"}]
    assert client.get("/items", headers={"x-session-token": "tok-jure"}).json() == [{"id": 1, "name": "jure"}]

    monkeypatch.setattr(settings, "viewsets_command_middleware", [])

    class Unchecked(Items):
        pass

    _client, document, _schema = build(Unchecked)
    assert document["paths"]["/items"]["get"]["security"] == [{}, *REQUIRED]


def test_an_action_overrides_the_backends_that_authenticate_it():
    class ItemViewSet(Items):
        @authentication_classes(BEARER)
        @action_configuration({Session: True})
        async def perform_retrieve(self, context: Context, pk: int) -> Item:
            return await super().perform_retrieve(context, pk)

    client, document, schema = build(ItemViewSet)
    assert client.get("/items", headers={"x-session-token": "tok-jure"}).status_code == 200
    assert client.get("/items/3", headers={"x-session-token": "tok-jure"}).status_code == 401
    token = encode_jwt({"username": "ana"}, secret=SECRET)
    answer = client.get("/items/3", headers={"authorization": f"Bearer {token}"})
    assert answer.json() == {"id": 3, "name": "ana"}
    assert client.get("/items", headers={"authorization": f"Bearer {token}"}).status_code == 401
    for doc in (document, schema):
        assert doc["paths"]["/items/{pk}"]["get"]["security"] == [{"bearerAuth": []}]
        assert doc["paths"]["/items"]["get"]["security"] == REQUIRED
        assert doc["components"]["securitySchemes"]["bearerAuth"] == {
            "type": "http",
            "scheme": "bearer",
            "bearerFormat": "JWT",
        }


def test_an_empty_backend_list_authenticates_nobody(monkeypatch):
    monkeypatch.setattr(settings, "viewsets_security_scheme", APIKeyHeader(name="x-legacy", auto_error=False))

    @action_configuration({Authentication: [], Session: False})
    class ItemViewSet(Items):
        pass

    client, document, _schema = build(ItemViewSet)
    assert client.get("/items", headers={"x-session-token": "tok-jure"}).json() == [{"id": 1, "name": "anonymous"}]
    assert document["paths"]["/items"]["get"]["security"] == []
    assert "securitySchemes" not in document.get("components", {})

    @authentication_classes()
    class Unreachable(Items):
        pass

    with pytest.raises(ValueError, match="Unreachable: action '.+' requires a user"):
        build(Unreachable, "/unreachable")


def test_a_sub_viewset_operation_needs_the_credentials_of_its_parent_and_its_own():
    class Members(Items):
        pass

    @authentication_classes(BEARER)
    class Clubs(Items):
        __router = ViewSetRouter()
        __router.sub_viewset("members", Members)

    client, document, _schema = build(Clubs, "/clubs")
    token = encode_jwt({"username": "ana"}, secret=SECRET)
    bearer = {"authorization": f"Bearer {token}"}
    schema = client.get("/clubs/members/schema", headers={**bearer, "x-session-token": "tok-jure"}).json()
    for doc in (document, schema):
        assert doc["paths"]["/clubs/members"]["get"]["security"] == [
            {"bearerAuth": [], "sessionCookie": []},
            {"bearerAuth": [], "sessionToken": []},
        ]
    assert client.get("/clubs/members", headers=bearer).status_code == 401
    assert client.get("/clubs/members", headers={"x-session-token": "tok-jure"}).status_code == 401
    answer = client.get("/clubs/members", headers={**bearer, "x-session-token": "tok-jure"})
    assert answer.json() == [{"id": 1, "name": "jure"}]


def test_a_public_sub_viewset_under_a_required_parent_needs_the_parents_credential():
    @action_configuration({Session: False})
    class Members(Items):
        pass

    class Clubs(Items):
        __router = ViewSetRouter()
        __router.sub_viewset("members", Members)

    client, document, _schema = build(Clubs, "/clubs")
    operation = document["paths"]["/clubs/members"]["get"]
    assert operation["security"] == REQUIRED
    assert "401" in operation["responses"]
    assert client.get("/clubs/members").status_code == 401
    assert client.get("/clubs/members", headers={"x-session-token": "tok-jure"}).status_code == 200


def test_parent_and_sub_viewset_with_the_same_backends_document_each_alternative_once():
    @action_configuration({Session: Session.OPTIONAL})
    class Members(Items):
        pass

    class Clubs(Items):
        __router = ViewSetRouter()
        __router.sub_viewset("members", Members)

    _client, document, _schema = build(Clubs, "/clubs")
    assert document["paths"]["/clubs/members"]["get"]["security"] == REQUIRED


def test_a_subclass_keeps_the_class_level_configuration_it_does_not_override():
    @action_configuration({Session: False})
    class Public(Items):
        pass

    @authentication_classes(BEARER)
    class BearerPublic(Public):
        pass

    client, document, _schema = build(BearerPublic)
    assert document["paths"]["/items"]["get"]["security"] == []
    assert client.get("/items").json() == [{"id": 1, "name": "anonymous"}]
    token = encode_jwt({"username": "ana"}, secret=SECRET)
    assert client.get("/items", headers={"authorization": f"Bearer {token}"}).json() == [{"id": 1, "name": "ana"}]


def test_declared_security_wins_over_the_derived_one():
    @endpoint_docs({"retrieve": {"openapi_extra": {"security": [{"sessionToken": []}]}}})
    class ItemViewSet(Items):
        pass

    _client, document, _schema = build(ItemViewSet)
    assert document["paths"]["/items/{pk}"]["get"]["security"] == [{"sessionToken": []}]
    assert document["paths"]["/items"]["get"]["security"] == REQUIRED


def test_the_security_scheme_setting_documents_backends_that_declare_no_scheme(monkeypatch):
    class Undeclared(StaticUserAuthBackend):
        def openapi_security_scheme(self) -> None:
            return None

    legacy = APIKeyHeader(name="x-session-token", auto_error=False)
    monkeypatch.setattr(settings, "viewsets_security_scheme", legacy)
    monkeypatch.setattr(settings, "viewsets_auth_processors", [Undeclared(USERS)])

    class ItemViewSet(Items):
        pass

    @authentication_classes(COOKIE)
    class CookieViewSet(Items):
        pass

    _client, document, _schema = build(ItemViewSet)
    assert document["paths"]["/items"]["get"]["security"] == [{"APIKeyHeader": []}]
    assert list(document["components"]["securitySchemes"]) == ["APIKeyHeader"]

    _client, document, _schema = build(CookieViewSet, "/cookies")
    assert document["paths"]["/cookies"]["get"]["security"] == [{"sessionCookie": []}]
    assert list(document["components"]["securitySchemes"]) == ["sessionCookie"]


def test_a_scheme_declared_with_auto_error_does_not_reject_a_call():
    class Strict(StaticUserCookieAuthBackend):
        def openapi_security_scheme(self) -> APIKeyCookie:
            return APIKeyCookie(name=self.cookie_name, scheme_name=self.scheme_name)

    @authentication_classes(Strict(USERS), HEADER)
    class ItemViewSet(Items):
        pass

    client, _document, _schema = build(ItemViewSet)
    assert client.get("/items", headers={"x-session-token": "tok-jure"}).status_code == 200
