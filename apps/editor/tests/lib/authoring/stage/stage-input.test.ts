/**
 * T1.P01.S02 — the host's **input policy**, as a pure mapping.
 *
 * `src/lib/authoring/stage/stage-input.ts` holds the decisions the route would
 * otherwise bury in listeners, and each of them is a defect with a browser-only
 * symptom:
 *
 * 1. the keyboard map — a key that moves the camera when the creator is typing in
 *    the Index's search field, that closes the task and the selection in the wrong
 *    order, or that silently drops the drawing commands (`Enter`, `Backspace`) and
 *    the platform's delete key, cannot be seen in a lane report;
 * 2. the drag rule — a pan or orbit ends with a `click` too, so a missing
 *    tolerance selects whatever sits under the release point (or scolds the
 *    creator for a click that was a drag);
 * 3. the reduced-motion clock — a reading request under reduced motion must cut
 *    to the declared endpoint through the one settling rule, not run a shortened
 *    tween and not run the ordinary transition.
 *
 * The map is a total function, so the suite pins its *whole* domain rather than a
 * sample: an unlisted key answers `none`, and the four arrows are two mirrored
 * pairs (a pair that pointed the same way would double-pan one axis and never
 * move the other).
 */
import { describe, expect, it, vi } from 'vitest';
import { VIEWPORT_READING_TRANSITION_SECONDS, createViewportCameraState, evaluateViewport, requestViewingIntent, type ViewportRect } from '@portfolio/camera-core/viewport';
import type { RuntimeScene } from '@portfolio/project-model/scene';
import type { SceneRenderedHit } from '$lib/authoring/scene/scene-pick-source';
import { stageWheelZoom } from '$lib/authoring/stage/stage-wheel-zoom';
import {
	clickClaim,
	STAGE_CLICK_TOLERANCE_CSS_PX,
	createStagePressTracker,
	isStageDrag,
	readingIntentClockSeconds,
	stageKeyAction,
	stageKeyFromControl,
	stageKeyFromTextEntry
} from '$lib/authoring/stage/stage-input';

const RECT: ViewportRect = { left: 0, top: 0, width: 1280, height: 720, devicePixelRatio: 1 };

