// Cold first arrivals through disjoint openings. Compile with C++17, no fast math.
#include <algorithm>
#include <array>
#include <cassert>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <vector>
#include <chrono>
#include <cstdlib>
#include <cstring>
using namespace std;
using Clock = chrono::steady_clock;
double ms(Clock::time_point t) { return 1e3*chrono::duration<double>(Clock::now()-t).count(); }
struct RNG {
    uint64_t state;
    double u() {
        uint64_t x = (state += 0x9e3779b97f4a7c15ULL);
        x = (x^(x>>30))*0xbf58476d1ce4e5b9ULL;
        x = (x^(x>>27))*0x94d049bb133111ebULL;
        return ((x^(x>>31))>>11)*0x1p-53;
    }
};
struct Range {
    double a=0,b=0;
    double size() const { return b-a; }
    double at(double u) const { return a+size()*u; }
    bool inside(double v) const { return a<=v && v<b; }
};
struct Rect { Range x,y; bool has(double a,double b) const { return x.inside(a)&&y.inside(b); } };
struct Gate { Rect box; bool mirror; double gain; };
struct Panel { Rect box; double distance; int side; };
struct Source { Rect box; double gain; bool point() const { return !box.x.size(); } };
struct Scene {
    vector<Source> lights;
    vector<Gate> front;
    vector<Rect> stops[2];
    vector<Panel> panels;
    double blade[2];
    bool filter=false;
    int nx,ny;
    int cells() const { return nx*ny*int(panels.size()); }
};
// Mixed fixture. Black partitions. Rear glazing lies behind the emitters.
// All distances below are optical-axis distances in unfolded air.
constexpr double D1=1., D2=2.45, DB=2.8, BETA=.61;
Scene build(int scale, int variant, bool edit=false){
    Scene w;
    w.nx=12*scale; w.ny=8*scale;
    w.lights={{{{-.74,-.36},{-.21,.11}},1.},{{{.54,.54},{.16,.16}},.86},
              {{{-.08,.24},{.26,.46}},.74}};
    // The fourth window is deliberately narrow. No adjacency or panel list per lamp.
    w.front={{{{-.96,-.48},{-.43,.44}},true,.92},
             {{{-.42,.06},{-.55,.51}},false,.88},
             {{{.14,.65},{-.42,.55}},false,.94},
             {{{.78,.795},{-.38,.35}},true,.98}};
    for(int s:{0,1}) {
        w.blade[s]= (variant==0 ? 100. : (s ? 1.48 : .77))+(edit && s ? .13:0.);
        for(int k=-3;k<=3;k++){
            double x=.88*k+.08*s, y=.11*((k+4)%3-1);
            w.stops[s].push_back({{x-.39,x+.39},{y-.86,y+.86}});
        }
        for(int k=-2;k<=2;k++){
            double x=1.34*k;
            w.panels.push_back({{{x-.66,x+.66},{-1.08,1.08}},3.4,s});
        }
    }
    if(variant==2){
        // A bright point fixture behind a 2 mm exit. The opening is not
        // sampled directly by the baseline. It is obtained by clipping.
        w.lights={{{{.54,.54},{.16,.16}},80.},w.lights.front()};
        w.stops[1]={{{1.139,1.141},{-.55,.6}}};
        w.stops[0].clear();
        w.blade[1]=1.37+(edit ? .13:0.);
    }
    w.filter=variant==3;
    return w;
}
// The matte panels are disjoint in x at a common plane (see build).
// Each lamp has unit integrated-band intensity or unit area-integrated
// radiance times gain. Angular transmission of each window = .8 + .2 cos.
// Colour factors below are separable, so visibility is shared by all lanes.
double kernel(double q,bool pt,bool mir) {
    double c=1/sqrt(1+q), a=.8+.2*c;
    return c*c*c*(pt?1:c)*a*(mir?1:a);
}
double film(double sx,double sy){
    return .92+.08*cos(55*sx)*cos(31*sy);
}
struct RGBands { double l[8]={}; };
struct Row { RGBands band; double mean=0,bound=0; };
using Field=vector<Row>;
void add(Row& r,double flux,double error,bool mirror) {
    // Eight band tints, mean one before the front gate's gain.
    r.mean+=flux; r.bound+=error;
    for(int l=0;l<8;l++) r.band.l[l]+=flux*(1+(l-3.5)*(mirror?.004:-.012));
}
struct P {double u,s;};
P mix(P a,P b,double t){return {a.u+(b.u-a.u)*t,a.s+(b.s-a.s)*t};}
struct Poly {
    int n=0; P v[24]{};
    void push(P p){assert(n<24);v[n++]=p;}
    Poly half(double a,double b,double c) const {
        Poly z;
        for(int i=0;i<n;i++){
            P p=v[i], r=v[(i+1)%n];
            double x=a*p.u+b*p.s-c,y=a*r.u+b*r.s-c;
            if(x<=0)z.push(p);
            if((x<0&&y>0)||(x>0&&y<0))z.push(mix(p,r,x/(x-y)));
        }
        return z;
    }
    Poly through(Range src,Range aperture,double d) const {
        return half(src.size(),d,aperture.b-src.a).half(-src.size(),-d,src.a-aperture.a);
    }
    Range range(double a,double b) const {
        Range r{1e30,-1e30};
        for(int i=0;i<n;i++){
            double x=a*v[i].u+b*v[i].s;
            r.a=min(r.a,x);r.b=max(r.b,x);
        }
        return r;
    }
};
Poly first(Range src,Range gate){
    // No slope clipping. Gate gives a finite joint launch domain.
    double a=(gate.a-src.b)/D1,b=(gate.b-src.a)/D1;
    Poly p; p.push({0,a});p.push({1,a});p.push({1,b});p.push({0,b});
    return p.through(src,gate,D1);
}
struct Mom { double m=0,q=0; };
Mom moments(const Poly& p){
    Mom m;
    for(int i=2;i<p.n;i++){
        auto a=p.v[0], b=p.v[i-1], c=p.v[i];
        double w=.5*abs((b.u-a.u)*(c.s-a.s)-(c.u-a.u)*(b.s-a.s));
        m.m+=w; m.q+=w/6*(a.s*a.s+b.s*b.s+c.s*c.s+a.s*b.s+a.s*c.s+b.s*c.s);
    }
    return m;
}
struct Bundle {
    Poly x,y; double ax,ay,cut;
    // ax*u + DB*s + ay*v + BETA*DB*t <= cut
};
Mom lit(const Bundle& h){
    const Poly &x=h.x,&y=h.y;
    auto a=x.range(h.ax,DB), b=y.range(h.ay,BETA*DB);
    if(a.a+b.a>=h.cut)return {};
    if(a.b+b.b<=h.cut){
        auto i=moments(x),j=moments(y);
        return {i.m*j.m,i.q*j.m+i.m*j.q};
    }
    // Sweep the blade coordinate on x. Between projected vertices the x
    // section is linear and the clipped y polygon has linear vertices.
    double knots[48]; int n=0;
    for(int i=0;i<x.n;i++)knots[n++]=h.ax*x.v[i].u+DB*x.v[i].s;
    for(int i=0;i<y.n;i++){
        double k=h.cut-h.ay*y.v[i].u-BETA*DB*y.v[i].s;
        if(k>a.a && k<a.b)knots[n++]=k;
    }
    sort(knots,knots+n);
    Mom z;
    for(int j=1;j<n;j++){
        double d=(knots[j]-knots[j-1])*.5;
        if(d<=0)continue;
        for(int l=-1;l<=1;l++){
            double k=knots[j-1]+d*(1+l*sqrt(.6));
            double low=1e30,high=-1e30;
            for(int i=0;i<x.n;i++){
                P p=x.v[i],r=x.v[(i+1)%x.n];
                double f=h.ax*p.u+DB*p.s,g=h.ax*r.u+DB*r.s;
                if(min(f,g)<=k && k<=max(f,g) && f!=g){
                    double u=mix(p,r,(k-f)/(g-f)).u;
                    low=min(low,u);high=max(high,u);
                }
            }
            if(high<=low)continue;
            double s0=(k-h.ax*low)/DB,s1=(k-h.ax*high)/DB;
            auto t=moments(y.half(h.ay,BETA*DB,h.cut-k));
            double w=(l==0?8.:5.)/9*d*(high-low)/DB;
            z.m+=w*t.m;
            z.q+=w*(t.q+t.m*(s0*s0+s0*s1+s1*s1)/3);
        }
    }
    return z;
}
Range sq(Range a){
    return {a.a*a.b<=0?0:min(a.a*a.a,a.b*a.b),max(a.a*a.a,a.b*a.b)};
}
struct Span { int cell; Poly p; };
vector<Span> spans(Poly p,Range src,Range dest,int count,double d){
    vector<Span> out;
    for(int i=0;i<count;i++){
        Range cell{dest.at(double(i)/count),dest.at(double(i+1)/count)};
        auto cut=p.through(src,cell,d);
        if(cut.n>=3 && moments(cut).m>0)out.push_back({i,cut});
    }
    return out;
}
struct Stats { int pairs=0, stops=0, panels=0, cells=0, visits=0, splits=0, shots=0; double discovery=0, first=0, early=0; };
struct Task { Bundle h; int cell; double gain; bool pt,mir; uint64_t id; };
vector<Task> discover(const Scene& w,Stats& stats,int only=-1){
    vector<Task> out; out.reserve(w.cells());
    int j=0;
    for(auto L:w.lights)for(auto G:w.front){
        auto e=L.box;
        int s=G.mirror;
        int id=j++;
        if(only!=-1 && s!=only)continue;
        auto x=first(e.x,G.box.x),y=first(e.y,G.box.y);
        stats.pairs++;
        int g=0;
        for(auto stop:w.stops[s]){
            int k=g++;
            auto X=x.through(e.x,stop.x,D2),Y=y.through(e.y,stop.y,D2);
            if(X.n<3||Y.n<3)continue;
            stats.stops++;
            for(int i=0;i<(int)w.panels.size();i++){
                auto p=w.panels[i];
                if(s!=p.side)continue;
                auto Xp=X.through(e.x,p.box.x,p.distance),Yp=Y.through(e.y,p.box.y,p.distance);
                if(Xp.n<3||Yp.n<3)continue;
                stats.panels++;
                auto A=spans(Xp,e.x,p.box.x,w.nx,p.distance),B=spans(Yp,e.y,p.box.y,w.ny,p.distance);
                for(auto& a:A)for(auto& b:B){
                    int c=(i*w.nx+a.cell)*w.ny+b.cell;
                    Bundle h{a.p,b.p,e.x.size(),BETA*e.y.size(),w.blade[s]-e.x.a-BETA*e.y.a};
                    if(h.x.range(h.ax,DB).a+h.y.range(h.ay,BETA*DB).a>=h.cut) continue;
                    uint64_t key=(uint64_t(id)*w.stops[s].size()+k)*w.cells()+c;
                    out.push_back({h,c,L.gain*G.gain,L.point(),bool(s),key});
                }
            }
        }
    }
    stats.cells=int(out.size());
    return out;
}
struct Eval {double v=0,err=0;};
struct Node {
    Eval integral;
    double mean=0, value=0;
    bool splitX=false;
};
Node enclose(const Task& t,const Bundle& h,Stats& stats){
    stats.visits++;
    auto m=lit(h);
    if(m.m==0)return {};
    Range a=sq(h.x.range(0,1)), b=sq(h.y.range(0,1));
    double lo=a.a+b.a,hi=a.b+b.b,q=clamp(m.q/m.m,lo,hi);
    double v=kernel(q,t.pt,t.mir);
    double upper=(hi==lo?v:((hi-q)*kernel(lo,t.pt,t.mir)+(q-lo)*kernel(hi,t.pt,t.mir))/(hi-lo));
    return {{m.m*v,m.m*max(0.,upper-v)},q,v,a.size()>=b.size()};
}
double gradient(const Task& t,double q,double v){
    double c=1/sqrt(1+q);
    return -.5*v*c*c*((t.pt?3:4)+(t.mir?1:2)*.2*c/(.8+.2*c));
}
// Return only the improvement over the parent's lower estimate, plus remaining width.
Eval improve(const Task& t,const Bundle& h,Node parent,Stats& stats,int depth,double tol){
    if(parent.integral.err<=tol*parent.integral.v || depth==12)return {0,parent.integral.err};
    stats.splits++;
    bool horizontal=parent.splitX;
    double mid=(horizontal?h.x:h.y).range(0,1).at(.5);
    Bundle child=h;
    Eval sum;
    for(double sign:{1.,-1.}){
        if(horizontal)child.x=h.x.half(0,sign,sign*mid);
        else child.y=h.y.half(0,sign,sign*mid);
        Node b=enclose(t,child,stats);
        if(!b.integral.v) continue;
        double tangent=parent.value+gradient(t,parent.mean,parent.value)*(b.mean-parent.mean);
        double gap=b.integral.v*(1-tangent/b.value);
        assert(gap>=-1e-15);
        auto more=improve(t,child,b,stats,depth+1,tol);
        sum.v+=gap+more.v;
        sum.err+=more.err;
    }
    return sum;
}
P randomPoint(const Poly& p,double area,RNG& rng){
    double u=area*rng.u();
    auto a=p.v[0];
    for(int i=2;i<p.n;i++){
        auto b=p.v[i-1],c=p.v[i];
        double w=.5*abs((b.u-a.u)*(c.s-a.s)-(c.u-a.u)*(b.s-a.s));
        if(w>u) return mix(a,mix(b,c,rng.u()),sqrt(u/w));
        u-=w;
    }
    abort();
}
// Green's theorem. Integrate cos(k*s) over an (emitter coordinate,slope)
// polygon. Subtract a constant from the edge primitive to reduce cancellation.
double harmonic(const Poly& p,double k){
    double sum=0,base=sin(k*p.v[0].s);
    for(int i=0;i<p.n;i++){
        P a=p.v[i],b=p.v[(i+1)%p.n];
        double z=k*(b.s-a.s)*.5;
        double sinc=abs(z)<1.e-5 ? 1.-z*z/6 : sin(z)/z;
        sum-=(b.u-a.u)*(sin(k*(a.s+b.s)*.5)*sinc-base);
    }
    return sum/k;
}
// Integrate the masked affine-in-q tangent, then sample the exact remainder.
Eval hybrid(const Task& t,Stats& stats,int draws,uint64_t seed,bool cv,bool filter,bool modes){
    auto& h=t.h;
    auto a=moments(h.x),b=moments(h.y);
    auto m=cv?lit(h):Mom{};
    double q=m.m>0?m.q/m.m:0;
    double v=cv?kernel(q,t.pt,t.mir):0;
    double slope=gradient(t,q,v);
    double amp=0,known=0;
    if(filter && modes){
        if(h.x.range(h.ax,DB).b+h.y.range(h.ay,BETA*DB).b<=h.cut){
            amp=.08*v;
            known=amp*harmonic(h.x,55)*harmonic(h.y,31);
        }else draws=max(128,draws);
    }
    if(filter){v*=.92;slope*=.92;}
    double sum=0,squares=0;
    RNG rng{seed^(t.id*0x93b51aa774df21b1ULL)};
    for(int j=0;j<draws;j++){
        auto x=randomPoint(h.x,a.m,rng),y=randomPoint(h.y,b.m,rng);
        stats.shots++;
        if(h.ax*x.u+DB*x.s+h.ay*y.u+BETA*DB*y.s>h.cut)continue;
        double z=x.s*x.s+y.s*y.s;
        double attenuation=filter?film(x.s,y.s):1.;
        double delta=kernel(z,t.pt,t.mir)*attenuation-v-slope*(z-q)-amp*((attenuation-.92)/.08);
        sum+=delta;squares+=delta*delta;
    }
    double volume=a.m*b.m;
    double var=draws<2 ? 0 : volume*volume*max(0.,squares-sum*sum/draws)/(draws*(draws-1));
    return {known+v*m.m+volume*sum/draws,var};
}
Field structured(const Scene& w,Stats& stats,double tol,int draws,uint64_t seed,bool cv,int only=-1,bool modes=false){
    auto start=Clock::now();
    auto jobs=discover(w,stats,only);
    Field f(w.cells());
    stats.discovery=ms(start);
    if(draws){
        for(auto& t:jobs){
            auto a=hybrid(t,stats,draws,seed,cv,w.filter,modes);
            add(f[t.cell],a.v*t.gain,a.err*t.gain*t.gain,t.mir);
        }
    } else {
        assert(!w.filter);
        vector<Node> frontier;
        frontier.reserve(jobs.size());
        for(auto& t:jobs){
            auto a=enclose(t,t.h,stats);
            frontier.push_back(a);
            add(f[t.cell],a.integral.v*t.gain,0,t.mir);
            stats.early+=a.integral.v*t.gain;
        }
        stats.first=ms(start);
        for(size_t i=0;i<jobs.size();i++){
            auto& t=jobs[i];
            auto a=improve(t,t.h,frontier[i],stats,0,tol);
            add(f[t.cell],a.v*t.gain,a.err*t.gain,t.mir);
        }
    }
    return f;
}
// Independent physical forward traversal. Sample 25% base, 75% uniform
// first face. The base lives on the emitting hemisphere, including for spots.
Field forward(const Scene& w,int n,uint64_t seed){
    Field f(w.cells());
    RNG rng{seed};
    const double pi=acos(-1.);
    for(auto L:w.lights){
        for(int j=0;j<n;j++){
            double a=L.box.x.at(rng.u()),b=L.box.y.at(rng.u());
            double sx,sy;
            int id=-1;
            if(j<n/4){
                double phi=2*pi*rng.u(),c=L.point()?rng.u():sqrt(rng.u());
                if(!c)continue;
                double r=sqrt(1-c*c)/c;
                sx=r*cos(phi);sy=r*sin(phi);
                for(int i=0;i<(int)w.front.size();i++)
                    if(w.front[i].box.has(a+sx*D1,b+sy*D1)){id=i;break;}
                if(id<0)continue;
            }else{
                id=(j-n/4)%w.front.size();
                auto face=w.front[id].box;
                sx=(face.x.at(rng.u())-a)/D1;sy=(face.y.at(rng.u())-b)/D1;
            }
            auto G=w.front[id];
            int s=G.mirror;
            bool pass=false;
            for(auto p:w.stops[s])if(p.has(a+sx*D2,b+sy*D2)){pass=true;break;}
            if(!pass||a+sx*DB+BETA*(b+sy*DB)>w.blade[s])continue;
            for(int i=0;i<(int)w.panels.size();i++){
                auto p=w.panels[i];
                if(p.side!=s)continue;
                double x=a+sx*p.distance,y=b+sy*p.distance;
                if(!p.box.has(x,y))continue;
                int ix=int((x-p.box.x.a)*w.nx/p.box.x.size()),iy=int((y-p.box.y.a)*w.ny/p.box.y.size());
                double co=1/sqrt(1+sx*sx+sy*sy);
                double measure=co*co*co*(L.point()?1:co);
                double pdf=.25*measure/(pi*(L.point()?2:1))+.75*D1*D1/(w.front.size()*G.box.x.size()*G.box.y.size());
                double pane=.8+.2*co;
                double flux=L.gain*G.gain*measure*pane*(s?1:pane)/(pdf*n);
                if(w.filter)flux*=film(sx,sy);
                add(f[(i*w.nx+ix)*w.ny+iy],flux,0,s);
                break;
            }
        }
    }
    return f;
}
// Independent two-dimensional direction integration. No phase polygons.
// At fixed slopes intersect all rectangular preimages and remove the blade.
double fraction(Range x,Range y,double cut){
    double a=x.size(),b=BETA*y.size(),k=cut-x.a-BETA*y.a;
    if(k<=0)return 0;
    if(k>=a+b)return 1;
    if(!a&&!b)return 1;
    auto pos=[](double v){return max(0.,v);};
    return .5*(k*k-pow(pos(k-a),2)-pow(pos(k-b),2))/(a*b);
}
bool accept(Range& r,Range g,double shift,bool point){
    if(point)return g.inside(r.a+shift);
    r.a=max(r.a,g.a-shift);r.b=min(r.b,g.b-shift);
    return r.b>r.a;
}
Field directional(const Scene& w,int n,uint64_t seed){
    Field f(w.cells());
    RNG rng{seed};
    for(auto L:w.lights)for(auto G:w.front){
        bool pt=L.point();
        auto e=L.box,g=G.box;
        Range a{(g.x.a-e.x.b)/D1,(g.x.b-e.x.a)/D1};
        Range b{(g.y.a-e.y.b)/D1,(g.y.b-e.y.a)/D1};
        int side=G.mirror;
        // Randomly shifted Hammersley points.
        double u=rng.u(),v=rng.u();
        for(int j=0;j<n;j++){
            unsigned r=__builtin_bitreverse32((unsigned)j);
            double x=a.at(fmod(u+double(j)/n,1.)),y=b.at(fmod(v+ldexp(double(r),-32),1.));
            Range X=e.x,Y=e.y;
            if(!accept(X,g.x,D1*x,pt)||!accept(Y,g.y,D1*y,pt))continue;
            double c=1/sqrt(1+x*x+y*y);
            double score=L.gain*G.gain*a.size()*b.size()/n;
            score*=c*c*c*(pt?1:c)*(.8+.2*c)*(side?1:.8+.2*c);
            if(!pt)score/=e.x.size()*e.y.size();
            if(w.filter)score*=film(x,y);
            for(auto stop:w.stops[side]){
                Range A=X,B=Y;
                if(!accept(A,stop.x,D2*x,pt)||!accept(B,stop.y,D2*y,pt))continue;
                for(int i=0;i<(int)w.panels.size();i++){
                    auto p=w.panels[i];
                    if(side!=p.side)continue;
                    Range U=A,V=B;
                    double d=p.distance;
                    if(!accept(U,p.box.x,d*x,pt)||!accept(V,p.box.y,d*y,pt))continue;
                    auto indices=[](Range z,double t,Range box,int m){
                        int k=int(m*(z.a+t-box.a)/box.size());
                        int l=int(m*(z.b+t-box.a)/box.size());
                        return pair<int,int>(max(0,k),min(m-1,l));
                    };
                    auto [x0,x1]=indices(U,d*x,p.box.x,w.nx);
                    auto [y0,y1]=indices(V,d*y,p.box.y,w.ny);
                    for(int k=x0;k<=x1;k++)for(int l=y0;l<=y1;l++){
                        Range h=U,jj=V;
                        if(!accept(h,{p.box.x.at(double(k)/w.nx),p.box.x.at(double(k+1)/w.nx)},d*x,pt)
                         ||!accept(jj,{p.box.y.at(double(l)/w.ny),p.box.y.at(double(l+1)/w.ny)},d*y,pt))continue;
                        double area=pt?1:h.size()*jj.size();
                        double portion=fraction(h,jj,w.blade[side]-DB*(x+BETA*y));
                        add(f[(i*w.nx+k)*w.ny+l],score*area*portion,0,side);
                    }
                }
            }
        }
    }
    return f;
}
#ifndef COLD_CHECK
int main(int argc,char**argv){
    int scale=argc>1?atoi(argv[1]):1, variant=argc>2?atoi(argv[2]):1;
    int reps=argc>3?atoi(argv[3]):1;
    assert(scale>0&&variant>=0&&variant<=3);
    fprintf(stderr,"scale %d variant %d reps %d task %zu bytes\n",scale,variant,reps,sizeof(Task));
    // Offline reference is never passed to a solver. All arrays are disposable.
    Stats ref;
    auto t0=Clock::now();
    Field truth;
    if(variant==3){
        auto scene=build(scale,variant);
        truth.resize(scene.cells());
        double ss=0;
        const int count=8;
        for(int j=0;j<count;j++){
            auto g=directional(scene,262144,13+j);
            for(int i=0;i<scene.cells();i++){
                truth[i].mean+=g[i].mean/count;
                ss+=g[i].mean*g[i].mean/count;
            }
        }
        double n=0;
        for(auto row:truth)n+=row.mean*row.mean;
        fprintf(stderr,"filter reference field noise %.6f%%\n",100*sqrt((ss-n)/(n*(count-1))));
    }else truth=structured(build(scale,variant),ref,.00005,0,0,true);
    fprintf(stderr,"reference %.2f ms, %d visits, %d cells\n",ms(t0),ref.visits,ref.cells);
    double norm=0,total=0,mx=0;
    int peak=-1,litCount=0;
    for(int i=0;i<int(truth.size());i++){
        auto& t=truth[i];
        t.mean+=t.bound*.5;
        if(t.mean>0)litCount++;
        if(t.mean>mx) {mx=t.mean;peak=i;}
        norm+=t.mean*t.mean;total+=t.mean;
    }
    fprintf(stderr,"lit %d, flux %.9f peak %.9f at %d\n",litCount,total,mx,peak);
    struct Arm { const char* name; int draws; double tol; };
    vector<Arm> arms={{"point",16384,0},{"point",131072,0},{"point",1048576,0},
                      {"inside",1,0},{"inside",8,0},{"cv",1,0},{"cv",8,0},
                      {"bound",0,.02},{"bound",0,.002},{"bound",0,.0005}};
    if(variant==3){
        arms.resize(7);
        arms.push_back({"cv",32,0});
        arms.push_back({"cv",128,0});
        arms.push_back({"modes",1,0});
        arms.push_back({"modes",4,0});
        arms.push_back({"modes",8,0});
    }
    arms.push_back({"area",4096,0});
    arms.push_back({"area",16384,0});
    arms.push_back({"area",32768,0});
    if(scale==1 && variant==1)arms.push_back({"point",8388608,0});
    if(variant==3)arms.push_back({"modes",16,0});
    vector<double> pooled(truth.size(),0.),pooled2(truth.size(),0.);
    puts("scale,variant,rep,arm,draws,tol,ms,discovery,first,early,pairs,stops,panels,jobs,visits,splits,shots,peak_pct,field_pct,power_pct,worst_pct,allow_pct,misses,residual_se_pct");
    for(int rep=0;rep<reps;rep++){
        rotate(arms.begin(),arms.begin()+1,arms.end());
        for(auto a:arms){
            bool point=a.name[0]=='p';
            Stats st;
            auto t=Clock::now();
            auto w=build(scale,variant);
            uint64_t seed=uint64_t(rep+3)*0xc1713123d1c7e671ULL;
            auto f=point?forward(w,a.draws,seed):a.name[0]=='a'?directional(w,a.draws,seed):structured(w,st,a.tol,a.draws,seed,a.name[0]=='c'||a.name[0]=='m',-1,a.name[0]=='m');
            // Materialise a full receiver field and compute the error envelope.
            double mass=0,allow=0,var=0,norm2=0;
            for(auto& r:f){
                double value=0;
                if(!a.draws){
                    bool reflected=(&r-f.data())>=w.cells()/2;
                    add(r,.5*r.bound,0,reflected);
                    allow=max(allow,r.mean?r.bound*.5/r.mean:0.);
                }
                for(double v:r.band.l)value+=v/8;
                assert(abs(value-r.mean)<1e-10);
                mass+=r.mean;var+=r.bound;norm2+=r.mean*r.mean;
            }
            double se=a.draws>=2&&a.name[0]!='a'&&!point ? 100*sqrt(var/norm2) : -1;
            double elapsed=ms(t),err=0,worst=0;
            int misses=0;
            for(size_t i=0;i<f.size();i++){
                double d=f[i].mean-truth[i].mean;
                err+=d*d;worst=max(worst,abs(d));
                if(!a.draws)assert(abs(d)<.5*(f[i].bound+truth[i].bound)+1e-14);
                if(f[i].mean==0&&truth[i].mean>0)misses++;
                if(a.name[0]=='a'&&a.draws==32768){pooled[i]+=d;pooled2[i]+=d*d;}
            }
            printf("%d,%d,%d,%s,%d,%.8g,%.7g,%.7g,%.7g,%.8g,%d,%d,%d,%d,%d,%d,%d,%.9g,%.9g,%.9g,%.9g,%.9g,%d,%.9g\n",
                   scale,variant,rep,a.name,a.draws,a.tol,elapsed,st.discovery,st.first,st.early/total,st.pairs,st.stops,
                   st.panels,st.cells,st.visits,st.splits,st.shots,100*(f[peak].mean/mx-1),
                   100*sqrt(err/norm),100*(mass/total-1),100*worst/mx,100*allow,misses,se);
        }
    }
    // Change the rear blade. Rebuild only the reflected side including
    // previous misses, retain the other side and compare all eight channels.
    for(int draws:{0,8}){
        if(variant==3&&!draws) continue;
        Stats dummy;
        auto prev=structured(build(scale,variant),dummy,.002,draws,123,true,-1,variant==3);
        auto scene=build(scale,variant,true);
        auto dirty=structured(scene,dummy,.002,draws,123,true,1,variant==3);
        auto clean=structured(scene,dummy,.002,draws,123,true,-1,variant==3);
        int changed=0;
        for(int i=0;i<scene.cells();i++){
            if(prev[i].mean!=clean[i].mean)changed++;
            if(i>=scene.cells()/2)prev[i]=dirty[i];
            assert(prev[i].mean==clean[i].mean && prev[i].bound==clean[i].bound);
            assert(memcmp(&prev[i],&clean[i],sizeof(Row))==0);
        }
        fprintf(stderr,"repair draws %d changed %d cells\n",draws,changed);
    }
    if(reps>1){
        double e=0,se=0;
        for(size_t i=0;i<truth.size();i++){
            e+=pooled[i]*pooled[i]/(reps*reps);
            se+=(pooled2[i]-pooled[i]*pooled[i]/reps)/(reps*(reps-1));
        }
        fprintf(stderr,"independent directional mean error %.5f%% predicted %.5f%%\n",100*sqrt(e/norm),100*sqrt(se/norm));
    }
}
#endif
