"""Write every Three Lights plate to ../plates. Needs numpy."""
from pathlib import Path
from draw import *
CALC="Opening geometry only  ·  8 October, 12:00 (+01)  ·  No transport measurement."
ILLU="Three Lights    /    Concept illustration    ·    Light and colour are drawn."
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
    # Two destinations for one fixed mirror.
    west=hit(MIR,mo)[1]
    o.append(ln(q(*sc[:2]),q(*west[:2]),stroke=CH,stroke_width=2,stroke_dasharray='3 3',marker_end='url(#ar)'))
    o.append(ln(q(*(SCR[0]+STEP)[:2]),q(*(SCR[1]+STEP)[:2]),stroke=RED,stroke_width=7,stroke_dasharray='6 4',opacity=.75))
    o.append(ln(q(*sc[:2]),q(*(sc+STEP)[:2]),stroke=RED,stroke_width=1.5,marker_end='url(#ak)'))
    o.append(ln(q(*MIR[:2]),q(*sc[:2]),stroke=CH,stroke_width=2,stroke_dasharray='7 5',marker_end='url(#ar)'))
    for x0,x1,y in ((.8,2.7,PRI[1]),(5.2,7.1,MIR[1])):
        o.append(r(x0,x1,y-.2,y+.2,fill='#c79a66',stroke='#6b4b28'))
        o.append(ln(q(x0+.35,y-.33),q(x1-.35,y-.33),stroke=MO,stroke_width=1.2,marker_start='url(#ak)',marker_end='url(#ak)'))
    o.append(r(3.0,4.9,1.35,2.25,fill='#3a413b'));o.append(r(3.08,4.82,1.43,2.17,fill='#8fb0a6'))
    for w in basin_refl():
        o.append(pol([q(*p[:2]) for p in w],fill='#d3e5cf'))
    o.append(r(PRI[0]-.3,PRI[0]+.3,1.75,1.85,fill='url(#sp)',stroke='#fff'))
    o.append(pol([q(*p[:2]) for p in mring],fill=FO,stroke='#f5dfb1',stroke_width=2))
    o.append(ln(q(*SCR[0][:2]),q(*SCR[1][:2]),stroke=RED,stroke_width=9))
    o.append(ln(q(.3,.12),q(7.5,.12),stroke=MO,stroke_width=1));o.append(r(6.94,7.7,.095,.145,fill='#fffdf6',stroke=MO))
    o.append(tag('rect',x=f1(X(h[0]-.3)),y=f1(Y(D)-2),width=f1(.6*S),height=8,fill='url(#sp)'))
    ey=q(7.55,2.9)
    o.append(tag('circle',cx=f1(ey[0]),cy=f1(ey[1]),r=6,fill=FO))
    o.append(ln(ey,q(6.55,2.67),stroke=FO,stroke_width=2,marker_end='url(#ak)'))
    B=lambda x,y,s,a='middle',c=INK,w=600:o.append(T_(*q(x,y),s,15,a,c,w))
    B(1.75,1.10,'Prism');B(3.95,1.02,'Water in slate');B(6.15,.76,'Mirror')
    B(.49,4.42,'A','start',RED);B(2.29,4.64,'B','end',RED)
    B(1.7,3.50,'Slide the screen','start',RED)
    B(7.6,3.16,'Opening view','end');B(6.3,.30,'Park the linen','middle',INK,400)
    B(h[0]+.20,5.12,'Spectrum','start');B(n[0]+.44,5.12,'Still reflection','start')
    B(5.6,4.05,'West wall catches the spot at B','middle',MO,600)
    B(5.6,3.76,'The mirror stays put','middle',MO,400)
    o.append(r(W,W+.05,3.6,4.7,fill='#9a7347'))
    o.append(T_(X(8.05),Y(4.1),'Door',14,'start'))
    o+= [dim(q(0,D+.42),q(W,D+.42),'7.8 m'),dim(q(8.62,0),q(8.62,D),'5.4 m',vert=True),dim(q(1.05,-.58),q(2.65,-.58),'1.6 m'),dim(q(2.65,-.58),q(3.15,-.58),'0.5')]
    a=radians(az);c0=(X(4.6),Y(-.75));o.append(ln((c0[0]+55*sin(a)*1,c0[1]-55*cos(a)-0),(c0[0],c0[1]),stroke=CH,stroke_width=3,marker_end='url(#ar)'));o.append(T_(c0[0]+30,c0[1]+42,'Noon sun, 35° up',14,'start',INK,600))
    o.append(T_(X(-.1),Y(-.95),'South wall',14));o.append(ln((X(8.35),Y(-.95)),(X(8.35),Y(-.5)),stroke=INK,stroke_width=1.5,marker_end='url(#ak)'));o.append(T_(X(8.55),Y(-.75),'N',14,'start',INK,700))
    return svg(1130,880,''.join(o),'Plan of the room. Three windows on the south wall, prism bench, water basin and mirror bench, a movable madder screen, and pale walls that catch the light.',CALC)