describe('Stage input policy', () => {
	it('maps every key it claims, in both letter cases, and answers none otherwise', () => {
		expect(stageKeyAction('3')).toEqual({ kind: 'reading', reading: '3d' });
		// R217.S10: Plan moves from `p` to `2`; the dock letters arm its keys.
		expect(stageKeyAction('2')).toEqual({ kind: 'reading', reading: 'plan' });
		for (const [letter, slot] of [['v', 'select'], ['p', 'ink'], ['m', 'measure'], ['e', 'erase'], ['l', 'library']] as const) {
			expect(stageKeyAction(letter)).toEqual({ kind: 'tool', slot });
			expect(stageKeyAction(letter.toUpperCase())).toEqual({ kind: 'tool', slot });
			// While a press is live the letter keeps reaching the gesture's typed entry.
			expect(stageKeyAction(letter, { pressing: true })).toEqual({ kind: 'none' });
		}
		expect(stageKeyAction('2', { pressing: true })).toEqual({ kind: 'none' });
		expect(stageKeyAction('3', { pressing: true })).toEqual({ kind: 'reading', reading: '3d' });
		expect(stageKeyAction('f')).toEqual({ kind: 'fit' });
		expect(stageKeyAction('F')).toEqual({ kind: 'fit' });
		expect(stageKeyAction('Escape')).toEqual({ kind: 'dismiss' });
		// The command keys: the two the palette names on its own controls, and the
		// platform key for a subject's destructive action.
		expect(stageKeyAction('Enter')).toEqual({ kind: 'finish' });
		expect(stageKeyAction('Backspace')).toEqual({ kind: 'backtrack' });
		expect(stageKeyAction('Delete')).toEqual({ kind: 'delete' });

		// The arrows are two mirrored pairs: the same sign on both members of a pair
		// would pan one axis twice and leave the other still.
		const left = stageKeyAction('ArrowLeft');
		const right = stageKeyAction('ArrowRight');
		const up = stageKeyAction('ArrowUp');
		const down = stageKeyAction('ArrowDown');
		expect(left).toEqual({ kind: 'pan', deltaCss: [40, 0] });
		expect(right).toEqual({ kind: 'pan', deltaCss: [-40, 0] });
		expect(up).toEqual({ kind: 'pan', deltaCss: [0, 40] });
		expect(down).toEqual({ kind: 'pan', deltaCss: [0, -40] });
		for (const [first, second] of [
			[left, right],
			[up, down]
		] as const) {
			if (first.kind !== 'pan' || second.kind !== 'pan') throw new Error('the arrows are a pan pair');
			expect([first.deltaCss[0] + second.deltaCss[0], first.deltaCss[1] + second.deltaCss[1]]).toEqual([0, 0]);
		}

		// Total: nothing outside the map moves the camera, and a modified key is not
		// recognised by its bare character (`'p'` with Control held is `Paste`, and
		// the route consults the modifier state — the map itself claims no chords).
		for (const key of ['a', 'Escapee', ' ', 'enter', 'delete', 'Backspac', 'ArrowLeft ', '0', '1']) {
			expect(stageKeyAction(key), key).toEqual({ kind: 'none' });
		}
	});

	it('never reads a key typed into a text field', () => {
		expect(stageKeyFromTextEntry({ tagName: 'INPUT' })).toBe(true);
		expect(stageKeyFromTextEntry({ tagName: 'textarea' })).toBe(true);
		expect(stageKeyFromTextEntry({ tagName: 'select' })).toBe(true);
		expect(stageKeyFromTextEntry({ isContentEditable: true })).toBe(true);

		// The Stage surface itself (and its chrome) must still answer keys.
		expect(stageKeyFromTextEntry({ tagName: 'DIV' })).toBe(false);
		expect(stageKeyFromTextEntry({ tagName: 'CANVAS', isContentEditable: false })).toBe(false);
		expect(stageKeyFromTextEntry({ isContentEditable: false })).toBe(false);
		// Events that arrive without a usable target do not silently swallow input.
		expect(stageKeyFromTextEntry(null)).toBe(false);
		expect(stageKeyFromTextEntry(undefined)).toBe(false);
		expect(stageKeyFromTextEntry('INPUT')).toBe(false);
		expect(stageKeyFromTextEntry({ tagName: 7 })).toBe(false);
	});

	it('cuts a reading request to its declared endpoint under reduced motion', () => {
		// Not a shortened tween: the request is dated one full transition in the
		// past, so the first frame drawn after it is the declared endpoint. A request
		// dated *at* the drawing frame (or in the future) would start its transition
		// there and animate exactly as usual, which is the defect this pins.
		const NOW = 12.5;
			// Dated strictly before the transition it starts, so no frame can draw it
		// mid-flight.
		expect(readingIntentClockSeconds(true, NOW)).toBeLessThan(NOW - VIEWPORT_READING_TRANSITION_SECONDS);
		expect(readingIntentClockSeconds(false, NOW)).toBe(NOW);

				const start = createViewportCameraState({
			outputId: 'output:policy',
			sessionEpoch: 'session-policy',
			sourceRevision: 'revision-policy',
			pose: { target: [0, 2, 0], azimuthRadians: 0, elevationRadians: 0.35, targetPlaneHeightMeters: 8 },
			sceneRadiusMeters: 6
		});

		const reduced = requestViewingIntent(
			start,
			{ kind: 'set-reading', reading: 'plan' },
			readingIntentClockSeconds(true, NOW)
		);
		expect(reduced.kind).toBe('accepted');
		// The frame that draws the request is the *real* clock, not the dated one: it
		// must already be the endpoint, or the creator still watched a flip.
		const reducedFrame = evaluateViewport(reduced.state, RECT, NOW, 1);
		if (reducedFrame.kind !== 'evaluated') throw new Error('the reduced-motion frame did not evaluate');
		// Rendered at the endpoint in the very frame the intent was applied.
		expect(reducedFrame.evaluation.renderedReading).toBe('plan');
		expect(reducedFrame.evaluation.progress).toBe(1);
		expect(reducedFrame.evaluation.projectionKind).toBe('plan-orthographic');

		// Positive control: the ordinary clock at the same moment is still in flight,
		// so the assertion above is about reduced motion and not about the clock
		// having been past the transition anyway.
		const ordinary = requestViewingIntent(
			start,
			{ kind: 'set-reading', reading: 'plan' },
			readingIntentClockSeconds(false, NOW)
		);
		expect(ordinary.kind).toBe('accepted');
		const ordinaryFrame = evaluateViewport(ordinary.state, RECT, NOW, 1);
		if (ordinaryFrame.kind !== 'evaluated') throw new Error('the ordinary frame did not evaluate');
		expect(ordinaryFrame.evaluation.renderedReading).toBe('transition');
	});

	it('treats a click that travelled further than the tolerance as a drag', () => {
		expect(STAGE_CLICK_TOLERANCE_CSS_PX).toBeGreaterThan(0);
		const origin = { x: 100, y: 100 };

		// A click has a little pointer jitter and is still a click: exactly at the
		// tolerance is not a drag, one pixel past it is.
		expect(isStageDrag(origin, origin)).toBe(false);
		expect(isStageDrag(origin, { x: 104, y: 100 })).toBe(false);
		expect(isStageDrag(origin, { x: 100, y: 96 })).toBe(false);
		expect(isStageDrag(origin, { x: 105, y: 100 })).toBe(true);

		// Distance is Euclidean, not per-axis: a 3-4-5 move is a drag even though
		// neither axis alone exceeds the tolerance.
		expect(isStageDrag(origin, { x: 103, y: 104 })).toBe(true);
		// Direction does not matter.
		expect(isStageDrag(origin, { x: 40, y: 160 })).toBe(true);
	});

	it('suppresses the click that follows a drag, using the real pointer order', () => {
		// The event order is pointerdown → pointerup → click, and the drag decision must
		// survive the pointer ending. Clearing the press origin in the pointer-up handler
		// (which is what a "release the gesture" helper naturally does) made every pan
		// and orbit select whatever sat under the release point.
		const press = createStagePressTracker();
		press.begin({ x: 100, y: 100 }, 1);
		press.end(1);
		expect(press.decide({ x: 260, y: 240 }, 1)).toBe(false);

		// A plain click at the same place still selects: the tolerance is unchanged.
		press.begin({ x: 100, y: 100 }, 1);
		press.end(1);
		expect(press.decide({ x: 103, y: 102 }, 1)).toBe(true);

		// One press authorizes at most one click; a second click is judged on its own.
		press.begin({ x: 300, y: 300 }, 1);
		press.end(1);
		expect(press.decide({ x: 300, y: 300 }, 1)).toBe(true);
		expect(press.decide({ x: 300, y: 300 }, 1)).toBe(true);

		// An interruption — pointer cancel, capture lost while down, Escape, a policy
		// cancel — ends the press and refuses the click the browser may still dispatch.
		press.begin({ x: 100, y: 100 }, 1);
		press.abort();
		expect(press.decide({ x: 100, y: 100 }, 1)).toBe(false);
		// …and that refusal is spent, not sticky: the next press selects normally.
		press.begin({ x: 100, y: 100 }, 1);
		press.end(1);
		expect(press.decide({ x: 100, y: 100 }, 1)).toBe(true);
	});

	it('claims a release only for a task, an admitted mark or an armed surface tool', () => {
		// D8d's armed placement must own its release click; an ordinary no-task
		// direct-manipulation press must still let the following click select.
		expect(clickClaim(false, false, true)).toBe(true);
		expect(clickClaim(false, false, false)).toBe(false);
		// The established mark and task claims are unchanged.
		expect(clickClaim(false, true, false)).toBe(true);
		expect(clickClaim(true, false, false)).toBe(true);
	});

	it('hands an adapter press to its tool, so an armed tool\u2019s tap never selects', () => {
		// S02's Ink and Wall-handle presses are the tool's own gesture: the adapter
		// claimed the press, already placed its point or moved its handle, and a
		// selection underneath it would silently move what the tool is editing. This is
		// not an interruption — the creator finished the press — so it is its own
		// transition rather than `abort`, and it still consumes exactly one click.
		const press = createStagePressTracker();
		press.begin({ x: 40, y: 60 }, 1);
		expect(press.claim(1)).toBe(true);
		expect(press.decide({ x: 40, y: 60 }, 1)).toBe(false);
		// Spent, not sticky: the next press on the Stage selects as usual.
		press.begin({ x: 40, y: 60 }, 1);
		press.end(1);
		expect(press.decide({ x: 41, y: 61 }, 1)).toBe(true);

		// A press the pointer never owned cannot be handed away, and a refused second
		// pointer cannot claim the owner's press.
		press.begin({ x: 10, y: 10 }, 3);
		expect(press.claim(4)).toBe(false);
		expect(press.claim(3)).toBe(true);
		expect(press.decide({ x: 10, y: 10 }, 3)).toBe(false);
	});

	it('keeps one pointer\u2019s press when a second pointer is refused', () => {
		// A second finger landing on the Stage is refused the gesture lease; before this it
		// could still end the first pointer's press (releasing its lease) and its click
		// could reach the same decision, selecting through a press it never owned.
		const press = createStagePressTracker();
		expect(press.ownsPointer(1)).toBe(false);
		expect(press.begin({ x: 100, y: 100 }, 1)).toBe('owned');
		expect(press.begin({ x: 400, y: 120 }, 2)).toBe('refused');
		expect(press.owner()).toBe(1);

		// Movement is the third event a refused pointer still produces. Its samples sit at
		// its own position, so consuming them against the owner's drag origin panned by the
		// distance between the two fingers (here 300 px) while the owner held the gesture.
		expect(press.ownsPointer(2)).toBe(false);
		expect(press.ownsPointer(99)).toBe(false);
		expect(press.ownsPointer(1)).toBe(true);

		// The second pointer going up must not end the first one's press.
		expect(press.end(2)).toBe(false);
		expect(press.owner()).toBe(1);

		// Its click is refused outright, and does not consume the first pointer's decision.
		expect(press.decide({ x: 400, y: 120 }, 2)).toBe(false);
		// The owner's own drag is still suppressed by distance.
		expect(press.decide({ x: 400, y: 120 }, 1)).toBe(false);

		// The lease-refusal path marks a pointer too, without ever granting it a press.
		press.begin({ x: 10, y: 10 }, 3);
		press.refuse(4);
		expect(press.end(3)).toBe(true);
		expect(press.decide({ x: 10, y: 10 }, 4)).toBe(false);
		expect(press.decide({ x: 10, y: 10 }, 3)).toBe(true);
	});
});

