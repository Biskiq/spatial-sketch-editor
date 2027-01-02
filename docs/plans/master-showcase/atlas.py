"""Regenerate the estate drawings with Python 3. Dimensions in metres, X east, Z south."""
from pathlib import Path
from math import sin,cos,pi
from html import escape
OUT=Path(__file__).parent/'plates'
ink='#243d3c'; paper='#fbf7ed';gold='#b36637'; teal='#23796f'; grey='#81968c'
def start(i,title,sub,h=930):
 global data
 data=[f'''<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1500 {h}" width="1500" height="{h}">
<title>{escape(title)}</title><desc>{escape(sub)}</desc>
<rect width="1500" height="{h}" fill="{paper}"/>
<g font-family="Helvetica,Arial,sans-serif" fill="{ink}">
<text x="58" y="49" font-size="16" letter-spacing="3.5" fill="{gold}">A HOUSE OF IMPRESSIONS   /   {i}</text>
<text x="55" y="102" font-family="Georgia,serif" font-size="47">{escape(title)}</text>
<text x="1445" y="99" font-size="18" text-anchor="end">{escape(sub)}</text>
<path d="M55 127H1445" stroke="{grey}"/>''']
def end(name):
 OUT.joinpath(name+'.svg').write_text('\n'.join(data+['</g></svg>\n']))
def frame(x=0,y=0,s=1):
 global X,Y,S
 X,Y,S=x,y,s
def pt(x,y):return f'{X+x*S:.2f},{Y+y*S:.2f}'
def path(d,c=ink,w=1,f='none',a=''):
 data.append(f'<path d="{d}" fill="{f}" stroke="{c}" stroke-width="{w}" {a}/>')
def line(*p,c=ink,w=1,f='none',dash=''):
 path('M'+' L'.join(pt(*a) for a in p),c,w,f,f'stroke-dasharray="{dash}"' if dash else '')
def box(x,y,b,h,f='none',c=ink,w=1,r=0):
 data.append(f'<rect x="{X+S*x:.2f}" y="{Y+S*y:.2f}" width="{b*S:.2f}" height="{h*S:.2f}" rx="{r*S:.2f}" stroke="{c}" stroke-width="{w}" fill="{f}"/>')
def oval(x,y,b,h,f,c=ink,w=1):
 data.append(f'<ellipse cx="{X+S*x:.2f}" cy="{Y+S*y:.2f}" rx="{b*S:.2f}" ry="{h*S:.2f}" fill="{f}" stroke="{c}" stroke-width="{w}"/>')
def label(x,y,t,size=15,c=ink,a='middle',bold=False):
 data.append(f'<text x="{X+x*S:.2f}" y="{Y+y*S:.2f}" font-size="{size}" text-anchor="{a}" fill="{c}" font-weight="{600 if bold else 400}">{escape(t)}</text>')
def key(x,y,rows,dy=46):
 for i,(a,b) in enumerate(rows):
  label(x,y+i*dy,a,15,gold,'start',True);label(x+55,y+i*dy,b,16,ink,'start')
def dim(x,b,z,title):
 line((x,z),(b,z),c=grey)
 for v in [x,b]:line((v,z-.11),(v,z+.11),c=grey)
 label((x+b)/2,z-.15,title,15)
def scale(x,z):
 for i in range(5):box(x+i,z,1,.13,ink if i%2==0 else paper)
 label(x,z-.18,'0',13);label(x+5,z-.18,'5 m',13)
# Survey lines are wall axes. Each opening is (offset, clear span, type).
# w glazed, d threshold, a music arch, l loggia arch, c wide glazed door
G=[(0,0,24,0,[(1.5,1.5,'w'),(5,1.5,'w'),(9,.95,'w'),(11.65,1.8,'d'),(14.6,.8,'w'),(17,1.1,'w'),(20.6,1.2,'d')]),
(0,0,0,10,[(1,1.25,'w'),(4.3,2,'w'),(7.6,1.4,'w')]),
(24,0,24,10,[(1,1,'w'),(4,2.2,'w'),(7.5,1.5,'w')]),
(0,10,24,10,[(.55,1.1,'d'),(2,4.4,'a'),(8.25,2.3,'l'),(10.85,2.3,'l'),(13.45,2.3,'l'),(19.1,3.4,'c')]),
(8,0,8,10,[(5.75,1.4,'d')]),(16,0,16,10,[(3.65,1,'d'),(5.65,1.5,'d')]),
(0,3,8,3,[(3,2,'d')]),(8,7.5,16,7.5,[(11.45,2.1,'c')]),(14,0,14,3,[(1.55,.9,'d')]),(14,3,16,3,[]),
(16,3,24,3,[(17.2,1,'d'),(20.65,1,'d')]),(19,0,19,3,[(1,.9,'d')])]
U=[(0,0,24,0,[(1.7,1.4,'w'),(6,1,'w'),(9,.95,'w'),(11.65,1.8,'w'),(14.6,.8,'w'),(17,1.1,'w'),(21,1.4,'w')]),
(0,0,0,10,[(1.2,1.5,'w'),(6,1.6,'w')]),(24,0,24,10,[(1.3,1,'w'),(5.6,1.6,'w')]),
(0,10,24,10,[(3.6,1.2,'w'),(8.55,1.2,'w'),(11.4,1.2,'w'),(14.25,1.2,'w'),(20.5,1.4,'c')]),
(8,0,8,7.5,[(5.85,1.15,'d')]),(16,0,16,7.5,[(5.85,1.15,'d')]),
(0,4,8,4,[(3.4,1,'d')]),(5,0,5,4,[(2.3,.95,'d')]),
(16,4,24,4,[(17.5,1,'d'),(21,1,'d')]),(20,0,20,4,[(2.5,.9,'d')]),
(8,7.5,8,10,[]),(16,7.5,16,10,[]),(14,0,14,5.4,[]),(14,5.4,16,5.4,[(14.5,1,'d')])]
P=[(-2,14,4,14,[(.55,1.1,'d'),(2,1.5,'w')]),(-2,14,-2,23,[(15,1.8,'w'),(19.6,1.8,'w')]),(4,14,4,23,[(15.3,1.2,'d'),(18.5,2,'w')]),(-2,23,4,23,[(-.5,3,'w')])]
J=[(20,14,26,14,[(20.6,1.2,'d')]),(20,14,20,23,[(16,1.2,'d')]),(26,14,26,23,[]),(20,23,26,23,[(22.3,1.4,'c')])]
def thickness(walls,i):
 return .16 if walls==J else .32 if walls==P else .4 if i<4 else .2
