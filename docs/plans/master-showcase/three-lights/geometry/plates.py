"""Write every Three Lights plate to ../plates. Needs numpy."""
from pathlib import Path
import draw
from draw import *
CALC="Sun and ray angles calculated by hand geometry. Not an engine result."
ILLU="Illustration. Glow, ripples and colour are drawn, not solved."
INK='#1d2e24';FO='#1d3b2a';MO='#55705a';RU='#c9cebf';CH='#c98f2c';RED='#8e3f39'
def T_(x,y,s,sz=14,a='start',f=INK,w=400,**k):return tag('text',s,x=f1(x),y=f1(y),font_size=sz,text_anchor=a,fill=f,font_weight=w,**k)
ARW='<defs><marker id="ar" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="#c98f2c"/></marker><marker id="ak" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0L8 4L0 8z" fill="#55705a"/></marker><linearGradient id="sp" x1="0" y1="0" x2="0" y2="1">'+''.join(f'<stop offset="{i/11:.2f}" stop-color="{col(l)}"/>' for i,l in enumerate(np.linspace(.415,.69,12)))+'</linearGradient></defs>'
def pol(P,**k):return tag('polygon',points=' '.join(f1(a)+','+f1(b) for a,b in P),**k)
def ln(a,b,**k):return tag('line',x1=f1(a[0]),y1=f1(a[1]),x2=f1(b[0]),y2=f1(b[1]),**k)
def dim(a,b,t,off=0,vert=False):
    s=ln(a,b,stroke=MO,stroke_width=1,marker_start='url(#ak)',marker_end='url(#ak)');m=((a[0]+b[0])/2,(a[1]+b[1])/2)
    return s+(T_(m[0]+8,m[1]+5,t,13,'start',MO) if vert else T_(m[0],m[1]-6+off,t,13,'middle',MO))
