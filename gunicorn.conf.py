# -*- coding: utf-8 -*-
"""gunicorn 从工作目录（systemd 的 WorkingDirectory，即仓库根）自动加载本文件，启动参数见 deploy/vocabulary-backend.service"""
import signal
from threading import Thread


def post_worker_init(worker):
    """
    收到退出信号时立即停掉关系生成。

    worker 退出前会先等在途请求结束，而生成进度的 SSE 要到任务结束才会断开：只靠 atexit 的话两边
    互相等，直到 graceful_timeout（30 秒）后被强杀，最后一批结果也来不及落库。
    """
    from backend.services.generation_service import generation_service

    handle_exit = signal.getsignal(signal.SIGTERM)

    def on_sigterm(signum, frame):
        # 信号可能打断正持有锁的主线程，取锁的操作放到别的线程做
        Thread(target=generation_service.request_stop_all).start()
        handle_exit(signum, frame)

    signal.signal(signal.SIGTERM, on_sigterm)
