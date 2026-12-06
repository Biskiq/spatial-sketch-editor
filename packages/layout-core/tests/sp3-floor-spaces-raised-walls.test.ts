/**
 * SP3 × ML11b · raised Walls on a floor-backed Space's floor.
 *
 * A Terrace floor at +0.30 m carries a floor-backed Space. A closed ring of
 * Walls raised to the floor's top (`baseOffset` 0.30) births an ordinary walled
 * Room by reconciliation: nothing is converted or merged, the Space is carried
 * verbatim at its Room-list index, and the one surface stage partitions the
 * carrier top between them. A void, Remove space and erasing the floor each
 * stay local to the subject they name.
 */
import { describe, expect, it } from 'vitest';

import {
	carrierMaterialArea,
	compileLayoutDocumentFreshly,
	ownedFloorArea,
	type CompiledLayoutGeometry,
} from '@portfolio/layout-core/geometry';
import { validateLayoutDocument } from '@portfolio/layout-core/level';
import { planCreateVoid, planRemoveRegion } from '@portfolio/layout-core/room';
import {
	planRemoveSpace,
	planWallChain,
	type LayoutDocument,
	type LayoutWallFirstRoom,
} from '@portfolio/layout-core/wall';
import { captureFor } from './__fixtures__/layout-id-capture';
import { box, slab, storey } from './__fixtures__/physical-surface-layout';

const ELEVATION = 0.3;
const MATERIAL = 6 * 4;

const TERRACE: LayoutWallFirstRoom = {
	id: 'terrace',
	name: 'Terrace',
	boundary: [],
	virtualEdges: [],
	overhead: 'open-to-sky',
	floorRegionId: 'terrace-floor',
};

function admitted(document: LayoutDocument): CompiledLayoutGeometry {
	const gate = validateLayoutDocument(document);
	expect(gate.success, JSON.stringify(gate.success ? [] : gate.issues)).toBe(true);
	const { geometry, issues } = compileLayoutDocumentFreshly(document);
	expect(issues).toEqual([]);
	return geometry;
}

function owned(geometry: CompiledLayoutGeometry, roomId: string): number {
	const value = ownedFloorArea(geometry, roomId);
	if (value === undefined) throw new Error(`no owned floor for '${roomId}'`);
	return value;
}

function area(ring: readonly (readonly [number, number])[]): number {
	let sum = 0;
	for (let i = 0; i < ring.length; i += 1) {
		const [x0, z0] = ring[i]!;
		const [x1, z1] = ring[(i + 1) % ring.length]!;
		sum += x0 * z1 - x1 * z0;
	}
	return Math.abs(sum) / 2;
}

function exposedTop(geometry: CompiledLayoutGeometry): number {
	return (geometry.surfaces ?? [])
		.filter(
			({ ref }) =>
				ref.kind === 'region-face' && ref.regionId === 'terrace-floor' && ref.face === 'top',
		)
		.flatMap(({ pieces }) => pieces)
		.reduce((total, { ring }) => total + area(ring), 0);
}

/** The Terrace, then a pavilion of raised Walls closed on its floor. */
function pavilionOnTerrace() {
	const ground = storey('ground', 0, 3);
	const baseline: LayoutDocument = {
		...ground,
		regions: [slab('terrace-floor', 'ground', 'floor', ELEVATION, box(14, 0, 20, 4), 0.1)],
		rooms: [TERRACE, ...ground.rooms],
	};
	const plan = planWallChain({
		baseline,
		levelId: 'ground',
		points: box(15, 1, 18, 3),
		height: 2.4,
		close: true,
		baseOffset: ELEVATION,
		capture: captureFor('pavilion'),
	});
	if (plan.kind !== 'success') throw new Error(JSON.stringify(plan));
	const born = plan.document.rooms.filter(
		(room) => !baseline.rooms.some(({ id }) => id === room.id),
	);
	expect(born).toHaveLength(1);
	return { baseline, document: plan.document, pavilionId: born[0]!.id };
}

