"""The `x-` extensions of the OpenAPI document as a client generator reads them."""

import enum

import pytest

from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient
from pydantic import BaseModel

from fastapi_viewsets.collection_viewset import CollectionViewSet
from fastapi_viewsets.decorators import route_viewset, ViewSetRouter
from fastapi_viewsets.endpoint_docs import endpoint_docs
from fastapi_viewsets.events.scopes import event_scope
from fastapi_viewsets.mixins import ListMixin, LookupItem, LookupMixin, ViewSetMixin
from fastapi_viewsets.mux_ws import transports
from fastapi_viewsets.mux_ws.registry import reset_registry
from fastapi_viewsets.openapi_extensions import complete_viewset_document, EnumVarNames, viewset_operation_id


class Email(BaseModel):
    id: int
    address: str


class Hit(BaseModel):
    address: str


@pytest.fixture(autouse=True)
def _clean_registry():
    reset_registry()
    yield
    reset_registry()


def email_viewset():
    """A fresh email viewset class with a custom action, routed by the caller."""

    @endpoint_docs({"resend": {"client_name": "resendVerification"}})
    class EmailViewSet(CollectionViewSet[int, Email], ViewSetMixin[int, Email], LookupMixin):
        __router = ViewSetRouter()
        lookup_limit = 20

        def __init__(self):
            super().__init__(container={}, pk_field="id")

        async def perform_lookup(self, _context) -> list[LookupItem]:
            return []

        @__router.post("/{pk}/resend")
        async def resend(self, pk: int) -> None:  # noqa: ARG002
            return None

        @transports(rest=True, muxws=False)
        @__router.get("/hits")
        async def hits(self) -> list[Hit]:
            return []

    return EmailViewSet


def document(*routers: APIRouter, **app_kwargs) -> dict:
    app = FastAPI(**app_kwargs)
    for router in routers:
        app.include_router(router)
    return complete_viewset_document(app.openapi())


def operations(doc: dict) -> dict[tuple[str, str], dict]:
    return {(method, path): op for path, item in doc["paths"].items() for method, op in item.items()}


def routing(doc: dict, path: str) -> dict:
    return doc["paths"][f"{path}/schema"]["get"]["x-viewset"]


def test_schema_operation_describes_the_routing():
    router = APIRouter(prefix="/orgs/{org}")
    route_viewset(router, "/emails", register_muxws=True)(email_viewset())

    assert routing(document(router), "/orgs/{org}/emails") == {
        "name": "Email",
        "pk_field_name": "id",
        "item": {"$ref": "#/components/schemas/Email"},
        "input": {
            "create": {"$ref": "#/components/schemas/Email"},
            "update": {"$ref": "#/components/schemas/Email"},
            "partial_update": {"$ref": "#/components/schemas/EmailPartial"},
        },
        "lookup_item": {"$ref": "#/components/schemas/LookupItem"},
        "list_shapes": {"default": "plain", "allowed": ["plain"]},
        "lookup_limit": 20,
        "transports": ["rest", "muxws"],
        "sub_viewsets": [],
        "path_params": ["org"],
    }


def test_each_operation_names_its_routing_transports_and_client_method():
    router = APIRouter()
    route_viewset(router, "/emails", register_muxws=True)(email_viewset())

    ops = operations(document(router))

    retrieve = ops[("get", "/emails/{pk}")]
    assert (retrieve["x-viewset"], retrieve["x-transports"]) == ("Email", ["rest", "muxws"])
    assert "x-viewset-method" not in retrieve
    assert "x-response" not in retrieve
    resend = ops[("post", "/emails/{pk}/resend")]
    assert resend["x-viewset-method"] == "resendVerification"
    assert resend["x-response"] == "void"
    assert ops[("get", "/emails/hits")]["x-transports"] == ["rest"]