def sect(kind):
    S=88;X=lambda y:50+y*S;Y=lambda z:372-z*S;q=lambda y,z:(X(y),Y(z));o=[ARW]
    R=lambda y0,y1,z0,z1,**k:tag('rect',x=f1(X(y0)),y=f1(Y(z1)),width=f1((y1-y0)*S),height=f1((z1-z0)*S),**k)
    o+=[R(0,D,0,H,fill='#faf7ee'),R(-T,D+.2,-.15,0,fill=FO),R(-T,D+.2,H,H+.15,fill=FO),R(D,D+.2,0,H,fill=FO),R(-T,0,0,sill,fill=FO),R(-T,0,head,H,fill=FO)]
    m=d[2]/d[1];z1=head+m*T
    P=[q(0,z1),q(0,sill)]+[q(-sill/m,0),q(-z1/m,0)];o.append(pol(P,fill='#ffe3a0',opacity='.8'))
    if kind=='p':
        o+=[R(1.6,2.0,.44,.5,fill='#c79a66'),R(1.65,1.7,0,.44,fill='#6b4b28'),R(1.9,1.95,0,.44,fill='#6b4b28')]
        o.append(ln(q(1.8,.5),q(1.8,1.13),stroke='#a87a2c',stroke_width=3))
        for l,_,h in SP:
            entry,exit_point,_,_=prism_ray(d,l)
            o.append(ln(q(*exit_point[1:]),q(D,h[2]),stroke=col(l),stroke_width=2,opacity='.75'))
        o.append(pol([q(v[1],v[2]) for v in (PRI+s for s in prism_section())],fill='#e6f0ec',stroke=FO,stroke_width=1.5))
        o.append(ln(q(0,entry[2]-m*entry[1]),q(*entry[1:]),stroke=CH,stroke_width=2,marker_end='url(#ar)'))
        o+=[T_(*q(2.1,.72),'45° dense glass bar',14,'start',INK,600),T_(*q(5.3,2.0),'Sample rays 20 cm apart',14,'end',INK,600),T_(*q(5.3,1.8),'1.34 to 1.54 m up',14,'end',INK,600)]
    else:
        o+=[R(1.35,2.25,0,.45,fill='#3a413b'),R(1.43,2.17,.27,.45,fill=PAPER),R(1.43,2.17,.27,.39,fill='#8fb0a6')]
        for y in(1.52,1.8,2.08):
            t=q(D,.39-m*(D-y));o.append(ln(q(y,.39),t,stroke=CH,stroke_width=1.8,stroke_dasharray='7 5',marker_end='url(#ar)'));o.append(ln(q(0,.39-m*y),q(y,.39),stroke=CH,stroke_width=1.8))
        o.append(ln(q(D,2.76),q(D,3.16),stroke=CH,stroke_width=4))
        o+=[T_(*q(2.45,.16),'12 cm of water, 45 cm rim',14,'start',INK,600),T_(*q(4.35,3.32),'At rest, 2.75 to 3.16 m up',14,'end',INK,600),T_(*q(5.3,1.1),'Both legs must',14,'end'),T_(*q(5.3,.9),'clear the rim',14,'end')]
    o.append(dim(q(D+.42,0),q(D+.42,H),'3.6 m',vert=True));o.append(T_(X(-.3),Y(-.42),'South window',14));o.append(T_(X(D+.2),Y(-.42),'North wall',14,'end'))
    return svg(640,430,''.join(o),'Section through the '+('prism' if kind=='p' else 'water')+' at noon',CALC)
