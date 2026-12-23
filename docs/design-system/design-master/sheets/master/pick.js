/* One colour says "picked", everywhere: what you clicked and what you're shaping.
   White is for handles. Black ink is for drawing in Plan. Axis colours come only with the Move and Size arrows, or a lock. Red is only for something wrong. */
const PICK={w:2,name:PICKED.name,on:PICKED.on,paper:PICKED.paper};WD.cfg.pick=PICKED.on;
DUO.App=class extends DUO.App{
 hue(){return PICK.on}
 sync(){super.sync();const v=this.v&&this.v.st;if(v){v.lw=PICK.w;v.pick=null}}
 marks(){const c=this.pic.classList,s=this.s;c.toggle('drw',!!s.dr);c.toggle('msr',!!s.ms);return super.marks()}
};