def test_an_action_with_its_own_response_model_is_not_void():
    class PingViewSet(ViewSetMixin[int, Email]):
        __router = ViewSetRouter()

        @__router.post("/ping", response_model=Hit)
        async def ping(self) -> None:
            return None

    router = APIRouter()
    route_viewset(router, "/pings")(PingViewSet)

    assert "x-response" not in operations(document(router))[("post", "/pings/ping")]


def test_create_input_is_the_body_without_pk_when_pk_field_name_is_given():
    router = APIRouter()
    route_viewset(router, "/emails", pk_field_name="id")(email_viewset())

    assert routing(document(router), "/emails")["input"]["create"] == {"$ref": "#/components/schemas/EmailNoPK"}


def test_pk_field_name_falls_back_to_the_viewset_and_is_absent_without_pk_routes():
    class Code(BaseModel):
        code: str

    class CodeViewSet(CollectionViewSet[str, Code], ViewSetMixin[str, Code]):
        def __init__(self):
            super().__init__(container={}, pk_field="code")

    class ReportViewSet(ListMixin[Code]):
        async def perform_list(self, _context) -> list[Code]:
            return []

    router = APIRouter()
    route_viewset(router, "/codes")(CodeViewSet)
    route_viewset(router, "/report")(ReportViewSet)
    doc = document(router)

    assert routing(doc, "/codes")["pk_field_name"] == "code"
    assert "pk_field_name" not in routing(doc, "/report")


def test_per_request_viewset_is_constructed_at_routing_only_for_instance_attributes():
    constructed = []

    class CodeViewSet(CollectionViewSet[str, Hit], ViewSetMixin[str, Hit], LookupMixin):
        def __init__(self):
            constructed.append(type(self).__name__)
            super().__init__(container={}, pk_field="address")
            self.lookup_limit = 5

        async def perform_lookup(self, _context) -> list[LookupItem]:
            return []

    class PlainViewSet(CollectionViewSet[str, Hit], ViewSetMixin[str, Hit]):
        def __init__(self):
            constructed.append(type(self).__name__)
            super().__init__(container={}, pk_field="address")

    router = APIRouter()
    route_viewset(router, "/codes", lifecycle="per-request")(CodeViewSet)
    route_viewset(router, "/plain", lifecycle="per-request", pk_field_name="address")(PlainViewSet)
    doc = document(router)

    assert constructed == ["CodeViewSet"]
    assert (routing(doc, "/codes")["pk_field_name"], routing(doc, "/codes")["lookup_limit"]) == ("address", 5)


def test_a_constructor_raising_at_routing_warns_and_reads_the_class():
    class BrokenViewSet(CollectionViewSet[str, Hit], ViewSetMixin[str, Hit]):
        pk_field_name = "address"

        def __init__(self):
            raise RuntimeError("no connection")

    router = APIRouter()
    with pytest.warns(UserWarning, match="no connection"):
        route_viewset(router, "/broken", lifecycle="per-request")(BrokenViewSet)

    assert routing(document(router), "/broken")["pk_field_name"] == "address"


def test_a_class_routed_twice_needs_a_name_for_the_second_routing():
    cls = email_viewset()
    router = APIRouter()
    route_viewset(router, "/emails")(cls)
    route_viewset(router, "/accounts/{account_pk}/emails")(cls)

    with pytest.raises(ValueError, match="two viewset routings are named 'Email'"):
        document(router)

    named = APIRouter()
    route_viewset(named, "/emails")(cls)
    route_viewset(named, "/accounts/{account_pk}/emails", name="AccountEmail")(cls)
    doc = document(named)

    assert routing(doc, "/accounts/{account_pk}/emails")["path_params"] == ["account_pk"]
    assert operations(doc)[("get", "/accounts/{account_pk}/emails/{pk}")]["x-viewset"] == "AccountEmail"
    assert operations(doc)[("get", "/emails/{pk}")]["x-viewset"] == "Email"


