/**
 * SP3 · compile and surface stage of a floor-backed Space (plan W7, W8).
 *
 * The Space's floor is its Region's top: it compiles at datum + elevation with
 * no Walls, no lid and no open sides, and claims the whole carrier, so the
 * Region publishes no exposed top and no `room-floor` membrane exists. With a
 * walled Room standing on the slab, the Room owns its outline and the Space
 * keeps the remainder: owned areas never double count.
 */
import { describe, expect, it } from 'vitest';

import {
	carrierMaterialArea,
	compileLayoutDocumentFreshly,
	ownedFloorArea,
	createLayoutDocumentCompileSession,
	type CompiledLayoutGeometry,
} from '@portfolio/layout-core/geometry';
import { validateLayoutDocument } from '@portfolio/layout-core/level';
import { planCreateVoid } from '@portfolio/layout-core/room';
import { captureFor } from './__fixtures__/layout-id-capture';
import type { LayoutDocument, LayoutWallFirstRoom } from '@portfolio/layout-core/wall';
import { box, slab, stackStoreys, storey } from './__fixtures__/physical-surface-layout';

const TERRACE: LayoutWallFirstRoom = {
	id: 'terrace',
	name: 'Terrace',
	boundary: [],
	virtualEdges: [],
	overhead: 'open-to-sky',
	floorRegionId: 'terrace-floor',
};

function area(ring: readonly (readonly [number, number])[]): number {
	let sum = 0;
	for (let i = 0; i < ring.length; i += 1) {
		const [x0, z0] = ring[i]!;
		const [x1, z1] = ring[(i + 1) % ring.length]!;
		sum += x0 * z1 - x1 * z0;
	}
	return Math.abs(sum) / 2;
}

function surfaceArea(geometry: CompiledLayoutGeometry, predicate: (ref: any) => boolean): number {
	return (geometry.surfaces ?? [])
		.filter(({ ref }) => predicate(ref))
		.flatMap(({ pieces }) => pieces)
		.reduce((total, { ring }) => total + area(ring), 0);
}

function compile(document: LayoutDocument) {
	const gate = validateLayoutDocument(document);
	expect(gate.success, JSON.stringify(gate.success ? [] : gate.issues)).toBe(true);
	const { geometry, issues } = compileLayoutDocumentFreshly(document);
	expect(issues).toEqual([]);
	return geometry;
}

describe('SP3 W7 · a terrace compiles at its floor and claims it whole', () => {
	function terrace(datum = 0): LayoutDocument {
		const ground = storey('ground', datum, 3);
		return {
			...ground,
			regions: [slab('terrace-floor', 'ground', 'floor', 0.3, box(14, 0, 20, 4), 0.1)],
			rooms: [...ground.rooms, TERRACE],
		};
	}

	it.each([0, 2.5])('compiles at datum + elevation with no Walls or lid (datum %s)', (datum) => {
		const geometry = compile(terrace(datum));
		const room = geometry.rooms.find(({ roomId }) => roomId === 'terrace')!;
		expect(room).toMatchObject({
			floorRegionId: 'terrace-floor',
			baseOffset: 0.3,
			overhead: 'open-to-sky',
			walls: [],
			openings: [],
			ceilingPolygon: [],
		});
		expect(room.floorElevation).toBeCloseTo(datum + 0.3, 9);
		expect(room.ceilingElevation).toBeCloseTo(datum + 0.3, 9);
		expect(room.openSides).toBeUndefined();
		expect(area(room.floorPolygon)).toBeCloseTo(24, 9);
	});

	it('publishes the whole top as the Space floor and no exposed Region top', () => {
		const geometry = compile(terrace());
		const owned = surfaceArea(
			geometry,
			(ref) => ref.kind === 'room-floor' && ref.roomId === 'terrace',
		);
		expect(owned).toBeCloseTo(24, 6);
		const exposedTop = surfaceArea(
			geometry,
			(ref) => ref.kind === 'region-face' && ref.regionId === 'terrace-floor' && ref.face === 'top',
		);
		expect(exposedTop).toBeCloseTo(0, 6);
		const floors = (geometry.surfaces ?? []).filter(
			({ ref }) => ref.kind === 'room-floor' && ref.roomId === 'terrace',
		);
		for (const floor of floors) expect(floor.owner).toMatchObject({ kind: 'region' });
	});
	it('claims a non-convex footprint whole, with no membrane piece', () => {
		const ground = storey('ground', 0, 3);
		const lShape: [number, number][] = [
			[14, 0],
			[20, 0],
			[20, 1.5],
			[16.25, 1.5],
			[16.25, 4.75],
			[14, 4.75],
		];
		const geometry = compile({
			...ground,
			regions: [slab('terrace-floor', 'ground', 'floor', 0.3, lShape, 0.1)],
			rooms: [...ground.rooms, TERRACE],
		});
		const floors = (geometry.surfaces ?? []).filter(
			({ ref }) => ref.kind === 'room-floor' && ref.roomId === 'terrace',
		);
		expect(floors.every(({ owner }) => owner.kind === 'region')).toBe(true);
		const owned = surfaceArea(
			geometry,
			(ref) => ref.kind === 'room-floor' && ref.roomId === 'terrace',
		);
		expect(owned).toBeCloseTo(area(lShape), 9);
	});
});

