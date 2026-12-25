// selfplay eval <nets> <runs> <seed> [key=val]   : full runs on the JS tape, statistics
//   ms=60 search time cap per decision; wcoin/wtrip/wunique/wlateHand: true rules differ from what the engine assumes; trace=FILE for replay.js
// selfplay gen  <nets> <seconds> <seed> <outprefix> [keep=.12 ...] : self-play rows
// selfplay warm <trace> <outprefix> [keep=]      : rows from recorded JS actions
#include "search.h"
#include <thread>
#include <atomic>
#include <mutex>
#include <chrono>
#include <map>
#include <string>
#include <iostream>
using Clock=std::chrono::steady_clock;
static double since(Clock::time_point t){return std::chrono::duration<double>(Clock::now()-t).count();}
struct Args{std::map<std::string,double>m;double get(const char*k,double d)const{auto i=m.find(k);return i==m.end()?d:i->second;}};
struct Rows{std::vector<uint8_t>m,w;size_t nm=0,nw=0;};
struct Rec{ // collects rows of one run, labels them as results become known
  Rows out;Rng r=Rng::fast(7);double keep=.12;uint8_t grp=0;
  struct P{size_t at;int pen;};std::vector<P>pend;struct Q{size_t at;float v,best;bool cut;};std::vector<Q>runs;Policy*pol=nullptr;float lam=.9;
  void mrow(const State&s,const Feat&st,const Feat&f,int pen){size_t a=out.m.size();out.m.resize(a+M_IN+6);uint8_t*p=&out.m[a];for(auto*q:{&st,&f})for(int i=0;i<q->n;i++)p[q->j[i]]=q->v[i];p[M_IN+5]=grp;pend.push_back({a,pen});out.nm++;}
  void wrow(const State&s,bool arr,bool toast){Feat f;runFeat(s,arr,toast,f);size_t a=out.w.size();out.w.resize(a+W_IN+4);for(int i=0;i<f.n;i++)out.w[a+f.j[i]]=f.v[i];out.w[a+W_IN+3]=grp;Q q{a,0,0,false};if(pol){q.v=sig(pol->W(s,arr,toast));if(!arr){q.cut=pol->explored;q.best=pol->barBest;}}runs.push_back(q);out.nw++;}
  void before(const Game&G,const State&s,Act a,const Rng&rg,bool all){ // rows seen by the policy at this step
    if(s.phase==BAR){if(a.k!=2)wrow(s,false,a.k==1);return;}
    double k=all?1:keep;if(s.phase==DISCARD||r(0)>k)return;
    Feat st;matchStatic(s,st);Feat f;
    if(s.phase==CUP){if(a.k==C||a.k==R||a.k==B||a.k==H||a.k==DG||a.k==T)return;
      Rng t=rg;t.at(s);Out x[18];int n=G.settle(s,a,x);double v=t(42);int q=n-1;for(int i=0;i<n;i++)if((v-=x[i].p)<0){q=i;break;}
      int lv=a.k?Game::rank(s,a.k):1,co=s.coins-(a.k?Game::tax(s):0);if(x[q].res==CONT)leafFeat(s,a,lv,x[q],co,f);else if(x[q].res==TIE&&x[q].cap>0)Policy::tieFeat(s,a,lv,x[q],std::min(999,co+s.income*Game::payout(s)*2*(x[q].foe+x[q].me)),f);else return;}
    else if(s.phase==RACK){if(s.used==0&&s.nr==0)return;shelfFeat(s,s.used,s.coins,false,f);}
    else{if(a.k)return;shelfFeat(s,0,s.coins,true,f);}
    mrow(s,st,f,s.penalty);}
  void after(const State&b,const State&s){if(b.phase==BAR||(s.phase!=BAR&&s.phase!=END))return;
    bool lost=s.losses>b.losses||s.status==COLLAPSE,over=s.tripAttempt>=0||s.status==COLLAPSE;int e=std::min(255,s.xp-b.xp);
    for(auto&p:pend){uint8_t*q=&out.m[p.at+M_IN];q[0]=lost;q[1]=over;q[2]=std::min(255,s.penalty-p.pen);q[3]=s.coins/4;q[4]=e;}pend.clear();if(s.phase==BAR)wrow(s,true,false);}
  void done(const State&s){double g=s.status==CLEAR;bool first=true;if(!s.status&&runs.size())g=runs.back().v;for(size_t i=runs.size();i--;){Q&q=runs[i];if(!first&&pol){const Q&n=runs[i+1];g=n.cut?n.best:(1-lam)*n.v+lam*g;}first=false;
      out.w[q.at+W_IN]=s.status==CLEAR;out.w[q.at+W_IN+1]=std::min<int>(99,s.wins);out.w[q.at+W_IN+2]=std::min(250,(int)(g*250+r(1)));}runs.clear();}
};
int main(int ac,char**av){
  std::string mode=av[1];Args g;std::string tracePath;std::vector<std::string>pos;for(int i=2;i<ac;i++){std::string x=av[i];auto e=x.find('=');if(x.rfind("trace=",0)==0)tracePath=x.substr(6);else if(e!=std::string::npos)g.m[x.substr(0,e)]=atof(x.c_str()+e+1);else pos.push_back(x);}
  int T=g.get("threads",28);Opt o;o.coin=g.get("coin",.5);o.trip=g.get("trip",.5);o.unique=g.get("unique",.8);o.lateHand=g.get("lateHand",0);
  Cfg c;c.depth=g.get("depth",2);c.nodes=g.get("nodes",60);c.toast=g.get("toast",2);c.epsBar=g.get("epsBar",0);c.epsToast=g.get("epsToast",0);
  auto t0=Clock::now();std::mutex mu;std::vector<std::thread>th;
  if(mode=="scales"){FILE*h=fopen(pos[0].c_str(),"wb");scales(h);fclose(h);printf("%d %d\n",M_IN,W_IN);return 0;}
  if(mode=="eval"){Nets N;if(!N.load(pos[0])){puts("no nets");return 1;}int n=atoi(pos[1].c_str());uint32_t from=strtoul(pos[2].c_str(),0,10);double lim=g.get("sec",1e9);FILE*tf=tracePath.empty()?nullptr:fopen(tracePath.c_str(),"wb");int until=g.get("until",99),save=g.get("save",0);double sv=0,s2=0;std::vector<State>starts;FILE*sf=save&&pos.size()>3?fopen(pos[3].c_str(),"wb"):nullptr;
    if(!save&&pos.size()>3){FILE*h=fopen(pos[3].c_str(),"rb");State t;while(h&&fread(&t,sizeof t,1,h)==1)starts.push_back(t);if(h)fclose(h);}
    SCfg q;q.ms=g.get("ms",0);q.maxN=g.get("maxN",100000);q.cand=g.get("cand",q.cand);q.turns=g.get("turns",q.turns);q.pilot=g.get("pilot",q.pilot);q.margin=g.get("margin",q.margin);q.minI=g.get("minI",q.minI);q.barN=g.get("barN",0);q.barFull=g.get("barFull",0);q.barM=g.get("barM",.02);q.barN0=g.get("barN0",0);q.n0=g.get("n0",q.n0);q.eps=g.get("eps",q.eps);q.z=g.get("z",q.z);q.rdepth=g.get("rdepth",1);q.rnodes=g.get("rnodes",20);uint64_t ro=0,se=0,cg=0;
    std::atomic<int>next{0};int clear=0,fin=0,flaw=0,trip=0,early=0;std::vector<int>lost(100),fatal(100);uint64_t ev=0,ch=0;FILE*dump=pos.size()>4?fopen(pos[4].c_str(),"w"):nullptr;
    for(int t=0;t<T;t++)th.emplace_back([&]{Search Z(&N,c,q,o);Policy&P=Z.P;Game G=P.G;G.o.coin=g.get("wcoin",o.coin);G.o.trip=g.get("wtrip",o.trip);G.o.unique=g.get("wunique",o.unique);G.o.lateHand=g.get("wlateHand",o.lateHand);for(;;){if(since(t0)>lim)break;int i=next++;if(i>=n)break;Rng r=Rng::of(from+i);P.rng=Rng::fast(from+i);Z.sr=Rng::fast(from+i+12345678);Z.planTick=-1;Z.plan.clear();State s=starts.empty()?G.initial():starts[i%starts.size()];s.losses=0;std::vector<int>L;long k=0;std::vector<uint8_t>log;
        while(!s.status&&s.wins<until&&k<200000){if(sf&&s.phase==BAR&&s.wins==save&&s.lastWon){std::lock_guard<std::mutex>l(mu);fwrite(&s,sizeof s,1,sf);break;}int b=s.losses,w=s.wins;Act a=Z.choose(s);if(tf){log.push_back(a.k);log.push_back(a.i);log.push_back(a.w);}G.step(s,a,r);k++;if(s.losses>b)L.push_back(w+1);}
        std::lock_guard<std::mutex>l(mu);if(tf){uint32_t h[4]={from+i,(uint32_t)log.size()/3,(uint32_t)s.status,(uint32_t)s.wins};fwrite(h,4,4,tf);fwrite(log.data(),1,log.size(),tf);fflush(tf);}fin++;{double x=s.status==CLEAR?1:s.status?0:sig(P.W(s,true));sv+=x;s2+=x*x;}clear+=s.status==CLEAR||(!s.status&&s.wins>=until);flaw+=s.status==CLEAR&&L.empty();trip+=s.status==TRIP;for(int x:L)lost[x]++;if(s.status&&s.status!=CLEAR){fatal[std::min(99,s.wins+1)]++;early+=s.wins<17;}ch+=k;if(dump)fprintf(dump,"%u %d %d\n",from+i,(int)s.status,(int)s.wins);}
      std::lock_guard<std::mutex>l(mu);ev+=P.evals;ro+=Z.rolls;se+=Z.searched;cg+=Z.changed;});
    for(auto&x:th)x.join();if(dump)fclose(dump);if(sf)fclose(sf);{double m=sv/fin;printf("value %.4f +- %.4f  ",m,std::sqrt(std::max(0.,s2/fin-m*m)/fin));}double p=(double)clear/fin;
    printf("{\"runs\":%d,\"clear\":%d,\"rate\":%.4f,\"se\":%.4f,\"flawless\":%.4f,\"trip\":%d,\"diedBefore17\":%d,\"diedLater\":%d,\"sec\":%.1f,\"runsPerSec\":%.1f,\"usPerChoice\":%.2f,\"evalsPerChoice\":%.1f}\n",fin,clear,p,std::sqrt(p*(1-p)/fin),(double)flaw/fin,trip,early,fin-clear-early,since(t0),fin/since(t0),since(t0)*T*1e6/ch,(double)ev/ch);
    if(q.ms>0||q.barN>0)printf("search: %.3f of choices searched, %.1f rollouts each, %.3f changed\n",(double)se/ch,(double)ro/std::max<uint64_t>(1,se),(double)cg/std::max<uint64_t>(1,se));if(g.get("rounds",0)){printf("loss%% by round:");for(int i=1;i<100;i++)if(lost[i])printf(" %d:%.1f",i,100.0*lost[i]/fin);puts("");printf("fatal:");for(int i=1;i<100;i++)if(fatal[i])printf(" %d:%d",i,fatal[i]);puts("");}
    return 0;}
  bool warm=mode=="warm";Nets N;if(!warm&&!N.load(pos[0]))return 1;
  std::string pre=warm?pos[1]:pos[3];FILE*fm=fopen((pre+".m").c_str(),"wb"),*fw=fopen((pre+".w").c_str(),"wb");size_t nm=0,nw=0;int runs=0,clear=0;
  std::atomic<int>opens{0},fulls{0},fclear{0};auto flush=[&](Rec&R,const State&s){std::lock_guard<std::mutex>l(mu);fwrite(R.out.m.data(),1,R.out.m.size(),fm);fwrite(R.out.w.data(),1,R.out.w.size(),fw);nm+=R.out.nm;nw+=R.out.nw;runs++;clear+=s.status==CLEAR;R.out=Rows();};
  if(warm){FILE*h=fopen(pos[0].c_str(),"rb");uint32_t hd[2];Game G;G.o=o;while(fread(hd,4,2,h)==2){std::vector<uint8_t>a(hd[1]*3);if(fread(a.data(),1,a.size(),h)!=a.size())break;Rec R;R.keep=g.get("keep",.12);R.r=Rng::fast(hd[0]);R.grp=hd[0]%251;Rng r=Rng::of(hd[0]);State s=G.initial();
      for(uint32_t i=0;i<hd[1]&&!s.status;i++){Act x{a[i*3],a[i*3+1],a[i*3+2]};State b=s;R.before(G,s,x,r,s.wins<9);G.step(s,x,r);R.after(b,s);}if(s.status){R.done(s);flush(R,s);}}}
  else{double sec=atof(pos[1].c_str());uint32_t from=strtoul(pos[2].c_str(),0,10);std::atomic<int>next{0};c.train=true;std::vector<State>pool;std::atomic<int>lates{0};double lateP=g.get("late",0),keepL=g.get("keepL",.03),openP=g.get("open",0),keepF=g.get("keep",.03),keepO=g.get("keepO",keepF);
    for(int t=0;t<T;t++)th.emplace_back([&]{Policy P(&N,c,o);Game&G=P.G;while(since(t0)<sec){int i=next++;Rec R;R.pol=&P;R.lam=g.get("lam",.9);R.keep=g.get("keep",.03);R.r=Rng::fast(from+i+77);R.grp=(from+i)%251;Rng r=Rng::fast(from+i);P.rng=Rng::fast(from+i+99);State s=G.initial();
        double mode=Rng::fast(from+i+5)(0);int stop=mode<openP?17:99;bool late=false;if(mode>=openP&&mode<openP+lateP){std::lock_guard<std::mutex>l(mu);if(pool.size()>=20){s=pool[(size_t)(P.rng(0)*pool.size())];late=true;}}bool saved=late;R.keep=stop<99?keepO:late?keepL:keepF;while(!s.status&&s.wins<stop){if(!saved&&s.wins==72&&s.phase==BAR){saved=true;std::lock_guard<std::mutex>l(mu);if(pool.size()<3000)pool.push_back(s);else pool[(size_t)(P.rng(0)*3000)]=s;}Act a=P.choose(s);State b=s;R.before(G,s,a,r,false);G.step(s,a,r);R.after(b,s);}R.done(s);if(stop<99)opens++;else if(late)lates++;else fulls++,fclear+=s.status==CLEAR;flush(R,s);}});
    for(auto&x:th)x.join();}
  fclose(fm);fclose(fw);printf("{\"runs\":%d,\"clear\":%.4f,\"mrows\":%zu,\"wrows\":%zu,\"sec\":%.1f}\n",runs,fulls?(double)fclear/fulls:(double)clear/runs,nm,nw,since(t0));}
