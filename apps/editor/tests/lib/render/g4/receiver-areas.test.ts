/**
 * WS9 B1 · cells by area. A World that fits has the finest cells everywhere, exactly as before. One
 * that does not is coarsened where casters throw the least light, and no light is lost over a border.
 */
import { describe, expect, it } from 'vitest';
import { produceCaustic, type CausticBudget } from '$lib/render/g4/caustic-producer';
import {
	areaOf,
	cellSizeByArea,
	chooseBaseCells,
	coarsestCellM,
	type BaseCells,
} from '$lib/render/g4/receiver-areas';
import { buildBaseReceivers } from '$lib/render/g4/receiver-base';
import {
	buildV1ReceiverGeometry,
	buildV1ReceiverGeometryCooperative,
	countReceiverCells,
	createV1GeometryPreparation,
	getV1ReceiverGeometrySupport,
	receiverMeshCoveredArea,
} from '$lib/render/g4/receiver-v1-geometry';
import { createSliceClock } from '$lib/render/optics/cooperative';
import { BufferAttribute, BufferGeometry, DoubleSide, Mesh } from 'three';
import { lambert } from '../diffuse/fixtures';
import { opticalWorld } from '../diffuse/world';
import { ANALYTIC_CAUSTIC_FLUX, mirrorScene } from './stage-6a-fixtures';

const box = (x: number, y = 1, z = 1) => ({
	min: [x, y, z] as [number, number, number],
	max: [x + 1, y + 1, z + 1] as [number, number, number],
});
const caster = { min: [-1, 0.5, -0.5], max: [-1, 1.5, 0.5] } as const;
const never = () => false;
type Mirror = Awaited<ReturnType<typeof mirrorScene>>;

function base(
	fixture: Mirror,
	budget: { cellSizeM: number; maxLeaves: number; coarsenAbove?: number; cellsByArea?: boolean },
	planned?: BaseCells,
) {
	return buildBaseReceivers(
		{
			scene: fixture.world.scene,
			generation: 'test',
			coverageRevision: 'c',
			contactRevision: 'c',
			patchSizeM: 0.5,
			budget,
			...(planned ? { planned } : {}),
			casters: [{ min: [...caster.min], max: [...caster.max] }],
			pause: async () => {},
			stopped: never,
		},
		createSliceClock(),
	);
}

describe('choosing cells', () => {
	const sizes = [0.125, 0.25, 0.5];
	const counts = (...areas: string[]) =>
		new Map(areas.map((area) => [area, [1600, 400, 100]] as const));

	it('puts both sides of a floor on a border of the grid into one area', () => {
		expect(areaOf([1, -1e-9, 1])).toBe(areaOf([1, 1e-9, 1]));
		expect(areaOf([-0.1, 4, 8.1])).toBe('-1,1,2');
	});

	it('leaves a World that fits alone', () => {
		const cells = chooseBaseCells(sizes, counts('0,0,0', '1,0,0'), [box(1)], 3200);
		expect(cells).toEqual({ sizeM: 0.125, coarser: [] });
		expect(coarsestCellM(cells!)).toBe(0.125);
	});

	it('coarsens far from the casters first, and keeps their own area fine as long as it can', () => {
		const world = counts('0,0,0', '1,0,0', '9,0,0', '0,0,9');
		const at = (most: number) => new Map(chooseBaseCells(sizes, world, [box(1)], most)!.coarser);
		expect([...at(5200).keys()]).toHaveLength(1);
		expect(at(5200).has('0,0,0') || at(5200).has('1,0,0')).toBe(false);
		expect(at(4000)).toEqual(new Map([['0,0,9', 0.25], ['9,0,0', 0.25]]));
		// What is far goes on to the next size before the area of the caster loses its first.
		const tight = at(2300);
		expect(tight.has('0,0,0')).toBe(false);
		expect(tight.get('9,0,0')).toBe(0.5);
		expect(chooseBaseCells(sizes, world, [box(1)], 399)).toBeNull();
	});

	it('does not change what it chose when a distant room is added to a World that still fits', () => {
		const small = chooseBaseCells(sizes, counts('0,0,0'), [box(1)], 9999);
		const large = chooseBaseCells(sizes, counts('0,0,0', '7,0,7'), [box(1)], 9999);
		expect(large).toEqual(small);
	});
});