describe('SP3 W8 · rooms on a slab: owned areas partition the material', () => {
	it('gives the walled Room its outline and the Space the remainder', () => {
		// A 12×4 walled hall standing on a 16×8 gallery slab at the datum.
		const ground = storey('ground', 0, 3);
		const document: LayoutDocument = {
			...ground,
			regions: [slab('gallery-floor', 'ground', 'floor', 0, box(-2, -2, 14, 6), 0.2)],
			rooms: [
				...ground.rooms,
				{ ...TERRACE, id: 'gallery', name: 'Gallery', floorRegionId: 'gallery-floor' },
			],
		};
		const geometry = compile(document);
		const hallId = ground.rooms[0]!.id;
		const material = 16 * 8;
		const gallery = surfaceArea(
			geometry,
			(ref) => ref.kind === 'room-floor' && ref.roomId === 'gallery',
		);
		const hall = surfaceArea(geometry, (ref) => ref.kind === 'room-floor' && ref.roomId === hallId);
		const hallOutline = area(geometry.rooms.find(({ roomId }) => roomId === hallId)!.floorPolygon);
		expect(hall).toBeCloseTo(hallOutline, 6);
		expect(gallery).toBeCloseTo(material - hallOutline, 6);
		expect(gallery + hall).toBeLessThanOrEqual(material + 1e-6);
		// The Card readers return the same partition (plan §4.4).
		const carrier = geometry.regions.find(({ regionId }) => regionId === 'gallery-floor')!;
		expect(carrierMaterialArea(carrier)).toBeCloseTo(material, 6);
		expect(ownedFloorArea(geometry, 'gallery')).toBeCloseTo(gallery, 9);
		expect(ownedFloorArea(geometry, hallId)).toBeCloseTo(hall, 9);
	});
});

describe('SP3 W3 · a floor-backed Space on an upper Level compiles there', () => {
	it('lifts a balcony to its Level datum plus elevation', () => {
		const doc = stackStoreys(storey('ground', 0, 3), storey('upper', 3.2, 3));
		const document: LayoutDocument = {
			...doc,
			regions: [slab('balcony-floor', 'upper', 'floor', 0.15, box(12, 0, 14, 4), 0.2)],
			rooms: [...doc.rooms, { ...TERRACE, id: 'balcony', floorRegionId: 'balcony-floor' }],
		};
		const geometry = compile(document);
		const balcony = geometry.rooms.find(({ roomId }) => roomId === 'balcony')!;
		expect(balcony.floorElevation).toBeCloseTo(3.35, 9);
	});
});

describe('SP3 §13 · the retained session recompiles a Space when its floor moves', () => {
	it('equals a fresh compile through footprint and elevation edits', () => {
		const ground = storey('ground', 0, 3);
		const base: LayoutDocument = {
			...ground,
			regions: [slab('terrace-floor', 'ground', 'floor', 0.3, box(14, 0, 20, 4), 0.1)],
			rooms: [...ground.rooms, TERRACE],
		};
		const edit = (patch: Partial<LayoutDocument['regions'][number]>): LayoutDocument => ({
			...base,
			regions: base.regions.map((region) => ({ ...region, ...patch })),
		});
		const session = createLayoutDocumentCompileSession();
		for (const document of [
			base,
			edit({ footprint: { kind: 'polygon', points: box(14, 0, 22, 5) } }),
			edit({ elevation: 0.6 }),
			base,
		]) {
			const retained = session.compile(document);
			const fresh = compileLayoutDocumentFreshly(document);
			const terrace = (geometry: CompiledLayoutGeometry) =>
				geometry.rooms.find(({ roomId }) => roomId === 'terrace');
			expect(terrace(retained.geometry)).toEqual(terrace(fresh.geometry));
			expect(retained.geometry.surfaces).toEqual(fresh.geometry.surfaces);
		}
	});
});

describe('SP3 §4.4 · a void cuts the material and the Space floor alike', () => {
	it('subtracts a stair hole from both the Region material and the owned area', () => {
		const doc = stackStoreys(storey('ground', 0, 3, 8), storey('upper', 4, 3, 8));
		const base: LayoutDocument = {
			...doc,
			regions: [slab('mezzanine', 'upper', 'floor', 0, box(14, 0, 20, 8))],
			rooms: [...doc.rooms, { ...TERRACE, id: 'mezz', floorRegionId: 'mezzanine' }],
		};
		const plan = planCreateVoid({
			baseline: base,
			capture: captureFor('sp3stair'),
			intent: {
				levelId: 'upper',
				contour: { center: [17, 4], width: 2, depth: 2 },
				cuts: ['mezzanine'],
				span: { bottom: -0.3, top: 0.05 },
			},
		});
		expect(plan.kind).toBe('success');
		if (plan.kind !== 'success') return;
		const geometry = compile(plan.document);
		const carrier = geometry.regions.find(({ regionId }) => regionId === 'mezzanine')!;
		expect(carrierMaterialArea(carrier)).toBeCloseTo(48 - 4, 6);
		expect(ownedFloorArea(geometry, 'mezz')).toBeCloseTo(48 - 4, 6);
	});
});
