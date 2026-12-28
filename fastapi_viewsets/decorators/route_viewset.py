import copy
import inspect
import re
import warnings

from dataclasses import dataclass
from functools import wraps
from typing import Annotated, Any, get_args, get_origin, Literal, TypeVar

from fastapi import APIRouter, Depends, FastAPI, Header, Path, Request, Response
from fastapi.params import FieldInfo, Header as HeaderParam, Param, Query as QueryParam
from pydantic import BaseModel
from pydantic_core import PydanticUndefined

try:
    from typing_extensions import NoDefault as _TypeVarNoDefault
except ImportError:
    _TypeVarNoDefault = object()  # fallback sentinel — never equal to any real TypeVar default

from fastapi_viewsets.action_configuration import extra_middlewares_for, resolve_action_configuration
from fastapi_viewsets.conf import settings
from fastapi_viewsets.context import build_context, Context, get_shared_context
from fastapi_viewsets.endpoint_docs import (
    action_parameter_names,
    DOCS_ATTRIBUTE,
    docs_for,
    EVERY_ACTION,
    register_tag,
    viewset_description,
)
from fastapi_viewsets.error_responses import FIELD_NAMES_ATTRIBUTE, FieldNames
from fastapi_viewsets.middleware import (
    any_modifies_response_shape,
    Middleware,
    middleware_openapi_parameters,
    middleware_openapi_responses,
    unwrap_viewset_result_type,
)
from fastapi_viewsets.mixins import (
    field_names_of,
    FilterParam,
    T as ITEM_TYPE_VAR,  # noqa: N811
    ViewSetBase,
)
from fastapi_viewsets.mux_ws import register_viewset, resolve_register_muxws, resolve_register_rest
from fastapi_viewsets.openapi_extensions import (
    check_name,
    METHOD_EXTENSION,
    ROUTINGS_ATTRIBUTE,
    TRANSPORTS_EXTENSION,
    VIEWSET_EXTENSION,
    viewset_name,
)
from fastapi_viewsets.response_classes import merge_responses
from fastapi_viewsets.routing import (
    BODY_DOCS_ATTRIBUTE,
    BodyDocsRoute,
    MUXWS,
    openapi_endpoint,
    OpenAPIBuild,
    REST,
    transport_route_class,
)

from .build_schema import _pydantic_generic_args, build_schema, route_to_add_api_route_kwargs
from .lifecycle_runner import lifecycle_runner, LifecycleType
from .primary_key_model_helper import (
    create_model_without_pk,
    from_partial_body,
    partial_body_annotation,
    PARTIAL_UPDATE_ACTIONS,
    typecast_to_original_model,
)
from .query_model import query_model_dependency
from .security import chain_security, gate_requirement, security_dependency
from .sub_viewsets import sub_viewsets_of, SubViewSet

T = TypeVar("T")

MIDDLEWARE_DEPENDS_ATTRIBUTE = "__viewset_middleware_depends__"
"""Marks the dependency `route_viewset` appends to each route to run `Middleware.depends()`."""

SUB_VIEWSET_GATE_ATTRIBUTE = "__viewset_sub_viewset_gate__"
"""
Marks a sub-viewset route's dependency running a parent's checks; value `(parent class, action name)`.
One per nesting level, outermost first, ahead of the `MIDDLEWARE_DEPENDS_ATTRIBUTE` dependency.
"""


def build_type_map(cls: type[T], current_map: dict = None) -> dict:
    if current_map is None:
        current_map = {}

    type_map = dict(current_map)

    if not hasattr(cls, "__orig_bases__"):
        return type_map

    for base in cls.__orig_bases__:
        origin = getattr(base, "__origin__", None)
        if not origin:
            continue

        args = get_args(base)
        params = getattr(origin, "__parameters__", ())

        new_map = {}
        for param, arg in zip(params, args, strict=False):
            # Try to resolve arg (which can be a TypeVar or e.g. List[T]) from current mapping
            new_map[param] = resolve_typevars(type_map, arg)

        type_map.update(new_map)
        type_map.update(build_type_map(origin, new_map))

    return type_map


def resolve_typevars(type_map, annotation):
    if isinstance(annotation, TypeVar):
        resolved = type_map.get(annotation, annotation)
        if not isinstance(resolved, TypeVar):
            return resolved
        # Fall back to PEP 696 TypeVar default when the TypeVar is not bound in the type_map
        tv_default = getattr(resolved, "__default__", _TypeVarNoDefault)
        if tv_default is not _TypeVarNoDefault and not isinstance(tv_default, TypeVar):
            return tv_default
    elif _pydantic_generic_args(annotation):
        # A parameterised pydantic model (PaginatedList[T]) is a class that get_origin/get_args do not
        # see through; pydantic keeps origin and args on the class, and re-subscripting rebuilds it.
        origin, args = _pydantic_generic_args(annotation)
        new_args = tuple(resolve_typevars(type_map, arg) for arg in args)
        if new_args != args:
            try:
                return origin[new_args]
            except Exception:
                return annotation
    elif get_origin(annotation) is not None:
        origin = get_origin(annotation)
        args = get_args(annotation)
        new_args = tuple(resolve_typevars(type_map, arg) for arg in args)
        if new_args != args:
            # list[...], dict[...], Union[...] and the other subscriptable generics
            try:
                return origin[new_args]
            except:
                return annotation
    return annotation