describe('the mesh of areas', () => {
	it('counts cells as the build cuts them, and builds the same mesh in both ways', async () => {
		const fixture = await mirrorScene({ dielectric: true });
		const whole = await base(fixture, { cellSizeM: 0.125, maxLeaves: 131_072 });
		if (!whole.ok) throw new Error(whole.reason);
		expect(whole.cells).toEqual({ sizeM: 0.125, coarser: [] });
		const leaves = whole.built.mesh.leafCount;

		const mixed = await base(fixture, { cellSizeM: 0.125, cellsByArea: true, maxLeaves: 2 * (leaves - 200) });
		if (!mixed.ok) throw new Error(mixed.reason);
		expect(mixed.cells.coarser.length).toBeGreaterThan(0);
		expect(mixed.cells.coarser.length).toBeLessThan(4);
		expect(mixed.built.mesh.leafCount).toBeLessThanOrEqual(leaves - 200);
		expect(mixed.built.mesh.leafCount).toBeGreaterThan(leaves / 4);
		expect(receiverMeshCoveredArea(mixed.built.mesh)).toBeCloseTo(
			receiverMeshCoveredArea(whole.built.mesh),
			9,
		);
		const options = {
			scene: fixture.world.scene,
			partitionGeneration: mixed.built.mesh.partitionGeneration,
			coverageRevision: 'c',
			contactRevision: 'c',
			patchSizeM: 0.5,
			cellSizeM: 0.125,
			wholeOutward: true,
		};
		const plain = buildV1ReceiverGeometry({ ...options, cellSizeAt: cellSizeByArea(mixed.cells) });
		expect(plain.ok && plain.mesh.cells).toEqual(mixed.built.mesh.cells);

		// A plan names its cells, so a later step builds them again under any limit.
		const again = await base(fixture, { cellSizeM: 0.125, maxLeaves: 131_072 }, mixed.cells);
		expect(again.ok && again.built.mesh.cells).toEqual(mixed.built.mesh.cells);
	});

	it('counts exactly', async () => {
		const fixture = await mirrorScene({ dielectric: true });
		const prepared = createV1GeometryPreparation(fixture.world.scene, 0.5);
		const sizes = [0.1, 0.2, 0.4];
		for (const [i, cellSizeM] of sizes.entries()) {
			const built = await buildV1ReceiverGeometryCooperative(
				{
					scene: fixture.world.scene,
					partitionGeneration: 'p',
					coverageRevision: 'c',
					contactRevision: 'c',
					patchSizeM: 0.5,
					cellSizeM,
					wholeOutward: true,
					preparation: prepared,
				},
				createSliceClock(),
			);
			const counts = await countReceiverCells(prepared, sizes, createSliceClock());
			const total = [...counts!.values()].reduce((sum, count) => sum + count[i]!, 0);
			expect(built.ok && built.mesh.leafCount).toBe(total);
		}
	});

	it('has one cell for a patch with the whole World behind it, where no traced light can come', async () => {
		const fixture = await mirrorScene({ dielectric: true });
		await fixture.host.run(1, fixture.epoch(), fixture.d1Job());
		const outcome = await produceCaustic(
			fixture.world.scene,
			fixture.host,
			2,
			fixture.epoch(),
			fixture.causticJob({ replicates: 2, rootsPerReplicate: 4096, cellSizeM: 0.125 }),
			never,
		);
		if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
		const { field, mesh } = outcome.candidate;
		const every = buildV1ReceiverGeometry({
			scene: fixture.world.scene,
			partitionGeneration: 'p',
			coverageRevision: 'c',
			contactRevision: 'c',
			patchSizeM: 0.5,
			cellSizeM: 0.125,
		});
		if (!every.ok) throw new Error(every.message);
		const fine = new Set(every.mesh.cells.map(({ cellId }) => cellId));
		const whole = mesh.cells.filter(({ cellId }) => !fine.has(cellId));
		expect(whole.length).toBeGreaterThan(0);
		expect(mesh.leafCount).toBeLessThan(every.mesh.leafCount - 8 * whole.length);
		expect(receiverMeshCoveredArea(mesh)).toBeCloseTo(receiverMeshCoveredArea(every.mesh), 9);
		for (const { cellId } of whole) expect(field.cells[cellId]!.combinedValues).toEqual([0, 0, 0]);
		expect(mesh.cells.some(({ cellId }) => field.cells[cellId]!.combinedValues[0]! > 0)).toBe(true);
	});

	it('has no cell with no more area than rounding makes, which would cost its floor the index', async () => {
		// Its slanted edge passes the corners of cells by 3 µm, far from the origin.
		const past = 3e-6;
		const floor = new BufferGeometry();
		floor.setAttribute(
			'position',
			new BufferAttribute(
				Float32Array.from([0, 0, 0, 0, 0, 0.5, past, 0, 0.5, 0.5, 0, 0, 0.5, 0, past]),
				3,
			),
		);
		floor.setIndex([0, 1, 2, 0, 2, 4, 0, 4, 3]);
		floor.computeVertexNormals();
		const mesh = new Mesh(floor, lambert(0.5, DoubleSide));
		mesh.position.set(40, 0, 40);
		const world = opticalWorld([mesh]);
		await world.install();
		const built = buildV1ReceiverGeometry({
			scene: world.scene,
			partitionGeneration: 'p',
			coverageRevision: 'c',
			contactRevision: 'c',
			patchSizeM: 0.5,
			cellSizeM: 0.0625,
		});
		if (!built.ok) throw new Error(built.message);
		expect(built.mesh.leafCount).toBeGreaterThan(60);
		expect(Math.min(...built.mesh.cells.map((cell) => cell.coveredAreaM2))).toBeGreaterThan(1e-10);
		expect(getV1ReceiverGeometrySupport(built.mesh)!.diagnostics).toEqual([]);
	});

	it('coarsens first light everywhere alike', async () => {
		const fixture = await mirrorScene();
		const coarse = await base(fixture, { cellSizeM: 0.125, maxLeaves: 131_072, coarsenAbove: 1200, cellsByArea: true });
		if (!coarse.ok) throw new Error(coarse.reason);
		expect(coarse.cells.coarser).toEqual([]);
		expect(coarse.cells.sizeM).toBeGreaterThan(0.125);
	});
});

