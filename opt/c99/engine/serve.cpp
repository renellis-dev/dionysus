// Move server on stdin/stdout. a line of integers in, "k i w value ms searched rolls" out.
#include "search.h"
#include <iostream>
#include <sstream>
#include <string>
static bool parse(const std::string&l,State&s,double&ms,int&id){
  std::istringstream in(l);auto g=[&]{long long v;if(!(in>>v))throw 0;return v;};
  auto list=[&](auto&&put,int cap){int n=g();if(n<0||n>cap)throw 0;for(int i=0;i<n;i++)put(i,g());return n;};
  try{
    s=State();id=g();ms=g();s.phase=(Phase)g();s.wins=g();s.lp=g();s.level=g();s.xp=g();s.earned=g();s.coins=g();s.penalty=g();s.matchLoss=g();s.attempt=g();s.topInternal=g();s.table=g();s.tripAttempt=g()?0:-1;s.lastWon=g();
    s.cap=g();s.me=g();s.foe=g();s.limit=g();s.gauge=g();s.turn=g();s.used=g();s.maxHand=g();s.free_=g();s.offset=g();s.income=g();s.extra=g();s.kiss=g();s.heaven=g();s.fee=g();
    list([&](int,long long v){if(v<0||v>=NS)throw 0;s.owned|=1ull<<v;},NS);list([&](int,long long v){if(v<0||v>=NS)throw 0;s.bonus|=1ull<<v;},NS);
    s.no=list([&](int i,long long v){if(v<0||v>=NS)throw 0;s.offers[i]=v;},4);s.nh=list([&](int i,long long v){s.hand[i]=v;},18);s.nr=list([&](int i,long long v){s.rules[i]=v;},2);
    list([&](int,long long v){s.sealed|=1<<v;},10);list([&](int i,long long v){s.pool[i]=v;},3);list([&](int i,long long v){s.known[i]=v;},3);list([&](int i,long long v){s.boost[i]=v;},3);s.nd=list([&](int i,long long v){s.doping[i]=v;},9);
    s.nu=list([&](int i,long long v){s.unlocked[i]=v;},8);list([&](int i,long long v){s.ranks[i]=v;},11);
    if(s.phase>DISCARD||s.wins<0||s.wins>98||s.level<1||s.level>20||s.table<1||s.table>4)throw 0;return true;
  }catch(int){return false;}}
int main(int ac,char**av){
  std::ios::sync_with_stdio(false);Nets N;if(ac<2||!N.load(av[1])){std::cout<<"bad nets"<<std::endl;return 1;}
  Cfg c;SCfg q;Search Z(&N,c,q);uint64_t r=0;std::cout<<"ready"<<std::endl;std::string l;std::vector<Policy::Rep>v;
  while(std::getline(std::cin,l)){State s;double ms;int id=0;
    if(!parse(l,s,ms,id)){std::cout<<id<<" bad"<<std::endl;continue;}
    auto t=std::chrono::steady_clock::now();Z.c.ms=ms;Z.sr=Rng::fast(id*7919ull+17);Z.P.hasMemo=false;uint64_t s0=Z.searched;r=Z.rolls;
    Act A[72];int n=Z.P.G.actions(s,A);Act a=n==1?A[0]:Z.choose(s);Z.P.hasMemo=false;float w=s.phase==BAR?sig(Z.P.W(s,false,false)):-1;
    std::cout<<id<<' '<<(int)a.k<<' '<<(int)a.i<<' '<<(int)a.w<<' '<<w<<' '<<std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now()-t).count()<<' '<<(Z.searched>s0)<<' '<<(Z.rolls-r)<<std::endl;}
}