describe('SP3 × ML11b · raised Walls on a floor-backed Space', () => {
	it('births an ordinary raised Room and carries the Space verbatim at its index', () => {
		const { baseline, document, pavilionId } = pavilionOnTerrace();
		expect(document.rooms[0]).toEqual(TERRACE);
		expect(document.rooms.filter((room) => room.floorRegionId !== undefined)).toEqual([TERRACE]);
		const pavilion = document.rooms.find(({ id }) => id === pavilionId)!;
		expect(pavilion.floorRegionId).toBeUndefined();
		expect(pavilion.boundary.length).toBeGreaterThan(0);
		expect(document.regions).toEqual(baseline.regions);
		const geometry = admitted(document);
		const compiled = geometry.rooms.find(({ roomId }) => roomId === pavilionId)!;
		expect(compiled.baseOffset).toBeCloseTo(ELEVATION, 9);
		expect(compiled.floorElevation).toBeCloseTo(ELEVATION, 9);
		const terrace = geometry.rooms.find(({ roomId }) => roomId === 'terrace')!;
		expect(terrace.floorElevation).toBeCloseTo(ELEVATION, 9);
		expect(terrace.walls).toEqual([]);
	});

	it('partitions the carrier top: the raised Room owns its outline, the Space the rest', () => {
		const { document, pavilionId } = pavilionOnTerrace();
		const geometry = admitted(document);
		const outline = area(geometry.rooms.find(({ roomId }) => roomId === pavilionId)!.floorPolygon);
		const pavilion = owned(geometry, pavilionId);
		const terrace = owned(geometry, 'terrace');
		expect(pavilion).toBeCloseTo(outline, 6);
		expect(terrace).toBeCloseTo(MATERIAL - outline, 6);
		expect(pavilion + terrace).toBeLessThanOrEqual(MATERIAL + 1e-6);
		expect(exposedTop(geometry)).toBeCloseTo(0, 6);
		const carrier = geometry.regions.find(({ regionId }) => regionId === 'terrace-floor')!;
		expect(carrierMaterialArea(carrier)).toBeCloseTo(MATERIAL, 6);
	});

	it('lets a void beside the pavilion cut only the Space’s remainder', () => {
		const { document, pavilionId } = pavilionOnTerrace();
		const before = admitted(document);
		const plan = planCreateVoid({
			baseline: document,
			capture: captureFor('terracehole'),
			intent: {
				levelId: 'ground',
				contour: { center: [19.25, 2], width: 1, depth: 1 },
				cuts: ['terrace-floor'],
				span: { bottom: 0, top: 0.5 },
			},
		});
		expect(plan.kind, JSON.stringify(plan)).toBe('success');
		if (plan.kind !== 'success') return;
		expect(plan.document.rooms).toEqual(document.rooms);
		const geometry = admitted(plan.document);
		expect(owned(geometry, pavilionId)).toBeCloseTo(
			owned(before, pavilionId),
			6,
		);
		expect(owned(geometry, 'terrace')).toBeCloseTo(
			owned(before, 'terrace') - 1,
			6,
		);
	});

	it('Remove space keeps the raised Room and the floor it stands on', () => {
		const { document, pavilionId } = pavilionOnTerrace();
		const before = admitted(document);
		const plan = planRemoveSpace(document, 'terrace', 'ground');
		expect(plan.kind, JSON.stringify(plan)).toBe('success');
		if (plan.kind !== 'success') return;
		expect(plan.retiredRoomIds).toEqual(['terrace']);
		expect(plan.document.regions).toEqual(document.regions);
		expect(plan.document.rooms).toEqual(document.rooms.filter(({ id }) => id !== 'terrace'));
		const geometry = admitted(plan.document);
		const pavilion = owned(geometry, pavilionId);
		expect(pavilion).toBeCloseTo(owned(before, pavilionId), 6);
		// The remainder returns to the carrier as its own exposed top.
		expect(exposedTop(geometry)).toBeCloseTo(MATERIAL - pavilion, 6);
	});

	it('erasing the floor retires the Space and keeps the raised Room record', () => {
		const { document, pavilionId } = pavilionOnTerrace();
		const plan = planRemoveRegion(document, 'terrace-floor');
		expect(plan.kind, JSON.stringify(plan)).toBe('success');
		if (plan.kind !== 'success') return;
		expect(plan.retiredRoomIds).toEqual(['terrace']);
		expect(plan.document.rooms).toEqual(document.rooms.filter(({ id }) => id !== 'terrace'));
		const geometry = admitted(plan.document);
		const pavilion = geometry.rooms.find(({ roomId }) => roomId === pavilionId)!;
		expect(pavilion.floorElevation).toBeCloseTo(ELEVATION, 9);
	});
});
