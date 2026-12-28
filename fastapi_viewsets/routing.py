"""
Request transports (REST, muxws) and routes that match only on the transports they are published on.
Both transports go through the same application router, middleware and exception handlers.
"""

import asyncio
import copy
import dataclasses
import inspect
import threading

from collections.abc import Awaitable, Callable
from concurrent.futures import Future
from functools import cache
from typing import Any, get_origin

from fastapi import FastAPI
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, create_model, Field
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException
from starlette.requests import ClientDisconnect, Request
from starlette.routing import Match
from starlette.types import Message, Receive, Scope, Send

from .endpoint_docs import merge_openapi_extra, viewset_tags
from .error_responses import (
    answers_unhandled_itself,
    error_response,
    EXCEPTION_HANDLERS_SCOPE_KEY,
    translate_error,
    uniform_exception_handlers,
)
from .openapi_extensions import complete_viewset_document

try:
    from fastapi.routing import _effective_route_context_var
except ImportError:  # FastAPI before included routes got an effective route context
    _effective_route_context_var = None

TRANSPORT_SCOPE_KEY = "fastapi_viewsets.transport"
"""The ASGI scope key a transport writes its name under. A request without it is a REST request."""

PEER_SCOPE_KEY = "fastapi_viewsets.peer"
"""ASGI scope key of the muxws peer a command arrived on (None if not passed); absent on REST."""

GATE_RUN_SCOPE_KEY = "fastapi_viewsets.events.gate"
"""ASGI scope key set on an events gate run's request, holding the gate action's name."""

REST = "rest"
MUXWS = "muxws"


def request_transport(scope: Scope) -> str:
    """The transport a request arrived over: `scope[TRANSPORT_SCOPE_KEY]`, or `"rest"` without it."""
    return scope.get(TRANSPORT_SCOPE_KEY, REST)


BODY_DOCS_ATTRIBUTE = "__viewset_body_docs__"
"""The endpoint attribute holding the `BodyDocs` of its action."""


@dataclasses.dataclass(frozen=True)
class BodyDocs:
    """The `@endpoint_docs` `body` of one action, as `BodyDocsRoute` applies it."""

    viewset: type
    action: str
    name: str | None = None
    description: str | None = None
    declared: bool = False
    """The action's own entry has `body`: an endpoint without a request body raises `ValueError`."""

    @property
    def label(self) -> str:
        return f"{self.viewset.__module__}.{self.viewset.__qualname__}.{self.action}"


_BODY_DOCS_APPLIED = "_viewset_body_docs_applied"


@dataclasses.dataclass(frozen=True)
class _NamedBody:
    docs: BodyDocs
    """The first `BodyDocs` that named the body."""
    model: type[BaseModel]
    schema: dict[str, Any]
    """The JSON schema of `model`; another body of the same name must have this schema."""


# body schema name -> the first body declared under it
_named_bodies: dict[str, _NamedBody] = {}


def is_generated_body(route: APIRoute) -> bool:
    """Whether the route's request body schema is the one FastAPI builds from several parameters (`Body_<id>`)."""
    annotation = route.body_field.field_info.annotation if route.body_field is not None else None
    return getattr(annotation, "__name__", None) == f"Body_{route.unique_id}"


def _renamed_body_model(route: APIRoute, docs: BodyDocs) -> type[BaseModel]:
    """
    The generated body model of `route` under `docs.name`. Bodies of one name share one schema, so the OpenAPI
    document holds that schema once, under that name; a body of the name with another schema raises `ValueError`.
    """
    known = _named_bodies.get(docs.name)
    if known is not None and known.docs == docs:
        return known.model
    model = route.body_field.field_info.annotation
    renamed = create_model(docs.name, __base__=model, __doc__=docs.description, __module__=model.__module__)
    schema = renamed.model_json_schema()
    if known is None:
        _named_bodies[docs.name] = _NamedBody(docs, renamed, schema)
    elif known.schema != schema:
        raise ValueError(
            f"@endpoint_docs body name {docs.name!r} of {docs.label} is already the body name of {known.docs.label}, "
            "whose body schema differs"
        )
    return renamed


