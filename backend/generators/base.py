# -*- coding: utf-8 -*-
"""
关系生成器基础模块 - 共享工具和类型定义

服务模式：通过 on_progress 回调报告进度，通过 stop_event 支持中断，
通过 on_save 回调增量保存结果（达到阈值自动刷入数据库）。
"""
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime
from typing import Callable, Dict, Iterable, List, Optional, Set, Tuple
from threading import Event
from abc import ABC, abstractmethod


@dataclass
class GenerationResult:
    """生成结果 — 关系和日志已通过 on_save 增量保存，此处只返回统计"""
    stats: Dict


class BaseGenerator(ABC):
    """关系生成器基类"""

    # 子类必须定义关系类型
    relation_type: str = ""
    # 缓冲区达到此阈值时自动 flush（默认值）
    DEFAULT_FLUSH_THRESHOLD = 200

    def __init__(
        self,
        on_progress: Optional[Callable[[int, int, int], None]] = None,
        stop_event: Optional[Event] = None,
        on_save: Optional[Callable[[List[Dict], List[Dict]], None]] = None,
        flush_threshold: int = DEFAULT_FLUSH_THRESHOLD,
    ):
        self.flush_threshold = flush_threshold
        self._on_progress = on_progress  # (processed, total, found)
        self._stop_event = stop_event
        self._on_save = on_save          # (relations, logs) → save to DB
        self._pending_relations: List[Dict] = []
        self._pending_logs: List[Dict] = []

    def _is_stopped(self) -> bool:
        return self._stop_event is not None and self._stop_event.is_set()

    def _report_progress(self, processed: int, total: int, found: int):
        if self._on_progress:
            self._on_progress(processed, total, found)

    @abstractmethod
    def generate(
        self,
        words: List[Dict],
        word_index: Dict[str, int],
        existing_relations: Set[Tuple[int, int, str]],
        processed_word_ids: Set[int]
    ) -> GenerationResult:
        """
        生成关系

        参数:
        - words: 单词列表 [{'id': int, 'word': str, 'definition': str}, ...]
        - word_index: 单词索引 {word_lower: word_id}
        - existing_relations: 已存在的关系 {(word_id, related_id, type), ...}
        - processed_word_ids: 已处理的单词ID集合

        返回:
        - GenerationResult: 统计信息；关系和日志已通过 on_save 增量保存
        """
        pass

    def _generate_pairs(
        self,
        words: List[Dict],
        existing_relations: Set[Tuple[int, int, str]],
        processed_word_ids: Set[int],
        candidates: Callable[[Dict], Iterable[int]],
        score: Callable[[Dict, Dict], Tuple[bool, float]],
    ) -> GenerationResult:
        """
        逐词配对并增量保存。

        - candidates(word): 可能与 word 相关的词 ID。必须对称：a 的候选里有 b，b 的候选里就有 a
        - score(lo, hi): 判定一对词是否相关，返回 (是否相关, 置信度)

        分批增量的结果必须与一次全量相同，由两点保证：
        - 候选取自全量词表。旧词已记入 log、不会再轮到它，新×旧只能从新词这一侧发现
        - 总是把 id 小的词放在前面打分。有的判定不对称（SequenceMatcher.ratio 与参数顺序有关），
          顺序固定后，结果才与两个词分属哪一批无关
        """
        unprocessed = [w for w in words if w['id'] not in processed_word_ids]
        if not unprocessed:
            return GenerationResult(stats={'skipped': True})

        words_by_id = {w['id']: w for w in words}
        unprocessed_ids = {w['id'] for w in unprocessed}
        total_found = 0

        for i, word in enumerate(unprocessed):
            if self._is_stopped():
                break

            word_id = word['id']
            found_count = 0

            for other_id in sorted(candidates(word)):
                # 自身，或两个都是新词且已在 id 较小的那一侧比过
                if other_id == word_id or (other_id < word_id and other_id in unprocessed_ids):
                    continue

                lo, hi = sorted((word_id, other_id))
                related, confidence = score(words_by_id[lo], words_by_id[hi])
                if related and self._add_relation(lo, hi, confidence, existing_relations):
                    found_count += 1

            total_found += found_count
            self._add_log(word_id, found_count)
            self._flush()
            self._report_progress(i + 1, len(unprocessed), total_found)

        return self._finalize({
            'total_found': total_found,
            'processed_count': len(unprocessed),
        })

    def _generate_from_edges(
        self,
        words: List[Dict],
        existing_relations: Set[Tuple[int, int, str]],
        processed_word_ids: Set[int],
        edges: Dict[Tuple[int, int], float],
    ) -> GenerationResult:
        """
        关系已全部算出时的配对入口。edges: {(小 id, 大 id): 置信度}

        供单向查找的来源使用：WordNet 里 running 能查到 run、反过来查不到，只从新词一侧查会漏掉
        「旧词指向新词」的关系，因此须先对全量词表求出所有边。
        """
        neighbours: Dict[int, Set[int]] = defaultdict(set)
        for a, b in edges:
            neighbours[a].add(b)
            neighbours[b].add(a)

        return self._generate_pairs(
            words, existing_relations, processed_word_ids,
            candidates=lambda w: neighbours.get(w['id'], ()),
            score=lambda lo, hi: (True, edges[(lo['id'], hi['id'])]),
        )

    def _is_relation_exists(
        self,
        word_id: int,
        related_id: int,
        existing_relations: Set[Tuple[int, int, str]]
    ) -> bool:
        """检查关系是否已存在（双向检查）"""
        return (
            (word_id, related_id, self.relation_type) in existing_relations or
            (related_id, word_id, self.relation_type) in existing_relations
        )

    def _add_relation(
        self,
        word_id: int,
        related_id: int,
        confidence: float,
        existing_relations: Set[Tuple[int, int, str]]
    ) -> bool:
        """
        添加双向关系到缓冲区（如果不存在）

        返回: True 如果添加成功，False 如果已存在
        """
        if self._is_relation_exists(word_id, related_id, existing_relations):
            return False

        # 添加双向关系到缓冲区
        self._pending_relations.append({
            'word_id': word_id,
            'related_word_id': related_id,
            'relation_type': self.relation_type,
            'confidence': round(confidence, 2)
        })
        self._pending_relations.append({
            'word_id': related_id,
            'related_word_id': word_id,
            'relation_type': self.relation_type,
            'confidence': round(confidence, 2)
        })

        # 标记为已存在
        existing_relations.add((word_id, related_id, self.relation_type))
        existing_relations.add((related_id, word_id, self.relation_type))

        return True

    def _add_log(self, word_id: int, found_count: int):
        """添加处理日志到缓冲区"""
        self._pending_logs.append({
            'word_id': word_id,
            'relation_type': self.relation_type,
            'processed_at': datetime.utcnow().isoformat(),
            'found_count': found_count
        })

    def _flush(self, force: bool = False):
        """将缓冲区数据刷入数据库（达到阈值或 force=True 时执行）"""
        if not self._on_save:
            return
        if force or len(self._pending_relations) >= self.flush_threshold:
            if self._pending_relations or self._pending_logs:
                self._on_save(self._pending_relations, self._pending_logs)
                self._pending_relations = []
                self._pending_logs = []

    def _finalize(self, stats: Dict) -> GenerationResult:
        """刷入剩余缓冲区并返回生成结果"""
        self._flush(force=True)
        return GenerationResult(stats=stats)
