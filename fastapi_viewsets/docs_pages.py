"""
The Swagger UI and ReDoc pages of an application, with a link from every operation in ReDoc to the same
operation in Swagger UI, where it can be executed (see docs/guide/endpoint-docs.md).
"""

import html
import inspect
import json

from typing import Any
from urllib.parse import quote

from fastapi import FastAPI, Request
from fastapi.openapi.docs import get_redoc_html, get_swagger_ui_html, get_swagger_ui_oauth2_redirect_html
from fastapi.responses import HTMLResponse
from starlette.routing import Match

HTTP_METHODS = frozenset({"get", "put", "post", "delete", "options", "head", "patch", "trace"})
"""The keys of an OpenAPI path item that are operations."""

UNTAGGED_TAG = "default"
"""The group Swagger UI shows an operation without tags in."""

TRY_LINK_CLASS = "fv-try-link"
"""The class of the `<div>` around a try link in ReDoc."""

REDOC_FONTS = (
    '<link href="https://fonts.googleapis.com/css?family=Montserrat:300,400,700|Roboto:300,400,700" rel="stylesheet">'
)

REDOC_STYLE = f"""<style>
  body {{ margin: 0; padding: 0; }}
  .{TRY_LINK_CLASS} {{ margin-top: .4em; }}
  .{TRY_LINK_CLASS} a {{
    display: inline-block;
    padding: .3em .9em;
    background: #1f6feb;
    color: #fff !important;
    border-radius: .4em;
    font-size: .85em;
    font-weight: 600;
    text-decoration: none !important;
  }}
  .{TRY_LINK_CLASS} a:hover {{ background: #4a90e2; }}
</style>"""

# Appends each operation's link to its description, then renders the schema. A schema that fails to load is
# handed to ReDoc by URL, which shows the error.
REDOC_SCRIPT = """
(function () {
  var container = document.getElementById('redoc');
  fetch(OPENAPI_URL).then(function (response) {
    if (!response.ok) throw new Error(response.statusText);
    return response.json();
  }).then(function (spec) {
    Object.keys(TRY_LINKS).forEach(function (path) {
      Object.keys(TRY_LINKS[path]).forEach(function (method) {
        var operation = spec.paths && spec.paths[path] && spec.paths[path][method];
        if (!operation) return;
        var link = TRY_LINKS[path][method];
        operation.description = operation.description ? operation.description + '\\n\\n' + link : link;
      });
    });
    Redoc.init(spec, {}, container);
  }).catch(function () {
    Redoc.init(OPENAPI_URL, {}, container);
  });
})();
"""


def swagger_ui_anchor(tag: str, operation_id: str) -> str | None:
    """
    The fragment of Swagger UI's deep link to an operation, `#/<tag>/<operation id>`, both percent-encoded.
    `None` when either contains `/`: Swagger UI decodes the fragment before splitting it at `/`.
    """
    if "/" in tag or "/" in operation_id:
        return None
    return f"#/{quote(tag, safe='')}/{quote(operation_id, safe='')}"


def operation_try_links(schema: dict[str, Any], docs_href: str, text: str) -> dict[str, dict[str, str]]:
    """
    The try link of every operation of `schema` that has an `operationId`, by path and method: an HTML `<div>`
    with a link to the operation in the Swagger UI page at `docs_href`. An operation without tags links to
    the `default` group; one Swagger UI cannot deep-link to links to the page.
    """
    links: dict[str, dict[str, str]] = {}
    for path, item in (schema.get("paths") or {}).items():
        for method, operation in item.items():
            if method not in HTTP_METHODS or not operation.get("operationId"):
                continue
            tags = operation.get("tags") or [UNTAGGED_TAG]
            anchor = swagger_ui_anchor(tags[0], operation["operationId"]) or ""
            links.setdefault(path, {})[method] = (
                f'<div class="{TRY_LINK_CLASS}"><a href="{html.escape(docs_href + anchor)}" target="_blank" '
                f'rel="noopener">{html.escape(text)} ↗</a></div>'
            )
    return links


def _script_json(value: Any) -> str:
    """`value` as JSON safe inside an HTML `<script>` element."""
    return json.dumps(value).replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")