def hours():
    hs=np.arange(9,16.01,.25)
    bar=[PRI+v+V(x,0,0) for v in prism_section() for x in (-.3,.3)]
    rows=[('Prism  /  corners',bar,0),('Water  /  centre',[V(3.95,1.8,.39)],1),('Mirror  /  rim',mring,2)]
    X=lambda h:235+(h-9)*108
    o=[T_(24,34,'Which openings still reach the instruments if nothing moves?',21,'start',FO,600)]
    o.append(tag('rect',x=X(12)-12,y=53,width=24,height=151,fill='#f8d693'))
    for j,(name,points,bay) in enumerate(rows):
        y=84+j*44
        o.append(T_(24,y+5,name,16,'start',INK,600))
        for h in hs:
            v=sdir(*sun(DAY,h-1))
            ok=all(lit(p,v)==bay for p in points)
            if h==12:assert ok
            o.append(tag('circle',cx=X(h),cy=y,r=7 if ok else 3,fill=(FO,MO,'#995c25')[j] if ok else RU))
    for h in range(9,17):o.append(T_(X(h),232,f'{h:02}:00',15,'middle',FO,600 if h==12 else 400))
    return svg(1030,248,''.join(o),'Direct centre-ray access through each assigned window at the opening poses. All three qualify at noon.','8 October (+01)   /   Dark dots pass both reveals at 15 minute samples. Pale dots miss at least one test. No prediction of brightness or aim.')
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

def hero():
    camera=Cam((7.55,2.9,1.58),(2.55,1.75,1.58),1280,720,650)
    df,o=room(camera)
    return svg(1280,720,df+''.join(o),'From the east, an oak-backed mirror, still water and a prism. A bright oval on madder, a small spectrum and a high return on lime.',ILLU)

def diff():
    camera=Cam((7.55,2.55,1.56),(2.55,3.05,1.56),800,520,730)
    cards=[]
    for moved,title in [(False,'A    /    The screen catches the light.'),(True,'B    /    The same mirror now lights the west wall.')]:
        defs,parts=room(camera,moved=moved)
        cards.append(svg(800,520,defs+''.join(parts),title,title+'    ·    Illustration'))
    defs,parts=room(camera,'clay',moved=True)
    # Use the same local footprint on the translated face. Behind the screen,
    # the wall is present in both worlds, including when the eye cannot see it.
    a,b,hh=SCR
    wh=[p-mo*p[0]/mo[0] for p in mring]
    gold,blue='#ffe19b','#164e78'
    def marked(poly,ink,symbol):
        x,y=camera.p2(camera.cc(np.mean(poly,axis=0)))
        return camera.poly(poly,fill=ink)+T_(x,y+6,symbol,21,'middle',FO if ink==gold else 'white',700)
    old=camera.poly([a+V(0,0,.08),b+V(0,0,.08),b+V(0,0,hh),a+V(0,0,hh)],fill='none',stroke='#fff',stroke_width=2,stroke_dasharray='7 6')
    i=next(i for i,s in enumerate(parts) if f'fill="{CL["scr"]}"' in s)
    parts[i:i]=[old,marked(wh,gold,'+')]
    parts.append(marked([p+STEP for p in patch],blue,'−'))
    parts.append(tag('rect',x=800,y=0,width=420,height=520,fill='#17372b'))
    label=lambda x,y,s,z=19,k='#f8f4e6',w=400:parts.append(T_(x,y,s,z,'start',k,w))
    label(832,49,'B − A    /    ON CLAY',15,gold,700)
    label(832,97,'+   West plaster gains light',22,gold,600)
    label(832,135,'−   Moved face loses light',22,'#afd8fa',600)
    label(832,176,'Dashed line   ·   former pose',17)
    parts.append(ln((832,212),(1180,212),stroke='#739180'))
    label(832,253,'SEPARATE COLOUR CONTROL',15,gold,700)
    parts.append('<defs><pattern id="stripe" width="9" height="9" patternUnits="userSpaceOnUse"><path d="M-1 1L1 -1 M0 9L9 0 M8 10L10 8" stroke="#fff" stroke-width="3"/></pattern></defs>')
    for fill in ('#893b79','url(#stripe)'):
        parts.append(tag('rect',x=832,y=281,width=73,height=64,fill=fill))
    label(928,306,'Colour changed',20,'white',600)
    label(928,335,'Same luminance',19)
    label(832,395,'R  +0.07152     G  −0.02126     B  0',18)
    label(832,433,'ΔY = 0    ·    linear Rec. 709',17)
    label(832,477,'Hatching survives greyscale.',17)
    cards.append(svg(1220,520,defs+''.join(parts),'Focus on two matched patches. West wall gains light and the screen loses it. A hatched control shows changed colour at equal luminance.','Selected regions only    /    Schematic signs and synthetic colour test. Other surfaces unscored in this plate.'))
    return cards