def door_motion(walls,i,k,d,pos):
 # Directions are signed in the wall normal: +Z for east runs, +X for south runs.
 # Project a clear swing envelope, excluding jambs. Paired leaves meet on the centre.
 if walls is G and i in [6,8,11] or walls is U and i==9:
  for a,b in [(k,k+d/2),(k+d/2,k+d)] if d>1.2 else [(k,k+d)]:
   line(pos(a,.10),pos(b,.10),c=teal,w=3)
  return
 sign=({3:-1,4:-1,7:1,10:-1}.get(i,1) if walls is G else
       {3:-1,4:-1,6:-1,8:-1,13:-1}.get(i,1) if walls is U else
       (-1 if walls is P and i==2 else 1))
 if walls is G and i==3 and d>3:k+=.9;d-=1.8;sign=1
 a=k+.055;b=k+d-.055
 leaves=[(a,(a+b)/2),(b,(a+b)/2)] if d>1.2 else [(a,b)]
 if walls is U and i==6:leaves=[(b,a)]
 for hinge,tip in leaves:
  arc=[pos(hinge+(tip-hinge)*cos(j*pi/40),sign*abs(tip-hinge)*sin(j*pi/40)) for j in range(21)]
  line(*arc,c='#b08b5c',w=1.15)
  line(pos(hinge,0),arc[-1],c=gold,w=2)
def walls2(walls):
 for i,(x,z,b,e,holes) in enumerate(walls):
  t=thickness(walls,i);h=z==e
  box(x-t/2,z-t/2,b-x+t,e-z+t,ink,'none')
  last=x if h else z
  for k,d,kind in holes:
   assert k>=last and k+d<=(b if h else e)
   last=k+d
   def pos(u,v):return (u,z+v) if h else (x+v,u)
   box(*pos(k,-t/2-.01),d if h else t+.02,t+.02 if h else d,paper,'none')
   if kind in 'awc':
    for off in [-.04,.04]:line(pos(k,off),pos(k+d,off),c=teal,w=1.7)
   if kind in 'dc':door_motion(walls,i,k,d,pos)
   if kind in 'cld':line(pos(k,0),pos(k+d,0),c=gold,dash='4 4',w=1.5)
def furn(x,z,w,d,t='',col='#dcc7a6',r=.05):
 box(x,z,w,d,col,ink,1.2,r)
 if t:label(x+w/2,z+d/2+.1,t,13)
def chair(x,z):
 furn(x-.24,z-.25,.48,.5,r=.11);line((x-.18,z+.16),(x+.18,z+.16),w=2)
def bed(x,z,w):
 furn(x,z,w,2.1,col='#fffcf4');furn(x+.1,z+.1,w-.2,.42,col='#efe8d8',r=.13);furn(x,z+1.37,w,.64,col='#adafb8')
def stair(up):
 box(8.45,.45,2.85,4.95,'#e1cfb4')
 for x in [8.45,10.05]:
  for j in range(13):box(x,1.76+.28*j,1.25,.28,'#eedec9')
 for x,sign in [(9.075,-1),(10.675,1)]:
  z=3.58+sign*1.38
  line((x,3.58-sign*1.38),(x,z),c=gold,w=2)
  line((x-.13,z-sign*.23),(x,z),(x+.13,z-sign*.23),c=gold,w=2)
 label(9.9,1.28,'+2.50',13)
 if up:line((8.1,5.4),(10.05,5.4),c=teal,w=4);line((11.3,5.4),(14,5.4),c=teal,w=4)
