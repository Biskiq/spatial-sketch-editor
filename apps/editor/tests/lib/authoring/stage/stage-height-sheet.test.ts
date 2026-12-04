// @vitest-environment jsdom
/**
 * ML6a — the Height Sheet's one height fact is the **working horizon**.
 *
 * The Sheet is session view state: it resets on a project replacement, it never
 * writes source, history or Save, and a Level change is ownership rather than a
 * source write. These tests pin the fact, the signed range, the Level/surface
 * merge and detent ownership, the chip's words and the replacement reset; the
 * mounted control proves the rail, the keyboard and the two click routes.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import StageHeightSheet from '$lib/authoring/stage/shell/StageHeightSheet.svelte';
import HeightSheetProbe from '../fixtures/HeightSheetProbe.svelte';
import {
	HEIGHT_TICK_MERGE_TOLERANCE_METERS,
	capturedHorizonRefusal,
	createStageHeightSheet,
	formatHorizonMeters,
	horizonChip,
	levelRemovalNotice,
	levelRemovalNoticeNow,
	horizonDetentAt,
	mergeHorizonTicks,
	rehomeHorizon,
	resolveHorizonNavigation,
	resolveHorizonRelease,
	type StageHeightCause,
	type StageHeightTick,
	type StageHorizonLevel,
	type StageHorizonLevelChange,
	type StageHorizonTick
} from '$lib/authoring/stage/stage-height-sheet';
import { createStageSession } from '$lib/authoring/stage/stage-session';
import type { StageReadSnapshot } from '$lib/authoring/stage/accepted-read';

const FLOOR: StageHorizonLevel = {
	id: 'floor',
	name: 'Floor',
	elevationMeters: 0,
	nextElevationMeters: null
};

const GALLERY: StageHorizonLevel = {
	id: 'gallery',
	name: 'Gallery',
	elevationMeters: 4,
	nextElevationMeters: null
};

describe('the one working-horizon fact', () => {
	it('starts on the floor with no pins and no Level until the source is read', () => {
		const sheet = createStageHeightSheet();
		expect(sheet.height()).toBe(0);
		expect(sheet.levelId()).toBe('');
		expect(sheet.levels()).toEqual([]);
		expect(sheet.pins()).toEqual([]);
		expect(sheet.range()).toEqual({
			minMeters: Number.NEGATIVE_INFINITY,
			maxMeters: Number.POSITIVE_INFINITY
		});
	});

	it('opens on the Level nearest elevation 0, the lower on a tie', () => {
		const basement = { ...FLOOR, id: 'basement', name: 'Basement', elevationMeters: -6 };
		const attic = { ...GALLERY, id: 'attic', name: 'Attic', elevationMeters: 2 };
		expect(createStageHeightSheet({ levels: [basement, attic] }).levelId()).toBe('attic');
		const lowerTie = { ...FLOOR, id: 'lower', name: 'Lower', elevationMeters: -3 };
		const upperTie = { ...GALLERY, id: 'upper', name: 'Upper', elevationMeters: 3 };
		expect(createStageHeightSheet({ levels: [upperTie, lowerTie] }).levelId()).toBe('lower');
		// Production starts empty and installs the catalog later: the first install
		// must open by the same rule, not by being the lowest record.
		const sheet = createStageHeightSheet();
		sheet.setLevels([basement, attic]);
		expect(sheet.levelId()).toBe('attic');
	});

	it('opens a replaced project at the nearest-zero Level, not at the old world height', () => {
		const oldRaised: StageHorizonLevel = {
			id: 'old',
			name: 'Old principal',
			elevationMeters: 4,
			nextElevationMeters: null
		};
		const sheet = createStageHeightSheet({ levels: [oldRaised], defaultHeightMeters: 2.4 });
		sheet.reset();
		sheet.setLevels([FLOOR, GALLERY]);
		expect(sheet.levelId()).toBe('floor');
		expect(sheet.height()).toBe(0);
		// A replacement that keeps the same catalog must open at zero too, rather
		// than rehoming the Level the previous project happened to be working on.
		sheet.setHorizon({ levelId: 'gallery', heightMeters: 0.5 }, 'tick');
		sheet.reset();
		sheet.setLevels([FLOOR, GALLERY]);
		expect(sheet.levelId()).toBe('floor');
		expect(sheet.height()).toBe(0);
	});

	it('installs the Level catalog and derives world elevation from it', () => {
		const sheet = createStageHeightSheet({ levels: [GALLERY, FLOOR] });
		sheet.setLevels([GALLERY, FLOOR]);
		expect(sheet.levels().map((level) => level.name)).toEqual(['Floor', 'Gallery']);
		expect(sheet.levelId()).toBe('floor');
		sheet.set(2.4, 'drag');
		expect(sheet.worldHeightMeters()).toBeCloseTo(2.4, 9);
		sheet.setHorizon({ levelId: 'gallery', heightMeters: 0.4 }, 'tick');
		expect(sheet.height()).toBeCloseTo(0.4, 9);
		expect(sheet.worldHeightMeters()).toBeCloseTo(4.4, 9);
	});

	it('accepts a finite height, ignores a non-finite one and clamps both ends of the signed range', () => {
		const sheet = createStageHeightSheet({ levels: [FLOOR], minHeightMeters: -2, maxHeightMeters: 4 });
		sheet.setLevels([FLOOR]);
		sheet.set(2.4, 'drag');
		expect(sheet.height()).toBe(2.4);
		sheet.set(Number.NaN, 'key');
		expect(sheet.height()).toBe(2.4);
		sheet.set(Number.POSITIVE_INFINITY, 'key');
		expect(sheet.height()).toBe(2.4);
		// A negative horizon is a real working height, not a clamp to the datum.
		sheet.set(-1, 'key');
		expect(sheet.height()).toBe(-1);
		sheet.set(-9, 'tick');
		expect(sheet.height()).toBe(-2);
		sheet.set(9, 'tick');
		expect(sheet.height()).toBe(4);
	});

	it('refuses a horizon on a Level the catalog does not have', () => {
		const sheet = createStageHeightSheet({ levels: [FLOOR] });
		sheet.setLevels([FLOOR]);
		sheet.set(1.1, 'key');
		sheet.setHorizon({ levelId: 'gallery', heightMeters: 0 }, 'tick');
		expect(sheet.levelId()).toBe('floor');
		expect(sheet.height()).toBe(1.1);
	});

	it('keeps the current height when the range changes, then clamps the next action', () => {
		const sheet = createStageHeightSheet({ levels: [FLOOR] });
		sheet.setLevels([FLOOR]);
		sheet.set(3, 'drag');
		sheet.setRange(-5, 1.5);
		expect(sheet.height()).toBe(3);
		expect(sheet.maxHeightMeters()).toBe(1.5);
		sheet.set(4, 'key');
		expect(sheet.height()).toBe(1.5);
	});

	it('notifies height roles only on a real height change and ownership roles on either', () => {
		const sheet = createStageHeightSheet({ levels: [FLOOR, GALLERY] });
		sheet.setLevels([FLOOR, GALLERY]);
		const seen: string[] = [];
		const horizons: string[] = [];
		sheet.subscribe('plan-cut', (height) => seen.push(`cut:${height}`));
		sheet.subscribeHorizon('probe', (horizon) =>
			horizons.push(`${horizon.levelId}@${horizon.heightMeters}/${horizon.worldHeightMeters}`)
		);
		sheet.set(2, 'drag');
		sheet.set(2, 'drag');
		// The same height on another Level is another cut, so ownership notifies
		// even when the height channel has nothing to say.
		sheet.setHorizon({ levelId: 'gallery', heightMeters: 2 }, 'tick');
		expect(seen).toEqual(['cut:2']);
		expect(horizons).toEqual(['floor@2/2', 'gallery@2/6']);
	});

	it('isolates a throwing subscriber and unsubscribes exactly once', () => {
		const sheet = createStageHeightSheet({ levels: [FLOOR] });
		const seen: number[] = [];
		const off = sheet.subscribe('broken', () => {
			throw new Error('consumer failed');
		});
		sheet.subscribe('probe', (height) => seen.push(height));
		sheet.set(1.8, 'key');
		expect(seen).toEqual([1.8]);
		off();
		sheet.set(2.1, 'key');
		expect(seen).toEqual([1.8, 2.1]);
	});

	it('notifies pin subscribers on add, remove and reset, including a same-height reset', () => {
		const sheet = createStageHeightSheet({ levels: [FLOOR] });
		const seen: (readonly number[])[] = [];
		const off = sheet.subscribePins('probe', (pins) => seen.push([...pins]));
		sheet.addPin(0.75);
		sheet.addPin(0.3);
		sheet.removePin(0.75);
		// A reset at the current height still clears pins, so the pin channel must
		// announce it even though the height channel has nothing to say.
		sheet.reset();
		expect(seen).toEqual([[0.75], [0.3, 0.75], [0.3], []]);
		off();
		sheet.addPin(1);
		expect(seen).toHaveLength(4);
	});

	it('keeps pins session-only, finite, sorted, signed and deduped within 5 mm', () => {
		const sheet = createStageHeightSheet({ levels: [FLOOR] });
		sheet.addPin(0.75);
		sheet.addPin(0.3);
		sheet.addPin(0.752);
		sheet.addPin(Number.NaN);
		sheet.addPin(-1);
		expect(sheet.pins()).toEqual([-1, 0.3, 0.75]);
		expect(sheet.height()).toBe(0);
		sheet.removePin(0.751);
		expect(sheet.pins()).toEqual([-1, 0.3]);
	});

	it('clears pins when ownership changes but not when only the height moves', () => {
		const sheet = createStageHeightSheet({ levels: [FLOOR, GALLERY] });
		sheet.setLevels([FLOOR, GALLERY]);
		sheet.addPin(0.75);
		sheet.set(1, 'key');
		expect(sheet.pins()).toEqual([0.75]);
		sheet.setHorizon({ levelId: 'gallery', heightMeters: 0 }, 'tick');
		expect(sheet.pins()).toEqual([]);
	});

	it('resets to the default height and clears pins while keeping subscribers', () => {
		const sheet = createStageHeightSheet({ levels: [FLOOR] });
		sheet.setLevels([FLOOR]);
		const seen: number[] = [];
		sheet.subscribe('probe', (height) => seen.push(height));
		sheet.set(2.6, 'drag');
		sheet.addPin(0.75);
		sheet.reset();
		expect(sheet.height()).toBe(0);
		expect(sheet.pins()).toEqual([]);
		expect(seen).toEqual([2.6, 0]);
	});

	it('resets only on replace(), never on session creation or a content install', () => {
		const session = createStageSession({ sessionEpoch: 'session-height' });
		const sheet = session.heightSheet();
		sheet.set(2.4, 'drag');
		sheet.addPin(0.75);
		const admitted = { sessionEpoch: 'session-height-replacement' } as unknown as StageReadSnapshot;
		session.replace(admitted);
		expect(session.heightSheet()).toBe(sheet);
		expect(sheet.height()).toBe(0);
		expect(sheet.pins()).toEqual([]);
		expect(session.sessionEpoch).toBe('session-height-replacement');
	});
});

describe('rehome across a Level catalog change', () => {
	it('keeps the same Level and recomputes height from its new datum', () => {
		expect(
			rehomeHorizon([{ ...FLOOR, elevationMeters: 1 }, GALLERY], {
				id: 'floor',
				worldHeightMeters: 2.4
			})
		).toEqual({ levelId: 'floor', heightMeters: 1.4 });
	});

	it('rehomes a removed working Level to the highest remaining Level at or below it', () => {
		const ground = { ...FLOOR, nextElevationMeters: 8 };
		const terrace = { ...GALLERY, id: 'terrace', name: 'Terrace', elevationMeters: 8 };
		// World 6.5 is nearer Terrace at 8, but Ground at 0 is the highest datum
		// the horizon still stands at or above. Ownership never jumps upward.
		expect(rehomeHorizon([ground, terrace], { id: 'gallery', worldHeightMeters: 6.5 })).toEqual({
			levelId: 'floor',
			heightMeters: 6.5
		});
		expect(rehomeHorizon([ground, terrace], { id: 'gallery', worldHeightMeters: -1 })).toEqual({
			levelId: 'floor',
			heightMeters: -1
		});
	});

	it('a removed Level with a nonzero horizon preserves the world elevation, not the local height', () => {
		expect(rehomeHorizon([FLOOR], { id: 'gallery', worldHeightMeters: 6.4 })).toEqual({
			levelId: 'floor',
			heightMeters: 6.4
		});
	});

	it('reports the removal so the host can say which Level took over', () => {
		const sheet = createStageHeightSheet({ levels: [GALLERY] });
		sheet.setLevels([GALLERY]);
		sheet.set(1, 'key');
		const changes: StageHorizonLevelChange[] = [];
		const unsubscribe = sheet.subscribeLevelRemoval('test-removal', (change) =>
			changes.push(change)
		);
		const change = sheet.setLevels([FLOOR]);
		expect(change).toEqual({
			removedLevelId: 'gallery',
			removedLevelName: 'Gallery',
			levelId: 'floor',
			levelName: 'Floor',
			heightMeters: 5
		});
		expect(changes).toEqual([change]);
		expect(levelRemovalNotice(change!)).toBe(
			'Gallery was removed. Working on Floor at +5.00 m.'
		);
		unsubscribe();
		sheet.setLevels([GALLERY]);
		sheet.setLevels([FLOOR]);
		expect(changes).toHaveLength(1);
	});
});

describe('owner-declared ticks merge into the working horizon', () => {
	const tick = (
		kind: StageHeightTick['kind'],
		heightMeters: number,
		label: string,
		extra: Partial<StageHeightTick> = {}
	): StageHeightTick => ({ kind, heightMeters, label, ...extra });

	const labels = (ticks: readonly StageHorizonTick[]) =>
		ticks.map((entry) => [entry.kind, entry.heightMeters, entry.label]);

	it('sorts by world elevation, keeps one Level tick per Level and merges surfaces within 5 mm', () => {
		const merged = mergeHorizonTicks({
			levels: [FLOOR, GALLERY],
			workingLevelId: 'floor',
			declared: [
				tick('datum', 0, 'Floor'),
				tick('found', 0.753, 'Table top'),
				tick('found', 0.75, 'Terrace A'),
				// Declared on the working Level, this surface lands on Gallery's datum.
				tick('found', 4, 'Shelf')
			]
		});
		expect(labels(merged)).toEqual([
			['level', 0, 'Floor'],
			['surface', 0.75, 'Terrace A'],
			['level', 4, 'Gallery']
		]);
		expect(HEIGHT_TICK_MERGE_TOLERANCE_METERS).toBe(0.005);
		// The mark is Gallery's Level tick, but the surface keeps Floor as its
		// actual owner instead of being re-homed to the datum it happens to meet.
		const gallery = merged[2]!;
		expect(gallery.owners.map((owner) => owner.levelId)).toEqual(['floor', 'gallery']);
		expect(gallery.owners[0]!.heightMeters).toBe(4);
		expect(gallery.owners[0]!.surfaces).toEqual(['Shelf']);
		expect(gallery.owners[1]!.heightMeters).toBe(0);
	});

	it('keeps every distinct owner on a merged surface and the double-mark owner count', () => {
		const groundBounds = { min: [1, 2, 1] as [number, number, number], max: [3, 2.4, 3] as [number, number, number] };
		const galleryBounds = { min: [5, 2, 5] as [number, number, number], max: [7, 2, 7] as [number, number, number] };
		const merged = mergeHorizonTicks({
			levels: [FLOOR, GALLERY],
			workingLevelId: 'floor',
			declared: [
				tick('found', 2.4, 'Ground shelf', { bounds: groundBounds }),
				// Gallery's own frame: 2.4 world is 1.6 m below its datum.
				tick('found', -1.6, 'Gallery table', { levelId: 'gallery', bounds: galleryBounds })
			]
		});
		const mergedTick = merged.find((entry) => entry.kind === 'surface')!;
		expect(mergedTick.heightMeters).toBeCloseTo(2.4, 9);
		expect(mergedTick.worldElevationMeters).toBeCloseTo(2.4, 9);
						expect(
			mergedTick.owners.map((owner) => [owner.levelId, owner.heightMeters, owner.surfaces])
		).toEqual([
			['floor', 2.4, ['Ground shelf']],
			['gallery', -1.6, ['Gallery table']]
		]);
		expect(mergedTick.owners.map((owner) => owner.bounds)).toEqual([
			groundBounds,
			galleryBounds
		]);
		expect(mergedTick.bounds).toEqual({
			min: [1, 2, 1],
			max: [7, 2.4, 7]
		});
		// The chosen owner keeps its own bounds; the other Level never widens it.
		const navigation = resolveHorizonNavigation({ tick: mergedTick, workingLevelId: 'gallery' });
		expect(navigation).toEqual({
			kind: 'navigate',
			levelId: 'gallery',
			heightMeters: -1.6,
			bounds: galleryBounds
		});
	});

	it('never merges two Level ticks, even when their datums are within the surface tolerance', () => {
		const nearlyCoincident = { ...GALLERY, id: 'gallery', elevationMeters: 0.003 };
		const merged = mergeHorizonTicks({
			levels: [FLOOR, nearlyCoincident],
			workingLevelId: 'floor',
			declared: []
		});
		expect(merged.map((entry) => [entry.kind, entry.label])).toEqual([
			['level', 'Floor'],
			['level', 'Gallery']
		]);
	});

	it('never chains a group past its anchor and is deterministic for a shuffled input', () => {
		const input = [
			tick('found', 0.009, 'Anchored farther'),
			tick('found', 0, 'Base'),
			tick('found', 0.004, 'Near base')
		];
		const shuffled = [input[1]!, input[2]!, input[0]!];
		expect(mergeHorizonTicks({ levels: [FLOOR], workingLevelId: 'floor', declared: input })).toEqual(
			mergeHorizonTicks({ levels: [FLOOR], workingLevelId: 'floor', declared: shuffled })
		);
		expect(
			mergeHorizonTicks({ levels: [FLOOR], workingLevelId: 'floor', declared: input })
		).toHaveLength(2);
	});

	it('drops non-finite and unlabelled ticks, keeps negative surfaces and never filters furniture silently into the rail', () => {
		const merged = mergeHorizonTicks({
			levels: [FLOOR],
			workingLevelId: 'floor',
			declared: [
				tick('found', Number.NaN, 'Broken'),
				tick('found', 1, ''),
				tick('found', -0.4, 'Roof underside'),
				tick('found', 0.72, 'Table', { role: 'object' })
			]
		});
		expect(labels(merged)).toEqual([
			['surface', -0.4, 'Roof underside'],
			['level', 0, 'Floor']
		]);
	});

	it('lets a Level datum win its group and folds the surface into its owners', () => {
		const merged = mergeHorizonTicks({
			levels: [FLOOR],
			workingLevelId: 'floor',
			declared: [tick('found', 0.001, 'Plinth')]
		});
		expect(merged).toHaveLength(1);
		expect(merged[0]!.kind).toBe('level');
		expect(merged[0]!.label).toBe('Floor');
		// The folded surface stays named on the Level owner, so the tooltip and menu
		// can list it even though the tick behaves as the Level.
		expect(merged[0]!.owners[0]!.surfaces).toEqual(['Plinth']);
	});
});

describe('the detent, the release, the click and the chip', () => {
	const mergedTicks = (): readonly StageHorizonTick[] =>
		mergeHorizonTicks({
			levels: [FLOOR, GALLERY],
			workingLevelId: 'floor',
			declared: [
				{ kind: 'found', heightMeters: 0.75, label: 'Table' },
				{ kind: 'found', heightMeters: 4, label: 'Gallery shelf', levelId: 'gallery' }
			]
		});

	it('takes the nearest detent within tolerance and prefers a Level tick on a tie', () => {
		const ticks = mergedTicks();
		const atLevel = horizonDetentAt({
			ticks,
			heightMeters: 0.02,
			toleranceMeters: 0.05,
			workingLevelId: 'floor'
		});
		expect(atLevel?.kind).toBe('level');
		expect(atLevel?.levelId).toBe('floor');
		const atSurface = horizonDetentAt({
			ticks,
			heightMeters: 0.76,
			toleranceMeters: 0.05,
			workingLevelId: 'floor'
		});
		expect(atSurface?.label).toBe('Table');
		expect(
			horizonDetentAt({
				ticks,
				heightMeters: 3.4,
				toleranceMeters: 0.1,
				workingLevelId: 'floor'
			})
		).toBeNull();
	});

	it('releasing on a Level tick moves ownership; releasing on a surface tick never does', () => {
		const ticks = mergedTicks();
		const gallery = ticks.find((entry) => entry.kind === 'level' && entry.levelId === 'gallery')!;
		expect(resolveHorizonRelease({ tick: gallery, workingLevelId: 'floor', heightMeters: 4 })).toEqual(
			{ levelId: 'gallery', heightMeters: 0 }
		);
		const gallerySurface = ticks.find((entry) => entry.kind === 'surface' && entry.heightMeters > 3)!;
		expect(
			resolveHorizonRelease({ tick: gallerySurface, workingLevelId: 'floor', heightMeters: 8 })
		).toEqual({ levelId: 'floor', heightMeters: 8 });
		expect(resolveHorizonRelease({ tick: null, workingLevelId: 'floor', heightMeters: 2.4 })).toEqual({
			levelId: 'floor',
			heightMeters: 2.4
		});
	});

	it('clicking a surface adopts its owner, and a merged tick the working Level owns keeps it', () => {
		const ticks = mergedTicks();
		const gallerySurface = ticks.find((entry) => entry.kind === 'surface' && entry.heightMeters > 3)!;
		expect(resolveHorizonNavigation({ tick: gallerySurface, workingLevelId: 'floor' })).toEqual({
			kind: 'navigate',
			levelId: 'gallery',
			heightMeters: 4
		});
		const levelTick = ticks.find((entry) => entry.kind === 'level' && entry.levelId === 'gallery')!;
		expect(resolveHorizonNavigation({ tick: levelTick, workingLevelId: 'floor' })).toEqual({
			kind: 'navigate',
			levelId: 'gallery',
			heightMeters: 0
		});
		expect(
			resolveHorizonNavigation({ tick: gallerySurface, workingLevelId: 'gallery' })
		).toEqual({ kind: 'navigate', levelId: 'gallery', heightMeters: 4 });
	});

	it('asks which owner when a merged surface belongs to neither the working Level nor only one', () => {
		const ticks = mergeHorizonTicks({
			levels: [FLOOR, GALLERY, { ...FLOOR, id: 'terrace', name: 'Terrace', elevationMeters: 8 }],
			workingLevelId: 'floor',
			declared: [
				{ kind: 'found', heightMeters: 2.4, label: 'Shelf', levelId: 'gallery' },
				// Terrace's own frame: 6.402 world is 1.598 m below its datum.
				{ kind: 'found', heightMeters: -1.598, label: 'Ledge', levelId: 'terrace' }
			]
		});
		const surface = ticks.find((entry) => entry.kind === 'surface')!;
		const navigation = resolveHorizonNavigation({ tick: surface, workingLevelId: 'floor' });
		expect(navigation.kind).toBe('choose-owner');
		if (navigation.kind === 'choose-owner') {
			expect(navigation.owners.map((owner) => owner.levelId)).toEqual(['gallery', 'terrace']);
		}
	});

	it('reads the handle with the Level, the signed height and the world elevation', () => {
		const chip = horizonChip({ levels: [FLOOR, GALLERY], levelId: 'floor', heightMeters: 2.4 });
		expect(chip.primary).toBe('Floor · +2.40 m');
		expect(chip.detail).toBe('+2.40 m world');
		expect(chip.text).toBe('Floor · +2.40 m');
		const atGallery = horizonChip({ levels: [FLOOR, GALLERY], levelId: 'gallery', heightMeters: 0 });
		expect(atGallery.primary).toBe('Gallery · 0.00 m');
		expect(atGallery.detail).toBe('+4.00 m world');
		const below = horizonChip({ levels: [FLOOR, GALLERY], levelId: 'floor', heightMeters: -0.8 });
		expect(below.primary).toBe('Floor · −0.80 m');
		// Below the whole hierarchy, the lowest Level is the name worth carrying.
		expect(below.qualifier).toBe('below Floor');
		expect(formatHorizonMeters(2.4)).toBe('+2.40 m');
		expect(formatHorizonMeters(-0.8)).toBe('−0.80 m');
		expect(formatHorizonMeters(0)).toBe('0.00 m');
	});

	it('names another Level when the height sits at, above or below it', () => {
		expect(horizonChip({ levels: [FLOOR, GALLERY], levelId: 'floor', heightMeters: 4 }).qualifier).toBe(
			'at Gallery'
		);
		expect(horizonChip({ levels: [FLOOR, GALLERY], levelId: 'floor', heightMeters: 6 }).qualifier).toBe(
			'above Gallery'
		);
		expect(
			horizonChip({ levels: [FLOOR, GALLERY], levelId: 'gallery', heightMeters: 0.5 }).qualifier
		).toBeNull();
	});

	it('refuses a captured Level that no longer exists, in its own words', () => {
		expect(
			capturedHorizonRefusal(
				{ levelId: 'gallery', levelName: 'Gallery', heightMeters: 0 },
				[FLOOR]
			)
		).toBe('Gallery no longer exists');
		expect(
			capturedHorizonRefusal(
				{ levelId: 'floor', levelName: 'Floor', heightMeters: 2 },
				[FLOOR]
			)
		).toBeNull();
	});
});

/**
 * The control on the Stage: a thin line, the chip on focus, drag and touch, the
 * keyboard, and two click routes.
 */
