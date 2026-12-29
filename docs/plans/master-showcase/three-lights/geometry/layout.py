"""Room in metres, X east, Y north, Z up. Run for the sun and prism table. Times are UTC+2."""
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
if __name__=='__main__':
    M=np.array([5.8,1.5,1.05]);PR=np.array([3.7,1.5,1.2]);BA=np.array([1.5,2.0,.45])
    for ut in np.arange(8,16.1,.5):
        el,az=sun(281,ut);d=sdir(el,az)
        print(ut+2,round(el,1),round(az,1),'lit m/p/b',lit(M,d),lit(PR,d),lit(BA,d),'floor y %.2f-%.2f drift %.2f'%(sill/-d[2]*d[1],head/-d[2]*d[1],d[0]/d[1]),'basin',[ (w,np.round(q,2).tolist()) for w,q in[hit(BA,d*[1,1,-1])]])
    el,az=sun(281,11);d=sdir(el,az);print(el,az,d)
    for roll in range(180,300,5):
        s=''
        for l in(.42,.55,.68):
            for i,j,o,c in pr(d,roll,flint(l)):
                if (i,j) in((0,1),(1,0)):
                    w,q=hit(PR,o);s+=f' {int(l*1000)}:{w}({q[0]:.2f},{q[1]:.2f},{q[2]:.2f})'
        if s:print(roll,s)
