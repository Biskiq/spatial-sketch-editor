/**
 * ML8 (§6.4, §6.5, J13): `Reveal interior` and the cut it arms.
 *
 * - The offer is a footprint fact: a Level above that overlaps the working
 *   Level's footprint covers its interior; one that stands beside it does not,
 *   however many Levels exist.
 * - The Plan cut clamps below the next storey's slab undersides, and the cut
 *   `Reveal interior` arms is that same Plan cut, never the floor.
 * - An image hangs on the Wall whose side face its back lies on, so carry moves
 *   it with that Wall's Level.
 */
import { describe, expect, it } from 'vitest';
import { compileLayoutDocumentFreshly } from '@portfolio/layout-core/geometry';
import { planAddFloorAbove } from '@portfolio/layout-core/level';
import type { LayoutDocument } from '@portfolio/layout-core/wall';
import type { SceneEntity } from '@portfolio/project-model/scene';

import {
	levelInteriorCovered,
	nextStoreySlabUndersides,
} from '$lib/authoring/stage/stage-reveal-interior';
import { stagePlanCut } from '$lib/authoring/stage/stage-plan-cut';
import { createHorizonPlanCut, slabUndersides } from '$lib/authoring/stage/facade/horizon-cut';
import { createPlanView } from '$lib/authoring/stage/facade/plan-view';
import type { StageHorizonLevel } from '$lib/authoring/stage/stage-height-sheet';
import { artworkHostWallId } from '$lib/authoring/movement-carry-host';
import {
	stackStoreys,
	storey,
} from '../../../../../../packages/layout-core/tests/__fixtures__/physical-surface-layout';
import { captureFor } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

/** Ground (0 m, 3 m walls) with `Add a floor above`: Gallery at 3.25 on a 0.25 m slab. */
function stacked() {
	const ground = storey('ground', 0, 3);
	const raised = planAddFloorAbove(
		ground,
		compileLayoutDocumentFreshly(ground).geometry,
		{ roomId: ground.rooms[0]!.id },
		captureFor('ml8-reveal-floor'),
	);
	if (raised.kind !== 'planned') throw new Error(raised.message);
	return {
		document: raised.document,
		geometry: compileLayoutDocumentFreshly(raised.document).geometry,
		galleryId: raised.levelId,
	};
}

/** A second storey 20 m east of Ground: higher, but over open ground. */
function besideEachOther() {
	const ground = storey('ground', 0, 3);
	const annex = storey('annex', 4, 3);
	const shifted: LayoutDocument = {
		...annex,
		junctions: annex.junctions.map((junction) => ({
			...junction,
			point: [junction.point[0] + 20, junction.point[1]] as [number, number],
		})),
	};
	const document = stackStoreys(ground, shifted);
	return { document, geometry: compileLayoutDocumentFreshly(document).geometry };
}

const datums = (document: LayoutDocument) =>
	document.levels.map((level) => ({ id: level.id, elevationMeters: level.elevation }));

const horizonLevels = (document: LayoutDocument): StageHorizonLevel[] => {
	const sorted = [...document.levels].sort((a, b) => a.elevation - b.elevation);
	return sorted.map((level, index) => ({
		id: level.id,
		name: level.name,
		elevationMeters: level.elevation,
		nextElevationMeters: sorted[index + 1]?.elevation ?? null,
	}));
};

describe('ML8 · Reveal interior is offered on a footprint overlap', () => {
	it('offers Ground under a Gallery that covers it, and never the top Level', () => {
		const { document, geometry, galleryId } = stacked();
		const levels = datums(document);
		expect(levelInteriorCovered({ geometry, levels, levelId: 'ground' })).toBe(true);
		expect(levelInteriorCovered({ geometry, levels, levelId: galleryId })).toBe(false);
	});

	it('does not offer it when the only higher Level stands beside the working Level', () => {
		const { document, geometry } = besideEachOther();
		expect(document.levels).toHaveLength(2);
		expect(levelInteriorCovered({ geometry, levels: datums(document), levelId: 'ground' })).toBe(
			false,
		);
	});

	it('does not offer it for an empty working Level', () => {
		const { document, geometry } = stacked();
		const levels = [...datums(document), { id: 'empty-basement', elevationMeters: -3 }];
		expect(levelInteriorCovered({ geometry, levels, levelId: 'empty-basement' })).toBe(false);
	});
});