def _make_middleware_depends(cls: type, action_name: str):
    """
    A per-route FastAPI dependency running `Middleware.depends()` before the body is parsed.
    `@action_configuration`, the context processors and the command middleware are resolved per request,
    the security schemes when the route is built.
    """

    async def _run(request: Request) -> None:
        action_configuration = resolve_action_configuration(cls, action_name)
        context = await get_shared_context(request, cls, action_configuration, action_name)
        await _run_depends(request, cls, action_configuration, context)

    middleware_depends = security_dependency(_run, action_name, resolve_action_configuration(cls, action_name))
    setattr(middleware_depends, MIDDLEWARE_DEPENDS_ATTRIBUTE, True)
    return middleware_depends


def _make_sub_viewset_gate(cls: type, mount: SubViewSet):
    """
    The dependency running `cls`'s checks for action `mount.path` on a request to the mounted viewset:
    security scheme, context processors and `depends()`, with `mount.action_configuration` over `cls`'s own.
    Its context is built for this check only.
    """

    def mount_configuration() -> dict:
        return {**resolve_action_configuration(cls, mount.path), **mount.action_configuration}

    async def _run(request: Request) -> None:
        action_configuration = mount_configuration()
        context = await build_context(request, cls, action_configuration, mount.path)
        await _run_depends(request, cls, action_configuration, context)

    gate = security_dependency(_run, mount.path, mount_configuration())
    setattr(gate, SUB_VIEWSET_GATE_ATTRIBUTE, (cls, mount.path))
    return gate


def _field_names_resolver(cls: type, instance: Any, action_name: str):
    """
    The async function giving a request's `FieldNames` for action `action_name` of `cls`: the singleton
    `instance`, else a new instance, with the data of the request's shared context. Runs no context
    processor: before the dependencies run (e.g. malformed JSON) the context data is empty. None while
    `cls` keeps the default `error_field`.
    """

    async def resolve(request: Request) -> FieldNames | None:
        if getattr(cls, "error_field", None) in (None, ViewSetBase.error_field):
            return None
        viewset = instance if instance is not None else cls()
        action_configuration = resolve_action_configuration(cls, action_name)
        cached = getattr(request.state, "_context", None)
        data = cached.raw() if cached is not None else {}
        context = Context(data, action_configuration=action_configuration, action_name=action_name)
        return field_names_of(viewset, context)

    return resolve


async def _run_depends(request: Request, cls: type, action_configuration: dict, context: Context) -> None:
    effective_middlewares = settings.viewsets_command_middleware + extra_middlewares_for(
        action_configuration, settings.viewsets_command_middleware
    )
    for middleware in effective_middlewares:
        # Plain-function middleware has no depends().
        if isinstance(middleware, Middleware):
            await middleware.depends(request, cls, context)


PK_DESCRIPTION = "Primary key of the record."
"""The `pk` path parameter's description when the model's primary key field has none."""


def _pk_description(model, pk_field_name: str | None) -> str:
    """The description of the `pk` path parameter: that of the model's primary key field, else `PK_DESCRIPTION`."""
    fields = getattr(model, "model_fields", None) or {}
    field = fields.get(pk_field_name) if pk_field_name else None
    return field.description if field is not None and field.description else PK_DESCRIPTION


def _published_name(name: str, annotation) -> str | None:
    """The schema name of a path, query, header or cookie parameter; None for any other parameter."""
    for metadata in getattr(annotation, "__metadata__", ()):
        if isinstance(metadata, Param):
            if metadata.alias:
                return metadata.alias
            if isinstance(metadata, HeaderParam) and metadata.convert_underscores:
                return name.replace("_", "-")
            return name
    return None


def _param_in_annotation(annotation, default):
    """
    A parameter declared `x: T = Query(...)` as `x: Annotated[T, Query(...)] = <its default>`, so it is
    described and documented as the `Annotated` form; any other parameter unchanged.
    """
    if not isinstance(default, Param):
        return annotation, default
    param = copy.copy(default)
    value = param.default
    param.default = PydanticUndefined
    param._attributes_set = {k: v for k, v in getattr(param, "_attributes_set", {}).items() if k != "default"}
    required = value is PydanticUndefined or value is Ellipsis
    typed = Any if annotation is inspect.Parameter.empty else annotation
    return Annotated[typed, param], inspect.Parameter.empty if required else value


