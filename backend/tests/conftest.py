# -*- coding: utf-8 -*-
"""
测试夹具。

刻意不导入 backend.app：那会连带初始化 JWKS 客户端，而这些测试只需要一个
能进 request context 的最小 Flask 应用（stream_with_context 的唯一要求）。
"""
import os

# backend/__init__.py 会从 backend/.env 加载线上连接串，必须在 backend.extensions 建引擎之前覆盖掉，
# 保证任何测试都不可能连到真实数据库
os.environ["DATABASE_URL"] = "postgresql://test:test@127.0.0.1:1/test"

import pytest
from flask import Flask

from backend.api.ai import ai_bp


@pytest.fixture
def app():
    return Flask(__name__)


@pytest.fixture
def client(monkeypatch):
    """
    挂了 ai_bp 的测试客户端。

    鉴权在 app.py 里以 before_request 全局挂载、不在蓝图内，所以这里注册蓝图即可直接打路由，
    正好隔离出"上游状态码怎么回给前端"这一层。
    """
    monkeypatch.setenv("AI_BASE_URL", "https://upstream.test/v1")
    monkeypatch.setenv("AI_API_KEY", "sk-test")

    app = Flask(__name__)
    app.register_blueprint(ai_bp)
    return app.test_client()


class FakeResponse:
    """requests.Response 的最小替身：只覆盖错误分支读到的成员（成功分支还要 json/iter_lines，用不到就不造）"""

    def __init__(self, status_code: int, text: str = "", content: bytes = b""):
        self.status_code = status_code
        self.text = text
        self.content = content
        self.headers: dict[str, str] = {}
        self.closed = False

    @property
    def ok(self) -> bool:
        return 200 <= self.status_code < 300

    def close(self) -> None:
        # 流式分支在放弃上游前会 close()，替身得认这个调用
        self.closed = True
