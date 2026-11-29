/**
 * DISPOSABLE — E4 working horizon. Executable interaction witness over the
 * Grand Hall's datums: Ground 0, Gallery 4, Upper 8; a mezzanine surface at 2.4
 * owned by Ground; an East split level at 1.5 for the offset-wing case.
 */
import { describe, expect, it } from 'vitest';
import { initialState, planCut, placement, reduce, run, workingY, type HWorld } from './working-horizon';

const world = (overrides: Partial<HWorld> = {}): HWorld => ({
	levels: [
		{ id: 'ground', name: 'Ground', elevation: 0 },
		{ id: 'gallery', name: 'Gallery', elevation: 4 },
		{ id: 'upper', name: 'Upper', elevation: 8 },
	],
	surfaces: [{ id: 'mezz-top', label: 'Mezzanine', y: 2.4, ownerLevelId: 'ground' }],
	inView: () => true,
	hasBounds: () => true,
	overlappedAbove: (levelId) => levelId === 'ground',
	...overrides,
});

describe('E4 — one working horizon, independent selection, explicit navigation', () => {
	const w = world();

	it('J1 ground drafting: work lands on Ground at its datum; Plan reads 1.2 m above', () => {
		const s = run(w, [{ type: 'create-start', tool: 'wall' }, { type: 'gesture-end', commit: true, tool: 'wall' }]);
		expect(s.committed).toEqual([{ tool: 'wall', levelId: 'ground', y: 0 }]);
		expect(planCut(w, s)).toBe(1.2);
	});

	it('J2 mezzanine at 2.4 without a Level: scrubbing changes height only, never the camera', () => {
		const s = run(w, [{ type: 'sheet-drag', y: 2.33 }, { type: 'create-start', tool: 'floor' }, { type: 'gesture-end', commit: true, tool: 'floor' }]);
		expect(s.working).toEqual({ levelId: 'ground', height: 2.4 }); // detent on the mezzanine surface tick
		expect(s.camera).toEqual([]);
		expect(s.committed).toEqual([{ tool: 'floor', levelId: 'ground', y: 2.4 }]);
		expect(planCut(w, s)).toBeCloseTo(3.6, 12);
		expect(w.levels.length).toBe(3);
	});

	it('J3 a named Level by the Sheet: dragging onto its tick works there; clicking it navigates', () => {
		const dragged = run(w, [{ type: 'sheet-drag', y: 3.9 }]);
		expect(dragged.working).toEqual({ levelId: 'gallery', height: 0 });
		expect(dragged.camera).toEqual([]);
		const clicked = run(w, [{ type: 'sheet-drag', y: 2.4 }, { type: 'level-navigate', levelId: 'gallery' }]);
		expect(clicked.working).toEqual({ levelId: 'gallery', height: 0 });
		expect(clicked.camera).toEqual([{ kind: 'lift', deltaMeters: 1.6, transition: true }]); // horizon to horizon
		expect(planCut(w, clicked)).toBeCloseTo(5.2, 12);
	});

	it('J4 selecting a tall Ground Wall from the Gallery keeps the working context; its edit acts on Ground', () => {
		const s = run(w, [
			{ type: 'level-navigate', levelId: 'gallery' },
			{ type: 'select', subject: 'atrium-wall' },
			{ type: 'edit-start', subject: 'atrium-wall', subjectLevelId: 'ground' },
			{ type: 'gesture-end', commit: true },
		]);
		expect(s.working).toEqual({ levelId: 'gallery', height: 0 });
		expect(s.camera.length).toBe(1); // only the navigation's lift
		expect(s.committed).toEqual([{ tool: 'edit:atrium-wall', levelId: 'ground', y: 0 }]);
	});

	it('J5 physical placement: a platform catches the object; empty air refuses unless asked', () => {
		const s = run(w, [{ type: 'sheet-drag', y: 2.4 }]);
		expect(placement(w, s, { y: 0.45 }, false)).toEqual({ kind: 'support', y: 0.45 });
		expect(placement(w, s, null, false).kind).toBe('refused');
		expect(placement(w, s, null, true)).toEqual({ kind: 'air', y: 2.4 });
	});

	it('J6 Plan and 3D switching keeps horizon and selection; navigation in Plan lifts without animation', () => {
		const s = run(w, [{ type: 'select', subject: 'bench' }, { type: 'toggle-reading' }, { type: 'level-navigate', levelId: 'gallery' }, { type: 'toggle-reading' }]);
		expect(s.selection).toBe('bench');
		expect(s.working).toEqual({ levelId: 'gallery', height: 0 });
		expect(s.camera).toEqual([
			{ kind: 'reading', to: 'plan' },
			{ kind: 'lift', deltaMeters: 4, transition: false },
			{ kind: 'reading', to: '3d' },
		]);
	});

	it('J7 an in-flight gesture never retargets: Sheet, Level and selection changes wait', () => {
		const s = run(w, [
			{ type: 'create-start', tool: 'wall' },
			{ type: 'sheet-drag', y: 4 },
			{ type: 'level-navigate', levelId: 'gallery' },
			{ type: 'select', subject: 'other' },
			{ type: 'gesture-end', commit: true, tool: 'wall' },
		]);
		expect(s.committed).toEqual([{ tool: 'wall', levelId: 'ground', y: 0 }]);
		expect(s.working).toEqual({ levelId: 'ground', height: 0 });
		expect(s.selection).toBeNull();
		expect(s.notices.length).toBe(2);
		const cancelled = run(w, [{ type: 'create-start', tool: 'wall' }, { type: 'gesture-end', commit: false }]);
		expect(cancelled.committed).toEqual([]);
	});

	it('J8 offset wing: passing a split-level tick does not change ownership; resting on it does', () => {
		const split = world({ levels: [{ id: 'ground', name: 'Ground', elevation: 0 }, { id: 'east', name: 'East split', elevation: 1.5 }, { id: 'gallery', name: 'Gallery', elevation: 4 }] });
		const passed = run(split, [{ type: 'sheet-drag', y: 1.5 }, { type: 'sheet-drag', y: 2.4 }]);
		// Path matters only through the explicit rest on East's tick, and the chip names it.
		expect(passed.working).toEqual({ levelId: 'east', height: 0.8999999999999999 });
		const direct = run(split, [{ type: 'sheet-drag', y: 2.4 }]);
		expect(direct.working).toEqual({ levelId: 'ground', height: 2.4 });
		expect(workingY(split, passed)).toBeCloseTo(workingY(split, direct), 12);
	});

	it('J9 empty and out-of-view destinations: lift for nothing to frame, fit when nothing would be in view', () => {
		const empty = run(world({ hasBounds: (id) => id !== 'upper' }), [{ type: 'level-navigate', levelId: 'upper' }]);
		expect(empty.camera).toEqual([{ kind: 'lift', deltaMeters: 8, transition: true }]);
		const away = run(world({ inView: () => false }), [{ type: 'level-navigate', levelId: 'gallery' }]);
		expect(away.camera).toEqual([{ kind: 'fit', target: 'gallery' }]);
	});

	it('J10 rapid stepping accumulates exactly: the deltas sum to the final horizon change', () => {
		const s = run(w, [{ type: 'level-step', step: 1 }, { type: 'level-step', step: 1 }, { type: 'level-step', step: 1 }]);
		expect(s.working.levelId).toBe('upper');
		expect(s.notices).toEqual(['This is the top level.']);
		const total = s.camera.reduce((sum, intent) => sum + (intent.kind === 'lift' ? intent.deltaMeters : 0), 0);
		expect(total).toBe(8);
	});

	it('J11 stepping down from a raised horizon first returns to this Level’s floor', () => {
		const s = run(w, [{ type: 'sheet-drag', y: 2.4 }, { type: 'level-step', step: -1 }]);
		expect(s.working).toEqual({ levelId: 'ground', height: 0 });
		expect(s.camera).toEqual([{ kind: 'lift', deltaMeters: -2.4, transition: true }]);
	});

	it('J12 close vertical intervals clamp the Plan cut below the next named floor', () => {
		const close = world({ levels: [{ id: 'ground', name: 'Ground', elevation: 0 }, { id: 'loft', name: 'Loft', elevation: 0.8 }] });
		expect(planCut(close, initialState(close))).toBeCloseTo(0.75, 12);
	});

	it('J13 occlusion is never inferred: navigating down offers Reveal interior and hides nothing', () => {
		const s = run(w, [{ type: 'level-navigate', levelId: 'gallery' }, { type: 'level-navigate', levelId: 'ground' }]);
		expect(s.offers).toEqual(['reveal-interior']);
		expect(run(w, [{ type: 'level-navigate', levelId: 'gallery' }]).offers).toEqual([]);
	});

	it('J14 working on a surface adopts its owning Level and translates the camera only when needed', () => {
		const inView = run(w, [{ type: 'level-navigate', levelId: 'gallery' }, { type: 'surface-navigate', surfaceId: 'mezz-top' }]);
		expect(inView.working).toEqual({ levelId: 'ground', height: 2.4 });
		expect(inView.camera).toEqual([{ kind: 'lift', deltaMeters: 4, transition: true }]);
		const away = run(world({ inView: (target) => !target.surfaceId }), [{ type: 'surface-navigate', surfaceId: 'mezz-top' }]);
		expect(away.camera).toEqual([{ kind: 'fit', target: 'mezz-top' }]);
	});

	it('J15 no event creates a Level: the only Level writers are explicit Layout operations', () => {
		const s = reduce(w, initialState(w), { type: 'sheet-drag', y: 6.1, free: true });
		expect(s.working).toEqual({ levelId: 'ground', height: 6.1 });
		expect(w.levels.map((level) => level.id)).toEqual(['ground', 'gallery', 'upper']);
	});
});
