# Idempotent Calls

`fastapi_viewsets.middleware.idempotency.Idempotency` is a [command middleware](./command-middleware)
that makes a call repeatable. The client sends an `Idempotency-Key` with the call and repeats the call
with the same key when the answer is lost (a timeout, a dropped socket); the server answers the repeat
with the outcome of the first call instead of running the action again.

The key and its rules follow
[The Idempotency-Key HTTP Header Field](https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header)
(`draft-ietf-httpapi-idempotency-key-header-07`), with one difference: a repeat of a running call
attaches to it and receives its outcome, where the draft answers `409`.

---

## Configuration

```python
from redis.asyncio import Redis

from fastapi_viewsets.conf import settings
from fastapi_viewsets.middleware.idempotency import Idempotency

settings.viewsets_command_middleware = [Idempotency(redis_client=Redis.from_url("redis://localhost")), ...]
settings.viewsets_idempotency_ttl = 24 * 3600   # seconds; the default
settings.viewsets_idempotency_lock_ttl = 600    # seconds; the default
```

`Idempotency` is placed first in `viewsets_command_middleware`: a middleware ahead of it runs again
on every repeat. Being a command middleware, it serves REST and [muxws](./muxws) alike.

| Parameter | Default | Description |
| --- | --- | --- |
| `redis_client` | `None` | A `redis.asyncio.Redis`. Without it the records live in the `Idempotency` instance, which serves a single process |
| `key_prefix` | `"idempotency:"` | The prefix of the Redis keys and channels |

The TTLs are read from `settings` on every call.

## The key

