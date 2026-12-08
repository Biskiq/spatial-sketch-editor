// Object Studio specimen · guided journeys. Each journey resets the specimen,
// sets the scene and ticks its steps as the reviewer performs them (any order).
// Steps carry the capability badge of the behaviour they exercise.

import * as D from './model.js';
import * as A from './actions.js';
import { S, hooks, tweenCam } from './state.js';
import { h } from './panels.js';

const L = 'landed';
const B = 'bounded';

export const JOURNEYS = [
	{
		id: 'first',
		title: 'A first object in fifteen minutes',
		depth: 'Beginner',
		setup: () => A.newObject(),
		steps: [
			{ text: 'Click anchors on the Ground sheet; click the first anchor (or press Enter) to close', any: ['draft-closed'], cap: L },
			{ text: 'Drag the Push arrow up · one accepted change on release', any: ['push'], cap: L },
			{ text: 'Choose a Finish in Properties', any: ['finish'], cap: L },
			{ text: 'Add a part · the form becomes an assembly, one Undo', any: ['part-added'], cap: B },
			{ text: 'Back to World · it is placed where you began', any: ['to-world'], cap: B },
		],
	},
	{
		id: 'revise',
		title: 'Revise a drawing',
		depth: 'Experienced',
		setup: () => {
			A.enterStudio('obj-screen', 'ent-screen');
			A.openDrawing({ kind: 'part', id: 'form-screen' });
		},
		steps: [
			{ text: 'Drag an anchor · violet guides align it with its neighbours', any: ['anchor-moved'], cap: L },
			{ text: 'Pull a new anchor out of a straight edge (press the + and drag)', any: ['anchor-inserted'], cap: B },
			{ text: 'Double-click an anchor to make it smooth', any: ['smooth-toggled'], cap: L },
			{ text: 'Drag the end of the width dimension · everything beyond the split slides', any: ['span-slid'], cap: B },
			{ text: 'Drag an anchor across another edge · the attempt is held, not accepted', any: ['held'], cap: B },
			{ text: 'Repair it with another drag · the release that makes it valid is accepted, no Apply (or Esc discards)', any: ['held-repaired', 'discard'], cap: B },
			{ text: 'Face the sheet (⇧ Num 7), then Stand back', all: ['face', 'stand-back'], cap: B },
		],
	},
	{
		id: 'pierce',
		title: 'Pierce and refine',
		depth: 'Experienced',
		setup: () => {
			A.enterStudio('obj-screen', 'ent-screen');
			A.setMake('pierce');
		},
		steps: [
			{ text: 'Press and drag on the screen to cut a hole', any: ['pierced'], cap: L },
			{ text: 'Drag the hole by its centre', any: ['hole-moved'], cap: L },
			{ text: 'Click the hole’s side or base dimension and type 40 mm', any: ['hole-typed'], cap: B },
			{ text: 'Drag a hole against the edge · refused in amber and held', any: ['held'], cap: B },
			{ text: 'Drag it back inside · the repair is accepted on release', any: ['held-repaired'], cap: B },
			{ text: 'Undo back through the changes (⌘Z)', any: ['undo'], cap: L },
		],
	},
	{
		id: 'turn',
		title: 'Turn a candlestick',
		depth: 'Experienced',
		setup: () => A.enterStudio('obj-candle', 'ent-candle-1'),
		steps: [
			{ text: 'Try any edit · a shared definition refuses it', any: ['refused:shared-definition'], cap: L },
			{ text: 'Make this placement independent', any: ['independent'], cap: B },
			{ text: 'Double-click the body to open its meridian', any: ['drawing-open'], cap: L },
			{ text: 'Drag a meridian anchor · the turned body follows live', any: ['anchor-moved'], cap: L },
			{ text: 'Drag an anchor across the axis · held, not accepted', any: ['held'], cap: B },
			{ text: 'Drag the seam diamond around the base', any: ['seam'], cap: L },
			{ text: 'Make › Turn · draw a new turned part beside the axis', any: ['turned'], cap: L },
		],
	},
	{
		id: 'parts',
		title: 'Parts and placement',
		depth: 'Beginner → Experienced',
		setup: () => A.enterStudio('obj-side-table', 'ent-table'),
		steps: [
			{ text: 'Click the Top to select it', any: ['select'], cap: L },
			{ text: 'Press G, then X, drag; type 0.05 and Enter', any: ['modal-move-done'], cap: L },
			{ text: 'Change the value in “Adjust last” (bottom left) · shared proposal, not yet in the editor', any: ['adjust-last'], cap: B },
			{ text: 'Type a leg’s Width in Properties · Size scales the drawing along that axis', any: ['size'], cap: L },
			{ text: 'Type a leg’s Height · refused: Height drives it (the landed port rule)', any: ['refused:port-bound'], cap: L },
			{ text: 'Press E on a leg · Studio names the tie: a Push there would change nothing', any: ['refused:tie-owns-size'], cap: B },
			{ text: 'Duplicate a part (⇧D) and drag it on the mat', any: ['body-moved'], cap: L },
		],
	},
	{
		id: 'measures',
		title: 'Measures and ties',
		depth: 'Advanced',
		setup: () => {
			A.enterStudio('obj-side-table', 'ent-table');
			A.setReading(4);
		},
		steps: [
			{ text: 'Hover Height on the Measures stick · strings show what it drives', any: ['measure-hover'], cap: L },
			{ text: 'Drag Height · legs, top and shelf follow as one change', any: ['param-changed'], cap: L },
			{ text: 'Select a rail; choose “+ name” beside its Width · nothing moves', any: ['measure-named'], cap: L },
			{ text: 'Carry a measure up onto a dimension; choose Follow or Match', any: ['tied'], cap: B },
			{ text: 'Untie something · it keeps its value', any: ['untied'], cap: L },
		],
	},
	{
		id: 'repeat',
		title: 'Repeat and identity',
		depth: 'Advanced',
		setup: () => {
			A.enterStudio('obj-side-table', 'ent-table');
			A.select({ kind: 'repeat', repeatId: 'rep-slats' });
			A.setReading(3);
			// Face the rail so its slots read across the Stage rather than into it.
			tweenCam({ yaw: 0.18, pitch: 0.62, dist: 1.45, target: [0.14, 0.24, 0] }, 1);
		},
		steps: [
			{ text: 'Drag the ×count handle along the rail (it drives Slats)', any: ['count-changed', 'param-changed'], cap: L },
			{ text: 'Double-click a slot to hide a slat', any: ['member-hidden'], cap: L },
			{ text: 'Reveal identities · new slots carry fresh IDs', any: ['reveal'], cap: B },
			{ text: 'Release a slat as its own part', any: ['member-released'], cap: L },
			{ text: 'Select a leg and Repeat it · refused, it has ties', any: ['refused:part-has-bindings'], cap: L },
			{ text: 'Add a part and Repeat it', any: ['repeat-created'], cap: L },
		],
	},
	{
		id: 'finish',
		title: 'Finish, inspect, return',
		depth: 'Beginner',
		setup: () => {
			A.enterStudio('obj-side-table', 'ent-table');
			A.select({ kind: 'part', id: 'part-top' });
		},
		steps: [
			{ text: 'Choose a Finish for the Top in Properties', any: ['finish'], cap: L },
			{ text: 'Inspect appearance · Look reading, World light, the whole object', any: ['inspect'], cap: B },
			{ text: 'Compare Workshop and World light', any: ['light-workshop', 'light-world'], cap: B },
			{ text: 'Return to construction (Esc) · reading, light and view come back', any: ['construction-return'], cap: B },
			{ text: 'Pierce the Top · its new hole sides take the Finish', any: ['pierced'], cap: L },
		],
	},
	{
		id: 'recipe',
		title: 'Return to the construction',
		depth: 'Experienced',
		setup: () => {
			A.enterStudio('obj-side-table', 'ent-table');
			A.setLeftView('parts');
		},
		steps: [
			{ text: 'Open the Recipe beside Parts · measures lead, then each part’s steps', any: ['left-recipe'], cap: B },
			{ text: 'Choose the Top’s sheet step · its drawing opens where it was made', any: ['recipe-return:drawing'], cap: B },
			{ text: 'Move two anchors · each release is its own change; the drawing stays open', all: ['anchor-moved', 'visit-2'], cap: L },
			{ text: 'Choose Height in the Recipe · its ties show on the object', any: ['recipe-return:measure'], cap: B },
			{ text: 'Undo once · History steps back; the Recipe shows the source as it now is', any: ['undo'], cap: L },
		],
	},
	{
		id: 'disclosure',
		title: 'Readings and lifts',
		depth: 'Experienced',
		setup: () => {
			A.enterStudio('obj-side-table', 'ent-table');
			A.setReading(1);
			A.select({ kind: 'part', id: 'part-leg-1' });
		},
		steps: [
			{ text: 'At Look, press G and move the leg · the dial lifts to Measure and names Move', any: ['lifted:Move'], cap: B },
			{ text: 'Finish the move · the dial falls back to Look by itself', any: ['modal-move-done'], cap: L },
			{ text: 'Double-click the Top · the open drawing lifts the dial without changing your reading', any: ['drawing-open'], cap: B },
			{ text: 'Choose Relate while the drawing is open · only the resting depth changes', any: ['reading-4'], cap: B },
			{ text: 'Close the drawing (Esc) · Relate stays your reading', any: ['drawing-closed'], cap: L },
		],
	},
	{
		id: 'stress',
		title: 'A crowded object',
		depth: 'Advanced',
		setup: () => {
			A.enterStudio('obj-shelves', null);
			A.setReading(4);
		},
		steps: [
			{ text: 'Hover a sheaf on the stick · close measures spread on a loupe', any: ['sheaf-open'], cap: B },
			{ text: 'Drag Back or Gap on the loupe · millimetres read exactly', any: ['param-changed:Back', 'param-changed:Gap'], cap: L },
			{ text: 'At Relate, knots mark tied ports · hover a measure for its strings', any: ['measure-hover'], cap: B },
			{ text: 'Choose List, or narrow the window · the stick folds to chips you can scrub and tie', any: ['stick-list', 'stick-folded'], cap: B },
			{ text: 'Drag Shelves · members are minted and retired as one change', any: ['count-changed', 'count-param-changed'], cap: L },
		],
	},
	{
		id: 'lifecycle',
		title: 'Keep, leave and return',
		depth: 'Beginner',
		setup: () => {
			A.enterStudio('obj-side-table', 'ent-table');
			A.toWorld();
			A.selectPlacement('ent-table');
		},
		steps: [
			{ text: 'Double-click the side table in World to edit it in Studio', any: ['to-studio'], cap: L },
			{ text: 'Change something, then Save project (⌘S)', any: ['saved'], cap: L },
			{ text: 'Save a snapshot to My Objects (Leave or keep…)', any: ['snapshot'], cap: L },
			{ text: 'Place a copy… · saved, captured in My Objects, then placed where you choose', any: ['placed-copy'], cap: L },
			{ text: 'Open an editable copy from My Objects (Insert menu)', any: ['library-open'], cap: L },
			{ text: 'Undo across Studio and World, then Redo', all: ['undo', 'redo'], cap: L },
		],
	},
];