def house(up=False):
 start('03' if up else '02','The rooms above' if up else 'The rooms below','North ↑    /    Wall axes in metres    /    Glass in green    ·    Thresholds dashed')
 frame(134,215,51)
 for x,w,c in [(0,8,'#ebe1d3'),(8,8,'#f3ead9'),(16,8,'#ece1ce')]:box(x,0,w,10,c,'none')
 for x in [0,8,16]:dim(x,x+8,-.65,'8.00')
 for z in [0,3 if not up else 4,7.5,10]:label(-.54,z+.11,f'{z:g}',15,ink,'end')
 if up:
  box(8.2,.2,5.8,5.2,'#d2dfdd','none');label(12.66,2.7,'OPEN',15)
  bed(.55,.47,1.6);furn(3.7,.32,1,.58);chair(3.45,2.2)
  furn(5.2,.22,1.35,1.1,'shower','#c3d9d3');oval(7.32,3.18,.28,.36,paper);furn(7.38,1.15,.45,.95)
  for n in [0,1,2,5,6,7]:furn(.5+n*.86,4.23,.84,.35)
  furn(.45,8.35,1,1.15,col='#c58864',r=.25);oval(3.86,7,2,1.4,'#c3c4ad')
  furn(3.15,8.79,2.12,.8,'writing');chair(4.15,8.25)
  furn(6.91,7.6,.66,1.95);furn(10.35,8.69,3.3,.82,'daybed','#b2bea4',.18)
  for i in range(5):furn(15.37,.3+i*.82,.45,.8,col='#ddd4c5')
  furn(16.3,.35,3.3,.62);furn(16.27,1.26,.62,2.3);furn(18.97,1.25,.58,1.95)
  oval(22.75,1.22,.54,.94,'#faf6e9');furn(20.32,.3,.55,1.64);oval(23.23,3.24,.28,.38,paper)
  bed(18.95,4.32,1.82);furn(18.3,4.35,.5,.48);furn(20.9,4.35,.5,.48)
  furn(16.55,8.62,1.95,.65);chair(17.6,8.16);furn(22.45,7.55,.85,.9,r=.17)
  box(19.2,10.2,4,1.1,'#e2dbc8');line((19.2,10.2),(19.2,11.3),(23.2,11.3),(23.2,10.2),w=3)
  labels=[(3.43,1.55,'11   Guest'),(6.43,2,'12'),(4.15,5.51,'13   Library'),(12,6.65,'14   Bridge'),(12,8.24,'15   Retreat'),(15,4.98,'16'),(17.92,2.14,'17'),(21.44,2.48,'18'),(20.2,7.58,'19   Bedroom')]
 else:
  furn(.5,.5,2.42,.95,col='#a4ac84',r=.16);furn(1.02,1.9,1.6,.64);furn(5.55,2.3,1.9,.51);chair(6.9,.95)
  furn(3.72,4.64,3.42,3.96,col='#d9a08a')
  line((4.55,6.1),(6.11,6.1),(6.11,8.39),(5.53,8.39),(5.19,8.19),(5.06,7.57),(4.55,7.09),(4.55,6.1),f='#894530',w=2)
  furn(4.6,6.05,1.46,.22,col=paper);oval(5.33,5.38,.24,.24,'#453e38');furn(6.43,5.8,.55,.46,col='#97534e');oval(6.85,4.82,.18,.18,gold)
  furn(.7,6.62,1,1.07,col='#ce835e',r=.24);chair(1.8,6.32);furn(.34,4.3,.5,1.62)
  oval(15,.64,.34,.39,paper);furn(15.36,1.71,.48,.8)
  furn(14.28,3.24,1.46,.49);furn(8.4,8.1,1.85,.75);chair(9.3,9.24)
  for i in range(3):furn(16.19,.25+i*.86,.46,.85)
  furn(19.3,.32,.85,.58);furn(19.3,2.06,.85,.7);furn(22.44,.3,1.23,.66);furn(23.14,1.05,.54,1.46)
  furn(21.91,3.16,1.8,.68);furn(19.02,3.16,1.39,.68);furn(23.11,3.89,.59,3.2)
  oval(20.7,5.45,.92,.56,'#e8c9a0');chair(20.65,4.58);chair(20.65,6.36)
  furn(16.97,7.11,2.27,1.04,'six places');chair(16.62,7.64);chair(19.61,7.64)
  for x in [17.47,18.69]:chair(x,6.72);chair(x,8.56)
  labels=[(4,1.56,'01   Sitting'),(2.82,4.22,'02   Music'),(12.6,4,'03   Hall'),(15,1.58,'04'),(12.6,8.91,'05   Loggia'),(17.86,1.51,'06'),(21.39,1.61,'07   Wash'),(18.06,5.13,'08   Supper'),(22.21,7.14,'09   Kitchen')]
 stair(up);walls2(U if up else G)
 for x,z,t in labels:label(x,z,t,16,ink,bold=True)
 scale(.1,11.13);frame()
 label(135,850,'+5.00   /   12  Shower    ·    16  Linen    ·    17  Dress    ·    18  Bath' if up else '±0.00   /   04  WC    ·    06  Larder    /    Stair rises north on west flight',18,ink,'start')
 label(135,887,'Clear furniture footprints   ·   See the aperture register for individual stations and heights',16,teal,'start')
 end('upper' if up else 'ground')
house();house(True)
def wings():
 start('04','The working ends','North ↑    /    Both floors ±0.00    /    6 × 9 axes')
 for t,walls,name in [(0,P,'20   /   Etching & repair'),(1,J,'21   /   Winter garden')]:
  x=walls[0][0];frame(140+t*738-x*65,228-14*65,65)
  dim(x,x+6,13.56,'6.00')
  box(x,14,6,9,'#efdfc9','none')
  if not t:
   furn(-1.72,14.38,1.86,.68,'sink')
   furn(-1.7,16.18,.88,3.38,'maple')
   furn(-1.72,19.85,.85,2.12,'files')
   furn(2,17.45,1.2,2,'press','#829aa0')
   oval(1.92,18.46,.1,.43,ink)
   furn(2.91,20.34,.8,2.11,'rack')
   furn(2.02,14.26,1.58,.62,'plate')
   chair(-.44,18.7);furn(-.21,21.76,1.75,.48)
   line((1,14),(1,15.85),(1,21.24),c=gold,w=2,dash='6 5')
  else:
   for i in range(1,9):
    for a in [20,26]:box(a-.09,14+i-.04+(.2 if a==20 and i==3 else 0),.18,.08,ink)
   for a,b,l in [(20.3,17.55,4.25),(24.7,14.44,7.45)]:
    furn(a,b,1,l)
    for i in range(int(l/.63)):oval(a+.5,b+.38+i*.63,.25,.27,['#68856a','#acb77b','#97a278'][i%3])
   furn(22.36,14.32,1.69,.8,'potting');furn(24,21.95,.62,.64,'','#c9a366',.12)
   line((21.2,14),(21.2,16.6),(23,16.6),(23,23),c=gold,w=2,dash='6 5')
  walls2(walls)
  for z in (14,17,20,23):label(x-.44,z+.08,str(z))
  label(x+3,23.89,name,20)
 end('wings')