def _with_description(annotation, description: str):
    """`annotation` (`Annotated[X, Param]`) with the parameter's description replaced."""
    metadata = []
    for item in annotation.__metadata__:
        if isinstance(item, Param):
            item = copy.copy(item)
            item.description = description
            item._attributes_set = {**getattr(item, "_attributes_set", {}), "description": description}
        metadata.append(item)
    return Annotated[(annotation.__origin__, *metadata)]


def _is_absent_model_param(annotation) -> bool:
    """Whether `annotation` is `Annotated[None, Query()]`: a filter parameter of a viewset declaring no filter."""
    args = getattr(annotation, "__args__", None)
    metadata = getattr(annotation, "__metadata__", None)
    return bool(args and metadata) and args[0] in (None, type(None)) and any(isinstance(m, FieldInfo) for m in metadata)


def route_viewset(
    router: APIRouter,
    base_path: str,
    lifecycle: LifecycleType = "singleton",
    pk_field_name: str = None,
    register_muxws: bool = None,
    register_rest: bool = None,
    name: str | None = None,
    openapi_extra: dict[str, Any] | None = None,
):
    """
    Routes a viewset class on `router` at `base_path`, its sub-viewsets first.

    `register_rest` / `register_muxws`: None defers, REST to True and muxws to
    `settings.viewsets_register_muxws`; `@transports(...)` overrides per endpoint. Sets
    `cls.__viewset_metadata__` and marks each endpoint with `__viewset_class__` and `__viewset_action__`.
    `name` names the routing in `x-viewset` (default: the class name without `ViewSet`); `openapi_extra` is
    published as `x-viewset.extra`. Raises `ValueError` for a `name` not matching `openapi_extensions.NAME`.
    """

    if lifecycle not in get_args(LifecycleType):
        raise ValueError(f"unknown lifecycle {lifecycle!r}; one of: {', '.join(get_args(LifecycleType))}")
    if name is not None:
        check_name(name, "route_viewset name")

    def decorator(cls: type[T]):
        return _route(
            router,
            base_path,
            cls,
            None,
            lifecycle,
            pk_field_name,
            register_muxws,
            register_rest,
            routing=_Routing(name, openapi_extra),
        )

    return decorator


