"""Plate coordinates in metres, east / north / up. Display clock is House UTC+01."""
from phys import *
W,D,H,T=7.8,5.4,3.6,.35
bays=[1.85,3.95,6.05];bw=1.6;sill,head=.3,3.0
def lit(P,d):
    for i,c in enumerate(bays):
        ok=True
        for y in(0,-T):
            t=(P[1]-y)/d[1]
            q=P-t*d
            if not(abs(q[0]-c)<bw/2 and sill<q[2]<head):ok=False
        if ok:return i
    return None
def hit(P,o):
    c=[]
    if o[1]>1e-6:c.append(((D-P[1])/o[1],'N'))
    if o[1]<-1e-6:c.append((-P[1]/o[1],'S'))
    if o[0]>1e-6:c.append(((W-P[0])/o[0],'E'))
    if o[0]<-1e-6:c.append((-P[0]/o[0],'W'))
    if o[2]>1e-6:c.append(((H-P[2])/o[2],'C'))
    if o[2]<-1e-6:c.append((-P[2]/o[2],'F'))
    t,w=min(c);return w,P+t*o
def pr(d,roll,n,A=45):
    # faces normals: two sides at +-(180-A)/2 from apex axis, base opposite
    a=(180-A)/2
    ns=[np.array([0,sin(radians(roll+t)),cos(radians(roll+t))]) for t in(a,-a,180)]
    r=[]
    for i in range(3):
        if d@ns[i]<0:
            t=refr(d,ns[i],1/n)
            for j in range(3):
                if j!=i and t@ns[j]>0:
                    o=refr(t,ns[j],n)
                    if o is not None:r.append((i,j,o,-d@ns[i]))
    return r

# A and B are drawing set-outs. No runtime state or engine measurements here.
V=lambda *a:np.array(a,float)
MIR=V(5.65,1.45,1.25)
PRI=V(1.65,1.8,1.2)
BAS=(3.0,4.9,1.35,2.25,.45)
SCR=(V(.5,3.0,0),V(.72,4.2,0),1.85)
STEP=V(2,.70,0)
ROLL=195
DAY=281
UTC=11
def prism_section(roll=ROLL):
    # 45 degree apex, 120 mm altitude. Axis through the centroid.
    a=radians(roll)
    axis=V(0,sin(a),cos(a))
    side=V(0,cos(a),-sin(a))
    half=.12*tan(pi/8)
    return (.08*axis,-.04*axis+half*side,-.04*axis-half*side)

def prism_ray(d,l,roll=ROLL):
    # Sample the middle of the south face. Check the exit is on the finite
    # north face. Skip other orders, end faces and internal reflections.
    apex,south,north=prism_section(roll)
    start=(south+apex)/2
    angle=radians(roll+67.5)
    if d@V(0,sin(angle),cos(angle))>=0:return None
    n=flint(l)
    inside=refr(d,V(0,sin(angle),cos(angle)),1/n)
    for i,j,v,_ in pr(d,roll,n):
        if (i,j)!=(0,1):continue
        t,u=np.linalg.solve(np.column_stack((inside,apex-north))[1:],(apex-start)[1:])
        end=start+t*inside
        if t>0 and 0<u<1 and abs(end[0])<.3:
            return PRI+start,PRI+end,v,hit(PRI+end,v)
