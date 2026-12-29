"""Perspective drawing of the room. Glow, ripples, dust and colour are drawn, not solved."""
from layout import *
el,az=sun(281,11);d=sdir(el,az)
f1=lambda v:('%.1f'%v)
def clip(poly,fn):
    out=[]
    for i in range(len(poly)):
        a,b=poly[i],poly[(i+1)%len(poly)];fa,fb=fn(a),fn(b)
        if fa>=0:out.append(a)
        if fa*fb<0:out.append(a+(b-a)*fa/(fa-fb))
    return out
class Cam:
    def __init__(s,eye,at,w,h,f):
        s.e=np.array(eye,float);z=np.array(at,float)-s.e;s.z=z/np.linalg.norm(z)
        s.x=np.cross(s.z,[0,0,1]);s.x/=np.linalg.norm(s.x);s.y=np.cross(s.x,s.z);s.w,s.h,s.f=w,h,f
    def cc(s,p):q=np.asarray(p,float)-s.e;return np.array([q@s.x,q@s.y,q@s.z])
    def p2(s,c):return s.w/2+s.f*c[0]/c[2],s.h/2-s.f*c[1]/c[2]
    def pts(s,poly):
        c=clip([s.cc(p) for p in poly],lambda v:v[2]-.12);return [s.p2(v) for v in c]
    def poly(s,poly,**k):
        P=s.pts(poly)
        if len(P)<3:return ''
        return tag('polygon',points=' '.join(f1(a)+','+f1(b) for a,b in P),**k)
    def line(s,a,b,**k):
        ca,cb=s.cc(a),s.cc(b)
        if ca[2]<.12 and cb[2]<.12:return ''
        if ca[2]<.12:ca=ca+(cb-ca)*(.12-ca[2])/(cb[2]-ca[2])
        if cb[2]<.12:cb=cb+(ca-cb)*(.12-cb[2])/(ca[2]-cb[2])
        (x1,y1),(x2,y2)=s.p2(ca),s.p2(cb);return tag('line',x1=f1(x1),y1=f1(y1),x2=f1(x2),y2=f1(y2),**k)
    def hull(s,pts,**k):
        c=[s.cc(p) for p in pts];
        # clip hull edges against near plane by sampling pairs
        v=[q for q in c if q[2]>=.12]
        for a in c:
            for b in c:
                if a[2]<.12<b[2]:v.append(a+(b-a)*(.12-a[2])/(b[2]-a[2]))
        P=sorted({s.p2(q) for q in v})
        if len(P)<3:return ''
        def half(P):
            r=[]
            for p in P:
                while len(r)>1 and (r[-1][0]-r[-2][0])*(p[1]-r[-2][1])-(r[-1][1]-r[-2][1])*(p[0]-r[-2][0])<=0:r.pop()
                r.append(p)
            return r[:-1]
        H=half(P)+half(P[::-1]);return tag('polygon',points=' '.join(f1(a)+','+f1(b) for a,b in H),**k)
    def path(s,pts,**k):
        c=[s.cc(p) for p in pts];P=[s.p2(q) for q in c if q[2]>.12]
        return tag('polyline',points=' '.join(f1(a)+','+f1(b) for a,b in P),fill='none',**k) if len(P)>1 else ''
def tag(n,_t=None,**k):
    a=''.join(f' {x.rstrip("_").replace("_","-")}="{v}"' for x,v in k.items());return f'<{n}{a}/>' if _t is None else f'<{n}{a}>{_t}</{n}>'
def aperture(c):
    k=T/d[1];x0=max(c-bw/2,c-bw/2+d[0]*k);x1=min(c+bw/2,c+bw/2+d[0]*k)
    z0=max(sill,sill+d[2]*k);z1=min(head,head+d[2]*k);return x0,x1,z0,z1
