import { expect, it } from 'vitest';
import {
	compileLayoutDocumentFreshly,
	createLayoutDocumentCompileSession,
	type CompiledLayoutGeometry,
} from '@portfolio/layout-core/geometry';
import { validateLayoutDocument } from '@portfolio/layout-core/level';
import { resolveLayoutSurfaceReference } from '@portfolio/layout-core/plan';
import {
	floorSupportSnapshotOf,
	overheadHostFacets,
	overheadSupportSnapshotOf,
	queryFloorSupports,
	queryOverheadSupports,
} from '@portfolio/layout-core/room';
import { box, nestedHall, slab } from './__fixtures__/physical-surface-layout';

function floorAt(geometry: CompiledLayoutGeometry, x: number, z = 3) {
	const query = queryFloorSupports(floorSupportSnapshotOf(geometry), {
		generationId: 'nested',
		x,
		z,
	});
	if (query.kind !== 'candidates') throw new Error(JSON.stringify(query));
	return query.candidates.flatMap(({ witnesses }) => witnesses);
}

function overheadAt(geometry: CompiledLayoutGeometry, x: number) {
	const query = queryOverheadSupports(overheadSupportSnapshotOf(geometry), {
		generationId: 'nested',
		x,
		z: 3,
		aboveElevation: 1,
	});
	if (query.kind !== 'candidates') throw new Error(JSON.stringify(query));
	return query.candidates[0]!.witnesses;
}

it.each([false, true])(
	'gives a booth its own floor and eligible lid (carrier: %s)',
	(withCarrier) => {
		const { doc, boothId, hallId, carrier } = nestedHall();
		const closed = {
			...doc,
			rooms: doc.rooms.map((room) => ({ ...room, overhead: 'closed' as const })),
		};
		const roof = slab('roof', 'floor', 'overhead', 3, box(-0.1, -0.1, 12.1, 8.1));
		const document = { ...closed, regions: withCarrier ? [carrier, roof] : [] };
		expect(validateLayoutDocument(document).success).toBe(true);
		const { geometry, issues } = compileLayoutDocumentFreshly(document);
		expect(issues).toEqual([]);
		for (const [x, roomId] of [
			[3, boothId],
			[8, hallId],
		] as const) {
			const floor = floorAt(geometry, x);
			const lid = overheadAt(geometry, x);
			expect(floor.map(({ source }) => source)).toEqual([{ kind: 'room', roomId }]);
			expect(lid.map(({ source }) => source)).toEqual([{ kind: 'room', roomId }]);
			expect(overheadHostFacets(geometry, lid[0]!)).not.toHaveLength(0);
			expect(resolveLayoutSurfaceReference(geometry, { kind: 'room-floor', roomId }).kind).toBe(
				'resolved',
			);
			expect(floor[0]?.owner?.id).toBe(withCarrier ? carrier.id : undefined);
			expect(lid[0]?.owner?.id).toBe(withCarrier ? roof.id : undefined);
		}
		for (const region of geometry.regions) {
			expect(region.faces.filter(({ surface }) => surface === 'edge')).toHaveLength(4);
		}
	},
);

it('retains stable faces and restores old ownership when the booth moves or disappears', () => {
	const { doc, hall, boothId, hallId, carrier } = nestedHall();
	const baseline = { ...doc, regions: [carrier] };
	const hallJunctions = new Set(hall.junctions.map(({ id }) => id));
	const moved = {
		...baseline,
		junctions: baseline.junctions.map((junction) =>
			hallJunctions.has(junction.id)
				? junction
				: { ...junction, point: [junction.point[0] + 4, junction.point[1]] as [number, number] },
		),
	};
	const removed = { ...hall, regions: [carrier] };
	const session = createLayoutDocumentCompileSession();
	const original = session.compile(baseline);
	const afterMove = session.compile(moved);
	const afterRemove = session.compile(removed);
	expect(floorAt(original.geometry, 3)[0]?.source).toEqual({ kind: 'room', roomId: boothId });
	expect(floorAt(afterMove.geometry, 3)[0]?.source).toEqual({ kind: 'room', roomId: hallId });
	expect(floorAt(afterMove.geometry, 7)[0]?.source).toEqual({ kind: 'room', roomId: boothId });
	expect(floorAt(afterRemove.geometry, 7)[0]?.source).toEqual({ kind: 'room', roomId: hallId });
	const carrierUnderside = (geometry: CompiledLayoutGeometry) =>
		geometry.surfaces?.find(
			({ ref }) =>
				ref.kind === 'region-face' && ref.regionId === carrier.id && ref.face === 'underside',
		);
	expect(carrierUnderside(afterMove.geometry)).toBe(carrierUnderside(original.geometry));
	expect(carrierUnderside(afterRemove.geometry)).toBe(carrierUnderside(original.geometry));
	expect(afterMove.generationId).not.toBe(original.generationId);
	for (const [document, compiled] of [
		[baseline, original],
		[moved, afterMove],
		[removed, afterRemove],
	] as const) {
		const fresh = compileLayoutDocumentFreshly(document);
		expect(compiled.geometry.surfaces).toEqual(fresh.geometry.surfaces);
		expect(compiled.generationId).toBe(fresh.generationId);
	}
});
