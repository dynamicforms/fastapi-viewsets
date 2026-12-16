# settings — API Reference

```python
from fastapi_viewsets.conf import settings
```

`settings` is the one instance of `fastapi_viewsets.conf.Settings`. The application assigns its
attributes once, before any viewset class is decorated with `route_viewset`.

| Attribute | Type | Default | Description |
| --- | --- | --- | --- |
| `viewsets_context_processors` | `list[ContextProcessor]` | `[]` | Build each request's context; see [Context Processors](../guide/context-processors) |
| `viewsets_context_json_encoder` | `type[json.JSONEncoder] \| None` | `None` | Encodes context values that cross the Celery boundary |
| `viewsets_context_json_decoder` | `type[json.JSONDecoder] \| None` | `None` | Decodes them on the worker |
| `viewsets_command_middleware` | `list[CommandMiddleware]` | `[]` | Wraps every request-facing execution; see [Command Middleware](../guide/command-middleware) |
| `viewsets_idempotency_ttl` | `float` | `86400` | Seconds an outcome recorded by `Idempotency` is kept; see [Idempotent Calls](../guide/idempotency) |
| `viewsets_idempotency_lock_ttl` | `float` | `600` | Seconds a running record of `Idempotency` is kept after it was last extended; the process running the call extends it every third of this time |
| `viewsets_auth_processors` | `list[AuthBackend]` | `[]` | Tried in order to resolve `context.user` for every action without an `Authentication` configuration; their security schemes document the operations; see [Authentication](../guide/authentication) |
| `viewsets_error_translators` | `list[ErrorTranslator]` | `[]` | Map an exception that is not an `HTTPException`, a `RequestValidationError` or Django's or adorm's `ValidationError` to the `DfViewSetError` it is answered with, in list order; the first that returns one decides. A `celery_viewset` worker sets the same list; see [Error translators](../guide/error-codes#error-translators) |
| `default_action_configuration` | `dict[Any, Any]` | `{}` | The configuration every action starts from; see [Action Configuration](../guide/action-configuration) |
| `default_list_shape` | `str` | `"plain"` | The list shape of a viewset that states none: `"plain"`, `"paginated"` or `"cursor"` |
| `viewsets_register_muxws` | `bool` | `True` | Whether a viewset is published on muxws when neither it nor its endpoint says; see [muxws](../guide/muxws#choosing-which-viewsets-are-published) |
| `viewsets_tag_name` | `Callable[[type], str] \| None` | `None` | Returns the OpenAPI tag of a viewset class; an empty string gives no tag. `None` uses `default_tag_name(cls)` (`ProfileEmailViewSet` → `Profile email`); see [Automatic OpenAPI tags](../guide/routers#automatic-openapi-tags) |
| `viewsets_security_scheme` | `SecurityBase \| None` | `None` | Superseded by the backends' own schemes ([OpenAPI security](../guide/authentication#openapi-security)). A FastAPI security scheme added to every route whose backends declare no scheme, for the OpenAPI "Authorize" flow only |
| `viewsets_event_store` | `EventStore \| None` | `None` | The event store; `None` is one `MemoryEventStore` per process. A deployment of more than one process sets a `RedisEventStore` in every process; see [Events](../guide/events#the-store) |
| `viewsets_event_authorizers` | `list[EventAuthorizer]` | `[]` | Decide whether a caller may follow a topic, in list order; the first `True` admits, the first `False` refuses, no decision refuses |
| `viewsets_event_delivery_filters` | `list[DeliveryFilter]` | `[]` | Decide per subscription and per event whether a push is sent, and per poll and per event whether the poll answers the event; `False` skips the socket or leaves the event out of the poll answer, an exception counts as `True` |
| `viewsets_event_listeners` | `list[EventListener]` | `[]` | Called with every event, in list order, in every process whose store is started and before the event's pushes, whether or not the process holds a subscription of its topic; a listener that raises is logged and the next one runs |
| `viewsets_event_log_size` | `int` | `32` | Events kept per topic for `poll` |
| `viewsets_event_log_ttl` | `float` | `60.0` | Seconds a topic's log is kept after its last event; the topic's rev is kept without expiry |
| `viewsets_event_push_timeout` | `float` | `2.0` | Seconds the delivery filters and `peer.notify()` of one push to one socket may take together; `notify()` queues the push and does not wait for the socket |
| `viewsets_event_max_subscriptions` | `int` | `256` | Topics one socket may hold, and cursors one poll may carry |
| `viewsets_event_poll_after_ms` | `int` | `0` | `poll_after_ms` of every poll answer, the shortest interval a client polls at |
| `viewsets_event_reauthorize_after` | `float \| None` | `300.0` | Seconds after which a push to a subscription of a scoped topic runs the topic's gate again with the subscribing request: the push is sent when the gate answers the subscription's store topic, a refusal (an `HTTPException` of a status from 400 to 499 other than 429) or another store topic removes the subscription and skips the push, another exception, a 429 or 5xx included, skips the push. `None` never; unscoped topics are not affected |

`ErrorTranslator` (`fastapi_viewsets.conf`) is `Callable[[Exception], DfViewSetError | None]`.

`ContextProcessor` is `Callable[[Request, Any], Awaitable[dict[str, Any]]]`; a processor may also
take a `config` keyword, see [Action Configuration](../guide/action-configuration).

`viewsets_register_muxws`, `viewsets_tag_name` and `viewsets_security_scheme` are read when a viewset is decorated, and
so are the `modifies_response_shape`, `openapi_parameters` and `openapi_responses` of the entries of
`viewsets_command_middleware`: changed
later, they do not reach viewsets already decorated. The middleware list itself, the processors,
the auth backends, the error translators, the idempotency TTLs and the `viewsets_event_*` settings are read on every use.

## Other public classes

| Name | Module | Description |
| --- | --- | --- |
| `SaveState` | `fastapi_viewsets.save_state.save_state` | Base of a viewset that loads and saves its state around each call: `load_state()`, `save_state()`; see [ViewSet Lifecycle](../guide/lifecycle) |
| `SaveStateRedis` | `fastapi_viewsets.save_state.save_state` | `SaveState` backed by one Redis key, `save_state_redis_key` |
| `SerializeState`, `SerializeStateSlots` | `fastapi_viewsets.save_state.serialize_state` | `serialize_state()` / `deserialize_state(state)`; the second serialises the slots `__slots__` names |
| `NOT_FOUND_RESPONSE`, `BULK_NOT_FOUND_RESPONSE`, `CURSOR_ERROR_RESPONSES`, `SUBSCRIBE_ERROR_RESPONSES`, `POLL_ERROR_RESPONSES`, `VIEWSET_ERROR_RESPONSES`, `with_error_responses(responses)`, `error_entry(status, description, *errors, as_ref=False, **named_errors)`, `merge_responses(*responses)` | `fastapi_viewsets.response_classes` | `error_entry` builds an OpenAPI `responses` entry with the body `ApiErrorBody` and one example per exception, `merge_responses` merges entries by status. The OpenAPI `responses` entries of a viewset's error responses, built with them, each with the schema `ApiErrorBody` and examples: the endpoints' own (the 404 of the endpoints that address items by `pk` or by the keys of the body, the cursor codes of the list endpoint, kept on a viewset serving the cursor shape, the 422 of the events `subscribe` and `poll`), and the 422, 500 and `default` `route_viewset` attaches to every endpoint under the endpoint's own entries; see [Documenting endpoints](../guide/endpoint-docs#error-responses) |
| `ApiErrorBody`, `ApiFieldError`, `install_error_handlers(app)`, `error_body(error)`, `error_response(error)`, `error_status(error)`, `field_errors(errors)`, `translate_error(error)`, `translating_errors()` | `fastapi_viewsets.error_responses` | The error body of every error response and the functions that build it; see [Error codes](../guide/error-codes#the-error-body). `translate_error` returns the `DfViewSetError` of `settings.viewsets_error_translators` for an exception, or the exception; `translating_errors()` is a context manager that raises the translation of an exception out of its block from the original; see [Error translators](../guide/error-codes#error-translators). For Django's `ValidationError`, `error_status` returns 422 and `error_body` a `validation_failed` body; see [Django's ValidationError](../guide/django-integration#django-s-validationerror) |
| `FIELD_ERROR_PARAMS` | `fastapi_viewsets`, `fastapi_viewsets.error_responses` | The field error codes the package declares, `Mapping[str, tuple[str, ...]]` from the full code to the names of its params; see [Field error codes](../guide/error-codes#field-error-codes) |
| `PYDANTIC_ERROR_TYPES`, `CUSTOM_ERROR_CODE` | `fastapi_viewsets.error_responses` | The error types pydantic declares (`frozenset` of the values of `pydantic_core.core_schema.ErrorType`); `pydantic.custom_error`, the code of a custom error type without a namespace |
| `ERROR_NAMESPACE`, `ERROR_NAMESPACE_PYDANTIC`, `ERROR_NAMESPACE_DJANGO` | `fastapi_viewsets` | The namespaces of the package's error codes; see [Namespaces](../guide/error-codes#namespaces) |
