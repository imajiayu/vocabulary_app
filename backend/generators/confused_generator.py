# -*- coding: utf-8 -*-
"""
易混淆词关系生成器

识别形似义不同的词对（如 angel/angle, affect/effect）。
"""
from collections import defaultdict
from difflib import SequenceMatcher
from typing import Callable, Dict, Optional, Set, Tuple, List
from threading import Event

from .base import BaseGenerator, GenerationResult
from .data import confused_pairs
from .wordnet_utils import get_synsets, NLTK_AVAILABLE


def levenshtein_distance(s1: str, s2: str) -> int:
    """计算编辑距离（Levenshtein距离）"""
    if len(s1) < len(s2):
        return levenshtein_distance(s2, s1)

    if len(s2) == 0:
        return len(s1)

    previous_row = range(len(s2) + 1)
    for i, c1 in enumerate(s1):
        current_row = [i + 1]
        for j, c2 in enumerate(s2):
            insertions = previous_row[j + 1] + 1
            deletions = current_row[j] + 1
            substitutions = previous_row[j] + (c1 != c2)
            current_row.append(min(insertions, deletions, substitutions))
        previous_row = current_row

    return previous_row[-1]


def _deletion_variants(word: str) -> Set[str]:
    """
    删去至多 2 个字符能得到的所有串（含自身）。

    编辑距离 <= 2 的两个词必有公共变体，据此建倒排索引即可直接取到候选，不必两两计算编辑距离。
    """
    once = {word[:i] + word[i + 1:] for i in range(len(word))}
    twice = {v[:i] + v[i + 1:] for v in once for i in range(len(v))}
    return {word} | once | twice


class ConfusedGenerator(BaseGenerator):
    """易混淆词关系生成器"""

    relation_type = "confused"

    def __init__(
        self,
        on_progress: Optional[Callable[[int, int, int], None]] = None,
        stop_event: Optional[Event] = None,
        on_save: Optional[Callable] = None,
        min_length: int = 5,
    ):
        super().__init__(on_progress=on_progress, stop_event=stop_event, on_save=on_save)
        self.min_length = min_length
        self.classic_confused_pairs = self._build_classic_pairs()

    def _build_classic_pairs(self) -> Set[Tuple[str, str]]:
        """构建经典易混淆词对"""
        pair_set = set()
        for w1, w2 in confused_pairs:
            pair_set.add((w1.lower(), w2.lower()))
            pair_set.add((w2.lower(), w1.lower()))
        return pair_set

    def are_semantically_different(self, word1: str, word2: str) -> bool:
        """检查两个词在语义上是否不同"""
        if not NLTK_AVAILABLE:
            return True

        synsets1 = set(get_synsets(word1))
        synsets2 = set(get_synsets(word2))

        if not synsets1 or not synsets2:
            return False

        if synsets1 & synsets2:
            return False

        max_similarity = 0
        for s1 in synsets1:
            for s2 in synsets2:
                sim = s1.path_similarity(s2)
                if sim and sim > max_similarity:
                    max_similarity = sim

        return max_similarity < 0.25

    def _is_letter_order_difference(self, w1: str, w2: str) -> bool:
        """检查是否是字母顺序差异（如 angel/angle）"""
        return sorted(w1) == sorted(w2) and w1 != w2

    def calculate_confusion_score(self, word1: str, word2: str) -> Tuple[bool, float]:
        """计算易混淆分数"""
        w1, w2 = word1.lower(), word2.lower()

        if (w1, w2) in self.classic_confused_pairs:
            return True, 0.95

        # 长度差是编辑距离下界：差 > 2 时编辑距离必 > 2，零成本提前排除
        if abs(len(w1) - len(w2)) > 2:
            return False, 0.0

        edit_dist = levenshtein_distance(w1, w2)
        if edit_dist > 2:
            return False, 0.0

        similarity = SequenceMatcher(None, w1, w2).ratio()

        if edit_dist == 1:
            min_similarity = 0.75
        elif edit_dist == 2:
            min_similarity = 0.70
        else:
            min_similarity = 0.65

        if similarity < min_similarity:
            return False, 0.0

        if not self.are_semantically_different(w1, w2):
            return False, 0.0

        base_score = 1.0 - (edit_dist * 0.1)
        bonus_score = 0

        if edit_dist == 1:
            bonus_score += 0.05

        if self._is_letter_order_difference(w1, w2):
            bonus_score += 0.05

        return True, min(1.0, base_score + bonus_score)

    def generate(
        self,
        words: List[Dict],
        word_index: Dict[str, int],
        existing_relations: Set[Tuple[int, int, str]],
        processed_word_ids: Set[int]
    ) -> GenerationResult:
        """生成易混淆词关系"""

        # 经典词对直接按词查，不受最短词长限制（lose/loose、its/it's）
        classic_partners: Dict[str, Set[str]] = defaultdict(set)
        for w1, w2 in self.classic_confused_pairs:
            classic_partners[w1].add(w2)

        ids_by_variant: Dict[str, List[int]] = defaultdict(list)
        for w in words:
            if len(w['word']) >= self.min_length:
                for variant in _deletion_variants(w['word'].lower()):
                    ids_by_variant[variant].append(w['id'])

        def candidates(word: Dict) -> Set[int]:
            text = word['word'].lower()
            found = {word_index[p] for p in classic_partners.get(text, ()) if p in word_index}
            if len(text) >= self.min_length:
                for variant in _deletion_variants(text):
                    found.update(ids_by_variant[variant])
            return found

        return self._generate_pairs(
            words, existing_relations, processed_word_ids, candidates,
            score=lambda lo, hi: self.calculate_confusion_score(lo['word'], hi['word']),
        )
