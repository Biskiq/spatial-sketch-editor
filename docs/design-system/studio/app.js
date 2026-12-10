// Object Studio specimen · bootstrap. Quiet Stage, construction on demand.

import * as Stage from './stage.js';
import { initTools } from './tools.js';
import { initUI } from './ui.js';
import { initDView } from './dview.js';
import { initLearn, openLesson } from './learn.js';
import { initVerify } from './verify.js';
import { hooks } from './state.js';

Stage.init();
hooks.render = Stage.requestRender;
initTools();
initDView();
initLearn();
initUI();
initVerify();

const q = new URLSearchParams(location.search);
if (q.has('learn')) openLesson(q.get('learn'));
document.getElementById('marks').focus();