describe('ML8 · the Plan cut reads the next storey slab', () => {
	it("finds Gallery's 0.25 m slab underside at 3.00 m from any Ground horizon", () => {
		const { document, geometry } = stacked();
		for (const horizonMeters of [0, 1.2, 2.9]) {
			expect(
				nextStoreySlabUndersides({ geometry, levels: datums(document), horizonMeters }),
			).toEqual([3]);
		}
		// Gallery is the top storey: nothing above it.
		expect(
			nextStoreySlabUndersides({ geometry, levels: datums(document), horizonMeters: 3.25 }),
		).toEqual([]);
	});

	it('clamps the cut 5 cm under the slab, not under the next datum', () => {
		const { document, geometry } = stacked();
		const levels = horizonLevels(document);
		const sheet = { levelId: () => 'ground', height: () => 2 };
		const undersides = slabUndersides(levels, sheet, geometry);
		expect(undersides).toEqual([3]);
		const cut = stagePlanCut({
			levels,
			levelId: 'ground',
			heightMeters: 2,
			nextStoreySlabUndersidesMeters: undersides,
		});
		// 2 + min(1.2, 3.00 − 2 − 0.05) = 2.95; the datum alone would give 3.20.
		expect(cut.cutWorldMeters).toBeCloseTo(2.95, 9);
		const datumOnly = stagePlanCut({ levels, levelId: 'ground', heightMeters: 2 });
		expect(datumOnly.cutWorldMeters).toBeCloseTo(3.2, 9);
	});

	it('cuts at horizon + 1.20 m after navigation, where the Sheet height is 0', () => {
		const { document, geometry } = stacked();
		const levels = horizonLevels(document);
		const cut = stagePlanCut({
			levels,
			levelId: 'ground',
			heightMeters: 0,
			nextStoreySlabUndersidesMeters: slabUndersides(
				levels,
				{ levelId: () => 'ground', height: () => 0 },
				geometry,
			),
		});
		expect(cut.cutWorldMeters).toBeCloseTo(1.2, 9);
	});
});

describe('ML8 · an image hangs on the Wall its back lies on', () => {
	function image(position: [number, number, number], yaw: number): SceneEntity {
		return {
			kind: 'artwork',
			id: 'print',
			name: 'Print',
			position,
			rotation: [0, yaw, 0],
			widthMeters: 0.6,
			source: {
				kind: 'image',
				assetId: '00000000-0000-4000-8000-000000000081',
				pixelWidth: 100,
				pixelHeight: 100,
			},
		} as unknown as SceneEntity;
	}

	it("names the Gallery Wall under an image on its inner face, and nothing when it turns away", () => {
		const { geometry, galleryId } = stacked();
		const south = geometry.walls.find(
			(wall) =>
				wall.floorId === galleryId &&
				wall.samples.every((sample) => Math.abs(sample.point[1]) < 1e-9),
		);
		expect(south).toBeDefined();
		const face = south!.thickness / 2 + 0.01;
		expect(artworkHostWallId(geometry, image([6, 4.75, face], 0))).toBe(south!.wallId);
		// Facing into the Wall, or hanging well off it, it hangs on nothing.
		expect(artworkHostWallId(geometry, image([6, 4.75, face], Math.PI))).toBeNull();
		expect(artworkHostWallId(geometry, image([6, 4.75, 1.5], 0))).toBeNull();
		// The editor's hung contact, not a centreline band: 5 cm off the face is
		// free-standing, and a frame running past the Wall's end hangs on nothing.
		expect(artworkHostWallId(geometry, image([6, 4.75, face + 0.05], 0))).toBeNull();
		expect(artworkHostWallId(geometry, image([0.1, 4.75, face], 0))).toBeNull();
		// At Ground height the Ground Wall below hosts it, not the Gallery's.
		const ground = artworkHostWallId(geometry, image([6, 1.5, face], 0));
		expect(geometry.walls.find((wall) => wall.wallId === ground)?.floorId).toBe('ground');
	});
});

