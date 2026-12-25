import csv,random,sys
R=list(csv.DictReader(open(sys.argv[1]),delimiter='\t'));random.seed(5);n=len(R);m=lambda x:sum(x)/len(x)
def ci(d):
    b=sorted(m(random.choices(d,k=n)) for _ in range(4000));return m(d),b[100],b[3899]
f=lambda k:[float(r[k]) for r in R]
print('positions',n,'mean reach-17: lose/normal %.4f safe/normal %.4f lose/ch4 %.4f safe/ch4 %.4f'%tuple(m(f(k)) for k in('hL','hS','hL4','hS4')))
print('extra losses',*('%.2f'%m(f(k)) for k in('lossL','lossS','lossL4','lossS4')))
for nm,a,b in(('PRIMARY normal retry: lose-safe','hL','hS'),('PRIMARY ch4 retry: lose-safe','hL4','hS4'),('run value normal','vL','vS'),('run value ch4','vL4','vS4')):
    print('%-34s %+.4f [%+.4f, %+.4f]'%((nm,)+ci([x-y for x,y in zip(f(a),f(b))])))
print('%-34s %+.4f [%+.4f, %+.4f]'%(('difference of differences',)+ci([a-b-c+d for a,b,c,d in zip(f('hL'),f('hS'),f('hL4'),f('hS4'))])))
print('net prefers lose in %d of %d'%(sum(float(r['vlose'])>float(r['vsafe']) for r in R),n))
