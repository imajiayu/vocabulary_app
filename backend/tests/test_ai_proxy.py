# -*- coding: utf-8 -*-
"""
AI 代理的状态码契约测试。

前端 writing-ai.ts 的「带图被拒 → 去图重试」完全依赖能从后端拿到上游的真实状态码：
4xx 表示"上游拒绝了请求内容"（改内容重发有意义，典型如带图撞上不支持 vision 的模型），
5xx 表示"上游挂了"（重发必然再失败）。这两条一旦被折叠成同一个码，降级逻辑就成了死代码。

对应前端契约测试：frontend/src/shared/services/__tests__/ai-image-fallback.test.ts
"""
import base64
import io
import json

import pytest
import requests

from backend.api.ai import _error_stream, _proxy_status
from backend.tests.conftest import FakeResponse


class TestProxyStatus:
    """4xx 透传、5xx 归一为 502"""

    @pytest.mark.parametrize("code", [400, 401, 403, 413, 415, 422, 429, 499])
    def test_4xx_passthrough(self, code):
        assert _proxy_status(code) == code

    @pytest.mark.parametrize("code", [500, 502, 503, 504])
    def test_5xx_collapses_to_502(self, code):
        assert _proxy_status(code) == 502

    def test_unexpected_codes_collapse_to_502(self):
        # 上游若返回 2xx/3xx 却走到错误分支，按上游异常处理而不是原样透传
        assert _proxy_status(200) == 502
        assert _proxy_status(302) == 502


class TestErrorStream:
    """SSE 错误帧必须携带 status —— 流式响应的 HTTP status 恒为 200，改不了"""

    @staticmethod
    def _frames(response):
        return response.get_data(as_text=True)

    def test_error_frame_carries_status_and_message(self, app):
        with app.test_request_context():
            body = self._frames(_error_stream("上游返回 400: no vision", 400))

        first = body.split("\n\n")[0]
        assert first.startswith("data: ")
        payload = json.loads(first[len("data: "):])
        assert payload["status"] == 400
        assert payload["error"] == "上游返回 400: no vision"

    def test_stream_terminates_with_done(self, app):
        with app.test_request_context():
            body = self._frames(_error_stream("boom", 502))

        assert body.endswith("data: [DONE]\n\n")

    def test_http_status_stays_200(self, app):
        """非 200 会让前端 streamAI 直接按状态码抛错、不再读 body，上游原因就丢了"""
        with app.test_request_context():
            response = _error_stream("上游返回 400: no vision", 400)
            assert response.status_code == 200
            assert response.mimetype == "text/event-stream"


class TestRoutesUseProxyStatus:
    """
    三条路由都得真的走 _proxy_status。

    只测 _proxy_status 本身管不住调用点：曾经 transcribe/synthesize 各自硬编码 502，
    helper 的单测照样全绿。这里从路由入口打进去，锁的是"调用点有没有接上"。
    """

    ROUTES = [
        pytest.param(
            "/api/ai/chat",
            {"messages": [{"role": "user", "content": "hi"}], "model": "m"},
            id="chat",
        ),
        pytest.param(
            "/api/ai/transcribe",
            {"audio_base64": base64.b64encode(b"fake-audio").decode(), "model": "m"},
            id="transcribe",
        ),
        pytest.param("/api/ai/synthesize", {"text": "hello", "model": "m"}, id="synthesize"),
    ]

    # 码值的映射规则已由 TestProxyStatus 穷举，这里只要代表值够证明"调用点接上了"。
    # 400 是实战中真会触发降级的那个；429 防的是有人在调用点只特判 400。
    @pytest.mark.parametrize("path,payload", ROUTES)
    @pytest.mark.parametrize("code", [400, 429])
    def test_4xx_passthrough(self, client, monkeypatch, path, payload, code):
        monkeypatch.setattr(
            "backend.api.ai._session.post", lambda *a, **kw: FakeResponse(code, "upstream said no")
        )
        assert client.post(path, json=payload).status_code == code

    @pytest.mark.parametrize("path,payload", ROUTES)
    def test_5xx_collapses_to_502(self, client, monkeypatch, path, payload):
        monkeypatch.setattr(
            "backend.api.ai._session.post", lambda *a, **kw: FakeResponse(500, "upstream broke")
        )
        assert client.post(path, json=payload).status_code == 502

    @pytest.mark.parametrize("path,payload", ROUTES)
    def test_upstream_detail_reaches_client(self, client, monkeypatch, path, payload):
        """状态码之外，上游原文也要带出去 —— 否则前端只能提示'请求失败'，无从排障"""
        monkeypatch.setattr(
            "backend.api.ai._session.post", lambda *a, **kw: FakeResponse(400, "upstream detail")
        )
        body = client.post(path, json=payload).get_json()
        assert body["success"] is False
        assert "upstream detail" in body["error"]


class TestStreamChatStatus:
    """
    流式 chat 的状态码藏在 SSE 帧里（HTTP status 恒 200，SSE 一建立就改不了），
    断言形状与上面三条非流式路由不同，单列一个类。

    这条路径是前端 streamAI 的入口，写作问答的「带图被拒 → 去图重试」全靠帧里的 status；
    漏了它，把 _stream_chat 的 _proxy_status 改回硬编码 502 也没有测试会红。
    """

    PAYLOAD = {"messages": [{"role": "user", "content": "hi"}], "model": "m", "stream": True}

    @staticmethod
    def _first_frame(response) -> dict:
        first = response.get_data(as_text=True).split("\n\n")[0]
        return json.loads(first[len("data: "):])

    @pytest.mark.parametrize("code,expected", [(400, 400), (429, 429), (500, 502)])
    def test_frame_carries_proxied_status(self, client, monkeypatch, code, expected):
        monkeypatch.setattr(
            "backend.api.ai._session.post", lambda *a, **kw: FakeResponse(code, "upstream detail")
        )
        response = client.post("/api/ai/chat", json=self.PAYLOAD)

        assert response.status_code == 200  # SSE 恒 200，真实状态码只在帧里
        frame = self._first_frame(response)
        assert frame["status"] == expected
        assert "upstream detail" in frame["error"]


class TestStreamChatBytes:
    """
    流式转发必须按字节透传，不能经过解码。

    用真实的 requests.Response 而不是替身：没有 charset 的 text/event-stream 会被 requests 猜成
    ISO-8859-1，乱码之外，「充」的 UTF-8 里有 0x85 字节，按文本切行时会被当成换行把 JSON 切断。
    """

    @pytest.mark.parametrize("content_type", ["text/event-stream", "text/event-stream; charset=utf-8"])
    def test_utf8_frames_survive(self, client, monkeypatch, content_type):
        contents = ["你好，充分", "行内\u2028分隔符", "naïve café"]
        frames = [json.dumps({"content": c}, ensure_ascii=False) for c in contents] + ["[DONE]"]

        upstream = requests.Response()
        upstream.status_code = 200
        upstream.headers["Content-Type"] = content_type
        upstream.encoding = requests.utils.get_encoding_from_headers(upstream.headers)
        upstream.raw = io.BytesIO("".join(f"data: {f}\n\n" for f in frames).encode("utf-8"))
        monkeypatch.setattr("backend.api.ai._session.post", lambda *a, **kw: upstream)

        response = client.post("/api/ai/chat", json=TestStreamChatStatus.PAYLOAD)
        lines = [line for line in response.get_data().split(b"\n") if line]
        assert lines == [f"data: {f}".encode("utf-8") for f in frames]
