// 事后独立复查评分。不使用 Runner，不给续打策略看暗杯，不合并相同动作。
#include "policy.h"
#include <stdexcept>
#define REQUIRE(x) do {if (!(x)) throw std::runtime_error(#x);} while(0)
#include <iostream>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>
#include <array>
using namespace std;
constexpr uint32_t A=3710000000u;
int main(int argc,char**argv){
    Nets nets;REQUIRE(argc==2&&nets.load(argv[1]));
    ifstream roots("main/roots.tsv"),scores("main/scores.tsv");
    ofstream events("main/changed.tsv");
    events<<"id\trep\tpool\tworld\tactHF\tactHS\tfirstHF\tfirstHS\twinHF\twinHS\tstepsHF\tstepsHS\n";
    string line;getline(roots,line);getline(scores,line);
    int cnt[4][5]={},diff[2][2]={},unequal=0,paired=0,immediate=0,ambig=0,repeat=0;
    for(int i=0;i<500;i++){
        int ri,run,offers,step,rd,trn,lp,mm,fm,na;uint32_t origin;string pool;
        REQUIRE(roots>>ri>>run>>origin>>offers>>step>>rd>>trn>>lp>>mm>>fm>>pool>>na);
        Policy opening(&nets);opening.rng=Rng::fast(uint64_t(A+2000000+run)<<32);
        Rng g=Rng::of(origin);State x=opening.G.initial();
        for(int t=0;t<step;t++)opening.G.step(x,opening.choose(x),g);
        REQUIRE(ri==i&&x.phase==CUP&&x.wins+1==rd&&x.turn==trn&&x.cap-x.me==mm&&x.limit-x.foe==fm);
        REQUIRE(x.lp==0&&x.known[0]==0&&x.known[1]==0&&x.known[2]==0);
        array<int,3> layout{x.pool[0],x.pool[1],x.pool[2]};
        vector<array<int,3>> decks;
        do{decks.push_back(layout);}while(next_permutation(layout.begin(),layout.end()));
        repeat+=decks.size()==3;
        for(int q=0;q<64;q++){
            int ii,rep,w,h,act[4],win[4],steps[4]={};uint32_t seed;double value[4];int first[4];
            REQUIRE(scores>>ii>>rep>>seed>>w>>h);
            auto rng=Rng::fast(uint64_t(A+7000000+512*i+q)<<32);
            REQUIRE(ii==i&&q==rep&&seed==A+5000000+512*i+q&&w==int(rng(0)*decks.size())&&decks[w][0]==h);
            ambig+=decks[w][1]!=decks[w][2];
            for(int k=0;k<4;k++){
                REQUIRE(scores>>act[k]>>win[k]>>value[k]);
                Policy p(&nets);p.rng=Rng::fast(uint64_t(A+6000000+i*512+q)<<32);Rng t=Rng::of(seed);
                State s=x; if(k>=2)s.known[0]=h;
                Act a{uint8_t(act[k]/10),uint8_t(act[k]%10),0};
                // 从仅带本组可见信息的结算分布取出实况对应的一块，条件化后按用带规则抽样。
                int pos=0,num=0;
                for(int j=0;j<int(decks.size());j++)if(k<2||decks[j][0]==h){
                    if(j<w)pos++;
                    num++;
                }
                Out outcomes[18];int n=p.G.settle(s,a,outcomes);
                REQUIRE(num>0&&n%num==0);
                int size=n/num;double mass=0;
                for(int j=pos*size;j<(pos+1)*size;j++)mass+=outcomes[j].p;
                REQUIRE(abs(mass*num-1)<1.e-12);
                t.at(s);s.tick++;double u=t(42)*mass;int j=pos*size;
                while(j+1<(pos+1)*size&&u>=outcomes[j].p){u-=outcomes[j].p;j++;}
                first[k]=int(outcomes[j].res);cnt[k][first[k]]++;
                p.G.apply(s,a,outcomes[j],t);
                while(!s.status&&s.wins==x.wins){
                    REQUIRE(++steps[k]<200000);
                    p.G.step(s,p.choose(s),t);
                }
                REQUIRE((s.wins>x.wins)==win[k]);
                double val=win[k]?sig(p.W(s,true)):0;
                REQUIRE(abs(val-value[k])<1.e-10);
                cnt[k][4]+=!win[k];
            }
            for(int k:{0,2}){
                diff[k/2][0]+=!win[k]&&win[k+1];
                diff[k/2][1]+=win[k]&&!win[k+1];
            }
            if(act[2]!=act[3]){
                unequal++;paired+=win[2]&&win[3];immediate+=first[2]==WIN&&first[3]==WIN;
            }
            if(win[2]!=win[3]){
                events<<i<<'\t'<<q<<'\t'<<pool<<'\t'<<decks[w][0]<<','<<decks[w][1]<<','<<decks[w][2];
                for(auto ar:{act,first,win,steps})events<<'\t'<<ar[2]<<'\t'<<ar[3];
                events<<'\n';
            }
        }
    }
    cout<<"保留各自可见信息，不复用同招，四组共128000个胜负和估值逐个吻合。\n";
    cout<<"两种酒的起点 "<<repeat<<"/500，提示后仍有两种排列的情境 "<<ambig<<"/32000\n";
    for(int k=0;k<4;k++){
        cout<<array<string,4>{"BF","BS","HF","HS"}[k]<<" 首步 继续 胜 平 败，及最终败";
        for(int c:cnt[k])cout<<' '<<c;
        cout<<'\n';
    }
    for(int k=0;k<2;k++)cout<<(k?"有提示":"无提示")<<" 搜索由负转胜 "<<diff[k][0]<<" 由胜转负 "<<diff[k][1]<<'\n';
    cout<<"有提示改招 "<<unequal<<" 其中都胜 "<<paired<<" 其中都首步胜 "<<immediate<<'\n';
}
