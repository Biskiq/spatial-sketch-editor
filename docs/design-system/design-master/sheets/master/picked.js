/* The one colour that says "picked". Change it here and World, Plan, Studio, Experience and the drawings on "Moving things" follow.
   `on` is for 3D and pictures, `paper` is for Plan's Paper look. The colour itself is still being chosen: honey stands in. */
const PICKED={name:'honey',on:'#d0921c',paper:'#a06a14'};
document.documentElement.style.setProperty('--pick',PICKED.on);document.documentElement.style.setProperty('--pickp',PICKED.paper);
