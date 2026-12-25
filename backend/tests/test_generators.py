# -*- coding: utf-8 -*-
"""
关系生成器的结果契约。

用户每次加词后再点「生成」走的都是增量路径，漏配既不报错、又会把新词记成已处理，
只有「分批增量 == 一次全量」这条性质能照出来。依赖 WordNet 语料：python -m nltk.downloader wordnet
"""
import ast
import inspect
import random
from itertools import combinations
from threading import Event

import pytest

from backend.generators import (
    AntonymGenerator,
    ConfusedGenerator,
    RootGenerator,
    SynonymGenerator,
    data,
)
from backend.generators.wordnet_utils import get_synsets

# 覆盖：易混淆（含短词对）、同词根、派生、屈折形式（running→run 单向）、否定前缀（unhappy→happy 单向）、
# WordNet 里只有一侧能查到对方的同/反义词、WordNet 查不到的词
VOCAB = """
adapt adopt adept adaptation adaptable affect effect accept except angel angle conceit content
context contest contend consent lose loose its it's than then to too lead led who whom cite sight
passed past desert dessert dairy diary martial marital quiet quite quit complement compliment
inspect spectator spectacle respect prospect perspective speculate predict dictate verdict
contradict transport portable export report import happy unhappy happiness happily able unable
regular irregular possible impossible credible incredible credit credential confident confidence
fidelity confide strict restrict constrict district distress stress strain relieve relief alleviate
reliable liability run running ran good better well bad worse big large great small little tiny
huge begin start commence end finish conclude terminate increase decrease rise fall raise lower
quick fast rapid slow sluggish provide withhold supply buy purchase sell careful careless
carefully rational irrational nation national nationalize converse conversation convert invert
abbreviate abridge shorten lengthen word world would wold sword слово
""".split()

PAIRWISE_GENERATORS = [SynonymGenerator, AntonymGenerator, RootGenerator, ConfusedGenerator]


def make_words(seed):
    shuffled = sorted(set(VOCAB))
    random.Random(seed).shuffle(shuffled)
    return [{"id": i, "word": w, "definition": ""} for i, w in enumerate(shuffled, start=1)]


class Store:
    """替身数据库：跨多次运行累积关系与日志"""

    def __init__(self):
        self.pairs = {}
        self.processed = set()

    def save(self, relations, logs):
        for r in relations:
            self.pairs[(r["word_id"], r["related_word_id"])] = r["confidence"]
        self.processed |= {entry["word_id"] for entry in logs}

    def run(self, generator_cls, words, **kwargs):
        generator = generator_cls(on_save=self.save, **kwargs)
        word_index = {w["word"].lower(): w["id"] for w in words}
        existing = {(a, b, generator.relation_type) for a, b in self.pairs}
        generator.generate(words, word_index, existing, set(self.processed))
        return self


def as_words(pairs, words):
    by_id = {w["id"]: w["word"] for w in words}
    return {frozenset((by_id[a], by_id[b])) for a, b in pairs}


@pytest.mark.parametrize("generator_cls", PAIRWISE_GENERATORS)
@pytest.mark.parametrize("seed", range(5))
def test_two_batches_equal_one_full_run(generator_cls, seed):
    words = make_words(seed)
    full = Store().run(generator_cls, words)
    assert full.pairs, "词表没有命中任何关系，这个测试就没有意义了"

    for split in (1, len(words) // 2, len(words) - 1):
        incremental = Store().run(generator_cls, words[:split]).run(generator_cls, words)
        assert incremental.pairs == full.pairs
        assert incremental.processed == full.processed == {w["id"] for w in words}


@pytest.mark.parametrize("generator_cls", PAIRWISE_GENERATORS)
def test_stop_then_resume_equals_full_run(generator_cls):
    words = make_words(0)
    stop = Event()

    def stop_halfway(processed, total, found):
        if processed >= total // 2:
            stop.set()

    store = Store().run(generator_cls, words, stop_event=stop, on_progress=stop_halfway)
    assert 0 < len(store.processed) < len(words)

    store.run(generator_cls, words)
    assert store.pairs == Store().run(generator_cls, words).pairs


def test_relations_are_saved_in_both_directions():
    pairs = Store().run(ConfusedGenerator, make_words(0)).pairs
    assert all(pairs[(b, a)] == confidence for (a, b), confidence in pairs.items())


def test_confused_matches_pairwise_definition():
    """候选索引只是加速：结果必须等于对每一对词逐个打分"""
    words = make_words(1)
    generator = ConfusedGenerator()
    expected = {
        frozenset((a["word"], b["word"]))
        for a, b in combinations(words, 2)
        if (min(len(a["word"]), len(b["word"])) >= generator.min_length
            or (a["word"], b["word"]) in generator.classic_confused_pairs)
        and generator.calculate_confusion_score(a["word"], b["word"])[0]
    }
    assert as_words(Store().run(ConfusedGenerator, words).pairs, words) == expected


def test_root_matches_pairwise_definition():
    words = make_words(1)
    generator = RootGenerator()
    expected = {
        frozenset((a["word"], b["word"]))
        for a, b in combinations(words, 2)
        if generator.are_same_root(a["word"], b["word"])[0]
    }
    assert as_words(Store().run(RootGenerator, words).pairs, words) == expected


def test_synonym_covers_shared_primary_synsets():
    """前两个义项落在同一 synset 的词互为同义词（等价于 path_similarity >= 0.8）"""
    words = make_words(1)
    expected = {
        frozenset((a["word"], b["word"]))
        for a, b in combinations(words, 2)
        if set(get_synsets(a["word"])[:2]) & set(get_synsets(b["word"])[:2])
    }
    assert expected
    assert expected <= as_words(Store().run(SynonymGenerator, words).pairs, words)


def test_every_classic_confused_pair_is_generated():
    """经典词对不受最短词长限制（lose/loose、its/it's、than/then …）"""
    vocab = sorted({w for pair in data.confused_pairs for w in pair})
    words = [{"id": i, "word": w, "definition": ""} for i, w in enumerate(vocab, start=1)]
    found = as_words(Store().run(ConfusedGenerator, words).pairs, words)
    assert {frozenset(pair) for pair in data.confused_pairs} <= found


@pytest.mark.parametrize("name", ["confused_pairs", "antonym_manual_pairs", "antonym_false_pairs"])
def test_word_pairs_are_lowercase_and_distinct(name):
    bad = [(a, b) for a, b in getattr(data, name) if a == b or a != a.lower() or b != b.lower()]
    assert bad == []


def test_no_duplicate_dict_keys_in_data():
    """字典字面量里的重复键会静默覆盖前一条，丢掉它的 variants / examples"""
    duplicates = []
    for node in ast.walk(ast.parse(inspect.getsource(data))):
        if isinstance(node, ast.Dict):
            keys = [k.value for k in node.keys if isinstance(k, ast.Constant)]
            duplicates += [k for k in set(keys) if keys.count(k) > 1]
    assert duplicates == []