let active = null;

function stepDone(step) {
	if (step.all) return step.all.every((e) => S.events.has(e));
	return step.any.some((e) => S.events.has(e));
}

export function resetSpecimen() {
	S.doc = D.witnessDocument();
	S.history = { entries: [], cursor: 0 };
	S.savedCursor = 0;
	Object.assign(S, { held: null, preview: null, last: null, modal: null, drag: null, draft: null, make: null, measure: null, measureHover: null, reveal: false, reading: 2, context: 'mat', light: 'workshop', sel: null, drawing: null, faceSheet: null, sheet: 'ground', facing: false, tool: 'select', inspect: null, leftView: 'parts', stickMode: null, openSheaf: null, measureDrag: null, focus: null });
	A.resetCameras();
	S.events = new Set();
}

export function startJourney(id, upTo) {
	const j = JOURNEYS.find((x) => x.id === id || String(JOURNEYS.indexOf(x) + 1) === String(id));
	if (!j) return;
	resetSpecimen();
	j.setup();
	S.events = new Set();
	active = j.id;
	hooks.panels();
	hooks.render();
	void upTo;
}

function renderJourneys() {
	const el = document.getElementById('journeys');
	if (el.hidden) return;
	if (active) {
		el.replaceChildren(h('button', { type: 'button', class: 'back', onclick: () => ((active = null), renderJourneys()) }, '‹ All journeys'));
	} else {
		el.replaceChildren(h('h2', {}, 'Journeys'), h('p', {}, 'Each journey resets the specimen and sets the scene. Steps tick as you do them, in any order. Badges: ● landed, needs Studio wiring · ◐ bounded improvement.'));
	}
	for (const j of JOURNEYS) {
		if (active && active !== j.id) continue;
		const open = active === j.id;
		const done = j.steps.filter(stepDone).length;
		const box = h(
			'section',
			{ class: 'journey' },
			h('header', {}, h('b', {}, j.title), h('span', { class: 'depth' }, open ? `${done}/${j.steps.length}` : j.depth), h('button', { type: 'button', onclick: () => startJourney(j.id), title: 'Resets the specimen' }, open ? 'Restart' : 'Start')),
		);
		if (open) {
			box.append(h('ol', {}, ...j.steps.map((s) => h('li', { class: stepDone(s) ? 'done' : '' }, h('i', { class: `cap ${s.cap}`, 'aria-hidden': 'true', style: 'margin:0 6px 0 0' }), s.text))));
		}
		el.append(box);
	}
}

export function toggleJourneys(force) {
	const el = document.getElementById('journeys');
	const btn = document.getElementById('journeys-toggle');
	el.hidden = force === undefined ? !el.hidden : !force;
	btn.setAttribute('aria-expanded', String(!el.hidden));
	renderJourneys();
}

export function initJourneys() {
	hooks.journeys = () => renderJourneys();
	hooks.journeysPanel = renderJourneys;
	hooks.startJourney = (id, step) => {
		toggleJourneys(true);
		startJourney(id, step);
	};
	hooks.toggleJourneys = toggleJourneys;
	document.getElementById('journeys-toggle').onclick = () => toggleJourneys();
}