def fl(p):t=-p[2]/d[2];return p+d*t
V=lambda *a:np.array(a,float)
MIR=V(5.65,1.8,1.25);PRI=V(1.75,1.8,1.2);BAS=(3.0,4.9,1.35,2.25,.45)
SCR=(V(.5,3.0,0),V(.72,4.2,0),1.85)   # screen foot ends, height
sc=(SCR[0]+SCR[1])/2+V(0,0,1.15)
def refl(v,n):return v-2*(v@n)*n
mo=sc-MIR;mo/=np.linalg.norm(mo);mn=mo-d;mn/=np.linalg.norm(mn)
def plane_hit(P,o,q,n):return P+o*(((q-P)@n)/(o@n))
sn=np.cross(SCR[1]-SCR[0],[0,0,1]);sn/=np.linalg.norm(sn)
def ring(c,n,r,N=40):
    u=np.cross(n,[0,0,1]);u/=np.linalg.norm(u);v=np.cross(n,u);return [c+r*(u*cos(2*pi*i/N)+v*sin(2*pi*i/N)) for i in range(N)]
mring=ring(MIR,mn,.24);patch=[plane_hit(p,mo,SCR[0],sn) for p in mring]
SP=[]
for l in np.linspace(.415,.69,12):
    for i,j,v,c in pr(d,195,flint(l)):
        if (i,j) in((0,1),(1,0)):SP.append((l,v,hit(PRI,v)[1]))
def col(l):
    s=[(.415,(92,60,170)),(.46,(58,92,205)),(.495,(56,165,200)),(.53,(80,185,95)),(.575,(235,215,80)),(.605,(240,150,50)),(.65,(220,70,45)),(.69,(150,35,35))]
    for (a,A),(b,Bc) in zip(s,s[1:]):
        if l<=b+1e-9:t=(l-a)/(b-a);return '#%02x%02x%02x'%tuple(int(x+(y-x)*t) for x,y in zip(A,Bc))
def basin_refl():
    x0,x1,y0,y1,z=BAS;zz=z-.06;best=[]
    for c in bays:
        a0,a1,b0,b1=aperture(c);q=[V(a0,0,b0),V(a1,0,b0),V(a1,0,b1),V(a0,0,b1)]
        w=[p+d*((zz-p[2])/d[2]) for p in q]
        for fn in(lambda p:p[0]-x0-.08,lambda p:x1-.08-p[0],lambda p:p[1]-y0-.08,lambda p:y1-.08-p[1]):
            w=clip(w,fn) if len(w) else []
        if len(w)>2 and np.ptp([p[0] for p in w])>.15:best.append(w)
    return best
rd=d*V(1,1,-1)
def wallN(p,o=rd):return p+o*((D-p[1])/o[1])
def caustic_lines(a=.0009,lam=.26,c0=V(4.25,1.7)):
    zz=BAS[4]-.06;k=2*pi/lam;L=[]
    for m in np.arange(.75,5,1):          # trough rings focus
        for w in basin_refl():
            seg=[]
            for th in np.linspace(0,2*pi,240):
                r=lam*m;p=V(c0[0]+r*cos(th),c0[1]+r*sin(th),zz)
                ins=all(((w[(i+1)%len(w)]-w[i])[0]*(p-w[i])[1]-(w[(i+1)%len(w)]-w[i])[1]*(p-w[i])[0])*sgn(w)>=0 for i in range(len(w)))
                if ins:
                    s=a*k*cos(k*r+.6);n=V(-s*cos(th),-s*sin(th),1);n/=np.linalg.norm(n);q=wallN(p,refl(d,n));seg.append(q)
                elif seg:
                    if len(seg)>14:L.append(seg)
                    seg=[]
            if len(seg)>14:L.append(seg)
    return L
def sgn(w):
    A=sum(w[i][0]*w[(i+1)%len(w)][1]-w[(i+1)%len(w)][0]*w[i][1] for i in range(len(w)));return 1 if A>0 else -1
def box(C,x0,x1,y0,y1,z0,z1,top,sx,sy,op=1):
    e=C.e;s=''
    if e[0]>x1:s+=C.poly([V(x1,y0,z0),V(x1,y1,z0),V(x1,y1,z1),V(x1,y0,z1)],fill=sx)
    if e[0]<x0:s+=C.poly([V(x0,y0,z0),V(x0,y1,z0),V(x0,y1,z1),V(x0,y0,z1)],fill=sx)
    if e[1]>y1:s+=C.poly([V(x0,y1,z0),V(x1,y1,z0),V(x1,y1,z1),V(x0,y1,z1)],fill=sy)
    if e[1]<y0:s+=C.poly([V(x0,y0,z0),V(x1,y0,z0),V(x1,y0,z1),V(x0,y0,z1)],fill=sy)
    if e[2]>z1:s+=C.poly([V(x0,y0,z1),V(x1,y0,z1),V(x1,y1,z1),V(x0,y1,z1)],fill=top)
    return s
