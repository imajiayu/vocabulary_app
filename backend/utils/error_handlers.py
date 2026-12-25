# -*- coding: utf-8 -*-
"""全局错误处理器：所有异常统一成 api_error 的 envelope。"""
import logging

from sqlalchemy.exc import SQLAlchemyError
from werkzeug.exceptions import HTTPException

from backend.utils.response import api_error

logger = logging.getLogger(__name__)

# 面向用户的文案；未列出的 HTTP 错误用 werkzeug 的默认描述
_HTTP_MESSAGES = {
    404: "资源不存在",
    405: "请求方法不允许",
    413: "请求体过大",
    500: "服务器内部错误",
}


def register_error_handlers(app):
    """注册全局错误处理器"""

    # 必须单独注册 HTTPException：只有兜底的 Exception 处理器时，413 / 405 等
    # 本该是 4xx 的错误会被它接住、统一变成 500，前端无从区分"请求有问题"与"服务器挂了"。
    @app.errorhandler(HTTPException)
    def handle_http_error(error):
        code = error.code or 500
        return api_error(_HTTP_MESSAGES.get(code) or error.description or error.name, code)

    @app.errorhandler(SQLAlchemyError)
    def handle_db_error(error):
        logger.error("Database error: %s", error, exc_info=True)
        return api_error("数据库操作失败", 500)

    @app.errorhandler(Exception)
    def handle_unexpected_error(error):
        logger.exception("Unexpected error: %s", error)
        return api_error("服务器内部错误", 500)
