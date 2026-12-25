#!/usr/bin/env python3
"""
检查乌克兰语课时的用词：

  1. 超纲词 —— 课时里每个乌语词还原成词典形后，必须出现在本周及之前的词汇预载（wNd1）里，
     或属于功能词 / 语法术语 / 人名地名（见下方白名单）
  2. 不存在的词形 —— 形态词典不认识的拼写（quiz 的错误选项除外，那里本来就要放错形）
  3. 释义覆盖 —— 点击单词时查不到释义的词形（全课程任一处标过 data-def 即算覆盖）

依赖：pip install pymorphy3 pymorphy3-dicts-uk（只在写课时用，不进后端依赖）
用法：python3 scripts/check_course_vocab.py [w1d2 w1d3 ...]   # 不带参数检查全部
退出码：0 = 全部通过，1 = 有问题
"""
from __future__ import annotations

import json
import re
import sys
from collections import defaultdict
from functools import lru_cache
from pathlib import Path

import pymorphy3

LESSON_DIR = Path(__file__).resolve().parent.parent / 'frontend' / 'public' / 'uk'
TAG_RE = re.compile(r'<[^>]*>')
SKIP_RE = re.compile(r'<(code|s)>.*?</\1>', re.S)
WORD_RE = re.compile(r"[А-Яа-яІіЇїЄєҐґ]+(?:'[А-Яа-яІіЇїЄєҐґ]+)*")
SPAN_RE = re.compile(r'<span class="uk-word"[^>]*data-def="[^"]+"[^>]*>([^<]+)</span>')

FUNCTION_WORDS = set('''
я ти він вона воно ми ви вони мене тебе його її нас вас їх мені тобі
мій моя моє мої твій твоя твоє твої наш наша наше наші ваш ваша ваше ваші
цей ця це ці той та те ті і й а але що бо або чи не ні так хто де як коли чому скільки який яка яке які чий чия чиє чиї
кого кому ким чого чому чим в у на з із до від для без по за про під над між
тут там ось є бути дуже теж також ще вже
один одна одне два дві три чотири п'ять
'''.split())
GRAMMAR_TERMS = set('''
рід чоловічий жіночий середній множина однина відмінок
називний родовий давальний знахідний орудний місцевий кличний
'''.split())
NAMES = set('олена андрій марія іван оксана тарас україна київ львів одеса'.split())
# 词典没收、但课程里确实要用的词形
EXTRA_FORMS = set("ім'я імена".split())

morph = pymorphy3.MorphAnalyzer(lang='uk')


def norm(s: str) -> str:
    return s.replace('ʼ', "'").replace('’', "'").lower().strip()


@lru_cache(maxsize=None)
def lemmas(word: str) -> frozenset[str]:
    return frozenset(p.normal_form for p in morph.parse(word)) | {word}


def is_known_form(word: str) -> bool:
    return morph.word_is_known(word) or word in EXTRA_FORMS or word in NAMES


def words_in(text: str) -> list[str]:
    """<code> 里是词尾 / 词干片段，<s> 里是故意写错的形式，都不检查。"""
    text = SKIP_RE.sub(' ', norm_apostrophe(text))
    return [norm(w) for w in WORD_RE.findall(TAG_RE.sub(' ', text))]


def norm_apostrophe(text: str) -> str:
    return text.replace('ʼ', "'").replace('’', "'")


def iter_strings(node, wrong_option: bool = False):
    """产出 (文本, 是否 quiz 错误选项)。"""
    if isinstance(node, str):
        yield node, wrong_option
    elif isinstance(node, list):
        for x in node:
            yield from iter_strings(x, wrong_option)
    elif isinstance(node, dict):
        for k, v in node.items():
            if k in ('options', 'wrong'):
                yield from iter_strings(v, True)
            elif k not in ('type', 'style'):
                yield from iter_strings(v, wrong_option)


def preload_words(lesson: dict) -> list[str]:
    return [norm(w['word']) for s in lesson['sections'] if s['type'] == 'vocab-preload'
            for g in s['groups'] for w in g['words']]


def main() -> int:
    lessons = {f.stem: json.loads(f.read_text(encoding='utf-8')) for f in sorted(LESSON_DIR.glob('w*d*.json'))}
    targets = sys.argv[1:] or list(lessons)

    allowed_by_week: dict[int, set[str]] = {}
    allowed = FUNCTION_WORDS | GRAMMAR_TERMS | NAMES
    for week in range(1, 1 + max(int(k[1:].split('d')[0]) for k in lessons)):
        new = {part for w in preload_words(lessons.get(f'w{week}d1', {'sections': []})) for part in w.split()}
        allowed = allowed | new | {lemma for w in new for lemma in lemmas(w)}
        allowed_by_week[week] = allowed

    defined: set[str] = set()
    for lesson in lessons.values():
        defined |= set(preload_words(lesson))
        for text, _ in iter_strings(lesson):
            defined |= {norm(m) for m in SPAN_RE.findall(text)}

    failed = False
    for lid in targets:
        week = int(lid[1:].split('d')[0])
        problems: dict[str, set[str]] = defaultdict(set)
        for text, wrong_option in iter_strings(lessons[lid]):
            for w in words_in(text):
                if len(w) < 2 or wrong_option:
                    continue
                if not is_known_form(w):
                    problems['词典不认识的词形'].add(w)
                elif not (lemmas(w) & allowed_by_week[week]):
                    problems['超出词汇范围'].add(w)
                if w not in defined:
                    problems['点击查不到释义'].add(w)
        if problems:
            failed = True
            for kind, ws in problems.items():
                print(f'{lid} {kind}: {", ".join(sorted(ws))}')
        else:
            print(f'{lid} OK')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