describe('ML8 · Go to level re-slices the Index Plan on the working Level', () => {
	it("evaluates the horizon cut from the sheet's Level, so the Gallery's Walls are included there", () => {
		const { document, geometry, galleryId } = stacked();
		const levels = horizonLevels(document);
		const snapshot = {
			compileGeneration: 'g1',
			domain: {
				geometry,
				datumMeters: 0,
				levels: levels.map((level) => ({ ...level })),
			},
		};
		let working = 'ground';
		const view = createPlanView({ snapshot: () => snapshot as never, target: () => [6, 0, 2] });
		// The facade's own wiring: every horizon move pushes the cut and its datum.
		const cut = createHorizonPlanCut({
			sheet: () =>
				({
					levelId: () => working,
					height: () => 0,
					setLevels: () => undefined,
					subscribeHorizon: () => () => undefined,
				}) as never,
			levels: () => levels,
			geometry: () => geometry,
			setParameters: (parameters) => view.setPlanParameters(parameters),
			rebind: {
				isLive: () => false,
				contributions: { resetMarks: () => undefined },
				rebindAdapters: () => undefined,
				notifyAdaptersChanged: () => undefined,
			},
		});
		const galleryWalls = new Set(
			geometry.walls.filter((wall) => wall.floorId === galleryId).map((wall) => wall.wallId),
		);
		const galleryRows = () => {
			const result = view.plan();
			if (result.kind !== 'evaluated') throw new Error('plan refused');
			return result.plan.membership.filter(
				(row) => row.sourceKind === 'wall' && galleryWalls.has(row.sourceId),
			);
		};
		cut.apply();
		expect(galleryRows().length).toBeGreaterThan(0);
		expect(galleryRows().every((row) => row.reason !== 'included')).toBe(true);
		// Go to level: the sheet's Level changes, the cut stays 1.2 m above it.
		working = galleryId;
		cut.apply();
		expect(galleryRows().every((row) => row.reason === 'included')).toBe(true);
	});
});

describe('ML9 · the 3D reading picks on every Level (§6.6, §6.12)', () => {
	it('keeps Ground Walls in the whole-building Plan while the storey Plan reads the Gallery', () => {
		const { document, geometry, galleryId } = stacked();
		const gallery = document.levels.find((level) => level.id === galleryId)!;
		const snapshot = { compileGeneration: 'g1', domain: { geometry, datumMeters: 0 } };
		const view = createPlanView({ snapshot: () => snapshot as never, target: () => [6, 0, 2] });
		view.setPlanParameters({ datumMeters: gallery.elevation, cutHeightMeters: 1.2 });
		const groundWalls = new Set(
			geometry.walls.filter((wall) => wall.floorId === 'ground').map((wall) => wall.wallId),
		);
		const groundReasons = (vertical?: 'whole') => {
			const result = view.plan(vertical === undefined ? undefined : { vertical });
			if (result.kind !== 'evaluated') throw new Error('plan refused');
			return result.plan.membership
				.filter((row) => row.sourceKind === 'wall' && groundWalls.has(row.sourceId))
				.map((row) => row.reason);
		};
		expect(groundWalls.size).toBeGreaterThan(0);
		// The working storey's Plan (Index, Paper, Plan pick) leaves Ground out…
		expect(groundReasons().every((reason) => reason !== 'included')).toBe(true);
		// …while the 3D candidate set keeps every visible Ground Wall pickable,
		const whole = view.plan({ vertical: 'whole' });
		expect(groundReasons('whole').every((reason) => reason === 'included')).toBe(true);
		// and each reading keeps its own retained result.
		expect(view.plan({ vertical: 'whole' })).toBe(whole);
		const storeyPlan = view.plan();
		expect(view.plan()).toBe(storeyPlan);
		expect(view.plan({ vertical: 'whole' })).toBe(whole);
	});
});