# plan
def plan():
    S=118;X=lambda x:70+x*S;Y=lambda y:790-(y*S)-60
    q=lambda x,y:(X(x),Y(y));o=[ARW]
    wall=lambda x0,y0,x1,y1:tag('rect',x=f1(X(x0)),y=f1(Y(y1)),width=f1((x1-x0)*S),height=f1((y1-y0)*S),fill=FO)
    o.append(tag('rect',x=X(0),y=Y(D),width=W*S,height=D*S,fill='#faf7ee'))
    for b in bays:
        a=aperture(b);P=[fl(V(a[i],0,a[j])) for i,j in((0,2),(1,2),(1,3),(0,3))];o.append(pol([q(p[0],p[1]) for p in P],fill='#ffe3a0',opacity='.85'))
    o+= [wall(-.2,D,W+.2,D+.2),wall(-.2,-T,0,D),wall(W,-T,W+.2,3.6),wall(W,4.7,W+.2,D)]
    e=[0]+[v for b in bays for v in(b-bw/2,b+bw/2)]+[W]
    for i in range(0,8,2):o.append(wall(e[i],-T,e[i+1],0))
    for b in bays:o.append(ln(q(b-bw/2,-T/2),q(b+bw/2,-T/2),stroke=MO,stroke_width=2))
    r=lambda x0,x1,y0,y1,**k:tag('rect',x=f1(X(x0)),y=f1(Y(y1)),width=f1((x1-x0)*S),height=f1((y1-y0)*S),**k)
    o.append(r(.3,3.3,2.45,4.95,fill='none',stroke=RED,stroke_width=1.2,stroke_dasharray='5 5',opacity='.7'))
    # light out
    cx=np.mean([p[0] for w in basin_refl() for p in w]);cy=np.mean([p[1] for w in basin_refl() for p in w])
    n=wallN(V(cx,cy,.39));o.append(ln(q(cx,cy),q(n[0],n[1]-.04),stroke=CH,stroke_width=2,stroke_dasharray='7 5',marker_end='url(#ar)'))
    h=SP[5][2];o.append(ln(q(*PRI[:2]),q(h[0],h[1]-.04),stroke=CH,stroke_width=2,stroke_dasharray='7 5',marker_end='url(#ar)'))
    o.append(pol([q(MIR[0],MIR[1]+.24),q(MIR[0],MIR[1]-.2),q(*sc[:2]-V(0,.22)),q(*sc[:2]+V(0,.22))],fill='#ffd68a',opacity='.55'))
    o.append(ln(q(*MIR[:2]),q(*sc[:2]),stroke=CH,stroke_width=2,stroke_dasharray='7 5',marker_end='url(#ar)'))
    for x0,x1 in((.8,2.7),(5.2,7.1)):o.append(r(x0,x1,1.6,2.0,fill='#c79a66',stroke='#6b4b28'));o.append(ln(q(x0+.25,1.45),q(x1-.25,1.45),stroke=MO,stroke_width=1.2,marker_start='url(#ak)',marker_end='url(#ak)'))
    o.append(r(3.0,4.9,1.35,2.25,fill='#3a413b'));o.append(r(3.08,4.82,1.43,2.17,fill='#8fb0a6'))
    for m in(1,2,3):o.append(tag('circle',cx=f1(X(4.25)),cy=f1(Y(1.75)),r=9*m,fill='none',stroke='#fff',stroke_width=1.2))
    o.append(r(PRI[0]-.3,PRI[0]+.3,1.75,1.85,fill='url(#sp)',stroke='#fff'))
    t=V(-mn[1],mn[0],0);t/=np.linalg.norm(t);o.append(ln(q(*(MIR-t*.24)[:2]),q(*(MIR+t*.24)[:2]),stroke='#2b1f10',stroke_width=6))
    o.append(ln(q(*SCR[0][:2]),q(*SCR[1][:2]),stroke=RED,stroke_width=9))
    o.append(ln(q(.3,.12),q(7.5,.12),stroke=MO,stroke_width=1));o.append(r(6.9,7.7,.06,.18,fill='#fffdf6',stroke=MO))
    o.append(tag('rect',x=f1(X(h[0]-.3)),y=f1(Y(D)-2),width=f1(.6*S),height=8,fill='url(#sp)'))
    ey=q(7.6,3.0);o.append(tag('circle',cx=f1(ey[0]),cy=f1(ey[1]),r=6,fill=FO));o.append(pol([ey,(ey[0]-70,ey[1]-48),(ey[0]-70,ey[1]+40)],fill=FO,opacity='.13'))
    B=lambda x,y,s,a='middle',c=INK,w=600:o.append(T_(*q(x,y),s,15,a,c,w))
    B(1.75,1.12,'Prism on its bench');B(3.95,1.02,'Water in stone');B(6.15,1.12,'Mirror on its bench')
    B(.86,3.95,'Madder screen','start',RED);B(1.62,2.56,'Where the screen can go','start',RED,400);B(7.7,2.55,'You start here','end');B(6.3,.3,'Linen panel, parked','middle',INK,400)
    B(h[0]+.4,5.12,'Spectrum','start');B(n[0]+.15,5.12,'Reflected ripples, high up','start');B(5.6,3.4,'Clear floor: walk anywhere','middle',MO,400)
    o.append(T_(X(8.05),Y(4.1),'Door',14,'start'))
    o+= [dim(q(0,D+.42),q(W,D+.42),'7.8 m'),dim(q(8.62,0),q(8.62,D),'5.4 m',vert=True),dim(q(1.05,-.58),q(2.65,-.58),'1.6 m'),dim(q(2.65,-.58),q(3.15,-.58),'0.5')]
    a=radians(az);c0=(X(4.6),Y(-.75));o.append(ln((c0[0]+55*sin(a)*1,c0[1]-55*cos(a)-0),(c0[0],c0[1]),stroke=CH,stroke_width=3,marker_end='url(#ar)'));o.append(T_(c0[0]+30,c0[1]+42,'Sun at 1 PM, 35° up',14,'start',INK,600))
    o.append(T_(X(-.1),Y(-.95),'South wall',14));o.append(ln((X(8.35),Y(-.95)),(X(8.35),Y(-.5)),stroke=INK,stroke_width=1.5,marker_end='url(#ak)'));o.append(T_(X(8.55),Y(-.75),'N',14,'start',INK,700))
    return svg(1130,880,''.join(o),'Plan of the room. Three windows on the south wall, prism bench, water basin and mirror bench in a row, a movable madder screen, and pale walls that catch the light.',CALC)