describe('light over the border of two areas', () => {
	it('loses none, and stays the light that the mirror throws', { timeout: 120_000 }, async () => {
		const solve = async (budget: Partial<CausticBudget>) => {
			const fixture = await mirrorScene();
			await fixture.host.run(1, fixture.epoch(), fixture.d1Job());
			const outcome = await produceCaustic(
				fixture.world.scene,
				fixture.host,
				2,
				fixture.epoch(),
				fixture.causticJob({ replicates: 8, rootsPerReplicate: 4096, cellSizeM: 0.125, cellsByArea: true, ...budget }),
				never,
			);
			if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
			const { report, candidate } = outcome;
			// Smoothing moves light between cells of both sizes and may not lose any.
			expect(report.reconstruction!.massDrift).toBeLessThan(1e-8);
			const { flux, standardError } = report.variability!.perSource.sun!;
			expect(Math.abs(flux - ANALYTIC_CAUSTIC_FLUX)).toBeLessThan(4 * standardError);
			expect(standardError / flux).toBeLessThan(0.005);
			return { leaves: candidate.mesh.leafCount, report };
		};
		const fine = await solve({});
		expect(fine.report).toMatchObject({ coarserAreas: [], cellSizeM: 0.125 });
		const mixed = await solve({ maxLeaves: 2 * (fine.leaves - 100) });
		// The mirror's light lands on both sides of z = 0, and only one side became coarser.
		expect(mixed.report.coarserAreas).toHaveLength(1);
		expect(mixed.report.coarserAreas[0]![0]).toMatch(/^0,0,/);
		expect(mixed.report.cellSizeM).toBeGreaterThan(0.125);
		expect(mixed.report.labels).toContain('receiver-coarsened');
	});
});