wings()
def site():
 start('01','A clearing between orchards','North ↑    /    Finished grades in metres    /    50 × 50 enclosure',1150)
 frame(318,316,19)
 box(-13,-8,50,50,'#dce1ce',ink,2)
 box(-12.6,-7.6,49.2,49.2,'none','#84956f',9)
 for x in [-10,-5,30,34]:
  for z in [-3,4,11,18,25,32,38]:
   if x==30 and z in (4,11):continue
   oval(x,z,1.85,1.82,'#a1b189',grey);oval(x,z,.12,.12,ink)
 for x in [27,28.6,30.2]:box(x,1,1.2,12,'#a7966e')
 box(10.6,-8,3.8,8,'#ebddc4','none');box(12,-4,11,2.6,'#ebddc4','none');box(20,-2,2.6,3,'#ebddc4','none')
 box(-2,10,28,15,'#ecdfc7',grey)
 for x in [6.2,13.05]:
  for z in [12.4,18.7]:box(x,z,4.75,4.54,'#abba82',grey,1,.7)
 oval(13.95,16,3.2,3.35,'#819656',ink);oval(13.95,16,.25,.23,ink)
 box(-2,25,28,7,'#7ea9a2',ink,2)
 for i in range(8):
  for x in [0,19.5]:oval(x+i*.6,30+sin(i),.5,.22,'#aaba85',teal)
 box(26,28,8,1.6,'#7ea9a2',ink)
 box(26.6,27.4,1.8,2.8,'#c69367')
 for x,z,b,h,col in [(0,0,24,10,'#eed4ac'),(-2,14,6,9,'#c88e75'),(20,14,6,9,'#bcdbd2'),(.08,10,1.8,4,'#d7d0c1'),(20,10,2,4,'#d7d0c1')]:box(x,z,b,h,col)
 for x,z,b,h in [(0,5,24,5),(1,14,1,23),(23,14,23,23)]:line((x,z),(b,h),c=grey,dash='3 3')
 line((12.5,-7),(12.5,6.4),(7.38,6.45),(6.80,6.82),(6.80,9.18),(1.1,9.18),(1.1,15.9),(4.99,15.9),(4.99,24),(12,24),(12,9.5),(12.5,6.4),(21.75,6.4),(20.80,9.3),(20.80,10.9),(21.2,12),(21.2,16.6),(23,16.6),(23,24),(27.5,24),(27.5,34),(12,34),c=gold,w=3,dash='7 4')
 line((12,34),(3.54,10),c=teal,w=2)
 line((4,3.34),(4.2,10),c=teal,w=2)
 line((23,21),(23,29),c=teal,w=2)
 for x,z,t in [(4,2.6,'02'),(12,2.6,'03'),(20,2.6,'09'),(.1,20,'20'),(24.6,20,'21'),(12,28.8,'22    /    −0.45'),(13.9,15,'23')]:label(x,z,t,15,ink,bold=True)
 scale(-11,40)
 frame()
 key(1055,201,[('N','Gravel forecourt  ±0.00'),('02','Music & sitting room'),('03','Entrance to garden room'),('09','Kitchen to vegetable beds'),('20','Print house  /  west'),('21','Glasshouse  /  east'),('22','28 × 7 pond, east spillway'),('23','Pear  /  X13.95  Z16.00'),('S','Orchard lookout  +0.30')],52)
 label(1055,717,'ROUTES & VIEWS',16,gold,'start',True)
 for j,(c,d,t) in enumerate([(gold,'7 4','Daily circuit'),(teal,'','Sights to glass & water'),(grey,'3 3','Roof ridges')]):
  line((1055,764+j*40),(1100,764+j*40),c=c,dash=d,w=3);label(1114,770+j*40,t,16,ink,'start')
 for i,t in enumerate(['Lane enters from the north.','Court falls to −0.12 at coping.','Footbridge crosses the outfall.','Keep the south bank wild.']):label(1055,940+i*30,t,16,ink,'start')
 end('site')
site()
def arch(x,y,r,s,f):
 path(f'M{pt(x,y)} v{-s*S} a{r*S} {r*S} 0 0 1 {2*r*S} 0 v{s*S} Z',ink,1.6,f)
def heights(id,i,k,t):
 a,h={'c':(0,2.43 if id=='U' else 2.2 if id=='J' else 2.55),'a':(.5,4.55),'l':(0,3.57),'w':(.78,2.43 if id=='U' else 2.95 if id=='P' else 3.16),'d':(0,2.2 if id=='J' else 2.28 if id=='U' else 2.42)}[t]
 if id=='G' and i==0 and k==11.65:h=3.16
 if t=='w' and ((id=='G' and (k==14.6 or i==2 or i==0 and k==9)) or (id=='U' and i==0 and k==6)):a=1.22
 if id=='G' and i==0 and k==9:a,h=3.24,4.54
 if id=='P' and i==3:a=.72
 return a,h
