#pragma once
#include "policy.h"
#include <chrono>
// Root search: truncated rollouts of the fast policy, common random numbers, elimination, blended with the net's own values.
struct SCfg{double ms=0;int maxN=100000,cand=8,turns=2,pilot=64;float margin=.8,minI=.0005,n0=10,eps=1e-4,z=3;int rdepth=1,rnodes=20;int barN=0,barFull=0;float barM=.02,barN0=0;};
struct Search{
  Policy P,R;SCfg c;Rng sr=Rng::fast(5);uint64_t rolls=0,searched=0,changed=0;
  Search(const Nets*n,Cfg k,SCfg s,Opt o={}):P(n,k,o),R(n,k,o),c(s){R.c.depth=s.rdepth;R.c.nodes=s.rnodes;}
  // Value of the live state s when the fast policy plays on for `turns` turns (0 = to the end of the match).
  float rollout(State s,Act a,uint32_t seed){
    rolls++;int w=s.wins,l=s.losses,t0=s.turn+s.restarts*64;Rng g=Rng::of(seed);bool dead=s.lp==0;
    P.G.step(s,a,g);
    for(int k=0;k<4000;k++){
      if(s.status)return s.status==CLEAR?1:0;
      if(s.wins!=w||s.losses!=l){float v=sig(P.W(s,true));if(s.tripAttempt>=0)v*=1-P.G.o.trip;return v;}
      if(c.turns&&s.turn+s.restarts*64-t0>=c.turns&&(s.phase==RACK||s.phase==OFFER)){R.rate(s,tmp);float b=0;for(auto&e:tmp)b=std::max(b,e.v);R.hasMemo=false;return b;}
      P.G.step(s,R.choose(s),g);}
    (void)dead;return 0;}
  std::vector<Policy::Rep>tmp,r;
  struct Cd{Act a;double prior,sum,sq,ds,dq;std::vector<float>x;bool on;};
  // Bar: compare final baskets by sampling the next match's opening (M net) or the whole match (barFull).
  std::vector<int>plan;int planTick=-1;
  Act bar(const State&s){
    int key=s.wins*64+s.attempt*8+s.no;if(planTick>=0&&plan.size()){int i=plan.back();plan.pop_back();if(i>=0)return {2,(uint8_t)i,0};planTick=-1;return {(uint8_t)(P.toastRule(s)?1:0),0,0};}
    (void)key;Act A[72];int n=P.G.actions(s,A),k=n-2;bool t=P.toastRule(s);struct B{int m;State q;float w;double sum;int n;};std::vector<B>v;
    for(int m=0;m<1<<k;m++){State q=s;bool ok=true;for(int j=0;j<k&&ok;j++)if(m>>j&1){if(SOUL[A[j].i].cost>q.coins)ok=false;else P.G.buy(q,A[j].i);}if(ok)v.push_back({m,q,sig(P.W(q,false,t)),0,0});}
    std::sort(v.begin(),v.end(),[](auto&a,auto&b){return a.w>b.w;});size_t z=1;while(z<v.size()&&z<6&&v[z].w>=v[0].w-c.barM)z++;v.resize(z);
    if(z>1){searched++;for(int i=0;i<c.barN;i++){uint32_t sd=(uint32_t)(sr.next()>>32);for(auto&b:v){State q=b.q;q.tripAttempt=-1;b.n++;if(c.barFull){b.sum+=rollout(q,{(uint8_t)(t?1:0),0,0},sd);continue;}
        Rng g=Rng::of(sd);P.G.step(q,{(uint8_t)(t?1:0),0,0},g);R.rate(q,tmp);R.hasMemo=false;float x=0;for(auto&e:tmp)x=std::max(x,e.v);b.sum+=x;rolls++;}}}
    size_t b=0;auto f=[&](B&x){return (x.sum+c.barN0*x.w)/(x.n+c.barN0);};if(z>1){for(size_t i=1;i<z;i++)if(f(v[i])>f(v[b]))b=i;if(b)changed++;}
    plan.clear();plan.push_back(-1);for(int j=k;j--;)if(v[b].m>>j&1)plan.push_back(A[j].i);planTick=1;return bar(s);}
  Act choose(const State&s){
    if(s.phase==BAR&&c.barN>0)return bar(s);
    if(c.ms<=0||s.phase==BAR)return P.choose(s);
    auto t0=std::chrono::steady_clock::now();auto el=[&]{return std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now()-t0).count();};
    P.rate(s,r);P.hasMemo=false;std::sort(r.begin(),r.end(),[](auto&a,auto&b){return a.v>b.v;});
    // Stakes of this position: spread of the match result times what the match is worth to the run.
    float vw=P.st.win(s.coins,s.earned+20,s.penalty),vl=P.st.loss(s.coins,s.earned+20,s.penalty,0,0),D=std::max(1e-6f,vw-vl),pl=std::min(.5f,std::max(0.f,(vw-r[0].v)/D)),I=D*std::sqrt(pl*(1-pl));
    if(I<c.minI)return r[0].a;double lim=c.ms*std::min(1.f,.25f+I/.08f);
    std::vector<Cd>v;for(auto&e:r)if((int)v.size()<c.cand&&e.v>=r[0].v-c.margin*I)v.push_back({e.a,e.v,0,0,0,0,{},true});
    if(v.size()<2)return r[0].a;searched++;
    int n=0,alive=v.size();std::vector<uint32_t>seeds;
    auto post=[&](Cd&q){double k=q.x.size();return (q.sum+c.n0*q.prior)/(k+c.n0);};int lead=0;
    while(alive>1&&n<c.maxN){int b=n?std::max(8,n/2):c.pilot;b=std::min(b,c.maxN-n);bool out=false;
      for(int i=0;i<b&&!out;i++){uint32_t sd=(uint32_t)(sr.next()>>32);for(auto&q:v)if(q.on){float x=rollout(s,q.a,sd);q.x.push_back(x);q.sum+=x;}n++;if((i&1)&&el()>lim)out=true;}
      lead=-1;for(int i=0;i<(int)v.size();i++)if(v[i].on&&(lead<0||post(v[i])>post(v[lead])))lead=i;
      if(out)break;
      for(auto&q:v)if(q.on&&&q!=&v[lead]){double m=0,m2=0;for(int i=0;i<n;i++){double d=q.x[i]-v[lead].x[i];m+=d;m2+=d*d;}m/=n;double se=std::sqrt(std::max(0.,m2/n-m*m)/n)+1e-7;
        double k=n/(n+c.n0),dm=k*m+(1-k)*(q.prior-v[lead].prior);if(dm+c.z*k*se<c.eps){q.on=false;alive--;}}}
    if(!(v[lead].a==r[0].a))changed++;return v[lead].a;}
};
