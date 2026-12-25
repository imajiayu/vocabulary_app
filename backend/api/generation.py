# -*- coding: utf-8 -*-
"""
关系生成 API

提供生成/停止/进度查询端点。
"""
import json
import time
import logging

from flask import Blueprint, Response, g, request, stream_with_context

from backend.services.generation_service import ACTIVE_STATUSES, generation_service
from backend.utils.response import api_success, api_error

logger = logging.getLogger(__name__)

generation_bp = Blueprint("generation", __name__, url_prefix="/api/relations")


@generation_bp.route("/generate", methods=["POST"])
def start_generation():
    """启动关系生成"""
    data = request.get_json(silent=True) or {}
    relation_type = data.get("relation_type")

    if not relation_type:
        return api_error("relation_type is required")

    try:
        started = generation_service.start(relation_type, g.user_id)
    except ValueError as e:
        return api_error(str(e))

    if not started:
        return api_error(f"{relation_type} is already running", 409)

    return api_success({"message": "Generation started"})


@generation_bp.route("/generate/stop", methods=["POST"])
def stop_generation():
    """停止关系生成"""
    data = request.get_json(silent=True) or {}
    relation_type = data.get("relation_type")

    if not relation_type:
        return api_error("relation_type is required")

    stopped = generation_service.stop(relation_type, g.user_id)

    if not stopped:
        return api_error(f"{relation_type} is not running")

    return api_success({"message": "Stop requested"})


@generation_bp.route("/generate/status", methods=["GET"])
def get_status():
    """获取当前用户所有生成任务的状态（非 SSE）"""
    return api_success(generation_service.get_status_for_user(g.user_id))


@generation_bp.route("/generate/progress", methods=["GET"])
def stream_progress():
    """SSE 端点，实时推送当前用户的生成进度"""
    # 在请求上下文中捕获 user_id，生成器函数中使用
    user_id = g.user_id

    def event_stream():
        MAX_IDLE_SECONDS = 300  # 5 分钟无变化则断开
        HEARTBEAT_INTERVAL = 15  # 每 15 秒心跳，用于检测客户端断连
        prev_status = {}
        last_change = time.monotonic()
        last_heartbeat = time.monotonic()

        try:
            while True:
                current = generation_service.get_status_for_user(user_id)

                # 推送有变化的任务状态
                changed = {}
                for rt, status in current.items():
                    if status != prev_status.get(rt):
                        changed[rt] = status

                if changed:
                    last_change = time.monotonic()

                    # 检查终态事件
                    for rt, status in changed.items():
                        s = status["status"]
                        if s in ("completed", "stopped", "error"):
                            event_type = s if s != "error" else "error"
                            yield f"event: {event_type}\ndata: {json.dumps({'relation_type': rt, **status})}\n\n"

                    # 汇总进度事件
                    active = {
                        rt: st for rt, st in current.items() if st["status"] in ACTIVE_STATUSES
                    }
                    if active:
                        yield f"event: progress\ndata: {json.dumps(active)}\n\n"
                prev_status = current

                now = time.monotonic()

                # 心跳：SSE 注释格式，客户端忽略，但触发 TCP 写入以检测断连
                if now - last_heartbeat >= HEARTBEAT_INTERVAL:
                    yield ":heartbeat\n\n"
                    last_heartbeat = now

                # 超时断开
                if now - last_change >= MAX_IDLE_SECONDS:
                    yield f"event: done\ndata: {json.dumps({'message': 'idle timeout'})}\n\n"
                    break

                # 用已获取的 current 快照判断是否还有活跃任务
                if not any(s["status"] in ACTIVE_STATUSES for s in current.values()):
                    yield f"event: done\ndata: {json.dumps({'message': 'no active tasks'})}\n\n"
                    break

                time.sleep(0.5)

        except GeneratorExit:
            logger.info(f"SSE client disconnected (user={user_id})")

    return Response(
        stream_with_context(event_stream()),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