def sections():
 start('05','Sections through the estate','A   /   X 9.075   ·   B   /   Z 18.00   ·   C   /   X 23.00',1130)
 frame(116,604,35)
 box(-.2,-8.3,10.4,8.3,'#f2ddbd')
 line((-.55,-7.926),(5,-11.7),(10.55,-7.926),c=ink,w=8)
 for x in [-.2,9.8]:box(x,-8.3,.4,8.3,ink)
 box(0,-8.30,10,.20,ink);box(0,0,10,.3,ink)
 box(5.4,-5,4.6,.35,ink);box(.45,-2.5,1.31,.2,ink);box(7.4,-4.65,.2,4.65,ink)
 # A cuts the two north stair lights and an open loggia arch below the south light.
 for y,wall,i,z in [(0,'G',0,0),(5,'U',0,0),(0,'G',3,10),(5,'U',3,10)]:
  for k,d,kind in (U if wall=='U' else G)[i][4]:
   if k<9.075<k+d:
    a,h=heights(wall,i,k,kind)
    if kind=='l':h=2.42+(1.15**2-(9.075-k-1.15)**2)**.5
    box(z-.205,-y-h,.41,h-a,paper if kind=='l' else '#b8cac1','none')
 for i in range(14):
  for z,y in [(5.4-.28*i,-2.5*(i+1)/14),(1.76+.28*i,-2.5-2.5*(i+1)/14)]:
   line((z,y+.17857),(z,y),(z+(-1 if y>=-2.5 else 1)*(.28 if i!=13 else 0),y),w=2)
   if i%2==0:line((z,y),(z,y-.96),w=1)
 for a,b in [((5.4,-1.139),(1.76,-3.46)),((1.76,-3.639),(5.4,-5.96))]:line(a,b,c=gold,w=3)
 line((5.4,-6.1),(5.4,-5),w=3)
 for y in [0,2.5,5,8.1,11.7]:label(-.55,-y+.14,'+'+str(y),14,ink,'end')
 label(4.8,1.2,'A     Stair   /   return flight projected',17)
 frame(659,316,26)
 label(5,-4.65,'B    Garden',18,ink,'start')
 for x,ht,r,col in [(-2,3.35,5.35,'#cf967c'),(20,2.75,5.15,'#b8d7cc')]:
  over=.30 if x==-2 else .06
  box(x,-ht,6,ht,col);line((x-over,-ht+(r-ht)*over/3),(x+3,-r),(x+6+over,-ht+(r-ht)*over/3),w=4)
  label(x+3,-1.3,f'+{ht:.2f}');label(x+3,-r-.3,f'+{r:.2f}')
 line((-2,0),(4,0),(12,.06),(20,0),(26,0),w=3)
 line((14,0),(13.4,-1.9),(14.1,-3.5),c=ink,w=6);oval(14,-3.8,3.2,2,'#a6b37a')
 frame(663,558,34)
 label(10,-3.5,'C     Glasshouse & water',18,ink,'start')
 box(0,-2.75,9,2.75,'#cbe3d4');box(0,-.6,9,.6,'#ac6956')
 for i in range(10):line((i,0),(i,-2.75),w=2)
 line((0,-2.75),(0,-5.15),(9,-5.15),(9,-2.75),c=grey,dash='5 4')
 box(11,.45,7,.95,'#87aaa8')
 line((-1,0),(9,0),(11,.12),(11,1.4),(18,1.4),(18,.12),(20,-.30),w=3)
 label(14.5,0,'−0.45');label(14.5,2.2,'−1.40');label(20,-.58,'+0.30')
 frame(168,1050,29)
 label(0,-13.05,'S     South face   /   links omitted for clarity',18,ink,'start')
 box(0,-8.3,24,8.3,'#e8c99f');box(-.35,-11.7,24.7,3.4,'#53616b')
 for x in [.38,23.05]:box(x,-12.45,.57,2.2,'#ac6b53')
 for x,d,k in G[3][4]:
  if k=='l':arch(x,0,1.15,2.42,'#8c785e')
  elif k=='a':arch(x,-.5,2.2,1.85,'#79a39c')
  else:
   h=2.42 if k=='d' else 2.55
   box(x,-h,d,h,'#a3b4a2')
 for x,d,k in U[3][4]:
  box(x,-7.43,d,2.43 if k=='c' else 1.65,'#b8cac1');line((x+d/2,-7.43),(x+d/2,-5.78))
 box(19.2,-5,4,.18,ink);box(19.2,-6.1,4,1.1)
 frame();key(970,737,[('A','28 rises  /  2 × 13 goings'),('B','16.00 between wing axes at court'),('C','Two metres from door to coping'),('S','North ridge runs east–west'),('','Slate run 5.00  /  rise 3.40'),('','Garden windows at +5.78'),('','Bedroom balcony at +5.00')])
 end('sections')
sections()
def axo():
 start('06','Below the cornice','South-east   /   Horizontal cut at 1.25 m    ·    Roofs removed',1110)
 frame(835,221,24)
 def proj(x,z,y=0):return (.866*(x-z),.5*(x+z)-y)
 def face(v,f):
  q=[proj(*p) for p in v];line(*q,q[0],f=f,w=1)
 def block(x,z,x1,z1,h,c):
  face([(x,z1),(x1,z1),(x1,z1,h),(x,z1,h)],c)
  face([(x1,z),(x1,z1),(x1,z1,h),(x1,z,h)],'#bfb093')
  face([(x,z,h),(x1,z,h),(x1,z1,h),(x,z1,h)],ink)
 face([(-2,0),(26,0),(26,25),(-2,25)],'#eadcc0')
 face([(-2,25),(26,25),(26,32),(-2,32)],'#88aea9')
 for x in [6.2,13.05]:
  for z in [12.4,18.7]:face([(x,z),(x+4.75,z),(x+4.75,z+4.54),(x,z+4.54)],'#a1b17a')
 for x,b in [(.08,1.88),(20,22)]:face([(x,10),(b,10),(b,14),(x,14)],'#bdc9ba')
 for walls,col in [(G,'#f3d4a5'),(P,'#c38867'),(J,'#9cc4b5')]:
  parts=[]
  for i,(x,z,b,e,holes) in enumerate(walls):
   t=thickness(walls,i)/2;h=z==e;v=x if h else z
   for k,d,kind in holes+[(b if h else e,0,'')]:
    def part(u,vv,H):parts.append((u if h else x-t,z-t if h else u,vv if h else x+t,z+t if h else vv,H))
    part(v,k,.6 if walls is J else 1.25)
    if kind in ['w','a']:
     sill,_=heights('G' if walls is G else 'P',i,k,kind)
     part(k,k+d,min(sill,1.25))
    v=k+d
  for part0 in sorted(parts,key=lambda p:sum(p[:4])):block(*part0,col)
 for x,z,t in [(4,6,'02'),(12,4,'03'),(20,6,'09'),(1,18,'20'),(23,18,'21'),(12,28,'22')]:
  a,b=proj(x,z);oval(a,b,.55,.55,paper);label(a,b+.18,t,15)
 frame();key(1176,196,[('02','Music'),('03','Hall'),('09','Breakfast'),('20','Press'),('21','Glasshouse'),('22','Pond')],35)
 label(58,1064,'Shell study   /   Window cuts show openings. Use the register for sill returns and the roofed links.',17,teal,'start')
 end('cut')