describe('the horizon rail control', () => {
	let cleanup: (() => void) | undefined;
	afterEach(() => {
		cleanup?.();
		cleanup = undefined;
		document.body.replaceChildren();
	});

	const ticksOf = (): StageHorizonTick[] => [
		{
			kind: 'level',
			heightMeters: 0,
			worldElevationMeters: 0,
			label: 'Floor',
			levelId: 'floor',
			owners: [{ levelId: 'floor', name: 'Floor', heightMeters: 0 }]
		},
		{
			kind: 'level',
			heightMeters: 4,
			worldElevationMeters: 4,
			label: 'Gallery',
			levelId: 'gallery',
			owners: [{ levelId: 'gallery', name: 'Gallery', heightMeters: 0 }]
		},
		{
			kind: 'surface',
			heightMeters: 0.75,
			worldElevationMeters: 0.75,
			label: 'Table',
			levelId: 'floor',
			owners: [{ levelId: 'floor', name: 'Floor', heightMeters: 0.75 }]
		}
	];

	function mountSheet(
		props: {
			heightMeters?: number;
			pins?: readonly number[];
			ticks?: readonly StageHorizonTick[];
			levels?: readonly StageHorizonLevel[];
		} = {}
	) {
		const target = document.createElement('div');
		document.body.append(target);
		const calls = {
			horizons: [] as Array<[{ levelId: string; heightMeters: number }, StageHeightCause]>,
			navigations: [] as Array<[{ levelId: string; heightMeters: number }, 'level' | 'surface']>,
			steps: [] as Array<1 | -1>,
			adds: 0
		};
		const component = mount(HeightSheetProbe, {
			target,
			props: {
				heightMeters: props.heightMeters ?? 1.2,
				minMeters: -5,
				maxMeters: 9,
				levelId: 'floor',
				levels: props.levels ?? [FLOOR, GALLERY],
				pins: props.pins ?? [],
				ticks: props.ticks ?? ticksOf(),
				onSetHorizon: (next, cause) => calls.horizons.push([next, cause]),
				onNavigate: (next, kind) => calls.navigations.push([next, kind]),
				onLevelStep: (direction) => calls.steps.push(direction),
				onAddPin: () => {
					calls.adds += 1;
				}
			}
		});
		cleanup = () => void unmount(component);
		return { target, calls };
	}

	const sliderOf = (target: HTMLElement) => target.querySelector<HTMLElement>('[role="slider"]')!;

	it('draws a line with a grip and ticks, and holds the chip back until the value is stated', async () => {
		const { target } = mountSheet();
		expect(target.querySelector('.title')).toBeNull();
		expect(sliderOf(target)).not.toBeNull();
		expect(target.querySelector('.knob')).not.toBeNull();
		expect(target.querySelectorAll('.tick')).toHaveLength(3);
		expect(target.querySelector('.chip')).toBeNull();
		target.querySelector('[data-stage-height-sheet]')!.dispatchEvent(
			new FocusEvent('focusin', { bubbles: true })
		);
		await tick();
		const chip = target.querySelector<HTMLElement>('[data-horizon-chip]');
		expect(chip?.textContent).toContain('Floor · +1.20 m');
		expect(chip?.textContent).toContain('+1.20 m world');
	});

	it('keeps the production wireframe: thin axis, stage marks and a compact grip', () => {
		// The mark set lives in the component's own stylesheet, so the rail and the
		// shell tests read the same declarations.
		const source = readFileSync('src/lib/authoring/stage/shell/StageHeightSheet.css', 'utf8');
		expect(source).toMatch(/\.rail\s*\{[^}]*width:\s*2px;[^}]*background:\s*var\(--stage-height-rail\);/s);
		expect(source).toMatch(
			/\.pin-dot\s*\{[^}]*width:\s*8px;[^}]*height:\s*8px;[^}]*border:\s*1px solid var\(--stage-height-rail\);[^}]*background:\s*var\(--stage-height-cap\);/s
		);
		expect(source).toMatch(
			/\.tick\.level\s*\{[^}]*width:\s*22px;[^}]*height:\s*2\.5px;[^}]*background:\s*var\(--stage-height-cap\);/s
		);
		expect(source).toMatch(/\.knob\s*\{[^}]*width:\s*12px;[^}]*height:\s*12px;/s);
	});

	it('scopes the extracted stylesheet to the Sheet, so it cannot style another rail', () => {
		const source = readFileSync('src/lib/authoring/stage/shell/StageHeightSheet.css', 'utf8');
		// Extraction removed Svelte's scope hash: every selector must name its owner.
		expect(source).not.toMatch(/^\.rail(?:\b|::)/m);
		expect(source).not.toMatch(/^\.owner-menu\b/m);
		expect(source).toMatch(/^\.stage-height-sheet \.rail::before,/m);
		expect(source).toMatch(/^\.stage-height-sheet \.owner-menu button:hover,/m);
	});

	it('places a negative tick below the datum and the datum inside the signed range', () => {
		const ticks: StageHorizonTick[] = [
			{
				kind: 'level',
				heightMeters: 0,
				worldElevationMeters: 0,
				label: 'Floor',
				levelId: 'floor',
				owners: [{ levelId: 'floor', name: 'Floor', heightMeters: 0 }]
			},
			{
				kind: 'surface',
				heightMeters: -0.5,
				worldElevationMeters: -0.5,
				label: 'Roof underside',
				levelId: 'floor',
				owners: [{ levelId: 'floor', name: 'Floor', heightMeters: -0.5 }]
			}
		];
		const { target } = mountSheet({ ticks });
		const [datum, below] = [...target.querySelectorAll<HTMLElement>('.tick')];
		const datumBottom = Number(datum!.style.bottom.replace('%', ''));
		const belowBottom = Number(below!.style.bottom.replace('%', ''));
		expect(datumBottom).toBeGreaterThan(belowBottom);
		// min −5, max 9: the datum sits at (0 + 5) / 14 = 35.7%.
		expect(datumBottom).toBeCloseTo(35.714, 2);
	});

	it('keeps the pin button and exposes no pin removal', async () => {
		const { target, calls } = mountSheet({ pins: [0.4] });
		const slider = sliderOf(target);
		slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
		slider.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
		await tick();
		expect(calls.horizons).toEqual([]);
		expect(target.querySelector('form')).toBeNull();
		expect(target.querySelector('.numeric')).toBeNull();
		const add = target.querySelector<HTMLButtonElement>('button[aria-label^="Pin the horizon"]');
		expect(add).not.toBeNull();
		add!.click();
		await tick();
		expect(calls.adds).toBe(1);
		expect(
			[...target.querySelectorAll('button')].some((button) =>
				button.textContent?.includes('Remove pin')
			)
		).toBe(false);
	});

	it('nudges by 0.05 m and 0.5 m with Shift, and pages Levels instead of jumping ticks', async () => {
		const { target, calls } = mountSheet({ heightMeters: 1.2 });
		const slider = sliderOf(target);
		slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
		await tick();
		expect(calls.horizons.at(-1)).toEqual([{ levelId: 'floor', heightMeters: 1.25 }, 'key']);
		slider.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true })
		);
		await tick();
		// The probe does not echo the new height back as a prop, so this second
		// press steps from the prop it was mounted with: 1.2 + 0.5.
		expect(calls.horizons.at(-1)?.[0].heightMeters).toBeCloseTo(1.7, 9);
		slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true }));
		await tick();
		expect(calls.steps).toEqual([-1]);
		expect(calls.horizons).toHaveLength(2);
	});

	it('moves ownership only on a Level release, and a surface release keeps it', async () => {
		const { target, calls } = mountSheet({ heightMeters: 1.2 });
		const slider = sliderOf(target);
		// `bind:this` lands in the mount flush, not before it.
		await tick();
		// Pin the rail's geometry: 208 px over −5..9, so 1.98 px per 0.07 m.
		Object.defineProperty(slider, 'getBoundingClientRect', {
			value: () => ({ top: 0, bottom: 208, left: 0, right: 40, width: 40, height: 208, x: 0, y: 0 }),
			configurable: true
		});
		const pointer = (type: string, clientY: number) =>
			slider.dispatchEvent(
				new PointerEvent(type, { pointerId: 7, pointerType: 'mouse', clientY, bubbles: true, cancelable: true })
			);
		// The Gallery tick is at 4 m ⇒ y = 208 − ((4 + 5) / 14) * 208 ≈ 74.3.
		pointer('pointerdown', 74);
		pointer('pointerup', 74);
		await tick();
		expect(calls.horizons.at(-1)).toEqual([{ levelId: 'gallery', heightMeters: 0 }, 'tick']);
		// The Table tick at 0.75 m ⇒ y ≈ 122.8: rest, but keep the working Level.
		pointer('pointerdown', 123);
		pointer('pointerup', 123);
		await tick();
		expect(calls.horizons.at(-1)).toEqual([{ levelId: 'floor', heightMeters: 0.75 }, 'tick']);
	});

	it('navigates from a Level tick name and offers the owners of a merged surface', async () => {
		// 1.5 m leaves a label's gap from Floor, so the merged name is the one the
		// rail can show; its owners are 2.5 m and 6.5 m below their own datums.
		const merged: StageHorizonTick = {
			kind: 'surface',
			heightMeters: 1.5,
			worldElevationMeters: 1.5,
			label: 'Shared ledge',
			levelId: 'floor',
			owners: [
				{ levelId: 'gallery', name: 'Gallery', heightMeters: -2.5, surfaces: ['Gallery sill'] },
				{ levelId: 'terrace', name: 'Terrace', heightMeters: -6.5, surfaces: ['Terrace eave'] }
			]
		};
		// The facade never emits two ticks at one height; drop the Table so the
		// merged surface is the one tick the rail can name there.
		const ticks = [...ticksOf().filter((tick) => tick.label !== 'Table'), merged];
		const { target, calls } = mountSheet({ ticks });
		await tick();
		const sheet = target.querySelector<HTMLElement>('[data-stage-height-sheet]')!;
		sheet.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
		await tick();
		const levelLabel = [...target.querySelectorAll<HTMLButtonElement>('.tick-label')].find(
			(label) => label.textContent?.trim() === 'Gallery'
		)!;
		expect(levelLabel).toBeDefined();
		levelLabel.click();
		await tick();
		expect(calls.navigations.at(-1)).toEqual([{ levelId: 'gallery', heightMeters: 0 }, 'level']);
		const mergedLabel = [...target.querySelectorAll<HTMLButtonElement>('.tick-label')].find(
			(label) => label.textContent?.includes('Shared ledge')
		)!;
		expect(mergedLabel.title).toContain('Gallery · Gallery sill');
		expect(mergedLabel.title).toContain('Terrace · Terrace eave');
		mergedLabel.click();
		await tick();
		const menu = target.querySelector('[role="menu"]');
		expect(menu).not.toBeNull();
		const option = [...menu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((button) =>
			button.textContent?.includes('Terrace')
		)!;
		expect(option.textContent).toContain('Terrace · Terrace eave');
		option.click();
		await tick();
		expect(calls.navigations.at(-1)).toEqual([{ levelId: 'terrace', heightMeters: -6.5 }, 'surface']);
		expect(target.querySelector('[role="menu"]')).toBeNull();
	});

	it('jumps to an existing pin on the working Level', async () => {
		const { target, calls } = mountSheet({ pins: [0.4] });
		const pin = target.querySelector<HTMLButtonElement>('button[aria-label^="Jump to pin"]')!;
		pin.click();
		await tick();
		expect(calls.horizons).toEqual([[{ levelId: 'floor', heightMeters: 0.4 }, 'tick']]);
		expect(target.querySelector('.numeric')).toBeNull();
	});
});

