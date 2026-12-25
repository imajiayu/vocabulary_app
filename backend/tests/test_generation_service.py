# -*- coding: utf-8 -*-
"""
生成任务的调度、停止、关闭与落库。

数据库用 SQLite 替身（开外键约束）：落库语句是两边通用的标准 upsert，能真实触发唯一 / 外键冲突。
"""
import os
import runpy
import signal
import subprocess
import sys
import textwrap
import threading
import time
from contextlib import contextmanager
from pathlib import Path

import pytest
from flask import Flask, g
from sqlalchemy import create_engine, event, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import NullPool

from backend.generators.base import BaseGenerator
from backend.services import generation_service as service_module
from backend.services.generation_service import GENERATOR_MAP, GenerationService
from backend.tests.test_generators import make_words

ROOT = Path(__file__).resolve().parents[2]
USER = "11111111-1111-1111-1111-111111111111"

SCHEMA = [
    "CREATE TABLE words (id INTEGER PRIMARY KEY, user_id TEXT, word TEXT, definition TEXT)",
    """CREATE TABLE words_relations (
        id INTEGER PRIMARY KEY, user_id TEXT, relation_type TEXT, confidence REAL,
        word_id INTEGER REFERENCES words(id), related_word_id INTEGER REFERENCES words(id),
        UNIQUE (word_id, related_word_id, relation_type))""",
    """CREATE TABLE relation_generation_log (
        id INTEGER PRIMARY KEY, user_id TEXT, word_id INTEGER REFERENCES words(id),
        relation_type TEXT, processed_at TEXT, found_count INTEGER,
        UNIQUE (word_id, relation_type))""",
]


@pytest.fixture
def db(tmp_path, monkeypatch):
    """替换 get_session，返回一个直接执行 SQL 的函数"""
    engine = create_engine(f"sqlite:///{tmp_path}/test.db", poolclass=NullPool)
    event.listen(engine, "connect", lambda conn, _: conn.execute("PRAGMA foreign_keys = ON"))
    factory = sessionmaker(bind=engine)

    @contextmanager
    def get_session():
        session = factory()
        try:
            yield session
        finally:
            session.close()

    def execute(sql, params=None):
        with engine.begin() as conn:
            result = conn.execute(text(sql), params or {})
            return result.fetchall() if result.returns_rows else None

    for statement in SCHEMA:
        execute(statement)
    execute(
        "INSERT INTO words (id, user_id, word) VALUES (:id, :user_id, :word)",
        [{"id": w["id"], "user_id": USER, "word": w["word"]} for w in make_words(0)],
    )
    monkeypatch.setattr(service_module, "get_session", get_session)
    return execute


