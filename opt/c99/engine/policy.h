#pragma once
#include "feat.h"
struct Nets{Net M,W;bool load(const std::string&d){return M.load(d+"/M.bin")&&W.load(d+"/W.bin");}};
static inline float lgt(float p){p=std::min(.99999f,std::max(1e-5f,p));return std::log(p/(1-p));}
// Run value of each way this match can end, tabulated over coins and experience.
struct Stake{
  static constexpr int NC=6,NX=7;static constexpr float CG[NC]={0,100,250,450,700,999},XG[NX]={0,25,50,80,120,170,240};
  State key;bool set=false;float ww[NC][NX],wl[NC][NX],kp=0;int pen0=0,nx=1;bool last=false,dead=false;
  bool same(const State&s)const{return set&&key.wins==s.wins&&key.lp==s.lp&&key.xp==s.xp&&key.attempt==s.attempt&&key.owned==s.owned&&key.topInternal==s.topInternal;}
  static float interp(const float t[NC][NX],float c,float x,int nx){
    int i=0;while(i<NC-2&&c>CG[i+1])i++;float a=std::min(1.f,std::max(0.f,(c-CG[i])/(CG[i+1]-CG[i])));
    if(nx==1)return t[i][0]*(1-a)+t[i+1][0]*a;
    int j=0;while(j<NX-2&&x>XG[j+1])j++;float b=std::min(1.f,std::max(0.f,(x-XG[j])/(XG[j+1]-XG[j])));
    return (t[i][j]*(1-a)+t[i+1][j]*a)*(1-b)+(t[i][j+1]*(1-a)+t[i+1][j+1]*a)*b;}
  float win(float c,float x,float pen)const{return last?1:sig(interp(ww,c,x,nx)-kp*(pen-pen0));}
  float loss(float c,float x,float pen,float over,float trip)const{return dead?0:sig(interp(wl,c,x,nx)-kp*(pen-pen0))*(1-over*trip);}
};
struct Cfg{int depth=2,nodes=60;bool train=false;float epsBar=0,epsToast=0,temp=0;int toast=2;};
struct Policy{
  Game G;const Nets*N;Cfg c;Stake st;Rng rng=Rng::fast(1);
  alignas(64) float acc[256];uint64_t evals=0;
  struct Ent{uint64_t k;float v;uint32_t g;};std::vector<Ent>tab=std::vector<Ent>(4096,Ent{0,0,0});uint32_t gen=1;int left=0;
  State memo;Act memoA;bool hasMemo=false;float memoV=0;bool explored=false;float barBest=0;int barTick=-1;
  Policy(const Nets*n,Cfg c_={},Opt o={}):N(n),c(c_){G.o=o;}
  float W(const State&s,bool arr,bool toast=false){Feat f;runFeat(s,arr,toast,f);alignas(64) float a[256];float o[4];N->W.base(f,a);N->W.out(a,o);evals++;return o[0];}
  // State at the bar after this match, before offers are seen.
  State after(const State&s,bool win,int coins,int earned,int pen)const{State q=s;q.coins=coins;q.penalty=pen;q.xp=s.xp+earned;int lv=Game::levelFor(q.xp);q.lp+=PLAYER[lv-1].lp-PLAYER[s.level-1].lp;q.level=lv;
    if(win){q.wins++;q.attempt=0;}else{q.lp--;q.attempt++;}q.bonus=0;q.matchLoss=0;q.tripAttempt=-1;G.spec(q);return q;}
  void stake(const State&s){
    if(st.same(s))return;st.key=s;st.set=true;st.pen0=s.penalty;st.nx=s.level<20?Stake::NX:1;st.last=s.wins>=98;st.dead=s.lp==0;
    for(int i=0;i<Stake::NC;i++)for(int j=0;j<st.nx;j++){if(!st.last)st.ww[i][j]=W(after(s,true,Stake::CG[i],Stake::XG[j],s.penalty),true);if(!st.dead)st.wl[i][j]=W(after(s,false,Stake::CG[i],Stake::XG[j],s.penalty),true);}
    st.kp=0;if(!st.last){float a=0;for(int d:{4,8}){a+=(W(after(s,true,600,40,s.penalty),true)-W(after(s,true,600,40,s.penalty+d),true))/d;}st.kp=std::max(.004f,a/2);}}
  float value(const float*o,const State&s,int coins,int earned,int pen){
    float pl=sig(o[0]);float w=st.win(std::min(999.f,std::max((float)0,o[3]*500)),std::max((float)earned,o[4]*100),pen+std::max(0.f,o[2]*10));
    return (1-pl)*w+(st.dead?0:pl*st.loss(coins,earned,pen,sig(o[1]),G.o.trip));}
  void prime(const State&s){stake(s);Feat f;matchStatic(s,f);N->M.base(f,acc);}
  float eval(const Feat&f,const State&s,int coins,int earned,int pen){alignas(64) float a[256];float o[8];memcpy(a,acc,N->M.A*4);N->M.add(f,a);N->M.out(a,o);evals++;return value(o,s,coins,earned,pen);}
  static void tieFeat(const State&s,Act a,int lv,const Out&x,int coins,Feat&f){int16_t h[24];int n=0;if(a.k==K)for(int i=0;i<lv-1;i++)h[n++]=1;else{bool u=a.k==0;for(int i=0;i<s.nh;i++){if(!u&&s.hand[i]==a.k){u=true;continue;}h[n++]=s.hand[i];}}
    matchDyn(s,{0,x.cap,0,0,coins,s.penalty,s.matchLoss+s.cap-x.cap,s.earned+std::max(0,x.me-s.me),0,0},h,n,TA,f);}
  float leaf(const State&s,Act a,int lv,const Out&x,int coins){
    int e=s.earned+std::max(0,x.me-s.me);
    if(x.res==LOSE)return st.loss(coins,e,s.penalty,x.me-x.cap>=10,G.o.trip);
    if(x.res!=CONT){int g=std::min(999,coins+s.income*Game::payout(s)*(2*(x.foe+x.me)+(x.res==WIN&&x.foe>=s.limit+10?5*(x.foe-s.limit):0)));
      if(x.res==WIN)return st.win(g,e,s.penalty);if(x.cap<=0)return 0;Feat f;tieFeat(s,a,lv,x,g,f);return eval(f,s,g,e,s.penalty);}
    Feat f;leafFeat(s,a,lv,x,coins,f);return eval(f,s,coins,e,s.penalty);}
  static uint64_t mix(uint64_t h,uint64_t v){h=(h^v)*0x9E3779B97F4A7C15ull;return h^(h>>29);}
  struct Rep{Act a;float v;};
  float cup(const State&s,int depth,Act*best,std::vector<Rep>*rep){
    left--;uint8_t w[6][3];int nw=G.worlds(s,w);Act A[72];int n=G.actions(s,A);
    uint64_t ctx=mix(mix(mix(mix(s.me,s.cap),s.coins),s.penalty),s.nd?s.doping[0]*16+s.nd:0);for(int i=0;i<s.nh;i++)ctx=mix(ctx,s.hand[i]+1);
    int ids[72],m=0;float bv=-1;Act ba{};
    for(int q=0;q<n;q++){Act a=A[q];bool prep=a.k==C||a.k==R||a.k==B||a.k==H||a.k==DG||a.k==T;
      if(prep){if(depth<=0||(left<=0&&!rep))continue;if(a.k==C&&nw==1)continue;if(a.k==R&&s.me==0)continue;if(a.k==DG&&s.nd)continue;if(a.k==T&&s.nh<2)continue;}
      int id=a.k*4096+((a.k==R||a.k==DG||a.k==T)?0:s.known[a.i]*200+s.boost[a.i])*2+a.w;bool dup=false;for(int i=0;i<m;i++)dup|=ids[i]==id;if(dup)continue;ids[m++]=id;
      double v=0;
      if(a.k==T){int S=3;for(int i=0;i<S;i++){State t=s;G.step(t,a,rng);v+=cup(t,0,nullptr,nullptr)/S;}}
      else if(prep){Prep x[24];int k=G.prepare(s,a,x);for(int i=0;i<k;i++)v+=x[i].p*(x[i].s.cap<=0?0:cup(x[i].s,depth-1,nullptr,nullptr));}
      else{Out x[18];int k=G.settle(s,a,x),lv=a.k?Game::rank(s,a.k):1,coins=s.coins-(a.k?Game::tax(s):0);
        for(int i=0;i<k;i++){uint64_t h=mix(mix(ctx,(uint64_t)a.k<<40|(uint64_t)(uint16_t)x[i].me<<24|(uint64_t)(uint16_t)x[i].foe<<4|x[i].fam),(uint64_t)x[i].cap<<8|(x[i].nm>0?x[i].mine[0]:0)<<4|(x[i].nm>1?x[i].mine[1]:0));
          Ent&e=tab[h&4095];if(e.g!=gen||e.k!=h){e.k=h;e.g=gen;e.v=leaf(s,a,lv,x[i],coins);}v+=x[i].p*e.v;}}
      if(rep)rep->push_back({a,(float)v});if(v>bv){bv=v;ba=a;}}
    if(best)*best=ba;return bv;}
  float cupTop(const State&s,Act*b,std::vector<Rep>*rep=nullptr){gen++;left=c.nodes;return cup(s,c.depth,b,rep);}
  float shelfV(const State&s,int used,int coins,bool pre){Feat f;shelfFeat(s,used,coins,pre,f);return eval(f,s,coins,s.earned,s.penalty);}
  // Value of being offered a fresh rule with `coins` in hand, swapping optimally.
  float offerV(const State&s,int coins,float slope){Offer x[144];int n=G.poolRules(s,s.nr>1,x);float v[144];double z=0,V=0;
    for(int i=0;i<n;i++){State t=s;Game::setOffer(t,x[i]);v[i]=shelfV(t,0,coins,true);z+=x[i].w;V+=x[i].w*v[i];}V/=z;
    for(int it=0;it<4;it++){double t=0;for(int i=0;i<n;i++)t+=x[i].w*(coins>=x[i].price?std::max<double>(v[i],V-slope*x[i].price):v[i]);V=t/z;}return V;}
  void discard(const State&s,Act*A,int n,std::vector<Rep>&r){
    for(int i=0;i<n;i++){State t=s;int v=A[i].i*100+A[i].w;for(int q=0;q<t.nh;q++)if(t.hand[q]==v){for(int j=q;j+1<t.nh;j++)t.hand[j]=t.hand[j+1];t.nh--;break;}Game::gain(t,20);
      float b=-1;if(t.nh>t.maxHand&&t.nh<=t.maxHand+4){Act X[24];int k=G.actions(t,X);std::vector<Rep>u;discard(t,X,k,u);for(auto&e:u)b=std::max(b,e.v);}
      else{Feat f;matchDyn(t,dynOf(t),t.hand,t.nh,TA,f);b=eval(f,t,t.coins,t.earned,t.penalty);}
      r.push_back({A[i],b});}}
  void rate(const State&s,std::vector<Rep>&r){ // every distinct action with its value
    r.clear();Act A[72];int n=G.actions(s,A);
    if(s.phase==BAR){rateBar(s,A,n,r);return;}
    prime(s);
    if(s.phase==CUP){Act b;cupTop(s,&b,&r);return;}
    if(s.phase==DISCARD){discard(s,A,n,r);return;}
    if(s.phase==OFFER){r.push_back({A[0],shelfV(s,0,s.coins,true)});if(n>1){int k=s.coins-s.fee;float sl=std::max(0.f,(shelfV(s,0,s.coins,true)-shelfV(s,0,std::max(0,s.coins-200),true))/200);r.push_back({A[1],offerV(s,k,sl)});}return;}
    State q=s;G.gain(q,G.reward(s));q.phase=CUP;q.tick++;Act b;float v=cupTop(q,&b);memo=q;memoA=b;memoV=v;hasMemo=true;r.push_back({A[0],v});
    if(n>1)r.push_back({A[1],shelfV(s,s.used+1,s.coins-Game::costRack(s),false)});}
  bool toastRule(const State&s){return c.toast==1||(c.toast==2&&s.level>5&&s.cap>25);}
  void rateBar(const State&s,Act*A,int n,std::vector<Rep>&r){ // best final basket for each first purchase
    int k=n-2;bool t=toastRule(s);float now=sig(W(s,false,t));r.push_back({{(uint8_t)(t?1:0),0,0},now});
    for(int i=0;i<k;i++){float b=-1;for(int m=0;m<1<<k;m++){if(!(m>>i&1))continue;State q=s;bool ok=true;for(int j=0;j<k&&ok;j++)if(m>>j&1){if(SOUL[A[j].i].cost>q.coins)ok=false;else G.buy(q,A[j].i);}if(ok)b=std::max(b,sig(W(q,false,t)));}r.push_back({A[i],b});}}
  Act choose(const State&s){
    if(s.phase==CUP){if(hasMemo&&!memcmp(&memo,&s,sizeof s)){hasMemo=false;return memoA;}prime(s);Act b;cupTop(s,&b);return b;}
    static thread_local std::vector<Rep>r;rate(s,r);int b=0;for(int i=1;i<(int)r.size();i++)if(r[i].v>r[b].v)b=i;Act a=r[b].a;
    if(s.phase==BAR&&c.train){if(barTick!=s.wins*8+s.attempt){barTick=s.wins*8+s.attempt;explored=false;barBest=r[b].v;}Act g=a;if(rng(0)<c.epsBar)a=r[(int)(rng(0)*r.size())].a;if(a.k!=2&&rng(0)<c.epsToast)a.k^=1;explored|=a.k!=g.k||a.i!=g.i;}
    return a;}
};
constexpr float Stake::CG[],Stake::XG[];