The key is a Structured Field string (RFC 8941): a quoted string of printable ASCII, in which `"` and
`\` are escaped with `\`.

```http
Idempotency-Key: "8e03978e-40d5-43e8-bc93-6894a57f9324"
```

The client generates a new key (a UUID) for every call, `GET` included, and sends the same key only
when it repeats that call. A header that is not a single, non-empty Structured Field string is
rejected from `depends()`, before the request body is parsed.

## Rules

| Call | Record for the key | Answer |
| --- | --- | --- |
| no `Idempotency-Key` | — | the action runs; nothing is recorded |
| key | none | the record is written as running, the action runs, the outcome is stored or the record deleted |
| key, same fingerprint | running | attaches; the outcome of the running call when it completes |
| key, same fingerprint | outcome | the stored outcome |
| key, different fingerprint | any | `422`, `detail_code` `fastapi-viewsets.idempotency_key_reused` |
| key that is not a Structured Field string | — | `400`, `detail_code` `fastapi-viewsets.idempotency_key_invalid` |

- **Fingerprint.** The method, path, query string and the SHA-256 of the body of the call. A body
  FastAPI read as a form is hashed as its sorted fields, a file field as its file name and size.
- **A record exists from the moment the action starts.** The record is written when the command
  middleware chain reaches `Idempotency`. A call rejected before that (authentication, a `depends()`
  rejection, a `422` from request validation, rate limiting) leaves no record, and its repeat is a new
  call.
- **A call runs to the end of its action** whether or not its client is still connected. Over HTTP
  Starlette does not interrupt an application when the client disconnects; over muxws a stream that
  ends early does not cancel the request (see [muxws](./muxws#a-stream-that-ends-early)). The outcome
  is recorded as for any other call.
- **Outcome.** The `ViewSetResult` of the chain below the middleware: body, headers and status code.
  A repeat returns a copy of it, and FastAPI serialises it through the same response model as the
  first answer. With `redis_client` the body is stored as `jsonable_encoder` encodes it (a model by
  its aliases), which the response model validates again on a repeat; an outcome that cannot be
  encoded is not stored.
- **A `Response` body.** A result whose body is a starlette `Response` with a buffered body
  (`Response`, `JSONResponse`, `HTMLResponse`, ...) is recorded as that response: its status, its
  headers (without `content-length`) and its body bytes; with `redis_client` the body is stored in
  base64. A repeat receives a new `Response` with the recorded status, headers and body, one
  `content-length`, and no background task. The response's own status is the status of the answer,
  as on the first call; a `status_code` the chain set on the `ViewSetResult` does not replace it. A
  `StreamingResponse`, a `FileResponse` or any other `Response` without a buffered body is not
  stored, and a repeat runs the action again.
- **Error outcomes are stored too.** An `HTTPException` is raised again on a repeat with its status
  code, `detail` and headers, a `DfViewSetError` with its `code` and `params`, and with its class when
  `fastapi_viewsets.exceptions` defines it (an `ActionInterruptedError` is replayed as one). A
  `RequestValidationError` raised by the action is replayed as the `RequestValidationError` of the
  same errors, and Django's `ValidationError` as the `RequestValidationError` of its field errors.
  Any other exception is replayed as an `UnhandledError`. A repeat is answered with the
  [error body](./error-codes#the-error-body) of the replayed error, the body of the first call.
- **A call that did not run is not an outcome.** For an `ActionDispatchError` (a `celery_viewset`
  task that could not be sent, or that the worker revoked, rejected or did not know) the record is
  deleted, and a repeat runs the call again.
- **What is stored depends on the method.**
  - `POST`, `PUT`, `PATCH`, `DELETE`: the outcome is stored.
  - `GET`, `HEAD`: the outcome is stored only when a repeat attached to the call while it ran. A
    repeat of a finished `GET` whose outcome was not stored runs again.
  - An outcome with a cookie or a `set-cookie` header, a `Response` body's own included, is not
    stored, whatever the method: its record is deleted when the action completes, and a repeat runs
    the action again, an attached repeat included.
- **A stored outcome expires** `settings.viewsets_idempotency_ttl` seconds after it was stored.
- **A running record is extended while the call runs.** The process running the call extends it to
  `settings.viewsets_idempotency_lock_ttl` seconds every third of that time, so a call that runs
  longer than the lock TTL keeps its record. A process that dies mid-action stops extending it; once
  it expires, a repeat runs the action again, and so does a repeat attached to it at that moment. The
  outcome of the first call, when it finishes after that, does not replace the record of the call
  that took the key over.
- **A cancelled call** (its task is cancelled) leaves no record; a repeat attached to it runs the
  action again.

## Storage

Without `redis_client` the records are a dictionary of the `Idempotency` instance. A repeat attaches
to a running call by awaiting a future of the call.

With `redis_client`:

| Redis key | Content |
| --- | --- |
| `<key_prefix><key>` | The record, a JSON string: the fingerprint and the owner of the running call, or the fingerprint and the outcome |
| `<key_prefix><key>:attached` | Set by a repeat on another process that attached to the running call, with the running record's remaining lifetime; read for a `GET` or `HEAD` |
| channel `<key_prefix><key>` | A message is published when the call completes |

- The running record is written with `SET NX PX` and the lock TTL in milliseconds. Every third of the
  lock TTL a Lua script extends it, and the `:attached` key when it exists, to the lock TTL, provided
  it is still the record this process wrote.
- On completion one Lua script replaces the running record with the outcome (with the TTL in
  milliseconds) or deletes it, provided it is still the record this process wrote. The process then
  publishes on the key's channel, also when the script failed, and resolves the futures of the
  repeats it holds, in that order.
- A repeat on the process running the call awaits that call's future. A repeat on another process
  reads the record, sets the `:attached` key through a Lua script that sets it only while that
  running record still exists, subscribes to the channel, reads the record again (an outcome stored
  before the subscription) and waits for the message or for the running record to expire.

## Frontend

The npm proxies send an `Idempotency-Key` with every call, over REST and over muxws, and repeat a
call with the same key when an attempt ends without an answer from the application.

### The key

Every call gets a new key, a version 4 UUID (`crypto.randomUUID()`, or the same value built from
`crypto.getRandomValues()` outside a secure context). The promise a proxy method returns is a
`ViewSetCall<R>`: a `Promise<R>` with a read-only `key`, readable before the call settles.

```ts
const call = items.create({ name: 'x' });
call.key;                  // '8e03978e-40d5-43e8-bc93-6894a57f9324'
const item = await call;
```

`key` is set on the promise of every public method of a proxy, the built-in actions and the
ViewSet's own methods alike. A method gets the key of the first request it issues before its first
`await`; `async count() { return this.request(...) }` has it, a method that awaits something before
its first request returns a promise without `key`. The declared actions of a ViewSet are typed
`ViewSetActionCall<R>`, in which `key` is optional, so that an override may return a plain
`Promise<R>`. `route_rest` and `route_muxws` type every method as returning `ViewSetCall<R>`.

`RequestOptions.key` sets the key of one call. An application that repeats a call itself passes the
`key` of the first one:

```ts
class ItemApi extends restViewSet<Item>()('id', [ViewSetMixin]) {
  async approve(pk: number, key?: string): Promise<Item> {
    return this.request<Item>('POST', `/${encodeURIComponent(String(pk))}/approve`, { key });
  }
}
```

A key that is empty or holds a character outside printable ASCII rejects the call with a
`TypeError` before anything is sent.

### Repeats

| Transport | An attempt that ended without an answer | Repeated |
| --- | --- | --- |
| REST | an axios error without `response`, other than a cancellation | at once after the attempt's timeout (`ECONNABORTED`, `ETIMEDOUT`), after the delay otherwise |
| REST | `502`, `503` or `504` whose body is not a JSON object with `detail` | after the delay |
| muxws | the stream failed with `StreamTimeout` | at once |
| muxws | the stream failed with `ConnectionLost` or `StreamRefused`, or `open()` threw `ConnectionClosed` (the peer is between sockets) or `ConnectionGoingAway` (its connection drains after a goaway) while the peer has not closed for good | after the delay, and once the peer has reconnected |

Any other outcome settles the call. A `502`, `503` or `504` with a JSON body holding `detail` is the
body FastAPI gives an `HTTPException`, so the status is the application's answer (e.g.
`fastapi-viewsets.result_timeout` of a `celery_viewset` call); `Idempotency` stores it, and it settles the call as it
does over muxws, where a status is never repeated.

A repeated attempt is abandoned first: its axios request is aborted through its `AbortSignal`, its
muxws stream is cancelled. Only the last attempt settles the promise, and `key` stays the same across
attempts.

Every attempt is sent with the headers of the first: over REST the headers of the first attempt's
axios `config` after the request interceptors (other than `Accept`, `Accept-Encoding`,
`Content-Length`, `Content-Type` and `User-Agent`, which axios sets again), over muxws the `headers` of
the first stream, after the peer's open interceptors. A header an interceptor adds from state bound
for the caller's synchronous part (such as a taskwire `run()` token) thus reaches every repeat. An
attempt that failed before axios built its config, or before a stream was opened, has no headers to
carry over. `Idempotency-Key` is matched in any letter case: a header of that name in the proxy's or
the call's headers is replaced by the call's key.

```ts
const items = new ItemApi({
  basePath: '/items',
  attemptTimeoutMs: 30_000,
  repeat: { withinMs: 600_000, delayMs: 1000 },
});
```

| Option | Default | Effect |
| --- | --- | --- |
| `attemptTimeoutMs` | `30000` | REST only: an attempt times out after this long without progress, counted from its start, its last upload or download progress event, or the call's last [sign of life](#call-liveness), so an upload whose bytes keep flowing does not time out; `0` sets none. Over muxws, `timeoutMs` is the timeout of one attempt, counted from its start |
| `repeat.withinMs` | `600000` | A repeat is sent only this long after the first attempt or the call's last [sign of life](#call-liveness); past it the call rejects with the error of its last attempt. `0` turns repeating off |
| `repeat.delayMs` | `1000` | The delay before a repeat after a lost connection or a gateway status, doubled after each, at most 30000 |

`repeat` is an option of every proxy and of `RequestOptions`, where it applies to one call. The
`/schema` request of the schema check is not repeated, except when `defaultSort()` sends it.

A repeat over muxws waits for `peer.onReconnect`, at most until the repeat window has run out. A peer that
closes for good (`onClose` with `willRetry` false) ends the wait, and the call rejects with the
`ConnectionClosed` its next `open()` throws.

### Call activity

`onCallActivity(listener)` reports every call issued through a proxy, over REST and muxws: `start`
when it is issued, `retry` for each repeat, with how the attempt ended and the delay before the
repeat, and `settle` when its promise settles, with `error`, the rejection reason, when it rejected.
Each event carries the call's `key`. A busy indicator, a connectivity notice or a central error
report builds on it; `RequestOptions.background: true` marks a call such an indicator leaves out, and
the schema check is sent with it, except when it uses the `/schema` request of `defaultSort()`.
`RequestOptions.tracked: false` marks a call the BE runs no work for under its key, so a listener that
follows that work by the call's key (a server-side operation, as taskwire's `viewsetCallSource()` does)
leaves it out; every `/schema` request is sent with it.
`inBackground(fn)` marks every call a proxy issues while `fn` runs synchronously;
`watch({ fetch: true })` issues its retrieves that way. `pendingCalls()` lists the calls that have
not settled, oldest first, with when each was issued and how many of its attempts went unanswered;
`pendingCallCount()` counts them, background calls left out. `retryNow()` sends every waiting repeat
at once, for a "try again now" button.

```ts
import { onCallActivity, retryNow } from '@dynamicforms/fastapi-viewsets';