def sect(kind):
    S=88;X=lambda y:50+y*S;Y=lambda z:372-z*S;q=lambda y,z:(X(y),Y(z));o=[ARW]
    R=lambda y0,y1,z0,z1,**k:tag('rect',x=f1(X(y0)),y=f1(Y(z1)),width=f1((y1-y0)*S),height=f1((z1-z0)*S),**k)
    o+=[R(0,D,0,H,fill='#faf7ee'),R(-T,D+.2,-.15,0,fill=FO),R(-T,D+.2,H,H+.15,fill=FO),R(D,D+.2,0,H,fill=FO),R(-T,0,0,sill,fill=FO),R(-T,0,head,H,fill=FO)]
    m=d[2]/d[1];z1=head+m*T
    P=[q(0,z1),q(0,sill)]+[q(-sill/m,0),q(-z1/m,0)];o.append(pol(P,fill='#ffe3a0',opacity='.8'))
    if kind=='p':
        o+=[R(1.6,2.0,.44,.5,fill='#c79a66'),R(1.65,1.7,0,.44,fill='#6b4b28'),R(1.9,1.95,0,.44,fill='#6b4b28')]
        o.append(ln(q(1.8,.5),q(1.8,1.13),stroke='#a87a2c',stroke_width=3))
        for l,v,h in SP[::1]:o.append(ln(q(1.8,1.2),q(D,h[2]),stroke=col(l),stroke_width=2,opacity='.75'))
        u=[(sin(radians(a)),cos(radians(a))) for a in(195,307.5,82.5)];o.append(pol([q(1.8+.13*a*k,1.2+.13*b*k) for (a,b),k in zip(u,(1.25,.8,.8))],fill='#e6f0ec',stroke=FO,stroke_width=1.5))
        o.append(ln(q(0,1.2-m*1.8),q(1.75,1.23),stroke=CH,stroke_width=2,marker_end='url(#ar)'))
        o+=[T_(*q(2.1,.72),'45° dense glass bar',14,'start',INK,600),T_(*q(5.3,2.0),'Spectrum about 20 cm tall,',14,'end',INK,600),T_(*q(5.3,1.8),'at eye level',14,'end',INK,600)]
    else:
        o+=[R(1.35,2.25,0,.45,fill='#3a413b'),R(1.43,2.17,.27,.39,fill='#8fb0a6')]
        for y in(1.5,1.8,2.1):
            t=q(D,.39-m*(D-y));o.append(ln(q(y,.39),t,stroke=CH,stroke_width=1.8,stroke_dasharray='7 5',marker_end='url(#ar)'));o.append(ln(q(0,.39-m*y),q(y,.39),stroke=CH,stroke_width=1.8))
        for i,w in enumerate((0,.16,.34)):o.append(tag('path',d=f'M{X(D)-3} {Y(2.75+w):.1f}q-6 6 0 12',fill='none',stroke=CH,stroke_width=3))
        o+=[T_(*q(2.45,.16),'12 cm of water, 45 cm rim',14,'start',INK,600),T_(*q(4.35,3.32),'Ripples land 2.7 to 3.2 m up',14,'end',INK,600),T_(*q(5.3,1.1),'Water returns about 4%',14,'end'),T_(*q(5.3,.9),'of the sunlight upward',14,'end')]
    o.append(dim(q(D+.42,0),q(D+.42,H),'3.6 m',vert=True));o.append(T_(X(-.3),Y(-.42),'South window',14));o.append(T_(X(D+.2),Y(-.42),'North wall',14,'end'))
    return svg(640,430,''.join(o),'Section through the '+('prism' if kind=='p' else 'water')+' at 1 PM',CALC)
