"""Perspective drawing of the room. Glow and colour are drawn, not solved."""
from layout import *
el,az=sun(DAY,UTC);d=sdir(el,az)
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
def tag(n,_t=None,**k):
    a=''.join(f' {x.rstrip("_").replace("_","-")}="{v}"' for x,v in k.items());return f'<{n}{a}/>' if _t is None else f'<{n}{a}>{_t}</{n}>'
def aperture(c):
    k=T/d[1];x0=max(c-bw/2,c-bw/2+d[0]*k);x1=min(c+bw/2,c+bw/2+d[0]*k)
    z0=max(sill,sill+d[2]*k);z1=min(head,head+d[2]*k);return x0,x1,z0,z1
def fl(p):t=-p[2]/d[2];return p+d*t
sc=(SCR[0]+SCR[1])/2+V(0,0,1.15)
def refl(v,n):return v-2*(v@n)*n
mo=sc-MIR;mo/=np.linalg.norm(mo);mn=mo-d;mn/=np.linalg.norm(mn)
def plane_hit(P,o,q,n):return P+o*(((q-P)@n)/(o@n))
sn=np.cross(SCR[1]-SCR[0],[0,0,1]);sn/=np.linalg.norm(sn)
def ring(c,n,r,N=40):
    u=np.cross(n,[0,0,1] if abs(n[2])<.99 else [1,0,0]);u/=np.linalg.norm(u);v=np.cross(n,u);return [c+r*(u*cos(2*pi*i/N)+v*sin(2*pi*i/N)) for i in range(N)]
mring=ring(MIR,mn,.24);patch=[plane_hit(p,mo,SCR[0],sn) for p in mring]
SP=[]
for l in np.linspace(.415,.69,12):
    entry,exit_point,v,(wall,point)=prism_ray(d,l)
    assert wall=="N"
    SP.append((l,v,point))
def col(l):
    s=[(.415,(92,60,170)),(.46,(58,92,205)),(.495,(56,165,200)),(.53,(80,185,95)),(.575,(235,215,80)),(.605,(240,150,50)),(.65,(220,70,45)),(.69,(150,35,35))]
    for (a,A),(b,Bc) in zip(s,s[1:]):
        if l<=b+1e-9:t=(l-a)/(b-a);return '#%02x%02x%02x'%tuple(int(x+(y-x)*t) for x,y in zip(A,Bc))
def basin_refl():
    x0,x1,y0,y1,z=BAS;zz=z-.06;best=[]
    for c in bays:
        a0,a1,b0,b1=aperture(c);q=[V(a0,0,b0),V(a1,0,b0),V(a1,0,b1),V(a0,0,b1)]
        w=[p+d*((zz-p[2])/d[2]) for p in q]
        # Both the incoming and returning ray must clear the 60 mm lip.
        for dy in (-1,1):
            offset=d[:2]*(dy*.06/abs(d[2]))
            for i,lo,hi in ((0,x0+.08,x1-.08),(1,y0+.08,y1-.08)):
                w=clip(w,lambda p:p[i]+offset[i]-lo)
                w=clip(w,lambda p:hi-p[i]-offset[i])
        if len(w)>2 and np.ptp([p[0] for p in w])>.15:best.append(w)
    return best
rd=d*V(1,1,-1)
def wallN(p,o=rd):return p+o*((D-p[1])/o[1])
def box(C,x0,x1,y0,y1,z0,z1,top,sx,sy):
    e=C.e;s=''
    if e[0]>x1:s+=C.poly([V(x1,y0,z0),V(x1,y1,z0),V(x1,y1,z1),V(x1,y0,z1)],fill=sx)
    if e[0]<x0:s+=C.poly([V(x0,y0,z0),V(x0,y1,z0),V(x0,y1,z1),V(x0,y0,z1)],fill=sx)
    if e[1]>y1:s+=C.poly([V(x0,y1,z0),V(x1,y1,z0),V(x1,y1,z1),V(x0,y1,z1)],fill=sy)
    if e[1]<y0:s+=C.poly([V(x0,y0,z0),V(x1,y0,z0),V(x1,y0,z1),V(x0,y0,z1)],fill=sy)
    if e[2]>z1:s+=C.poly([V(x0,y0,z1),V(x1,y0,z1),V(x1,y1,z1),V(x0,y1,z1)],fill=top)
    return s
