// Native port of voyage.js for challenge mode + the v102 rule set. Same tape, same action order,
// same floating-point order; opt/c99/engine/parity.js replays JS trajectories step by step.
// Drinks are stored as id/10 (1..12). Hand cards keep the JS numbers.
#pragma once
#include <cstdint>
#include <cstring>
#include <cmath>
#include <algorithm>
#include "tables.h"
enum Phase:uint8_t{BAR,OFFER,RACK,CUP,DISCARD,END};
enum Status:uint8_t{LIVE,CLEAR,LOSS,TRIP,COLLAPSE,LIMIT};
enum Res:uint8_t{CONT,WIN,TIE,LOSE};
enum Kind:uint8_t{P=0,C,D,R,B,L,X,DG,H,K,T};   // card id == kind
struct Opt{double coin=.5,trip=.5,unique=.8;int lateHand=0;};
struct Act{uint8_t k=0,i=0,w=0;bool operator==(const Act&o)const{return k==o.k&&i==o.i&&w==o.w;}};
// BAR: k=0 begin,1 toast,2 buy soul i. OFFER: 0 accept,1 swap. RACK: 0 lock,1 reroll. DISCARD: i = hand value/100, w = value%100.
static inline uint32_t hsh(uint32_t n){n=(n^(n>>16))*0x7feb352du;n=(n^(n>>15))*0x846ca68bu;return n^(n>>16);}
struct State{
  uint64_t owned=0,bonus=0;
  int32_t xp=0,earned=0;
  int16_t coins=300,limit=9,foe=0,fee=0,penalty=0,matchLoss=0,turn=0,tick=0;
  int16_t me=0,cap=15,wins=0,attempt=0,restarts=0;
  int16_t tripAttempt=-1,tripTurn=0,tripRestarts=0;
  int16_t hand[20];
  uint8_t nh=0,level=1,lp=0,maxHand=2,free_=1,income=1,extra=0,gauge=0,used=0,kiss=0,heaven=0,topInternal=1,table=1;
  int8_t offset=0;
  uint8_t rules[2]={0,0},nr=0;uint16_t sealed=0;
  uint8_t pool[3]={0,0,0},known[3]={0,0,0},boost[3]={1,1,1},doping[9],nd=0;
  uint8_t unlocked[8],nu=0,ranks[11],offers[4],no=0;
  Phase phase=BAR;Status status=LIVE;uint8_t lastWon=0;
  uint16_t losses=0;
  State(){memset(hand,0,sizeof hand);memset(doping,0,sizeof doping);memset(unlocked,0,sizeof unlocked);memset(offers,0,sizeof offers);for(auto&r:ranks)r=1;}
  bool has(int r)const{return (nr>0&&rules[0]==r)||(nr>1&&rules[1]==r);}
  int multi()const{return has(1)?2:has(2)?3:1;}
  int count(int c)const{int n=0;for(int i=0;i<nh;i++)n+=hand[i]==c;return n;}
};
// Either the JS tape (addressed by state) or a fast stream for search. Search never sees a seed.
struct Rng{
  bool tape=false;uint32_t seed=0,turn=0,phase=0;uint64_t x=88172645463325252ull;
  static Rng fast(uint64_t s){Rng r;r.x=s*0x9E3779B97F4A7C15ull+0x1234567;for(int i=0;i<3;i++)r.next();return r;}
  static Rng of(uint32_t s){Rng r;r.tape=true;r.seed=s;return r;}
  uint64_t next(){x+=0x9E3779B97F4A7C15ull;uint64_t z=x;z=(z^(z>>30))*0xBF58476D1CE4E5B9ull;z=(z^(z>>27))*0x94D049BB133111EBull;return z^(z>>31);}
  void at(const State&s){if(tape)addr(s.wins,s.attempt,s.restarts,s.turn,s.tick);}
  void addr(int wins,int attempt,int restarts,int trn,int tick){
    uint32_t m=hsh(hsh(hsh(seed^0x6ae34d15u)^(uint32_t)(5*1024+wins))^(uint32_t)attempt);
    turn=hsh(m^(uint32_t)(restarts*1024+trn));phase=tick;}
  double operator()(int lane,int i=0){
    if(!tape)return (next()>>11)*0x1.0p-53;
    return hsh(turn^hsh((uint32_t)(lane*65536+i+(lane==41?phase*256:0))))/4294967296.0;}
};
struct Row{uint8_t id;double w;};
struct Dist{Row r[14];int n=0;void add(int id,double w){if(!(w>0))return;for(int i=0;i<n;i++)if(r[i].id==id){r[i].w+=w;return;}r[n++]={(uint8_t)id,w};}
  int draw(double u)const{double z=0;for(int i=0;i<n;i++)z+=r[i].w;double v=u*z;for(int i=0;i<n;i++)if((v-=r[i].w)<0)return r[i].id;return r[n-1].id;}};