def hours():
    hs=np.arange(9,18.51,.25);rows={'Prism':[], 'Water':[], 'Mirror':[]}
    for h_ in hs:
        e,a=sun(281,h_-2);dd=sdir(e,a);L=lambda x,y,z:lit(np.array([x,y,z]),dd) is not None
        rows['Prism'].append(any(L(x-.25,1.8,1.2) and L(x+.25,1.8,1.2) and any((i,j) in((0,1),(1,0)) for r in range(180,225,5) for i,j,_,_ in pr(dd,r,flint(.55))) for x in np.arange(1.1,2.41,.05)))
        rows['Mirror'].append(any(L(x-.22,1.8,1.05) and L(x+.22,1.8,1.45) for x in np.arange(5.45,6.86,.05)))
        rows['Water'].append(np.mean([L(x,y,.45) for x in np.arange(3.0,4.91,.1) for y in np.arange(1.35,2.26,.1)])>.3)
    X=lambda h:90+(h-9)*92;o=[ARW];res={}
    allh=[h_ for i,h_ in enumerate(hs) if all(rows[k][i] for k in rows)]
    o.append(tag('rect',x=f1(X(min(allh))),y=18,width=f1(X(max(allh))-X(min(allh))),height=150,fill='#ffe3a0',opacity='.55'))
    for r,(k,v) in enumerate(rows.items()):
        y=36+r*46;o.append(T_(0,y+19,k,16,'start',INK,600));s=None
        for i,b in enumerate(list(v)+[False]):
            if b and s is None:s=hs[i]
            if not b and s is not None:
                o.append(tag('rect',x=f1(X(s)),y=y,width=f1(max(4,X(hs[i-1])-X(s))),height=26,fill={'Prism':'#6a7fbf','Water':'#4d8379','Mirror':'#b98332'}[k]));res.setdefault(k,[]).append((s,hs[i-1]));s=None
    for h_ in range(9,19):o.append(T_(X(h_),190,f'{(h_-1)%12+1} {"AM" if h_<12 else "PM"}',13,'middle',MO))
    
    return svg(980,200,''.join(o),'When each object can catch sun during 8 October',CALC+' Times are UTC+2.')
def comps():
    def base(x):return tag('rect',x=x,y=20,width=290,height=190,fill='#faf7ee',stroke=FO,stroke_width=7)
    o=[]
    a=[ARW,base(20),ln((60,210),(120,210),stroke='#ffe3a0',stroke_width=9)]
    pts=[(90,206),(110,150),(150,120),(190,92),(238,72),(296,58)];a.append(tag('polyline',points=' '.join(f'{x},{y}' for x,y in pts),fill='none',stroke=CH,stroke_width=4))
    for (x,y),n in zip(pts[1:5],('cloth','prism','mirror','water')):a.append(tag('circle',cx=x,cy=y,r=8,fill=FO));a.append(T_(x+8,y+24,n,14))
    b=[ARW,base(20)]
    for i,(x,n) in enumerate(((60,'prism'),(135,'water'),(210,'mirror'))):
        b+=[ln((x,210),(x+58,210),stroke='#ffe3a0',stroke_width=9),pol([(x,206),(x+58,206),(x+42,70),(x-16,70)],fill='#ffe3a0',opacity='.8'),tag('circle',cx=x+20,cy=150,r=8,fill=FO),T_(x+20,178,n,14,'middle')]
    b+=[ln((80,150),(60,28),stroke=CH,stroke_width=3,marker_end='url(#ar)'),ln((155,150),(140,28),stroke=CH,stroke_width=3,marker_end='url(#ar)'),ln((230,150),(32,92),stroke=CH,stroke_width=3,marker_end='url(#ar)')]
    c=[ARW,tag('circle',cx=165,cy=115,r=94,fill='#faf7ee',stroke=FO,stroke_width=7),tag('ellipse',cx=196,cy=92,rx=26,ry=22,fill='#ffe3a0'),tag('circle',cx=165,cy=115,r=17,fill='none',stroke=CH,stroke_width=2,stroke_dasharray='4 4'),T_(165,119,'',13),tag('circle',cx=196,cy=92,r=8,fill=FO),T_(165,150,'one round opening',14,'middle'),T_(165,168,'overhead',14,'middle')]
    return [svg(330,230,''.join(z),l,'Layout sketch') for z,l in((a,'One line: a single beam through every object'),(b,'Three lights: separate beams for prism, water and mirror'),(c,'Lantern: a round room with one opening overhead'))]