def _route(
    router: APIRouter,
    base_path: str,
    cls: type[T],
    instance: T | None,
    lifecycle: LifecycleType,
    pk_field_name: str | None,
    register_muxws: bool | None,
    register_rest: bool | None,
    parent: "_Parent | None" = None,
    routing: "_Routing | None" = None,
) -> type[T]:
    """
    Routes `cls` at `base_path`, sub-viewsets first. `instance` is the singleton when given; `parent` is
    set for a sub-viewset.
    """
    if instance is None and lifecycle == "singleton":
        instance = cls()
    routing = routing or _Routing()
    routing_name = routing.name or viewset_name(cls)

    type_map = build_type_map(cls)

    if parent is None:
        # The tag's description is the viewset's docstring.
        tag = _tag_name(cls)
        default_tags = [tag] if tag else None
        if tag:
            register_tag(tag, viewset_description(cls))
    else:
        # A sub-viewset's endpoints are listed in the group of the viewset at the top of its mounts.
        default_tags = parent.tags

    def _is_filter_param(annotation) -> bool:
        """Return True when annotation is Annotated[T, FilterParam()]."""
        return hasattr(annotation, "__metadata__") and any(isinstance(m, FilterParam) for m in annotation.__metadata__)

    def _is_model_query_param(annotation) -> bool:
        """Return True for Annotated[PydanticModel, Query()], read from the query string."""
        args = getattr(annotation, "__args__", None)
        metadata = getattr(annotation, "__metadata__", None)
        if not (args and metadata):
            return False
        inner = args[0]
        if not (inspect.isclass(inner) and issubclass(inner, BaseModel)):
            return False
        return any(isinstance(m, QueryParam) for m in metadata)

    def _shape_signature(sig):
        """
        Trims the shape-aware list endpoint to this viewset's shapes: drops unused parameters, keeps
        `X-List-Shape` only when there is a choice, returns the union of the allowed models and sets
        `default_sort` as the `sort` default.
        """
        from fastapi_viewsets.list_shapes import response_model, shape_examples, SHAPE_HEADER
        from fastapi_viewsets.mixins import check_declared_sort, T as ItemVar

        default, allowed = cls.resolve_shapes()
        item_type = type_map.get(ItemVar, ItemVar)
        uses = {
            "offset": "paginated" in allowed,
            "cursor": "cursor" in allowed,
            "limit": bool({"paginated", "cursor"} & set(allowed)),
            "x_list_shape": len(allowed) > 1,
        }

        params = []
        for name, parameter in sig.parameters.items():
            if uses.get(name) is False:
                continue
            if name == "x_list_shape":
                parameter = parameter.replace(
                    annotation=Annotated[
                        Literal[(*allowed, None)],
                        Header(
                            alias=SHAPE_HEADER,
                            description=f"Response shape. Omit for this endpoint's default ({default}).",
                        ),
                    ]
                )
            if name == "limit":
                parameter = parameter.replace(
                    annotation=_with_description(
                        parameter.annotation,
                        f"Page size. Omit for {cls.default_page_size}; a larger value than {cls.max_page_size}"
                        f" returns {cls.max_page_size}.",
                    )
                )
            if name == "sort" and cls.default_sort is not None:
                check_declared_sort(cls.default_sort, item_type)
                parameter = parameter.replace(default=cls.default_sort)
            params.append(parameter)

        nonlocal shape_openapi_extra
        shape_openapi_extra = shape_examples(allowed, item_type)
        return sig.replace(parameters=params, return_annotation=response_model(allowed, item_type))

    shape_openapi_extra = None
    item_model = type_map.get(ITEM_TYPE_VAR)

    def _describe_parameters(params: list[inspect.Parameter], action: str) -> None:
        """
        Replaces the descriptions of `params` named in the `@endpoint_docs` `parameters` of `action`; a name of
        the `'*'` entry the endpoint does not have is skipped.
        """
        descriptions = docs_for(cls, action).get("parameters", {})
        if not descriptions:
            return
        published = {}
        for index, parameter in enumerate(params):
            name = _published_name(parameter.name, parameter.annotation)
            if name is not None:
                published[name] = index
        unknown = action_parameter_names(cls, action) - set(published)
        descriptions = {name: text for name, text in descriptions.items() if name in published}
        if unknown:
            raise ValueError(
                f"@endpoint_docs on {cls.__name__} describes parameter(s) its endpoint does not have: "
                f"{', '.join(sorted(unknown))}; it has {', '.join(sorted(published)) or 'none'}"
            )
        for name, description in descriptions.items():
            index = published[name]
            params[index] = params[index].replace(annotation=_with_description(params[index].annotation, description))

    def get_wrapper(original_endpoint, route_path, route_methods):
        nonlocal shape_openapi_extra
        shape_openapi_extra = None
        sig = inspect.signature(original_endpoint)
        if getattr(original_endpoint, "__list_shape_aware__", False):
            sig = _shape_signature(sig)
        new_params = []
        needs_context = False
        # the body parameters of a partial update, by name, with the annotation they replace
        partial_params: dict[str, object] = {}

        for name, p in sig.parameters.items():
            if name == "self":
                continue

            annotation, default = _param_in_annotation(resolve_typevars(type_map, p.annotation), p.default)
            if _is_absent_model_param(annotation):
                continue
            if name == "pk" and "{pk}" in route_path and _published_name(name, annotation) is None:
                annotation = Annotated[annotation, Path(description=_pk_description(item_model, pk_field_name))]
            # Keyword-only: FastAPI passes every value by name, and a required parameter may follow one with a default.
            new_p = p.replace(annotation=annotation, default=default, kind=inspect.Parameter.KEYWORD_ONLY)

            # `context` (detected by name) never reaches FastAPI; lifecycle_runner builds and injects it.
            if name == "context":
                needs_context = True
                continue

            # Annotated[PydanticModel, FilterParam() | Query()]: one query parameter per model field
            if _is_filter_param(annotation) or _is_model_query_param(annotation):
                inner_type = annotation.__args__[0]
                if inspect.isclass(inner_type) and issubclass(inner_type, BaseModel):
                    new_p = new_p.replace(annotation=Annotated[inner_type, Depends(query_model_dependency(inner_type))])
                new_params.append(new_p)
                continue

            # A partial update's body is validated with every field optional, then handed on as the
            # original model holding only the stated fields
            if original_endpoint.__name__ in PARTIAL_UPDATE_ACTIONS:
                partial_annotation = partial_body_annotation(annotation, pk_field_name)
                if partial_annotation is not None:
                    partial_params[name] = annotation
                    new_params.append(new_p.replace(annotation=partial_annotation))
                    continue

            # A create's body is the model without its primary key, which the backend assigns
            if pk_field_name and inspect.isclass(annotation) and issubclass(annotation, BaseModel):
                is_create = "POST" in route_methods and "{pk}" not in route_path
                if is_create and pk_field_name in annotation.model_fields:
                    new_p = new_p.replace(annotation=create_model_without_pk(annotation, pk_field_name))

            new_params.append(new_p)

        _describe_parameters(new_params, original_endpoint.__name__)

        # Reserved: FastAPI injects the real Response, onto which lifecycle_runner applies headers/cookies.
        new_params.append(inspect.Parameter("response", inspect.Parameter.KEYWORD_ONLY, annotation=Response))

        # Reserved: FastAPI injects the real Request, from which lifecycle_runner builds the context.
        # An endpoint declaring `request` itself receives it.
        forwards_request = "request" in sig.parameters
        if not forwards_request:
            new_params.append(inspect.Parameter("request", inspect.Parameter.KEYWORD_ONLY, annotation=Request))

        # -> ViewSetResult[X] documents/validates as X - see unwrap_viewset_result_type.
        new_return_annotation = unwrap_viewset_result_type(resolve_typevars(type_map, sig.return_annotation))
        new_sig = sig.replace(parameters=new_params, return_annotation=new_return_annotation)

        @wraps(original_endpoint)
        async def wrapper(*args, **kwargs):
            nonlocal instance

            response_obj = kwargs.pop("response", None)
            request_obj = kwargs.pop("request", None)

            # Bodies whose model get_wrapper replaced (no-pk, partial) go back to the original model
            new_kwargs = {}
            for param_name, value in kwargs.items():
                if param_name in partial_params:
                    new_kwargs[param_name] = from_partial_body(value, partial_params[param_name])
                elif param_name in sig.parameters:
                    orig_param = sig.parameters[param_name]
                    orig_annotation = resolve_typevars(type_map, orig_param.annotation)
                    # Filter params must not be typecast — they arrive as the all-optional model
                    if _is_filter_param(orig_annotation):
                        new_kwargs[param_name] = value
                    else:
                        new_kwargs[param_name] = typecast_to_original_model(value, orig_annotation)
                else:
                    new_kwargs[param_name] = value

            return await lifecycle_runner(
                original_endpoint,
                instance,
                cls,
                lifecycle,
                *args,
                response=response_obj,
                needs_context=needs_context,
                request=request_obj,
                forwards_request=forwards_request,
                **new_kwargs,
            )

        wrapper.__signature__ = new_sig
        # Read by build_schema when it registers the route.
        wrapper.__shape_openapi_extra__ = shape_openapi_extra
        return wrapper, new_return_annotation

    gate_responses = parent.gate_responses if parent is not None else {}

    def middleware_responses(action_name: str) -> dict:
        return merge_responses(
            gate_responses,
            middleware_openapi_responses(
                settings.viewsets_command_middleware, cls, action_name, resolve_action_configuration(cls, action_name)
            ),
        )

    # A middleware with modifies_response_shape=True makes the declared return type unusable as response_model.
    build_schema(
        cls,
        base_path,
        default_tags,
        get_wrapper,
        disable_response_model=any_modifies_response_shape(settings.viewsets_command_middleware),
        middleware_responses=middleware_responses,
    )
    extension = _viewset_extension(cls, instance, router, base_path, pk_field_name, routing_name, routing, parent)

    def is_schema_route(route) -> bool:
        return getattr(route.endpoint, "__viewset_schema_endpoint__", False)

    def add_route(route_kwargs: dict, transports: set[str], action_name: str) -> None:
        # One route per endpoint, whatever its transports, so both pass the application's middleware,
        # handlers and dependencies; it matches only its transports and is documented only on REST.
        route_kwargs["endpoint"].__viewset_class__ = cls
        route_kwargs["endpoint"].__viewset_action__ = action_name
        setattr(route_kwargs["endpoint"], FIELD_NAMES_ATTRIBUTE, _field_names_resolver(cls, instance, action_name))
        router.add_api_route(
            **{**route_kwargs, "include_in_schema": route_kwargs["include_in_schema"] and REST in transports},
            route_class_override=transport_route_class(router.route_class, frozenset(transports)),
        )

    on_muxws_any = any(
        resolve_register_muxws(route.endpoint, register_muxws)
        for route in cls.__router.routes
        if not is_schema_route(route)
    )
    base = base_path.rstrip("/")
    gates = parent.gates if parent is not None else ()
    gate_requirements = parent.gate_requirements if parent is not None else ()
    chain = (*parent.chain, cls) if parent is not None else (cls,)
    mounts = sub_viewsets_of(cls)
    _check_mounts(cls, base, mounts, chain)
    # Routed first: otherwise `{base_path}/{pk}` would match `{base_path}/members` and answer 422.
    for mount in mounts.values():
        mount_configuration = {**resolve_action_configuration(cls, mount.path), **mount.action_configuration}
        _route(
            router,
            f"{base}/{mount.path}",
            mount.viewset,
            mount.instance,
            mount.lifecycle,
            mount.pk_field_name,
            register_muxws if mount.register_muxws is None else mount.register_muxws,
            register_rest if mount.register_rest is None else mount.register_rest,
            _Parent(
                cls=cls,
                tags=default_tags,
                gates=(*gates, Depends(_make_sub_viewset_gate(cls, mount))),
                gate_requirements=(*gate_requirements, gate_requirement(cls, mount.path, mount_configuration)),
                gate_responses=merge_responses(
                    gate_responses,
                    middleware_openapi_responses(
                        settings.viewsets_command_middleware, cls, mount.path, mount_configuration
                    ),
                ),
                summary_prefix=" / ".join(
                    part for part in (parent.summary_prefix if parent else "", _summary_label(mount.path)) if part
                ),
                chain=chain,
                name=routing_name,
                mount=mount.path,
            ),
            _Routing(mount.name, mount.openapi_extra),
        )

    rest_routes = []
    muxws_routes = []
    transports_used: set[str] = set()
    documented = set()
    # action name -> the route's path relative to base_path
    paths: dict[str, str] = {}
    for route in cls.__router.routes:
        action_name = route.endpoint.__name__  # survives @wraps(original_endpoint) in get_wrapper
        documented.add(action_name)
        paths.setdefault(action_name, route.path[len(base) :] if route.path.startswith(base) else route.path)
        dependencies = [
            *(route.dependencies or []),
            *gates,
            Depends(_make_middleware_depends(cls, action_name)),
        ]
        # build_schema has applied the package's error responses and @endpoint_docs.
        route_kwargs = route_to_add_api_route_kwargs(route, dependencies=dependencies)
        requirements = (
            *gate_requirements,
            gate_requirement(cls, action_name, resolve_action_configuration(cls, action_name)),
        )
        if any(requirement is not None for requirement in requirements) and "security" not in (
            route_kwargs.get("openapi_extra") or {}
        ):
            # A tuple replaces the `security` FastAPI generates from the schemes' dependencies.
            security = tuple(chain_security([_documented(requirement) for requirement in requirements]))
            route_kwargs["openapi_extra"] = {**(route_kwargs.get("openapi_extra") or {}), "security": security}
        if not is_schema_route(route):
            middleware_parameters = middleware_openapi_parameters(
                settings.viewsets_command_middleware,
                cls,
                action_name,
                resolve_action_configuration(cls, action_name),
            )
            if middleware_parameters:
                extra = dict(route_kwargs.get("openapi_extra") or {})
                extra["parameters"] = [*extra.get("parameters", []), *middleware_parameters]
                route_kwargs["openapi_extra"] = extra
        if parent is not None and not route_kwargs.get("summary"):
            # Prefix the mount, telling a sub-viewset's `List Items` apart from the parent's in its group.
            default_summary = (route_kwargs.get("name") or action_name).replace("_", " ").title()
            route_kwargs["summary"] = f"{parent.summary_prefix}: {default_summary}"
        on_rest = resolve_register_rest(route.endpoint, register_rest)
        on_muxws = resolve_register_muxws(route.endpoint, register_muxws)
        if is_schema_route(route):
            route_kwargs["openapi_extra"] = {**(route_kwargs.get("openapi_extra") or {}), VIEWSET_EXTENSION: extension}
        else:
            route_transports = [transport for transport, on in ((REST, on_rest), (MUXWS, on_muxws)) if on]
            transports_used.update(route_transports)
            route_kwargs["openapi_extra"] = _operation_extensions(
                cls, action_name, route_kwargs.get("openapi_extra"), routing_name, route_transports
            )

        if is_schema_route(route):
            # One /schema route per transport, each listing that transport's endpoints, itself included
            # (the TS client derives the base path from it).
            if on_rest:
                rest_schema_kwargs = {**route_kwargs, "endpoint": openapi_endpoint(OpenAPIBuild(rest_routes))}
                rest_routes.append(rest_schema_kwargs)
                add_route(rest_schema_kwargs, {REST}, action_name)
            if on_muxws_any:
                muxws_schema_kwargs = {**route_kwargs, "endpoint": openapi_endpoint(OpenAPIBuild(muxws_routes))}
                muxws_routes.append(muxws_schema_kwargs)
                add_route(muxws_schema_kwargs, {MUXWS}, action_name)
            continue

        transports = set()
        if on_rest:
            transports.add(REST)
            rest_routes.append(route_kwargs)
        if on_muxws:
            transports.add(MUXWS)
            muxws_routes.append(route_kwargs)
        if transports:
            add_route(route_kwargs, transports, action_name)

    # Checked here: the @endpoint_docs decorator runs before any route exists.
    declared = {action for base in cls.__mro__ for action in base.__dict__.get(DOCS_ATTRIBUTE, {})}
    unknown = declared - documented - {EVERY_ACTION}
    if unknown:
        raise ValueError(
            f"@endpoint_docs on {cls.__name__} names endpoint(s) it does not have: "
            f"{', '.join(sorted(unknown))}; it has {', '.join(sorted(documented))}"
        )

    _check_body_names(cls, [*rest_routes, *muxws_routes])

    if muxws_routes:
        register_viewset(cls, base_path, muxws_routes, default_tags)

    extension["transports"] = [transport for transport in (REST, MUXWS) if transport in transports_used]
    if ROUTINGS_ATTRIBUTE not in cls.__dict__:
        setattr(cls, ROUTINGS_ATTRIBUTE, [])
    cls.__dict__[ROUTINGS_ATTRIBUTE].append(extension)

    cls.__viewset_metadata__ = {
        "base_path": base_path,
        "lifecycle": lifecycle,
        "router": router,
        "pk_field_name": pk_field_name,
        "paths": paths,
        "parent": parent.cls if parent is not None else None,
        "sub_viewsets": {path: mount.viewset for path, mount in mounts.items()},
    }

    return cls