struct Out{double p;int16_t me,cap,foe;Res res;uint8_t mine[2],nm,fam;};
struct Prep{State s;double p;};
struct Offer{uint8_t a,b;int16_t price;double w;};

struct Game{
  Opt o;
  static bool allow8(int id){int p=PROOF[id];return p==5||p==9;}
  int plain(const State&s,int id)const{return id==12?std::min<int>(99,s.foe):PROOF[id];}
  int scaled(const State&s,int id,int boost)const{return std::min(99,plain(s,id)*s.multi()*boost);}
  int proof(const State&s,int id,int i)const{
    // A glass changed by Heaven or Hell takes blessings but not Double/Triple (14 of 14 live turns, 2026-12-25).
    if((id==3||id==4)&&(s.heaven>>i&1)&&(s.has(1)||s.has(2)))return std::min(99,plain(s,id)*(s.boost[i]?s.boost[i]:1));
    return scaled(s,id,s.boost[i]?s.boost[i]:1);}
  void spec(State&s)const{
    int cap=PLAYER[s.level-1].cap-s.penalty,hand=PLAYER[s.level-1].hand,fr=1,off=0,inc=1,ex=0;
    for(auto&r:s.ranks)r=1;
    for(uint64_t m=s.owned|s.bonus;m;m&=m-1){const Soul&d=SOUL[__builtin_ctzll(m)];
      cap+=d.cap;hand+=d.hand;fr+=d.free_;off+=d.offset;ex+=d.extra;inc*=d.mult;
      if(d.cards)for(int k=1;k<11;k++)if(d.cards>>k&1)s.ranks[k]=std::max<int>(s.ranks[k],d.cardRank);}
    if(o.lateHand&&s.wins>=53)hand=std::max(1,hand-o.lateHand);
    s.cap=std::max(1,std::min(99,cap)-s.matchLoss);s.maxHand=hand;s.free_=fr;s.offset=off;s.income=inc;s.extra=ex;
    s.limit=ROUND[std::min<int>(s.wins,98)].limit;}
  State initial()const{State s;spec(s);return s;}
  static int levelFor(int xp){int lv=1;for(int i=1;i<20;i++){xp-=PLAYER[i].xp;if(xp<0)break;lv++;}return lv;}
  static void gain(State&s,int c){s.coins=std::min(999,s.coins+c*s.income);}
  static int payout(const State&s){return s.has(1)?2:s.has(2)?3:1;}
  static int tax(const State&s){return s.has(19)?100*s.multi():0;}
  static int rank(const State&s,int k){
    if(k>10||(s.sealed>>k&1)||s.coins<tax(s))return 0;
    int ex=s.has(9)?20:0;
    for(int i=s.ranks[k]-1;i>=0;i--){int g=GATE[k][i];if(s.me>=std::max(0,(k==9?std::max(0,g+s.cap):g+s.offset)+ex))return i+1;}
    return 0;}
  bool eligible(const State&s,int i,bool won)const{const Soul&d=SOUL[i];
    if(d.cat!=1&&(s.owned>>i&1))return false;
    return d.cat!=2&&(d.loss!=0)!=won&&(d.parent<0||(s.owned>>d.parent&1));}
  void drops(State&s,bool won,Rng&r)const{
    s.no=0;
    if(!won){for(int i=0;i<NS;i++)if(eligible(s,i,false)&&SOUL[i].loss)s.offers[s.no++]=i;return;}
    uint64_t seen=0;
    for(int t=0;t<3;t++){
      int rare[NS],com[NS],a=0,b=0;
      for(int i=0;i<NS;i++)if(!(seen>>i&1)&&eligible(s,i,true)){if(SOUL[i].cat==0)rare[a++]=i;else com[b++]=i;}
      if(!a&&!b)break;
      int d;
      if(a&&(r(24,t)<o.unique||!b)){
        int gs[NS],gw[NS],n=0;
        for(int j=0;j<a;j++){int g=SOUL[rare[j]].series,q=0;while(q<n&&gs[q]!=g)q++;if(q==n){gs[n]=g;gw[n++]=0;}gw[q]=std::max<int>(gw[q],SOUL[rare[j]].weight);}
        double z=0;for(int q=0;q<n;q++)z+=gw[q];double v=r(25,t)*z;int g=gs[n-1];for(int q=0;q<n;q++)if((v-=gw[q])<0){g=gs[q];break;}
        int it[NS],m=0;for(int j=0;j<a;j++)if(SOUL[rare[j]].series==g)it[m++]=rare[j];
        d=it[(int)(r(26,t)*m)];
      }else d=com[(int)(r(27,t)*b)];
      s.offers[s.no++]=d;seen|=1ull<<d;}
  }
  static int baseDraw(const int16_t*h,int n,double u){double d=20,t=10;for(int i=0;i<n;i++){if(h[i]==2)d*=.7;if(h[i]==3)t*=.7;}double v=u*(70+d+t);return v<70?1:v<70+d?2:3;}
  void chance(const State&s,bool strong,Dist&out)const{
    out.n=0;bool sud=s.has(8);
    if(s.has(11)){out.add(strong?4:3,1);return;}
    int e[8],n=0;for(int i=0;i<s.nu;i++){int id=s.unlocked[i];if(!TRANSFORM[id]&&(sud?allow8(id):(PROOF[id]>=4)==strong))e[n++]=id;}
    int base[2],nb;if(sud){base[0]=2;base[1]=4;nb=2;}else if(strong){base[0]=2;nb=1;}else{base[0]=1;nb=1;if(s.has(3)){base[1]=3;nb=2;}}
    double bw=std::max(60,100-10*n),tot=0,sw[8];
    for(int i=0;i<n;i++){bool dbl=false;for(uint64_t m=s.bonus;m;m&=m-1)dbl|=SOUL[__builtin_ctzll(m)].drink==e[i];sw[i]=50*(dbl?2:1);tot+=sw[i];}
    tot=bw+tot;
    int tr[4][4],nt=0;
    for(int q=0;q<s.nr;q++){int k=s.rules[q];
      if(k==3){tr[nt][0]=2;tr[nt][1]=0;tr[nt][2]=3;tr[nt++][3]=30;}
      if(k==4){tr[nt][0]=1;tr[nt][1]=1;tr[nt][2]=4;tr[nt++][3]=20;tr[nt][0]=0;tr[nt][1]=1;tr[nt][2]=4;tr[nt++][3]=100;}}
    if(s.has(3)){tr[nt][0]=0;tr[nt][1]=1;tr[nt][2]=3;tr[nt++][3]=30;}
    auto put=[&](int id,double left){for(int q=0;q<nt;q++){if(id==tr[q][2]||(tr[q][0]==0&&tr[q][1]!=id)||(tr[q][0]==1&&tr[q][1]!=(int)strong))continue;
        out.add(tr[q][2],left*tr[q][3]/100);left*=1-tr[q][3]/100.0;}out.add(id,left);};
    for(int i=0;i<nb;i++)put(base[i],(bw/tot)/nb);
    for(int i=0;i<n;i++)put(e[i],sw[i]/tot);}
  void shelf(State&s,Rng&r)const{
    double v=r(15,s.used)*100;int i=0,t=0;while(i<3&&v>=(t+=DECK[i]))i++;
    Dist li,he;if(i<3)chance(s,false,li);if(i>0)chance(s,true,he);
    s.phase=RACK;for(int j=0;j<3;j++)s.pool[j]=(j<i?he:li).draw(r(16+j,s.used));
    std::sort(s.pool,s.pool+3);}
  static bool conflict(int a,int b){static const uint32_t g[5]={1u<<3|1u<<4|1u<<6|1u<<8|1u<<11,1u<<9|1u<<19,1u<<7|1u<<15,1u<<12|1u<<18,1u<<1|1u<<2};
    for(auto m:g)if((m>>a&1)&&(m>>b&1))return true;return false;}
  int poolRules(const State&s,bool force,Offer*out)const{
    const Table&t=TABLE[s.table];double f=(double)s.foe/s.limit;
    auto ok=[&](int id){return id!=5&&id!=10&&id!=16&&id!=6&&!(id==7&&s.nu<2);};
    auto w=[&](const RuleRow&x){return x.w*(x.scale==2&&f>=.5?2:x.scale==1?f:1);};
    Offer si[16],pr[128];int a=0,b=0;
    for(int i=0;i<t.ns;i++)if(ok(t.s[i].a))si[a++]={(uint8_t)t.s[i].a,0,t.s[i].price,w(t.s[i])};
    for(int i=0;i<t.np;i++){const RuleRow&d=t.p[i];
      if(d.a){if(ok(d.a)&&ok(d.b))pr[b++]={(uint8_t)d.a,(uint8_t)d.b,d.price,w(d)};continue;}
      int b0=b;double tot=0;
      for(int j=0;j<a;j++)for(int k=0;k<j;k++){if(conflict(si[k].a,si[j].a))continue;double ww=si[k].w*si[j].w;tot+=ww;
        pr[b++]={si[k].a,si[j].a,(int16_t)std::floor((si[k].price+si[j].price)*.7),ww};}
      for(int q=b0;q<b;q++)pr[q].w=w(d)*pr[q].w/tot;}
    double rate=b?(force?1:std::min(1.0,t.rate*f)):0;int n=0;
    auto fix=[&](Offer*x,int m,double p){if(p==0)return;double z=0;for(int i=0;i<m;i++)z+=x[i].w;for(int i=0;i<m;i++){out[n]=x[i];out[n++].w=x[i].w*p/z;}};
    fix(si,a,1-rate);fix(pr,b,rate);return n;}
  static void setOffer(State&s,const Offer&x){s.rules[0]=x.a;s.rules[1]=x.b;s.nr=x.b?2:1;s.fee=x.price;}
  static const Offer&pickOffer(const Offer*x,int n,double u){double z=0;for(int i=0;i<n;i++)z+=x[i].w;double v=u*z;for(int i=0;i<n;i++)if((v-=x[i].w)<0)return x[i];return x[n-1];}
  // The turn up to its first public choice. stop=true leaves the state just before the offer/shelf is drawn.
  void clearTurn(State&s)const{s.tick=0;s.turn++;s.nr=0;s.rules[0]=s.rules[1]=0;s.sealed=0;s.used=0;s.heaven=0;s.nd=0;for(int i=0;i<3;i++){s.known[i]=0;s.boost[i]=1;s.pool[i]=0;}}
  void startTurn(State&s,Rng&r)const{
    clearTurn(s);r.at(s);
    if(s.gauge>=3){s.gauge-=3;Offer x[144];int n=poolRules(s,false,x);setOffer(s,pickOffer(x,n,r(3)));s.phase=OFFER;}
    else shelf(s,r);}
  void randomize(State&s,Rng&r,int lane,bool sudden)const{
    int a[11]={1,2,3},n=3;for(int i=0;i<s.nu;i++){int id=s.unlocked[i],b=BONUS[id];if(TRANSFORM[id]||(sudden&&!allow8(id))||!b)continue;bool dup=false;for(int j=0;j<n;j++)dup|=a[j]==b;if(!dup)a[n++]=b;}
    for(int i=0;i<s.nh;i++)if(s.hand[i]<=10)s.hand[i]=a[(int)(r(lane,i)*n)];}
  void activate(State&s,Rng&r)const{
    if(s.has(7))randomize(s,r,8,s.nr==2&&s.rules[1]==7&&s.rules[0]==8);
    if(s.has(15)&&s.nh){int c[20],n=0;for(int i=0;i<s.nh;i++)if(!(s.hand[i]>200&&s.hand[i]%200<100))c[n++]=i;if(n)s.hand[c[(int)(r(9)*n)]]=201;}
    if(s.has(12)){int ids[11],u[11],n=0,m=0;uint16_t seen=0;
      for(int i=0;i<s.nh;i++){int x=s.hand[i];if(x<=10&&!(seen>>x&1)){seen|=1<<x;ids[n++]=x;}}
      for(int i=0;i<n;i++)if(rank(s,ids[i]))u[m++]=ids[i];
      if(n){int*a=m?u:ids,q=m?m:n;int keep=a[(int)(r(10)*q)];if(keep==1&&r(11)<1.0/3)keep=a[(int)(r(12)*q)];s.sealed=seen&~(1<<keep);}}
    shelf(s,r);}
  static int costRack(const State&s){int fr=s.free_+(s.phase!=OFFER&&s.nr>0);return std::max(0,s.used+1-fr)*ROUND[std::min<int>(s.wins,98)].reroll*s.multi();}
  int reward(const State&s)const{int g[3],sum=0;for(int i=0;i<3;i++){g[i]=scaled(s,s.pool[i],1);sum+=g[i]+5*SPECIAL[s.pool[i]];}
    int u=1+(g[1]!=g[0])+(g[2]!=g[0]&&g[2]!=g[1]);int v=u==1?sum*2:u==2?(int)std::trunc(sum*1.5):sum;return std::max(0,v)*(s.has(2)?3:payout(s));}
  int worlds(const State&s,uint8_t w[6][3])const{
    const uint8_t*a=s.pool;int n=0;
    for(int i=0;i<3;i++){if((i&&a[i]==a[i-1])||(s.known[0]&&a[i]!=s.known[0]))continue;
      int j=i==0?1:0,k=3-i-j,t[2]={j,k},m=a[j]==a[k]?1:2;
      for(int q=0;q<m;q++){int l=3-i-t[q];if((!s.known[1]||a[t[q]]==s.known[1])&&(!s.known[2]||a[l]==s.known[2])){w[n][0]=a[i];w[n][1]=a[t[q]];w[n++][2]=a[l];}}}
    return n;}
  int actions(const State&s,Act*out)const{
    int n=0;if(s.status)return 0;
    switch(s.phase){
      case BAR:for(int i=0;i<s.no;i++)if(SOUL[s.offers[i]].cost<=s.coins)out[n++]={2,s.offers[i],0};out[n++]={0,0,0};out[n++]={1,0,0};return n;
      case OFFER:out[n++]={0};if(s.coins>=s.fee)out[n++]={1};return n;
      case RACK:out[n++]={0};if(s.coins>=costRack(s))out[n++]={1};return n;
      case DISCARD:for(int i=0;i<s.nh;i++){bool d=false;for(int j=0;j<i;j++)d|=s.hand[j]==s.hand[i];if(!d)out[n++]={0,(uint8_t)(s.hand[i]/100),(uint8_t)(s.hand[i]%100)};}return n;
      default:break;}
    for(uint8_t i=0;i<3;i++)out[n++]={P,i,0};
    uint16_t seen=0;
    for(int q=0;q<s.nh;q++){int id=s.hand[q];if(id>10||(seen>>id&1))continue;seen|=1<<id;if(!rank(s,id))continue;uint8_t k=id;
      if(k==R||k==DG||k==T){out[n++]={k,0,0};continue;}
      for(uint8_t j=0;j<3;j++){if((k==C&&s.known[j])||(k==B&&s.boost[j]>=99))continue;
        if(k==H){out[n++]={k,j,0};out[n++]={k,j,1};continue;}out[n++]={k,j,0};}}
    return n;}
  static void pay(State&s,int id){if(!id)return;int t=tax(s);for(int i=0;i<s.nh;i++)if(s.hand[i]==id){for(int j=i;j+1<s.nh;j++)s.hand[j]=s.hand[j+1];s.nh--;break;}s.coins-=t;}
  // Public outcomes of C, R, B, H, G. T is resolved in step (random hand).
  int prepare(const State&s,Act a,Prep*out)const{
    uint8_t w[6][3];int nw=worlds(s,w),lv=rank(s,a.k),n=0;State q=s;pay(q,a.k);int i=a.i;
    if(a.k==B)q.boost[i]=std::min(99,q.boost[i]*(1+lv));
    if(a.k==C||a.k==B){
      int fr[2],nf=0;for(int j=0;j<3;j++)if(j!=i&&!s.known[j])fr[nf++]=j;
      static const double PR[4]={0,.3,.6,.9};double pr=a.k==C&&nf?PR[lv-1]:0;
      auto put=[&](const uint8_t*x,int j,double p){if(p==0)return;uint8_t kn[3]={s.known[0],s.known[1],s.known[2]};kn[i]=x[i];if(j>=0)kn[j]=x[j];
        for(int t=0;t<n;t++)if(!memcmp(out[t].s.known,kn,3)){out[t].p+=p/nw;return;}
        out[n].s=q;memcpy(out[n].s.known,kn,3);out[n++].p=0+p/nw;};
      for(int t=0;t<nw;t++){put(w[t],-1,1-pr);if(pr)for(int j=0;j<nf;j++)put(w[t],fr[j],pr/nf);}
      return n;}
    if(a.k==H){for(int t=0;t<nw;t++)for(int id=3;id<=4;id++){double p=(a.w==0)==(id==3)?o.coin:1-o.coin;if(p==0)continue;
        State&z=out[n].s;z=q;memcpy(z.pool,w[t],3);z.pool[i]=z.known[i]=id;z.boost[i]=1;std::sort(z.pool,z.pool+3);
        if(s.has(1)||s.has(2))z.heaven=s.heaven|1<<i;out[n++].p=p/nw;}
      return n;}
    if(a.k==R){q.me=std::max(0,q.me+COOL[lv-1][0]);int ls=COOL[lv-1][1];q.cap=std::max(0,q.cap+ls);q.penalty-=ls;}
    else if(a.k==DG)q.doping[q.nd++]=lv;
    out[0].s=q;out[0].p=1;return 1;}
  int settle(const State&s,Act a,Out*out)const{
    uint8_t w[6][3];int nw=worlds(s,w),n=0,i=a.i,j=(i+1)%3,l=(i+2)%3,lv=a.k==P?1:rank(s,a.k);
    bool d=a.k==D,kiss=a.k==K,sh=a.k==X;static const double BL[4]={.5,.7,.9,1},HF[4]={0,.1,.25,.5};
    double bell=a.k==L?BL[lv-1]:0,half=d?HF[lv-1]:0;int off=0,bad=0;
    for(int q=0;q<s.nh;q++){int v=s.hand[q];if(v>100){if(v%200>100)off-=v%10;else bad+=v%10;}}
    bool rev=s.has(13),last=s.has(14),bless=s.has(17);
    for(int t=0;t<nw;t++){
      int g[3];for(int q=0;q<3;q++)g[q]=proof(s,w[t][q],q);
      auto take=[&](int q){return g[q]<0?g[q]+bad:std::min(99,std::max(0,g[q]+off+bad));};
      int raw=d?take(j)+take(l):sh?0:take(i);
      auto br=[&](double p,int which,bool both,bool red){
        if(p<=0)return;int delta=red&&raw>0?raw/2:raw,me=std::max(0,s.me+(kiss?0:delta)),poured=both?g[j]+g[l]:g[which];
        int f=std::max(0,s.foe+(rev?-poured:poured));if(last&&f>=s.limit&&f<s.limit+10)f=std::max(0,s.limit-6);
        if(kiss&&raw>0)f=std::max(0,f+raw);
        int cap=s.cap;if(bless&&(kiss?0:delta)<=(rev?-poured:poured))cap=std::max(0,cap-10);
        Out&x=out[n++];x.p=p/nw;x.me=me;x.cap=cap;x.foe=f;x.res=me>=cap?(f>=s.limit?TIE:LOSE):f>=s.limit?WIN:CONT;
        x.nm=0;if(d){x.mine[0]=w[t][j];x.mine[1]=w[t][l];x.nm=2;}else if(!sh){x.mine[0]=w[t][i];x.nm=1;}x.fam=both?2:1;};
      if(d){br(1-half,i,false,false);br(half,i,false,true);}
      else{br(bell,j,true,false);br((1-bell)/2,j,false,false);br((1-bell)/2,l,false,false);}}
    return n;}
  static void end(State&s,Status x){s.status=x;s.phase=END;}
  void finish(State&s,const Out&x,Rng&r)const{
    bool won=x.res==WIN,over=x.foe>=s.limit+10;s.lastWon=won;
    if(x.res!=LOSE)gain(s,payout(s)*(2*(x.foe+x.me)+(over&&won?5*(x.foe-s.limit):0)));
    if(x.res==TIE){s.restarts++;if(s.cap<=0)return end(s,COLLAPSE);s.turn=s.me=s.foe=0;s.gauge=0;s.kiss=0;startTurn(s,r);return;}
    bool no=!s.lp;
    if(!won){s.losses++;if(!no&&x.me-x.cap>=10){s.tripAttempt=s.attempt;s.tripTurn=s.turn;s.tripRestarts=s.restarts;}if(!no)s.lp--;}
    s.xp+=s.earned;s.earned=0;int lv=levelFor(s.xp);s.lp+=PLAYER[lv-1].lp-PLAYER[s.level-1].lp;s.level=lv;
    if(!won&&no)return end(s,LOSS);
    if(won){s.wins++;s.attempt=0;if(s.wins>=99)return end(s,CLEAR);}else s.attempt++;
    s.phase=BAR;s.bonus=0;s.matchLoss=0;s.nr=0;s.rules[0]=s.rules[1]=0;s.nh=0;s.sealed=0;s.nd=0;s.heaven=0;
    for(int i=0;i<3;i++){s.pool[i]=s.known[i]=0;s.boost[i]=1;}
    s.me=s.foe=s.turn=s.tick=s.restarts=0;s.gauge=0;s.kiss=0;s.fee=0;spec(s);drops(s,won,r);}
  // Everything a cup changes before the next random draw. Returns the pre-draw hand length for baseDraw decay.
  void apply(State&s,Act a,const Out&x,Rng&r)const{
    int lv=a.k?rank(s,a.k):1,mult=s.multi();int me0=s.me,cap0=s.cap;pay(s,a.k);s.heaven=0;
    s.earned+=std::max(0,x.me-me0);s.matchLoss+=cap0-x.cap;s.me=x.me;s.foe=x.foe;s.cap=x.cap;s.gauge+=x.fam*mult;
    if(a.k==K){s.nh=0;s.kiss=1;}
    if(x.res!=CONT){if(x.res==TIE&&a.k==K){s.nh=lv-1;for(int i=0;i<s.nh;i++)s.hand[i]=1;}finish(s,x,r);return;}
    int n=0;for(int i=0;i<s.nh;i++){int v=s.hand[i];if(v<300)s.hand[n++]=v>100?v+200:v;}
    if(a.k==K){n=lv-1;for(int i=0;i<n;i++)s.hand[i]=1;}
    else{int e=n;static const double XP[4]={0,.5,1,1};
      if(a.k==X){if(lv==4)s.hand[n++]=1;if(r(36)<XP[lv-1])s.hand[n++]=1;}
      for(int i=0;i<x.nm;i++){int v=x.mine[i];if(BONUS[v])s.hand[n++]=BONUS[v];for(int z=0;z<s.nd&&n<18;z++)s.hand[n++]=100+s.doping[z];s.hand[n++]=baseDraw(s.hand,e,r(37,i));}}
    s.nh=n;s.nr=0;s.rules[0]=s.rules[1]=0;s.sealed=0;
    if(n>s.maxHand)s.phase=DISCARD;else startTurn(s,r);}
  void buy(State&s,int i)const{const Soul&d=SOUL[i];s.coins-=d.cost;int n=0;for(int q=0;q<s.no;q++)if(s.offers[q]!=i)s.offers[n++]=s.offers[q];s.no=n;
    if(d.cat==1)s.bonus|=1ull<<i;else{s.owned|=1ull<<i;if(d.drink)s.unlocked[s.nu++]=d.drink;}spec(s);}
  void enter(State&s,bool bar,Rng&r)const{
    s.no=0;s.matchLoss=0;spec(s);const Round&x=ROUND[std::min<int>(s.wins,98)];
    s.table=x.internal>=2&&x.internal>s.topInternal?4:x.table;s.topInternal=std::max<int>(s.topInternal,x.internal);
    s.me=s.foe=s.earned=bar;s.gauge=bar;s.kiss=0;s.turn=s.restarts=s.tick=0;s.nh=0;r.at(s);
    for(int i=0;i<PLAYER[s.level-1].initial;i++){int c=baseDraw(s.hand,s.nh,r(1,i));s.hand[s.nh++]=c;}
    for(int i=0;i<s.extra;i++)s.hand[s.nh++]=1+(int)(r(2,i)*3);
    if(s.nh>s.maxHand)s.nh=s.maxHand;startTurn(s,r);}
  void step(State&s,Act a,Rng&r)const{
    r.at(s);int tick0=s.tick;s.tick++;
    switch(s.phase){
      case BAR:
        if(a.k==2){buy(s,a.i);return;}
        if(s.tripAttempt>=0){Rng t=r;if(t.tape)t.addr(s.wins,s.tripAttempt,s.tripRestarts,s.tripTurn,tick0);s.tripAttempt=-1;double u=t(51);if(!t.tape)r.next();if(u<o.trip)return end(s,TRIP);}
        enter(s,a.k==1,r);return;
      case OFFER:
        if(a.k==1){Offer x[144];s.coins-=s.fee;int n=poolRules(s,s.nr>1,x);setOffer(s,pickOffer(x,n,r(6,tick0)));return;}
        s.tick=1;activate(s,r);return;
      case RACK:
        if(a.k==0){gain(s,reward(s));s.phase=CUP;return;}
        s.coins-=costRack(s);s.used++;shelf(s,r);return;
      case DISCARD:{int v=a.i*100+a.w;for(int i=0;i<s.nh;i++)if(s.hand[i]==v){for(int j=i;j+1<s.nh;j++)s.hand[j]=s.hand[j+1];s.nh--;break;}gain(s,20);if(s.nh<=s.maxHand)startTurn(s,r);return;}
      default:break;}
    if(a.k==T){static const double TP[4]={0,.25,.5,1};int lv=rank(s,10);pay(s,10);randomize(s,r,34+s.tick%8,s.has(8));if(r(35,s.tick)<TP[lv-1])s.hand[s.nh++]=1;return;}
    if(a.k==C||a.k==R||a.k==B||a.k==H||a.k==DG){Prep x[24];int n=prepare(s,a,x);double v=r(41);int q=n-1;for(int i=0;i<n;i++)if((v-=x[i].p)<0){q=i;break;}
      State t=x[q].s;s=t;if(s.cap<=0)end(s,COLLAPSE);return;}
    Out x[18];int n=settle(s,a,x);double v=r(42);int q=n-1;for(int i=0;i<n;i++)if((v-=x[i].p)<0){q=i;break;}
    apply(s,a,x[q],r);}
};
