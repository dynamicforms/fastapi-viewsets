from abc import ABC, abstractmethod
from typing import Any, TYPE_CHECKING

from ...conf import settings
from .. import ByAction, LazyObject

if TYPE_CHECKING:
    from fastapi import Request
    from fastapi.security.base import SecurityBase


class AuthBackend(ABC):
    """
    One entry of `settings.viewsets_auth_processors`, recognising one kind of credential. The first
    backend whose `try_handle` returns non-None claims the request, even if its LazyObject later
    resolves to None (an invalid credential of a recognised kind).
    """

    @abstractmethod
    def try_handle(self, request: "Request") -> LazyObject | None:
        """
        Cheap synchronous check: None when the request carries no credential of this kind, otherwise a
        LazyObject resolving to the user, or to None for an invalid credential.
        """
        raise NotImplementedError

    def openapi_security_scheme(self) -> "SecurityBase | None":
        """
        The `fastapi.security` scheme documenting this backend's credential in OpenAPI, None for none. Its
        `scheme_name` is the key in `components.securitySchemes`, unique per credential. Read when a viewset is
        decorated.
        """
        return None


class Authentication:
    """
    `@action_configuration` key: the value is the list of `AuthBackend`s that resolve `context.user` for the
    viewset or action, in place of `settings.viewsets_auth_processors` (`ByAction` allowed). An empty list
    authenticates nobody. `authentication_classes(*backends)` is the shorthand.
    """


def authentication_classes(*backends: AuthBackend):
    """
    Decorator of a viewset class or an action method: `@action_configuration({Authentication: [*backends]})`,
    merged into the target's other `@action_configuration` entries.
    """
    from ...action_configuration import action_configuration

    return action_configuration({Authentication: list(backends)})


def backends_for(action_configuration: dict[Any, Any] | None, action_name: str | None) -> list[AuthBackend]:
    """The backends that resolve `context.user` for `action_name` under `action_configuration`."""
    value = (action_configuration or {}).get(Authentication)
    if isinstance(value, ByAction):
        value = value.resolve(action_name)
    return list(settings.viewsets_auth_processors if value is None else value)


async def auth_context_processor(request: "Request", _viewset: Any, config: Any = None) -> dict[str, Any]:
    """
    Context processor contributing `{"user": <LazyObject>}` from the first backend that claims the request,
    else `{"user": None}`. The backends are the action's `Authentication` configuration (`config`), else
    `settings.viewsets_auth_processors`. It does not reject anonymous requests; `middleware.auth.Session` does.
    """
    for backend in settings.viewsets_auth_processors if config is None else config:
        lazy_user = backend.try_handle(request)
        if lazy_user is not None:
            return {"user": lazy_user}
    return {"user": None}


auth_context_processor.configuration_key = Authentication
