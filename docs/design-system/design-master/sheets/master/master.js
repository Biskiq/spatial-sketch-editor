/* Studio's own drawings win over my duplicates */
['bevel','shell'].forEach(k=>{if(ICO.fresh[k]&&ICO.studio[k])ICO.fresh[k].d=ICO.studio[k]});
const MS=(()=>{const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)];
class App extends EX.App{
 menus(){const L=super.menus();L.forEach(m=>{if(Array.isArray(m[1]))m[1]=m[1].filter(q=>!(Array.isArray(q)&&/^mode:(cut|join|keep)/.test(q[0])))});return L}
 props(){let h=super.props();if(/<h4>Bevel<\/h4>/.test(h))h+='<p class="cutd">Forest Atelier’s Bevel also sets top and bottom apart.</p>';return h}
 run(a){if(/^mode:/.test(a))return;super.run(a)}
}
/* put everything back to calm before a step sets its own scene */
const see=WK.see,rest=k=>{const s=k.s;if(s.pv)k.pvClose();s.dr=null;if(k.xm)k.xfin(true);if(s.ws==='exp'){if(s.thru)k.th?k.keep():k.out();s.on=false;s.tmin=null;s.clk='tour'}Object.assign(s,{xd:null,foc:null,shut:null,pin:false,cam:false,lane:false,tx:0,x:null,snd:false,ear:null,look:'living',plan:false});k.gl=(k.gl||0)+1;k.goal=k.back=null;['fov','fit','near'].forEach(q=>delete k.cam[q]);if(s.ws==='exp')k.run('ws:world')},
 exp=(k,c)=>{k.s.sel=null;k.run('ws:exp');k.gl=(k.gl||0)+1;k.goal=null;k.fly({az:38,el:23,d:52,t:[3.3,1.5,4.4],...c})},hall=k=>Math.max(0,k.E().stops.findIndex(q=>q.v==='v2')),
 cl=k=>{rest(k);WK.clean(k);rest(k);Object.assign(k.s,{sun:false,mini:false,surf:false,place:'side'});k.s.H=k.s.P=true;k.s.all=false;k.s.hid={};k.s.level=1;k.s.top=3};
/* five resting layouts first, then the four moments that carry the feel. Details have their own sheets */
const L=WK.STEPS,ST=[
 {n:'World',t:'The building at rest. Storeys on the left, the shelf below, one column on the right. Nothing is drawn on it until you point.',set:k=>see(k),go:k=>{k.s.sel='table'}},
 {n:'Plan',t:'Press 2 and tip your head down. Press 3 and look up again. Same building, same thing picked. Paper is one press away.',set:k=>{see(k);k.s.sel='table';k.setPlan(true)},go:k=>k.run(k.pl?(k.s.look==='living'?'look:paper':'read:3d'):'read:plan')},
 {n:'Studio',t:'One thing, on its own, and it never moved. Points, edges and faces above the picture. Its steps are on the right. Tab goes back.',set:L[4].set,go:L[4].go},
 {n:'Experience',t:'The whole scene, nothing picked. The tour is one slim bar, and the camera’s picture stays closed until you ask.',set:k=>exp(k),go:k=>k.run('x:cam')},
 {n:'Tour open',t:'Pick a stop and the strip opens where World keeps its shelf. Click the grass and it folds away.',set:k=>{exp(k);k.s.x={k:'stop',i:hall(k)}},go:k=>k.run('x:pin')},
 {n:'Draw',f:1,t:'Click along the grass to draw walls. Enter ends it. Every line in Biskiq is drawn this way.',set:k=>{see(k,{az:30,el:34,d:25,t:[7,0,7]});k.run('tool:wall')},go:L[0].go},
 {n:'Pull',f:1,t:'The four-way arrow says it all. Pull up and down for height, sideways for fullness.',set:L[1].set,go:L[1].go},
 {n:'Look inside',f:1,t:'Press H to hide this wall. Its art goes with it. Click the dotted line to bring it back.',set:L[2].set,go:L[2].go},
 {n:'Move',f:1,t:'Press G, then X, then 1.5, then Enter. For handles, turn on Move on the left.',set:k=>{see(k,{az:34,el:22,d:12,t:[5.6,.8,3]});k.s.sel='table'},go:k=>{k.s.sel='table';const n=k.dn=((k.dn??-1)+1)%3;k.run('tool:'+['move','rotate','scale'][n])}}];