def _check_body_names(cls: type, route_kwargs: list[dict]) -> None:
    """
    Raises `ValueError` when a body name of `@endpoint_docs` collides with another schema of the viewset's
    OpenAPI document: the operation would refer to a schema under a name other than the declared one.
    """
    named = [
        (kwargs, docs.name)
        for kwargs in route_kwargs
        if (docs := getattr(kwargs["endpoint"], BODY_DOCS_ATTRIBUTE, None)) is not None and docs.name
    ]
    if not named:
        return
    app = FastAPI()
    added = set()
    for kwargs in route_kwargs:
        key = (kwargs["path"], frozenset(kwargs["methods"]))
        if key not in added:  # the `/schema` of each transport
            added.add(key)
            app.router.add_api_route(**kwargs, route_class_override=BodyDocsRoute)
    paths = app.openapi()["paths"]
    for kwargs, name in named:
        for method in kwargs["methods"]:
            operation = paths.get(kwargs["path"], {}).get(method.lower())
            if operation is None:  # not in the document (`include_in_schema=False`)
                continue
            body = operation.get("requestBody", {})
            refs = {media.get("schema", {}).get("$ref") for media in body.get("content", {}).values()}
            if refs != {f"#/components/schemas/{name}"}:
                raise ValueError(
                    f"@endpoint_docs body name {name!r} on {cls.__name__} collides with another schema of that name"
                )


