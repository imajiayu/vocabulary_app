# -*- coding: utf-8 -*-
"""
全局错误处理器契约：HTTP 错误保持原状态码、统一 envelope。

曾经只注册了 errorhandler(Exception)，它会把 413 / 405 这类 HTTPException 也接住变成 500。
"""
import pytest
from flask import Flask, request
from sqlalchemy.exc import OperationalError

from backend.utils.error_handlers import register_error_handlers


@pytest.fixture
def client():
    app = Flask(__name__)
    app.config["MAX_CONTENT_LENGTH"] = 10
    register_error_handlers(app)

    @app.route("/echo", methods=["POST"])
    def echo():
        return request.get_json(silent=True) or {}

    @app.route("/db")
    def db():
        raise OperationalError("select 1", {}, Exception("secret-dsn"))

    @app.route("/boom")
    def boom():
        raise RuntimeError("secret detail")

    return app.test_client()


@pytest.mark.parametrize("method,path,kwargs,status", [
    ("post", "/echo", {"json": {"k": "x" * 100}}, 413),
    ("get", "/echo", {}, 405),
    ("get", "/missing", {}, 404),
    ("get", "/db", {}, 500),
    ("get", "/boom", {}, 500),
])
def test_status_and_envelope(client, method, path, kwargs, status):
    resp = getattr(client, method)(path, **kwargs)
    assert resp.status_code == status
    body = resp.get_json()
    assert body["success"] is False and body["data"] is None and body["error"]


@pytest.mark.parametrize("path", ["/db", "/boom"])
def test_internal_detail_not_leaked(client, path):
    assert "secret" not in client.get(path).get_json()["error"]