def diff():
    C=Cam((7.65,3.05,1.62),(2.2,3.05,1.5),520,330,255);r=[]
    df,o=room(C,'light','d1');r.append(svg(520,330,df+''.join(o),'The room with the mirror lighting the madder screen',ILLU))
    old,step=draw.SCR,V(1.8,.75,0);draw.SCR=(old[0]+step,old[1]+step,old[2])
    df,o=room(C,'clay','d2');draw.SCR=old;U=lambda i:f'url(#d2{i})'
    e=lambda p,rx,ry,g,op=1:tag('ellipse',cx=f1(C.p2(C.cc(p))[0]),cy=f1(C.p2(C.cc(p))[1]),rx=rx,ry=ry,fill=g,opacity=op)
    o=[x for x in o if x];wh=[p+mo*((0.001-p[0])/mo[0]) for p in mring]
    under=[f'<defs><clipPath id="wcl">',C.poly([V(0,0,0),V(0,D,0),V(0,D,H),V(0,0,H)]),'</clipPath></defs><g clip-path="url(#wcl)">',e(V(0,3.7,1.4),95,75,U('y')),'</g>',
        e(V(1.3,D,1.5),20,46,U('b'),.8),e(V(1.5,3.9,0),62,13,U('b'),.8),C.poly(wh,fill='#ffcf6b')]
    a,b,hh=SCR;under.append(C.poly([a+V(0,0,.08),b+V(0,0,.08),b+V(0,0,hh),a+V(0,0,hh)],fill='none',stroke='#ffffff',stroke_width=1.6,stroke_dasharray='5 4'))
    i=next(k for k,x in enumerate(o) if f'fill="{CL["scr"]}"' in x)
    o[i:i]=under;j=i+len(under)+2;o.insert(j,C.poly([p+step for p in patch],fill='#2f6488'))
    key=lambda x,c,t,**k:tag('rect',x=x,y=338,width=14,height=14,fill=c,**k)+T_(x+21,350,t,13)
    o.append(tag('rect',x=0,y=330,width=520,height=30,fill=PAPER)+key(10,'#2f6488','lost light')+key(110,'#ffcf6b','gained light')+key(226,'none','no surface there now',stroke=MO,stroke_dasharray='4 3'))
    r.append(svg(520,360,df+''.join(o),'Illustration of the change in light on each surface after the screen slides east: blue where a surface lost light, gold where the bare end wall gained it, a dashed outline where the screen stood',ILLU))
    S=54;X=lambda x:48+x*S;Y=lambda y:306-y*S;g=[tag('rect',x=0,y=0,width=520,height=330,fill='#162e22')];hot={(0,2),(0,3),(2,2),(2,3)}
    for i in range(8):
        for j in range(4):g.append(tag('rect',x=f1(X(i*W/8)+1.5),y=f1(Y((j+1)*D/4)+1.5),width=f1(W/8*S-3),height=f1(D/4*S-3),rx=3,fill='#f2dcae' if (i,j) in hot else '#2d4d38'))
    rg=np.random.default_rng(7)
    for k in range(46):
        b=rg.choice([3.95,6.05]);x0=b+rg.uniform(-.7,.7);y1=rg.uniform(.6,2.4);x2,y2=rg.uniform(3.2,7.6),rg.uniform(.6,5.3);g.append(tag('polyline',points=f'{X(x0):.0f},306 {X(x0-.2*y1):.0f},{Y(y1):.0f} {X(x2):.0f},{Y(y2):.0f}',fill='none',stroke='#a9c6ad',stroke_width=1.1,opacity='.45'))
    for k in range(20):
        x0=5.65+rg.uniform(-.2,.2);g.append(tag('polyline',points=f'{X(x0+.35):.0f},306 {X(x0):.0f},{Y(1.8):.0f} {X(.6):.0f},{Y(3.6+rg.uniform(-.2,.2)):.0f} {X(rg.uniform(.1,3)):.0f},{Y(rg.uniform(1,5.3)):.0f}',fill='none',stroke='#f2dcae',stroke_width=1.2,opacity='.75'))
    g+=[T_(X(3.05),Y(5.12),'cast again: passed the screen',15,'start','#f6f3ea',600),T_(X(7.75),324,'kept: never came near',15,'end','#d4ddc7',600)]
    r.append(svg(520,330,''.join(g),'Plan divided into blocks. Paths that passed the old or new place of the screen are cast again, the others are kept.','Light paths only, not all the work and not the time. Illustration, not a recording.'))
    return r