def _split_words(name: str) -> list[str]:
    """`name` split at underscores and at case boundaries, with Unicode letter cases; empty words dropped."""
    words = []
    for part in name.split("_"):
        start = 0
        for i in range(1, len(part)):
            previous, char, following = part[i - 1], part[i], part[i + 1 : i + 2]
            if char.isupper() and (
                previous.islower() or previous.isdigit() or (previous.isupper() and following.islower())
            ):
                words.append(part[start:i])
                start = i
        words.append(part[start:])
    return [word for word in words if word]


def default_tag_name(cls: type) -> str:
    """
    The default OpenAPI tag of `cls`'s routes: the class name without its `ViewSet` suffix, split into words.

    Underscores separate words, as do a lowercase letter or digit followed by an uppercase letter and the last
    uppercase letter of an uppercase run followed by a lowercase letter. A word with at least two uppercase letters
    is kept as is, every other word is lowercased. The words are joined with spaces and the first character is
    uppercased: `ProfileEmailViewSet` -> `Profile email`, `APIKeyViewSet` -> `API key`. An empty remainder gives
    an empty name.
    """
    name = cls.__name__.removesuffix("ViewSet")
    words = _split_words(name)
    words = [word if sum(char.isupper() for char in word) >= 2 else word.lower() for word in words]
    text = " ".join(words)
    return text[:1].upper() + text[1:]


