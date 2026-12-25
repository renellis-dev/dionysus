#include "search.h"
#include <thread>
#include <atomic>
#include <mutex>
#include <cstdio>
#include <vector>
struct Pos{State s;Act lose,safe;uint32_t seed;float vl,vs;};
static bool find(Policy&P,uint32_t seed,Pos&o){
  Rng r=Rng::of(seed);P.rng=Rng::fast(seed);P.hasMemo=false;P.st.set=false;State s=P.G.initial();
  for(int k=0;k<60000&&!s.status&&s.wins<9;k++){
    if(s.wins==8&&s.attempt>0)return false;
    if(s.wins==8&&s.phase==CUP&&s.lp>=1){std::vector<Policy::Rep>rep;P.prime(s);Act b;P.cupTop(s,&b,&rep);bool L=false,S=false;o.vl=o.vs=-1;
      for(auto&e:rep){uint8_t c=e.a.k;if(!(c==0||c==D||c==Kind::L||c==X||c==K))continue;Out x[18];int n=P.G.settle(s,e.a,x);bool al=true,as=true;for(int i=0;i<n;i++){al&=x[i].res==LOSE&&x[i].me-x[i].cap<10;as&=x[i].res==CONT||x[i].res==WIN;}
        if(al&&e.v>o.vl){o.vl=e.v;o.lose=e.a;L=true;}if(as&&e.v>o.vs){o.vs=e.v;o.safe=e.a;S=true;}}
      if(L&&S){o.s=s;o.seed=seed;return true;}}
    P.G.step(s,P.choose(s),r);}
  return false;}
int main(int c,char**v){Nets N;if(!N.load(v[1]))return 1;int want=atoi(v[2]);uint32_t base=strtoul(v[3],0,10),rs=strtoul(v[4],0,10);int reps=atoi(v[5]),T=atoi(v[6]);
  std::vector<Pos>pos;std::mutex mu;std::atomic<uint32_t>nx{0};std::vector<std::thread>th;const uint32_t scan=want*20;std::vector<Pos>all(scan);std::vector<char>ok(scan);
  for(int t=0;t<T;t++)th.emplace_back([&]{Policy P(&N);for(;;){uint32_t i=nx++;if(i>=scan)break;ok[i]=find(P,base+i,all[i]);}});for(auto&t:th)t.join();
  uint32_t scanned=0;for(uint32_t i=0;i<scan&&(int)pos.size()<want;i++){scanned=i+1;if(ok[i])pos.push_back(all[i]);}
  fprintf(stderr,"positions %zu from %u runs\n",pos.size(),scanned);th.clear();
  struct R{double hit[4]={},val[4]={},loss[4]={};};std::vector<R>out(pos.size());std::atomic<size_t>np{0};
  for(int t=0;t<T;t++)th.emplace_back([&]{Opt o0,o1;o1.re4=1;Policy A(&N,{},o0),B(&N,{},o1);for(;;){size_t i=np++;if(i>=pos.size())break;
    for(int g=0;g<4;g++){Policy&P=g/2?B:A;for(int j=0;j<reps;j++){uint32_t sd=rs+i*1000+j;Rng r=Rng::of(sd);P.rng=Rng::fast(sd);P.hasMemo=false;P.st.set=false;State s=pos[i].s;int l0=s.losses;P.G.step(s,g%2?pos[i].safe:pos[i].lose,r);
      for(int k=0;k<60000&&!s.status&&s.wins<17;k++)P.G.step(s,P.choose(s),r);bool h=!s.status&&s.wins>=17;out[i].hit[g]+=h;out[i].loss[g]+=s.losses-l0;if(h)out[i].val[g]+=sig(P.W(s,true));}}}});for(auto&t:th)t.join();
  puts("seed\tlp\tlevel\tme\tcap\tfoe\tlimit\tturn\tvlose\tvsafe\thL\thS\thL4\thS4\tvL\tvS\tvL4\tvS4\tlossL\tlossS\tlossL4\tlossS4\tkl\tks");
  for(size_t i=0;i<pos.size();i++){auto&p=pos[i];printf("%u\t%d\t%d\t%d\t%d\t%d\t%d\t%d\t%.4f\t%.4f",p.seed,p.s.lp,p.s.level,p.s.me,p.s.cap,p.s.foe,p.s.limit,p.s.turn,p.vl,p.vs);for(double*a:{out[i].hit,out[i].val,out[i].loss})for(int g=0;g<4;g++)printf("\t%.5f",a[g]/reps);printf("\t%d\t%d\n",p.lose.k,p.safe.k);}}
