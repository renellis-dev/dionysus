// 一趟一局面。两种信息条件 × 首步快选/固定预算搜索。后续用 c99 的默认快策略。
#include "search.h"
#include <array>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <sstream>
#include <string>
#include <thread>
#include <atomic>
#include <map>
#include <stdexcept>
using namespace std;
constexpr int budget=360, reps=64;
static void ck(bool b,const char*m){ if(!b)throw runtime_error(m); }
uint32_t origin;
uint32_t seed(int stream,int index,int r=0){
    ck(index>=0 && index<10000 && r>=0 && r<512,"seed index");
    return origin+stream*1000000u+(stream<3?index:512*index+r);
}
// 原始 fast(s+1) 等于 fast(s) 跳过一抽，故为不同流间隔至少 2^32 抽。
Rng independentFast(uint32_t k){return Rng::fast(uint64_t(k)<<32);}
vector<Act> direct(const Game&g,const State&s){
    Act a[72];int n=g.actions(s,a); vector<Act> out;
    for(int j=0;j<n;j++){
        auto k=a[j].k;
        if(k==P||k==D||k==L||k==X||k==K)out.push_back(a[j]);
    }
    sort(out.begin(),out.end(),[](Act a,Act b){return a.k!=b.k?a.k<b.k:a.i<b.i;});
    return out;
}
int code(Act a){return a.k*10+a.i;}
struct Root {State s;int run=0,offers=0,step=0;};
Root collect(const Nets& n,int run){
    Policy p(&n);State s=p.G.initial();Rng g=Rng::of(seed(0,run));
    Rng pick=independentFast(seed(1,run)); p.rng=independentFast(seed(2,run));
    Root x;x.run=run;
    for(int j=0;!s.status && s.wins<11;j++){
        ck(j<200000,"opening overrun");
        bool rack=s.phase==RACK;
        Act a=p.choose(s);p.G.step(s,a,g);
        // 只在首次进入 CUP 的时刻取样，不看本手后续结果。
        if(rack && s.phase==CUP && !s.lp && s.pool[0]!=s.pool[2] && direct(p.G,s).size()>=6){
            for(int k=0;k<3;k++)ck(!s.known[k] && s.boost[k]==1,"not blind");
            x.offers++;
            if(pick(0)*x.offers<1){x.s=s;x.step=j+1;}
        }
    }
    return x;
}
void reset(Policy&p,uint32_t r){
    p.rng=independentFast(r);p.st.set=false;p.hasMemo=false;
}
double prior(Policy&p,const State&s,Act a){
    Out x[18];int n=p.G.settle(s,a,x);
    double v=0,z=0;
    for(int j=0;j<n;j++){
        v+=x[j].p*p.leaf(s,a,a.k?Game::rank(s,a.k):1,x[j],s.coins-(a.k?Game::tax(s):0));z+=x[j].p;
    }
    ck(abs(z-1)<1.e-10 && isfinite(v),"leaf check");return v;
}
struct Pick {Act fast{},deep{};};
struct Result {string choices,scores,roots;};
struct Runner {
    Search z;Policy follow;ostringstream choices,scores,roots;
    int index;bool reverse;
    Runner(const Nets& n,int i,bool rev):z(&n,Cfg{},SCfg{}),follow(&n),index(i),reverse(rev){
        z.c.turns=2;z.c.n0=10;
        choices<<setprecision(15);scores<<setprecision(12);
    }
    // 只接收公共状态。同一提示分支内的选择不依赖隐藏排列或评分带。
    Pick decide(State s,const vector<Act>&actions,int hint){
        if(hint)s.known[0]=hint; // 免费观察，未调用出牌函数。
        ck(actions==direct(z.P.G,s),"arm action change");
        const int m=actions.size(), per=budget/m;
        ck(m>=6 && m<=15 && budget%m==0,"budget");
        auto start=z.rolls;
        z.P.st.set=false;z.P.prime(s);
        vector<double> fast(m),total(m);
        for(int ii=0;ii<m;ii++){
            int i=reverse?m-1-ii:ii;
            Act a=actions[i];fast[i]=prior(z.P,s,a);
            for(int b=0;b<per;b++){
                int number=per*a.i+b;
                reset(z.R,seed(4,index,number));
                // 只用 search.h 的 rollout，不走按时限淘汰的 Search::choose。
                total[i]+=z.rollout(s,a,seed(3,index,number));
            }
        }
        ck(z.rolls-start==budget,"wrong count");
        Pick x;double fv=-1,dv=-1;
        for(int i=0;i<m;i++){
            auto a=actions[i];
            // 同种操作、同样已知性的位置等价。合并样本，避免挑中由抽样噪声产生的赢家。
            double sum=0;int cnt=0,first=i;
            for(int j=0;j<m;j++)if(a.k==actions[j].k && s.known[a.i]==s.known[actions[j].i]){
                ck(abs(fast[j]-fast[i])<1e-8,"broken symmetry");
                first=min(first,j);sum+=total[j];cnt+=per;
            }
            double post=(sum+z.c.n0*fast[first])/(cnt+z.c.n0);
            if(fast[first]>fv+1e-12){fv=fast[first];x.fast=a;}
            if(post>dv+1e-12){dv=post;x.deep=a;}
            choices<<index<<'\t'<<hint<<'\t'<<code(a)<<'\t'<<per<<'\t'<<fast[i]<<'\t'<<total[i]<<'\t'<<post<<'\n';
        }
        return x;
    }
    struct Score {int win;double value;};
    Score play(State s,Act a,int rep){
        int w=s.wins;Rng tape=Rng::of(seed(5,index,rep));reset(follow,seed(6,index,rep));
        follow.G.step(s,a,tape);
        for(int t=0;!s.status&&s.wins==w;t++){
            ck(t<200000,"continuation overrun");
            ck(s.lp==0,"unexpected extra life");
            follow.G.step(s,follow.choose(s),tape);
        }
        if(s.wins>w){ck(s.phase==BAR,"win phase");return {1,sig(follow.W(s,true))};}
        ck(s.status==LOSS||s.status==COLLAPSE,"unexpected ending");return {0,0};
    }
    Result execute(const Root& root){
        const State&s=root.s;uint8_t w[6][3];int nw=z.P.G.worlds(s,w);
        ck(nw==3||nw==6,"bad pool");
        auto acts=direct(z.P.G,s);
        roots<<index<<'\t'<<root.run<<'\t'<<seed(0,root.run)<<'\t'<<root.offers<<'\t'<<root.step<<'\t'
             <<1+s.wins<<'\t'<<s.turn<<'\t'<<int(s.lp)<<'\t'<<s.cap-s.me<<'\t'<<s.limit-s.foe<<'\t'
             <<int(s.pool[0])<<','<<int(s.pool[1])<<','<<int(s.pool[2])<<'\t'<<acts.size()<<'\n';
        map<int,Pick> choicesByHint;
        choicesByHint[0]=decide(s,acts,0);
        for(int d:s.pool)if(!choicesByHint.count(d))choicesByHint[d]=decide(s,acts,d);
        for(int rep=0;rep<reps;rep++){
            // 确定决策表之后，才在评分带上抽取实况。四组按同一个排列结算。
            Rng gen=independentFast(seed(7,index,rep));int world=int(nw*gen(0));
            int obs=w[world][0]; Pick blind=choicesByHint.at(0),peek=choicesByHint.at(obs);
            Act a[4]={blind.fast,blind.deep,peek.fast,peek.deep};
            State real=s;memcpy(real.known,w[world],3);
            uint8_t check[6][3];ck(follow.G.worlds(real,check)==1,"not a unique scoring world");
            scores<<index<<'\t'<<rep<<'\t'<<seed(5,index,rep)<<'\t'<<world<<'\t'<<obs;
            map<int,Score> done;
            for(int j=0;j<4;j++){
                int k=reverse?3-j:j;
                if(!done.count(code(a[k])))done[code(a[k])]=play(real,a[k],rep);
            }
            for(Act act:a){
                Score q=done.at(code(act));scores<<'\t'<<code(act)<<'\t'<<q.win<<'\t'<<q.value;
            }
            scores<<'\n';
        }
        return {choices.str(),scores.str(),roots.str()};
    }
};
int main(int argc,char**argv){
    ck(argc>=7,"args nets directory base n workers offset [reverse]");
    Nets nets;ck(nets.load(argv[1]),"nets");
    string path=argv[2];origin=stoul(argv[3]);int n=stoi(argv[4]),threads=stoi(argv[5]),offset=stoi(argv[6]);
    bool rev=argc>7;
    ck(threads>0 && threads<=6 && offset+n<=500 && n>0 && offset>=0,"limits");
    // 依生成种子顺序入组。复查 offset 时重建相同前缀，不另抽。
    vector<Root> pool;int r=0;
    while(int(pool.size())<offset+n){
        Root root=collect(nets,r++);
        if(root.offers)pool.push_back(root);
    }
    ofstream choices(path+"/choices.tsv"),scores(path+"/scores.tsv"),roots(path+"/roots.tsv");
    ck(choices.good()&&scores.good()&&roots.good(),"output");
    choices<<"id\thint\taction\tn\tprior\tsum\tpost\n";
    scores<<"id\trep\tseed\tworld\tpeek\tBF_a\tBF_win\tBF_W\tBS_a\tBS_win\tBS_W\tHF_a\tHF_win\tHF_W\tHS_a\tHS_win\tHS_W\n";
    roots<<"id\trun\tseed\teligible\tstep\tround\tturn\tlp\tme_margin\tfoe_margin\tpool\tactions\n";
    atomic<int> next{offset};vector<thread> workers;vector<Result> out(n);
    for(int t=0;t<threads;t++)workers.emplace_back([&](){
        for(;;){int i=next++;if(i>=offset+n)break;
            Runner x(nets,i,rev);out[i-offset]=x.execute(pool[i]);}
    });
    for(auto&t:workers)t.join();
    for(auto&res:out){choices<<res.choices;scores<<res.scores;roots<<res.roots;}
    cerr<<"sample size "<<n<<", runs up to "<<r<<", offset "<<offset<<", workers "<<threads<<", origin "<<origin<<"\n";
}
