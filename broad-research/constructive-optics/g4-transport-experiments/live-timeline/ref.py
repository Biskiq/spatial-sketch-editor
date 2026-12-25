import sys
from PIL import Image, ImageChops
def load(p): return Image.open(p).convert("RGB")
def score(a,b):
    bins=[0]*256
    d=ImageChops.difference(a,b)
    # per-pixel max band avoided: pool bands
    for band in d.split():
        for v,n in enumerate(band.histogram()): bins[v]+=n
    tot=sum(bins); rms=(sum(v*v*n for v,n in enumerate(bins))/tot)**.5
    keep=tot*.99; seen=0; sq=0
    for v,n in enumerate(bins):
        t=min(n,keep-seen); seen+=t; sq+=v*v*t
        if seen>=keep: break
    mean=[sum(v*n for v,n in enumerate(ImageChops.subtract(a,b,1,128).getchannel(c).histogram()))/(a.width*a.height)-128 for c in range(3)]
    return rms,(sq/keep)**.5,mean
ref=load(sys.argv[1])
for p in sys.argv[2:]:
    im=load(p); out=[p]
    for k in (1,4,16):
        r,q,m=score(im.reduce(k),ref.reduce(k)); out.append(f"{k}px all {r:.2f} 99% {q:.2f}")
    out.append("bias "+" ".join(f"{x:+.2f}" for x in m)); print(" | ".join(out))
