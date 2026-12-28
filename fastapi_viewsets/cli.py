"""
The `fastapi-viewsets` command. `fastapi-viewsets openapi dump --app module:attr [--out path]` writes the
application's OpenAPI document, with `complete_viewset_document()` applied, as JSON to the file or, without `--out` or
with `--out -`, to standard output; `--check` compares it with the file instead.
"""

import argparse
import contextlib
import importlib
import json
import sys

from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

from .openapi_extensions import complete_viewset_document, has_viewset_routing


def _load(reference: str, what: str) -> Any:
    """The attribute `attr` of module `module` named by `module:attr`; `SystemExit` for a malformed or unknown one."""
    module_name, _, attribute = reference.partition(":")
    if not module_name or not attribute:
        raise SystemExit(f"{what} {reference!r} is not of the form module:attribute")
    try:
        target: Any = importlib.import_module(module_name)
    except ModuleNotFoundError as exc:
        if exc.name is None or not f"{module_name}.".startswith(f"{exc.name}."):
            raise
        raise SystemExit(f"{what} {reference!r}: no module {exc.name!r}") from None
    for part in attribute.split("."):
        try:
            target = getattr(target, part)
        except AttributeError:
            raise SystemExit(f"{what} {reference!r}: {module_name} has no attribute {attribute!r}") from None
    return target


def openapi_document(app: Any, processors: Sequence[Callable[[dict], dict | None]] = ()) -> dict[str, Any]:
    """
    `app.openapi()` with `complete_viewset_document()` applied, then each processor in order; a processor returns
    the document to continue with, or None to continue with the one it was given. Raises `ValueError` when the
    document holds no `x-viewset` routing.
    """
    document = complete_viewset_document(json.loads(json.dumps(app.openapi())))
    if not has_viewset_routing(document):
        raise ValueError("the OpenAPI document has no x-viewset: no viewset is routed on REST in this application")
    for processor in processors:
        result = processor(document)
        if result is not None:
            document = result
    return document


def dump_text(document: dict[str, Any]) -> str:
    """`document` as written by `dump`: JSON with two-space indent, keys in insertion order, UTF-8 text."""
    return json.dumps(document, indent=2, ensure_ascii=False) + "\n"


def _dump(arguments: argparse.Namespace) -> int:
    to_stdout = arguments.out in (None, "-")
    if to_stdout and arguments.check:
        print("fastapi-viewsets openapi dump: --check needs --out with a file", file=sys.stderr)
        return 2
    sys.path.insert(0, str(Path.cwd()))
    # Output of the application's import and processors goes to stderr, so stdout holds only the document.
    with contextlib.redirect_stdout(sys.stderr):
        app = _load(arguments.app, "--app")
        processors = [_load(reference, "--processor") for reference in arguments.processor]
        try:
            text = dump_text(openapi_document(app, processors))
        except ValueError as error:
            print(f"fastapi-viewsets openapi dump: {error}", file=sys.stderr)
            return 2
    if to_stdout:
        # UTF-8 whatever the locale encoding of stdout, like the file.
        sys.stdout.flush()
        sys.stdout.buffer.write(text.encode("utf-8"))
        sys.stdout.buffer.flush()
        return 0
    out = Path(arguments.out)
    if arguments.check:
        current = out.read_text(encoding="utf-8") if out.is_file() else None
        if current != text:
            reason = "is missing" if current is None else "differs from the application's OpenAPI document"
            print(f"{out} {reason}; run fastapi-viewsets openapi dump without --check", file=sys.stderr)
            return 1
        return 0
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(text, encoding="utf-8")
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    """Runs the command with `argv` (default: the process arguments); returns the exit status."""
    parser = argparse.ArgumentParser(prog="fastapi-viewsets")
    commands = parser.add_subparsers(dest="command", required=True)
    openapi = commands.add_parser("openapi", help="OpenAPI document of an application")
    openapi_commands = openapi.add_subparsers(dest="openapi_command", required=True)
    dump = openapi_commands.add_parser("dump", help="write the OpenAPI document as JSON")
    dump.add_argument("--app", required=True, help="the FastAPI application, as module:attribute")
    dump.add_argument("--out", help="the JSON file to write or check; omitted or - writes to standard output")
    dump.add_argument("--check", action="store_true", help="compare with --out instead of writing; 1 on a difference")
    dump.add_argument(
        "--processor",
        action="append",
        default=[],
        help="module:function called with the document before it is written or compared; repeatable, in order",
    )
    dump.set_defaults(run=_dump)
    arguments = parser.parse_args(argv)
    return arguments.run(arguments)


if __name__ == "__main__":
    sys.exit(main())
