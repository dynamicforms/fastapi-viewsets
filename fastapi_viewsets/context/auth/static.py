import json

from pathlib import Path
from typing import Any, TYPE_CHECKING

from .. import LazyObject
from . import AuthBackend

if TYPE_CHECKING:
    from fastapi import Request
    from fastapi.security.base import SecurityBase


class _StaticUserLazy(LazyObject):
    """A LazyObject that resolves synchronously, without I/O."""

    def __init__(self, user_data: dict[str, Any]):
        super().__init__()
        self._user_data = user_data

    def resolve(self) -> Any:
        return self._user_data

    def serialize_recipe(self) -> Any:
        # The user data is JSON-safe, so it is its own recipe.
        return self._user_data

    @classmethod
    def deserialize_recipe(cls, data: Any) -> "_StaticUserLazy":
        return cls(data)


class StaticUserAuthBackend(AuthBackend):
    """
    Prototyping/test backend: a fixed mapping of token -> user data, the token read from the
    `header_name` header (`X-Session-Token`), documented as API key scheme `scheme_name`.
    `StaticUserCookieAuthBackend` reads a cookie instead.
    """

    def __init__(
        self,
        users_by_token: dict[str, dict[str, Any]],
        header_name: str = "x-session-token",
        scheme_name: str = "sessionToken",
    ):
        self.users_by_token = users_by_token
        self.header_name = header_name
        self.scheme_name = scheme_name

    @classmethod
    def from_json_file(
        cls, path: str | Path, header_name: str = "x-session-token", scheme_name: str = "sessionToken"
    ) -> "StaticUserAuthBackend":
        """Loads the token -> user data mapping from a JSON object file."""
        return cls(json.loads(Path(path).read_text()), header_name, scheme_name)

    def try_handle(self, request: "Request") -> LazyObject | None:
        token = request.headers.get(self.header_name)
        if token is None or token not in self.users_by_token:
            return None
        return _StaticUserLazy(self.users_by_token[token])

    def openapi_security_scheme(self) -> "SecurityBase":
        from fastapi.security import APIKeyHeader

        return APIKeyHeader(name=self.header_name, scheme_name=self.scheme_name, auto_error=False)


class StaticUserCookieAuthBackend(AuthBackend):
    """`StaticUserAuthBackend` reading the token from the `cookie_name` cookie, scheme `scheme_name`."""

    def __init__(
        self,
        users_by_token: dict[str, dict[str, Any]],
        cookie_name: str = "sessionid",
        scheme_name: str = "sessionCookie",
    ):
        self.users_by_token = users_by_token
        self.cookie_name = cookie_name
        self.scheme_name = scheme_name

    @classmethod
    def from_json_file(
        cls, path: str | Path, cookie_name: str = "sessionid", scheme_name: str = "sessionCookie"
    ) -> "StaticUserCookieAuthBackend":
        """Loads the token -> user data mapping from a JSON object file."""
        return cls(json.loads(Path(path).read_text()), cookie_name, scheme_name)

    def try_handle(self, request: "Request") -> LazyObject | None:
        token = request.cookies.get(self.cookie_name)
        if token is None or token not in self.users_by_token:
            return None
        return _StaticUserLazy(self.users_by_token[token])

    def openapi_security_scheme(self) -> "SecurityBase":
        from fastapi.security import APIKeyCookie

        return APIKeyCookie(name=self.cookie_name, scheme_name=self.scheme_name, auto_error=False)
