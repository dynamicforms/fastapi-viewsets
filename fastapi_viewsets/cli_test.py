"""`fastapi-viewsets openapi dump` against an application module on disk."""

import io
import json
import sys
import textwrap
import uuid

import pytest

from fastapi_viewsets.cli import main

APP = """
from fastapi import APIRouter, FastAPI
from pydantic import BaseModel

from fastapi_viewsets.collection_viewset import CollectionViewSet
from fastapi_viewsets.decorators import route_viewset
from fastapi_viewsets.mixins import ViewSetMixin


class Track(BaseModel):
    id: int
    title: str


router = APIRouter()


@route_viewset(router, "/tracks", register_muxws=False)
class TrackViewSet(CollectionViewSet[int, Track], ViewSetMixin[int, Track]):
    def __init__(self):
        super().__init__(container={}, pk_field="id")


app = FastAPI()
app.include_router(router)
plain = FastAPI()


def stamp(document):
    document["x-stamp"] = [document.get("x-stamp")]


def accent(document):
    document["info"]["description"] = "Skladbe – čšž"


def wrap(document):
    return {"x-wrapped": document["x-stamp"], **document}
"""


@pytest.fixture
def module(tmp_path, monkeypatch):
    """The name of an importable module holding `APP`, in the working directory."""
    name = f"dump_app_{uuid.uuid4().hex}"
    (tmp_path / f"{name}.py").write_text(textwrap.dedent(APP))
    monkeypatch.chdir(tmp_path)
    monkeypatch.syspath_prepend(str(tmp_path))
    return name


def test_dump_writes_the_completed_document_and_check_compares_it(module, tmp_path, capsys):
    out = tmp_path / "api" / "openapi.json"

    assert main(["openapi", "dump", "--app", f"{module}:app", "--out", str(out)]) == 0
    text = out.read_text(encoding="utf-8")
    document = json.loads(text)
    assert text.startswith('{\n  "openapi": ')
    assert list(document) == ["openapi", "info", "paths", "components"]
    assert document["paths"]["/tracks/schema"]["get"]["x-viewset"]["item"] == {"$ref": "#/components/schemas/Track"}

    assert main(["openapi", "dump", "--app", f"{module}:app", "--out", str(out), "--check"]) == 0

    out.write_text(text.replace('"Track"', '"Song"'), encoding="utf-8")
    assert main(["openapi", "dump", "--app", f"{module}:app", "--out", str(out), "--check"]) == 1
    assert "differs" in capsys.readouterr().err
    assert out.read_text(encoding="utf-8") != text


def test_check_fails_for_a_missing_file(module, tmp_path):
    out = tmp_path / "openapi.json"

    assert main(["openapi", "dump", "--app", f"{module}:app", "--out", str(out), "--check"]) == 1
    assert not out.exists()


def test_processors_run_in_order_before_the_document_is_written(module, tmp_path):
    out = tmp_path / "openapi.json"
    processors = ["--processor", f"{module}:stamp", "--processor", f"{module}:wrap"]

    assert main(["openapi", "dump", "--app", f"{module}:app", "--out", str(out), *processors]) == 0
    document = json.loads(out.read_text(encoding="utf-8"))
    assert document["x-wrapped"] == [None]
    assert list(document)[0] == "x-wrapped"
    assert main(["openapi", "dump", "--app", f"{module}:app", "--out", str(out), "--check", *processors]) == 0


def test_an_application_without_viewsets_is_refused(module, tmp_path, capsys):
    out = tmp_path / "openapi.json"

    assert main(["openapi", "dump", "--app", f"{module}:plain", "--out", str(out)]) == 2
    assert "no x-viewset" in capsys.readouterr().err
    assert not out.exists()


def test_an_unknown_app_attribute_is_reported(module, tmp_path):
    with pytest.raises(SystemExit, match="has no attribute 'missing'"):
        main(["openapi", "dump", "--app", f"{module}:missing", "--out", str(tmp_path / "openapi.json")])


def test_an_unknown_module_is_reported(module, tmp_path):
    out = str(tmp_path / "openapi.json")
    with pytest.raises(SystemExit, match="no module 'nosuch_package'"):
        main(["openapi", "dump", "--app", "nosuch_package.mod:app", "--out", out])
    with pytest.raises(SystemExit, match="--processor 'nosuch_processors:run': no module 'nosuch_processors'"):
        main(["openapi", "dump", "--app", f"{module}:app", "--processor", "nosuch_processors:run", "--out", out])


def test_dump_writes_to_stdout_without_out_or_with_a_dash(module, tmp_path, capsys):
    out = tmp_path / "openapi.json"
    assert main(["openapi", "dump", "--app", f"{module}:app", "--out", str(out)]) == 0
    capsys.readouterr()

    assert main(["openapi", "dump", "--app", f"{module}:app"]) == 0
    assert capsys.readouterr().out == out.read_text(encoding="utf-8")
    assert main(["openapi", "dump", "--app", f"{module}:app", "--out", "-"]) == 0
    assert capsys.readouterr().out == out.read_text(encoding="utf-8")


def test_stdout_gets_utf8_whatever_its_encoding(module, monkeypatch):
    stdout = io.TextIOWrapper(io.BytesIO(), encoding="cp1252")
    monkeypatch.setattr(sys, "stdout", stdout)

    assert main(["openapi", "dump", "--app", f"{module}:app", "--processor", f"{module}:accent"]) == 0
    assert json.loads(stdout.buffer.getvalue().decode("utf-8"))["info"]["description"] == "Skladbe – čšž"


def test_prints_of_the_application_go_to_stderr_when_dumping_to_stdout(module, tmp_path, capsys):
    noisy = f"{module}_noisy"
    (tmp_path / f"{noisy}.py").write_text(f"print('importing')\nfrom {module} import app\n")

    assert main(["openapi", "dump", "--app", f"{noisy}:app"]) == 0
    captured = capsys.readouterr()
    assert json.loads(captured.out)["openapi"]
    assert "importing" in captured.err


def test_check_needs_a_file(module, capsys):
    assert main(["openapi", "dump", "--app", f"{module}:app", "--check"]) == 2
    assert "--check needs --out" in capsys.readouterr().err
