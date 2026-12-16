# docs_routes — API Reference

```python
from fastapi_viewsets.docs_pages import docs_routes, operation_try_links, redoc_html, swagger_ui_anchor
```

The pages are described in [Documenting endpoints](../guide/endpoint-docs#the-documentation-pages-swagger-ui-and-redoc).

## docs_routes

```python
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
) -> None: ...
```

Adds the Swagger UI and ReDoc routes to `app`, outside the schema.

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `docs_url` | `str \| None` | `"/docs"` | Path of the Swagger UI page; `None` serves none, and ReDoc shows no try links |
| `redoc_url` | `str \| None` | `"/redoc"` | Path of the ReDoc page; `None` serves none |
| `openapi_url` | `str \| None` | `None` | Path of the schema both pages load; `None` is `app.openapi_url` |
| `title` | `str \| None` | `None` | Page titles: `{title} - Swagger UI` and `{title} - ReDoc`; `None` is `app.title` |
| `try_links` | `bool` | `True` | Whether ReDoc ends every operation with a link to it in Swagger UI |
| `try_link_text` | `str` | `"Try it in Swagger UI"` | Text of the link, followed by `↗`; HTML-escaped |
| `swagger_js_url`, `swagger_css_url` | `str \| None` | `None` | Swagger UI's script and stylesheet; `None` is FastAPI's default |
| `redoc_js_url` | `str \| None` | `None` | ReDoc's script; `None` is FastAPI's default |
| `favicon_url` | `str \| None` | `None` | Favicon of both pages; `None` is FastAPI's default |
| `with_google_fonts` | `bool` | `True` | Whether the ReDoc page loads its fonts from Google Fonts |

Raises `ValueError` when a route already answers `GET` at `docs_url` or `redoc_url` (an app created
without `docs_url=None, redoc_url=None` serves FastAPI's pages there), or when both `openapi_url` and
`app.openapi_url` are `None`.

Every URL a page uses, the schema, the try links and the OAuth2 redirect, is prefixed with the
request's `root_path` (a mount, a server root path). The Swagger UI page passes `app.swagger_ui_parameters`
and `app.swagger_ui_init_oauth` to Swagger UI; with `app.swagger_ui_oauth2_redirect_url` set and no route
at it, `docs_routes` serves the OAuth2 redirect page there. The try links are built from `app.openapi()`
on every request of the ReDoc page.

## swagger_ui_anchor

```python
def swagger_ui_anchor(tag: str, operation_id: str) -> str | None: ...
```

The fragment of Swagger UI's deep link to an operation, `#/<tag>/<operationId>`, both percent-encoded;
`None` when either contains `/`, which Swagger UI cannot deep-link to.

## operation_try_links

```python
def operation_try_links(schema: dict[str, Any], docs_href: str, text: str) -> dict[str, dict[str, str]]: ...
```

The try link of every operation of `schema` with an `operationId`, by path and lowercase method:
`<div class="fv-try-link"><a href="{docs_href}{anchor}" target="_blank" rel="noopener">{text} ↗</a></div>`.
The anchor uses the operation's first tag, `default` without tags; an operation without an anchor links
to `docs_href`.

## redoc_html

```python
def redoc_html(
    *,
    openapi_url: str,
    title: str,
    links: dict[str, dict[str, str]],
    redoc_js_url: str,
    favicon_url: str,
    with_google_fonts: bool,
) -> str: ...
```

The ReDoc page: loads the schema from `openapi_url`, appends `links[path][method]` to the description of
each operation, separated by an empty line, and renders the result. A schema that fails to load is
passed to ReDoc by URL, which shows the error.
