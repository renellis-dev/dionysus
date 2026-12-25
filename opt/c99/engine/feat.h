#pragma once
#include "game.h"
#include "net.h"
// ---- in-match net. Heads: P(match lost), P(lost by >=10), further permanent cap loss /10, coins at the end /500, xp earned by the end /100.
enum{M_TABLE=0,M_LP=4,M_RANK=8,M_UNL=38,M_BOOST=46,M_WINS=54,M_LIMIT,M_LEVEL,M_FREE,M_MAXH,M_OFF1,M_OFF2,M_INC,M_RETRY,M_MSTAT=64,
  M_M=64,M_L=96,M_MS=128,M_LS,M_FRAC,M_ME,M_CAP,M_NH,M_OVER,M_LIV0,M_LIV1,M_BAD0,M_BAD1,M_C4,M_C1,M_C100,M_C200,M_C300,M_PEN,M_LOSS,M_EARN,M_PCHK,M_COST,
  M_GAUGE=152,M_HAND=160,M_USE=190,M_DRAW=200,M_TYPE=203,M_RULE=206,M_USED=220,M_SEAL=224,M_MAX=234,M_IN=240};
static const int8_t RIDX[20]={-1,0,1,2,3,-1,-1,4,5,6,-1,7,8,9,10,11,-1,12,-1,13};
enum{TA=0,TB=1,TP=2}; // before a turn, before a shelf, rules accepted but not yet applied
static int matchStatic(const State&s,Feat&f){
  f.on(M_TABLE+s.table-1);f.on(M_LP+std::min<int>(3,s.lp));for(int k=1;k<11;k++)for(int r=2;r<=s.ranks[k];r++)f.on(M_RANK+(k-1)*3+r-2);
  for(int i=0;i<s.nu;i++)f.on(M_UNL+s.unlocked[i]-5);for(uint64_t m=s.bonus;m;m&=m-1){int d=SOUL[__builtin_ctzll(m)].drink;if(d)f.on(M_BOOST+d-5);}
  f.add(M_WINS,s.wins);f.add(M_LIMIT,s.limit/2);f.add(M_LEVEL,s.level);f.add(M_FREE,s.free_);f.add(M_MAXH,s.maxHand);if(s.offset<0)f.on(M_OFF1);if(s.offset<-3)f.on(M_OFF2);if(s.income>1)f.on(M_INC);if(s.attempt)f.on(M_RETRY);return 0;}
struct Dyn{int me,cap,foe,gauge,coins,pen,mloss,earn,nd,pchk;}; // pchk: expected extra checks x2
static void matchDyn(const State&s,const Dyn&d,const int16_t*h,int nh,int type,Feat&f){
  int m=std::max(0,d.cap-d.me),l=std::max(0,s.limit-d.foe);
  f.on(M_M+std::min(31,m));f.on(M_L+std::min(31,l));f.add(M_MS,m);f.add(M_LS,l);f.add(M_FRAC,d.foe*200/s.limit);f.add(M_ME,d.me);f.add(M_CAP,d.cap);
  int c[11]={0},lv[4]={0};for(int i=0;i<nh;i++){int v=h[i];if(v<=10)c[v]++;else lv[v/100-1]+=v%10;}
  // 101..104 liver new, 201.. buzz new, 301.. liver aged, 401.. buzz aged
  f.add(M_LIV0,lv[0]);f.add(M_BAD0,lv[1]);f.add(M_LIV1,lv[2]);f.add(M_BAD1,lv[3]);
  f.add(M_NH,nh);f.add(M_OVER,nh+d.nd-s.maxHand);
  f.add(M_C4,d.coins/4);f.add(M_C1,d.coins);if(d.coins<100)f.on(M_C100);if(d.coins<200)f.on(M_C200);if(d.coins<300)f.on(M_C300);
  f.add(M_PEN,d.pen);f.add(M_LOSS,d.mloss);f.add(M_EARN,d.earn);f.add(M_PCHK,d.pchk);f.on(M_GAUGE+std::min(7,d.gauge));
  for(int k=1;k<11;k++)if(c[k]){f.on(M_HAND+(k-1)*3);if(c[k]>1)f.on(M_HAND+(k-1)*3+1);if(c[k]>2)f.on(M_HAND+(k-1)*3+2);
    int r=0;for(int i=s.ranks[k]-1;i>=0;i--){int g=GATE[k][i];if(d.me>=(k==9?std::max(0,g+d.cap):std::max(0,g+s.offset))){r=i+1;break;}}f.add(M_USE+k-1,r);}
  f.on(M_DRAW+d.nd);f.on(M_TYPE+type);}
