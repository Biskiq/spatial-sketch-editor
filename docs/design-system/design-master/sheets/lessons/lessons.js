/* Lessons are plain data. No positions on the screen, no selectors, no code.
   {tool:wall} stands for a command. Its label is looked up, so a renamed button renames the lesson. */
const LESSONS={
 'garden-room':{
  title:'A small garden room',
  ends:'Four walls, a wide opening and a roof you pulled up yourself.',
  invite:'Build a small garden room?',length:'Three parts, about sixteen clicks.',end:'That’s your room.',keep:'Everything you made stays. Pick, click corners, drag a dot: most of Biskiq works the same way.',
  view:{az:24,el:29,d:19.5,t:[7.2,1.45,10.2]},
  room:[[5.75,11.75],[9.75,11.75],[9.75,8.5],[5.75,8.5]],
  parts:[
   {name:'Walls',topic:'Draw walls',steps:[
    {do:'command',name:'tool:wall',say:'Pick {tool:wall}.'},
    {do:'corner',of:'walls',say:'Click the grass where the room starts.',also:'Start anywhere you like. The outline comes with you.'},
    {do:'corner',of:'walls',say:'Click the next corner.',also:'A longer or shorter wall is fine.'},
    {do:'corner',of:'walls',say:'And the next one.'},
    {do:'corner',of:'walls',say:'One more corner.'},
    {do:'close',of:'walls',say:'Click your first corner again.',also:'That closes the room, and the walls go up.'}]},
   {name:'Opening',topic:'Make an opening',steps:[
    {do:'command',name:'tool:opening',say:'Pick {tool:opening}.'},
    {do:'cut',in:'walls',say:'Click low on a wall.',also:'Low makes a door. Higher up makes a window.'},
    {do:'widen',in:'walls',to:2.2,say:'Drag the small dot sideways to widen it.',also:'Any width will do.'}]},
   {name:'Roof',topic:'Put a roof on',steps:[
    {do:'command',name:'tool:roof',say:'Pick {tool:roof}.'},
    {do:'outline',of:'roof',like:'walls',known:true,say:'Click round the tops of your walls.',also:'Same clicks as the walls. Finish on the first corner.'},
    {do:'lift',of:'roof',by:1,say:'Drag the roof up.',also:'Sideways changes its shape. Try that after.'}]}],
  next:'Put something in it'}};
if(typeof module!=='undefined')module.exports=LESSONS;
