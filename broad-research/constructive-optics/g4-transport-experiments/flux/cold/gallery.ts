// A direct-prefix census on the actual authored gallery, no renderer or illumination.
import { EXHIBITION, EXHIBITION_OPENINGS, exhibitionLayout, exhibitionScene,
    exhibitionMaterials } from '../../../../../apps/editor/tests/e2e/g4-stage-6b/exhibition';

const start=performance.now();
const {hashes}=await exhibitionMaterials({});
const {entities}=exhibitionScene(exhibitionLayout(),hashes);
const prepared=performance.now();
const lamps=entities.filter(e=>e.kind==='light' && e.light==='point');
const optics=entities.filter(e=>e.kind==='primitive' && e.materialInstanceId);
const doors=Object.values(EXHIBITION_OPENINGS).filter(e=>e.kind==='door');
const slack=EXHIBITION.wallThickness; // Enlarge openings, ignore jambs and all other occluders.
type V=readonly number[];
function possible(a:V,c:V,h:V){
    for(const door of doors){
        const dx=door.at-a[0], r=c[0]-a[0];
        if(Math.sign(dx)*r-h[0] <= Math.abs(dx)+1e-8)continue;
        const t0=dx/(r-h[0]), t1=dx/(r+h[0]);
        for(const i of [1,2]){
            const lo=i===1?door.sillHeight:door.along-door.width/2;
            const hi=lo+(i===1?door.height:door.width);
            const vals=[t0,t1].flatMap(t=>[-1,1].map(s=>a[i]+t*(c[i]+s*h[i]-a[i])));
            if(Math.min(...vals)>hi+slack||Math.max(...vals)<lo-slack)return false;
        }
    }
    return true;
}
function census(){
    return lamps.map(l=>{
        if(l.kind!=='light')throw new Error();
        return optics.filter(o=>{
            if(o.kind!=='primitive')throw new Error();
            const d=o.dimensions as {radius?:number,width?:number,height?:number,depth?:number};
            const a=Math.abs(Math.cos(o.rotation[1])),b=Math.abs(Math.sin(o.rotation[1]));
            const w=d.width??0, t=d.depth??0;
            return possible(l.position,o.position,[d.radius??(w*a+t*b)/2,
                (d.height??2*d.radius!)/2,d.radius??(w*b+t*a)/2]);
        }).map(o=>o.id);
    });
}
const mirror=optics.find(e=>e.kind==='primitive'&&e.primitive==='box'&&e.name.includes('mirror'));
if(!mirror||mirror.kind!=='primitive'||mirror.primitive!=='box')throw new Error('missing panel');
const {width,height,depth}=mirror.dimensions as {width:number,height:number,depth:number};
const [mx,my,mz]=mirror.position;
const plane=mx-width/2;
// Optimistic delta reflection on the west face, tested against every 12.5 cm floor box.
function mirrorSupports(){
    return lamps.map(l=>{
        if(l.kind!=='light')throw new Error();
        const [x,y,z]=l.position;
        const image=[2*plane-x,y,z];
        let hits=0;
        for(let i=0;i<112;i++)for(let j=0;j<72;j++){
            const X=(i+.5)/8,Z=(j+.5)/8;
            if(X-.0625>=plane || !possible(image,[X,0,Z],[.0625,0,.0625]))continue;
            const r=image[0]-X;
            const lo=(image[0]-plane)/(r+.0625),hi=Math.min(1,(image[0]-plane)/(r-.0625));
            if(y*(1-lo)<my-height/2-1e-8||y*(1-hi)>my+height/2+1e-8)continue;
            const zs=[lo,hi].flatMap(t=>[-.0625,.0625].map(d=>z+t*(Z+d-z)));
            if(Math.max(...zs)<mz-depth/2-1e-8||Math.min(...zs)>mz+depth/2+1e-8)continue;
            if(possible(l.position, [plane,my,mz],[0,height/2,depth/2]))hits++;
        }
        return hits;
    });
}
const rows=census(), cold=performance.now();
const cells=mirrorSupports(), end=performance.now();
console.log('lamps, casters, partitions',lamps.length,optics.length,doors.length);
for(const [i,ids] of rows.entries())console.log('lamp',i,'first candidates',ids.join(','),'ideal mirror floor cells',cells[i]);
console.log('ms fixture including Layout, pairs, mirror boxes',prepared-start,cold-prepared,end-cold);