static Dyn dynOf(const State&s){return {s.me,s.cap,s.foe,s.gauge,s.coins,s.penalty,s.matchLoss,s.earned,0,0};}
static void shelfFeat(const State&s,int used,int coins,bool pre,Feat&f){
  Dyn d=dynOf(s);d.coins=coins;matchDyn(s,d,s.hand,s.nh,pre?TP:TB,f);for(int i=0;i<s.nr;i++)f.on(M_RULE+RIDX[s.rules[i]]);
  if(used)f.on(M_USED+std::min(4,used)-1);for(int k=1;k<11;k++)if(s.sealed>>k&1)f.on(M_SEAL+k-1);
  int fr=s.free_+(s.nr>0);f.add(M_COST,std::max(0,used+1-fr)*s.multi());}
// The hand right after a cup, before random draws. Mirrors Game::apply.
static void leafFeat(const State&s,Act a,int lv,const Out&x,int coins,Feat&f){
  int16_t h[24];int n=0,nd=0,pc=0;bool used=a.k==0;
  if(a.k==K){for(int i=0;i<lv-1;i++)h[n++]=1;}
  else{for(int i=0;i<s.nh;i++){int v=s.hand[i];if(!used&&v==a.k){used=true;continue;}if(v<300)h[n++]=v>100?v+200:v;}
    if(a.k==X){if(lv==4)h[n++]=1;pc=lv==1?0:lv==2?1:2;}
    for(int i=0;i<x.nm;i++){if(BONUS[x.mine[i]])h[n++]=BONUS[x.mine[i]];for(int z=0;z<s.nd&&n<20;z++)h[n++]=100+s.doping[z];nd++;}}
  Dyn d{x.me,x.cap,x.foe,s.gauge+x.fam*s.multi(),coins,s.penalty,s.matchLoss+s.cap-x.cap,s.earned+std::max(0,x.me-s.me),nd,pc};
  matchDyn(s,d,h,n,TA,f);}
// ---- run net. Head: P(clear). arrival = back at the bar, offers not yet seen; otherwise ready to start with the souls held.
enum{W_WINS=0,W_LP=99,W_LEVEL=103,W_OWN=123,W_BON=177,W_XP=231,W_COINS,W_C1,W_PEN,W_CAP,W_TRIP,W_ARR,W_TOAST,W_RETRY,W_FRESH,W_OVER,W_WS,W_NOWN,W_C100,W_C200,W_IN=256};
static void runFeat(const State&s,bool arrival,bool toast,Feat&f){
  f.on(W_WINS+std::min<int>(98,s.wins));f.on(W_LP+std::min<int>(3,s.lp));f.on(W_LEVEL+s.level-1);for(uint64_t m=s.owned;m;m&=m-1)f.on(W_OWN+__builtin_ctzll(m));for(uint64_t m=s.bonus;m;m&=m-1)f.on(W_BON+__builtin_ctzll(m));
  int x=s.xp;for(int i=1;i<20;i++){if(x<PLAYER[i].xp)break;x-=PLAYER[i].xp;}f.add(W_XP,s.level<20?x:0);
  f.add(W_COINS,s.coins/4);f.add(W_C1,s.coins);if(s.coins<100)f.on(W_C100);if(s.coins<200)f.on(W_C200);f.add(W_PEN,s.penalty);f.add(W_CAP,s.cap);if(s.tripAttempt>=0)f.on(W_TRIP);
  if(arrival)f.on(W_ARR);if(toast)f.on(W_TOAST);if(s.attempt)f.on(W_RETRY);
  const Round&r=ROUND[std::min<int>(98,s.wins)];if(r.internal>=2&&r.internal>s.topInternal)f.on(W_FRESH);f.add(W_WS,s.wins);f.add(W_NOWN,__builtin_popcountll(s.owned));}
static void scales(FILE*h){ // SCALE arrays for the trainer
  std::vector<float>a(M_IN,1),b(W_IN,1);a[M_WINS]=99;a[M_LIMIT]=100;a[M_LEVEL]=20;a[M_FREE]=4;a[M_MAXH]=10;a[M_MS]=50;a[M_LS]=128;a[M_FRAC]=200;a[M_ME]=50;a[M_CAP]=99;a[M_NH]=10;a[M_OVER]=2;
  a[M_LIV0]=a[M_LIV1]=a[M_BAD0]=a[M_BAD1]=4;a[M_C4]=250;a[M_C1]=255;a[M_PEN]=40;a[M_LOSS]=20;a[M_EARN]=200;a[M_PCHK]=2;a[M_COST]=4;for(int k=0;k<10;k++)a[M_USE+k]=4;
  b[W_XP]=100;b[W_COINS]=250;b[W_C1]=255;b[W_PEN]=40;b[W_CAP]=99;b[W_WS]=99;b[W_NOWN]=41;
  fwrite(a.data(),4,M_IN,h);fwrite(b.data(),4,W_IN,h);}
