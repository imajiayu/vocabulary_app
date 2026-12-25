#!/usr/bin/env python3
"""
把课时 JSON 里的简写标记展开成可点击单词 span（原地写回，可重复执行）。

  {стіл|桌子}  →  <span class="uk-word" data-def="桌子">стіл</span>

手写 span 冗长且容易漏 data-def，写课时一律用简写，最后跑一次本脚本。
纯文本字段（hints / translation / def 等）不经过 v-html，不能用标记，由校验脚本拦截。

用法：python3 scripts/expand_course_markup.py frontend/public/uk/w1d2.json [更多文件...]
"""
from __future__ import annotations

import html
import json
import re
import sys
from pathlib import Path

MARKUP_RE = re.compile(r'\{([^{}|<>]+)\|([^{}|<>]+)\}')


def _span(m: re.Match[str]) -> str:
    return f'<span class="uk-word" data-def="{html.escape(m[2].strip(), quote=True)}">{m[1].strip()}</span>'


def expand(node):
    if isinstance(node, str):
        return MARKUP_RE.sub(_span, node)
    if isinstance(node, list):
        return [expand(x) for x in node]
    if isinstance(node, dict):
        return {k: expand(v) for k, v in node.items()}
    return node


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 1
    for arg in sys.argv[1:]:
        path = Path(arg)
        data = json.loads(path.read_text(encoding='utf-8'))
        path.write_text(json.dumps(expand(data), ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        print(f'expanded {path}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