const failures = new Map<string, number>();
const stop = onCallActivity((event) => {
  if (event.type === 'retry') failures.set(event.key, event.attempt);
  if (event.type === 'settle') {
    failures.delete(event.key);
    if (!event.ok) reportError(event.error);
  }
});
```

### Call liveness

An action that runs longer than `repeat.withinMs` keeps its call alive through signs of life of its
work. `attachCallLiveness(source)` takes a `CallLivenessSource`, whose `subscribe(listener)` reports a
`CallLiveness` `{ key, waiting? }` for each sign of life of the work behind the call with that
`Idempotency-Key`, such as a progress report of the server-side operation the call runs. Each signal:

- restarts the call's repeat window: a repeat may be sent until `withinMs` after the last signal;
- restarts the idle timeout of the call's current REST attempt (`attemptTimeoutMs`). A muxws attempt
  keeps its `timeoutMs` from its start; an attempt that reaches it is repeated, and `Idempotency`
  attaches the repeat to the running action.

A call whose work stops signalling rejects with the first attempt that ends without an answer at or
past `withinMs` after its last signal; with REST's idle timeout that is within `attemptTimeoutMs` of
the window's end. `waiting: true` marks work that waits on something outside it, such as a user's
answer: the window does not run out until the same source reports the key again without `waiting`, or
is detached. Detaching a source releases the calls it holds, and their window counts from then. A
signal for a key no unsettled call has is ignored; two unsettled calls with one key both take it.

```ts
import { attachCallLiveness, type CallLiveness } from '@dynamicforms/fastapi-viewsets';