def matrix():
    X=lambda v:90+v*500;Y=lambda v:330-v*290;o=[ARW,tag('rect',x=90,y=40,width=500,height=290,fill='#faf7ee'),ln((90,185),(590,185),stroke=RU),ln((340,40),(340,330),stroke=RU),ln((90,330),(598,330),stroke=INK,marker_end='url(#ak)'),ln((90,330),(90,30),stroke=INK,marker_end='url(#ak)')]
    for x,y,n,a in((.12,.16,'Screen, in the shade','start'),(.6,.36,'Screen, in the sun','start'),(.1,.9,'Turn the prism','start'),(.42,.83,'Turn the mirror','start'),(.16,.72,'Touch the water','start'),(.6,.68,'Slide the linen','start'),(.93,.95,'Change the hour','end'),(.62,.05,'Undo','start')):
        o.append(tag('circle',cx=f1(X(x)),cy=f1(Y(y)),r=7,fill=CH if n!='Undo' else FO));o.append(T_(X(x)+(13 if a=='start' else -13),Y(y)+5,n,15,a,INK,600))
    o+=[T_(590,354,'more of the light changes',14,'end',MO),T_(80,44,'more paths',14,'end',MO),T_(80,60,'cast again',14,'end',MO)]
    return svg(640,370,''.join(o),'Expected position of each action, by how much light changes and how many light paths are cast again. Not measured.','Expectation from reading interim code. No action has been measured. Paths are not time.')
def hero():
    C=Cam((7.65,3.05,1.62),(2.2,3.05,1.62),1240,680,600);df,o=room(C);return svg(1130,640,'<g transform="translate(0,-40)">'+df+''.join(o)+'</g>','Concept view of the room: three tall windows on the left, shafts of sun with dust, a mirror throwing light onto a dark red screen, a stone basin with ripples, a prism bar and its spectrum on the pale wall.',ILLU)
def write():
    a,b,c=comps();before,light,work=diff()
    out={'room-view':hero(),'plan':plan(),'section-prism':sect('p'),'section-water':sect('w'),'hours':hours(),'change-and-work':matrix(),
        'layout-one-line':a,'layout-three-lights':b,'layout-lantern':c,'diff-before':before,'diff-light':light,'diff-work':work}
    for name,s in out.items():(Path(__file__).parent.parent/'plates'/f'{name}.svg').write_text(s)
if __name__=='__main__':write()
