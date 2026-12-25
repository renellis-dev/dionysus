# python train.py <m|w> <in.bin> <A> <B> <epochs> <files...>   (GPU). Weights: header I,A,B,O then w1,b1,w2,b2,w3,b3 as float32.
import sys,time,struct,json,glob,os,numpy as np,torch,torch.nn as nn,torch.nn.functional as F
DEV='cuda' if torch.cuda.is_available() else 'cpu'
kind,out,A,B,ep=sys.argv[1],sys.argv[2],int(sys.argv[3]),int(sys.argv[4]),float(sys.argv[5]);files=sum([sorted(glob.glob(f)) for f in sys.argv[6:]],[])
sc=np.fromfile(os.environ.get('SCALES','/content/scales'),np.float32);MI,WI=240,256;I=MI if kind=='m' else WI;O=5 if kind=='m' else 1;extra=6 if kind=='m' else 4;TD=int(os.environ.get('TD',0));MIX=float(os.environ.get('MIX',1))
S=torch.tensor(sc[:MI] if kind=='m' else sc[MI:]).to(DEV);torch.manual_seed(int(os.environ.get('SEED',1)))
X=torch.cat([torch.from_numpy(np.fromfile(f,np.uint8).reshape(-1,I+extra)) for f in files]).to(DEV)
val=X[:,-1]%12==0;tr,va=X[~val],X[val];n=len(tr);BS=min(16384,max(1024,n//200))
net=nn.Sequential(nn.Linear(I,A),nn.ReLU(),nn.Linear(A,B),nn.ReLU(),nn.Linear(B,O)).to(DEV)
init=os.environ.get('INIT')
def flat():return [net[0].weight.T/S[:,None],net[0].bias,net[2].weight.T,net[2].bias,net[4].weight.T,net[4].bias]
if init and os.path.exists(init):
    b=open(init,'rb').read();h=struct.unpack('4i',b[:16])
    if h==(I,A,B,O):
        p=torch.tensor(np.frombuffer(b[16:],np.float32).copy()).to(DEV);i=0
        with torch.no_grad():
            for l,(a,c) in zip((net[0],net[2],net[4]),((I,A),(A,B),(B,O))):
                w=p[i:i+a*c].view(a,c);i+=a*c
                if a==I and l is net[0]:w=w*S[:,None]
                l.weight.copy_(w.T);l.bias.copy_(p[i:i+c]);i+=c
        print('init from',init)
def loss(b,parts=False):
    x=b[:,:I].float()/S;y=b[:,I:].float();o=net(x)
    if kind=='w':
        if TD:return F.binary_cross_entropy_with_logits(o[:,0],y[:,2]/250)
        w=b[:,:99].float().argmax(1).float();fr=((y[:,1]-w)/(99-w)).clamp(0,1)
        return F.binary_cross_entropy_with_logits(o[:,0],MIX*y[:,0]+(1-MIX)*fr)
    L=y[:,0];l0=F.binary_cross_entropy_with_logits(o[:,0],L);w=1-L
    l1=(F.binary_cross_entropy_with_logits(o[:,1],y[:,1],reduction='none')*L).mean()
    r=[(F.mse_loss(o[:,k],t,reduction='none')*w).mean() for k,t in ((2,y[:,2]/10),(3,y[:,3]*4/500),(4,y[:,4]/100))]
    return (l0,l1,*r) if parts else l0+.3*l1+.5*sum(r)
steps=int(ep*(n//BS+1));opt=torch.optim.AdamW(net.parameters(),1e-3,weight_decay=float(os.environ.get('WD',.02 if kind=='w' else .002)))
sch=torch.optim.lr_scheduler.OneCycleLR(opt,float(os.environ.get('LR',4e-3)),total_steps=steps+1,pct_start=.15);t=time.time();ema=[p.detach().clone() for p in net.parameters()]
best=1e9;bs=None;k=0;chk=max(1,steps//8)
def ev():
    with torch.no_grad():
        if kind=='w':return [torch.stack([loss(b) for b in va.split(1<<18)]).mean().item()]
        return torch.tensor([[v.item() for v in loss(b,True)] for b in va.split(1<<18)]).mean(0).tolist()
perm=None
for s in range(steps):
    if perm is None or k+BS>n:perm=torch.randperm(n,device=DEV);k=0
    l=loss(tr[perm[k:k+BS]]);k+=BS;opt.zero_grad();l.backward();opt.step();sch.step()
    with torch.no_grad():torch._foreach_lerp_(ema,list(net.parameters()),max(.005,1/(1+s/3)))
    if (s+1)%chk==0 or s==steps-1:
        cur=[p.detach().clone() for p in net.parameters()]
        with torch.no_grad():
            for p,q in zip(net.parameters(),ema):p.copy_(q)
        e=ev();tot=e[0]+(0 if kind=='w' else .3*e[1]+.5*sum(e[2:]))
        if tot<best:best=tot;be=e;bs=[p.detach().cpu().numpy().copy() for p in flat()]
        with torch.no_grad():
            for p,q in zip(net.parameters(),cur):p.copy_(q)
with open(out,'wb') as f:
    f.write(struct.pack('4i',I,A,B,O));[f.write(np.ascontiguousarray(b,np.float32).tobytes()) for b in bs]
p=va[:,I].float().mean().item();H=-(p*np.log(p+1e-9)+(1-p)*np.log(1-p+1e-9))
print(kind,'rows',n,'val',len(va),'label',round(p,4),'H',round(H,4),'val',[round(x,4) for x in be],'sec',round(time.time()-t,1),flush=True)
