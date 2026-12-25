"""先按同一评分种子求四格之差，再按独立起始趟汇总。用法见 run.sh。"""
import sys, csv, math
from collections import defaultdict,Counter
from pathlib import Path
from itertools import permutations
from statistics import fmean,stdev

d=Path(sys.argv[1])
pilot=d.name=='pilot'
origin,N=(3540000000,20) if pilot else (3710000000,500)
arms=['BF','BS','HF','HS']
def read(name):
    with (d/(name+'.tsv')).open() as f: yield from csv.DictReader(f,delimiter='\t')
roots=list(read('roots'))
assert len(roots)==N and len(set(r['run'] for r in roots))==N
W={}
for i,r in enumerate(roots):
    pool=list(map(int,r['pool'].split(',')))
    assert i==int(r['id']) and int(r['seed'])==origin+int(r['run'])
    assert int(r['lp'])==0 and 1<=int(r['round'])<=11 and int(r['eligible'])>=1
    assert 6<=int(r['actions'])<=15 and pool==sorted(pool) and len(set(pool))>=2
    W[i]=sorted(set(permutations(pool)))
C=defaultdict(dict)
for r in read('choices'):
    a=int(r['action'])
    t=C[int(r['id']),int(r['hint'])]
    assert a not in t and a//10 in (0,2,5,6,9) and a%10<3
    t[a]=(int(r['n']),float(r['prior']),float(r['sum']),float(r['post']))
assert set(C)=={(i,h) for i in W for h in {0,*W[i][0]}}
picks={}
for (i,h),t in C.items():
    assert t.keys()==C[i,0].keys() and len(t)==int(roots[i]['actions'])
    assert sum(n for n,*_ in t.values())==360 and len(set(e[0] for e in t.values()))==1
    for a,(n,v,s,b) in t.items():
        same=[k for k in sorted(t) if k//10==a//10 and (not h or (a%10==0)==(k%10==0))]
        assert all(abs(t[k][1]-v)<=1e-8 for k in same)
        assert 0<=v<=1.000001 and 0<=s<=n*1.000001
        assert abs(b-(sum(t[k][2] for k in same)+10*t[same[0]][1])/(n*len(same)+10))<1e-11
    for label,j in [('F',1),('S',3)]:
        best=None
        for a in sorted(t):
            if best is None or t[a][j]>t[best][j]+1e-12:best=a
        picks[i,h,label]=best
traces=defaultdict(list)
changed=Counter()
for r in read('scores'):
    i,q,seed,w,obs=[int(r[k]) for k in ('id','rep','seed','world','peek')]
    assert 0<=i<N and q==len(traces[i]) and seed==origin+5000000+512*i+q
    assert 0<=w<len(W[i]) and obs==W[i][w][0]
    by_action={}
    for a in arms:
        act,win,val=int(r[a+'_a']),int(r[a+'_win']),float(r[a+'_W'])
        assert act==picks[i,0 if a[0]=='B' else obs,a[1]]
        assert win in (0,1) and 0<=val<=win
        assert by_action.setdefault(act,(win,val))==(win,val)
    for p,f,s in [('blind','BF','BS'),('peek','HF','HS'),('fast','BF','HF'),('search','BS','HS')]:
        for k in ('a','win'):
            changed[p+'_'+k]+=r[f+'_'+k]!=r[s+'_'+k]
    traces[i].append(r)
assert len(traces)==N and all(len(x)==64 for x in traces.values())
print('探路' if pilot else '正式',N,'入组，生成',int(roots[-1]['run'])+1,'趟，首步决策表',len(C),'张，推演',360*len(C),'次')
print('场次',sorted(Counter(int(r['round']) for r in roots).items()))
print('改变的首招或胜负数，各自分母',64*N,dict(changed))
def effects(v):
    a,b,c,e=v
    return [b-a,e-c,c-a,e-b,(e-c)-(b-a)]
rows=[dict(id=i) for i in range(N)]
for metric in ('win','W'):
    keys=arms+['BS-BF','HS-HF','HF-BF','HS-BS','D']
    print(metric,'均值  趟间标准差  95%区间  正/负/零的趟数')
    for i in range(N):
        v=[fmean(float(r[a+'_'+metric]) for r in traces[i]) for a in arms]
        rows[i].update({metric+'_'+k:t for k,t in zip(keys,v+effects(v))})
    for k in keys:
        vals=[r[metric+'_'+k] for r in rows]
        m=fmean(vals);s=stdev(vals);err=(2.09302 if pilot else 1.96473)*s/math.sqrt(N)
        lo,hi=m-err,m+err
        print(k,*(f'{x:.10f}' for x in (m,s,lo,hi)),sum(x>0 for x in vals),sum(x<0 for x in vals),vals.count(0))
        if not pilot and metric=='win' and k=='D':
            verdict='通过' if lo>0 else '推翻' if hi<=0 else '无法判定'
            print('主判',verdict)
with (d/'states.tsv').open('w') as f:
    wr=csv.DictWriter(f,fieldnames=list(rows[0]),delimiter='\t',lineterminator='\n')
    wr.writeheader();wr.writerows(rows)
