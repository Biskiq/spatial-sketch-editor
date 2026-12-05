/**
 * T1 ML10 — Voids (E3 / E3b).
 *
 * Every witness here runs through the shipped seams: authored format-14 voids,
 * the void planners, the document gate, `compileLayoutDocumentFreshly`, the
 * document compile session and the Section/floor-support consumers. Nothing
 * constructs a `SurfaceVoid` by hand; the point of the suite is that an authored
 * opening is genuinely absent material everywhere.
 */
import { describe, expect, it } from 'vitest';
import {
	compileLayoutDocumentFreshly,
	createLayoutDocumentCompileSession,
	layoutVoidEdgeIds,
	type CompiledLayoutGeometry,
	type PhysicalSurface,
} from '@portfolio/layout-core/geometry';
import { compileLayoutDocument } from '@portfolio/layout-core/geometry';
import {
	discoverVoidColumn,
	floorSupportSnapshotOf,
	overheadSupportSnapshotOf,
	planCreateVoid,
	planMoveVoid,
	planRemoveVoid,
	planRemoveRegion,
	planRenameVoid,
	planRotateVoid,
	planSetVoidCuts,
	planSetVoidSize,
	planSetVoidSpan,
	queryFloorSupports,
	queryOverheadSupports,
	voidColumnSpanForTargets,
} from '@portfolio/layout-core/room';
import { evaluateLayoutSection } from '@portfolio/layout-core/world';
import { levelContents, planRemoveLevel } from '@portfolio/layout-core/level';
import {
	LAYOUT_VOID_EDGE_IDS,
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	parseWallFirstLayoutDocumentJson,
	serializeWallFirstLayoutDocument,
	validateWallFirstLayoutDocument,
	type LayoutDocument,
	type LayoutRegion,
	type LayoutVoid,
} from '@portfolio/layout-core/wall';
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import { signedArea } from '../src/geometry/surface-stage/clip';
import { box, slab, stackStoreys, storey } from './__fixtures__/physical-surface-layout';
import { captureFor } from './__fixtures__/layout-id-capture';

const GENERATION = { generationId: 'ml10-voids' };

function withSlab(): LayoutDocument {
	const ground = storey('ground', 0, 3, 8);
	const upper = storey('upper', 4, 3, 8);
	return {
		...stackStoreys(ground, upper),
		regions: [slab('slab', 'upper', 'floor', 0, box(0, 0, 12, 8))],
	};
}

function geometryOf(document: LayoutDocument): CompiledLayoutGeometry {
	const { geometry, issues } = compileLayoutDocumentFreshly(document);
	if (issues.length > 0) throw new Error(JSON.stringify(issues));
	return geometry;
}

function authored(
	document: LayoutDocument,
	intent: {
		readonly center: [number, number];
		readonly width: number;
		readonly depth: number;
		readonly rotation?: number;
		readonly cuts?: readonly string[];
		readonly span?: { readonly bottom: number; readonly top: number };
		readonly seed: string;
	},
) {
	const plan = planCreateVoid({
		baseline: document,
		capture: captureFor(intent.seed),
		intent: {
			levelId: 'upper',
			contour: {
				center: intent.center,
				width: intent.width,
				depth: intent.depth,
				rotation: intent.rotation,
			},
			cuts: intent.cuts ?? ['slab'],
			span: intent.span ?? { bottom: -0.3, top: 0.05 },
		},
	});
	if (plan.kind !== 'success') throw new Error(JSON.stringify(plan.rejection));
	return plan;
}

function slabRegion(geometry: CompiledLayoutGeometry): NonNullable<CompiledLayoutGeometry['regions'][number]> {
	return geometry.regions.find(({ regionId }) => regionId === 'slab')!;
}

function materialArea(geometry: CompiledLayoutGeometry): number {
	return slabRegion(geometry).material!.pieces.reduce((total, ring) => total + signedArea(ring), 0);
}

function areaOf(surfaces: readonly PhysicalSurface[]): number {
	return surfaces
		.flatMap(({ pieces }) => pieces)
		.reduce((total, { ring }) => total + signedArea(ring), 0);
}

function pointInside(ring: readonly (readonly [number, number])[], [x, z]: readonly [number, number]): boolean {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const [xi, zi] = ring[i]!;
		const [xj, zj] = ring[j]!;
		if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
	}
	return inside;
}

const HOLE: LayoutVec2 = [6, 4];

