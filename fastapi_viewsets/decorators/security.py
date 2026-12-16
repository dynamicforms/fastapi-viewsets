import copy
import inspect

from collections.abc import Awaitable, Callable
from typing import Any, TYPE_CHECKING

from fastapi import Depends, Request

from fastapi_viewsets.conf import settings
from fastapi_viewsets.context.auth import backends_for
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


def derived_security(
    action_name: str, action_configuration: dict[Any, Any], schemes: list["SecurityBase"]
) -> list[dict[str, list]]:
    """
    The OpenAPI `security` of an operation authenticated by `schemes`: the alternatives when `Session` requires a
    user, `{}` and the alternatives when the user is optional (`Session.OPTIONAL`, or no `Session` in effect), none
    with `{Session: False}`.
    """
    alternatives = [{scheme.scheme_name: []} for scheme in schemes]
    sessions = [
        *(middleware for middleware in settings.viewsets_command_middleware if isinstance(middleware, Session)),
        *(key for key in action_configuration if isinstance(key, Session)),
    ]
    values = [_configuration_value(session, action_name, action_configuration) for session in sessions]
    if any(session_required(value) for value in values):
        return alternatives
    if not values or any(value is Session.OPTIONAL for value in values):
        return [{}, *alternatives]
    return []


def security_dependency(
    run: Callable[[Request], Awaitable[None]], action_name: str, action_configuration: dict[Any, Any]
) -> Callable[..., Awaitable[None]]:
    """
    A dependency calling `run(request)` behind the security schemes of the action's backends, else behind
    `settings.viewsets_security_scheme` when one is set. The schemes put them in the OpenAPI document; their
    values are not read.
    """
    schemes = declared_schemes(action_name, action_configuration)
    if not schemes and settings.viewsets_security_scheme is not None:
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
