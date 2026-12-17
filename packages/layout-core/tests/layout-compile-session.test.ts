/**
 * Incremental compile-session equality and canonical snapshot sealing.
 *
 * Session output equals a cold compile through entity, datum and membership
 * edits, including cancellation at large coordinates. Sealing freezes generated
 * queries and arrays only for retained geometry, and a non-canonical sampling
 * derivation is never served from the canonical record.
 */
import { describe, expect, it } from 'vitest';
import {
	compileWallFirstLayoutGeometryFresh,
	createLayoutCompileSession,
	indexedCompiledWall,
	sealCompiledLayoutSnapshot,
	withLayoutCompileSession
} from '@portfolio/layout-core/geometry';
import {
	createWallSamplingDerivation,
	planRigidWallMove,
	type LayoutDocumentFields,
	type PrecisionPlan
} from '@portfolio/layout-core/wall';
import { ensureLayoutWorldIndex } from '@portfolio/layout-core/world';
import { buildScaleFixture, SCALE_FIXTURE_SEEDS } from './__fixtures__/layout-scale-fixtures';

function exactCompiled(document: LayoutDocumentFields): string {
	return JSON.stringify(compileWallFirstLayoutGeometryFresh(document).geometry);
}

function issuesOf(document: LayoutDocumentFields): string {
	return JSON.stringify(compileWallFirstLayoutGeometryFresh(document).issues);
}

function clone(document: LayoutDocumentFields): LayoutDocumentFields {
	return JSON.parse(JSON.stringify(document)) as LayoutDocumentFields;
}

function moveJunction(
	document: LayoutDocumentFields,
	junctionId: string,
	point: readonly [number, number]
): LayoutDocumentFields {
	const next = clone(document);
	const junction = next.junctions.find((candidate) => candidate.id === junctionId);
	if (!junction) throw new Error(`no junction ${junctionId}`);
	junction.point = [point[0], point[1]];
	return next;
}

function editWall(
	document: LayoutDocumentFields,
	wallId: string,
	patch: Partial<Pick<LayoutDocumentFields['walls'][number], 'height' | 'thickness'>>
): LayoutDocumentFields {
	const next = clone(document);
	const wall = next.walls.find((candidate) => candidate.id === wallId);
	if (!wall) throw new Error(`no wall ${wallId}`);
	Object.assign(wall, patch);
	return next;
}

function editFloor(
	document: LayoutDocumentFields,
	patch: { elevation?: number; id?: string }
): LayoutDocumentFields {
	const next = clone(document);
	const previousId = next.levels[0]!.id;
	if (patch.elevation !== undefined) next.levels[0]!.elevation = patch.elevation;
	if (patch.id !== undefined) {
		next.levels[0]!.id = patch.id;
		for (const wall of next.walls) if (wall.levelId === previousId) wall.levelId = patch.id;
		for (const region of next.regions) if (region.levelId === previousId) region.levelId = patch.id;
		for (const object of next.objects) if (object.levelId === previousId) object.levelId = patch.id;
	}
	return next;
}

function editOpening(document: LayoutDocumentFields, openingId: string, offset: number) {
	const next = clone(document);
	const opening = next.openings.find((candidate) => candidate.id === openingId);
	if (!opening) throw new Error(`no opening ${openingId}`);
	opening.offset = offset;
	return next;
}

function coldPlan(document: LayoutDocumentFields, wallId: string, delta: number): PrecisionPlan {
	return planRigidWallMove(document, { wallId, delta: [0, delta] });
}