axo()
def register():
 r=['# Wall and aperture register','','[Construction key](../construction.md) · [Plans](README.md)','','Absolute X,Z endpoints in metres on finished wall axes. Stations run east along X or south along Z. Each cut gives start → end, width and local sill → head above finished floor. A blank wall stays solid. Add 5 to upper heights. For J, cuts are doors through a glazed field.','','| Run | From → to | Wall mm | Cuts in metres |','|---|---|---:|---|']
 for id,walls in [('G',G),('U',U),('P',P),('J',J)]:
  for i,(x,z,b,e,holes) in enumerate(walls):
   cuts=[]
   for k,d,t in holes:
    a,h=heights(id,i,k,t)
    cuts.append(f'**{t.upper()}** {k:g}→{k+d:g} × {d:g} ({a:g}→{h:g})')
   r.append(f'| {id}{i+1:02} | {x},{z} → {b},{e} | {thickness(walls,i)*1000:.0f} | '+ ' · '.join(cuts)+' |')
 OUT.joinpath('openings.md').write_text('\n'.join(r)+'\n')
register()
def elevations():
 start('07','Inside faces','Millimetres    /    Finished floor as zero    /    Facing south, then north',1040)
 frame(116,598,.09)
 box(0,-4650,8000,4650,'#476b69')
 for j in range(10):
  box(j*800,-1250,800,1250,'#234848')
  box(j*800+80,-1150,640,925,'none','#90a095')
 box(0,-4650,1465,115,'#ebe2cf')
 box(6135,-4650,1865,115,'#ebe2cf');box(0,-170,8000,170,'#213b3c')
 box(6350,-2420,1100,2420,'#c8ae8b')
 arch(1515,-500,2285,1850,'#805035')
 arch(1600,-500,2200,1850,'#dce4db')
 for j in range(1,6):
  x=j*4400/6
  line((1600+x,-500),(1600+x,-2350-(2200**2-(2200-x)**2)**.5),w=4 if j==3 else 2)
 for y in [1425,2350]:line((1600,-y),(6000,-y),w=3)
 dim(1600,6000,530,'4400    /    Six lights')
 label(6900,380,'1100')
 frame();key(930,217,[('A','02   /   X 8 → 0'),('01','Crown 4550  ·  spring 2350'),('02','Sill 500  ·  return 210'),('03','Glazing bar 24  ·  centre 48'),('04','Outer frame 70 × 95'),('05','Panel module 800  ·  cap 1250'),('06','Service leaf to covered walk'),('07','N19 lining 85  ·  50 to cornice')])
 frame(116,961,.09)
 box(0,-3200,8000,3200,'#e6dfce');box(1200,-2420,1000,2420,'#b2ab96');box(4650,-2420,1000,2420,'#b2ab96')
 for x,n in [(3020,2),(5910,3)]:
  d=695 if x==3020 else 600
  for j in range(n):
   u=x+j*d;box(u,-870,d,870,'#caa457')
   box(u+60,-810,d-120,650)
   box(u,-2260,d,810,'#d6b166');box(u+45,-2215,d-90,720)
  box(x,-910,d*n,40,ink)
 box(3020,-910,900,910,'#aba99f');box(3020,-1650,900,200,paper,paper);box(3020,-1810,900,160,'#939e97')
 dim(5910,7710,420,'3 × 600')
 frame();key(930,727,[('K','09   /   X 16 → 24   ·   lower 3200'),('01','Larder left  ·  wash right'),('02','900 cooker  ·  490 pull-out'),('03','Top 910  ·  wall cases 1450–2260'),('04','Top depth 680  ·  upper 330')])
 end('faces')
elevations()
def grid(i,name,items):
 start(i,name,'Millimetres    /    Independent scales    /    Construction key in catalogue',1050)
 for n,(title,a,b,draw,s,x,y) in enumerate(items):
  l=52+n%3*476;t=155+n//3*435
  frame();box(l,t,445,409,'#f4edde','none');label(l+20,t+36,title,19,ink,'start',True)
  label(l+20,t+352,a,16,teal,'start');label(l+20,t+381,b,15,ink,'start')
  frame(l+x,t+y,s);draw()
def trim():
 box(-30,0,30,145,'#dac4a4')
 line((0,0),(125,0),(125,18),(108,18),(108,33),(86,33),(74,55),(54,68),(32,78),(32,98),(18,98),(18,115),(0,115),(0,0),f='#fffbec')
 dim(0,125,-17,'125')
def skirt():
 box(-26,-210,26,210,'#c6b495');box(0,-210,16,210,'#67877c')
 line((0,-170),(24,-170),(24,-155),(30,-150),(30,-24),(34,-24),(34,0),(0,0),(0,-170),f='#496c61')
 line((0,0),(160,0),(160,18),(0,18),f='#c79c68');label(88,-90,'170')
def sill():
 box(0,-90,400,90,'#ccb898')
 line((-45,-135),(460,-155),(460,-90),(-45,-90),(-45,-135),f='#bfb49d')
 box(95,-225,95,84,'#315e58');box(135,-358,8,133,'#8abaaf')
 dim(190,400,-252,'210 inner');label(50,-274,'Out')