P0=dict(floor='#6d5238',floor2='#4b3826',n1='#b9a583',n2='#8d7b5e',w1='#a08c6b',w2='#6f5e46',ceil='#7d6d52',ceil2='#5d503b',s1='#5f5340',sky='#eef3ea',sun='#ffe9b4',sun2='#f3c777',scr='#7a3a36',scr2='#552625',stone='#4a4f49',stone2='#2f342f',water='#2b3b3b',oak='#9a7347',oak2='#5e4327',oak3='#74542f',brass='#c79a4b')
CL=dict(floor='#8d8f86',floor2='#7a7d75',n1='#b4b5ab',n2='#a3a59b',w1='#a9aaa1',w2='#93958c',ceil='#9c9d94',ceil2='#8b8d84',s1='#85877e',sky='#d9dad3',sun='#8d8f86',sun2='#8d8f86',scr='#96968d',scr2='#7d7e76',stone='#83857d',stone2='#6e7169',water='#777a73',oak='#a0a198',oak2='#7c7e76',oak3='#8d8f86',brass='#b0b1a8')
def room(C,mode='light',id='a',target='screen',lab=False):
    K=P0 if mode=='light' else CL;L=mode=='light';o=[]
    df=lambda i,a,b,x2=0,y2=1:f'<linearGradient id="{id}{i}" x1="0" y1="0" x2="{x2}" y2="{y2}"><stop offset="0" stop-color="{a}"/><stop offset="1" stop-color="{b}"/></linearGradient>'
    defs='<defs>'+df('f',K['floor2'],K['floor'])+df('n',K['n2'],K['n1'],1,0)+df('w',K['w2'],K['w1'])+df('c',K['ceil2'],K['ceil'])+df('s',K['s1'],K['s1'])+f'<linearGradient id="{id}sh" x1="0" y1="0" x2=".7" y2="1"><stop offset="0" stop-color="#fff1c9" stop-opacity=".5"/><stop offset="1" stop-color="#ffdf9c" stop-opacity=".1"/></linearGradient><radialGradient id="{id}g"><stop offset="0" stop-color="#d0523f" stop-opacity=".55"/><stop offset="1" stop-color="#b8402f" stop-opacity="0"/></radialGradient><radialGradient id="{id}y"><stop offset="0" stop-color="#ffdf9c" stop-opacity=".45"/><stop offset="1" stop-color="#ffdf9c" stop-opacity="0"/></radialGradient><radialGradient id="{id}b"><stop offset="0" stop-color="#4f7f9d" stop-opacity=".75"/><stop offset="1" stop-color="#4f7f9d" stop-opacity="0"/></radialGradient></defs>'
    U=lambda i:f'url(#{id}{i})'
    c=lambda x,y,z:V(x,y,z)
    o+=[C.poly([c(0,0,0),c(W,0,0),c(W,D,0),c(0,D,0)],fill=U('f')),C.poly([c(0,0,H),c(W,0,H),c(W,D,H),c(0,D,H)],fill=U('c')),
        C.poly([c(0,D,0),c(W,D,0),c(W,D,H),c(0,D,H)],fill=U('n')),C.poly([c(0,0,0),c(0,D,0),c(0,D,H),c(0,0,H)],fill=K['w1']),C.poly([c(0,0,0),c(0,D,0),c(0,D,H),c(0,0,H)],fill=U('w')),C.poly([c(0,0,0),c(W,0,0),c(W,0,H),c(0,0,H)],fill=U('s'))]
    for i in range(1,18):o.append(C.line(c(0,i*.3,0),c(W,i*.3,0),stroke=K['floor2'],stroke_width='.8',opacity='.55'))
    o.append(C.poly([c(0,D,0),c(W,D,0),c(W,D,.14),c(0,D,.14)],fill=K['n2'],opacity='.8'));o.append(C.poly([c(0,0,0),c(0,D,0),c(0,D,.14),c(0,0,.14)],fill=K['w2'],opacity='.8'))
    if L: # glow
        for (p,rx,ry,g) in((c(0,3.1,1.3),1.0,1.0,'g' if target=='screen' else 'y'),):
            q=C.p2(C.cc(p));o.append(tag('ellipse',cx=f1(q[0]),cy=f1(q[1]),rx=f1(C.w*.17),ry=f1(C.w*.13),fill=U(g)))
    for b in bays:
        a,e=b-bw/2,b+bw/2
        o.append(C.poly([c(a,0,sill),c(e,0,sill),c(e,0,head),c(a,0,head)],fill=K['sky']))
        o.append(C.poly([c(a,0,sill),c(a,-T,sill),c(a,-T,head),c(a,0,head)],fill='#d9c79c' if L else '#b6b7ae'))
        o.append(C.poly([c(a,0,sill),c(e,0,sill),c(e,-T,sill),c(a,-T,sill)],fill='#fbe7b5' if L else '#b6b7ae'))
        o.append(C.line(c(b,-T,sill),c(b,-T,head),stroke='#6b5a3c' if L else '#8b8d84',stroke_width='1.6'));o.append(C.line(c(a,-T,1.9),c(e,-T,1.9),stroke='#6b5a3c' if L else '#8b8d84',stroke_width='1.4'))
    ap=[aperture(b) for b in bays]
    quads=[[c(x0,0,z0),c(x1,0,z0),c(x1,0,z1),c(x0,0,z1)] for x0,x1,z0,z1 in ap]
    if L:
        for q in quads:o.append(C.poly([fl(p) for p in q],fill=K['sun'],opacity='.93'))
        for w in basin_refl():o.append(C.poly([wallN(p) if wallN(p)[2]<H else V(*(p+rd*((H-p[2])/rd[2]))) for p in clip(w,lambda p:H-wallN(p)[2])],fill='#ffeec4',opacity='.34'))
        for s in caustic_lines():
            s=[q for q in s if q[2]<H]
            o.append(C.path(s,stroke='#fff6d8',stroke_width='2.2',opacity='.8',stroke_linecap='round'))
    def shad(poly):return C.poly([fl(p) if p[2]>.01 else p for p in poly],fill=K['floor2'],opacity='.82') if L else ''
    # shadows of benches/basin
    items=[]
    for bx in((.8,2.7),(5.2,7.1)):
        if L:o.append(C.hull([fl(c(x,y,z)) for x in bx for y in(1.6,2.0) for z in(.44,.5)],fill='#4a3625',opacity='.85'))
    if L:o.append(C.hull([fl(c(x,y,z)) for x in BAS[:2] for y in BAS[2:4] for z in(0.001,BAS[4])],fill='#4a3625',opacity='.85'))
    if L:
        o.append(C.hull([fl(p) for p in mring],fill='#4a3625',opacity='.85'))
        for l,v,h in SP:
            up=.03+.0047*3.6;o.append(C.poly([h+c(-.3,0,-up),h+c(.3,0,-up),h+c(.3,0,up),h+c(-.3,0,up)],fill=col(l),opacity='.62'))
    # screen
    a,b,hh=SCR;t=(b-a)/np.linalg.norm(b-a);up=c(0,0,hh)
    o.append(C.poly([a+c(0,0,.08),b+c(0,0,.08),b+up,a+up],fill=K['scr']));
    o.append(C.poly([a+c(0,0,.08),b+c(0,0,.08),b+up,a+up],fill='none',stroke=K['oak'],stroke_width='2.5'))
    if L:
        for q in quads:
            g=[plane_hit(p,d,a,sn) for p in q]
            for fn in(lambda p:(p-a)@t,lambda p:(b-p)@t,lambda p:p[2]-.08,lambda p:hh-p[2]):g=clip(g,fn) if len(g) else []
            if len(g)>2:o.append(C.poly(g,fill='#d9745c'))
    for e in(a,b):o.append(C.line(e-sn*.22,e+sn*.22,stroke=K['oak3'],stroke_width='4'))
    if L and target=='screen':o.append(C.poly(patch,fill='#ff9a7a',opacity='.95'))
    # benches & basin
    def bench(x0,x1):
        s=''
        for x in(x0+.12,x1-.2):s+=box(C,x,x+.08,1.64,1.96,0,.44,K['oak3'],K['oak2'],K['oak2'])
        return s+box(C,x0,x1,1.6,2.0,.44,.5,'#f0c98a' if L else K['oak'],K['oak3'],K['oak3'])
    o.append(bench(.8,2.7))
    # prism
    A=.045;u=[]
    for ang in(195,195+112.5+0,195-112.5):u.append((sin(radians(ang)),cos(radians(ang))))
    for e in(-.32,.32):o.append(C.line(PRI+c(e,0,0),PRI+c(e,0,-.7),stroke=K['brass'],stroke_width='2.6'))
    r=[.075*(1.25 if i==0 else .8) for i in range(3)]
    ends=[[PRI+c(s,q[0]*k,q[1]*k) for q,k in zip(u,r)] for s in(-.3,.3)]
    o.append(C.hull(ends[0]+ends[1],fill='#dfe9e4' if L else '#c9cac2',opacity='.92',stroke='#ffffff',stroke_width='1'));o.append(C.poly(ends[1],fill='#a9c0bd' if L else '#b0b1a8',stroke='#fff',stroke_width='.8'))
    x0,x1,y0,y1,z=BAS
    o.append(box(C,x0,x1,y0,y1,0,z,K['stone'],K['stone2'],K['stone2']));wz=z-.06;ww=[c(x0+.08,y0+.08,wz),c(x1-.08,y0+.08,wz),c(x1-.08,y1-.08,wz),c(x0+.08,y1-.08,wz)]
    o.append(C.poly([p+c(0,0,.06) for p in ww],fill=K['stone2']));o.append(C.poly(ww,fill=K['water']))
    if L:
        for w in basin_refl():o.append(C.poly(w,fill='#87a49a',opacity='.6'))
    for m in range(1,5):
        rr=[c(4.25+.13*m*1.35*cos(t),1.7+.13*m*1.35*sin(t),wz) for t in np.linspace(0,2*pi,60)]
        rr=[p for p in rr if x0+.08<p[0]<x1-.08 and y0+.08<p[1]<y1-.08];
        seg=[];
        for p in rr:
            if seg and np.linalg.norm(p-seg[-1])>.2:o.append(C.path(seg,stroke='#f6efd6' if L else '#c9cac2',stroke_width='1.3',opacity='.85'));seg=[]
            seg.append(p)
        o.append(C.path(seg,stroke='#f6efd6' if L else '#c9cac2',stroke_width='1.3',opacity='.85'))
    if L: # shafts
        for q in quads:o.append(C.hull(q+[fl(p) for p in q],fill=U('sh'),opacity='.42'))
        if target=='screen':o.append(C.hull(mring+patch,fill='#ffe4a8',opacity='.24'))
        rng=np.random.default_rng(4)
        for q,(a0,a1,b0,b1) in zip(quads,ap):
            for _ in range(75):
                p=V(rng.uniform(a0,a1),0,rng.uniform(b0,b1));p=p+d*rng.uniform(.05,1)*(p[2]/-d[2]);cc=C.cc(p)
                if cc[2]>.7:
                    x,y=C.p2(cc);o.append(tag('circle',cx=f1(x),cy=f1(y),r=f1(min(2.1,3.0/cc[2]+.35)),fill='#fff6da',opacity='%.2f'%rng.uniform(.35,.95)))
    # near bench + mirror
    o.append(bench(5.2,7.1))
    o.append(C.line(c(MIR[0],1.8,.5),MIR+c(0,0,-.24),stroke=K['brass'],stroke_width='6'))
    back=[p-mn*.035 for p in mring];o.append(C.hull(back+mring,fill=K['oak2']))
    face=(C.e-MIR)@mn>0
    o.append(C.poly(mring if face else back,fill=('#f7ecd0' if face else K['oak']),stroke=K['brass'],stroke_width='3'))
    return defs,o
PAPER='#f5f2e9'
def svg(w,h,body,label,note,extra=''):
    return (f'<svg viewBox="0 0 {w} {h+30}" role="img" aria-label="{label}" xmlns="http://www.w3.org/2000/svg" font-family="Inter,Helvetica,Arial,sans-serif"{extra}>'
        f'<rect width="{w}" height="{h+30}" fill="{PAPER}"/>{body}<rect y="{h}" width="{w}" height="30" fill="{PAPER}"/><text x="10" y="{h+20}" font-size="12" fill="#55705a">{note}</text></svg>\n')
