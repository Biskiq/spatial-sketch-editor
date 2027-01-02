/* What each Studio tool means, in one sentence. Written once: the lesson, the help topic and the tool list all read it here. */
const MEANS={
 'tool:draw':'Draw puts a flat outline on the grass, or on any face you start on.',
 'tool:push':'Push/Pull gives an outline thickness, or moves a face in and out.',
 'tool:move':'Move slides a part, or just the face, edge or point you pick.',
 'tool:rotate':'Rotate turns it on the spot.',
 'tool:bevel':'Bevel takes the sharpness off an edge: Round curves it, Chamfer slices it flat.',
 'tool:turn':'Turn spins half an outline into something round, like a leg or a bowl.',
 'repeat':'Repeat makes linked copies, so changing one changes them all.',
 'tool:inset':'Inset draws a smaller copy of a face inside it, ready to push or pull.',
 'tool:bool':'Boolean combines two parts: Union joins them, Difference cuts one out of the other, Intersect keeps the overlap.',
 'ctab:surface':'Finish is what it’s made of. It changes the look and never the shape.'};
/* Two short Studio lessons. Sizes are in metres, Y is up. A part made in a lesson is known by `as`, never by its place in a list */
Object.assign(LESSONS,{
 table:{ws:'studio',short:'table',title:'A small table',obj:'Table',fin:'timber',invite:'Build a small table?',length:'Four parts, about eighteen moves.',
  ends:'A rounded top on four turned legs that all change together.',end:'That’s your table.',keep:'Everything you made is still a list of steps, on the right. Open one and change it.',
  /* the finished table, for anyone who starts with the chair */
  ready:[{n:'Top',at:[0,.68,0],ops:[{t:'outline',pl:'ground',pts:[[-.6,-.35],[.6,-.35],[.6,.35],[-.6,.35]],closed:true},{t:'push',h:.04},{t:'bevel',e:['s0|top','s1|top','s2|top','s3|top'],r:.014,round:1}]},{n:'Leg',at:[-.5,0,.25],ops:[{t:'outline',pl:'front',pts:[[.03,0],[.065,.17,1],[.025,.56,1],[.045,.68]],closed:false},{t:'turn',ang:360},{t:'repeat',n:2,d:[1,0,0],n2:2,d2:[0,0,-.5],ang:0}]}],
  at:[7.6,0,10.4],view:{az:24,el:17,d:3,t:[7.75,.36,10.4]},
  parts:[
   {name:'Top',topic:'Draw a shape and give it thickness',steps:[
    {do:'command',name:'tool:draw',say:'Pick {tool:draw} on the left.'},
    {do:'command',name:'draw:rect',say:'Choose {draw:rect}.'},
    {do:'draw',shape:'rect',as:'top',n:'Top',size:[1.2,.7],at:[0,0],say:'Drag out the table top.',also:'It’s 1.2 by 0.7 m in the outline. Yours can differ.'},
    {do:'pull',as:'top',by:.04,say:'Drag it up a little.',also:'{tool:push} is already in your hand. About 4 cm is right for a top.'},
    {do:'command',name:'tool:move',say:'Pick {tool:move}.'},
    {do:'move',as:'top',ax:'y',by:.68,say:'Drag the Y arrow up to table height.',also:'Y is up. The arrows only show while {tool:move} is picked.'}]},
   {name:'Edge',topic:'Soften an edge',steps:[
    {do:'command',name:'tool:bevel',say:'Pick {tool:bevel}.'},
    {do:'bevel',as:'top',face:'top',by:.014,say:'Drag on the top. A short drag is plenty.',also:'Starting on a face takes all its edges at once.'},
    {do:'choose',name:'round:1',as:'top',op:'bevel',key:'round',say:'Now choose {round:1}.',also:'It started as {round:0}. Size is there too, if you want more or less.'}]},
   {name:'Legs',topic:'Spin a leg, then repeat it',steps:[
    {do:'command',name:'tool:turn',say:'Pick {tool:turn}.'},
    {do:'spot',as:'leg',n:'Leg',at:[-.5,.25],say:'Click the grass under a corner.',also:'That’s the middle of the leg.'},
    {do:'profile',as:'leg',under:'top',n:'Leg',pts:[[.03,0],[.05,.24],[.025,.56],[.045,.68]],say:'Click up one side of it.',also:'Only half. The other half draws itself.'},
    {do:'spin',as:'leg',n:'Leg',say:'Click the dashed line to finish.'},
    {do:'choose',name:'repeat',as:'leg',op:'repeat',say:'Pick {repeat}.',also:'One leg becomes four, one at each corner.'}]},
   {name:'Change it',topic:'Change something you made earlier',steps:[
    {do:'open',as:'leg',op:'outline',say:'Click {op:outline} in the list on the right.',also:'Every step you made is still there.'},
    {do:'bead',as:'leg',pt:1,to:[.065,.17],say:'Drag the middle dot.',also:'You’re changing one leg. Watch the other three.'}]}]},
 chair:{ws:'studio',short:'chair',title:'A chair to go with it',obj:'Chair',fin:'plaster',invite:'Build a chair for the table?',length:'Six parts, about thirty moves. The seat is already cut.',
  ends:'A chair with a dished seat, a hand hole and a leaning back, in oak, facing the table.',end:'That’s the set.',keep:'Copy the chair in World for the other side. It’s linked, so both stay the same.',
  at:[8.75,0,10.45],view:{az:24,el:25,d:2.6,t:[8.86,.42,10.42]},room:{az:26,el:20,d:5.6,t:[8.3,.5,10.4]},with:'table',
  given:[{as:'seat',n:'Seat',at:[0,.41,0],ops:[{t:'outline',pl:'ground',pts:[[-.22,-.21],[.22,-.21],[.22,.21],[-.22,.21]],closed:true},{t:'push',h:.04}],made:{at:[0,.41,0],pts:''}}],
  parts:[
   {name:'Seat',topic:'Hollow out a face',steps:[
    {do:'command',name:'tool:inset',say:'Pick {tool:inset}.',also:'The seat is the table top again, only smaller, so it’s here already.'},
    {do:'inset',as:'seat',face:'top',by:.04,say:'Drag on the seat, towards its middle.',also:'You get a smaller face inside. 4 cm of rim is good.'},
    {do:'command',name:'tool:push',say:'Pick {tool:push}.'},
    {do:'face',as:'seat',face:'top',by:-.01,say:'Drag the middle down a little.',also:'Same tool as before. Down makes a hollow.'}]},
   {name:'Back',topic:'Build on a face, then lean it',steps:[
    {do:'command',name:'tool:draw',known:true,say:'Pick {tool:draw}.'},
    {do:'command',name:'draw:rect',known:true,say:'Choose {draw:rect}.'},
    {do:'draw',shape:'rect',as:'back',n:'Back',on:'seat',face:'up',size:[.44,.04],at:[0,-.19],say:'Drag a strip along the back rim.',also:'Starting on the seat draws on the seat.'},
    {do:'pull',as:'back',by:.42,fit:[.85,1.2],known:true,say:'Pull it up to make the back.'},
    {do:'command',name:'tool:move',known:true,say:'Pick {tool:move}.'},
    {do:'command',name:'filter:f',say:'Choose {filter:f}, above the picture.',also:'Now a click only picks faces. Points and Edges work the same way.'},
    {do:'pick',as:'back',face:'top',say:'Click the very top of the back.',also:'The arrows jump to that face, so only that face will move.'},
    {do:'move',as:'back',face:'top',ax:'z',by:-.06,fit:[.6,1.7],say:'Drag the Z arrow away from you.',also:'The top goes back, the bottom stays, and the chair leans.'}]},
   {name:'Hand hole',topic:'Cut a hole',steps:[
    {do:'command',name:'tool:draw',known:true,say:'Pick {tool:draw}.'},
    {do:'command',name:'draw:rect',known:true,say:'Choose {draw:rect}.'},
    {do:'draw',shape:'rect',as:'hole',n:'Hand hole',on:'back',face:'front',size:[.16,.05],at:[0,.12],say:'Drag a slot across the back.'},
    {do:'pull',as:'hole',through:'back',say:'Push it through.',also:'Push a drawn shape into something and it cuts. That’s the everyday way to make a hole.'}]},
   {name:'Legs',topic:'Stand it up',steps:[
    {do:'command',name:'tool:draw',known:true,say:'Pick {tool:draw}.'},
    {do:'command',name:'draw:circle',say:'Choose {draw:circle}.'},
    {do:'draw',shape:'circle',as:'leg',n:'Leg',size:.02,at:[-.17,.16],say:'Drag a small circle under a front corner.'},
    {do:'pull',as:'leg',upto:'seat',known:true,say:'Pull it up to the seat.'},
    {do:'choose',name:'repeat',as:'leg',op:'repeat',known:true,say:'Pick {repeat}.'}]},
   {name:'One piece',topic:'Join two parts',steps:[
    {do:'pick',as:'back',say:'Click the back.',also:'So far it only stands on the seat.'},
    {do:'command',name:'tool:bool',say:'Pick {tool:bool}.'},
    {do:'command',name:'bool:join',say:'Choose {bool:join}, for one solid piece.'},
    {do:'join',as:'back',with:'seat',say:'Click the seat.',also:'Only the part you click changes. The legs stay separate.'}]},
   {name:'Finish',topic:'Bring it into the room',ws:'world',steps:[
    {do:'command',name:'ws:world',say:'Go {ws:world}.',also:'Tab does the same, both ways.'},
    {do:'command',name:'tool:rotate',say:'Pick {tool:rotate}.'},
    {do:'turn',by:-90,say:'Drag the ring until it faces the table.',also:'The keys work the same in both places: G, R and S.'},
    {do:'command',name:'ctab:surface',say:'Open {ctab:surface} on its Card.'},
    {do:'command',name:'fin:timber',say:'Choose {fin:timber}.',also:'The grain runs along the legs by itself.'}]}]}});
if(typeof module!=='undefined')module.exports=LESSONS;
