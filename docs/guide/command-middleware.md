# Command Middleware

An onion chain around the actual `perform_*`/endpoint execution, used for response-level side
effects (e.g. setting a cookie) that can't survive a Celery/Redis round trip on their own.

::: tip Where this fits
Command middleware is one stage in the request pipeline - see [Architecture](./architecture) for
how it relates to `route_viewset`, [Context Processors](./context-processors), and the actual
`perform_*` execution.
:::

---

## Why it exists

An action's return value is JSON-serializable data - but sometimes an endpoint needs to affect the
response itself (most commonly: setting a cookie), not just the response body. This matters
especially when the action is *also* `celery_viewset`-dispatched: the method body may run in a
Celery worker, which has no live `Response` object at all, so the response-level side effect has to
be applied separately, once the result is back in the FastAPI process.

## Configuring middleware

Command middleware is configured on `settings.viewsets_command_middleware`:

```python
from fastapi_viewsets.conf import settings

SESSION_AGE = 14 * 24 * 3600

async def sliding_session(request, viewset, context, call_next):
    result = await call_next()
    session_key = request.cookies.get("sessionid") if request is not None else None
    if session_key is not None and "sessionid" not in result.cookies:
        # every answered call extends the browser's session cookie by SESSION_AGE
        result.set_cookie(
            "sessionid", session_key, max_age=SESSION_AGE, secure=True, httponly=True, samesite="lax"
        )
    return result

settings.viewsets_command_middleware = [sliding_session]
```

Each middleware is `async def middleware(request, viewset, context, call_next) -> ViewSetResult`.
`call_next()` (no arguments - `context` and the viewset instance are the only mutable structures in
the pipeline, so a middleware that wants to influence what happens next mutates `context` in place
rather than threading a new one through) invokes the next middleware, or the actual execution at
the innermost layer, and returns the `ViewSetResult` it produced - which this middleware can inspect
and mutate before returning it back up the chain. Middleware run in list order on the way in, and
unwind in reverse order on the way out (a standard onion/middleware chain).

## Class-based middleware: `Middleware`

A plain function is enough for a one-off closure, but reusable, ready-to-use middleware (shipped as
library code rather than written inline in an app) reads better as a class. `Middleware` is a tiny
ABC for exactly that - implement `__call__` with the same signature a function would have:

```python
from fastapi_viewsets.middleware import Middleware, ViewSetResult

class SlidingSession(Middleware):
    def __init__(self, cookie_name: str = "sessionid", max_age: int = 14 * 24 * 3600):
        self.cookie_name = cookie_name
        self.max_age = max_age

    async def __call__(self, request, viewset, context, call_next):
        result = await call_next()
        ...
        return result

settings.viewsets_command_middleware = [SlidingSession()]
```