def door():
 box(0,-2280,1000,2280,'#adb39a')
 for j in [0,1]:box(95,-2170+j*980,810,870)
 oval(862,-980,35,35,gold);dim(0,1000,250,'1000')
def sash():
 box(0,-1650,1200,1650,'#fdf5da')
 for j in range(2):
  for k in range(3):box(70+j*540,-1580+k*508,520,488,'#aac6bf')
 dim(0,1200,210,'1200')
def eave():
 box(0,0,400,430,'#d0bca1');line((-350,374),(620,-286),w=14,c='#475460')
 line((-350,350),(620,-310),w=4);path('M'+pt(-478,368)+f' a{75*S} {75*S} 0 0 0 {150*S} 0',gold,5)
 dim(-350,0,510,'350')
grid('08','Edges of a room',[
 ('N01   /   Cornice','115 drop  ·  125 throw','Lime over run moulding',trim,1.33,146,114),
 ('N02   /   Panel foot','16 field  ·  30 plinth  ·  34 shoe','18 parquet over bed',skirt,1,153,289),
 ('N03   /   Sill section','400 wall  ·  8 glass  ·  95 frame depth','Stone nose 45 beyond render',sill,.62,95,308),
 ('N04   /   Panel door','1000 × 2280 upper opening','Head / jamb 55  ·  pull at 980',door,.095,174,289),
 ('N05   /   Upper casement','1200 × 1650  ·  2 × 3','70 edge  ·  20 meeting bars',sash,.132,148,291),
 ('N06   /   House eave','Rise 680 per 1000  ·  Ø150 gutter','350 past face  ·  slate over timber',eave,.29,192,160)])
end('edges')
def flight():
 for j in range(4):
  x=j*280;y=-j*5000/28
  box(x,y,280,42,'#be8a57');box(x+18,y+42,21,5000/28-42,'#926443')
  for dx in [50,144,238]:line((x+dx,y),(x+dx,y-960-dx*2.5/3.64),w=2)
 line((0,-960),(1120,-960-1120*2.5/3.64),c=gold,w=6)
 dim(0,280,360,'280')
def guard():
 box(0,-1100,1500,55,'#945c39')
 for j in range(16):box(j*99,-1045,15,1045,ink)
 box(0,0,1500,110,'#b6a586');dim(0,1500,275,'1500')
def gh():
 line((0,0),(0,-2750),(3000,-5150),(6000,-2750),(6000,0),(0,0),w=5,f='#bfd6cb')
 for x in range(0,6001,1000):line((x,0),(x,-5150+abs(x-3000)*.8),w=2)
 for x in [0,3700]:box(x,-600,2300,600,'#a06b54')
 box(2300,-2200,1400,2200,'#dce3cf');dim(0,6000,600,'6000')
def counter():
 box(0,-870,600,770,'#d8b96f');box(0,-910,680,40,'#b4a580')
 box(0,-100,530,100,'#98865a');box(0,-2260,330,810,'#d5b269')
 label(1100,-895,'910');label(1100,-1450,'1450');label(1100,-2210,'2260')
def shelf():
 for j in range(4):
  box(j*860,-2370,840,2370,'#a7815f')
  for k in range(6):box(j*860+24,-2300+365*k,792,341,'#745039')
 dim(0,3420,265,'3420')
def stool():
 oval(0,-490,220,41,'#5c473d')
 for sign in [-1,1]:
  line((0,-107),(sign*145,-36),(sign*190,-36),(sign*190,0),(sign*145,0),(0,-44),f='#976640')
 q=[(42,-450),(42,-410),(74,-381),(74,-344),(48,-330),(35,-245),(54,-184),(54,-102),(70,-70),(48,-45)]
 line(*q,*[(-x,y) for x,y in q[::-1]],q[0],f='#996741')
 dim(-220,220,73,'440')
grid('09','Things made in runs',[
 ('N07   /   Stair sample','14 rises per flight  ·  178.571…','42 tread  ·  rail follows nosings',flight,.114,152,270),
 ('N08   /   Guard','1100 high  ·  15 square bars','99 centres  ·  rail 55 deep',guard,.18,86,286),
 ('N09   /   Glass gable','600 brick  ·  eave 2750  ·  apex 5150','Door 1400 × 2200  ·  9 side bays',gh,.041,97,283),
 ('N10   /   Kitchen section','Plinth 100  ·  door flush at 600','40 limestone  ·  540 clear above',counter,.096,145,298),
 ('N11   /   Bookcases','840 × 320 × 2370  ·  20 between','24 shelves  ·  341 clear',shelf,.089,71,289),
 ('N12   /   Piano stool','Ø440 cushion  ·  crown 531','Four splayed feet  ·  R190',stool,.39,222,280)])
end('runs')
def bench():
 box(0,-900,1680,55,'#b68250')
 for x in [130,1460]:box(x,-845,90,845,'#ae865b')
 box(220,-300,1240,65,'#926642');dim(0,1680,180,'1680')
def tray():
 box(0,-715,550,32,'#824137');box(0,-745,550,30,'#a4733e')
 for x in [24,496]:box(x,-683,30,683,ink)
 box(54,-110,442,18,ink);dim(0,550,102,'550')
def water():
 box(-500,0,500,110,'#a29b80');box(-360,110,320,650,'#aa9075')
 box(-40,330,990,430,'#8dbab9');line((-180,60),(235,96),(235,143),c=gold,w=6)
 line((235,143),(235,330),c=teal,dash='3 5');label(642,301,'−450');label(702,151,'187 fall')
def link():
 for x in [0,1690]:box(x,-2880+x/6,110,2880-x/6,ink)
 line((-120,-2900),(1920,-2560),c=gold,w=8)
 dim(0,1800,224,'1800')
def table():
 box(0,-750,2270,44,'#b7764b');box(92,-706,2086,82,'#a76744')
 for x in [98,2092]:box(x,-624,80,624,'#784c35')
 dim(0,2270,200,'2270')
