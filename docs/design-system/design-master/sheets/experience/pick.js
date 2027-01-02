/* One colour says "picked", everywhere: what you clicked and what you're shaping.
   White is for handles. Black ink is for drawing in Plan. Axis colours come only with the Move and Size arrows, or a lock. Red is only for something wrong. */
const PICK={w:2,name:'honey',set(n){const c=PICK.all[n];if(!c)return;PICK.name=n;PICK.on=c.on;PICK.paper=c.paper;WD.cfg.pick=c.on;document.documentElement.style.setProperty('--pick',c.on);document.documentElement.style.setProperty('--pickp',c.paper)},
 all:{honey:{n:'Honey',on:'#d0921c',paper:'#a06a14'},champagne:{n:'Champagne',on:'#f2dcae',paper:'#94753a'},copper:{n:'Copper',on:'#c96f38',paper:'#a2532a'},lime:{n:'Lime sage',on:'#b9d452',paper:'#647f22'}}};
PICK.set('honey');
DUO.App=class extends DUO.App{
 hue(){return PICK.on}
 sync(){super.sync();const v=this.v&&this.v.st;if(v){v.lw=PICK.w;v.pick=null}}
 tints(){const L=super.tints();return L&&L.map(q=>q.c==='#e6c78d'?{...q,c:this.hue(),o:.34}:q)}
 marks(){const c=this.pic.classList,s=this.s;c.toggle('drw',!!s.dr);c.toggle('msr',!!s.ms);return super.marks()}
};
