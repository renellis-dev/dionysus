// Sparse-input float MLP: In -> A -> B -> Out, ReLU. Inputs are small integers; training divides by SCALE[j].
#pragma once
#include <cstdio>
#include <cstdlib>
#include <vector>
#include <new>
#include <string>
#include <immintrin.h>
struct Feat{uint16_t j[160];uint8_t v[160];int n=0;inline void add(int i,int x){if(x>0){j[n]=i;v[n++]=x>255?255:x;}}inline void on(int i){j[n]=i;v[n++]=1;}};
struct Net{
  int I=0,A=0,B=0,O=0;float*w1=nullptr,*b1,*w2,*b2,*w3,*b3;   // w1[I][A], w2[A][B], w3[B][O]
  bool load(const std::string&f){FILE*h=fopen(f.c_str(),"rb");if(!h)return false;int d[4];if(fread(d,4,4,h)!=4)return false;I=d[0];A=d[1];B=d[2];O=d[3];
    size_t n=(size_t)I*A+A+A*B+B+B*O+O;float*p=(float*)::operator new((n*4+127)/64*64,std::align_val_t(64));std::vector<float>t(n);if(fread(t.data(),4,n,h)!=n)return false;fclose(h);
    memcpy(p,t.data(),n*4);w1=p;b1=p+(size_t)I*A;w2=b1+A;b2=w2+A*B;w3=b2+B;b3=w3+B*O;return true;}
  void base(const Feat&f,float*acc)const{memcpy(acc,b1,A*4);add(f,acc);}
  void add(const Feat&f,float*acc)const{for(int q=0;q<f.n;q++){const float*w=w1+(size_t)f.j[q]*A;__m512 v=_mm512_set1_ps(f.v[q]);for(int i=0;i<A;i+=16)_mm512_storeu_ps(acc+i,_mm512_fmadd_ps(v,_mm512_loadu_ps(w+i),_mm512_loadu_ps(acc+i)));}}
  void out(const float*acc,float*o)const{alignas(64) float h[128];memcpy(h,b2,B*4);
    for(int i=0;i<A;i++)if(acc[i]>0){__m512 v=_mm512_set1_ps(acc[i]);const float*w=w2+i*B;for(int j=0;j<B;j+=16)_mm512_store_ps(h+j,_mm512_fmadd_ps(v,_mm512_loadu_ps(w+j),_mm512_load_ps(h+j)));}
    for(int k=0;k<O;k++)o[k]=b3[k];
    for(int j=0;j<B;j++)if(h[j]>0)for(int k=0;k<O;k++)o[k]+=h[j]*w3[j*O+k];}
};
static inline float sig(float x){return 1/(1+std::exp(-x));}
