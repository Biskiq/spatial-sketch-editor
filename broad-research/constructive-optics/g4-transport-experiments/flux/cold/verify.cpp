// Differential support and conservation checks on perturbed, unlit scenes.
#define COLD_CHECK
#include "world.cpp"
#include <map>
using Key=pair<uint64_t,int>;
int main(){
    RNG rng{71};
    int paths=0, hits=0, tests=0;
    double worst=0;
    for(int k=0;k<64;k++){
        auto w=build(1,1);
        for(auto& l:w.lights){
            double x=.6*rng.u()-.3,y=.3*rng.u()-.15;
            l.box.x.a+=x;l.box.x.b+=x;l.box.y.a+=y;l.box.y.b+=y;
        }
        for(auto& s:w.stops)for(auto& r:s){
            // Shrinking each opening preserves disjointness.
            r.x.a+=.36*rng.u();r.x.b-=.36*rng.u();
            r.y.a+=.62*rng.u();r.y.b-=.62*rng.u();
        }
        for(double& blade:w.blade)blade=4*rng.u()-2;
        Stats st;
        auto jobs=discover(w,st);
        map<Key,Mom> sum;
        vector<bool> exists(w.cells()*w.front.size()*w.lights.size()*7,false);
        for(const auto& job:jobs){
            auto m=lit(job.h);
            auto& r=sum[{job.id/w.cells(),job.cell/(w.nx*w.ny)}];
            r.m+=m.m;r.q+=m.q;
            assert(!exists[job.id]);
            exists[job.id]=true;
        }
        // Every gated panel is an unsplit parent. Integrate it again without
        // subdivisions, and check both visibility and slope moment closure.
        auto whole=w;whole.nx=whole.ny=1;
        for(const auto& job:discover(whole,st)){
            auto m=lit(job.h);
            auto r=sum[{job.id/whole.cells(),job.cell}];
            if(m.m==0){assert(r.m==0);continue;}
            worst=max({worst,abs(m.m-r.m)/m.m,abs(m.q-r.q)/(m.m+m.q)});
            tests++;
        }
        // Independent rays, through a chosen first face, then search all
        // physical apertures and receivers without polygon arithmetic.
        for(int i=0;i<12000;i++){
            int source=i%3,gate=(i/3)%4;
            auto e=w.lights[source].box;
            auto g=w.front[gate];
            double x=e.x.at(rng.u()),y=e.y.at(rng.u());
            double s=(g.box.x.at(rng.u())-x)/D1,t=(g.box.y.at(rng.u())-y)/D1;
            paths++;
            if(x+s*DB+BETA*(y+t*DB)>w.blade[g.mirror])continue;
            for(int j=0;j<7;j++){
                if(!w.stops[g.mirror][j].has(x+D2*s,y+D2*t))continue;
                for(int p=0;p<int(w.panels.size());p++){
                    auto r=w.panels[p];
                    if(r.side!=g.mirror)continue;
                    double a=x+r.distance*s,b=y+r.distance*t;
                    if(!r.box.has(a,b))continue;
                    int u=int((a-r.box.x.a)/r.box.x.size()*w.nx);
                    int v=int((b-r.box.y.a)/r.box.y.size()*w.ny);
                    int cell=(p*w.nx+u)*w.ny+v;
                    assert(exists[((source*4+gate)*7+j)*w.cells()+cell]);
                    hits++;
                }
            }
        }
    }
    printf("%d trials, %d admitted hits, no missing supports. %d panel partitions, maximum normalised discrepancy %.9g\n",paths,hits,tests,worst);
    assert(worst<1e-5);
}
