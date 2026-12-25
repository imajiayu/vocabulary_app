# -*- coding: utf-8 -*-
"""
外部 AI 代理 — LLM / STT / TTS 三条路由，全部走 OpenAI 兼容协议

上游网关以 `model` 字符串路由到不同供应商（Anthropic / Google / OpenAI / ElevenLabs）。
所有 API key 收敛在 backend/.env:
    AI_BASE_URL      — 网关 base（如 https://aihubmix.com/v1）
    AI_API_KEY       — 唯一 key，三条路由共用
    AI_DEFAULT_MODEL — LLM 兜底 model
    AI_DEFAULT_STT_MODEL / AI_DEFAULT_TTS_MODEL / AI_DEFAULT_TTS_VOICE — 可选兜底

用户级 model 选择在前端 Settings，经 body 传入（frontend/src/shared/services/aiModelPrefs.ts）
"""
import base64
import io
import json
import logging
import os
from typing import Any

import requests
from flask import Blueprint, Response, g, request, stream_with_context

from backend.utils.response import api_error, api_success

logger = logging.getLogger(__name__)

ai_bp = Blueprint("ai", __name__, url_prefix="/api/ai")

# /chat/completions 请求体白名单字段
# model 由前端按 caller 从 user_config 解析后传入；缺省兜底 AI_DEFAULT_MODEL
ALLOWED_CHAT_FIELDS = {"model", "messages", "temperature", "max_tokens", "response_format", "stream"}

UPSTREAM_TIMEOUT = 120  # 秒

# 复用 TCP/TLS 连接，避免每次上游调用重建握手（省 100-300ms）
_session = requests.Session()


def _proxy_status(upstream_status: int) -> int:
    """
    上游状态码 → 回给前端的状态码。三条代理路径（chat / transcribe / synthesize）共用。

    4xx 原样透传：这类是"上游拒绝了请求内容"，前端据此才能判断改内容重发有没有意义。
    目前只有 chat 真的用上了：带图请求撞上不支持 vision 的模型返回 400，前端去图重试一次
    （见 frontend/src/shared/services/writing-ai.ts 的 IMAGE_REJECT_STATUSES）。
    transcribe / synthesize 同样透传，但前端暂时只把错误展示出来，没有自动降级。

    5xx 仍归一为 502：上游内部故障对前端只有"网关那边挂了"这一种含义，
    透传 500/503 反而会让前端误以为是自己这一端的后端出错。
    """
    return upstream_status if 400 <= upstream_status < 500 else 502


def _base_url() -> str:
    raw = os.environ.get("AI_BASE_URL")
    if not raw:
        raise RuntimeError("AI_BASE_URL not configured")
    return raw.rstrip("/")


def _api_key() -> str:
    key = os.environ.get("AI_API_KEY")
    if not key:
        raise RuntimeError("AI_API_KEY not configured")
    return key


def _mime_to_filename(mime: str) -> str:
    """按音频 MIME 推断文件名后缀（OpenAI 兼容网关按后缀判断格式）"""
    m = (mime or "").lower()
    if "webm" in m:
        return "audio.webm"
    if "wav" in m:
        return "audio.wav"
    if "mp3" in m:
        return "audio.mp3"
    if "flac" in m:
        return "audio.flac"
    if "ogg" in m:
        return "audio.ogg"
    if "mp4" in m or "m4a" in m:
        return "audio.m4a"
    return "audio.webm"


# ──────────────────────────────────────────────────────────
# 上游调用统一封装（config 读取 / 连接复用 / 超时 / 错误转译）
# ──────────────────────────────────────────────────────────


class _ProxyError(Exception):
    """上游代理错误，携带 HTTP 状态码：config 缺失 → 500；上游连接失败 → 502。"""

    def __init__(self, message: str, status: int):
        super().__init__(message)
        self.message = message
        self.status = status