def _tag_name(cls: type) -> str:
    """
    The OpenAPI tag of `cls`'s routes: `settings.viewsets_tag_name(cls)` when set, else `default_tag_name(cls)`.
    An empty name gives no tag.
    """
    if settings.viewsets_tag_name is not None:
        return settings.viewsets_tag_name(cls)
    return default_tag_name(cls)


@dataclass(frozen=True)
class _Parent:
    """What routing a sub-viewset takes from the viewset it is mounted under."""

    cls: type
    """The class that mounts the sub-viewset."""
    tags: list[str] | None
    """The OpenAPI tags of the sub-viewset's routes: those of the viewset at the top of its mounts."""
    gates: tuple
    """The `Depends` of the checks of every viewset above the sub-viewset, the outermost first."""
    gate_requirements: tuple
    """What each of those checks accepts (`gate_requirement`), the outermost first."""
    gate_responses: dict
    """The OpenAPI `responses` the middleware of those checks declare, merged."""
    summary_prefix: str
    """What a default summary of the sub-viewset's routes starts with: `Members`, `Members / Active`."""
    chain: tuple[type, ...]
    """The classes above the sub-viewset, the outermost first."""
    name: str = ""
    """The routing name of the viewset that mounts the sub-viewset."""
    mount: str = ""
    """The sub-viewset's path segment under it."""