def matrix():
    o=[T_(32,44,'Try to fool the room',26,'start',FO,600)]
    for j,(title,witness,question) in enumerate([
        ('Turn away','The source leaves the frame.','Is the wall still lit?'),
        ('Move the screen','A new path clears the edge.','What had to be rebuilt?'),
        ('Undo the move','The first light returns.','Did it restore or solve again?')]):
        x=32+j*345
        o.append(ln((x,75),(x+306,75),stroke=RED if j==1 else MO,stroke_width=3))
        o.append(T_(x,119,title,23,'start',FO,600))
        o.append(T_(x,159,witness,18))
        o.append(T_(x,194,question,18,'start',MO))
    return svg(1065,219,''.join(o),'Look away, edit and reverse. Test what persists even when the source leaves the frame.','Questions for the same visit    /    No work, timing or optical results are implied.')

def receipt():
    o=[tag('rect',x=0,y=0,width=980,height=332,fill=FO)]
    light='#f8f5eb'
    o.append(T_(30,47,'You slid the screen',26,'start',light,600))
    o.append(T_(950,46,'A → B     /     SETTLED',16,'end','#f8d693',600))
    for i,(key,value) in enumerate([
        ('Light','Changed area  /  comparable area     ·     uncertain and missing apart'),
        ('Transport','Kept   +   repaired   +   rebuilt     ·     new and retired separately'),
        ('Other work','Exchange   /   gather   /   reconstruction   /   display'),
        ('Elapsed','To useful light     ·     to settled light     ·     to comparison')]):
        y=80+i*61
        o.append(ln((30,y),(950,y),stroke='#567360'))
        o.append(T_(30,y+38,key,19,'start','#f8d693',600))
        o.append(T_(232,y+38,value,19,'start',light))
    return svg(980,332,''.join(o),'Receipt structure for one edit. Read each transport family in its own units. Elapsed time is separate.','Field guide only    /    Repeat the transport row per family. No counts inferred from geometry.')

def check_drawing():
    """Keep plate annotations and the two receiver positions tied to this set-out."""
    assert np.allclose(refl(d,mn),mo)
    along=SCR[1]-SCR[0]
    for p in mring:
        for shift in (V(0,0,0),STEP):
            foot=SCR[0]+shift
            point=plane_hit(p,mo,foot,sn)
            u=(point-foot)@along/(along@along)
            if shift[0]==0:
                assert 0<u<1 and .08<point[2]<SCR[2]
            else:
                assert u<0
        assert hit(p,mo)[0]=='W'
    assert np.allclose(hit(MIR,mo)[1],[0,3.86,1.14],atol=.005)
    assert np.allclose([SP[-1][2][2],SP[0][2][2]],[1.34,1.54],atol=.005)
    band=[wallN(p)[2] for w in basin_refl() for p in w]
    assert np.allclose([min(band),max(band)],[2.75,3.16],atol=.005)

def write():
    check_drawing()
    a,b,c=comps()
    before,after,light=diff()
    out={'room-view':hero(),'plan':plan(),'section-prism':sect('p'),'section-water':sect('w'),'hours':hours(),'change-and-work':matrix(),
        'layout-one-line':a,'layout-three-lights':b,'layout-lantern':c,'diff-before':before,'diff-after':after,'diff-light':light,'diff-work':receipt()}
    for name,s in out.items():(Path(__file__).parent.parent/'plates'/f'{name}.svg').write_text(s)
if __name__=='__main__':write()
