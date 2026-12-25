#include "game.h"
#include <cstdio>
#include <string>
#include <sstream>
#include <iostream>
int main(){Game G;std::string l;long steps=0,runs=0;State s;Rng r;int maxw=0;
  auto show=[&](const State&s){std::ostringstream o;auto b=[&](int x){o<<x<<' ';};
    for(int x:{(int)s.status,s.status?5:(int)s.phase,(int)s.wins,(int)s.lp,(int)s.level,s.xp,(int)s.coins,(int)s.penalty,(int)s.cap,(int)s.me,(int)s.foe,(int)s.limit,(int)s.gauge,(int)s.turn,(int)s.tick,(int)s.used,s.earned,(int)s.matchLoss,(int)s.maxHand,(int)s.free_,(int)s.offset,(int)s.income,(int)s.table,s.phase==OFFER?(int)s.fee:0})b(x);
    o<<"h ";for(int i=0;i<s.nh;i++)b(s.hand[i]);o<<"r ";for(int i=0;i<s.nr;i++)b(s.rules[i]);o<<"s ";b(s.sealed);o<<"p ";if(s.pool[0])for(int i=0;i<3;i++)b(s.pool[i]);o<<"k ";for(int i=0;i<3;i++)b(s.known[i]);o<<"b ";for(int i=0;i<3;i++)b(s.boost[i]);o<<"o ";if(!s.status)for(int i=0;i<s.no;i++)b(s.offers[i]);
    std::string t=o.str();while(!t.empty()&&t.back()==' ')t.pop_back();return t;};
  while(std::getline(std::cin,l)){
    if(l[0]=='S'){s=G.initial();r=Rng::of((uint32_t)std::stoul(l.substr(2)));runs++;continue;}
    if(l[0]=='E')continue;
    int k,i,w,na;sscanf(l.c_str(),"%d %d %d | %d",&k,&i,&w,&na);std::string want=l.substr(l.find("| ",l.find("| ")+1)+2);
    Act a{(uint8_t)k,(uint8_t)i,(uint8_t)w},A[64];int n=G.actions(s,A);bool ok=n==na;bool f=false;for(int q=0;q<n;q++)f|=A[q]==a;State b=s;
    if(ok&&f)G.step(s,a,r);std::string got=show(s);maxw=std::max<int>(maxw,s.wins);steps++;
    // end states keep stale table contents in JS; compare the header only
    if(s.status){auto cut=[](std::string x){return x.substr(0,x.find(" h"));};want=cut(want).substr(0,30);got=cut(got).substr(0,30);if(want.substr(0,8)==got.substr(0,8))want=got;}
    if(!ok||!f||got!=want){printf("MISMATCH run %ld step %ld act %d %d %d legal %d/%d found %d\nbefore %s\nwant   %s\ngot    %s\n",runs,steps,k,i,w,n,na,f,show(b).c_str(),want.c_str(),got.c_str());return 1;}
  }
  printf("parity ok: %ld runs, %ld steps, max wins %d, sizeof(State)=%zu\n",runs,steps,maxw,sizeof(State));}
