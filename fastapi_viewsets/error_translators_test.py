import logging

import pytest

from fastapi import APIRouter, Depends, FastAPI, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from pydantic import BaseModel

from fastapi_viewsets.collection_viewset import CollectionViewSet
from fastapi_viewsets.conf import settings
from fastapi_viewsets.context import Context
from fastapi_viewsets.decorators import route_viewset
from fastapi_viewsets.error_responses import (
    error_body,
    error_response,
    error_status,
    install_error_handlers,
    translate_error,
)
from fastapi_viewsets.exceptions import _error_from_jsonable, _error_to_jsonable, DfViewSetError, NotFoundError
from fastapi_viewsets.middleware import Middleware
from fastapi_viewsets.mixins import BulkViewSetMixin
from fastapi_viewsets.response_classes import error_entry


class PriceListMissingError(Exception):
    def __init__(self, pk: int):
        super().__init__(f"price list {pk}")
        self.pk = pk


class PriceListInUseError(Exception):
    pass


class InUseError(DfViewSetError):
    def __init__(self):
        super().__init__(409, "The price list is in use", "app.in_use")


def translate_missing(error: Exception) -> DfViewSetError | None:
    return NotFoundError(error.pk) if isinstance(error, PriceListMissingError) else None


def translate_in_use(error: Exception) -> DfViewSetError | None:
    return InUseError() if isinstance(error, PriceListInUseError) else None


@pytest.fixture
def translators(monkeypatch):
    monkeypatch.setattr(settings, "viewsets_error_translators", [translate_missing, translate_in_use])


def body(detail, code, params=None):
    return {"detail": detail, "detail_code": code, "detail_params": params or {}, "field_errors": {}}


NOT_FOUND_7 = body("Item with pk 7 not found", "fastapi-viewsets.not_found", {"pk": 7})
UNHANDLED = body("Internal Server Error", "fastapi-viewsets.unhandled_error")

# translate_error


@pytest.mark.usefixtures("translators")
def test_the_first_translator_that_answers_decides_and_keeps_the_original_as_cause():
    original = PriceListMissingError(7)
    translated = translate_error(original)
    assert isinstance(translated, NotFoundError)
    assert translated.__cause__ is original
    assert isinstance(translate_error(PriceListInUseError()), InUseError)


def test_without_an_answer_the_error_is_returned_itself(monkeypatch):
    error = PriceListInUseError()
    assert translate_error(error) is error
    monkeypatch.setattr(settings, "viewsets_error_translators", [lambda _error: None])
    assert translate_error(error) is error


def test_errors_the_package_answers_itself_are_not_translated(monkeypatch):
    asked = []
    monkeypatch.setattr(settings, "viewsets_error_translators", [lambda error: asked.append(error) or InUseError()])
    for error in (HTTPException(403), NotFoundError(1), RequestValidationError([])):
        assert translate_error(error) is error
    assert asked == []


def test_a_translator_that_raises_or_answers_no_viewset_error_is_logged_and_the_next_is_asked(monkeypatch, caplog):
    def raising(_error):
        raise RuntimeError("translator bug")

    monkeypatch.setattr(
        settings, "viewsets_error_translators", [raising, lambda _error: HTTPException(409), translate_in_use]
    )
    with caplog.at_level(logging.ERROR, logger="fastapi_viewsets.error_responses"):
        assert isinstance(translate_error(PriceListInUseError()), InUseError)
    assert len(caplog.records) == 2
    assert caplog.records[0].exc_info[1].args == ("translator bug",)


# error_body, error_status, error_response, error_entry, stored errors


@pytest.mark.usefixtures("translators")
def test_the_body_and_status_of_a_translated_error_are_its_translations():
    assert error_body(PriceListMissingError(7)) == NOT_FOUND_7
    assert error_status(PriceListMissingError(7)) == 404
    response = error_response(PriceListInUseError())
    assert (response.status_code, response.body) == (409, JSONResponse(body(*_IN_USE)).body)
    assert error_body(RuntimeError("other")) == UNHANDLED


_IN_USE = ("The price list is in use", "app.in_use")