P0=dict(floor='#9e7650',floor2='#44342a',n1='#4b5151',n2='#ad9c84',w1='#c9b48d',w2='#695f54',ceil='#86755f',ceil2='#544c45',s1='#524539',sky='#fffcdf',sun='#ffe4ab',scr='#803e39',stone='#514f46',stone2='#282e2b',water='#436163',oak='#9a7347',oak2='#412b20',oak3='#765336',brass='#c79a4b')
CL=dict(floor='#8d8f86',floor2='#7a7d75',n1='#b4b5ab',n2='#a3a59b',w1='#a9aaa1',w2='#93958c',ceil='#9c9d94',ceil2='#8b8d84',s1='#85877e',sky='#d9dad3',sun='#8d8f86',sun2='#8d8f86',scr='#96968d',scr2='#7d7e76',stone='#83857d',stone2='#6e7169',water='#777a73',oak='#a0a198',oak2='#7c7e76',oak3='#8d8f86',brass='#b0b1a8')
def room(C,mode='light',id='a',moved=False):
    K=P0 if mode=='light' else CL;L=mode=='light';o=[]
    df=lambda i,a,b,x2=0,y2=1:f'<linearGradient id="{id}{i}" x1="0" y1="0" x2="{x2}" y2="{y2}"><stop offset="0" stop-color="{a}"/><stop offset="1" stop-color="{b}"/></linearGradient>'
    defs=('<defs>'+df('f',K['floor2'],K['floor'],.7,0)+df('n',K['n2'],K['n1'],1,0)
          +df('w',K['w2'],K['w1'])+df('c',K['ceil2'],K['ceil'])+df('s',K['s1'],K['w2'],1,.2)
          +df('red','#ab5043','#612226',.65,1)+df('wood','#b68149','#6c3b26',.9,.6)
          +df('pool','#829e93','#273f3a',.1,.9)+df('sky','#ecf3e9','#ffe7b6')+df('light','#fff3c7','#e9b66b',1,.65)
          +df('brass','#ffebac','#91602e',.5,1)
          +f'<linearGradient id="{id}beam" x1="0" x2="1" y1="0" y2=".45"><stop stop-color="#fff2c4" stop-opacity=".32"/><stop offset="1" stop-color="#fff2c4" stop-opacity="0"/></linearGradient><radialGradient id="{id}g"><stop stop-color="#da543c" stop-opacity=".58"/><stop offset="1" stop-color="#ca4134" stop-opacity="0"/></radialGradient>'
          +f'<radialGradient id="{id}y"><stop stop-color="#ffe9b2" stop-opacity=".8"/><stop offset="1" stop-color="#ffdf9c" stop-opacity="0"/></radialGradient></defs>')
    U=lambda i:f'url(#{id}{i})'
    c=lambda x,y,z:V(x,y,z)
    o+=[C.poly([c(0,0,0),c(W,0,0),c(W,D,0),c(0,D,0)],fill=U('f')),C.poly([c(0,0,H),c(W,0,H),c(W,D,H),c(0,D,H)],fill=U('c')),
        C.poly([c(0,D,0),c(W,D,0),c(W,D,H),c(0,D,H)],fill=U('n')),C.poly([c(0,0,0),c(0,D,0),c(0,D,H),c(0,0,H)],fill=K['w1']),C.poly([c(0,0,0),c(0,D,0),c(0,D,H),c(0,0,H)],fill=U('w')),C.poly([c(0,0,0),c(W,0,0),c(W,0,H),c(0,0,H)],fill=U('s'))]
    for i in range(1,18):o.append(C.line(c(0,i*.3,0),c(W,i*.3,0),stroke=K['floor2'],stroke_width='.8',opacity='.55'))
    o.append(C.poly([c(0,D,0),c(W,D,0),c(W,D,.14),c(0,D,.14)],fill=K['n2'],opacity='.8'));o.append(C.poly([c(0,0,0),c(0,D,0),c(0,D,.14),c(0,0,.14)],fill=K['w2'],opacity='.8'))
    # Bare openings. No unmodelled bars across either solar path.
    if L:
        for z in (.14,3.43):
            o.append(C.line(c(0,0,z),c(0,D,z),stroke='#49392c',opacity='.4'))
            o.append(C.line(c(0,D,z),c(W,D,z),stroke='#49392c',opacity='.4'))
        for i in range(1,18):
            for x in (i%4*.72+.25,i%4*.72+3.13,i%4*.72+6.01):
                if x<W:o.append(C.line(c(x,.3*i,0),c(x,.3*(i+1),0),stroke='#342620',opacity='.45'))
        for i in range(4):
            o.append(C.line(c(0,0,.14+i*.012),c(0,D,.14+i*.012),stroke='#dec199',opacity='.35'))
    for b in bays:
        a,e=b-bw/2,b+bw/2
        o.append(C.poly([c(a,0,sill),c(e,0,sill),c(e,0,head),c(a,0,head)],fill=U('sky') if L else K['sky']))
        o.append(C.poly([c(a,0,sill),c(a,-T,sill),c(a,-T,head),c(a,0,head)],fill='#d9c79c' if L else '#b6b7ae'))
        o.append(C.poly([c(a,0,sill),c(e,0,sill),c(e,-T,sill),c(a,-T,sill)],fill='#fbe7b5' if L else '#b6b7ae'))
        o.append(C.line(c(a,0,sill),c(e,0,sill),stroke='#fff2c5' if L else K['sky'],stroke_width=2))
    ap=[aperture(b) for b in bays]
    quads=[[c(x0,0,z0),c(x1,0,z0),c(x1,0,z1),c(x0,0,z1)] for x0,x1,z0,z1 in ap]
    if L:
        for q in quads:o.append(C.poly([fl(p) for p in q],fill=U('light'),opacity='.96'))
        for w in basin_refl():o.append(C.poly([wallN(p) if wallN(p)[2]<H else V(*(p+rd*((H-p[2])/rd[2]))) for p in clip(w,lambda p:H-wallN(p)[2])],fill='#fff2c9',opacity='.49'))
        # Show the footprint at rest. The return can miss either rim.
        for x0,x1,y in ((.8,2.7,PRI[1]),(5.2,7.1,MIR[1])):
            o.append(C.hull([fl(c(x,j,z)) for x in (x0,x1) for j in (y-.2,y+.2) for z in(.44,.5)],fill=K['floor2'],opacity='.92'))
        o.append(C.hull([fl(c(x,y,z)) for x in BAS[:2] for y in BAS[2:4] for z in(0,BAS[4])],fill=K['floor2'],opacity='.92'))
        o.append(C.hull([fl(p) for p in mring],fill=K['floor2'],opacity='.92'))
        for l,v,h in SP:
            up=.046
            o.append(C.poly([h+c(-.29,0,-up),h+c(.29,0,-up),h+c(.29,0,up),h+c(-.29,0,up)],fill=col(l),opacity='.48'))
        if moved:
            wh=[p-mo*p[0]/mo[0] for p in mring]
            o.append(C.poly(wh,fill='#fff1b5'))
        else:
            # A little returned red on the floor in front of the screen.
            x,y=C.p2(C.cc(c(1.55,3.5,0)))
            o.append(tag('ellipse',cx=f1(x),cy=f1(y),rx=f1(C.f*.17),ry=f1(C.f*.036),fill=U('g')))
        # Fine board joints remain visible through the light.
        for i in range(1,18):
            o.append(C.line(c(0,i*.3,0),c(W,i*.3,0),stroke='#3b2517',stroke_width=.85,opacity=.32))
        # Suggested air only. End the wash at the front of the benches.
        for q in quads:
            near=[p+d*min(1.2,p[2]/-d[2]) for p in q]
            o.append(C.hull(q+near,fill=U('beam')))
        rng=np.random.default_rng(4)
        for a0,a1,b0,b1 in ap:
            for _ in range(55):
                p=c(rng.uniform(a0,a1),0,rng.uniform(b0,b1))
                p=p+d*rng.uniform(.05,min(1.2,p[2]/-d[2]))
                x,y=C.p2(C.cc(p))
                if 0<x<C.w and 0<y<C.h:
                    o.append(tag('circle',cx=f1(x),cy=f1(y),r=f1(min(1.8,3.0/C.cc(p)[2]+.25)),fill='#fff8df',opacity=f1(rng.uniform(.35,.85))))
    # screen
    a,b,hh=SCR
    if moved:a,b=a+STEP,b+STEP
    t=(b-a)/np.linalg.norm(b-a);up=c(0,0,hh)
    o.append(C.poly([a+c(0,0,.08),b+c(0,0,.08),b+up,a+up],fill=U('red') if L else K['scr']));
    o.append(C.poly([a+c(0,0,.08),b+c(0,0,.08),b+up,a+up],fill='none',stroke=K['oak'],stroke_width='2.5'))
    if L:
        for q in quads:
            g=[plane_hit(p,d,a,sn) for p in q]
            for fn in(lambda p:(p-a)@t,lambda p:(b-p)@t,lambda p:p[2]-.08,lambda p:hh-p[2]):g=clip(g,fn) if len(g) else []
            if len(g)>2:o.append(C.poly(g,fill='#d9745c'))
    if L:
        for lift in (.105,hh-.03):
            o.append(C.line(a+c(0,0,lift),b+c(0,0,lift),stroke='#ffc996',opacity='.45'))
        for e in (a,b):
            for lift in (.14,hh-.07):
                x,y=C.p2(C.cc(e+c(0,0,lift)))
                o.append(tag('circle',cx=f1(x),cy=f1(y),r='2',fill=K['brass']))
    for e in (a,b):
        o.append(C.line(e,e+up,stroke=K['oak2'],stroke_width=3))
        o.append(C.line(e-sn*.22,e+sn*.22,stroke=K['oak2'],stroke_width=5))
        o.append(C.line(e-sn*.22,e+sn*.22,stroke=K['brass'],stroke_width=1))
    if L and not moved:
        x,y=C.p2(C.cc(sc))
        o.append(tag('ellipse',cx=f1(x),cy=f1(y),rx=f1(.105*C.f),ry=f1(.105*C.f),fill=U('y'),opacity=.40))
        o.append(C.poly(patch,fill='#ffad78'))
        o.append(C.poly([sc+(p-sc)*.91 for p in patch],fill='#ffb982'))
    def bench(x0,x1,y):
        s=''
        for x in(x0+.12,x1-.2):
            s+=box(C,x,x+.08,y-.16,y+.16,0,.44,K['oak3'],K['oak2'],K['oak2'])
        s+=box(C,x0,x1,y-.2,y+.2,.44,.5,'#f0c98a' if L else K['oak'],K['oak3'],K['oak3'])
        s+=C.line(c(x0+.08,y,.501),c(x1-.08,y,.501),stroke=K['oak2'],stroke_width=2)
        s+=C.line(c(x0,y+.20,.5),c(x1,y+.20,.5),stroke='#ffebc5' if L else K['oak'],stroke_width=1)
        return s
    o.append(bench(.8,2.7,PRI[1]))
    # prism
    for e in(-.32,.32):
        o.append(C.line(PRI+c(e,0,0),PRI+c(e,0,-.7),stroke=K['brass'],stroke_width='2.6'))
        o.append(C.line(PRI+c(e,0,0),PRI+c(e*.9,0,0),stroke=K['oak2'],stroke_width=3))
    ends=[[PRI+c(s,0,0)+v for v in prism_section()] for s in(-.3,.3)]
    o.append(C.hull(ends[0]+ends[1],fill='#91b3b1' if L else '#c9cac2',opacity='.92',stroke='#ffffff',stroke_width='1'))
    o.append(C.poly([ends[i][j] for i,j in ((0,1),(0,2),(1,2),(1,1))],fill='#f8fff7' if L else K['sky']))
    o.append(C.poly(ends[1],fill='#cee9e1' if L else '#b0b1a8',stroke='#fff',stroke_width='.8'))
    x0,x1,y0,y1,z=BAS
    o.append(box(C,x0,x1,y0,y1,0,z,K['stone'],K['stone2'],K['stone2']));wz=z-.06;ww=[c(x0+.08,y0+.08,wz),c(x1-.08,y0+.08,wz),c(x1-.08,y1-.08,wz),c(x0+.08,y1-.08,wz)]
    top=[p+c(0,0,.06) for p in ww]
    o.append(C.poly(top,fill=K['stone2']))
    defs+=f'<defs><clipPath id="{id}rim">'+C.poly(top)+'</clipPath></defs>'
    o.append(f'<g clip-path="{U("rim")}">'+C.poly(ww,fill=U('pool') if L else K['water']))
    if L:
        for w in basin_refl():o.append(C.poly(w,fill='#8eb4aa',opacity='.48'))
        o.append(C.line(ww[0],ww[1],stroke='#f9e4b0',stroke_width=2))
        for i in range(1,6):
            x=x0+i*.32
            o.append(C.line(c(x,y0+.08,wz),c(x,y1-.08,wz),stroke='#bed1b8',opacity=.22))
    o.append('</g>')
    for level in (.025,.39):
        o.append(C.line(c(x0,y1,level),c(x1,y1,level),stroke='#161f20',stroke_width=2))
        o.append(C.line(c(x1,y0,level),c(x1,y1,level),stroke='#161f20',stroke_width=2))
    o.append(C.line(c(x0,y1,z),c(x1,y1,z),stroke='#beb09a' if L else K['stone'],stroke_width=2))
    # The back faces the threshold. Reveal the silvered face by walking round.
    o.append(bench(5.2,7.1,MIR[1]))
    foot=MIR-c(0,0,.75)
    o.append(C.hull(ring(foot,V(0,0,1),.13),fill=K['oak2']))
    o.append(C.line(foot,MIR,stroke=K['oak2'],stroke_width=9))
    o.append(C.line(foot,MIR,stroke=K['brass'],stroke_width=5))
    back=[p-mn*.035 for p in mring]
    o.append(C.hull(back+mring,fill=K['oak2']))
    o.append(C.poly(back,fill=U('wood') if L else K['oak'],stroke=U('brass') if L else K['brass'],stroke_width=4))
    for r in (.218,.208,.046,.026):
        o.append(C.poly(ring(MIR-mn*.036,mn,r),fill='none' if r>.05 else K['brass'],stroke=K['oak2'],stroke_width=1))
    if L:
        edge=ring(MIR-mn*.036,mn,.208,20)
        for i,j in ((1,9),(19,11)):
            o.append(C.line(edge[i],edge[j],stroke=K['oak2'],opacity='.4'))
    return defs,o
PAPER='#f5f2e9'
def svg(w,h,body,label,note,extra=''):
    return (f'<svg viewBox="0 0 {w} {h+30}" role="img" aria-label="{label}" xmlns="http://www.w3.org/2000/svg" font-family="Inter,Helvetica,Arial,sans-serif"{extra}>'
        f'<rect width="{w}" height="{h+30}" fill="{PAPER}"/>{body}<rect y="{h}" width="{w}" height="30" fill="{PAPER}"/><text x="10" y="{h+20}" font-size="12" fill="#55705a">{note}</text></svg>\n')