def _upstream_post(
    path: str,
    *,
    label: str = "",
    json_body: Any = None,
    form_data: Any = None,
    files: Any = None,
    stream: bool = False,
    json_content_type: bool = False,
) -> requests.Response:
    """统一上游 POST：复用 session 连接 + 注入鉴权头 + 统一超时与连接错误转译。

    config 缺失抛 `_ProxyError(500)`；连接级失败抛 `_ProxyError(502)`。
    调用方负责检查 `resp.ok` 与解析响应体（成功响应形态各端点不同）。
    `label`（如 "STT "）用于日志前缀与对外错误文案前缀。
    """
    try:
        base_url = _base_url()
        api_key = _api_key()
    except RuntimeError as e:
        raise _ProxyError(str(e), 500)

    headers = {"Authorization": f"Bearer {api_key}"}
    if json_content_type:
        headers["Content-Type"] = "application/json"

    try:
        return _session.post(
            f"{base_url}{path}",
            headers=headers,
            json=json_body,
            data=form_data,
            files=files,
            stream=stream,
            timeout=UPSTREAM_TIMEOUT,
        )
    except requests.RequestException as e:
        logger.error("%supstream request failed: %s", label, e)
        raise _ProxyError(f"{label}上游请求失败: {e}", 502)


def _upstream_error(resp: requests.Response, label: str = "") -> Response:
    """上游返回非 2xx → 统一错误报文（同时记 warning 日志），状态码规则见 _proxy_status。"""
    detail = resp.text[:300]
    logger.warning("%supstream %s: %s", label, resp.status_code, detail)
    return api_error(
        f"{label}上游返回 {resp.status_code}: {detail}", _proxy_status(resp.status_code)
    )


def _error_stream(message: str, status: int) -> Response:
    """
    把失败包装成单帧 SSE 错误流。

    状态码放进 payload 而不是 Response 的 HTTP status：前端 streamAI 一旦看到非 200
    就直接按状态码抛错、不再读 body，上游返回的具体原因就丢了。塞进帧里前端才能同时
    拿到 status（用于判断能否改内容重发）和上游原文（用于排障与提示）。
    """
    def gen():
        payload = json.dumps({"error": message, "status": status}, ensure_ascii=False)
        yield f"data: {payload}\n\n"
        yield "data: [DONE]\n\n"

    return Response(stream_with_context(gen()), mimetype="text/event-stream")


# ──────────────────────────────────────────────────────────
# /api/ai/chat — LLM 代理 (同步 + 流式)
# ──────────────────────────────────────────────────────────

@ai_bp.route("/chat", methods=["POST"])
def chat():
    data = request.get_json(silent=True) or {}

    # 白名单过滤
    body: dict[str, Any] = {k: v for k, v in data.items() if k in ALLOWED_CHAT_FIELDS}
    if "messages" not in body or not isinstance(body["messages"], list):
        return api_error("messages 字段必填且必须为数组", 400)

    # model 兜底
    model = body.get("model")
    if not isinstance(model, str) or not model.strip():
        default_model = os.environ.get("AI_DEFAULT_MODEL")
        if not default_model:
            return api_error("AI_DEFAULT_MODEL not configured", 500)
        body["model"] = default_model
    else:
        body["model"] = model.strip()

    if bool(body.get("stream")):
        return _stream_chat(body)

    try:
        resp = _upstream_post("/chat/completions", json_body=body, json_content_type=True)
    except _ProxyError as e:
        return api_error(e.message, e.status)

    if not resp.ok:
        return _upstream_error(resp)

    try:
        return api_success(resp.json())
    except ValueError:
        return api_error("上游响应不是合法 JSON", 502)