@dataclass(frozen=True)
class _Routing:
    """The `x-viewset` arguments of one routing."""

    name: str | None = None
    openapi_extra: dict[str, Any] | None = None


def _described_viewset(cls: type, instance: Any) -> Any:
    """
    The object `x-viewset` reads instance attributes from: `instance`, else a new instance (constructed once at
    routing), else the class, with a warning, when the constructor raises.
    """
    if instance is not None:
        return instance
    try:
        return cls()
    except Exception as exc:
        warnings.warn(
            f"{cls.__name__}() raised {exc!r} at routing; x-viewset reads pk_field_name and lookup_limit from the "
            "class.",
            stacklevel=2,
        )
        return cls


def _effective_pk_field_name(viewset: Any, pk_field_name: str | None) -> str | None:
    """
    The pk field name `ChangeEvents.pk_field_for` resolves: `pk_field_name`, else the viewset's `pk_field_name`,
    else its `pk_field`.
    """
    if pk_field_name is not None:
        return pk_field_name
    for attribute in ("pk_field_name", "pk_field"):
        try:
            value = getattr(viewset, attribute, None)
        except Exception:  # e.g. DjangoORMViewSet over a model with a composite primary key
            value = None
        if isinstance(value, str):
            return value
    return None


def _viewset_extension(
    cls: type,
    instance: Any,
    router: APIRouter,
    base_path: str,
    pk_field_name: str | None,
    name: str,
    routing: _Routing,
    parent: _Parent | None,
) -> dict[str, Any]:
    """
    The `x-viewset` object of a routing; `_route` sets `transports` once the routes are added. A key without a value
    holds None, which the OpenAPI document leaves out.
    """
    from fastapi_viewsets.events.scopes import scope_of
    from fastapi_viewsets.mixins import ListMixin, LookupMixin

    has_pk = any("{pk}" in route.path for route in cls.__router.routes)
    shapes = None
    if issubclass(cls, ListMixin):
        default, allowed = cls.resolve_shapes()
        shapes = {"default": default, "allowed": list(allowed)}
    scope = scope_of(cls)
    has_lookup = issubclass(cls, LookupMixin)
    viewset = cls
    if has_lookup or (has_pk and pk_field_name is None):
        viewset = _described_viewset(cls, instance)
    extension = {
        "name": name,
        "pk_field_name": _effective_pk_field_name(viewset, pk_field_name) if has_pk else None,
        "list_shapes": shapes,
        "lookup_limit": getattr(viewset, "lookup_limit", None) if has_lookup else None,
        "transports": [],
        "events": {"scope": scope.name} if scope is not None else None,
        "parent": {"name": parent.name, "mount": parent.mount} if parent is not None else None,
        "sub_viewsets": list(sub_viewsets_of(cls)),
        "path_params": re.findall(r"{([^}:]+)", f"{router.prefix}{base_path}"),
    }
    if routing.openapi_extra:
        extension["extra"] = copy.deepcopy(routing.openapi_extra)
    return extension


def _operation_extensions(
    cls: type, action_name: str, openapi_extra: dict[str, Any] | None, name: str, transports: list[str]
) -> dict[str, Any]:
    """`openapi_extra` with an operation's `x-viewset`, `x-transports` and, for a `client_name`, `x-viewset-method`."""
    extra = {**(openapi_extra or {}), VIEWSET_EXTENSION: name, TRANSPORTS_EXTENSION: transports}
    client_name = docs_for(cls, action_name).get("client_name")
    if client_name:
        extra[METHOD_EXTENSION] = client_name
    return extra


def _documented(requirement: list | None) -> list:
    """
    A `gate_requirement` for `chain_security`: checks whose backends declare no scheme are documented by
    `settings.viewsets_security_scheme`, as one required scheme, else need no credential in the document.
    """
    if requirement is not None:
        return requirement
    scheme = settings.viewsets_security_scheme
    return [(scheme.scheme_name,)] if scheme is not None else [()]


def _summary_label(path: str) -> str:
    """`member-rows` -> `Member Rows`."""
    return re.sub(r"[-_.~]+", " ", path).strip().title() or path


def _check_mounts(cls: type, base: str, mounts: dict[str, SubViewSet], chain: tuple[type, ...]) -> None:
    """Raises `ValueError` for a mount clashing with `cls`'s own route, or of a class above it (itself included)."""
    for route in cls.__router.routes:
        relative = route.path[len(base) :] if route.path.startswith(base) else route.path
        first = relative.strip("/").split("/", 1)[0]
        if first in mounts:
            raise ValueError(
                f"{cls.__name__} mounts a sub-viewset at {first!r} and serves {route.path!r} itself; "
                f"one of them has to move"
            )
    for path, mount in mounts.items():
        if mount.viewset in chain:
            raise ValueError(
                f"{cls.__name__} mounts {mount.viewset.__name__} at {path!r}, a viewset it is mounted under"
            )