def wall():
 for j,(x,w,f) in enumerate([(0,16,'#ead7be'),(16,366,'#c5a78a'),(382,18,'#fef8e0')]):box(x,-250,w,250,f)
 dim(0,400,42,'400')
grid('10','Making and shelter',[
 ('N13   /   Workshop trestle','Pair at 1700 pitch  ·  880 deep','Maple top 55  ·  stretcher 65',bench,.19,63,271),
 ('N14   /   Cast table','460 deep  ·  velvet inset 8','Lip height 30  ·  leg 30',tray,.26,151,285),
 ('N15   /   Copper outlet','Coping −120  ·  end +143 down','Return below the sill  ·  no float',water,.22,165,95),
 ('N16   /   Covered link','110 posts  ·  1 in 6 crossfall','Zinc over oak  ·  reverse east',link,.074,159,299),
 ('N17   /   Supper table','1040 deep  ·  44 top  ·  82 apron','Pair tenons at corner  ·  80 legs',table,.16,42,248),
 ('N18   /   House wall','16 outer lime  ·  366 masonry','18 inner plaster before joinery',wall,.74,74,278)])
end('making')
def colours():
 start('11','Colour carried from room to room','sRGB study chips    /    Large fields to small accents',1050)
 frame()
 for i,(name,p) in enumerate([
 ('01   Evening','803e39 5d312c 76713f b58b5f d6b795'),
 ('02   Listening','476b69 234848 633227 b46942 dccbac'),
 ('03   Threshold','ddd4bf 873e38 485461 946240 b3a278'),
 ('09   Breakfast','ddd4bf d6b166 a45941 536884 494846'),
 ('11   Guest','d9c49d 958660 536349 705236 824834'),
 ('13   Writing','304857 55382a 8f5444 d6c9ae b28d67'),
 ('18   Bath','ede5d5 98b8ac a3a49a 856d5b d09978'),
 ('19   Sleep','c59082 d6c9ae 656843 394969 956947'),
 ('20   Ink','ddd4bf 506777 b9865b 964636 683145'),
 ('21   Glass','435744 8b9a4e 9d6247 203c37 e3c469'),
 ('22   Water','345450 a09c87 778149 535969 9c5d45')]):
  z=169+i*77
  label(64,z+32,name,18,ink,"start")

  x=275
  for col,w in zip(p.split(),[365,290,220,151,125]):
   box(x,z,w,41,'#'+col,'none')
   label(x,z+60,'#'+col.upper(),14,ink,'start')
   x+=w+4
 end('pigments')
colours()

def craft():
 start('12','From the table to the bank','N19–24   /   Profiles, plans and elevations in millimetres',972)
 frame()
 for i,(title,note) in enumerate([
  ('19    /    Ring section','85 face   ·   max 32 relief   ·   R2200 inside'),
  ('20    /    Fruit frame','1800 × 2100   ·   400 wire pitch'),
  ('21    /    Breakfast tray','420 × 280   ·   12 lip   ·   R22 outside'),
  ('22    /    Coping return','500 × 90   ·   18 bevel   ·   10 drip'),
  ('23    /    Paper rack','2100 × 1840   ·   12 trays at 135'),
  ('24    /    Heel grate','100 × 60   ·   8 slots at 20')]):
  x=58+477*(i%3);y=176+386*(i//3)
  label(x,y,title,22,ink,'start');label(x,y+306,note,17,teal,'start')
 frame(92,405,4)
 line(*[(x,-y) for x,y in [(0,0),(0,20),(9,20),(9,26),(18,26),(22,32),(36,32),(42,23),(73,23),(73,16),(85,16),(85,0),(0,0)]],f='#d29d68')
 frame(638,442,.114)
 for x in [0,870,1740]:box(x,-2100,60,2100,'#855638')
 for j in range(5):line((0,-350-400*j),(1800,-350-400*j),w=1.6)
 frame(1068,225,.79)
 box(0,0,420,280,'#855638',r=22);box(12,12,396,256,'#dfbc86',r=10)
 for x,z,r in [(-103,-49,48),(20,65,45),(102,-48,55)]:oval(x+210,z+140,r,r,paper)
 frame(78,681,.77)
 line((0,0),(482,0),(500,18),(500,90),(475,90),(475,80),(465,80),(465,90),(0,90),(0,0),f='#cdbba4')
 box(0,90,440,102,'#b67853');box(440,90,1,100,ink)
 frame(607,820,.124)
 for x in [0,1030,2060]:box(x,-1840,40,1840,'#835139')
 for j in range(12):box(40,-175-135*j,2020,15,'#ca9968')
 frame(1144,624,2)
 box(0,0,100,60,'#977954');box(6,6,88,48,'#dae6de')
 for j in range(5):box(6+20*j,0,8,6,ink)
 label(50,94,'Section across channel',15)
 end('craft')
craft()

def sources():
 import re
 rows=re.findall(r'alt="([^"]+)"> .*? · `(#[0-9a-fA-F]{6})`', (OUT.parent/'samples.md').read_text())
 assert len(rows)==28
 start('13','From the source drawer','Encoded colour means or recipe tints   /   Before room colour',1050)
 frame()
 for i,(name,c) in enumerate(rows):
  x=60+(i%4)*350
  y=196+(i//4)*115+(35 if i>=16 else 0)
  if i in (0,16):
   label(60,y-22,'BISKIQ    /    QUALIFIED MAP SETS' if not i else 'AMBIENTCG    /    RECEIVED FOR COMPARISON',15,gold,'start',True)
  box(x,y,321,55,c,'#907859')
  label(x,y+81,name,16,ink,'start')
  label(x+320,y+81,c.upper(),15,teal,'end')
 end('drawer')
sources()