let ed=null,cur=-1;const app=()=>ed||(ed=globalThis.ED=new App($('#ed'),{panels:1,sun:1,xf:1,s:{lvm:'word'}}));
const step=i=>{const k=app();cur=i;cl(k);ST[i].set(k);k.ui();$('#say').textContent=ST[i].t;$$('#steps button').forEach((b,j)=>j===i?b.setAttribute('aria-current','step'):b.removeAttribute('aria-current'));k.el.focus({preventScroll:true});seams()};
/* places kept for what's coming */
const SEAM=[['.shelf',.5,-34,'More to place: ground, water, plants, doors that open'],['.rib [data-a="ws:exp"],.rib',.5,40,'Photographs, the visitor’s page, publishing'],['.insp',.5,150,'One guest at a time: Light & Sky, Paint, Surface'],['.rail',0,260,'Studio adds its makers here'],['.lv',0,-40,'A second working height'],['.pic',.6,14,'Solid or Rendered, pivot and snap'],['.med,.medl',.5,-30,'Wind, with the weather']];
const seams=()=>{const w=$('#seams');if(w.hidden||!ed)return;const R=$('#ed').getBoundingClientRect();w.innerHTML=SEAM.map(([s,fx,dy,t])=>{const e=s.split(',').map(q=>ed.el.querySelector(q)).find(q=>q&&q.getBoundingClientRect().width);if(!e)return'';const r=e.getBoundingClientRect(),y=dy<0&&/shelf|lv|med/.test(s)?r.top+dy:r.top+dy;return`<span data-f="${fx}" style="left:${(r.left-R.left+r.width*fx).toFixed(0)}px;top:${(y-R.top).toFixed(0)}px">${t}</span>`}).join('');w.querySelectorAll('span').forEach(q=>{const m=q.offsetWidth,x=parseFloat(q.style.left)-(+q.dataset.f?m/2:0);q.style.left=Math.max(6,Math.min(R.width-m-8,x))+'px'})};
/* a sheet that ships with this page opens inside it, so it works on claude.ai and from a folder alike */
const own=n=>{const f=$('#own');if(f.dataset.n!==n){f.dataset.n=n;f.innerHTML=`<iframe src="${n}.html" title="${n==='moving'?'Moving things':'Icons'}"></iframe>`}};
const V={try:()=>{app();if(cur<0)step(0);ed.v.ask();setTimeout(seams,60)},rules:()=>{},layouts:()=>{},sheets:()=>{},moving:()=>own('moving'),icons:()=>own('icons')};
const init=()=>{$('#steps').innerHTML=ST.map((s,i)=>`<li${s.f&&!ST[i-1].f?' class="gap"':''}><button type="button" data-s="${i}">${s.n}</button></li>`).join('');$('#steps').onclick=e=>{const b=e.target.closest('[data-s]');if(b)step(+b.dataset.s)};
 $('#doit').onclick=()=>{const k=app();if(k.m)k.finish(false);ST[cur].go(k);k.ui();seams()};
 $('#seamb').onclick=()=>{const w=$('#seams');w.hidden=!w.hidden;$('#seamb').setAttribute('aria-pressed',String(!w.hidden));seams()};addEventListener('resize',seams);
 document.addEventListener('click',e=>{const o=e.target.closest('a[data-own]');if(o&&!e.metaKey&&!e.ctrlKey){e.preventDefault();location.hash='#'+o.dataset.own;return}const b=e.target.closest('[data-step]');if(!b)return;location.hash='#try';setTimeout(()=>step(+b.dataset.step),40)});
 const route=()=>{let[h,sub]=location.hash.slice(1).split('/');if(!V[h])h='try';if(h!=='try'&&ed&&ed.s.on){ed.s.on=false;ed.ui()}$$('.view').forEach(v=>v.hidden=v.id!=='v-'+(h==='moving'||h==='icons'?'own':h));$$('nav.views a').forEach(a=>a.getAttribute('href')==='#'+(h==='moving'||h==='icons'?'sheets':h)?a.setAttribute('aria-current','page'):a.removeAttribute('aria-current'));scrollTo(0,0);V[h]();if(sub){const q=document.getElementById(sub);if(q)q.scrollIntoView()}};addEventListener('hashchange',route);route()};
return{App,ST,step,init,app,seams}})();
