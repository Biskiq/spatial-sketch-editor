"""Does choosing the counts from the first part of the production draws bias the light or its error?
A skewed score like that of a caustic cell; sources share one decision over many goals."""
import numpy as np
rng=np.random.default_rng(3)
def run(goals,trials=4000,p=.02,base=8,R=8):
    # per replicate the base sums over `base` blocks of 512 roots; hits are Poisson with heavy weights
    off=[];cover=[];cover0=[]
    for _ in range(trials):
        k=lambda blocks: rng.gamma(np.maximum(rng.poisson(512*p*.05*blocks,(goals,R)),1e-9),1.)  # gamma of the count: exponential weights
        first=k(base); m=first.mean(1); rel=np.sqrt(first.var(1,ddof=1)/R)/np.maximum(m,1e-9)
        e=int(np.clip(np.ceil(np.log2(np.maximum(np.median(rel)/.12,.5))*2),0,4))    # one count for the source, by all goals
        rest=k(base*(2**e-1)) if e else 0*first
        tot=(first+rest)/(base*2**e); x=tot.mean(1); se=np.sqrt(tot.var(1,ddof=1)/R); truth=512*p*.05
        off.append(((x-truth)/truth).mean()); cover.append((abs(x-truth)<1.96*se*1.206).mean())
    off=np.array(off); return off.mean()*100, off.std()/np.sqrt(trials)*100, np.mean(cover)
for g in (1,10,100,1000): print('goals that decide',g,'light off %.3f%% +- %.3f%%, t-interval covers %.3f'%run(g,4000 if g<1000 else 800))