`run_command_chain` doesn't need to know or care whether an entry in
`settings.viewsets_command_middleware` is a bare function or a `Middleware` instance - both are just
called as `middleware(request, viewset, context, call_next)`. See
[Authentication](./authentication#rejecting-unauthenticated-requests-session) for `Session`, a
`Middleware` shipped by this library, whose check lives in `depends()` (next section) rather than
in `__call__`.

## Early rejection: `Middleware.depends()`

A pure "check and maybe reject" middleware - no "after" phase, never inspects/reshapes what
`call_next()` returns - doesn't actually need the onion chain's timing at all: it only ever needs
to run *before* `perform_*`. `Middleware` has an optional second method, `depends()`, for exactly
this case - bridged by `route_viewset` onto FastAPI's own native `Depends()` mechanism, so it runs
before FastAPI even parses the request body:

```python
from fastapi import HTTPException
from fastapi_viewsets.middleware import Middleware

class RequireAdmin(Middleware):
    async def depends(self, request, cls, context) -> None:
        user = await context.user
        if user is None or not user.get("is_admin"):
            raise HTTPException(status_code=403, detail="Admins only")

    async def __call__(self, request, viewset, context, call_next):
        return await call_next()   # depends() already decided everything - nothing left to do here
```

This gets: rejection *before* FastAPI parses the body (a `403`/`401`/`429` from `depends()`
precedes a `422` for a malformed body on the same request), native OpenAPI/Swagger
discoverability (see [OpenAPI security](./authentication#openapi-security)), and replacement through
`app.dependency_overrides` in tests, since `depends()` is a FastAPI dependency. `depends()` is
optional: plain-function middleware and `Middleware` subclasses that don't define it run only in
the onion chain.

`context` is real and usable inside `depends()` (built as early as possible - see
[Context Processors](./context-processors) - and shared/cached for the rest of the request, so
context processors never run twice), but `viewset` is not: `cls` (the viewset *class*, not an
instance) is passed instead, since for `per-request`/`instance-key` lifecycles no instance exists
yet this early.

**Put only reject-capable logic in `depends()`.** Work that always happens regardless of any
decision (e.g. enriching `context` with no reject path) has no early-timing benefit and should stay
in `__call__`, exactly as it would without `depends()` at all - see
[Authorization](./authorization), which splits across both methods for precisely this reason: the
callable-config check (might reject) lives in `depends()`, while exposing `context.authorization`
for `perform_*` to read (only when the config isn't itself the check) stays in `__call__`.

### OpenAPI/Swagger discoverability: `viewsets_security_scheme`

Superseded by the security schemes of the authentication backends, which document every operation with the
backends in effect for it and the `Session` configuration (see
[OpenAPI security](./authentication#openapi-security)). `settings.viewsets_security_scheme` applies only to the
routes whose backends declare no scheme: `route_viewset` attaches it as an extra sub-dependency alongside the
`depends()` bridge, purely for OpenAPI's benefit (this library never reads its resolved value itself):

```python
from fastapi.security import APIKeyHeader
from fastapi_viewsets.conf import settings

settings.viewsets_security_scheme = APIKeyHeader(name="X-Session-Token", auto_error=False)
```

Must be set **before** any viewset class is decorated with `route_viewset`, as must
`viewsets_command_middleware` (whose `modifies_response_shape` entries are read at decoration) -
typically at app startup, before importing viewset modules.

## Per-viewset/per-action configuration

A `Middleware` reads its own [`@action_configuration`](./action-configuration) value via
`self.config_from(context)` (shorthand for `context.configuration_for(type(self))`) - works the
same whether read from `depends()` or `__call__`:

```python
class RateLimiter(Middleware):
    async def depends(self, request, cls, context):
        config = self.config_from(context)
        limit = self.default_limit if config is None else config
        ...
```

This is how one globally-registered middleware instance can behave differently per viewset or
per action - see [Action Configuration](./action-configuration) for the full merge rules
(global default → class → method) and for injecting a brand-new middleware just for one
viewset/method without registering it globally at all. [`RateLimiter`](./rate-limiter) reads its
limit this way; see [Authentication](./authentication) for the other built-in middleware and
processors.

## Event gate runs

The events viewset resolves the store topic of a [scoped topic](./events#scoped-topics) in a gate
run: the context processors, `depends()` and the chain of `__call__`s of the effective middlewares
of the viewset's gate action (`list_items`, else `retrieve`), run for a `GET` of the topic by the
subscribing caller, with the scope's resolver in place of the action. A middleware sees there:

- `request.scope["fastapi_viewsets.events.gate"]` (`fastapi_viewsets.events.GATE_RUN_SCOPE_KEY`),
  the gate action's name; absent from every other request;
- the viewset class as `viewset` in `__call__`, as in `depends()`;
- a context of its own, built for the gate run.

The result's headers, cookies and body are discarded; an `HTTPException` refuses the topic, and a
result with a status of 400 or above, or a chain that does not call `call_next()`, refuses it with
`fastapi-viewsets.event_topic_refused`. A middleware that writes on every call (a "last selected" record, an audit
entry) skips the write when the key is present: a gate run happens on every subscribe and poll.
`Idempotency` passes a gate run through.

## `ViewSetResult`

```python
@dataclass
class ViewSetResult(SerializableObject, Generic[T]):
    body: T
    headers: dict[str, Any] = field(default_factory=dict)
    cookies: dict[str, Any] = field(default_factory=dict)
    status_code: int | None = None

    def set_cookie(self, key, value="", max_age=None, expires=None, path="/", domain=None,
                   secure=False, httponly=False, samesite="lax", partitioned=False) -> None: ...
    def delete_cookie(self, key, path="/", domain=None, secure=False, httponly=False,
                      samesite="lax") -> None: ...
```

Transport-agnostic: `body` is the actual domain value (whatever `perform_*` returned), `headers`/
`cookies` are side-channel metadata - not necessarily real HTTP headers/cookies, since the same
mechanism is meant to work over other transports too (see [Architecture](./architecture#a-note-on-transports)).
`route_viewset` (the HTTP transport adapter) applies `headers` onto the real `Response`'s headers
and `cookies` onto its `Set-Cookie` headers once the chain finishes - regardless of whether the
action ran in-process or was `celery_viewset`-dispatched to a worker.

`status_code`, when set, lets a middleware short-circuit the *onion chain* with a non-200 result
without calling `call_next()`.
`route_viewset` applies it onto the real `Response`'s status code; left `None` (the default), the
response's status code is unaffected. For a middleware whose *entire* job is reject-or-allow with
no "after" phase (e.g. `Session`'s `401`), prefer raising `HTTPException` from `depends()` instead
(see above) - it runs earlier and gets OpenAPI/testability benefits `status_code` alone doesn't.

With no middleware configured (the default), the endpoint's return value becomes the response
body as-is, and no headers/cookies are touched.

### Cookies

`cookies` maps a cookie name to one of:

| Value | Applied as |
| --- | --- |
| `Cookie(value, max_age=, expires=, path=, domain=, secure=, httponly=, samesite=, partitioned=)` | `response.set_cookie(name, value, ...)` with these options |
| `DeleteCookie(path=, domain=, secure=, httponly=, samesite=)` | `response.delete_cookie(name, ...)` with these options |
| any other value | `response.set_cookie(name, str(value))` with Starlette's default options |

`Cookie` and `DeleteCookie` (in `fastapi_viewsets.middleware`) are dataclasses with the parameters
and defaults of Starlette's `Response.set_cookie()` and `Response.delete_cookie()`: `path="/"`,
`samesite="lax"`, `secure`/`httponly`/`partitioned` `False`, `Cookie.value` `""`, the rest
(`max_age`, `expires`, `domain`) `None`. `max_age` is in
seconds; `expires` is a `datetime` (sent as an HTTP date), a number of seconds from now, or a string
sent as it is. `partitioned=True` is passed on to Starlette, which refuses it with `ValueError`
where the running Python does not support the attribute (before Python 3.14). A deletion is a
`Set-Cookie` with an empty value, `Max-Age=0` and an expiry in the past; its `path` and `domain`
must be those the cookie was set with.

`result.set_cookie(name, ...)` and `result.delete_cookie(name, ...)` take the arguments of the
Starlette methods of the same name and store a `Cookie` / `DeleteCookie` under `name`, replacing
what `cookies` held for it. One name holds one entry, so a result sets or deletes a cookie of a
given name for one `path`/`domain`.

A session cookie set by the login action and deleted by the logout action:

```python
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from fastapi_viewsets.context import Context
from fastapi_viewsets.middleware import ViewSetResult

SESSION_AGE = 14 * 24 * 3600


class Credentials(BaseModel):
    username: str
    password: str


class Account(BaseModel):
    username: str


class AuthViewSet:
    __router = APIRouter()

    @__router.post("login")
    async def login(self, credentials: Credentials) -> ViewSetResult[Account]:
        session_key = await open_session(credentials.username, credentials.password)
        if session_key is None:
            raise HTTPException(401, "Invalid credentials")
        result = ViewSetResult(body=Account(username=credentials.username))
        result.set_cookie(
            "sessionid", session_key, max_age=SESSION_AGE, secure=True, httponly=True, samesite="lax"
        )
        return result

    @__router.post("logout")
    async def logout(self, context: Context) -> ViewSetResult[None]:
        await close_session(await context.user)
        result = ViewSetResult(body=None)
        result.delete_cookie("sessionid", secure=True, httponly=True, samesite="lax")
        return result
```

The response of `login` is the `Account` JSON with
`Set-Cookie: sessionid=...; HttpOnly; Max-Age=1209600; Path=/; SameSite=lax; Secure`; the
response of `logout` has `Set-Cookie: sessionid=""; expires=...; HttpOnly; Max-Age=0; Path=/; SameSite=lax; Secure`.
The session key never appears in the body, both routes keep their typed response schema (see
[OpenAPI response schema](#openapi-response-schema-modifies-response-shape)), and a
`celery_viewset` dispatch of either action sets the same headers: a `Cookie` and a `DeleteCookie`
cross the Celery/Redis boundary with all of their options. Over [muxws](./muxws#what-the-transport-does)
each `Set-Cookie` is a reply header, which a browser does not store.

### Returning `ViewSetResult` directly from an endpoint

A registered route endpoint returns either its declared model directly - the simple, REST-like
case, where FastAPI's own response handling is all there is to it - or a `ViewSetResult`, for full
control over the result: `status_code`/`headers`/`cookies` alongside (or instead of) the body,
without writing a command middleware for it:

```python
from fastapi_viewsets.middleware import ViewSetResult

class InviteViewSet:
    __router = APIRouter()

    @__router.post("accept")
    async def accept(self, context: Context) -> ViewSetResult[None]:
        await self.mark_accepted(context)
        return ViewSetResult(body=None, status_code=302, headers={"Location": "/welcome"})
```

Any globally-configured command middleware still runs around a `ViewSetResult` returned this way,
exactly as it would around a plain-body endpoint. The example above is a redirect: a browser or
`restViewSet` client follows a `3xx` status with a `Location` header regardless of what the body is
(see [Handling a failed call](./vue-mixins#handling-a-failed-call)), so `body=None` is enough - there
is no JSON payload for a client to read here.

Declare the return type as `ViewSetResult[X]` rather than bare `X` - `route_viewset`/`build_schema`
unwrap it to `X` for the OpenAPI `response_model` and FastAPI's own response validation, so
`-> ViewSetResult[X]` documents/validates exactly like a plain `-> X` would. `X` is `None` above
because this particular endpoint never sends a body; an endpoint whose `ViewSetResult` sometimes
carries real data declares whatever that data's type actually is (`ViewSetResult[Item]`, say).

**Only the registered route endpoint can do this - a `perform_*` hook cannot.**
`perform_list`/`perform_create`/etc. are never registered as routes themselves; the mixin's own
route method (`list_items`, `create`, ...) calls them and does further work with the result
(pagination, filtering, shaping) that expects plain records, not a `ViewSetResult`. A custom
`__router` method has no such pipeline around it - it *is* the registered endpoint - which is why
`ViewSetResult` only ever applies there.

A `celery_viewset`-dispatched action's `ViewSetResult` crosses back from the worker with its status
code, headers and cookies, and its body as the type `X` of the `-> ViewSetResult[X]` annotation
states (see [Arguments and results](./routers#arguments-and-results)), so this works whether the
action runs in-process or in a worker.

## OpenAPI response schema: `modifies_response_shape`

`status_code`, `headers` and `cookies` (`set_cookie()`, `delete_cookie()`) are not part of the body:
a middleware or an endpoint that sets them does not change the response shape and needs no
`modifies_response_shape`. When no configured middleware declares `modifies_response_shape`,
`route_viewset` registers the endpoint's declared return type as the route's `response_model`: the
OpenAPI schema is typed and FastAPI validates and serialises the response against it. A value that
has to reach the client outside the body, such as a session key, goes into `cookies` or `headers`
rather than into a body field a middleware strips.

A middleware whose `__call__` reassigns `result.body` to something that no longer matches the
original return annotation must declare `modifies_response_shape = True` - as a class attribute on a
`Middleware` subclass, or set on the function object for a plain-function middleware:

```python
async def strip_internal_notes(request, viewset, context, call_next):
    result = await call_next()
    if isinstance(result.body, BaseModel):
        result.body = result.body.model_dump(mode="json", exclude={"internal_notes"})
    return result

strip_internal_notes.modifies_response_shape = True
```

With the flag, `route_viewset` registers the route with `response_model=None`: FastAPI sends
`result.body` as it is, without validating it against the declared model, which would put back a
removed field with its default. The operation's response schema in OpenAPI is then untyped.

`route_viewset` reads the flag from the entries of `settings.viewsets_command_middleware` when it
decorates a class. One entry declaring it drops the `response_model` of every route of every viewset
decorated while it is in the list, since a global middleware runs around every action. A middleware
instance that [`@action_configuration`](./action-configuration) injects for one viewset or action is
not consulted: its routes keep their `response_model`, and FastAPI validates the reshaped body
against it.

Default is `False` on both `Middleware` and plain functions - a middleware that doesn't set it is
assumed to leave `result.body` matching the endpoint's declared model exactly. This includes adding
fields the model doesn't declare: with `modifies_response_shape` left `False`, FastAPI's response
validation silently drops any such field from what's actually served, since it still validates
against the original model. A middleware that adds fields, not just one that strips/renames them,
needs `modifies_response_shape = True` too - and so does one that short-circuits the chain (returns
without calling `call_next()`, see `status_code` above) with a `body` of its own that doesn't match
the declared model, e.g. an error payload. Prefer raising `HTTPException` from `depends()` instead
for that case (see [Early rejection](#early-rejection-middleware-depends) above) - it never goes
through response_model validation at all, so this doesn't come up.

## OpenAPI parameters: `openapi_parameters`

A middleware that reads a request value itself, such as a header, declares it in `openapi_parameters`, a tuple of
OpenAPI [parameter objects](https://spec.openapis.org/oas/v3.1.0#parameter-object); a function middleware sets it as
an attribute. `route_viewset` adds them to every operation of a viewset it routes but `/schema`, reading them from
`settings.viewsets_command_middleware` when it decorates the class, as it reads `modifies_response_shape`:

```python
class Tenant(Middleware):
    openapi_parameters = (
        {"name": "X-Tenant", "in": "header", "required": True, "description": "Slug of the tenant.",
         "schema": {"type": "string"}},
    )
```

A parameter of a name and location an earlier entry declared is added once. A middleware instance that
`@action_configuration` injects is not consulted. `Idempotency` declares its `Idempotency-Key` header this way.

`route_viewset` asks each `Middleware` per operation, through `openapi_parameters_for(viewset, action, configuration)`;
`configuration` is the middleware's `@action_configuration` value for that action (`ByAction` resolved), None without
one. It returns `openapi_parameters`. A middleware that does not read its value on some operations overrides it:

```python
class Tenant(Middleware):
    openapi_parameters = (...)

    def openapi_parameters_for(self, viewset, action, configuration):
        return () if configuration is False else self.openapi_parameters
```

## OpenAPI responses: `openapi_responses`

A middleware that answers a request itself, with an error its `depends()` or `__call__` raises or with a header it
sets, declares the answer in `openapi_responses`, a dict of OpenAPI `responses` entries by status (the form of
`@endpoint_docs` `responses`, built with `error_entry()`, see
[Error responses](./endpoint-docs#error-responses)); a function middleware sets it as an attribute. `route_viewset`
merges them into every operation of a viewset it routes but `/schema`, reading them from
`settings.viewsets_command_middleware` when it decorates the class:

```python
from fastapi_viewsets.response_classes import error_entry


class Tenant(Middleware):
    openapi_responses = {
        **error_entry(400, "`X-Tenant` names no tenant: `app.tenant_not_found`.", TenantNotFoundError("acme")),
        "2XX": {"headers": {"X-Tenant-Fallback": {"schema": {"type": "string"},
                                                  "description": "The tenant the call worked in."}}},
    }
```

The status key `"2XX"` stands for the operation's success responses: its entry is merged into the route's success
status (`201` of a route declared with `status_code=201`) and into each other `2xx` entry of the operation, so a
middleware declares a response header without knowing the status. An entry without `description` keeps the
operation's description of that status.

`route_viewset` asks each `Middleware` per operation, through `openapi_responses_for(viewset, action, configuration)`,
with `configuration` as for `openapi_parameters_for()`. It returns `openapi_responses`. A middleware that does not
answer on some operations overrides it:

```python
class Tenant(Middleware):
    openapi_responses = {...}

    def openapi_responses_for(self, viewset, action, configuration):
        return {} if configuration is False else self.openapi_responses
```

The entries of the middleware in `settings.viewsets_command_middleware`, then of the middleware instances
`@action_configuration` injects, are merged with `merge_responses()` in that order. Per status, the operation's
entry is built in layers, each merged over the previous one:

1. the package's entries (`VIEWSET_ERROR_RESPONSES`), replaced by the endpoint's own entry of the same status;
2. on a [sub-viewset](./nested-viewsets#openapi), the entries the middleware declares for the checks of the
   viewsets above it (the parent's action named by the mount path);
3. the entries the middleware declares for the operation;
4. `@endpoint_docs` `responses`, `'*'` before the action's own entry; `replace_responses` replaces the entry of its
   status built so far, middleware entries included.

`Session` declares its `401` on every operation it checks, `Authorization` its `403` on the operations with a
callable check.

## Around the execution: `Middleware.execute()`

```python
async def execute(self, execution: ActionExecution, call_next) -> Any: ...
```

`execute()` wraps the call of the viewset method itself. `call_next()` runs the next middleware's
`execute()`, or the method at the innermost layer, and returns what the method returned; an
exception the method raises propagates out of it. The default passes straight through, and a
plain-function middleware has none.

The middlewares' `execute()` run in `viewsets_command_middleware` order, the first outermost, below
every `__call__`:

```text
depends() ... → __call__ ... → execute() ... → viewset method
```

`ActionExecution` (in `fastapi_viewsets.middleware`) is a frozen dataclass:

| Field | Type | Description |
| --- | --- | --- |
| `viewset_class` | `type` | The viewset class |
| `viewset` | `Any` | The instance the action executes on |
| `action` | `str` | The name of the viewset method, e.g. `"create"` |
| `args` | `tuple` | The positional arguments the method is called with |
| `kwargs` | `dict` | The keyword arguments the method is called with; `context` and `request` only where the method declares them |
| `context` | `Context` | The call's context, whether or not the method declares a `context` parameter; `configuration_for()` resolves against this action |
| `request` | `Request \| None` | The call's request; `None` for an action dispatched outside any call |
| `parent` | `ExecutionRef \| None` | The execution in which this action was dispatched; `None` for an action a request called |

`execution.ref()` returns the execution as an `ExecutionRef`: `viewset_class` (as
`module.qualname`), `action` and its own `parent`.

```python
class Tracking(Middleware):
    async def __call__(self, request, viewset, context, call_next):
        return await call_next()

    async def execute(self, execution, call_next):
        await mark_running(execution.action, await execution.context.user)
        try:
            result = await call_next()
        except BaseException:
            await mark_failed(execution.action)
            raise
        await mark_done(execution.action, result)
        return result
```

## Where each part runs

| Part | In-process action | `celery_viewset` action |
| --- | --- | --- |
| `depends()` | FastAPI process | FastAPI process, before the call is handed on |
| `__call__` | FastAPI process | FastAPI process, around handing the call on and receiving the result |
| `execute()` | FastAPI process | Celery worker |

An action that `celery_viewset`'s [`include` / `exclude`](./routers#choosing-the-deferred-actions-include-and-exclude)
keeps in the FastAPI process is an in-process action.

`execute()` runs once per execution, where the action executes. A `celery_viewset` action's method in
the FastAPI process only hands the call to the worker, and `execute()` does not run around it, an
override in a subclass that calls it through `super()` included. The worker runs it around the real
execution, so the worker process needs the same `settings.viewsets_command_middleware`.

In the worker, `execution.context` holds the call's context as the FastAPI process built it, and
`execution.request` is a `Request` built from the call's ASGI scope (method, path, query string,
headers, path parameters, client and server address); it has no body, no `app` and no `state`. See
[Call data in the worker](./routers#call-data-in-the-worker).

In the worker, `call_next()` raises none of Celery's, billiard's or kombu's exceptions: one that
reaches it is raised as `ActionFailedError`. An execution the worker interrupts from inside (a soft
time limit) reaches `call_next()` as `ActionInterruptedError` (reason `time_limit`), whether the
action was running or suspended at an `await`; the action itself sees `asyncio.CancelledError` in
the latter case. `execute()` runs to its end before the task fails. An execution the worker ends from
outside (a hard time limit, a termination, a lost process) ends its process: `call_next()` raises
`SystemExit` only where the process has time to unwind, whether the action was running or suspended
at an `await` (the action itself sees `asyncio.CancelledError` in the latter case), and
[`on_transition()`](#transitions-outside-the-execution-middleware-on-transition) reports it.

In `__call__`, a `celery_viewset` action's `call_next()` returns the result the worker sent back or
raises exactly one of:

| Error | The action |
| --- | --- |
| `ActionDispatchError` (503, `fastapi-viewsets.action_dispatch_failed`) | did not run: it was not sent, or the worker revoked, rejected or did not know it |
| `ActionInterruptedError` (504 / 503, `fastapi-viewsets.action_interrupted`) | started and the worker ended it |
| `ActionFailedError` (500, `fastapi-viewsets.action_failed`) | failed with an error that is not an `HTTPException`, or the worker failed around it |
| the `HTTPException` the action raised | answered with it |
| `ResultTimeoutError`, `ResultReaderStoppedError` (`ActionOutcomeUnknownError`) | may have run, may still run, or never will: the caller stopped waiting |

See [Outcomes of a call](./routers#outcomes-of-a-call) for what produces each one.

## Setting up the worker: `Middleware.executor_started()`

```python
async def executor_started(self) -> None: ...
```

Awaited in every process of a `celery_viewset` worker before it uses a middleware there, e.g. to
create the clients the middleware's `execute()` and `on_transition()` use. The hook is awaited once
on each event loop the process uses, before the loop's first execution or first `on_transition()`
call. A process runs `on_transition()` calls on a loop of its own, and executions on the loop of
the thread that runs them:

| Pool | Loops of executions |
| --- | --- |
| `prefork` | one in each child process |
| `prefork` with `--aconcurrency` ([async processes](./routers#async-processes)) | one in each child process; an async process runs all its executions on one loop |
| `solo` | one in the worker process |
| `threads` | one in each pool thread |
| `gevent` | one in the worker process, shared by its greenlets |

In a prefork pool the hook therefore runs once in every child before its first execution, and once
in the supervisor before its first transition; in a threads pool, once in every pool thread. A
client bound to an event loop is created in the hook, not once per process. Every entry of
`settings.viewsets_command_middleware` that defines it is awaited, in list order, on the loop it is
set up for.

An exception before an execution fails that execution with `ActionFailedError` (reason `executor`),
and the hook runs again before the loop's next execution. An exception before an `on_transition()`
call is logged. The default does nothing. The hook is not tied to a Celery signal, so it runs in
every pool type.

## Transitions outside the execution: `Middleware.on_transition()`

```python
async def on_transition(self, transition: ActionTransition) -> None: ...
```

Receives the changes of state of a `celery_viewset` call that happen outside its execution, on the
effective middlewares of the call's action (the global list plus the instances
[`@action_configuration`](./action-configuration#injecting-a-new-middleware-just-for-one-viewset-method)
injects). `ActionTransition` (in `fastapi_viewsets.middleware`) is a frozen dataclass:

| Field | Type | Description |
| --- | --- | --- |
| `kind` | `"dispatched" \| "not_run" \| "interrupted" \| "failed"` | What happened |
| `viewset_class` | `type` | The viewset class |
| `action` | `str` | The name of the viewset method |
| `context` | `Context` | The call's context, bound to the action's configuration |
| `parent` | `ExecutionRef \| None` | The execution in which the call was dispatched |
| `error` | `DfViewSetError \| None` | What the caller receives; `None` for `dispatched` |

| `kind` | When | Where | `error` |
| --- | --- | --- | --- |
| `dispatched` | The call was sent to the broker | FastAPI process | `None` |
| `not_run` | The worker will not run the call: revoked or expired before it started, unknown task, rejected message | Worker's supervisor | `ActionDispatchError` |
| `interrupted` | The worker ended the execution from outside: hard time limit, termination, lost process | Worker's supervisor; for a process exit in a process no supervisor outlives (any pool but `prefork`), that process | `ActionInterruptedError` |
| `failed` | The worker's own machinery failed around the execution | Worker process | `ActionFailedError` |

In the worker, `on_transition()` runs after the caller was sent `transition.error`, on an event loop
of its own on a thread of the process, one transition at a time, each call bounded to 5 seconds. An
exception it raises, or a timeout, is logged and changes nothing. While `executor_started()` and the
listeners of a transition run, `os.fork()` in the process waits for them, up to 5 seconds
(`TRANSITION_LISTENER_TIMEOUT`), so a pool process the prefork supervisor starts does not inherit a lock they hold (e.g.
that of a redis-py connection pool). A listener still running after 5 seconds, e.g. one blocked in a synchronous call,
can leave a lock held in the child, and the forking thread (under prefork, the supervisor's main thread) waits the
full 5 seconds. A listener that waits for another thread of the process which forks stalls that fork for 5
seconds, and the fork proceeds with a logged warning. A worker process that shuts down
waits up to 10 seconds (`TRANSITION_DRAIN_TIMEOUT`) for the transitions it has not reported yet: on
Celery's `worker_shutdown` and `worker_process_shutdown`, and at interpreter exit. A process killed
with SIGKILL reports none of them.

Every other change of state is observed elsewhere:

| Change | Observed by |
| --- | --- |
| received | `depends()`, `__call__` |
| sent to the broker | `on_transition("dispatched")` |
| could not be sent | `ActionDispatchError` out of `call_next()` in `__call__` |
| started, returned, raised, soft time limit, hard time limit in a `gevent` pool | `execute()` |
| progress | the application's own channel, e.g. an [event](./events) it publishes |
| outcome unknown | `ActionOutcomeUnknownError` in `__call__` |

A call waiting in the broker's queue, and a worker process shutting down, are not reported. A call is
never retried or delivered to the worker twice (see [Outcomes of a call](./routers#outcomes-of-a-call)).

## Built-in middleware

| Middleware | Description |
| --- | --- |
| [`Session`](./authentication#rejecting-unauthenticated-requests-session) | Rejects a call without a user |
| [`Authorization`](./authorization) | Checks the action's authorization configuration |
| [`RateLimiter`](./rate-limiter) | Fixed-window request counting |
| [`Idempotency`](./idempotency) | Answers a repeated call with the outcome of the first one; placed first in the list |
| [`ChangeEvents`](./events#changeevents) | Publishes one `RecordsChanged` event to the viewset's topic after each create, update and destroy action and each action configured with an `op`, from `execute()` |

## Known limitations

- `depends()` (see above) runs before `load_state()` for `per-request`/`instance-key` lifecycles;
  no shipped context processor reads viewset instance state.
- `load_state`/`save_state` (see [ViewSet Lifecycle](./lifecycle)) remain a separate mechanism -
  command middleware doesn't replace them.