/**
 * The Sheet has one white mark set on the stage edge. It does not switch ink for
 * Paper or the overlay's light-ground flag, and its colours are shell-role tokens.
 */
describe('the horizon rail white mark set', () => {
	const SHEET_SOURCE = readFileSync('src/lib/authoring/stage/shell/StageHeightSheet.svelte', 'utf8');
	const ROLES = readFileSync('src/lib/design/presentation-tokens.css', 'utf8');
	const token = (name: string): string => {
		const match = ROLES.match(new RegExp(`--shell-${name}:\\s*(#[0-9a-fA-F]{6});`));
		if (match === null) throw new Error(`no shell token --shell-${name}`);
		return match[1]!;
	};
	/** WCAG 2.x relative luminance of a six-digit hex colour. */
	const luminance = (hex: string): number => {
		const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
		const [r, g, b] = channels.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
		return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
	};
	const contrast = (a: string, b: string): number => {
		const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
		return (hi! + 0.05) / (lo! + 0.05);
	};

	it('has no quiet or light-ground variant to switch', () => {
		expect(SHEET_SOURCE).not.toMatch(/\bquiet\b/);
		expect(SHEET_SOURCE).not.toContain('data-paper');
		expect(SHEET_SOURCE).not.toContain('lightGround');
		expect(SHEET_SOURCE).not.toContain('data-ink');
	});

	it('meets the contrast thresholds on the shell-role pairs the Sheet stands on', () => {
		const forest = token('forest');
		const forestRaised = token('forest-raised');
		const paper = token('paper');
		const gold = token('gold');
		const goldInk = token('gold-ink');
		expect(contrast(forest, paper)).toBeGreaterThanOrEqual(4.5);
		expect(contrast(forestRaised, paper)).toBeGreaterThanOrEqual(4.5);
		expect(contrast(goldInk, paper)).toBeGreaterThanOrEqual(3);
		expect(contrast(forest, gold)).toBeGreaterThanOrEqual(4.5);
		expect(contrast(paper, forestRaised)).toBeGreaterThanOrEqual(4.5);
		expect(contrast(paper, forest)).toBeGreaterThanOrEqual(4.5);
	});

	it('shows the tick names on hover, in forest on the plate, and leaves out a name that would stack', async () => {
		const ticks: StageHorizonTick[] = [
			{
				kind: 'level',
				heightMeters: 0,
				worldElevationMeters: 0,
				label: 'Floor',
				levelId: 'floor',
				owners: [{ levelId: 'floor', name: 'Floor', heightMeters: 0 }]
			},
			{
				kind: 'surface',
				heightMeters: 0.75,
				worldElevationMeters: 0.75,
				label: 'Table',
				levelId: 'floor',
				owners: [{ levelId: 'floor', name: 'Floor', heightMeters: 0.75 }]
			},
			{
				kind: 'surface',
				heightMeters: 0.755,
				worldElevationMeters: 0.755,
				label: 'Stacked',
				levelId: 'floor',
				owners: [{ levelId: 'floor', name: 'Floor', heightMeters: 0.755 }]
			}
		];
		const { target } = mountSheetWithTicks(ticks, 2);
		const labels = () =>
			[...target.querySelectorAll('.tick-label')].map((node) => node.textContent?.trim());
		expect(labels()).toEqual([]);
		target
			.querySelector('[data-stage-height-sheet]')!
			.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
		await tick();
		expect(labels()).toEqual(['Floor', 'Table']);
	});

	it('announces a removed Level politely without adding rail chrome', () => {
		const target = document.createElement('div');
		document.body.append(target);
		const component = mount(HeightSheetProbe, {
			target,
			props: {
				notice: 'Gallery was removed. Working on Floor at +5.00 m.',
				onSetHorizon: () => {}
			}
		});
		const notice = target.querySelector('[role="status"].level-notice');
		expect(notice?.textContent).toBe('Gallery was removed. Working on Floor at +5.00 m.');
		unmount(component);
		target.remove();
	});

	it('reads the elevation the committed datum edit states, not the captured one', () => {
		// The removal notice keeps the past fact and derives the working Level and
		// height from the accepted catalog. A datum edit while the notice is still
		// visible must move its elevation with the Level.
		const levels: StageHorizonLevel[] = [
			{ id: 'floor', name: 'Floor', elevationMeters: 5, nextElevationMeters: 8 },
			{ id: 'gallery', name: 'Gallery', elevationMeters: 8, nextElevationMeters: null }
		];
		const sheet = createStageHeightSheet({ levels });
		sheet.setHorizon({ levelId: 'floor', heightMeters: 5 }, 'tick');
		const noticeNow = () =>
			levelRemovalNoticeNow({
				removedLevelName: 'Gallery',
				levels: sheet.levels(),
				levelId: sheet.levelId(),
				heightMeters: sheet.height()
			});
		expect(noticeNow()).toBe('Gallery was removed. Working on Floor at +5.00 m.');
		// The datum edit carries the horizon with Floor: the world height holds and
		// the committed catalog is what the notice now reads.
		sheet.setLevels([
			{ ...levels[0]!, elevationMeters: 5.25 },
			levels[1]!
		]);
		expect(sheet.height()).toBeCloseTo(4.75, 9);
		expect(noticeNow()).toBe('Gallery was removed. Working on Floor at +4.75 m.');
	});

	it('takes no quiet, Paper or light-ground flag from the route', () => {
		const region = readFileSync('src/lib/authoring/stage/shell/StageViewportRegion.svelte', 'utf8');
		const start = region.indexOf('<StageHeightSheet');
		const end = region.indexOf('/>', start);
		expect(start).toBeGreaterThan(0);
		expect(region.slice(start, end)).not.toMatch(/quiet|lightGround|data-paper/);
	});
});

function mountSheetWithTicks(ticks: readonly StageHorizonTick[], maxMeters = 9) {
	const target = document.createElement('div');
	document.body.append(target);
	const component = mount(HeightSheetProbe, {
		target,
		props: {
			heightMeters: 1.2,
			maxMeters,
			ticks,
			onSetHorizon: () => {}
		}
	});
	return { target, component };
}