const listeners = new Set<(signal: CallLiveness) => void>();
const detach = attachCallLiveness({
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
});
// on every progress report of the operation tracked under a call's key:
listeners.forEach((listener) => listener({ key }));
```

taskwire's `viewsetCallSource()` (`taskwire/fastapi-viewsets`) attaches such a source for the
operations it follows; see its fastapi-viewsets integration guide.

Without `Idempotency` on the backend, a repeat runs the action again. A deployment whose backend does
not use it sets `repeat: { withinMs: 0 }` on its proxies.

`Idempotency-Key` is not a CORS-safelisted header: a REST backend on another origin lists it in
`Access-Control-Allow-Headers` (`CORSMiddleware(allow_headers=[..., "Idempotency-Key"])`), and every
call to it, `GET` included, is preflighted.

## Known limitations

- Records are not scoped to a caller: a key is identified by its value alone. Two callers that send
  the same key and the same request share one record. A client-generated UUID makes this unlikely.
- In-memory storage (the default) serves one process; a repeat that reaches another process runs the
  action again.
- A repeat of a call that raised an exception other than `HTTPException` or `RequestValidationError`
  raises `UnhandledError`, an `HTTPException`: an application's handler for `Exception` answered the
  first call, and the handling of `HTTPException` answers the repeat.
- A `celery_viewset` call answered `504 fastapi-viewsets.result_timeout` or
  `503 fastapi-viewsets.result_reader_stopped` stores that outcome, although the worker may complete
  the action later; a repeat answers the stored error.