/**
 * The other half of keyboard ownership: a focused control activates on its own
 * key, so the host's command map must not take `Enter`, `Backspace` or `Delete`
 * from it. The recording is the palette's own Backtrack/Cancel button, the Head's
 * Find result and Save, and any control a future adapter contributes.
 */
describe('Stage command keys defer to a focused control', () => {
	it('recognises the elements that own an activation key', () => {
		expect(stageKeyFromControl({ tagName: 'BUTTON' })).toBe(true);
		expect(stageKeyFromControl({ tagName: 'button' })).toBe(true);
		expect(stageKeyFromControl({ tagName: 'A' })).toBe(true);
		expect(stageKeyFromControl({ tagName: 'SUMMARY' })).toBe(true);
	});

	it('recognises a child of a control through its closest ancestor', () => {
		const button = {};
		const span = {
			tagName: 'SPAN',
			closest: (selector: string) => (selector.includes('button') ? button : null)
		};
		expect(stageKeyFromControl(span)).toBe(true);
	});

	it('leaves the Stage, the document and unreadable targets to the host map', () => {
		expect(stageKeyFromControl({ tagName: 'CANVAS' })).toBe(false);
		expect(stageKeyFromControl({ tagName: 'DIV' })).toBe(false);
		expect(stageKeyFromControl(null)).toBe(false);
		expect(stageKeyFromControl('Enter')).toBe(false);
		// A control-shaped object whose closest lookup throws is not treated as a
		// control: the host map stays the total fallback.
		expect(
			stageKeyFromControl({
				tagName: 'SPAN',
				closest: () => {
					throw new Error('detached');
				}
			})
		).toBe(false);
	});
});