describe('ML10 E3 — a void is absent material through every real consumer', () => {
	it('E3 notch: subtracts plan area, emits reveal provenance and leaves no phantom support, overhead or Section coverage', () => {
		const baseline = compileLayoutDocumentFreshly(withSlab()).geometry;
		expect(materialArea(baseline)).toBeCloseTo(96, 9);
		expect(
			queryFloorSupports(floorSupportSnapshotOf(baseline), {
				...GENERATION,
				x: HOLE[0],
				z: HOLE[1],
			}),
		).toMatchObject({ kind: 'candidates' });

		const document = authored(withSlab(), {
			center: HOLE,
			width: 3,
			depth: 2,
			seed: 'ml10-notch',
		}).document;
		expect(validateWallFirstLayoutDocument(document).success).toBe(true);
		const { geometry, issues } = compileLayoutDocumentFreshly(document);
		expect(issues).toEqual([]);
		expect(materialArea(geometry)).toBeCloseTo(90, 9);

		// No render/material/section/picking surface covers the hole. The top and
		// underside faces are the very polygons the renderer and picker consume.
		const top = geometry.surfaces!.filter(
			({ owner, facing }) => owner.id === 'slab' && facing === 'up',
		);
		const underside = geometry.surfaces!.filter(
			({ owner, facing }) => owner.id === 'slab' && facing === 'down',
		);
		expect(areaOf(top)).toBeCloseTo(90, 9);
		expect(areaOf(underside)).toBeCloseTo(90, 9);
		for (const surface of [...top, ...underside]) {
			for (const { ring } of surface.pieces) expect(pointInside(ring, HOLE)).toBe(false);
		}

		// Reveal provenance: the four authored contour edges are the only new
		// physical edges, and each is labelled with its stable logical id.
		const reveal = slabRegion(geometry).faces.filter(
			({ provenance }) => provenance?.kind === 'void',
		);
		expect(reveal).toHaveLength(4);
		expect(new Set(reveal.map(({ provenance }) => provenance?.edge))).toEqual(
			new Set(['front', 'right', 'back', 'left']),
		);
		// The authored contract and the compiled ring agree on order: provenance
		// edge ids are positional against `SurfaceVoid.edgeIds`.
		expect(layoutVoidEdgeIds()).toEqual([...LAYOUT_VOID_EDGE_IDS]);
		// Each reveal quad is horizontal length × vertical extent.
		expect(
						reveal.reduce((total, face) => {
					const bottomStart = face.polygon[0]!;
					const topStart = face.polygon[1]!;
					const topEnd = face.polygon[2]!;
					return (
					total +
					Math.hypot(topEnd[0] - bottomStart[0], topEnd[2] - bottomStart[2]) *
						Math.abs(topStart[1] - bottomStart[1])
				);
			}, 0),
		).toBeCloseTo(2 * (3 + 2) * 0.25, 9);

		// Floor support: at the hole the Gallery slab no longer supports anything,
		// so the only floor left is the ground storey. At a solid point both exist.
		const inHole = queryFloorSupports(floorSupportSnapshotOf(geometry), {
			...GENERATION,
			x: HOLE[0],
			z: HOLE[1],
		});
		expect(inHole).toMatchObject({ kind: 'candidates' });
		if (inHole.kind === 'candidates')
			expect(inHole.candidates.map(({ elevation }) => elevation)).not.toContain(4);
		const solid = queryFloorSupports(floorSupportSnapshotOf(geometry), {
			...GENERATION,
			x: 1,
			z: 1,
		});
		if (solid.kind !== 'candidates') throw new Error(JSON.stringify(solid));
		expect(solid.candidates.map(({ elevation }) => elevation)).toEqual([4, 0]);

		// Overhead support: the cut underside is not a mount host.
		const mount = queryOverheadSupports(overheadSupportSnapshotOf(geometry), {
			...GENERATION,
			x: HOLE[0],
			z: HOLE[1],
			aboveElevation: 1,
		});
		if (mount.kind !== 'candidates') throw new Error(JSON.stringify(mount));
		expect(
			mount.candidates.some(
				({ witnesses }) => witnesses.some(({ source }) => source.kind === 'region' && source.regionId === 'slab'),
			),
		).toBe(false);

		// Section: a cut at the hole crosses no slab material; a cut at a solid
		// station still reports the slab.
		// A one-metre section inside the hole sees no slab; a solid station still
		// reports one cut stream.
		const sectionAt = (x: number) =>
			evaluateLayoutSection(
				geometry,
				{
					origin: [x, 4] as LayoutVec2,
					along: [0, 1] as LayoutVec2,
					normal: [1, 0] as LayoutVec2,
					halfLength: 1,
					depthMeters: 4,
					datumMeters: 0,
					sourceKindFilter: ['region'],
					reveal: [],
				},
				GENERATION,
			);
		const throughHole = sectionAt(HOLE[0]);
		const throughSolid = sectionAt(1);
		if (throughHole.kind !== 'evaluated' || throughSolid.kind !== 'evaluated')
			throw new Error('section did not evaluate');
		const slabCuts = (result: typeof throughHole) =>
			result.section.streams.cut.filter(({ ref }) => ref.sourceId === 'slab');
		expect(slabCuts(throughHole)).toHaveLength(0);
		expect(slabCuts(throughSolid).length).toBeGreaterThan(0);
	});

	it('E3 notch shortens the carrier edge and keeps only in-material reveals', () => {
		const notch = authored(withSlab(), {
			center: [11, 4],
			width: 2,
			depth: 1.1,
			seed: 'ml10-notch-edge',
		}).document;
		const { geometry } = compileLayoutDocumentFreshly(notch);
		// 2 × 1.1 m² are removed from the 12 × 8 slab; the rest of the notch lies
		// outside the carrier and is not material.
		expect(materialArea(geometry)).toBeCloseTo(96 - 2.2, 9);
		const reveal = slabRegion(geometry).faces.filter(({ provenance }) => provenance?.kind === 'void');
		expect(reveal).toHaveLength(3);
		expect(reveal.every(({ provenance }) => provenance?.kind === 'void' && provenance.edge !== 'right')).toBe(
			true,
		);
	});

	it('E3 bridge: a carrier the void does not target stays whole through its span', () => {
		const base = withSlab();
		const bridge = slab('bridge', 'ground', 'floor', 2, box(4, 3.6, 8, 4.4));
		const document = { ...base, regions: [...base.regions, bridge] };
		const authoredDocument = authored(document, {
			center: [6, 4],
			width: 2,
			depth: 2,
			seed: 'ml10-bridge-carrier',
			cuts: ['slab'],
			span: { bottom: -4, top: 0.05 },
		}).document;
		const { geometry } = compileLayoutDocumentFreshly(authoredDocument);
		const bridgeMaterial = geometry.regions.find(({ regionId }) => regionId === 'bridge')!.material!;
		expect(
			bridgeMaterial.pieces.reduce((total, ring) => total + Math.abs(signedArea(ring)), 0),
		).toBeCloseTo(3.2, 9);
		expect(bridgeMaterial.pieces.some((ring) => pointInside(ring, [6, 4]))).toBe(true);
		// The target slab alone loses 4 m²; the bridge keeps its 3.2 m².
		expect(materialArea(geometry)).toBeCloseTo(92, 9);
		const support = queryFloorSupports(floorSupportSnapshotOf(geometry), {
			...GENERATION,
			x: 6,
			z: 4,
		});
		if (support.kind !== 'candidates') throw new Error(JSON.stringify(support));
		expect(support.candidates.map(({ elevation }) => elevation)).toContain(2);
		expect(support.candidates.map(({ elevation }) => elevation)).not.toContain(4);
	});

	it('E3 cross-Level target: one opening cuts the slab and the ceiling below it', () => {
		const base = withSlab();
		const ceiling = slab('ground-ceiling', 'ground', 'overhead', 3.5, box(4, 3, 8, 5));
		const source = { ...base, regions: [...base.regions, ceiling] };
		const authoredDocument = authored(source, {
			center: [6, 4],
			width: 2,
			depth: 2,
			seed: 'ml10-cross-level-target',
			cuts: ['slab', 'ground-ceiling'],
			span: { bottom: -4, top: 0.05 },
		}).document;
		const { geometry } = compileLayoutDocumentFreshly(authoredDocument);
		const ceilingMaterial = geometry.regions.find(
			({ regionId }) => regionId === 'ground-ceiling',
		)!.material!;
		expect(materialArea(geometry)).toBeCloseTo(92, 9);
		expect(
			ceilingMaterial.pieces.reduce((total, ring) => total + Math.abs(signedArea(ring)), 0),
		).toBeCloseTo(4, 9);
		expect(ceilingMaterial.pieces.some((ring) => pointInside(ring, [6, 4]))).toBe(false);
	});

	it('E3 bisection, bridge and exact restoration are all authored operations', () => {
		const baseline = compileLayoutDocumentFreshly(withSlab()).geometry;
		const bridge = authored(withSlab(), {
			center: [5, 4],
			width: 2,
			depth: 2,
			seed: 'ml10-bridge',
		}).document;
		const bridgeGeometry = compileLayoutDocumentFreshly(bridge).geometry;
		// The strip between the hole and the edge still carries material.
		expect(materialArea(bridgeGeometry)).toBeCloseTo(92, 9);
		expect(
			slabRegion(bridgeGeometry).material!.pieces.some((ring) => pointInside(ring, [0.5, 4])),
		).toBe(true);
		expect(
			slabRegion(bridgeGeometry).material!.pieces.some((ring) => pointInside(ring, [5, 4])),
		).toBe(false);

		// Bisection: a void spanning the full depth splits the slab in two.
		const bisected = authored(withSlab(), {
			center: [6, 4],
			width: 3,
			depth: 10,
			seed: 'ml10-bisect',
			cuts: ['slab'],
			span: { bottom: -0.3, top: 0.05 },
		}).document;
		const bisectedGeometry = compileLayoutDocumentFreshly(bisected).geometry;
		expect(materialArea(bisectedGeometry)).toBeCloseTo(72, 9);
		expect(slabRegion(bisectedGeometry).material!.pieces).toHaveLength(2);
		expect(
			slabRegion(bisectedGeometry).material!.pieces.some((ring) => pointInside(ring, [6, 4])),
		).toBe(false);

		// Deletion restores every carrier exactly: canonical bytes, material
		// pieces and the published surface digests all return to the baseline.
		const removed = planRemoveVoid(bisected, bisected.voids[0]!.id);
		if (removed.kind !== 'success') throw new Error(removed.rejection.message);
		expect(serializeWallFirstLayoutDocument(removed.document)).toBe(
			serializeWallFirstLayoutDocument(withSlab()),
		);
		const restored = compileLayoutDocumentFreshly(removed.document).geometry;
		expect(slabRegion(restored).material!.pieces).toEqual(slabRegion(baseline).material!.pieces);
		expect(restored.surfaces!.map(({ digest }) => digest)).toEqual(
			baseline.surfaces!.map(({ digest }) => digest),
		);
	});

	it('E3 overlapping voids remove the union once, independent of authored order', () => {
		const one = authored(withSlab(), { center: [5, 4], width: 3, depth: 2, seed: 'ml10-union-a' });
		const two = authored(one.document, { center: [6, 4], width: 3, depth: 2, seed: 'ml10-union-b' });
		expect(two.document.voids).toHaveLength(2);
		const forward = compileLayoutDocumentFreshly(two.document).geometry;
		const reversed: LayoutDocument = { ...two.document, voids: [...two.document.voids].reverse() };
		const backward = compileLayoutDocumentFreshly(reversed).geometry;
		// Union area: 6 + 6 − 4 = 8, so 88 m² remains. The shared 2 × 2 m
		// rectangle is removed once, not twice.
		expect(materialArea(forward)).toBeCloseTo(88, 9);
		expect(backward.surfaces!.map(({ digest }) => digest)).toEqual(
			forward.surfaces!.map(({ digest }) => digest),
		);
		// No double subtraction and no seam where the voids overlap.
		expect(
			slabRegion(forward).material!.pieces.some((ring) => pointInside(ring, [5.5, 4])),
		).toBe(false);
	});

	it('E3 removing an opening cannot unmask an overlapping carrier', () => {
		const base = withSlab();
		// The two floor carriers overlap exactly where the opening cuts the first,
		// so only the absent material keeps the document admissible.
		base.regions.push(slab('overlap', 'upper', 'floor', 0, box(4, 3, 8, 5)));
		const created = authored(base, {
			center: [6, 4],
			width: 4,
			depth: 2,
			seed: 'ml10-remove-overlap',
		});
		expect(created.document.voids).toHaveLength(1);
		expect(planRemoveVoid(created.document, created.voidId)).toMatchObject({
			kind: 'rejected',
			rejection: { code: 'region_overlap' },
		});
	});

	it('Region and Level removal strip authored targets and drop an opening with none left', () => {
		const base = withSlab();
		base.regions.push(slab('ground-ceiling', 'ground', 'overhead', 3.5, box(4, 3, 8, 5)));
		const created = authored(base, {
			center: [6, 4],
			width: 2,
			depth: 2,
			seed: 'ml10-remove-target',
			cuts: ['slab', 'ground-ceiling'],
			span: { bottom: -4, top: 0.05 },
		}).document;
		const oneLeft = planRemoveRegion(created, 'ground-ceiling');
		if (oneLeft.kind !== 'success') throw new Error(oneLeft.rejection.message);
		expect(oneLeft.document.voids[0]!.cuts).toEqual(['slab']);
		const noneLeft = planRemoveRegion(oneLeft.document, 'slab');
		if (noneLeft.kind !== 'success') throw new Error(noneLeft.rejection.message);
		expect(noneLeft.document.voids).toEqual([]);

		const levelGone = planRemoveLevel(created, 'upper');
		if (levelGone.kind !== 'planned') throw new Error(`${levelGone.code}: ${levelGone.message}`);
		expect(levelGone.document.voids).toEqual([]);
	});

	it('E3 rotated-rectangle evidence keeps the rectangle exact under rotation', () => {
		const rotated = authored(withSlab(), {
			center: [6, 4],
			width: 3,
			depth: 2,
			rotation: Math.PI / 4,
			seed: 'ml10-rotated',
		}).document;
		const { geometry } = compileLayoutDocumentFreshly(rotated);
		expect(materialArea(geometry)).toBeCloseTo(90, 9);
		const reveal = slabRegion(geometry).faces.filter(({ provenance }) => provenance?.kind === 'void');
		expect(reveal).toHaveLength(4);
		const directions = reveal.map(({ polygon }) => {
			const a = polygon[0]!;
			const b = polygon[2]!;
			return Math.atan2(b[2] - a[2], b[0] - a[0]);
		});
		// Four perpendicular reveal edges, none axis-aligned at 45°.
		const quarter = Math.PI / 2;
		for (const direction of directions) {
			const mod = ((direction % quarter) + quarter) % quarter;
			expect(mod).toBeGreaterThan(1e-9);
			expect(Math.abs(mod - quarter / 2)).toBeLessThan(1e-9);
		}
	});

	it('E3b locality: one authored void edit reuses every untouched Room surface', () => {
		const session = createLayoutDocumentCompileSession();
		const baselineDocument = withSlab();
		const baseline = session.compile(baselineDocument);
		expect(baseline.issues).toEqual([]);

		const created = authored(baselineDocument, {
			center: HOLE,
			width: 3,
			depth: 2,
			seed: 'ml10-locality',
		}).document;
		const added = session.compile(created);
		expect(added.issues).toEqual([]);
		expect(added.generationId).not.toBe(baseline.generationId);

		// Ground walls, their floors and lids do not meet the opening at all.
		const untouched = (geometry: CompiledLayoutGeometry) =>
			geometry.surfaces!.filter(
				({ owner }) => owner.kind === 'room' && owner.floorId === 'ground',
			);
		const before = untouched(baseline.geometry);
		const after = untouched(added.geometry);
		expect(after).toHaveLength(before.length);
		expect(after.every((surface, index) => surface === before[index])).toBe(true);

		// Removing it returns the incremental revision to the cold baseline.
		const removed = planRemoveVoid(created, created.voids[0]!.id);
		if (removed.kind !== 'success') throw new Error(removed.rejection.message);
		const restored = session.compile(removed.document);
		expect(restored.generationId).toBe(baseline.generationId);
		expect(compileLayoutDocument(removed.document).generationId).toBe(baseline.generationId);
	});

	it('E3b incremental and fresh compilation agree for create, move, resize, rotate, span and remove', () => {
		const session = createLayoutDocumentCompileSession();
		const baselineDocument = withSlab();
		session.compile(baselineDocument);
		let document = authored(baselineDocument, {
			center: HOLE,
			width: 3,
			depth: 2,
			seed: 'ml10-differential',
		}).document;
		const steps: LayoutDocument[] = [document];
		const move = planMoveVoid(document, document.voids[0]!.id, [1, 0]);
		if (move.kind !== 'success') throw new Error(move.rejection.message);
		steps.push((document = move.document));
		const size = planSetVoidSize(document, document.voids[0]!.id, { width: 2, depth: 3 });
		if (size.kind !== 'success') throw new Error(size.rejection.message);
		steps.push((document = size.document));
		const rotate = planRotateVoid(document, document.voids[0]!.id, 0.4);
		if (rotate.kind !== 'success') throw new Error(rotate.rejection.message);
		steps.push((document = rotate.document));
		const span = planSetVoidSpan(document, document.voids[0]!.id, { bottom: -0.2, top: 0.02 });
		if (span.kind !== 'success') throw new Error(span.rejection.message);
		steps.push((document = span.document));
		const renamed = planRenameVoid(document, document.voids[0]!.id, { name: 'Stair' });
		if (renamed.kind !== 'success') throw new Error(renamed.rejection.message);
		steps.push((document = renamed.document));
		for (const step of steps) {
			const incremental = session.compile(step);
			const fresh = compileLayoutDocumentFreshly(step);
			expect(incremental.issues).toEqual([]);
			expect(incremental.geometry.surfaces!.map(({ digest }) => digest)).toEqual(
				fresh.geometry.surfaces!.map(({ digest }) => digest),
			);
			expect(incremental.generationId).toBe(fresh.generationId);
		}
		const removed = planRemoveVoid(document, document.voids[0]!.id);
		if (removed.kind !== 'success') throw new Error(removed.rejection.message);
		const cold = compileLayoutDocumentFreshly(removed.document);
		expect(session.compile(removed.document).generationId).toBe(cold.generationId);
	});
});