def _stream_chat(body: dict):
    """流式转发：上游 SSE 逐行透传，客户端断开时关闭上游。"""
    try:
        upstream = _upstream_post(
            "/chat/completions", json_body=body, json_content_type=True, stream=True
        )
    except _ProxyError as e:
        return _error_stream(e.message, e.status)

    if not upstream.ok:
        status = upstream.status_code
        detail = upstream.text[:300]
        upstream.close()
        logger.warning("AI chat stream upstream %s: %s", status, detail)
        return _error_stream(f"上游返回 {status}: {detail}", _proxy_status(status))

    def sse_gen():
        try:
            # 不能 decode_unicode：上游不带 charset 时 requests 按 ISO-8859-1 解码，中文全部乱码
            for raw_line in upstream.iter_lines():
                yield raw_line + b"\n\n" if raw_line else b"\n"
        except GeneratorExit:
            logger.info("AI chat stream client disconnected (user=%s)", g.user_id)
        finally:
            upstream.close()

    return Response(
        stream_with_context(sse_gen()),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


# ──────────────────────────────────────────────────────────
# /api/ai/transcribe — STT 代理 (OpenAI 兼容 /audio/transcriptions)
# ──────────────────────────────────────────────────────────

@ai_bp.route("/transcribe", methods=["POST"])
def transcribe():
    data = request.get_json(silent=True) or {}
    audio_b64 = data.get("audio_base64")
    mime_type = data.get("mime_type") or ""
    language_code = data.get("language_code") or "en"
    model = (data.get("model") or "").strip() or os.environ.get("AI_DEFAULT_STT_MODEL")
    if not model:
        return api_error("未指定 STT model 且 AI_DEFAULT_STT_MODEL 未配置", 500)

    if not audio_b64 or not isinstance(audio_b64, str):
        return api_error("audio_base64 必填", 400)

    try:
        audio_bytes = base64.b64decode(audio_b64, validate=True)
    except Exception:
        return api_error("audio_base64 非合法 base64", 400)

    filename = _mime_to_filename(mime_type)
    # OpenAI /audio/transcriptions 用 multipart/form-data
    files = {"file": (filename, io.BytesIO(audio_bytes), mime_type or "application/octet-stream")}
    form: dict[str, str] = {"model": model, "response_format": "json"}
    if language_code:
        form["language"] = language_code

    try:
        resp = _upstream_post("/audio/transcriptions", label="STT ", form_data=form, files=files)
    except _ProxyError as e:
        return api_error(e.message, e.status)

    if not resp.ok:
        return _upstream_error(resp, label="STT ")

    try:
        body = resp.json() or {}
    except ValueError:
        return api_error("STT 上游响应不是合法 JSON", 502)

    # OpenAI 兼容响应：{text: "..."}
    text = body.get("text") if isinstance(body, dict) else None
    if not isinstance(text, str):
        return api_error("STT 响应缺少 text 字段", 502)

    # confidence 在 OpenAI 协议里没有；保留字段形状给前端，置 1.0 占位
    return api_success({"text": text.strip(), "confidence": 1.0})


# ──────────────────────────────────────────────────────────
# /api/ai/synthesize — TTS 代理 (OpenAI 兼容 /audio/speech)
# ──────────────────────────────────────────────────────────

@ai_bp.route("/synthesize", methods=["POST"])
def synthesize():
    data = request.get_json(silent=True) or {}
    text_val = data.get("text")
    model = (data.get("model") or "").strip() or os.environ.get("AI_DEFAULT_TTS_MODEL")
    voice = (data.get("voice") or "").strip() or os.environ.get("AI_DEFAULT_TTS_VOICE", "alloy")
    response_format = data.get("response_format") or "mp3"

    if not text_val or not isinstance(text_val, str):
        return api_error("text 必填", 400)
    if not model:
        return api_error("未指定 TTS model 且 AI_DEFAULT_TTS_MODEL 未配置", 500)

    payload: dict[str, Any] = {
        "model": model,
        "input": text_val,
        "voice": voice,
        "response_format": response_format,
    }

    try:
        resp = _upstream_post(
            "/audio/speech", label="TTS ", json_body=payload, json_content_type=True
        )
    except _ProxyError as e:
        return api_error(e.message, e.status)

    if not resp.ok:
        return _upstream_error(resp, label="TTS ")

    # OpenAI /audio/speech 返回音频二进制（Content-Type: audio/mpeg 等）
    audio_bytes = resp.content
    if not audio_bytes:
        return api_error("TTS 上游返回空音频", 502)

    mime_map = {"mp3": "audio/mpeg", "wav": "audio/wav", "flac": "audio/flac", "opus": "audio/opus"}
    mime = mime_map.get(response_format, resp.headers.get("Content-Type", "audio/mpeg"))

    audio_b64 = base64.b64encode(audio_bytes).decode("ascii")
    return api_success({"audio_base64": audio_b64, "mime": mime})