describe('incremental canonical compile session', () => {
	it('equals a cold compile on an untouched document and after a reset', () => {
		const document = buildScaleFixture(SCALE_FIXTURE_SEEDS.small);
		const session = createLayoutCompileSession();
		const first = session.compile(document);
		expect(JSON.stringify(first.geometry)).toBe(exactCompiled(document));
		expect(JSON.stringify(first.issues)).toBe(issuesOf(document));
		expect(session.stats().cold).toBe(true);
		const second = session.compile(document);
		expect(JSON.stringify(second.geometry)).toBe(JSON.stringify(first.geometry));
		expect(session.stats().cold).toBe(false);
		session.reset();
		const reset = session.compile(document);
		expect(session.stats().cold).toBe(true);
		expect(JSON.stringify(reset.geometry)).toBe(exactCompiled(document));
	});

	it('keeps reference identity for unchanged entities in another Room', () => {
		const document = buildScaleFixture(SCALE_FIXTURE_SEEDS.small);
		const session = createLayoutCompileSession();
		const before = session.compile(document).geometry;
		const target = document.junctions[0]!;
		const moved = moveJunction(document, target.id, [
			target.point[0] + 0.25,
			target.point[1] + 0.25
		]);
		const after = session.compile(moved).geometry;
		const farRoom = document.rooms.at(-1)!;
		const farWallIds = new Set(
			document.walls
				.filter((wall) => wall.id.startsWith(`${farRoom.id}:`))
				.map((wall) => wall.id)
		);
		expect(farWallIds.size).toBeGreaterThan(0);
		const afterById = new Map(after.walls.map((wall) => [wall.wallId, wall]));
		for (const wall of before.walls) {
			if (farWallIds.has(wall.wallId)) expect(afterById.get(wall.wallId)).toBe(wall);
		}
		expect(new Map(after.rooms.map((room) => [room.roomId, room])).get(farRoom.id)).toBe(
			before.rooms.at(-1)
		);
		expect(JSON.stringify(after)).toBe(exactCompiled(moved));
	});

	it('equals a cold compile across entity, Opening and document-datum edits', () => {
		const base = buildScaleFixture(SCALE_FIXTURE_SEEDS.small);
		const session = createLayoutCompileSession();
		session.compile(base);
		const junction = base.junctions[3]!;
		const wall = base.walls[2]!;
		const opening = base.openings[0]!;
		const edits: Array<{ name: string; next: LayoutDocumentFields }> = [
			{
				name: 'junction move',
				next: moveJunction(base, junction.id, [junction.point[0] + 0.4, junction.point[1]])
			},
			{ name: 'wall height', next: editWall(base, wall.id, { height: wall.height + 0.5 }) },
			{
				name: 'wall thickness',
				next: editWall(base, wall.id, { thickness: wall.thickness + 0.02 })
			},
			{ name: 'opening offset', next: editOpening(base, opening.id, opening.offset + 0.1) },
			{
				name: 'floor elevation',
				next: editFloor(base, { elevation: base.levels[0]!.elevation + 0.4 })
			},
			{ name: 'floor id', next: editFloor(base, { id: 'floor-renamed' }) },
			{
				name: 'first wall thickness',
				next: editWall(base, base.walls[0]!.id, {
					thickness: base.walls[0]!.thickness + 0.03
				})
			},
			{ name: 'back to base', next: clone(base) }
		];
		for (const edit of edits) {
			const compiled = session.compile(edit.next);
			expect(JSON.stringify(compiled.geometry), edit.name).toBe(exactCompiled(edit.next));
			expect(JSON.stringify(compiled.issues), edit.name).toBe(issuesOf(edit.next));
		}
	}, 60_000);

	it('reports a warm compile for object-only documents', () => {
		const base = buildScaleFixture(SCALE_FIXTURE_SEEDS.small);
		const document: LayoutDocumentFields = {
			...clone(base),
			walls: [],
			junctions: [],
			rooms: [],
			openings: []
		};
		expect(document.objects.length).toBeGreaterThan(0);
		const session = createLayoutCompileSession();
		const first = session.compile(document);
		expect(session.stats().cold).toBe(true);
		const second = session.compile(document);
		expect(session.stats().cold).toBe(false);
		expect(JSON.stringify(second.geometry)).toBe(JSON.stringify(first.geometry));
	});

	it('matches cold success, refusal and accepted output through repeated large-coordinate edits', () => {
		for (const offset of [0, 1e5, 1e8]) {
			let document = buildScaleFixture({
				...SCALE_FIXTURE_SEEDS.small,
				roomCount: 1,
				bezierFraction: 0,
				openingsPerRoom: 0,
				objectsPerRoom: 0
			});
			for (const junction of document.junctions) {
				junction.point = [junction.point[0] + offset, junction.point[1] + offset];
			}
			const target = document.walls[0]!.id;
			const session = createLayoutCompileSession();
			session.compile(document);
			ensureLayoutWorldIndex(document);
			for (let step = 0; step < 128; step += 1) {
				const delta = step % 2 ? -0.003 : 0.003;
				const local = withLayoutCompileSession(session, () =>
					planRigidWallMove(document, { wallId: target, delta: [0, delta] })
				);
				const cold = coldPlan(document, target, delta);
				expect(local.kind).toBe(cold.kind);
				if (local.kind === 'success' && cold.kind === 'success') {
					expect(JSON.stringify(local.document)).toBe(JSON.stringify(cold.document));
					expect(JSON.stringify(local.acceptance!.geometry)).toBe(
						JSON.stringify(compileWallFirstLayoutGeometryFresh(cold.document).geometry)
					);
					document = local.document;
				} else if (local.kind === 'rejected' && cold.kind === 'rejected') {
					expect(local.rejection).toEqual(cold.rejection);
				}
			}
			session.reset();
		}
	}, 60_000);

	it('seals retained geometry and lazy outputs, but never detached geometry', () => {
		const document = buildScaleFixture(SCALE_FIXTURE_SEEDS.small);
		const session = createLayoutCompileSession();
		const geometry = session.compile(document).geometry;
		expect(sealCompiledLayoutSnapshot(geometry)).toBe(true);
		expect(Object.isFrozen(geometry)).toBe(true);
		expect(Object.isFrozen(geometry.queries)).toBe(true);
		expect(Object.isFrozen(geometry.walls)).toBe(true);
		expect(Object.isFrozen(geometry.rooms)).toBe(true);
		expect(Object.isFrozen(geometry.junctions)).toBe(true);
		expect(Object.isFrozen(indexedCompiledWall(geometry, document.walls[4]!.id))).toBe(true);
		for (const records of Object.values(geometry.queries)) {
			expect(Object.isFrozen(records)).toBe(true);
			for (const record of records) expect(Object.isFrozen(record)).toBe(true);
		}

		const detached = JSON.parse(JSON.stringify(geometry));
		expect(sealCompiledLayoutSnapshot(detached)).toBe(false);
		expect(Object.isFrozen(detached)).toBe(false);
	});

	it('does not reuse a sampling wrapper across revisions or seed default sampling from it', () => {
		const document = buildScaleFixture(SCALE_FIXTURE_SEEDS.small);
		const canonical = createWallSamplingDerivation();
		let requests = 0;
		const wrapper = {
			...canonical,
			samples: (...args: Parameters<typeof canonical.samples>) => {
				requests += 1;
				return canonical.samples(...args);
			}
		};
		const session = createLayoutCompileSession();
		const first = session.compile(document, wrapper);
		const before = requests;
		const second = session.compile(document, wrapper);
		expect(requests).toBeGreaterThan(before);
		expect(JSON.stringify(second)).toBe(JSON.stringify(first));
		expect(JSON.stringify(session.compile(document))).toBe(
			JSON.stringify(compileWallFirstLayoutGeometryFresh(document))
		);

		const originalSamples = canonical.samples;
		canonical.samples = (...args) => {
			requests += 1;
			return originalSamples(...args);
		};
		session.compile(document, canonical);
		const modifiedBefore = requests;
		session.compile(document, canonical);
		expect(requests).toBeGreaterThan(modifiedBefore);
	});
});