def test_sub_viewset_names_its_parent_and_mount():
    class Member(BaseModel):
        id: int

    class MembersViewSet(CollectionViewSet[int, Member], ViewSetMixin[int, Member]):
        def __init__(self):
            super().__init__(container={}, pk_field="id")

    class AccountViewSet(CollectionViewSet[int, Email], ViewSetMixin[int, Email]):
        __router = ViewSetRouter()
        __router.sub_viewset("members", MembersViewSet, name="AccountMembers", openapi_extra={"screen": "members"})

        def __init__(self):
            super().__init__(container={}, pk_field="id")

    router = APIRouter()
    route_viewset(router, "/accounts", openapi_extra={"screen": "accounts"})(AccountViewSet)
    doc = document(router)

    parent = routing(doc, "/accounts")
    child = routing(doc, "/accounts/members")
    assert (parent["name"], parent["sub_viewsets"], parent["extra"]) == ("Account", ["members"], {"screen": "accounts"})
    assert (child["name"], child["parent"], child["extra"]) == (
        "AccountMembers",
        {"name": "Account", "mount": "members"},
        {"screen": "members"},
    )


def test_event_scope_declared_above_route_viewset_is_published():
    router = APIRouter()
    event_scope(lambda _request, _context: "club-1", name="openapi-test-club")(
        route_viewset(router, "/emails")(email_viewset())
    )

    assert routing(document(router), "/emails")["events"] == {"scope": "openapi-test-club"}


def test_the_viewset_schema_endpoint_answers_the_completed_routing():
    router = APIRouter()
    route_viewset(router, "/emails")(email_viewset())
    app = FastAPI()
    app.include_router(router)

    answer = TestClient(app).get("/emails/schema").json()

    assert answer["paths"]["/emails/schema"]["get"]["x-viewset"]["item"] == {"$ref": "#/components/schemas/Email"}


def test_viewset_operation_id_names_operations_by_routing_and_action():
    router = APIRouter()
    route_viewset(router, "/emails")(email_viewset())
    app = FastAPI(generate_unique_id_function=viewset_operation_id)
    app.include_router(router)

    @app.get("/health")
    def health() -> str:
        return "ok"

    ids = {key: op["operationId"] for key, op in operations(app.openapi()).items()}
    assert ids[("post", "/emails/{pk}/resend")] == "Email_resend"
    assert ids[("get", "/emails/schema")] == "Email_schema"
    assert ids[("get", "/health")] == "health_health_get"


def test_invalid_names_are_rejected():
    with pytest.raises(ValueError, match="cannot set client_name"):
        endpoint_docs({"*": {"client_name": "x"}})
    with pytest.raises(ValueError, match="mixin actions"):
        endpoint_docs({"retrieve": {"client_name": "fetchOne"}})
    with pytest.raises(ValueError, match="client_name"):
        endpoint_docs({"resend": {"client_name": "resend-verification"}})
    with pytest.raises(ValueError, match="route_viewset name"):
        route_viewset(APIRouter(), "/emails", name="Profile Email")
    with pytest.raises(ValueError, match="name"):
        ViewSetRouter().sub_viewset("members", email_viewset(), name="1st")


def test_enum_var_names():
    class State(EnumVarNames, enum.IntEnum):
        PRESENT = 1
        ABSENT = 2

    class Attendance(BaseModel):
        state: State

    schema = Attendance.model_json_schema()["$defs"]["State"]
    assert (schema["enum"], schema["x-enum-varnames"]) == ([1, 2], ["PRESENT", "ABSENT"])


def test_lookup_item_of_a_custom_lookup_model():
    class Tag(LookupItem):
        color: str

    class TagViewSet(CollectionViewSet[int, Email], ListMixin[Email], LookupMixin[None, Tag]):
        def __init__(self):
            super().__init__(container={}, pk_field="id")

        async def perform_lookup(self, _context) -> list[Tag]:
            return []

    router = APIRouter()
    route_viewset(router, "/tags")(TagViewSet)

    assert routing(document(router), "/tags")["lookup_item"] == {"$ref": "#/components/schemas/Tag"}
