// 用固定网络给饮酒前局面估价，不看实际选了哪杯、结果如何。运行见 run.sh。
#define main unused_server_main
#include "serve.cpp"
#undef main
#include <fstream>
#include <iomanip>
#include <stdexcept>

// 只有直接选单杯。分值是原策略的叶估分，不代表真实通关概率。
struct Matrix {
    uint8_t w[6][3];
    double u[6][3][3]{}; // 排列，我方选择，梵选择。梵在两杯中均匀随机是原规则。
    double mean(int h,int i) const {return (u[h][i][(i+1)%3]+u[h][i][(i+2)%3])*.5;}
    bool fill(Policy& p,const State&s) {
        if(s.phase!=CUP || s.heaven || p.G.worlds(s,w)!=6) return false;
        for(int j=0;j<3;j++) if(s.known[j] || s.boost[j]!=1 || s.pool[j]==12) return false;
        p.st.set=false;
        p.prime(s);
        for(int h=0;h<6;h++){
            State t=s;
            for(int j=0;j<3;j++) t.known[j]=w[h][j];
            for(uint8_t i=0;i<3;i++){
                Act a{P,i,0};
                Out x[18]; int n=p.G.settle(t,a,x);
                if(n!=2 || x[0].p!=.5 || x[1].p!=.5) throw std::runtime_error("unexpected settle");
                for(int r=0;r<2;r++) u[h][i][(i+1+r)%3]=p.leaf(t,a,1,x[r],s.coins);
            }
        }
        return true;
    }
    // 先在相同消息中平均，再选杯。-1 无消息，-2 全揭示，正值为指定酒种的位置。
    double value(int msg) const {
        double q[6][3]{};
        for(int h=0;h<6;h++){
            int g=0;
            if(msg==-2) g=h;
            if(msg>0) while(g<3 && w[h][g]!=msg) g++;
            if(msg>0 && g==3) throw std::runtime_error("missing signal");
            for(int i=0;i<3;i++) q[g][i]+=mean(h,i)/6;
        }
        double v=0;
        for(auto&r:q)v+=*std::max_element(r,r+3);
        return v;
    }
    // 对手看到我的选择。若查验位置公开，对手还看得到查了哪杯，但始终看不到结果。
    // 我方按随机对手选杯，同分均分。对手只能在他能区分的历史上选最不利的回应。
    double inspected(bool visible,bool adversarial) const {
        double table[3][3][3]{};
        for(int slot=0;slot<3;slot++)for(int h=0;h<6;h++){
            double q[3]{};
            for(int g=0;g<6;g++)if(w[g][slot]==w[h][slot])
                for(int i=0;i<3;i++) q[i]+=mean(g,i)/2;
            double best=*std::max_element(q,q+3);
            int count=0; for(double a:q) count+=(best-a<1e-12);
            for(int i=0;i<3;i++)if(best-q[i]<1e-12)
                for(int j=0;j<3;j++)if(i!=j)
                    table[visible?slot:0][i][j]+=u[h][i][j]/(18*count);
        }
        double v=0;
        for(auto& info:table)for(int i=0;i<3;i++){
            double a=info[i][(i+1)%3], b=info[i][(i+2)%3];
            v+=adversarial?std::min(a,b):.5*(a+b);
        }
        return v;
    }
};

int main(int argc,char**argv){
    Nets n;
    if(argc<3 || !n.load(argv[1])) return 1;
    Policy p(&n);
    std::cout<<"file\trow\tnear\tblind\todd\tpair_mean\tfull\tcheck_random\tcheck_public\tcheck_private\n";
    std::cout<<std::setprecision(14);
    for(int f=2;f<argc;f++){
        std::ifstream in(argv[f]); if(!in)return 2;
        std::string line; int row=0;
        while(std::getline(in,line)){
            ++row; State s; double ms; int id;
            if(!parse(line.substr(0,line.find('|')),s,ms,id))return 3;
            Matrix m; if(!m.fill(p,s)) continue;
            int odd=0, pair[3]{}, k=0, distinct=0;
            for(int j=0;j<3;j++){
                int z=0;
                for(int i=0;i<3;i++)z+=PROOF[s.pool[j]]==PROOF[s.pool[i]];
                if(z==1){odd=s.pool[j];distinct++;} else if(z==2)pair[k++]=s.pool[j];
            }
            if(distinct!=1 || k!=2)continue;
            if(BONUS[pair[0]]==BONUS[pair[1]])return 4;
            double blind=m.value(-1), full=m.value(-2), a=m.value(odd), b=(m.value(pair[0])+m.value(pair[1]))/2;
            double r=m.inspected(true,false), v=m.inspected(true,true), z=m.inspected(false,true);
            if(std::min({a,b,r})<blind-1e-10 || full+1e-10<std::max({a,b,r})
               || std::abs(r-z)>1e-10 || v>r+1e-10) return 5;
            std::cout<<argv[f]<<'\t'<<row<<'\t'<<(std::min(s.cap-s.me,s.limit-s.foe)<=9)<<'\t'
                    <<blind<<'\t'<<a<<'\t'<<b<<'\t'<<full<<'\t'<<r<<'\t'<<v<<'\t'<<z<<'\n';
        }
    }
    return 0;
}
