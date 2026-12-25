// how likely the simulator's own drink-settling odds make what the real game did
#define main serve_main
#include "../engine/serve.cpp"
#undef main
#include <map>
int main(){Game G;std::string l;long n=0,miss=0,rnd=0;double ll=0,el=0,vl=0,zf=0,vf=0,zm=0,vm=0;std::map<int,std::array<double,8>>K;std::map<int,int>M;int shown=0,ends=0;double hi[10]={},hp[10]={},hn[10]={};
 while(std::getline(std::cin,l)){auto a=l.find('|'),b=l.find('|',a+1),c=l.find('|',b+1);State s;double ms;int id,k,i,me,foe;if(!parse(l.substr(0,a),s,ms,id)){M[-1]++;continue;}
  sscanf(l.c_str()+a+1,"%d %d",&k,&i);sscanf(l.c_str()+b+1,"%d %d",&me,&foe);Act ac;ac.k=k;ac.i=i;if(s.phase!=CUP){M[-2]++;continue;}
  Out x[18];int m=G.settle(s,ac,x);std::map<std::pair<int,int>,double>P;for(int q=0;q<m;q++)P[{x[q].me,x[q].foe}]+=x[q].p;n++;auto&t=K[k];t[0]++;if(foe>=s.limit&&!P.count({me,foe})){std::map<std::pair<int,int>,double>Q;for(auto&v:P)Q[{me,v.first.second}]+=v.second;P=Q;ends++;}
  auto f=P.find({me,foe});if(f==P.end()){miss++;t[1]++;if(shown++<40){printf("OUT k%d i%d real(%d,%d) from(%d,%d) cap%d lim%d rules%d,%d ",k,i,me,foe,s.me,s.foe,s.cap,s.limit,s.rules[0],s.rules[1]);for(auto&v:P)printf(" (%d,%d)%.2f",v.first.first,v.first.second,v.second);printf(" @%s\n",l.c_str()+c+1);}continue;}
  if(P.size()<2)continue;rnd++;t[2]++;double e=0,e2=0,mf=0,mf2=0,mm=0,mm2=0;for(auto&v:P){double p=v.second,g=std::log(p);e+=p*g;e2+=p*g*g;mf+=p*v.first.second;mf2+=p*v.first.second*v.first.second;mm+=p*v.first.first;mm2+=p*v.first.first*v.first.first;
    int h=std::min(9,(int)(p*10));hp[h]+=p;hn[h]++;hi[h]+=v.first==f->first;}
  ll+=std::log(f->second);el+=e;vl+=e2-e*e;zf+=foe-mf;vf+=mf2-mf*mf;zm+=me-mm;vm+=mm2-mm*mm;t[3]+=foe-mf;t[4]+=mf2-mf*mf;t[5]+=me-mm;t[6]+=mm2-mm*mm;}
 for(auto&m:M)printf("skipped %d: %d\n",m.first,m.second);
 printf("turns %ld, outcome impossible in simulator %ld, with >1 outcome %ld\n",n,miss,rnd);
 printf("match-ending turns judged on foe total only %d\n",ends);printf("log-likelihood %.1f, expected %.1f +- %.1f (z %.2f)\n",ll,el,std::sqrt(vl),(ll-el)/std::sqrt(vl));
 printf("foe total: real-minus-predicted per turn %.4f (z %.2f);  me: %.4f (z %.2f)\n",zf/rnd,zf/std::sqrt(vf),zm/rnd,zm/std::sqrt(vm));
 const char*nm[]={"P","C","D","R","B","L","X","G","H","K","T"};for(auto&v:K){auto&t=v.second;printf("%s: %.0f turns, impossible %.0f, random %.0f, foe z %.2f, me z %.2f\n",nm[v.first],t[0],t[1],t[2],t[3]/std::sqrt(std::max(1e-9,t[4])),t[5]/std::sqrt(std::max(1e-9,t[6])));}
 for(int h=0;h<10;h++)if(hn[h])printf("predicted %.3f  happened %.3f  (%.0f)\n",hp[h]/hn[h],hi[h]/hn[h],hn[h]);}
