import { describe, expect, it } from 'vitest';
import {
	isPlanarSheetEligible,
	planarSheetEligibility,
	smoothSheetTransfer,
	discoverPlanarWords,
} from '$lib/render/g4/planar-words';
import { buildEastCohortScene, buildEastRig } from './c2-fixture';
import {
	PlanarBranchHistory,
	PlanarOwnershipTracker,
	classifyPlanarPointArrival,
	type PlanarOwnedWord,
	type PlanarWalkDiagnosticEvent,
} from '$lib/render/g4/planar-ownership';
import { traceForwardRoot, validateForwardProducerBinding } from '$lib/render/g4/forward-transport';
import { dielectricFresnel } from '$lib/render/optical/sheet-optics';
import type { Interface } from '$lib/render/optics/types';

function cappedSeries(c: number): { through: number; back: number; lost: number } {
	const f = dielectricFresnel(c);
	let inside = 1 - f;
	let through = 0;
	let back = f;
	for (let i = 1; i < 128; i++) {
		if (i % 2) through += inside * (1 - f);
		else back += inside * (1 - f);
		inside *= f;
	}
	return { through, back, lost: inside };
}

describe('CP3C.2 sheet law, eligibility and exact ownership', () => {
	it('matches the uncapped r=0 law and the 128-bounce capped law at 0.03/0.04/0.045, including grazing', () => {
		const white = [1, 1, 1] as const;
		for (const c of [1, 0.5, 0.01, 0.001]) {
			const f = dielectricFresnel(c);
			const zero = smoothSheetTransfer(c, 0, white, null);
			expect(zero.smooth).toBe(true);
			expect(zero.transmitProb).toBeCloseTo((1 - f) / (1 + f), 12);
			expect(zero.reflectProb).toBeCloseTo((2 * f) / (1 + f), 12);
			expect(zero.transmitProb + zero.reflectProb).toBeCloseTo(1, 12);
			const capped = cappedSeries(c);
			for (const r of [0.03, 0.04, 0.045]) {
				const sheet = smoothSheetTransfer(c, r, white, null);
				expect(sheet.smooth).toBe(true);
				expect(sheet.transmitProb).toBeCloseTo(capped.through, 10);
				expect(sheet.reflectProb).toBeCloseTo(capped.back, 10);
				// The 128-event cap loses exactly (1 - F) F^127; it is not redistributed.
				expect(sheet.transmitProb + sheet.reflectProb + capped.lost).toBeCloseTo(1, 10);
			}
			const above = smoothSheetTransfer(c, 0.05, white, null);
			expect(above.smooth).toBe(false);
			expect(above.transmitWeight).toEqual([0, 0, 0]);
		}
		// Grazing r=0: uncapped helper matches the point law; capped helper differs as expected.
		const grazing0 = smoothSheetTransfer(0.001, 0, white, null).transmitProb;
		const grazingCapped = smoothSheetTransfer(0.001, 0.04, white, null).transmitProb;
		expect(grazing0).toBeCloseTo(0.0029056319826695283, 12);
		expect(grazingCapped).toBeCloseTo(0.0015246331409540846, 12);
	});

	it('refuses non-sheet, invalid, rough and unfiltered constant sheets in production eligibility and discovery', async () => {
		const base = (over: Partial<Interface> = {}): Interface =>
			({
				kind: 'thin-sheet',
				roughness: 0.04,
				transmission: [0.9, 0.9, 0.9],
				sheetColour: [0.85, 0.9, 0.95],
				...over,
			}) as Interface;
		expect(planarSheetEligibility(base())).toEqual({ eligible: true, roughness: 0.04 });
		expect(planarSheetEligibility({ ...base(), kind: 'dielectric' } as Interface)).toEqual({
			eligible: false,
			reason: 'not-thin-sheet',
		});
		expect(planarSheetEligibility(base({ roughness: Number.NaN }))).toEqual({
			eligible: false,
			reason: 'invalid-roughness',
		});
		expect(planarSheetEligibility(base({ roughness: -0.01 }))).toEqual({
			eligible: false,
			reason: 'invalid-roughness',
		});
		expect(planarSheetEligibility(base({ roughness: 0.045 }))).toEqual({
			eligible: true,
			roughness: 0.045,
		});
		expect(planarSheetEligibility(base({ roughness: 0.05 }))).toEqual({
			eligible: false,
			reason: 'roughness-above-smooth',
		});
		const unfiltered = base({ roughness: 0, transmission: [0.5, 0.5, 0.5] });
		delete (unfiltered as { sheetColour?: unknown }).sheetColour;
		expect(isPlanarSheetEligible(unfiltered)).toBe(false);
		expect(planarSheetEligibility(unfiltered)).toEqual({
			eligible: false,
			reason: 'missing-sheet-colour',
		});
		// Capture always supplies colour for qualified panes. Discovery accepts 0, 0.03, 0.04,
		// 0.045 sheet words, refuses 0.05 as a sheet word (direct solid word remains).
		for (const paneRoughness of [0, 0.03, 0.04, 0.045]) {
			const scene = await buildEastCohortScene({ paneRoughness });
			try {
				const rig = buildEastRig(scene.scene);
				expect(rig.dispatch.entries.some((e) => e.sheet !== null)).toBe(true);
			} finally {
				scene.dispose();
			}
		}
		const rough = await buildEastCohortScene({ paneRoughness: 0.05 });
		try {
			const rig = buildEastRig(rough.scene);
			expect(rig.dispatch.entries.some((e) => e.sheet !== null)).toBe(false);
			expect(rig.dispatch.entries.some((e) => e.solid.occurrencePath.includes('exhibit-glass-block'))).toBe(true);
		} finally {
			rough.dispose();
		}
	});

	it('classifies opposite, side, contact, front-reflection, order-1 and residual histories from physical events', () => {
		const words: PlanarOwnedWord[] = [{ sheetPath: 'pane', solidPath: 'block' }];
		const n = (x: number, y: number, z: number) => [x, y, z] as const;
		const seq = (events: PlanarWalkDiagnosticEvent[]) => classifyPlanarPointArrival(events, words);
		const sheet: PlanarWalkDiagnosticEvent = { kind: 'sheet', path: 'pane', outcome: 'transmit', eligible: true };
		const enter: PlanarWalkDiagnosticEvent = { kind: 'dielectric', path: 'block', side: 'front', event: 'transmission', delta: true, insideAfter: true, normal: n(1, 0, 0) };
		const exitOpp: PlanarWalkDiagnosticEvent = { kind: 'dielectric', path: 'block', side: 'back', event: 'transmission', delta: true, insideAfter: false, normal: n(-1, 0, 0) };
		const exitSide: PlanarWalkDiagnosticEvent = { kind: 'dielectric', path: 'block', side: 'back', event: 'transmission', delta: true, insideAfter: false, normal: n(0, 0, 1) };
		const reflect: PlanarWalkDiagnosticEvent = { kind: 'dielectric', path: 'block', side: 'front', event: 'reflection', delta: true, insideAfter: false, normal: n(1, 0, 0) };
		const internal: PlanarWalkDiagnosticEvent = { kind: 'dielectric', path: 'block', side: 'back', event: 'reflection', delta: true, insideAfter: true, normal: n(-1, 0, 0) };
		const internalNonDelta: PlanarWalkDiagnosticEvent = { ...internal, delta: false } as PlanarWalkDiagnosticEvent;
		const opaque = (inside: string[]): PlanarWalkDiagnosticEvent => ({ kind: 'opaque', path: 'floor', insidePaths: inside, deposited: true });
		expect(seq([sheet, enter, exitOpp, opaque([])])).toMatchObject({ label: 'sheet:opposite:o0', owned: true, exitFace: 'opposite' });
		expect(seq([sheet, enter, exitSide, opaque([])])).toMatchObject({ label: 'sheet:side:o0', owned: true, exitFace: 'side' });
		expect(seq([sheet, enter, opaque(['block'])])).toMatchObject({ label: 'sheet:contact:o0', owned: true, mode: 'contact' });
		expect(seq([sheet, reflect, opaque([])])).toMatchObject({ label: 'sheet:front-reflection:o0', owned: true });
		expect(seq([sheet, enter, internal, exitOpp, opaque([])])).toMatchObject({ label: 'sheet:opposite:o1', owned: true });
		expect(seq([sheet, enter, internal, opaque(['block'])])).toMatchObject({ label: 'sheet:contact:o1', owned: true });
		expect(seq([sheet, enter, internalNonDelta, exitOpp, opaque([])]).owned).toBe(false);
		expect(seq([sheet, enter, internal, internal, exitOpp, opaque([])]).owned).toBe(false);
		expect(seq([sheet, enter, internal, internal, opaque(['block'])]).owned).toBe(false);
		expect(seq([{ kind: 'sheet', path: 'pane', outcome: 'reflect', eligible: true }, opaque([])]).owned).toBe(false);
		expect(seq([{ kind: 'sheet', path: 'pane', outcome: 'transmit', eligible: false }, enter, exitOpp, opaque([])]).owned).toBe(false);
		expect(seq([sheet, opaque([])]).owned).toBe(false);
		// Tracker resets after an opaque surface, like the production guard.
		const tracker = new PlanarOwnershipTracker(words);
		for (const e of [sheet, enter, exitOpp]) tracker.observe(e);
		expect(tracker.classification([]).owned).toBe(true);
		tracker.observe(opaque([]));
		tracker.observe(exitOpp);
		expect(tracker.classification([]).owned).toBe(false);
	});

	it('gives each parted wavelength the history before the parting and none of a sibling', () => {
		const words: PlanarOwnedWord[] = [{ sheetPath: 'pane', solidPath: 'block' }];
		const glass = (side: 'front' | 'back', event: 'transmission' | 'reflection', insideAfter: boolean): PlanarWalkDiagnosticEvent => ({
			kind: 'dielectric', path: 'block', side, event, delta: true, insideAfter, normal: [side === 'front' ? 1 : -1, 0, 0],
		});
		const floor: PlanarWalkDiagnosticEvent = { kind: 'opaque', path: 'floor', insidePaths: [], deposited: true };
		const tracker = new PlanarOwnershipTracker(words);
		const history = new PlanarBranchHistory();
		const owned: boolean[] = [];
		const lengths: number[] = [];
		const walk = (...events: PlanarWalkDiagnosticEvent[]) => {
			for (const event of events) {
				if (event.kind === 'opaque') owned.push(tracker.classification(event.insidePaths).owned);
				tracker.observe(event);
				history.observe(event);
				if (event.kind === 'opaque') lengths.push(history.current().length);
			}
		};
		walk({ kind: 'sheet', path: 'pane', outcome: 'transmit', eligible: true }, { kind: 'part' });
		// The first sibling lands and goes on; it must not end the ownership of the others.
		walk({ kind: 'resume', branch: 0 }, glass('front', 'transmission', true), glass('back', 'transmission', false), floor, floor);
		walk({ kind: 'resume', branch: 1 }, glass('front', 'transmission', true), glass('back', 'reflection', true), glass('back', 'reflection', true), glass('back', 'transmission', false), floor);
		walk({ kind: 'resume', branch: 2 }, glass('front', 'reflection', false), floor);
		expect(owned).toEqual([true, false, false, true]);
		expect(lengths).toEqual([4, 5, 6, 3]);
	});

	it.each(['rgb-control', 'spectral-first'] as const)('keeps guarded recipe/draw identity matched and suppresses exactly the exact-owned deposits per root in %s', async (mode) => {
		const scene = await buildEastCohortScene({ blockRoughness: 0.03, paneRoughness: 0.04 });
		try {
			const rig = buildEastRig(scene.scene, mode);
			const base = rig.makeContext('cp3c2-unit', 8, 512, false);
			const guarded = rig.makeContext('cp3c2-unit', 8, 512, true);
			expect(guarded.recipe.samplingRecipeKey).toBe(base.recipe.samplingRecipeKey);
			expect(guarded.recipe.physicalRecipeKey).toBe(base.recipe.physicalRecipeKey);
			expect(guarded.ctx.plan.planKey).toBe(base.ctx.plan.planKey);
			const words = rig.ownedPlanarWords as PlanarOwnedWord[];
			expect(words.length).toBeGreaterThan(0);
			let owned = 0;
			let complement = 0;
			for (let r = 0; r < 8; r++) {
				const rep = `r${r}`;
				const bb = validateForwardProducerBinding(base.ctx, rep, 0, 512);
				const gb = validateForwardProducerBinding(guarded.ctx, rep, 0, 512);
				expect(bb.ok && gb.ok).toBe(true);
				for (let o = 0; o < 512; o++) {
					const tracker = new PlanarOwnershipTracker(words);
					tracker.reset();
					const observed: { owned: boolean; path: string }[] = [];
					const baseRes = traceForwardRoot(base.ctx, rep, o, bb, undefined, (event) => {
						if (event.kind !== 'opaque') {
							tracker.observe(event);
							return;
						}
						const classification = tracker.classification(event.insidePaths);
						if (event.deposited) observed.push({ owned: classification.owned, path: event.path });
						tracker.observe(event);
					});
					const guardRes = traceForwardRoot(guarded.ctx, rep, o, gb);
					const guardSinks = guardRes.rawHistory.sink.filter((s) => s.payload.kind !== 'no-deposit');
					const baseSinks = baseRes.rawHistory.sink.filter((s) => s.payload.kind !== 'no-deposit');
					expect(baseSinks.length).toBe(observed.length);
					const expected = observed.filter((x) => !x.owned);
					expect(guardSinks.length).toBe(expected.length);
					owned += observed.length - expected.length;
					complement += expected.length;
					const expectedPaths = expected.map((x) => x.path).sort();
					const guardPaths = guardSinks
						.map((s) => (s.address as { occurrencePath?: string } | undefined)?.occurrencePath ?? '')
						.sort();
					expect(guardPaths).toEqual(expectedPaths);
				}
			}
			expect(owned).toBeGreaterThan(0);
			expect(complement).toBeGreaterThan(0);
		} finally {
			scene.dispose();
		}
	});
});