def redoc_html(
    *,
    openapi_url: str,
    title: str,
    links: dict[str, dict[str, str]],
    redoc_js_url: str,
    favicon_url: str,
    with_google_fonts: bool,
) -> str:
    """The ReDoc page that renders the schema at `openapi_url` with `links` appended to the operations."""
    return f"""<!DOCTYPE html>
<html>
<head>
<title>{html.escape(title)}</title>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1">
{REDOC_FONTS if with_google_fonts else ""}
<link rel="shortcut icon" href="{html.escape(favicon_url)}">
{REDOC_STYLE}
</head>
<body>
<noscript>ReDoc requires JavaScript to function. Please enable it to browse the documentation.</noscript>
<div id="redoc"></div>
<script src="{html.escape(redoc_js_url)}"></script>
<script>
var OPENAPI_URL = {_script_json(openapi_url)};
var TRY_LINKS = {_script_json(links)};
{REDOC_SCRIPT}</script>
</body>
</html>
"""


def _route_at(app: FastAPI, path: str) -> bool:
    scope = {"type": "http", "method": "GET", "path": path, "root_path": "", "path_params": {}}
    return any(route.matches(scope)[0] == Match.FULL for route in app.router.routes)


def _root_path(request: Request) -> str:
    return request.scope.get("root_path", "").rstrip("/")


def _redoc_default(name: str) -> Any:
    return inspect.signature(get_redoc_html).parameters[name].default


def docs_routes(
    app: FastAPI,
    *,
    docs_url: str | None = "/docs",
    redoc_url: str | None = "/redoc",
    openapi_url: str | None = None,
    title: str | None = None,
    try_links: bool = True,
    try_link_text: str = "Try it in Swagger UI",
    swagger_js_url: str | None = None,
    swagger_css_url: str | None = None,
    redoc_js_url: str | None = None,
    favicon_url: str | None = None,
    with_google_fonts: bool = True,
) -> None:
    """
    Serves the Swagger UI page at `docs_url` and the ReDoc page at `redoc_url`; `None` serves no page. With
    `try_links` and both pages, every operation in ReDoc ends with a link to the same operation in Swagger UI.
    An asset URL left `None` is FastAPI's default. Raises `ValueError` when a route already answers one of the
    paths (FastAPI's own pages: create the app with `docs_url=None, redoc_url=None`) or when there is no
    schema URL.
    """
    schema_url = openapi_url or app.openapi_url
    if not schema_url:
        raise ValueError("docs_routes needs a schema URL: the app has openapi_url=None and none was given")
    for path, page in ((docs_url, "Swagger UI"), (redoc_url, "ReDoc")):
        if path and _route_at(app, path):
            raise ValueError(f"A route already answers GET {path}, where {page} would be served")
    page_title = title or app.title
    swagger_assets = {
        name: value
        for name, value in (
            ("swagger_js_url", swagger_js_url),
            ("swagger_css_url", swagger_css_url),
            ("swagger_favicon_url", favicon_url),
        )
        if value is not None
    }

    if docs_url:
        oauth2_redirect_url = app.swagger_ui_oauth2_redirect_url

        async def swagger_ui_page(request: Request) -> HTMLResponse:
            root_path = _root_path(request)
            return get_swagger_ui_html(
                openapi_url=root_path + schema_url,
                title=f"{page_title} - Swagger UI",
                oauth2_redirect_url=root_path + oauth2_redirect_url if oauth2_redirect_url else None,
                init_oauth=app.swagger_ui_init_oauth,
                swagger_ui_parameters=app.swagger_ui_parameters,
                **swagger_assets,
            )

        app.add_route(docs_url, swagger_ui_page, include_in_schema=False)

        if oauth2_redirect_url and not _route_at(app, oauth2_redirect_url):

            async def swagger_ui_redirect(_request: Request) -> HTMLResponse:
                return get_swagger_ui_oauth2_redirect_html()

            app.add_route(oauth2_redirect_url, swagger_ui_redirect, include_in_schema=False)

    if redoc_url:
        redoc_js = redoc_js_url or _redoc_default("redoc_js_url")
        redoc_favicon = favicon_url or _redoc_default("redoc_favicon_url")
        link_docs = try_links and docs_url

        async def redoc_page(request: Request) -> HTMLResponse:
            root_path = _root_path(request)
            links = operation_try_links(app.openapi(), root_path + docs_url, try_link_text) if link_docs else {}
            return HTMLResponse(
                redoc_html(
                    openapi_url=root_path + schema_url,
                    title=f"{page_title} - ReDoc",
                    links=links,
                    redoc_js_url=redoc_js,
                    favicon_url=redoc_favicon,
                    with_google_fonts=with_google_fonts,
                )
            )

        app.add_route(redoc_url, redoc_page, include_in_schema=False)