describe('ML10 authored void contract', () => {
	it('counts an authored opening in its Level contents for the delete disclosure', () => {
		const { document } = authored(withSlab(), {
			center: HOLE,
			width: 3,
			depth: 2,
			seed: 'ml10-contents',
		});
		expect(levelContents(document, 'upper')).toMatchObject({ voids: 1 });
		expect(levelContents(document, 'ground')).toMatchObject({ voids: 0 });
	});

	it('round-trips format 14 canonically and preserves stable identity and provenance', () => {
		const created = authored(withSlab(), {
			center: HOLE,
			width: 3,
			depth: 2,
			rotation: 0.25,
			seed: 'ml10-roundtrip',
		});
		const json = serializeWallFirstLayoutDocument(created.document);
		const parsed = parseWallFirstLayoutDocumentJson(json);
		if (!parsed.success) throw new Error(JSON.stringify(parsed.issues));
		expect(parsed.document.voids).toHaveLength(1);
		expect(parsed.document.voids[0]).toMatchObject({
			id: created.voidId,
			levelId: 'upper',
			cuts: ['slab'],
			span: { bottom: -0.3, top: 0.05 },
			contour: { kind: 'rectangle', rotation: 0.25 },
		});
		expect(serializeWallFirstLayoutDocument(parsed.document)).toBe(json);
		expect(json).toContain(`"formatVersion": ${LAYOUT_WALL_FIRST_FORMAT_VERSION}`);
		expect(json).toContain('"voids"');
	});

	it('refuses a removed-carrier opening, a sloped target and every non-canonical shape', () => {
		const consumed = planCreateVoid({
			baseline: withSlab(),
			capture: captureFor('ml10-consumed'),
			intent: {
				levelId: 'upper',
				contour: { center: [6, 4], width: 12, depth: 8 },
				cuts: ['slab'],
				span: { bottom: -0.3, top: 0.05 },
			},
		});
		expect(consumed).toMatchObject({
			kind: 'rejected',
			rejection: { code: 'void_consumes_region', message: 'That opening would remove all of slab' },
		});

		const sloped = withSlab();
		sloped.regions[0] = {
			...sloped.regions[0]!,
			form: { kind: 'shed', rise: 1, azimuth: 0 },
		};
		const skylight = planCreateVoid({
			baseline: sloped,
			capture: captureFor('ml10-sloped'),
			intent: {
				levelId: 'upper',
				contour: { center: [6, 4], width: 3, depth: 2 },
				cuts: ['slab'],
				span: { bottom: -0.3, top: 0.05 },
			},
		});
		expect(skylight).toMatchObject({
			kind: 'rejected',
			rejection: { code: 'void_target_sloped', message: 'Skylights through sloped roofs come later' },
		});

		// The JSON reader enforces the same contract without a planner in front.
		const base = serializeWallFirstLayoutDocument(
			authored(withSlab(), { center: HOLE, width: 3, depth: 2, seed: 'ml10-json' }).document,
		);
		const payload = JSON.parse(base) as { voids: LayoutVoid[] };
		const cases: Array<[string, (voidRecord: LayoutVoid) => void]> = [
			['span', (voidRecord) => (voidRecord.span = { bottom: 0.05, top: 0.05 })],
			['rotation', (voidRecord) => (voidRecord.contour.rotation = -Math.PI)],
			['cuts', (voidRecord) => (voidRecord.cuts = ['slab', 'slab'])],
			['empty-cuts', (voidRecord) => (voidRecord.cuts = [])],
			['width', (voidRecord) => (voidRecord.contour.width = 0)],
		];
		for (const [, mutate] of cases) {
			const copy = JSON.parse(JSON.stringify(payload)) as { voids: LayoutVoid[] };
			mutate(copy.voids[0]!);
			expect(parseWallFirstLayoutDocumentJson(JSON.stringify(copy)).success).toBe(false);
		}
		const slopedJson = JSON.parse(base) as { regions: LayoutRegion[] };
		slopedJson.regions[0]!.form = { kind: 'shed', rise: 1, azimuth: 0 };
		expect(parseWallFirstLayoutDocumentJson(JSON.stringify(slopedJson)).success).toBe(false);
	});

	it('keeps ordinary planner semantics: unknown, no-op, captured identity and removal', () => {
		const document = authored(withSlab(), {
			center: HOLE,
			width: 3,
			depth: 2,
			seed: 'ml10-planner',
		}).document;
		const id = document.voids[0]!.id;
		expect(planMoveVoid(document, id, [0, 0])).toMatchObject({
			kind: 'rejected',
			rejection: { code: 'no_op' },
		});
		expect(planMoveVoid(document, 'missing', [1, 0])).toMatchObject({
			kind: 'rejected',
			rejection: { code: 'unknown_void' },
		});
		expect(planSetVoidCuts(document, id, ['slab'])).toMatchObject({
			kind: 'rejected',
			rejection: { code: 'no_op' },
		});
		expect(planSetVoidCuts(document, id, [])).toMatchObject({
			kind: 'rejected',
			rejection: { code: 'invalid_value' },
		});
		const withCeiling = {
			...document,
			regions: [...document.regions, slab('ground-ceiling', 'ground', 'overhead', 3.5, box(4, 3, 8, 5))],
		};
		const retargeted = planSetVoidCuts(withCeiling, id, ['slab', 'ground-ceiling']);
		if (retargeted.kind !== 'success') throw new Error(retargeted.rejection.message);
		expect(retargeted.document.voids[0]!.cuts).toEqual(['ground-ceiling', 'slab']);
		expect(planRenameVoid(document, id, { name: '  ' })).toMatchObject({
			kind: 'rejected',
			rejection: { code: 'invalid_value' },
		});
		const renamed = planRenameVoid(document, id, { name: 'Stair' });
		if (renamed.kind !== 'success') throw new Error(renamed.rejection.message);
		expect(renamed.document.voids[0]!.name).toBe('Stair');
		// A captured id is never reused by a fresh operation.
		const again = planCreateVoid({
			baseline: document,
			capture: { nonce: 'ml10-planner' },
			intent: {
				levelId: 'upper',
				contour: { center: [1, 1], width: 1, depth: 1 },
				cuts: ['slab'],
				span: { bottom: -0.3, top: 0.05 },
			},
		});
		expect(again).toMatchObject({ kind: 'rejected', rejection: { code: 'captured_id_in_use' } });
	});

	it('discovers a carrier column with an explicit span and never asks for sloped targets', () => {
		const document = withSlab();
		const column = discoverVoidColumn(document, geometryOf(document), {
			levelId: 'upper',
				contour: { kind: 'rectangle', center: HOLE, width: 3, depth: 2, rotation: 0 },
			hostRegionId: 'slab',
		});
		expect(column).not.toBeNull();
		expect(column!.targets.map(({ regionId }) => regionId)).toEqual(['slab']);
		// 0.01 above the slab top (world 4.0) to 0.01 below the nearest
		// obstruction: the generated ground Room ceiling at world 3. The floor at
		// world 0 is still disclosed, but the span must not reach or cut it.
		expect(column!.span.top).toBeCloseTo(0.01, 9);
		expect(column!.span.bottom).toBeCloseTo(-1.01, 9);
		expect(column!.obstructions).toHaveLength(2);
		expect(column!.obstructions.map(({ kind, top }) => ({ kind, top }))).toEqual([
			{ kind: 'room-lid', top: 3 },
			{ kind: 'room-floor', top: 0 },
		]);
		expect(column!.obstructions[0]!.name).toContain('ceiling');

		// The nearest membrane ends the opening: the ground floor remains whole.
		const plan = planCreateVoid({
			baseline: document,
			capture: captureFor('ml10-nearest-obstruction'),
			intent: {
				levelId: 'upper',
				contour: { center: HOLE, width: 3, depth: 2, rotation: 0 },
				cuts: column!.targets.map(({ regionId }) => regionId),
				span: column!.span,
			},
		});
		if (plan.kind !== 'success') throw new Error(JSON.stringify(plan.rejection));
		const compiled = geometryOf(plan.document);
		const groundFloor = compiled.surfaces!.filter(
			({ ref }) => ref.kind === 'room-floor' && ref.roomId === column!.obstructions[1]!.id,
		);
		expect(areaOf(groundFloor)).toBeCloseTo(96, 9);
	});

	it('finds every carrier the rectangle meets, not only the one under its centre', () => {
		const ground = storey('ground', 0, 3, 8);
		const upper = storey('upper', 4, 3, 8);
		const document = {
			...stackStoreys(ground, upper),
			regions: [
				slab('left', 'upper', 'floor', 0, box(0, 0, 5, 8)),
				slab('right', 'upper', 'floor', 0, box(5, 0, 10, 8)),
			],
		};
		const column = discoverVoidColumn(document, geometryOf(document), {
			levelId: 'upper',
			contour: { kind: 'rectangle', center: [5, 4], width: 2, depth: 2, rotation: 0 },
			hostRegionId: 'right',
		});
		expect(column).not.toBeNull();
		expect(column!.targets.map(({ regionId }) => regionId).sort()).toEqual(['left', 'right']);
	});

	it('reports the storey floor that ends the column instead of cutting it', () => {
		const ground = storey('ground', 0, 3, 8);
		// Open the ground Room so no generated lid sits between the host and its
		// floor; the generated floor at the datum is the obstruction in question.
		ground.rooms = ground.rooms.map((room) => ({ ...room, overhead: 'open-to-sky' }));
		const upper = storey('upper', 4, 3, 8);
		const document = {
			...stackStoreys(ground, upper),
			regions: [
				slab('slab', 'upper', 'floor', 0, box(0, 0, 12, 8)),
				slab('ground-floor', 'ground', 'floor', 0, box(0, 0, 12, 8)),
			],
		};
		const column = discoverVoidColumn(document, geometryOf(document), {
			levelId: 'upper',
			contour: { kind: 'rectangle', center: [6, 4], width: 3, depth: 2, rotation: 0 },
			hostRegionId: 'slab',
		});
		expect(column).not.toBeNull();
		expect(column!.targets.map(({ regionId }) => regionId)).toEqual(['slab']);
		expect(column!.obstructions).toHaveLength(1);
		expect(column!.obstructions[0]).toMatchObject({ kind: 'region', id: 'ground-floor', top: 0 });
		// Floor-local to the Upper Level (elevation 4): world +0.01, onto the
		// floor rather than into it.
		expect(column!.span.bottom).toBeCloseTo(-3.99, 9);
	});

	it('qualifies a no-host fallback by the working horizon across stacked Levels', () => {
		const lower = storey('lower', 0, 3, 8);
		const middle = storey('middle', 4, 3, 8);
		const upper = storey('upper', 8, 3, 8);
		const document = {
			...stackStoreys(stackStoreys(lower, middle), upper),
			regions: [
				slab('middle-slab', 'middle', 'floor', 0, box(0, 0, 12, 8)),
				slab('upper-slab', 'upper', 'floor', 0, box(0, 0, 12, 8)),
			],
		};
		const geometry = geometryOf(document);
		const contour = {
			kind: 'rectangle' as const,
			center: [6, 4] as LayoutVec2,
			width: 3,
			depth: 2,
			rotation: 0,
		};
		const onMiddle = discoverVoidColumn(document, geometry, {
			levelId: 'middle',
			contour,
			horizonMeters: 4,
		});
		expect(onMiddle).not.toBeNull();
		expect(onMiddle!.hostRegionId).toBe('middle-slab');
		expect(onMiddle!.targets.map(({ regionId }) => regionId)).toEqual(['middle-slab']);
		// At the ground datum no authored carrier meets the rectangle, so the
		// fallback must refuse rather than reach up to the stacked upper slab.
		expect(
			discoverVoidColumn(document, geometry, {
				levelId: 'lower',
				contour,
				horizonMeters: 0,
			}),
		).toBeNull();
		// An explicit 3D pick can name the upper carrier even though the horizon
		// is lower; the pick is authority, not a silent fallback.
		expect(
			discoverVoidColumn(document, geometry, {
				levelId: 'middle',
				contour,
				horizonMeters: 4,
				hostRegionId: 'upper-slab',
			})?.hostRegionId,
		).toBe('upper-slab');
	});

	it('refuses a no-pick host whose top is above the working horizon', () => {
		const lower = storey('lower', 0, 3, 8);
		const middle = storey('middle', 4, 3, 8);
		const document = {
			...stackStoreys(lower, middle),
			// A Plan cut at the datum cannot silently host on a slab that has not
			// yet reached that datum; a 3D pick is the way to name it.
			regions: [slab('middle-slab', 'middle', 'floor', 0.1, box(0, 0, 12, 8))],
		};
		const geometry = geometryOf(document);
		const compiled = geometry.regions.find(({ regionId }) => regionId === 'middle-slab');
		if (compiled === undefined) throw new Error('missing compiled slab');
		expect(compiled.topY).toBeGreaterThan(4);
		expect(
			discoverVoidColumn(document, geometry, {
				levelId: 'middle',
				contour: { kind: 'rectangle', center: [6, 4], width: 3, depth: 2, rotation: 0 },
				horizonMeters: 4,
			}),
		).toBeNull();
	});

	it('discovers through a slab and generated Room lid and cuts only the column', () => {
		const source = withSlab();
		source.regions.push(slab('spare', 'ground', 'overhead', 0.5, box(0, 0, 2, 2)));
		const geometry = geometryOf(source);
		const column = discoverVoidColumn(source, geometry, {
			levelId: 'upper',
			contour: { kind: 'rectangle', center: HOLE, width: 3, depth: 2, rotation: 0 },
			horizonMeters: 4,
		});
		if (column === null) throw new Error('no void column discovered');
		expect(column.targets.map(({ regionId }) => regionId)).toEqual(['slab']);
		expect(column.obstructions).toHaveLength(2);
		expect(column.obstructions[0]).toMatchObject({ kind: 'room-lid', top: 3 });
		expect(column.obstructions.some(({ kind }) => kind === 'room-floor')).toBe(true);
		// The spare drop region below the generated lid is outside this column.
		// Listing it would suggest a cut the span cannot reach.
		expect(column.targets.map(({ regionId }) => regionId)).not.toContain('spare');
		const lidRoomId = column.obstructions.find(({ kind }) => kind === 'room-lid')!.id;
		const lidBefore = geometry.surfaces!.filter(
			({ ref }) => ref.kind === 'room-lid' && ref.roomId === lidRoomId,
		);
		expect(lidBefore.length).toBeGreaterThan(0);

		const plan = planCreateVoid({
			baseline: source,
			capture: captureFor('ml10-generated-lid'),
			intent: {
				levelId: 'upper',
					contour: { center: HOLE, width: 3, depth: 2, rotation: 0 },
				cuts: column.targets.map(({ regionId }) => regionId),
				span: column.span,
			},
		});
		if (plan.kind !== 'success') throw new Error(JSON.stringify(plan.rejection));
		const compiled = geometryOf(plan.document);
		// The slab and the generated ceiling in the same column lose exactly the
		// 3 × 2 m opening. An authored carrier outside the column keeps all its
		// material: discovery does not widen the opening.
		expect(materialArea(compiled)).toBeCloseTo(90, 9);
		const lidAfter = compiled.surfaces!.filter(
			({ ref }) => ref.kind === 'room-lid' && ref.roomId === lidRoomId,
		);
		expect(areaOf(lidAfter)).toBeCloseTo(90, 9);
		expect(lidAfter.some(({ pieces }) => pieces.some(({ ring }) => pointInside(ring, HOLE)))).toBe(
			false,
		);
		const spare = compiled.regions.find(({ regionId }) => regionId === 'spare')!;
		expect(
			spare.material!.pieces.reduce((total, ring) => total + signedArea(ring), 0),
		).toBeCloseTo(4, 9);

		// Re-reading the created opening (its Card) reports the same stop. Its own
		// cut removed the lid under the contour, so without its span the column
		// would fall through to the Room floor.
		const reread = {
			levelId: 'upper',
			contour: plan.document.voids[0]!.contour,
			hostRegionId: 'slab',
		};
		const ownSpan = {
			bottom: 4 + column.span.bottom,
			top: 4 + column.span.top,
		};
		expect(discoverVoidColumn(plan.document, compiled, reread)!.obstructions[0]!.kind).toBe(
			'room-floor',
		);
		const card = discoverVoidColumn(plan.document, compiled, { ...reread, ownSpan })!;
		expect(card.obstructions).toEqual(column.obstructions);
		expect(card.span).toEqual(column.span);
	});

	it('stops discovery at the nearest generated membrane and recomputes a chosen span', () => {
		const source = withSlab();
		source.regions.push(
			slab('ground-ceiling', 'ground', 'overhead', 3.5, box(4, 3, 8, 5)),
			slab('lower-spare', 'ground', 'overhead', 0.5, box(4, 3, 8, 5)),
		);
		const column = discoverVoidColumn(source, geometryOf(source), {
			levelId: 'upper',
			contour: { kind: 'rectangle', center: HOLE, width: 3, depth: 2, rotation: 0 },
			horizonMeters: 4,
		});
		if (column === null) throw new Error('no void column discovered');
		// The generated Room lid at world 3 is nearer than both lower carriers.
		expect(column.targets.map(({ regionId }) => regionId)).toEqual(['slab', 'ground-ceiling']);
		expect(column.targets.map(({ regionId }) => regionId)).not.toContain('lower-spare');
		expect(column.obstructions[0]).toMatchObject({ kind: 'room-lid', top: 3 });

		// Keeping only the ground ceiling lowers the top; the bottom still stops
		// at the nearest generated membrane rather than cutting the spare below.
		const withoutSlab = voidColumnSpanForTargets(column, ['ground-ceiling'], 4);
		expect(withoutSlab).not.toBeNull();
		expect(withoutSlab!.top).toBeCloseTo(-0.24, 9);
		expect(withoutSlab!.bottom).toBeCloseTo(-1.01, 9);
		expect(voidColumnSpanForTargets(column, [], 4)).toBeNull();
	});

	it('reaches a generated floor obstruction without cutting it', () => {
		const ground = storey('ground', 0, 3, 8);
		// No generated lid between the slab and the floor beneath it.
		ground.rooms = ground.rooms.map((room) => ({ ...room, overhead: 'open-to-sky' }));
		const upper = storey('upper', 4, 3, 8);
		const document = {
			...stackStoreys(ground, upper),
			regions: [slab('slab', 'upper', 'floor', 0, box(0, 0, 12, 8))],
		};
		const before = geometryOf(document);
		const column = discoverVoidColumn(document, before, {
			levelId: 'upper',
			contour: { kind: 'rectangle', center: [6, 4], width: 3, depth: 2, rotation: 0 },
			hostRegionId: 'slab',
		});
		if (column === null) throw new Error('no void column discovered');
		expect(column.obstructions[0]).toMatchObject({ kind: 'room-floor', top: 0 });
		// Floor-local to Upper (elevation 4): 0.01 above the ground floor.
		expect(column.span.bottom).toBeCloseTo(-3.99, 9);
		const plan = planCreateVoid({
			baseline: document,
			capture: captureFor('ml10-floor-obstruction'),
			intent: {
				levelId: 'upper',
				contour: { center: [6, 4], width: 3, depth: 2, rotation: 0 },
				cuts: column.targets.map(({ regionId }) => regionId),
				span: column.span,
			},
		});
		if (plan.kind !== 'success') throw new Error(JSON.stringify(plan.rejection));
		const floorOf = (geometry: CompiledLayoutGeometry) =>
			geometry.surfaces!.filter(
				({ ref }) => ref.kind === 'room-floor' && ref.roomId === column.obstructions[0]!.id,
			);
		expect(areaOf(floorOf(geometryOf(plan.document)))).toBeCloseTo(areaOf(floorOf(before)), 9);
	});

	it('refuses a picked sloped host instead of cutting a different flat carrier', () => {
		const document = withSlab();
		document.regions[0] = {
			...document.regions[0]!,
			role: 'overhead',
			form: { kind: 'shed', rise: 1, azimuth: 0 },
		};
		document.regions.push(slab('ground-floor', 'ground', 'floor', 0, box(0, 0, 12, 8)));
		expect(
			discoverVoidColumn(document, geometryOf(document), {
				levelId: 'upper',
				contour: { kind: 'rectangle', center: [6, 4], width: 3, depth: 2, rotation: 0 },
				hostRegionId: 'slab',
			}),
		).toBeNull();
	});
});