def apply_body_docs(route: APIRoute) -> None:
    """
    Applies the `BodyDocs` of the route's endpoint: `description` as the request body's description, and on a body
    schema FastAPI generates, `name` as its name and `description` as its description. Raises `ValueError` for a
    declared body on a route without a request body and for a `name` on a body FastAPI does not generate.
    """
    docs: BodyDocs | None = getattr(route.endpoint, BODY_DOCS_ATTRIBUTE, None)
    if docs is None:
        return
    if route.body_field is None:
        if docs.declared:
            raise ValueError(f"@endpoint_docs on {docs.label} documents a body; the endpoint has no request body")
        return
    generated = is_generated_body(route)
    if docs.name and not generated:
        model = route.body_field.field_info.annotation
        plain_class = isinstance(model, type) and get_origin(model) is None
        if plain_class and issubclass(model, BaseModel):
            raise ValueError(
                f"@endpoint_docs on {docs.label} names the body {docs.name!r}; its body is the model "
                f"{model.__name__!r}, whose schema other operations may share - rename the model instead"
            )
        shown = model.__name__ if plain_class else str(model)
        raise ValueError(
            f"@endpoint_docs on {docs.label} names the body {docs.name!r}; its body is the single parameter of type "
            f"{shown!r}, not a schema FastAPI generates - only a generated body schema takes a name"
        )
    if generated and (docs.name or docs.description):
        model = route.body_field.field_info.annotation
        if docs.name:
            renamed = _renamed_body_model(route, docs)
        else:
            renamed = create_model(
                model.__name__, __base__=model, __doc__=docs.description, __module__=model.__module__
            )
        field_info = copy.copy(route.body_field.field_info)
        field_info.annotation = renamed
        route.body_field = dataclasses.replace(route.body_field, field_info=field_info)
    if docs.description:
        route.openapi_extra = merge_openapi_extra(
            route.openapi_extra, {"requestBody": {"description": docs.description}}
        )


class BodyDocsRoute(APIRoute):
    """
    An `APIRoute` applying the `@endpoint_docs` `body` of its endpoint (`apply_body_docs`), also to the state FastAPI
    derives from the route when a router including it is included elsewhere.
    """

    def get_route_handler(self) -> Callable:
        # An included route's state, body schema included, is built in a separate object that FastAPI holds in
        # `_effective_route_context_var` while it calls this method; FastAPI versions without it copy the route.
        context = _effective_route_context_var.get() if _effective_route_context_var is not None else None
        target = context if context is not None and getattr(context, "original_route", None) is self else self
        if not getattr(target, _BODY_DOCS_APPLIED, False):
            apply_body_docs(target)
            setattr(target, _BODY_DOCS_APPLIED, True)
        return super().get_route_handler()