@pytest.mark.usefixtures("translators")
def test_error_entry_documents_a_domain_error_by_its_translation():
    entry = error_entry(409, "In use: `app.in_use`.", PriceListInUseError())
    assert entry["409"]["content"]["application/json"]["examples"] == {
        "in_use": {"summary": "The price list is in use", "value": body(*_IN_USE)}
    }


@pytest.mark.usefixtures("translators")
def test_a_stored_domain_error_is_rebuilt_as_its_translation():
    rebuilt = _error_from_jsonable(_error_to_jsonable(PriceListInUseError()))
    assert (rebuilt.status_code, rebuilt.code) == (409, "app.in_use")


# routes


class Item(BaseModel):
    id: int


def domain_dependency(fail: str = ""):
    if fail == "dependency":
        raise PriceListMissingError(7)


class FailingMiddleware(Middleware):
    async def __call__(self, request, _viewset, _context, call_next):
        if request.query_params.get("fail") == "middleware":
            raise PriceListMissingError(7)
        return await call_next()


def item_router(error: Exception) -> APIRouter:
    router = APIRouter()

    @route_viewset(router, "/items", pk_field_name="id")
    class ItemViewSet(CollectionViewSet[int, Item], BulkViewSetMixin[int, Item]):
        __router = APIRouter()

        def __init__(self):
            super().__init__({1: Item(id=1), 2: Item(id=2), 3: Item(id=3)}, pk_field="id")

        async def perform_destroy(self, context: Context, pk: int):
            if pk == 2:
                raise error
            return await super().perform_destroy(context, pk)

        @__router.get("/fail", dependencies=[Depends(domain_dependency)])
        async def fail(self) -> int:
            raise error

    return router


def item_client(error: Exception, **kwargs) -> TestClient:
    app = FastAPI()
    app.include_router(item_router(error))
    return TestClient(app, **kwargs)


@pytest.mark.usefixtures("translators")
@pytest.mark.parametrize("fail", ["action", "dependency", "middleware"])
def test_a_viewset_route_answers_a_domain_error_with_its_translation(monkeypatch, fail):
    monkeypatch.setattr(settings, "viewsets_command_middleware", [FailingMiddleware()])
    response = item_client(PriceListMissingError(7)).get("/items/fail", params={"fail": fail})
    assert (response.status_code, response.json()) == (404, NOT_FOUND_7)


@pytest.mark.usefixtures("translators")
def test_a_domain_error_without_a_translation_is_still_unhandled():
    response = item_client(RuntimeError("secret"), raise_server_exceptions=False).get("/items/fail")
    assert (response.status_code, response.json()) == (500, UNHANDLED)


@pytest.mark.usefixtures("translators")
@pytest.mark.parametrize("fail", ["action", "dependency"])
@pytest.mark.parametrize(("key", "is_async"), [(NotFoundError, True), (NotFoundError, False), (404, True)])
def test_the_handler_the_application_registered_receives_the_translation_raised_from_the_original(fail, key, is_async):
    app = FastAPI()
    app.include_router(item_router(PriceListMissingError(7)))
    received = []

    def not_found(_request, error):
        received.append(error)
        return JSONResponse({"own": error.code}, status_code=error.status_code)

    async def not_found_async(request, error):
        return not_found(request, error)

    app.add_exception_handler(key, not_found_async if is_async else not_found)
    response = TestClient(app).get("/items/fail", params={"fail": fail})
    assert (response.status_code, response.json()) == (404, {"own": "fastapi-viewsets.not_found"})
    assert isinstance(received[0].__cause__, PriceListMissingError)


@pytest.mark.usefixtures("translators")
def test_bulk_destroy_answers_a_domain_error_as_the_body_of_its_key():
    response = item_client(PriceListInUseError()).request("DELETE", "/items/bulk", json=[1, 2, 3])
    assert (response.status_code, response.json()) == (200, {"1": None, "2": body(*_IN_USE), "3": None})


@pytest.mark.usefixtures("translators")
def test_an_installed_route_answers_a_domain_error_with_its_translation():
    app = FastAPI()

    @app.get("/own")
    async def own():
        raise PriceListInUseError()

    install_error_handlers(app)
    response = TestClient(app, raise_server_exceptions=False).get("/own")
    assert (response.status_code, response.json()) == (409, body(*_IN_USE))
