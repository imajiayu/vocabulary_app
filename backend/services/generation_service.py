# -*- coding: utf-8 -*-
"""
关系生成任务管理服务

管理生成器的线程生命周期、进度追踪和数据库读写。
"""
import atexit
import logging
import time
from dataclasses import dataclass, field
from threading import Event, Lock, Thread
from typing import Dict, List, Optional, Set, Tuple

from sqlalchemy import bindparam, text
from sqlalchemy.exc import IntegrityError

from backend.extensions import get_session
from backend.generators import (
    AntonymGenerator,
    ConfusedGenerator,
    RootGenerator,
    SynonymGenerator,
    TopicGenerator,
)

logger = logging.getLogger(__name__)

GENERATOR_MAP = {
    "synonym": SynonymGenerator,
    "antonym": AntonymGenerator,
    "root": RootGenerator,
    "confused": ConfusedGenerator,
    "topic": TopicGenerator,
}

# 尚未结束的状态。queued = 已受理，在等前一个任务让出 _generation_lock
ACTIVE_STATUSES = frozenset({"queued", "running"})

# 同一时刻只允许一个任务在生成。NLTK 的 WordNet 读取器是进程级单例且不是线程安全的：首次加载时
# 并发改写自身的 __class__，查询时对共享文件句柄先 seek 再 read，并发会随机抛错甚至静默读错。
# 生成受 GIL 限制，串行并不更慢。
_generation_lock = Lock()

SAVE_ATTEMPTS = 3
SHUTDOWN_TIMEOUT = 10


@dataclass
class GenerationTask:
    """单个生成任务的状态（线程安全）"""
    user_id: str
    relation_type: str
    thread: Optional[Thread] = None
    stop_event: Event = field(default_factory=Event)
    _lock: Lock = field(default_factory=Lock)
    status: str = "queued"      # queued | running | completed | stopped | error
    processed: int = 0
    total: int = 0
    found: int = 0
    saved: int = 0              # 已成功写入数据库的关系对数
    skipped: int = 0            # 因已生成过该类型关系而跳过的单词数
    save_errors: int = 0        # 保存失败的批次数
    error: Optional[str] = None

    def set_status(self, status: str, error: Optional[str] = None):
        with self._lock:
            self.status = status
            self.error = error

    def is_active(self) -> bool:
        with self._lock:
            return self.status in ACTIVE_STATUSES

    def update_progress(self, processed: int, total: int, found: int):
        """线程安全地更新进度"""
        with self._lock:
            self.processed = processed
            self.total = total
            self.found = found

    def add_saved(self, count: int):
        """线程安全地累加已保存数"""
        with self._lock:
            self.saved += count

    def add_save_error(self):
        """线程安全地累加保存失败计数"""
        with self._lock:
            self.save_errors += 1

    def snapshot(self) -> dict:
        """线程安全地获取状态快照"""
        with self._lock:
            return {
                "status": self.status,
                "processed": self.processed,
                "total": self.total,
                "found": self.found,
                "saved": self.saved,
                "skipped": self.skipped,
                "save_errors": self.save_errors,
                "error": self.error,
            }