def wait_until(predicate, timeout=10.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError("等待超时")


def status_of(service, relation_type):
    return service.get_status_for_user(USER)[relation_type]["status"]


class GatedGenerator(BaseGenerator):
    """卡在 gate 上的假生成器：记录同时在跑的数量"""
    relation_type = "synonym"
    gate: threading.Event
    running = 0
    max_running = 0
    runs = 0

    def generate(self, words, word_index, existing_relations, processed_word_ids):
        cls = GatedGenerator
        cls.runs += 1
        cls.running += 1
        cls.max_running = max(cls.max_running, cls.running)
        while not cls.gate.is_set() and not self._is_stopped():
            time.sleep(0.01)
        cls.running -= 1
        return self._finalize({"total_found": 0})


@pytest.fixture
def gated(monkeypatch):
    GatedGenerator.gate = threading.Event()
    GatedGenerator.running = GatedGenerator.max_running = GatedGenerator.runs = 0
    for relation_type in GENERATOR_MAP:
        monkeypatch.setitem(GENERATOR_MAP, relation_type, GatedGenerator)
    return GatedGenerator


@pytest.fixture
def service():
    service = GenerationService()
    yield service
    # 生成锁是进程级的，残留的任务会占着它影响后面的用例
    service.shutdown()
    assert service.active_task_count() == 0


class TestScheduling:
    def test_only_one_task_generates_at_a_time(self, db, service, gated):
        for relation_type in GENERATOR_MAP:
            assert service.start(relation_type, USER)

        wait_until(lambda: gated.runs == 1)
        statuses = [s["status"] for s in service.get_status_for_user(USER).values()]
        assert sorted(statuses) == ["queued"] * 4 + ["running"]
        assert service.active_task_count() == 5

        gated.gate.set()
        wait_until(lambda: service.active_task_count() == 0)
        assert gated.runs == 5
        assert gated.max_running == 1

    def test_queued_task_cannot_be_started_twice(self, db, service, gated):
        service.start("synonym", USER)
        wait_until(lambda: status_of(service, "synonym") == "running")
        assert service.start("antonym", USER)
        assert not service.start("antonym", USER)

    def test_queued_task_can_be_stopped_without_running(self, db, service, gated):
        service.start("synonym", USER)
        wait_until(lambda: status_of(service, "synonym") == "running")
        service.start("antonym", USER)

        assert service.stop("antonym", USER)
        wait_until(lambda: status_of(service, "antonym") == "stopped", timeout=3)
        assert status_of(service, "synonym") == "running"
        assert gated.runs == 1

    def test_all_types_together_equal_running_one_by_one(self, db, service):
        """WordNet 读取器不是线程安全的：并发生成时会随机报错或读错数据"""
        def relations():
            return set(db(
                "SELECT word_id, related_word_id, relation_type FROM words_relations "
                "WHERE relation_type != 'topic'"
            ))

        for relation_type in GENERATOR_MAP:
            service.start(relation_type, USER)
            wait_until(lambda: service.active_task_count() == 0, timeout=60)
        expected = relations()
        assert expected

        db("DELETE FROM words_relations")
        db("DELETE FROM relation_generation_log")
        for relation_type in GENERATOR_MAP:
            service.start(relation_type, USER)
        wait_until(lambda: service.active_task_count() == 0, timeout=60)

        statuses = {rt: s["status"] for rt, s in service.get_status_for_user(USER).items()}
        assert statuses == {rt: "completed" for rt in GENERATOR_MAP}
        assert relations() == expected


class TestSaving:
    def test_word_deleted_during_generation_only_drops_its_own_relations(self, db, service, monkeypatch):
        """on_save 时某个词已被用户删除：外键冲突不能连累同批的其他关系"""
        words = {w["word"]: w["id"] for w in make_words(0)}
        load_data = GenerationService._load_data

        def load_then_delete(self, relation_type, user_id):
            loaded = load_data(self, relation_type, user_id)
            db("DELETE FROM words WHERE word = 'desert'")
            return loaded

        monkeypatch.setattr(GenerationService, "_load_data", load_then_delete)
        service.start("confused", USER)
        wait_until(lambda: service.active_task_count() == 0)

        task = service.get_status_for_user(USER)["confused"]
        assert (task["status"], task["save_errors"]) == ("completed", 0)

        related = {r[0] for r in db("SELECT word_id FROM words_relations")}
        assert words["angel"] in related and words["desert"] not in related
        assert task["saved"] == len(db("SELECT 1 FROM words_relations")) // 2
        logged = {r[0] for r in db("SELECT word_id FROM relation_generation_log")}
        assert logged == set(words.values()) - {words["desert"]}

    def test_transient_failure_is_retried(self, db, service, monkeypatch):
        save_batch = GenerationService._save_batch
        failures = [OperationalError("insert", {}, Exception("connection reset"))]

        def flaky(self, *args):
            if failures:
                raise failures.pop()
            return save_batch(self, *args)

        monkeypatch.setattr(GenerationService, "_save_batch", flaky)
        service.start("confused", USER)
        wait_until(lambda: service.active_task_count() == 0)

        task = service.get_status_for_user(USER)["confused"]
        assert task["save_errors"] == 0
        assert task["saved"] == task["found"] > 0


def test_interpreter_exit_stops_task_and_saves_last_batch():
    """进程退出时须先发停止信号、等最后一批落库，而不是干等任务自然跑完"""
    script = textwrap.dedent("""
        import os, sys, time
        os.environ["DATABASE_URL"] = "postgresql://test:test@127.0.0.1:1/test"
        from backend.generators.base import BaseGenerator
        from backend.services import generation_service as m

        class Slow(BaseGenerator):
            relation_type = "synonym"
            def generate(self, *args):
                self._add_log(1, 0)
                print("started", flush=True)
                for _ in range(200):
                    if self._is_stopped():
                        break
                    time.sleep(0.05)
                return self._finalize({})

        m.GENERATOR_MAP["synonym"] = Slow
        m.GenerationService._load_data = lambda *a: ([], {}, set(), set())
        m.GenerationService._save_batch = lambda self, r, logs, u: print("saved", len(logs), flush=True)
        m.generation_service.start("synonym", "u")
        time.sleep(0.3)
        sys.exit(0)
    """)
    started = time.monotonic()
    result = subprocess.run(
        [sys.executable, "-c", script], capture_output=True, text=True, timeout=60,
        cwd=ROOT,
    )
    assert result.stdout.split("\n")[:2] == ["started", "saved 1"], result.stderr
    assert time.monotonic() - started < 8, "任务跑满了 10 秒，说明停止信号没有送达"


class TestProgressStream:
    @pytest.fixture
    def stream(self, monkeypatch):
        """把 get_status_for_user 换成预设的状态序列，返回完整 SSE 文本"""
        from backend.api import generation

        def read(*snapshots):
            remaining = [
                {rt: {"status": "idle"} for rt in GENERATOR_MAP} | snapshot for snapshot in snapshots
            ]
            monkeypatch.setattr(
                generation.generation_service, "get_status_for_user",
                lambda user_id: remaining.pop(0) if len(remaining) > 1 else remaining[0],
            )
            monkeypatch.setattr(generation.time, "sleep", lambda seconds: None)
            app = Flask(__name__)
            app.before_request(lambda: setattr(g, "user_id", USER))
            app.register_blueprint(generation.generation_bp)
            return app.test_client().get("/api/relations/generate/progress").get_data(as_text=True)

        return read

    def test_queued_task_is_reported_and_keeps_stream_open(self, stream):
        body = stream(
            {"synonym": {"status": "queued"}},
            {"synonym": {"status": "running"}},
            {"synonym": {"status": "completed"}},
        )
        events = [line[len("event: "):] for line in body.splitlines() if line.startswith("event: ")]
        assert events == ["progress", "progress", "completed", "done"]
        assert '"status": "queued"' in body


def test_gunicorn_worker_stops_generation_on_sigterm(monkeypatch):
    """SSE 连着时 worker 不会走到 atexit，停止信号必须在收到 SIGTERM 时就发出"""
    config = runpy.run_path(str(ROOT / "gunicorn.conf.py"))
    stopped = threading.Event()
    exits = []
    monkeypatch.setattr(service_module.generation_service, "request_stop_all", stopped.set)

    original = signal.signal(signal.SIGTERM, lambda signum, frame: exits.append(signum))
    try:
        config["post_worker_init"](None)
        os.kill(os.getpid(), signal.SIGTERM)
        assert stopped.wait(timeout=2)
        assert exits == [signal.SIGTERM], "gunicorn 自己的退出处理必须照常执行"
    finally:
        signal.signal(signal.SIGTERM, original)
