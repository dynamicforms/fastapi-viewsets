# OpenAPI extensions and the dump command

The OpenAPI document of an application carries `x-` extensions that describe its viewsets: the routing of each
viewset, the viewset and transports of each operation, the client method name of a custom action, void answers,
enum member names and field labels. `fastapi-viewsets openapi dump` writes the document to standard output or to a
JSON file, where a client generator reads it. The npm package's generator is described in
[Code Generation](./code-generation).

## The dump command

```sh
fastapi-viewsets openapi dump --app myproject.main:app
fastapi-viewsets openapi dump --app myproject.main:app --out vue/api/openapi.json
fastapi-viewsets openapi dump --app myproject.main:app --out vue/api/openapi.json --check
```

| Option | Meaning |
| --- | --- |
| `--app module:attribute` | The FastAPI application. The working directory is on `sys.path` |
| `--out path` | The JSON file; missing directories are created. Omitted or `-`: standard output |
| `--check` | Compares the document with the `--out` file instead of writing it: exit status 1 when the file differs or is missing; exit status 2 without a file |
| `--processor module:function` | Called with the document before it is written or compared; repeatable, applied in the order given |

The document is `app.openapi()` with `complete_viewset_document()` applied (see [`x-viewset`](#x-viewset)). It is
written as UTF-8 JSON with a two-space indent and the keys in the order the document holds them: `paths`, the methods
of a path and the `properties` of a schema keep FastAPI's order. The output depends only on the code. What the
application and the processors print while the document is built goes to standard error, whether the document is
written to standard output or to a file.

The command exits with status 2 when the document holds no `x-viewset` routing (no viewset routed on REST, or an
application object that is not the one the viewsets are included in). Routes of an application mounted with
`app.mount()` are not part of `app.openapi()` and are not dumped.

A processor is `fn(document) -> document | None`: it changes the document in place and returns None, or returns the
document to continue with. `openapi_document(app, processors)` and `dump_text(document)` in `fastapi_viewsets.cli` do
the same from Python.

## `x-viewset`

The operation `GET {base_path}/schema` of each routing carries the routing as an object:

```json
"x-viewset": {
  "name": "ProfileEmail",
  "pk_field_name": "id",
  "item": {"$ref": "#/components/schemas/Email"},
  "input": {
    "create": {"$ref": "#/components/schemas/EmailNoPK"},
    "update": {"$ref": "#/components/schemas/Email"},
    "partial_update": {"$ref": "#/components/schemas/EmailPartial"}
  },
  "lookup_item": {"$ref": "#/components/schemas/LookupItem"},
  "list_shapes": {"default": "plain", "allowed": ["plain", "paginated"]},
  "lookup_limit": 20,
  "transports": ["rest", "muxws"],
  "events": {"scope": "club"},
  "parent": {"name": "Account", "mount": "members"},
  "sub_viewsets": ["members"],
  "path_params": ["org_slug"],
  "extra": {"screen": "profile"}
}
```

| Key | Value |
| --- | --- |
| `name` | `route_viewset(name=)` / `sub_viewset(name=)`, else the class name without `ViewSet` |
| `pk_field_name` | The record's pk field: `route_viewset(pk_field_name=)`, else the viewset's `pk_field_name`, else its `pk_field` (as `ChangeEvents` resolves it); absent for a viewset without a `{pk}` route |
| `item` | The record schema: the answer of `retrieve`, else an item of `list_items`, else the answer of `create`, `update` or `partial_update` |
| `input` | The request body schemas of `create`, `update` and `partial_update`, by action |
| `lookup_item` | An item of the `lookup` answer |
| `list_shapes` | The list endpoint's default shape and the shapes a client may ask for; absent without a list endpoint |
| `lookup_limit` | `LookupMixin.lookup_limit`; absent when None or without a lookup endpoint |
| `transports` | The transports of the routing's operations, `rest` first |
| `events` | `{"scope": name}` of a class with [`@event_scope`](./events), also when the decorator is above `@route_viewset` |
| `parent` | The routing name of the viewset a sub-viewset is mounted under, and its path segment there |
| `sub_viewsets` | The path segments of the viewsets mounted under this one |
| `path_params` | The parameters of the router's `prefix` and `base_path` (a `{pk}` in `base_path` included); a prefix given to `include_router()` is part of the operation's path only |
| `extra` | `route_viewset(openapi_extra=)` / `sub_viewset(openapi_extra=)`, copied as given; keys with a None value are left out at every depth, as everywhere in the document |

`pk_field_name` (without `route_viewset(pk_field_name=)`) and `lookup_limit` are read from the singleton instance. For
the other lifecycles `route_viewset` constructs the viewset once at routing to read them; when the constructor raises,
they are read from the class and a `UserWarning` names the error.

`route_viewset(pk_field_name=)` also drops the pk field from the `create` body (`input.create` is `XNoPK`), for keys
the server assigns. A key the client chooses (an e-mail address, a code) is declared with the class attribute
`pk_field_name` instead: `x-viewset.pk_field_name` names it and the `create` body keeps it.

A key without a value is left out. `item`, `input` and `lookup_item` name the components FastAPI generated, so they
are filled in from the document's operations by `complete_viewset_document(document)`: the dump command and every
viewset's own `/schema` answer apply it, `app.openapi()` (Swagger UI, ReDoc) does not. It raises `ValueError` for two
routings of one name, e.g. one class routed twice without `name=` on the second routing:

```python
route_viewset(router, "/profile/email")(EmailViewSet)
route_viewset(router, "/accounts/{account_pk}/email", name="AccountEmail")(EmailViewSet)
```

A viewset routed on muxws only has no REST `/schema` operation and no operations in `app.openapi()`, and so no
`x-viewset`.

## Operations

Every operation of a routing, `/schema` excepted, carries:

| Key | Value |
| --- | --- |
| `x-viewset` | The routing's `name`: the operation belongs to it whatever its path (`base_path=""`, a sub-viewset's `/accounts/members`) |
| `x-viewset-action` | The viewset method serving the operation (`resend_verification`) |
| `x-transports` | `["rest"]`, `["muxws"]` or `["rest", "muxws"]` |
| `x-viewset-method` | The `@endpoint_docs` key `client_name`, only when given |
| `x-response` | `"void"` for an action annotated `-> None` (also `ViewSetResult[None]`) without its own `response_model`, whose JSON answer has the schema `{}` |

`client_name` renames the client method of an endpoint, e.g. one whose camel-cased action name a client already
uses for another method:

```python
@endpoint_docs({"save_dashboard": {"client_name": "storeDashboard"}})
```

It is a name of letters, digits and `_` not starting with a digit; under `'*'` and on a mixin action (`list_items`,
`retrieve`, `create`, …, `lookup`, `schema`), whose client methods the client names itself, it raises `ValueError`.

### Operation ids

`viewset_operation_id` (`fastapi_viewsets.openapi_extensions`) is a `generate_unique_id_function` that names a
viewset operation `<x-viewset name>_<action>` (`ProfileEmail_resend_verification`, `ProfileEmail_schema`); any other
route keeps FastAPI's id. It changes the operation anchors of Swagger UI links and the names of generated body schemas
(`Body_<operation id>`), so it is not the default:

```python
from fastapi_viewsets.openapi_extensions import viewset_operation_id

app = FastAPI(generate_unique_id_function=viewset_operation_id)
```

FastAPI asks for one id per route, so an action served on several methods (`@__router.api_route("/x", methods=["GET",
"PUT"])`) has the same id on each of its operations, and FastAPI warns of a duplicate operation id, as it does with
its default ids. Such an action is declared once per method instead.

## Enums: `x-enum-varnames`

A Python `Enum` with the `EnumVarNames` mixin lists its member names next to its values:

```python
from enum import IntEnum

from fastapi_viewsets.openapi_extensions import EnumVarNames


class AttendanceState(EnumVarNames, IntEnum):
    PRESENT = 1
    ABSENT = 2
```

```json
"AttendanceState": {"type": "integer", "enum": [1, 2], "title": "AttendanceState", "x-enum-varnames": ["PRESENT", "ABSENT"]}
```

## Fields: `x-label` and `x-blank`

`x-label` (text or a translation key) and `x-blank` (whether a form may leave the field empty) are set on a field with
`Field(json_schema_extra={"x-label": ..., "x-blank": ...})`.

`DjangoORMViewSet` sets both on each field of its `schema` named as a concrete field of its `model`: `x-label` is the
model field's `verbose_name`, read when the JSON schema is generated, and `x-blank` its `blank`. A translated
`verbose_name` (`gettext_lazy("Title")`) gives its source text (`"Title"`), read with no translation active, so the
schema is the same in every language. Values the field sets itself are kept; fields of other
names (annotations, renamed or computed fields) get neither. The labels are set in the `model_config` of `schema`, so
every viewset and operation using it carries them, and so do its subclasses until a viewset labels them over another
model.
