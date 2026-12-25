"""从 signals 的标准输出按原日志分别汇总，不在局面间假定独立性。
用法见 run.sh。估分会随浮点实现略有变化。
"""
from collections import defaultdict
from csv import DictReader
from statistics import fmean
import sys

def report(name, rows):
    def gain(key):
        return fmean(float(row[key])-float(row['blind']) for row in rows)
    private, public = gain('check_private'), gain('check_public')
    a, b = gain('odd'), gain('pair_mean')
    # 两信号相比，随机查一杯等于按三种身份各定位一次后取平均。
    assert abs(private-(a+2*b)/3) < 1e-9
    lost = 1-public/private if private>1e-10 else float('nan')
    # 零收益没有可损失的比例，也不支持“甲明显优于乙”。
    flags = lost>=.25, a>1e-10 and a>=1.25*b
    print(name, '手数',len(rows), '隐查/明查相对盲选增分',f'{private:.8f}',f'{public:.8f}',
          '折损',f'{lost:.2%}', '异度/同度定位相对盲选增分',f'{a:.8f}',f'{b:.8f}',
          '两项是否达标', *flags)
    return flags

if __name__ == '__main__':
    groups = defaultdict(list)
    for row in DictReader(sys.stdin,delimiter='\t'):
        groups[row['file']].append(row)
    if not groups:
        raise SystemExit('未读到有效数据')
    results = [report(name, rows) for name,rows in groups.items()]
    report('合并，仅作描述',sum(groups.values(), []))
    print('达标文件数',*(sum(pair) for pair in zip(*results)), '文件总数', len(groups))
