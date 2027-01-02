"""Sun position, glass and refraction for the Three Lights plates. Hand geometry, never the engine."""
import numpy as np
from math import *
lat,lon=radians(48.86),2.35
def sun(doy,ut):
    g=2*pi/365*(doy-1+(ut-12)/24)
    eq=229.18*(0.000075+0.001868*cos(g)-0.032077*sin(g)-0.014615*cos(2*g)-0.040849*sin(2*g))
    d=0.006918-0.399912*cos(g)+0.070257*sin(g)-0.006758*cos(2*g)+0.000907*sin(2*g)-0.002697*cos(3*g)+0.00148*sin(3*g)
    st=ut*60+eq+4*lon; h=radians(st/4-180)
    el=asin(sin(lat)*sin(d)+cos(lat)*cos(d)*cos(h))
    az=atan2(-sin(h),tan(d)*cos(lat)-sin(lat)*cos(h))
    return degrees(el),degrees(az)%360
def flint(l): # SF10-like Sellmeier (published N-SF10), l in um
    B=(1.62153902,0.256287842,1.64447552);C=(0.0122241457,0.0595736775,147.468793)
    return sqrt(1+sum(b*l*l/(l*l-c) for b,c in zip(B,C)))
def refr(d,n,eta):
    c=-d@n
    if c<0:n=-n;c=-c
    k=1-eta*eta*(1-c*c)
    return None if k<0 else eta*d+(eta*c-sqrt(k))*n
def sdir(el,az):
    e,a=radians(el),radians(az); return -np.array([cos(e)*sin(a),cos(e)*cos(a),sin(e)])