describe('Stage wheel zoom', () => {
	const rect = { left: 0, top: 0, width: 800, height: 600, devicePixelRatio: 1 };
	const css = [400, 300] as const;
	const scene = { entities: [{ id: 'print', kind: 'artwork' }, { id: 'plinth', kind: 'box' }] } as RuntimeScene;
	const zoom = { kind: 'zoom', scale: 0.8 };
	const wall: SceneRenderedHit = { entityId: null, kind: 'layout', wallId: 'wall', worldPoint: [0, 1.5, -2], distanceMeters: 4 };

	function evaluation(reading: '3d' | 'plan') {
		const state = createViewportCameraState({
			outputId: 'stage', sessionEpoch: 'session', sourceRevision: 'revision', reading,
			sceneRadiusMeters: 10,
			pose: { target: [0, 1.5, 0], azimuthRadians: 0, elevationRadians: 0, targetPlaneHeightMeters: 2 }
		});
		const result = evaluateViewport(state, rect, 0, 1);
		if (result.kind !== 'evaluated') throw new Error('Stage viewport did not evaluate');
		return result.evaluation;
	}

	it('uses the nearest drawn Artwork or Wall and respects ineligible occluders', () => {
		const view = evaluation('3d');
		const artwork: SceneRenderedHit = {
			kind: 'entity', entityId: 'print', worldPoint: [0, 1.5, -1.998], distanceMeters: 3.998
		};
		expect(stageWheelZoom(0.8, css, view, scene, () => wall)).toEqual({ ...zoom, anchor: wall.worldPoint });
		expect(stageWheelZoom(0.8, css, view, scene, () => artwork)).toEqual({ ...zoom, anchor: artwork.worldPoint });
		const pick = vi.fn(() => ({ ...artwork, entityId: 'plinth', distanceMeters: 3 }));
		expect(stageWheelZoom(0.8, css, view, scene, pick)).toEqual(zoom);
		expect(pick).toHaveBeenCalledOnce();
	});

	it('uses ordinary zoom for Plan, absent evaluations and missed surfaces', () => {
		const pick = vi.fn(() => null);
		expect(stageWheelZoom(0.8, css, evaluation('plan'), scene, pick)).toEqual(zoom);
		expect(stageWheelZoom(0.8, css, null, scene, pick)).toEqual(zoom);
		expect(pick).not.toHaveBeenCalled();
		expect(stageWheelZoom(0.8, css, evaluation('3d'), scene, pick)).toEqual(zoom);
		expect(pick).toHaveBeenCalledOnce();
	});
});
