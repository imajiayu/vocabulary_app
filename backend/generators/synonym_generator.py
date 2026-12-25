# -*- coding: utf-8 -*-
"""
同义词关系生成器

使用 WordNet 直接同义词 + 主要义项相同两种方法找同义词。
"""
from collections import defaultdict
from itertools import combinations
from typing import Callable, Dict, List, Optional, Set, Tuple
from threading import Event

from .base import BaseGenerator, GenerationResult
from .wordnet_utils import get_synsets, NLTK_AVAILABLE


class SynonymGenerator(BaseGenerator):
    """同义词关系生成器"""

    relation_type = "synonym"

    def __init__(
        self,
        on_progress: Optional[Callable[[int, int, int], None]] = None,
        stop_event: Optional[Event] = None,
        on_save: Optional[Callable] = None,
        min_confidence: float = 0.6,
    ):
        super().__init__(on_progress=on_progress, stop_event=stop_event, on_save=on_save)
        self.min_confidence = min_confidence

    def _calculate_confidence(self, synset, lemma) -> float:
        """计算 WordNet 同义词的置信度"""
        base_confidence = 0.9

        if hasattr(lemma, "count") and lemma.count() > 0:
            freq_bonus = min(0.1, lemma.count() / 100)
            base_confidence += freq_bonus

        if hasattr(synset, "definition") and synset.definition():
            def_bonus = min(0.05, len(synset.definition().split()) / 50)
            base_confidence += def_bonus

        return min(1.0, base_confidence)

    def _get_wordnet_synonyms(self, word: str) -> Dict[str, float]:
        """获取 WordNet 直接同义词"""
        synonyms = {}
        word_lower = word.lower()

        synsets = get_synsets(word_lower)
        if not synsets:
            return synonyms

        for synset in synsets:
            for lemma in synset.lemmas():
                syn_word = lemma.name().replace("_", " ").lower()
                if syn_word != word_lower and len(syn_word) > 1:
                    confidence = self._calculate_confidence(synset, lemma)
                    if syn_word in synonyms:
                        synonyms[syn_word] = max(synonyms[syn_word], confidence)
                    else:
                        synonyms[syn_word] = confidence

        return {k: v for k, v in synonyms.items() if v >= self.min_confidence}

    def generate(
        self,
        words: List[Dict],
        word_index: Dict[str, int],
        existing_relations: Set[Tuple[int, int, str]],
        processed_word_ids: Set[int]
    ) -> GenerationResult:
        """生成同义词关系"""

        if not NLTK_AVAILABLE:
            return GenerationResult(stats={'error': 'nltk not available'})

        edges: Dict[Tuple[int, int], float] = {}

        # 1. WordNet 直接同义词
        for w in words:
            if self._is_stopped():
                break
            for synonym, confidence in self._get_wordnet_synonyms(w['word']).items():
                if synonym in word_index:
                    edges.setdefault(tuple(sorted((w['id'], word_index[synonym]))), confidence)

        # 2. 主要义项（前两个）落在同一 synset 的词，补上两侧都查不到对方的情况（如两个词都是屈折形式）
        ids_by_synset: Dict[str, List[int]] = defaultdict(list)
        for w in words:
            for synset in get_synsets(w['word'])[:2]:
                ids_by_synset[synset.name()].append(w['id'])
        for ids in ids_by_synset.values():
            for pair in combinations(sorted(ids), 2):
                edges.setdefault(pair, 1.0)

        return self._generate_from_edges(words, existing_relations, processed_word_ids, edges)