class GenerationService:
    """生成任务管理器（单例，支持多用户）"""

    def __init__(self):
        # key: (user_id, relation_type) 元组，支持多用户同时生成
        self._tasks: Dict[Tuple[str, str], GenerationTask] = {}
        self._lock = Lock()

    def start(self, relation_type: str, user_id: str) -> bool:
        """启动生成任务。返回 True 表示成功启动，False 表示已在运行。"""
        if relation_type not in GENERATOR_MAP:
            raise ValueError(f"Unknown relation type: {relation_type}")

        task_key = (user_id, relation_type)

        with self._lock:
            task = self._tasks.get(task_key)
            if task and task.is_active():
                return False

            new_task = GenerationTask(
                user_id=user_id,
                relation_type=relation_type,
            )
            # 必须是守护线程：解释器退出时会先等所有非守护线程（线程池同理）自然结束，之后才轮到
            # atexit 回调，shutdown 的停止信号就永远发不出去
            new_task.thread = Thread(
                target=self._run_generation, args=(new_task,),
                name=f"gen-{relation_type}", daemon=True,
            )
            self._tasks[task_key] = new_task
            new_task.thread.start()
            return True

    def stop(self, relation_type: str, user_id: str) -> bool:
        """请求停止生成任务。返回 True 表示已发送停止信号。"""
        task_key = (user_id, relation_type)
        with self._lock:
            task = self._tasks.get(task_key)
            if not task or not task.is_active():
                return False
            task.stop_event.set()
            return True

    def get_status_for_user(self, user_id: str) -> Dict[str, dict]:
        """获取指定用户的所有任务状态"""
        with self._lock:
            tasks_snapshot = {
                rt: self._tasks.get((user_id, rt))
                for rt in GENERATOR_MAP
            }
        result = {}
        for rt, task in tasks_snapshot.items():
            result[rt] = task.snapshot() if task else {"status": "idle"}
        return result

    def active_task_count(self) -> int:
        """返回所有用户中尚未结束的任务数"""
        return len(self._active_tasks())

    def request_stop_all(self) -> List[GenerationTask]:
        """向所有未结束的任务发停止信号（不等待），返回这些任务"""
        active = self._active_tasks()
        for task in active:
            task.stop_event.set()
        return active

    def shutdown(self):
        """优雅关闭：停止所有任务，等最后一批结果落库"""
        active = self.request_stop_all()
        if not active:
            return

        logger.info(f"Shutting down {len(active)} active generation tasks...")
        deadline = time.monotonic() + SHUTDOWN_TIMEOUT
        for task in active:
            task.thread.join(timeout=max(0, deadline - time.monotonic()))
            if task.thread.is_alive():
                logger.warning(
                    f"Generation thread for {task.relation_type} (user={task.user_id}) "
                    f"did not stop within {SHUTDOWN_TIMEOUT}s"
                )
        logger.info("Generation service shutdown complete")

    # ═══════════════════════════════════════════════════════════════════════
    # 内部方法
    # ═══════════════════════════════════════════════════════════════════════

    def _active_tasks(self) -> List[GenerationTask]:
        with self._lock:
            return [t for t in self._tasks.values() if t.is_active()]

    def _run_generation(self, task: GenerationTask):
        """线程目标函数：排队等到独占权后执行生成"""
        while not _generation_lock.acquire(timeout=0.5):
            if task.stop_event.is_set():
                task.set_status("stopped")
                return
        try:
            task.set_status("running")
            self._generate(task)
        finally:
            _generation_lock.release()

    def _generate(self, task: GenerationTask):
        """执行完整的生成流程"""
        relation_type = task.relation_type
        user_id = task.user_id
        stop_event = task.stop_event

        try:
            # 1. 读取数据库
            words, word_index, existing_relations, processed_ids = self._load_data(
                relation_type, user_id
            )

            # 计算跳过数（已在 log 中的单词，取交集防止残留数据）
            word_ids = {w['id'] for w in words}
            with task._lock:
                task.skipped = len(processed_ids & word_ids)
                task.total = len(words) - task.skipped

            # 2. 创建回调（使用线程安全方法）
            def on_progress(processed: int, total: int, found: int):
                task.update_progress(processed, total, found)

            def on_save(relations: List[Dict], logs: List[Dict]):
                self._save_with_retry(task, relations, logs)

            # 3. 创建生成器
            generator_cls = GENERATOR_MAP[relation_type]
            generator = generator_cls(
                on_progress=on_progress,
                stop_event=stop_event,
                on_save=on_save,
            )

            # 4. 执行生成（结果通过 on_save 增量保存）
            result = generator.generate(words, word_index, existing_relations, processed_ids)

            # 5. 更新最终状态
            with task._lock:
                task.found = result.stats.get("total_found", 0)
                task.status = "stopped" if stop_event.is_set() else "completed"

        except Exception as e:
            logger.exception(f"Generation failed for {relation_type}: {e}")
            task.set_status("error", str(e))

    def _load_data(
        self, relation_type: str, user_id: str
    ) -> Tuple[List[Dict], Dict[str, int], Set[Tuple[int, int, str]], Set[int]]:
        """从数据库加载生成所需的全部数据"""
        with get_session() as session:
            # 加载用户的所有单词
            rows = session.execute(
                text("SELECT id, word, definition FROM words WHERE user_id = :uid ORDER BY id"),
                {"uid": user_id},
            ).fetchall()

            words = [{"id": r[0], "word": r[1], "definition": r[2] or ""} for r in rows]
            word_index = {w["word"].lower(): w["id"] for w in words}

            # 加载已有关系
            rel_rows = session.execute(
                text(
                    "SELECT word_id, related_word_id, relation_type "
                    "FROM words_relations WHERE user_id = :uid"
                ),
                {"uid": user_id},
            ).fetchall()

            existing_relations: Set[Tuple[int, int, str]] = {
                (r[0], r[1], r[2]) for r in rel_rows
            }

            # 加载已处理的单词 ID（仅当前关系类型）
            log_rows = session.execute(
                text(
                    "SELECT word_id FROM relation_generation_log "
                    "WHERE user_id = :uid AND relation_type = :rt"
                ),
                {"uid": user_id, "rt": relation_type},
            ).fetchall()

            processed_ids: Set[int] = {r[0] for r in log_rows}

        return words, word_index, existing_relations, processed_ids

    def _save_with_retry(self, task: GenerationTask, relations: List[Dict], logs: List[Dict]):
        """落库一批结果，失败重试；最终仍失败则计入 save_errors（日志同批回滚，重新生成即可补上）"""
        words_deleted = False
        for attempt in range(1, SAVE_ATTEMPTS + 1):
            try:
                if words_deleted:
                    relations, logs = self._drop_deleted_words(relations, logs)
                self._save_batch(relations, logs, task.user_id)
                task.add_saved(len(relations) // 2)
                return
            except IntegrityError as e:
                # 词表在任务开始时一次性读入，其间被用户删除的词会触发外键冲突，原样重试必然再失败
                words_deleted = True
                logger.warning(f"Save batch hit a deleted word (attempt {attempt}): {e.orig}")
            except Exception as e:
                logger.warning(f"Save batch failed (attempt {attempt}/{SAVE_ATTEMPTS}): {e}")
                if attempt < SAVE_ATTEMPTS:
                    # 收到停止信号时不再等待，立即做下一次尝试
                    task.stop_event.wait(2 ** (attempt - 1))

        logger.error(f"Save batch gave up, dropping {len(relations)} relations")
        task.add_save_error()

    def _drop_deleted_words(
        self, relations: List[Dict], logs: List[Dict]
    ) -> Tuple[List[Dict], List[Dict]]:
        """剔除涉及已删除单词的关系与日志"""
        word_ids = {r["word_id"] for r in relations} | {entry["word_id"] for entry in logs}
        with get_session() as session:
            rows = session.execute(
                text("SELECT id FROM words WHERE id IN :ids")
                .bindparams(bindparam("ids", expanding=True)),
                {"ids": list(word_ids)},
            )
            alive = {row[0] for row in rows}
        return (
            [r for r in relations if r["word_id"] in alive and r["related_word_id"] in alive],
            [entry for entry in logs if entry["word_id"] in alive],
        )

    def _save_batch(self, relations: List[Dict], logs: List[Dict], user_id: str):
        """增量保存一批关系和日志到数据库（独立事务）"""
        BATCH_SIZE = 500

        with get_session() as session:
            try:
                # 批量插入关系
                if relations:
                    for offset in range(0, len(relations), BATCH_SIZE):
                        batch = relations[offset:offset + BATCH_SIZE]
                        values_parts = []
                        params: dict = {}
                        for i, rel in enumerate(batch):
                            values_parts.append(
                                f"(:u{i}, :w{i}, :r{i}, :t{i}, :c{i})"
                            )
                            params[f"u{i}"] = user_id
                            params[f"w{i}"] = rel["word_id"]
                            params[f"r{i}"] = rel["related_word_id"]
                            params[f"t{i}"] = rel["relation_type"]
                            params[f"c{i}"] = rel["confidence"]

                        session.execute(
                            text(
                                "INSERT INTO words_relations "
                                "(user_id, word_id, related_word_id, relation_type, confidence) "
                                f"VALUES {', '.join(values_parts)} "
                                "ON CONFLICT (word_id, related_word_id, relation_type) DO NOTHING"
                            ),
                            params,
                        )

                # 批量 upsert 生成日志
                if logs:
                    for offset in range(0, len(logs), BATCH_SIZE):
                        batch = logs[offset:offset + BATCH_SIZE]
                        values_parts = []
                        params = {}
                        for i, log_entry in enumerate(batch):
                            values_parts.append(
                                f"(:u{i}, :w{i}, :t{i}, :p{i}, :f{i})"
                            )
                            params[f"u{i}"] = user_id
                            params[f"w{i}"] = log_entry["word_id"]
                            params[f"t{i}"] = log_entry["relation_type"]
                            params[f"p{i}"] = log_entry["processed_at"]
                            params[f"f{i}"] = log_entry["found_count"]

                        session.execute(
                            text(
                                "INSERT INTO relation_generation_log "
                                "(user_id, word_id, relation_type, processed_at, found_count) "
                                f"VALUES {', '.join(values_parts)} "
                                "ON CONFLICT (word_id, relation_type) "
                                "DO UPDATE SET processed_at = EXCLUDED.processed_at, "
                                "found_count = EXCLUDED.found_count"
                            ),
                            params,
                        )

                session.commit()
                logger.info(
                    f"Batch saved: {len(relations)} relations, {len(logs)} logs"
                )

            except Exception:
                session.rollback()
                raise


# 单例
generation_service = GenerationService()

# 注册优雅关闭
atexit.register(generation_service.shutdown)
