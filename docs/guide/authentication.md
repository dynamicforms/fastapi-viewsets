# Authentication

Pluggable authentication: a chain of credential-recognizing backends contributing `context.user`,
plus a command middleware that rejects requests whose session is missing or expired before
`perform_*` ever runs. Built entirely on the general [Context Processors](./context-processors) and
[Command Middleware](./command-middleware) mechanisms - nothing here is special-cased by the
library outside of `fastapi_viewsets.context.auth`/`fastapi_viewsets.middleware.auth`. This is one
of a few [built-in middleware/processor implementations](./rate-limiter) this library ships -
[Authorization](./authorization) is a separate, independent one that happens to pair well with it.

::: tip Where this fits
See [Architecture](./architecture#requirement-several-credential-schemes) for
why this exists, and
[Architecture](./architecture#requirement-rejecting-a-request) for why rejecting an
expired session needed command middleware (`Session`, below) rather than the context processor
itself.
:::

---

## `AuthBackend`

One entry in `settings.viewsets_auth_processors`. Each backend recognizes a different way of
proving who's calling:

```python
from abc import ABC, abstractmethod
from fastapi import Request
from fastapi_viewsets.context import LazyObject

class AuthBackend(ABC):
    @abstractmethod
    def try_handle(self, request: Request) -> LazyObject | None:
        """Cheap, synchronous check. Return None immediately if this backend doesn't recognize
        credentials in this request (the caller tries the next backend). Otherwise return a
        LazyObject that resolves (sync or async) to the authenticated user, or None if the
        credential turns out invalid/expired once actually resolved."""

    def openapi_security_scheme(self) -> SecurityBase | None:
        """The fastapi.security scheme documenting the credential in OpenAPI; None by default."""
        return None
```

`try_handle` returning non-`None` **claims** the request - no other backend is tried after that,
even if the claimed `LazyObject` later resolves to `None` (an invalid/expired credential of a
*recognized* shape is not the same as "this isn't my kind of credential, try the next backend").

## `auth_context_processor`

A ready-to-use `settings.viewsets_context_processors` entry that iterates
`settings.viewsets_auth_processors` and uses the first backend that claims the request:

```python
from fastapi_viewsets.conf import settings
from fastapi_viewsets.context.auth import auth_context_processor

settings.viewsets_context_processors = [auth_context_processor]
settings.viewsets_auth_processors = [my_backend_a, my_backend_b]
```

If no configured backend claims the request (or none are configured at all), `context.user`
resolves to `None`. This processor only ever *gathers* that fact - see
[`Session`](#rejecting-unauthenticated-requests-session) below for the piece that actually rejects
the request because of it.

## Per-viewset and per-action backends

`settings.viewsets_auth_processors` is the default list. A viewset or a single action replaces it with the
`@action_configuration` key `Authentication`, or with the shorthand `@authentication_classes(*backends)`, on the
class or on a method:

```python
from fastapi_viewsets.action_configuration import action_configuration
from fastapi_viewsets.context.auth import Authentication, authentication_classes
from fastapi_viewsets.context.auth.jwt import JWTAuthBackend

api_token = JWTAuthBackend(secret="...")

@authentication_classes(api_token)              # every action of the viewset: bearer tokens only
class ReportViewSet(...): ...

class ItemViewSet(...):
    @action_configuration({Authentication: [api_token]})   # this action only
    async def perform_list(self, context): ...
```

The list replaces the default list for that action: a backend not in it does not resolve `context.user`, so a
request carrying only its credential has no user (and `Session` answers `401`). An empty list authenticates
nobody: `route_viewset` raises `ValueError` for an action with an empty list where `Session` requires a user, so the
action is configured with `Session: False` or `Session.OPTIONAL` as well. The value follows the usual
[merge order](./action-configuration) and may be a `ByAction`; for a [sub-viewset](./nested-viewsets#checks) the
parent's checks read the parent's configuration for the mount's path, the child's own actions the child's
configuration.
`auth_context_processor` must be registered: it is the processor that reads the key.

## Backends

### `StaticUserAuthBackend`/`StaticUserCookieAuthBackend` - ad-hoc, fixed users

For prototyping/tests: a fixed mapping of session token → user data (e.g. loaded from a small JSON
file), no real session store involved. Two backends, differing only in *where* the token comes
from - register one, the other, or both (in whichever order fits your traffic):

```python
from fastapi_viewsets.context.auth.static import StaticUserAuthBackend, StaticUserCookieAuthBackend

users = {"tok-jure": {"id": 1, "username": "jure"}}
# or load from disk - the file should contain a JSON object mapping token -> user data:
# users = StaticUserAuthBackend.from_json_file("users.json").users_by_token

settings.viewsets_auth_processors = [
    StaticUserCookieAuthBackend(users),   # reads a cookie (default name: "sessionid")
    StaticUserAuthBackend(users),         # reads the X-Session-Token header
]
```

`header_name=`/`cookie_name=` override the default names on either. Resolution is synchronous and
needs no I/O - `context.user` is available the moment anything awaits it. In OpenAPI the header backend is the
API key scheme `sessionToken` and the cookie backend `sessionCookie` (`scheme_name=` overrides either, also on
`from_json_file(path, header_name=, scheme_name=)` / `from_json_file(path, cookie_name=, scheme_name=)`).

### `DjangoSessionAuthBackend`/`DjangoSessionCookieAuthBackend` - real Django sessions

Resolves the caller from a real Django session, the same way Django's own
`AuthenticationMiddleware` does (`django.contrib.auth.get_user`, which validates the session's auth
hash - a changed password invalidates the session exactly as it would for a real Django request).
Two backends, same underlying resolution, differing only in *where* the session key comes from:

- **`DjangoSessionAuthBackend`** - an `X-Session-Token` **header**, for non-browser/cross-origin
  clients (a mobile app, a service-to-service call, allauth's headless "app" client mode).
- **`DjangoSessionCookieAuthBackend`** - Django's own session **cookie** (default name: whatever
  `django.conf.settings.SESSION_COOKIE_NAME` is, normally `"sessionid"`), for real browser clients
  (allauth's headless "browser" client mode, or plain Django/allauth). This is the one that
  actually works with a standard `HttpOnly` cookie - unlike a header, a cookie is attached to the
  request automatically by the browser, and (being `HttpOnly`) can't be read by JavaScript to be
  copied into a header even if you wanted to.

Register whichever you need, or both to accept either:

```python
from fastapi_viewsets.context.auth.django import DjangoSessionAuthBackend, DjangoSessionCookieAuthBackend

settings.viewsets_auth_processors = [DjangoSessionCookieAuthBackend(), DjangoSessionAuthBackend()]
```

In OpenAPI the header backend is the API key scheme `sessionToken` and the cookie backend `sessionCookie`, named
after `SESSION_COOKIE_NAME` when no `cookie_name` is given (`scheme_name=` overrides either). The cookie backend reads
`SESSION_COOKIE_NAME` per request and when the OpenAPI document is generated, so Django's settings need not be
configured when a viewset is decorated.

Uses whichever backend `django.conf.settings.SESSION_ENGINE` names (DB, cache, Redis, ...), same as
Django itself. Requires the `django` extra (`pip install "dynamicforms-fastapi-viewsets[django]"`)
and a Django app already configured/`django.setup()`'d by the host application - these backends
don't configure Django themselves, they only use whatever's already set up. Resolution runs the
actual Django ORM/session lookup through `asgiref.sync.sync_to_async`, so the event loop isn't
blocked.

Because the resolved value is a live Django ORM `User` instance - not JSON-safe - both backends'
`LazyObject` always serializes as just its recipe (the `session_key`); a Celery worker re-resolves
it independently (one extra query, but correct) rather than receiving something un-picklable. See
[Context Processors](./context-processors#lazyobject) for what "recipe" means here.

For the rest of what a Django-backed project needs beyond auth - initializing Django itself in
both the FastAPI and Celery worker processes, `autodiscover_tasks`, and the recommended ORM-access
convention for `perform_*` - see [Django Integration](./django-integration).

### `JWTAuthBackend` - stateless `Bearer` tokens

Verifies a JWT's signature and expiry - no session store, no database lookup, purely local
computation. Requires the `jwt` extra (`pip install "dynamicforms-fastapi-viewsets[jwt]"`).

```python
from fastapi_viewsets.context.auth.jwt import JWTAuthBackend

settings.viewsets_auth_processors = [JWTAuthBackend(secret="...", algorithm="HS256")]
```

In OpenAPI it is the HTTP bearer scheme `bearerAuth` (bearer format `JWT`), or an API key scheme for a
`header_name` other than `Authorization` (`scheme_name=` overrides the name).

Across the Celery boundary (`celery_viewset`) the user travels as the token, the position of its
backend in `settings.viewsets_auth_processors` and its `scheme_name`, not the secret: the worker verifies the
token with the `JWTAuthBackend` at that position of its own settings, else with the `JWTAuthBackend` it constructed
under that `scheme_name` (a backend of an `Authentication` configuration, constructed when the viewset module is
imported). The worker therefore needs the same `viewsets_auth_processors` and the same viewset modules. Without a
matching backend, or with several of one `scheme_name` but different secrets or algorithms, the user resolves to
`None`; claims the process of the call already resolved (e.g. for `Session`) travel with the token and are not
verified again.

**Not a session replacement.** A bare, stateless JWT can't be revoked - there's no server-side
record to delete, unlike `DjangoSessionAuthBackend`. If "logout"/password-change/force-logout
matters, don't hand out long-lived JWTs directly; instead mint a *short-lived* one (`encode_jwt`,
also in `fastapi_viewsets.context.auth.jwt`) only once an actual, revocable session (e.g. a Django
session, via `DjangoSessionAuthBackend`) is confirmed active:

```python
from fastapi_viewsets.context.auth.jwt import encode_jwt

# inside your own login/token-exchange endpoint, after confirming an active Django session:
access_token = encode_jwt({"sub": str(user.id)}, secret="...", expires_in=datetime.timedelta(minutes=15))
```

`Session`/logout still revoke the underlying Django session as usual; already-issued JWTs simply
expire on their own, soon, being short-lived - real revocation lives entirely in the session layer,
the JWT is just a fast, stateless-to-verify derivative of it.

### Writing your own backend

Any class implementing `try_handle(request) -> LazyObject | None` works - it doesn't have to
subclass `AuthBackend`'s concrete behavior beyond the contract itself. `openapi_security_scheme()` documents
its credential (see [OpenAPI security](#openapi-security)):

```python
from fastapi.security import APIKeyHeader

class ApiKeyAuthBackend(AuthBackend):
    def try_handle(self, request: Request) -> LazyObject | None:
        api_key = request.headers.get("x-api-key")
        if api_key is None:
            return None  # not my kind of credential - let the next backend try
        return _ApiKeyUserLazy(api_key)

    def openapi_security_scheme(self) -> APIKeyHeader:
        return APIKeyHeader(name="X-Api-Key", scheme_name="apiKey", description="A key issued by the admin.")
```

A subclass of a built-in backend overrides `openapi_security_scheme()` the same way, e.g. to add a description.

Multiple backends run in order - list the more specific/faster ones first:

```python
settings.viewsets_auth_processors = [StaticUserAuthBackend(...), DjangoSessionAuthBackend()]
```

## Rejecting unauthenticated requests: `Session`

A context processor gathers the fact that `context.user` is `None`; it cannot reject the request
or touch the response (see [Architecture](./architecture#requirement-rejecting-a-request)). This
command middleware does, from the `context.user` that `auth_context_processor` produced, without
re-resolving it:

```python
from fastapi_viewsets.conf import settings
from fastapi_viewsets.middleware.auth import Session

settings.viewsets_command_middleware = [Session()]
```

```python
class Session(Middleware):
    async def depends(self, request, cls, context) -> None:
        config = self.config_from(context)
        required = True if config is None else bool(config)
        if not required:
            return
        user = await context.user
        if user is None:
            raise SessionExpiredError()

    async def __call__(self, request, viewset, context, call_next):
        return await call_next()
```

The whole check lives in `depends()` - bridged onto FastAPI's own native `Depends()` by
`route_viewset` (see [Command Middleware](./command-middleware#early-rejection-middleware-depends)),
so a missing/expired session is rejected before FastAPI even parses the request body; `__call__`
(the onion command-middleware chain) is a trivial passthrough, since `depends()` already made the
only decision that matters. With this wired in alongside `auth_context_processor`, a request with
no recognized/valid session gets a `401` before `perform_*` ever runs; a request with a valid one
passes through untouched. `Session` declares the `401` in the
[OpenAPI responses](./command-middleware#openapi-responses-openapi-responses) of every operation it checks.

### Opting a viewset out: `@action_configuration({Session: False})`

`settings.viewsets_command_middleware` is global - it wraps every request-facing execution. A
viewset (or a specific `perform_*` method) that must stay reachable without a session - a
login/signup endpoint, say - opts out via
[`@action_configuration`](./action-configuration), keyed by the `Session` class itself:

```python
from fastapi_viewsets.action_configuration import action_configuration
from fastapi_viewsets.middleware.auth import Session

@route_viewset(router, base_path="/auth")
@action_configuration({Session: False})
class LoginViewSet(...): ...
```

Every other viewset is protected by default - `Session.config_from(context)` returns `None` when
nothing was configured, which `Session` treats as "required". Since `@action_configuration` also
works on an individual method, a single otherwise-protected viewset can carve out one public
action instead of the whole class:

```python
class ItemViewSet(...):
    @action_configuration({Session: False})
    async def perform_list(self, context): ...   # public - other actions on this viewset still require a session
```

`Session.OPTIONAL` lets a call without a user through as `False` does, for an action that uses the user when the
call has one (e.g. login, which answers the current session). The two differ only in the
[OpenAPI security](#openapi-security) of the operation. Neither declares the `401`.

### Why `401`, not `403`

**`401 Unauthorized`** - the credential itself no longer establishes who's calling: missing,
garbage, or expired. That's exactly the case here. This is *not* the same question
[Authorization](./authorization) asks (`403 Forbidden` - the caller *is* known, but isn't allowed
to do this specific thing) - a rejected session has no verified identity yet to even check
permissions against.

## OpenAPI security

`route_viewset` documents every operation with the security schemes that the backends in effect for its action
declare (`openapi_security_scheme()`), one alternative per scheme, in backend order:

| `Session` for the action | `security` of the operation |
| --- | --- |
| required (the default, `True`) | `[{"sessionCookie": []}, {"sessionToken": []}]` |
| `Session.OPTIONAL`, or no `Session` in `viewsets_command_middleware` nor in the configuration | `[{}, {"sessionCookie": []}, {"sessionToken": []}]` |
| `False` | `[]` |
| an empty `Authentication` list with `False` or `Session.OPTIONAL` | `[]` |

An operation of a [sub-viewset](./nested-viewsets#checks) passes the checks of every viewset above it and its own,
so its `security` requires a credential of each: every alternative takes one alternative of each set of checks, the
scheme names merged into one requirement object. With the parent authenticated by `bearerAuth` and the sub-viewset by
the default backends, both required, it is `[{"bearerAuth": [], "sessionCookie": []}, {"bearerAuth": [],
"sessionToken": []}]`; a sub-viewset with `{Session: False}` under that parent documents `[{"bearerAuth": []}]`.
Repeated alternatives appear once, and an alternative that includes another one's schemes is left out: a parent and a
sub-viewset with the same backends document those backends' alternatives once. The `401` of a parent's `Session`
is declared on the sub-viewset's operations as well.

Each scheme is a dependency of the route, so `components.securitySchemes` lists every declared scheme, in the
application's document and in `/schema`. The dependency runs a copy of the scheme with `auto_error=False` and its
value is not read: a missing credential is `Session`'s to reject. Two backends with the same `scheme_name` give one
scheme, the first backend's; give distinct credentials distinct names. A `security` declared with
[`@endpoint_docs`](./endpoint-docs) `openapi_extra` replaces the derived one. Like the rest of the OpenAPI
document, the schemes and the `Session` instances are read when a viewset is decorated (the cookie name of
`DjangoSessionCookieAuthBackend` when the document is generated).

`settings.viewsets_security_scheme` is superseded by the schemes of the backends. It still applies to every
route whose backends in effect declare no scheme (custom backends without `openapi_security_scheme()`), as one
required scheme, with its own `auto_error`; not to an action with an empty `Authentication` list. Where the
backends declare a scheme, the derived security is used and `viewsets_security_scheme` is not attached.

## Putting it together

```python
from fastapi_viewsets.conf import settings
from fastapi_viewsets.context.auth import auth_context_processor
from fastapi_viewsets.context.auth.static import StaticUserAuthBackend
from fastapi_viewsets.context.auth.django import DjangoSessionAuthBackend
from fastapi_viewsets.middleware.auth import Session

settings.viewsets_context_processors = [auth_context_processor]
settings.viewsets_command_middleware = [Session()]
settings.viewsets_auth_processors = [
    StaticUserAuthBackend.from_json_file("static_users.json"),
    DjangoSessionAuthBackend(),
]
```

```python
class ItemViewSet(CollectionViewSet[int, Item]):
    async def perform_list(self, context: Context) -> list[Item]:
        user = await context.user  # guaranteed non-None here - Session already rejected otherwise
        return [i for i in database.values() if i.owner == user["username"]]
```

## Known limitations

- `StaticUserAuthBackend`/`DjangoSessionAuthBackend` (header) and `StaticUserCookieAuthBackend`/
  `DjangoSessionCookieAuthBackend` (cookie) cover the `X-Session-Token`/session-cookie cases;
  `JWTAuthBackend` covers `Authorization: Bearer`. Anything else (a differently-named cookie
  scheme, a custom signing scheme) still needs your own `AuthBackend` (see
  [Writing your own backend](#writing-your-own-backend)).
- `auth_context_processor`/`Session` are ordinary context processor/command middleware entries - if
  your app already configures other processors or middleware, add these alongside them (order among
  *context processors* doesn't matter for auth; `auth_context_processor` and any other processor
  writing to `context.user` will just have the later one win on collision).
