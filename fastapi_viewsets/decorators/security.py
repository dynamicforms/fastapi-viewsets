import copy
import inspect

from collections.abc import Awaitable, Callable
from typing import Any, TYPE_CHECKING

from fastapi import Depends, Request

from fastapi_viewsets.conf import settings
from fastapi_viewsets.context import ByAction
from fastapi_viewsets.context.auth import Authentication, backends_for
from fastapi_viewsets.middleware import _configuration_value
from fastapi_viewsets.middleware.auth import Session, session_required

if TYPE_CHECKING:
    from fastapi.security.base import SecurityBase


def declared_schemes(action_name: str, action_configuration: dict[Any, Any]) -> list["SecurityBase"]:
    """
    The security schemes the backends in effect for `action_name` declare, in backend order, one per
    `scheme_name`, each a copy with `auto_error=False`: a missing credential is `Session`'s to reject.
    """
    schemes: dict[str, SecurityBase] = {}
    for backend in backends_for(action_configuration, action_name):
        declare = getattr(backend, "openapi_security_scheme", None)
        scheme = declare() if declare is not None else None
        if scheme is not None and scheme.scheme_name not in schemes:
            scheme = copy.copy(scheme)
            scheme.auto_error = False
            schemes[scheme.scheme_name] = scheme
    return list(schemes.values())


Requirement = list[tuple[str, ...]]
"""
The security requirement objects one set of checks accepts, each the scheme names a call presents together; `()`
needs no credential.
"""


def gate_requirement(owner: type, action_name: str, action_configuration: dict[Any, Any]) -> Requirement | None:
    """
    What the checks of `owner`'s action `action_name` accept: one alternative per declared scheme when `Session`
    requires a user, `()` and the alternatives when the user is optional (`Session.OPTIONAL`, or no `Session` in
    effect), `()` alone with `{Session: False}` or an empty `Authentication` list. None when the backends declare no
    scheme. Raises `ValueError` for an empty `Authentication` list where `Session` requires a user: no call can pass.
    """
    nobody = _authenticates_nobody(action_name, action_configuration)
    schemes = declared_schemes(action_name, action_configuration)
    if not nobody and not schemes:
        return None
    alternatives: Requirement = [(scheme.scheme_name,) for scheme in schemes]
    sessions = [
        *(middleware for middleware in settings.viewsets_command_middleware if isinstance(middleware, Session)),
        *(key for key in action_configuration if isinstance(key, Session)),
    ]
    values = [_configuration_value(session, action_name, action_configuration) for session in sessions]
    if any(session_required(value) for value in values):
        if nobody:
            raise ValueError(
                f"{owner.__name__}: action {action_name!r} requires a user (Session) and its Authentication list is "
                f"empty, so every call is rejected; give it a backend or configure Session False or Session.OPTIONAL"
            )
        return alternatives
    if not values or any(value is Session.OPTIONAL for value in values):
        return [(), *alternatives]
    return [()]


def _authenticates_nobody(action_name: str, action_configuration: dict[Any, Any]) -> bool:
    """Whether the action's `Authentication` configuration is an empty list."""
    value = action_configuration.get(Authentication)
    if isinstance(value, ByAction):
        value = value.resolve(action_name)
    return value is not None and not list(value)


def chain_security(requirements: list[Requirement]) -> list[dict[str, list]]:
    """
    The OpenAPI `security` of an operation behind every one of `requirements` (a sub-viewset's operation behind its
    parents' checks): each alternative presents one alternative of every requirement, the scheme names merged. An
    alternative whose names include those of another non-empty one is left out. `[]` when no credential is needed.
    """
    combined: Requirement = [()]
    for requirement in requirements:
        combined = [tuple(dict.fromkeys((*left, *right))) for left in combined for right in requirement]
    unique: Requirement = []
    for alternative in combined:
        if not any(set(alternative) == set(other) for other in unique):
            unique.append(alternative)
    minimal = [
        alternative for alternative in unique if not any(other and set(other) < set(alternative) for other in unique)
    ]
    if minimal == [()]:
        return []
    return [{name: [] for name in alternative} for alternative in minimal]


def security_dependency(
    run: Callable[[Request], Awaitable[None]], action_name: str, action_configuration: dict[Any, Any]
) -> Callable[..., Awaitable[None]]:
    """
    A dependency calling `run(request)` behind the security schemes of the action's backends, else, unless the
    `Authentication` list is empty, behind `settings.viewsets_security_scheme` when one is set. The schemes put them
    in the OpenAPI document; their values are not read.
    """
    schemes = declared_schemes(action_name, action_configuration)
    if (
        not schemes
        and not _authenticates_nobody(action_name, action_configuration)
        and settings.viewsets_security_scheme is not None
    ):
        schemes = [settings.viewsets_security_scheme]

    async def dependency(request: Request, **_credentials: Any) -> None:
        await run(request)

    dependency.__signature__ = inspect.Signature(
        [
            inspect.Parameter("request", inspect.Parameter.POSITIONAL_OR_KEYWORD, annotation=Request),
            *(
                inspect.Parameter(f"_credential_{index}", inspect.Parameter.KEYWORD_ONLY, default=Depends(scheme))
                for index, scheme in enumerate(schemes)
            ),
        ]
    )
    return dependency
