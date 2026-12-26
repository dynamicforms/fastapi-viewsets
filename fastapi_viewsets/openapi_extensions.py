"""
OpenAPI extensions a client generator reads: the routing of each viewset (`x-viewset` on `GET {base}/schema`), the
viewset, transports and client method of each operation, void responses, enum member names and field labels.
See docs/guide/openapi-extensions.md.
"""

import re

from typing import Any

from fastapi.routing import APIRoute
from fastapi.utils import generate_unique_id

ACTION_EXTENSION = "x-viewset-action"
"""
The OpenAPI extension naming the viewset method serving an operation (`top_rated` for `GET /tracks/top-rated`),
by which a client matches a custom endpoint; the path may hold parameters or differ from the method name.
"""

VIEWSET_EXTENSION = "x-viewset"
"""The routing's metadata on its `GET {base}/schema` operation, the routing's name on each of its other operations."""

TRANSPORTS_EXTENSION = "x-transports"
"""The transports an operation is served on: `["rest"]`, `["muxws"]` or `["rest", "muxws"]`."""

METHOD_EXTENSION = "x-viewset-method"
"""The client method name of an operation, from the `@endpoint_docs` key `client_name`; absent without one."""

RESPONSE_EXTENSION = "x-response"
"""`"void"` on an operation whose action is annotated `-> None`."""

ENUM_VARNAMES_EXTENSION = "x-enum-varnames"
"""The member names of an enum schema, in the order of its `enum` values."""

LABEL_EXTENSION = "x-label"
"""A field's label: text or a translation key."""

BLANK_EXTENSION = "x-blank"
"""Whether a field may be left empty in a form."""

ROUTINGS_ATTRIBUTE = "__viewset_routings__"
"""The class attribute listing the `x-viewset` objects of the class's routings, in routing order."""

NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
"""The names a routing (`route_viewset(name=)`) and a client method (`client_name`) accept."""

MIXIN_ACTIONS = frozenset(
    {
        "create",
        "bulk_create",
        "list_items",
        "retrieve",
        "update",
        "partial_update",
        "bulk_update",
        "bulk_partial_update",
        "destroy",
        "bulk_destroy",
        "lookup",
        "schema",
    }
)
"""The actions the mixins provide; a client names their methods itself, so they take no `client_name`."""

INPUT_ACTIONS = ("create", "update", "partial_update")
"""The actions whose request bodies `x-viewset.input` names."""


def viewset_name(cls: type) -> str:
    """The default routing name of `cls`: its class name without the `ViewSet` suffix, else the class name."""
    return cls.__name__.removesuffix("ViewSet") or cls.__name__


def check_name(name: Any, what: str) -> None:
    """Raises `ValueError` for a `name` that is not a string matching `NAME`."""
    if not isinstance(name, str) or not NAME.match(name):
        raise ValueError(f"{what} {name!r} is not a name of letters, digits and '_' that does not start with a digit")


class EnumVarNames:
    """
    Mixin for a Python `Enum`: its JSON schema lists the member names under `x-enum-varnames`, in the order of
    the `enum` values (`class State(EnumVarNames, IntEnum)`).
    """

    @classmethod
    def __get_pydantic_json_schema__(cls, core_schema, handler):
        schema = handler(core_schema)
        target = handler.resolve_ref_schema(schema)
        target[ENUM_VARNAMES_EXTENSION] = [member.name for member in cls]  # type: ignore[attr-defined]
        return schema


def viewset_operation_id(route: APIRoute) -> str:
    """
    A `generate_unique_id_function` naming a viewset operation `<x-viewset name>_<action>`
    (`ProfileEmail_resend_verification`); any other route keeps FastAPI's id. A route serving several methods has
    one id for all of them.
    """
    extra = route.openapi_extra or {}
    viewset = extra.get(VIEWSET_EXTENSION)
    action = extra.get(ACTION_EXTENSION)
    if isinstance(viewset, dict):
        viewset, action = viewset.get("name"), action or "schema"
    if isinstance(viewset, str) and isinstance(action, str):
        return f"{viewset}_{action}"
    return generate_unique_id(route)


def _operations(document: dict[str, Any]):
    for path, item in (document.get("paths") or {}).items():
        for operation in item.values():
            if isinstance(operation, dict):
                yield path, operation