class TransportRoute(BodyDocsRoute):
    """
    An `APIRoute` matching only requests over one of `transports`, answering its errors with an
    `ApiErrorBody` without registered handlers. An exception `translate_error()` translates is answered as its
    translation by the request's exception handlers; any other unhandled exception becomes 500 `unhandled_error`
    and is re-raised for logging; the application's own handlers still take precedence. A request whose client
    disconnects while its body is read (`ClientDisconnect`) ends without an answer and without an error.
    """

    transports: frozenset[str] = frozenset({REST, MUXWS})

    def matches(self, scope: Scope) -> tuple[Match, Scope]:
        if scope["type"] == "http" and request_transport(scope) not in self.transports:
            return Match.NONE, {}
        return super().matches(scope)

    async def handle(self, scope: Scope, receive: Receive, send: Send) -> None:
        uniform_exception_handlers(scope)
        started = False

        async def sending(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await super().handle(scope, receive, sending)
        except ClientDisconnect:
            # the client closed the connection while its request was read: nobody receives an answer
            return
        except Exception as error:
            if started:
                raise
            translated = translate_error(error)
            if translated is not error:
                await _answer_with_handlers(translated, error, scope, receive, send)
                return
            # an HTTPException that reaches here is Starlette's 405 of the route, not the endpoint's
            if isinstance(error, HTTPException) or answers_unhandled_itself(scope.get("app")):
                raise
            await error_response(error)(scope, receive, send)
            raise


async def _answer_with_handlers(
    error: HTTPException, cause: BaseException, scope: Scope, receive: Receive, send: Send
) -> None:
    """
    Answers `error`, raised from `cause`, with the request's handler for its status, else for the nearest class in its
    MRO; without one, `error` is raised.
    """
    error.__cause__ = cause
    exception_handlers, status_handlers = scope.get(EXCEPTION_HANDLERS_SCOPE_KEY) or ({}, {})
    handler = status_handlers.get(error.status_code) or next(
        (exception_handlers[cls] for cls in type(error).__mro__ if cls in exception_handlers), None
    )
    if handler is None:
        raise error
    request = Request(scope, receive)
    if inspect.iscoroutinefunction(handler) or inspect.iscoroutinefunction(type(handler).__call__):
        response = await handler(request, error)
    else:
        response = await run_in_threadpool(handler, request, error)
    if response is not None:
        await response(scope, receive, send)


@cache
def transport_route_class(base: type[APIRoute], transports: frozenset[str]) -> type[APIRoute]:
    """
    `base` restricted to `transports`, one cached class per combination (`add_api_route` takes a class,
    so the transports travel as a class attribute).
    """
    name = f"{base.__name__}On{''.join(sorted(transport.capitalize() for transport in transports))}"
    return type(name, (TransportRoute, base), {"transports": transports})


class OpenAPIDocument(BaseModel):
    """An OpenAPI 3.1 document (https://spec.openapis.org/oas/v3.1.0); members not listed here are kept."""

    model_config = ConfigDict(extra="allow")

    openapi: str = Field(description="Version of the OpenAPI specification the document follows.")
    info: dict[str, Any] = Field(description="Title and version of the API.")
    paths: dict[str, Any] = Field(description="The endpoints, by path and HTTP method.")
    components: dict[str, Any] | None = Field(None, description="Schemas the endpoints refer to.")
    tags: list[dict[str, Any]] | None = Field(None, description="Names and descriptions of the endpoint groups.")


SCHEMA_ENDPOINT_DOCS: dict[str, Any] = {
    "description": (
        "OpenAPI document of this viewset's endpoints on the transport it is requested over (REST or muxws),"
        " this endpoint included."
    ),
    "response_description": "The OpenAPI document.",
    "responses": {200: {"model": OpenAPIDocument}},
    "response_model": None,
}
"""`add_api_route` keyword arguments of every viewset's `/schema` endpoint; `@endpoint_docs` key `schema`."""


class OpenAPIBuild:
    """
    The OpenAPI document of `route_kwargs` (`add_api_route` form), with `complete_viewset_document()` applied,
    built on first request so the list may be filled later. One build runs at a time: every caller during it, on
    any thread or event loop, gets that build's document. A failed build is not kept; the next call builds again.
    """

    def __init__(self, route_kwargs: list[dict[str, Any]]):
        self.route_kwargs = route_kwargs
        self._lock = threading.Lock()
        self._pending: Future[dict[str, Any]] | None = None

    def _build(self) -> dict[str, Any]:
        app = FastAPI(openapi_tags=viewset_tags())
        for kwargs in self.route_kwargs:
            app.router.add_api_route(**kwargs, route_class_override=BodyDocsRoute)
        return complete_viewset_document(app.openapi())

    def _run(self, pending: Future[dict[str, Any]]) -> None:
        try:
            pending.set_result(self._build())
        except BaseException as error:
            pending.set_exception(error)

    def _claim(self) -> tuple[Future[dict[str, Any]], bool]:
        """The current build and whether the caller has to run it."""
        with self._lock:
            pending = self._pending
            if pending is not None and not (pending.done() and pending.exception() is not None):
                return pending, False
            pending = self._pending = Future()
            # RUNNING: a cancelled waiter cannot cancel the shared build
            pending.set_running_or_notify_cancel()
            return pending, True

    def get(self) -> dict[str, Any]:
        """The document; blocks the calling thread while it is built."""
        pending, owner = self._claim()
        if owner:
            self._run(pending)
        return pending.result()

    async def aget(self) -> dict[str, Any]:
        """The document; the build runs in the event loop's default executor."""
        pending, owner = self._claim()
        if owner:
            try:
                asyncio.get_running_loop().run_in_executor(None, self._run, pending)
            except BaseException as error:
                pending.set_exception(error)
        return await asyncio.wrap_future(pending)


def openapi_endpoint(build: OpenAPIBuild) -> Callable[[], Awaitable[dict[str, Any]]]:
    """A `/schema` endpoint answering `build`'s document."""

    async def schema() -> dict[str, Any]:
        return await build.aget()

    return schema
