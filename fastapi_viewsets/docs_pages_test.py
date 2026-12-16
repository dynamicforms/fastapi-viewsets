"""`docs_routes`: the Swagger UI and ReDoc pages, and the try links ReDoc shows."""

import json
import re

from urllib.parse import unquote

import pytest

from fastapi import APIRouter, FastAPI
from fastapi.openapi.docs import get_redoc_html, get_swagger_ui_html
from fastapi.testclient import TestClient
from pydantic import BaseModel

from .collection_viewset import CollectionViewSet
from .decorators import route_viewset
from .docs_pages import docs_routes
from .mixins import RetrieveMixin


def plain_app(**kwargs) -> FastAPI:
    app = FastAPI(title="Shop", **{"docs_url": None, "redoc_url": None, **kwargs})

    @app.get("/items", tags=["Stock items"], operation_id="list_items")
    def list_items():
        return []

    @app.get("/odd", tags=["Čebula & co? 100%"], operation_id="odd.op-id:x")
    def odd():
        return []

    @app.get("/slash", tags=["a/b"], operation_id="slash_tag")
    def slash():
        return []

    @app.post("/untagged", operation_id="untagged_op")
    def untagged():
        return []

    return app


def try_links(page: str) -> dict[str, dict[str, str]]:
    """The links the ReDoc page appends to the operations, by path and method."""
    return json.loads(re.search(r"var TRY_LINKS = (.*);", page)[1])


def href(link: str) -> str:
    return re.search(r'href="([^"]*)"', link)[1]


def swagger_target(fragment_href: str) -> list[str]:
    """What Swagger UI reads from a deep link: the fragment decoded, then split at `/`."""
    return unquote(fragment_href.split("#", 1)[1]).removeprefix("/").split("/")


def test_both_pages_are_served_with_the_app_schema():
    app = plain_app()
    docs_routes(app)
    client = TestClient(app)

    swagger = client.get("/docs")
    redoc = client.get("/redoc")

    assert swagger.status_code == 200
    assert "url: '/openapi.json'" in swagger.text
    assert "<title>Shop - Swagger UI</title>" in swagger.text
    assert redoc.status_code == 200
    assert 'var OPENAPI_URL = "/openapi.json";' in redoc.text
    assert "<title>Shop - ReDoc</title>" in redoc.text
    assert client.get("/docs/oauth2-redirect").status_code == 200


def test_every_operation_links_to_its_swagger_ui_operation():
    app = plain_app()
    docs_routes(app)

    links = try_links(TestClient(app).get("/redoc").text)

    assert href(links["/items"]["get"]) == "/docs#/Stock%20items/list_items"
    assert ">Try it in Swagger UI ↗</a>" in links["/items"]["get"]


def test_special_characters_in_tag_and_operation_id_reach_swagger_ui_unchanged():
    app = plain_app()
    docs_routes(app)

    links = try_links(TestClient(app).get("/redoc").text)

    assert swagger_target(href(links["/odd"]["get"])) == ["Čebula & co? 100%", "odd.op-id:x"]


def test_untagged_operation_links_to_the_default_group():
    app = plain_app()
    docs_routes(app)

    links = try_links(TestClient(app).get("/redoc").text)

    assert swagger_target(href(links["/untagged"]["post"])) == ["default", "untagged_op"]


def test_slash_in_tag_links_to_the_swagger_ui_page():
    app = plain_app()
    docs_routes(app)

    links = try_links(TestClient(app).get("/redoc").text)

    assert href(links["/slash"]["get"]) == "/docs"


def test_viewset_operations_link_to_their_tag_group():
    class Row(BaseModel):
        id: int

    router = APIRouter()

    @route_viewset(router, "/emails", pk_field_name="id", register_muxws=False)
    class ProfileEmailViewSet(CollectionViewSet[int, Row], RetrieveMixin[int, Row]):
        def __init__(self):
            super().__init__(container={}, pk_field="id")

    app = FastAPI(docs_url=None, redoc_url=None)
    app.include_router(router)
    docs_routes(app)
    client = TestClient(app)

    links = try_links(client.get("/redoc").text)
    operation = client.get("/openapi.json").json()["paths"]["/emails/{pk}"]["get"]

    assert swagger_target(href(links["/emails/{pk}"]["get"])) == ["Profile email", operation["operationId"]]


def test_served_schema_has_no_try_links():
    app = plain_app()
    docs_routes(app)

    schema = TestClient(app).get("/openapi.json").json()

    assert "description" not in schema["paths"]["/items"]["get"]