def _json_schema(content: dict[str, Any] | None) -> dict[str, Any] | None:
    return ((content or {}).get("application/json") or {}).get("schema")


def _response_schema(operation: dict[str, Any]) -> dict[str, Any] | None:
    for status, response in (operation.get("responses") or {}).items():
        if str(status).startswith("2"):
            return _json_schema(response.get("content"))
    return None


def _record_ref(schema: dict[str, Any] | None, components: dict[str, Any], listed: bool) -> dict[str, Any] | None:
    """
    The `$ref` of the record `schema` answers: the schema itself when it is a `$ref` (unless `listed`), through a
    nullable `anyOf`, and when `listed` through an array, a union of list shapes and a page's `results`.
    """
    for _ in range(8):
        if not isinstance(schema, dict):
            return None
        options = schema.get("anyOf") or schema.get("oneOf")
        if options:
            schema = next((option for option in options if option.get("type") != "null"), None)
            continue
        if listed and schema.get("type") == "array":
            schema, listed = schema.get("items"), False
            continue
        if listed and "results" in (schema.get("properties") or {}):
            schema = schema["properties"]["results"]
            continue
        ref = schema.get("$ref")
        if not ref:
            return None
        if not listed:
            return {"$ref": ref}
        schema = components.get(ref.rsplit("/", 1)[-1])
    return None


_COMPLETED_KEYS = ("name", "pk_field_name", "item", "input", "lookup_item")


def complete_viewset_document(document: dict[str, Any]) -> dict[str, Any]:
    """
    Completes the `x-viewset` objects of `document` (an OpenAPI document as a dict, changed in place and returned)
    with the schemas the routing's operations name, in the document's component names: `item` (the record of
    `retrieve`, else of `list`, else of a write's answer), `input` (the body of `create`, `update` and
    `partial_update`, by action) and `lookup_item` (an item of `lookup`'s answer), each absent where its operation
    or schema is. Keys without a value are left out, as in `app.openapi()`. Raises `ValueError` for two routings of
    one name.
    """
    components = (document.get("components") or {}).get("schemas") or {}
    routings: dict[str, tuple[str, dict[str, Any]]] = {}
    actions: dict[str, dict[str, dict[str, Any]]] = {}
    for path, operation in _operations(document):
        extension = operation.get(VIEWSET_EXTENSION)
        if isinstance(extension, dict):
            name = extension.get("name")
            if name in routings:
                raise ValueError(
                    f"two viewset routings are named {name!r} (at {routings[name][0]!r} and {path!r}); pass "
                    f"route_viewset(name=...) or sub_viewset(name=...) to one of them"
                )
            routings[name] = (path, operation)
        elif isinstance(extension, str):
            actions.setdefault(extension, {}).setdefault(operation.get(ACTION_EXTENSION), operation)

    for name, (_path, operation) in routings.items():
        extension = operation[VIEWSET_EXTENSION]
        own = actions.get(name, {})

        def answered(action: str, listed: bool = False, own=own) -> dict[str, Any] | None:
            return _record_ref(_response_schema(own[action]), components, listed) if action in own else None

        item = answered("retrieve") or answered("list_items", listed=True)
        for action in INPUT_ACTIONS:
            item = item or answered(action)
        inputs = {}
        for action in INPUT_ACTIONS:
            body = _json_schema((own.get(action, {}).get("requestBody") or {}).get("content"))
            ref = _record_ref(body, components, listed=False)
            if ref is not None:
                inputs[action] = ref
        rest = {key: value for key, value in extension.items() if key not in _COMPLETED_KEYS}
        completed = {
            "name": extension.get("name"),
            "pk_field_name": extension.get("pk_field_name"),
            "item": item,
            "input": inputs or None,
            "lookup_item": answered("lookup", listed=True),
            **rest,
        }
        operation[VIEWSET_EXTENSION] = {key: value for key, value in completed.items() if value is not None}
    return document


def has_viewset_routing(document: dict[str, Any]) -> bool:
    """Whether `document` holds an `x-viewset` object of a routing."""
    return any(isinstance(operation.get(VIEWSET_EXTENSION), dict) for _path, operation in _operations(document))
