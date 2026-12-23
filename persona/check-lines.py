#!/usr/bin/env python3
"""Scan 「…」 lines in persona markdown for hard-rule violations.

Rules (character-sheet.md):
- only two proper names allowed: 狄俄尼索斯, 梵
- no ～ / 嘻嘻 / ♡ / 亲爱的
- no position words or action commands. Only the approved reaction to
  a completed 冷静 may contain 扎.
"""
import re, sys

NAMES = ['宙斯', '赫拉', '阿波罗', '赫尔墨斯', '阿瑞斯', '赫菲斯托斯', '雅典娜', '赫拉克勒斯',
         '西勒诺斯', '塞墨勒', '阿里阿德涅', '苏格拉底', '尼采', '瓦格纳', '比才', '格雷夫斯',
         '忒修斯', '弥达斯', '潘', '吕库尔戈斯', '珀耳塞福涅', '巴克科斯']
STYLE = ['～', '~', '嘻嘻', '♡', '亲爱的']
# position words and imperative verbs aimed at the current decision
ACTION = re.compile(r'[左右]|中间|中杯|杯位|[一二三四五六七八九]号|换|扎|选|停|买|别喝|快喝|喝吧|喝掉')
COOL_OFF = '……扎得挺准。我也这么干。疼吧？疼就对了。'

def main(paths):
    bad = 0
    for p in paths:
        for n, line in enumerate(open(p, encoding='utf-8'), 1):
            cool_off = line.startswith('| **冷静**') and '〔事件〕' in line
            for q in re.findall(r'「([^」]*)」', line):
                hits = [w for w in NAMES if w in q] + [w for w in STYLE if w in q]
                if not (cool_off and q == COOL_OFF):
                    hits += ACTION.findall(q)
                if hits:
                    bad += 1
                    print(f'{p}:{n}: {sorted(set(hits))}  「{q[:40]}」')
    print(f'{bad} flagged line(s)')
    return 1 if bad else 0

if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