def test_mounted_app_prefixes_schema_and_links_with_its_mount_path():
    app = plain_app()
    docs_routes(app)
    outer = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    outer.mount("/api", app)
    client = TestClient(outer)

    redoc = client.get("/api/redoc").text
    swagger = client.get("/api/docs").text

    assert 'var OPENAPI_URL = "/api/openapi.json";' in redoc
    assert href(try_links(redoc)["/items"]["get"]) == "/api/docs#/Stock%20items/list_items"
    assert "url: '/api/openapi.json'" in swagger
    assert "oauth2RedirectUrl: window.location.origin + '/api/docs/oauth2-redirect'" in swagger


def test_server_root_path_prefixes_schema_and_links():
    app = plain_app()
    docs_routes(app)

    redoc = TestClient(app, root_path="/shop").get("/redoc").text

    assert 'var OPENAPI_URL = "/shop/openapi.json";' in redoc
    assert href(try_links(redoc)["/items"]["get"]) == "/shop/docs#/Stock%20items/list_items"


def test_custom_paths_title_and_schema_url():
    app = plain_app(openapi_url=None)

    @app.get("/api/schema.json", include_in_schema=False)
    def schema():
        return app.openapi()

    docs_routes(app, docs_url="/api/swagger", redoc_url="/api/redoc", openapi_url="/api/schema.json", title="API")
    client = TestClient(app)

    redoc = client.get("/api/redoc").text

    assert "<title>API - ReDoc</title>" in redoc
    assert 'var OPENAPI_URL = "/api/schema.json";' in redoc
    assert href(try_links(redoc)["/items"]["get"]) == "/api/swagger#/Stock%20items/list_items"
    assert "url: '/api/schema.json'" in client.get("/api/swagger").text
    assert client.get("/docs").status_code == 404


def test_without_try_links_redoc_appends_nothing():
    app = plain_app()
    docs_routes(app, try_links=False)

    assert try_links(TestClient(app).get("/redoc").text) == {}


def test_without_swagger_ui_page_redoc_appends_nothing():
    app = plain_app()
    docs_routes(app, docs_url=None)
    client = TestClient(app)

    assert try_links(client.get("/redoc").text) == {}
    assert client.get("/docs").status_code == 404


def test_link_text_is_escaped():
    app = plain_app()
    docs_routes(app, try_link_text="<Run> & see")

    page = TestClient(app).get("/redoc").text

    assert ">&lt;Run&gt; &amp; see ↗</a>" in try_links(page)["/items"]["get"]
    assert "<Run>" not in page


def test_assets_default_to_fastapis_and_can_be_replaced():
    app = plain_app()
    docs_routes(app)
    custom = plain_app()
    docs_routes(
        custom,
        swagger_js_url="/static/swagger.js",
        swagger_css_url="/static/swagger.css",
        redoc_js_url="/static/redoc.js",
        favicon_url="/static/icon.png",
        with_google_fonts=False,
    )
    fastapi_swagger = get_swagger_ui_html(openapi_url="/openapi.json", title="t").body.decode()
    fastapi_redoc = get_redoc_html(openapi_url="/openapi.json", title="t").body.decode()

    default_redoc = TestClient(app).get("/redoc").text
    custom_swagger = TestClient(custom).get("/docs").text
    custom_redoc = TestClient(custom).get("/redoc").text

    assert re.search(r'src="([^"]*redoc[^"]*)"', fastapi_redoc)[1] in default_redoc
    assert re.search(r'src="([^"]*swagger[^"]*)"', fastapi_swagger)[1] in TestClient(app).get("/docs").text
    assert '<script src="/static/swagger.js">' in custom_swagger
    assert '<link type="text/css" rel="stylesheet" href="/static/swagger.css">' in custom_swagger
    assert '<script src="/static/redoc.js"></script>' in custom_redoc
    assert 'href="/static/icon.png"' in custom_redoc
    assert "fonts.googleapis.com" not in custom_redoc


@pytest.mark.parametrize(("pages", "path"), [({"redoc_url": None}, "/docs"), ({"docs_url": None}, "/redoc")])
def test_path_fastapi_already_serves_is_refused(pages, path):
    app = FastAPI()

    with pytest.raises(ValueError, match=f"A route already answers GET {path}"):
        docs_routes(app, **pages)


def test_app_without_schema_url_is_refused():
    app = plain_app(openapi_url=None)

    with pytest.raises(ValueError, match="openapi_url=None"):
        docs_routes(app)
