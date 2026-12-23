/** WS6-correct · every D1 patch is restricted with its own material response. */
import { BufferAttribute, BufferGeometry, Mesh, MeshLambertMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { buildCausticQOnlyRhs, buildCausticQOnlyRhsCooperative } from '$lib/render/g4/caustic-rhs';
import { buildV1ReceiverGeometry } from '$lib/render/g4/receiver-v1-geometry';
import { createSliceClock } from '$lib/render/optics/cooperative';
import { opticalWorld } from '../../diffuse/world';
import { IDENTITY, makeRgbField } from '../stage-3a-fixtures';

/** One flat 2 m floor whose two materials meet at x = 0.3, off the cell grid. */
async function splitFloor() {
	const seam = 0.3;
	const geometry = new BufferGeometry();
	const quad = (x0: number, x1: number) => [
		[x0, 0, 1], [x1, 0, 1], [x1, 0, -1],
		[x0, 0, 1], [x1, 0, -1], [x0, 0, -1],
	];
	const positions = [...quad(-1, seam), ...quad(seam, 1)].flat();
	geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
	geometry.setAttribute(
		'normal',
		new BufferAttribute(new Float32Array(positions.map((_, i) => (i % 3 === 1 ? 1 : 0))), 3),
	);
	geometry.addGroup(0, 6, 0);
	geometry.addGroup(6, 6, 1);
	const mesh = new Mesh(geometry, [
		new MeshLambertMaterial({ color: 0xff0000 }),
		new MeshLambertMaterial({ color: 0x0000ff }),
	]);
	const world = opticalWorld([mesh]);
	await world.install();
	world.take();
	const built = buildV1ReceiverGeometry({
		scene: world.scene,
		partitionGeneration: 'split-1',
		coverageRevision: 'coverage',
		contactRevision: 'contact',
		patchSizeM: 0.5,
		cellSizeM: 0.5,
	});
	if (!built.ok) throw new Error(`${built.reason}: ${built.message}`);
	return built;
}

describe('WS6 restriction response', () => {
	it('keeps receiver cells inside one material and restricts each patch with its own response', async () => {
		const built = await splitFloor();
		const front = built.patchBindings;
		const materials = [...new Set(front.map((binding) => binding.material))];
		expect(materials).toHaveLength(2);
		const rho = [[0.8, 0.1, 0.1], [0.1, 0.1, 0.8]] as [number, number, number][];
		const reflectance = new Map(materials.map((id, i) => [id, { rho: rho[i]! }]));
		const leaves = built.mesh.cells.filter((cell) => cell.isLeaf);
		const field = makeRgbField(
			built.mesh,
			Object.fromEntries(leaves.map((leaf, i) => [leaf.cellId, [1 + i, 2 + i, 3 + i]])),
		);
		// Cells are cut per D1 patch, so no cell reaches across the material seam at x = 0.3.
		const patchByKey = new Map(front.map((binding) => [binding.patchKey, binding]));
		for (const leaf of leaves) expect(patchByKey.has(built.leafPatchKeys[leaf.cellId]!)).toBe(true);
		const input = {
			mesh: built.mesh,
			field,
			set: {
				patches: front.map((binding) => ({
					key: binding.patchKey,
					path: binding.path,
					range: binding.range,
					side: binding.side,
					area: binding.area * binding.chartAreaScaleM2,
				})),
			} as never,
			bindings: front,
			reflectance: reflectance as never,
			identity: IDENTITY,
			expected: IDENTITY,
		};
		const direct = buildCausticQOnlyRhs(input);
		const paused = await buildCausticQOnlyRhsCooperative(
			input,
			createSliceClock({ yieldTask: async () => {} } as never),
		);
		for (const result of [direct, paused]) {
			if (!result.ok) throw new Error(`${result.reason}: ${result.message}`);
			expect(result.provenance.labels).toContain('d1-restriction-csr');
			front.forEach((binding, i) => {
				const own = reflectance.get(binding.material)!.rho;
				for (let c = 0; c < 3; c++)
					expect(result.rhs[3 * i + c]! / result.incident[3 * i + c]!).toBeCloseTo(own[c]!, 12);
			});
			for (const error of [
				...result.provenance.totalFluxRelativeError!,
				...result.provenance.productFluxRelativeError!,
			])
				expect(error).toBeLessThan(1e-9);
		}
	});

	it('binds clipped corner cells smaller than a square millimetre', async () => {
		// A 1 m square with one corner cut 0.5 mm beyond a 0.25 m grid corner leaves a tiny triangle.
		const geometry = new BufferGeometry();
		const outline = [[0, 0], [1, 0], [1, 0.5005], [0.5005, 1], [0, 1]] as const;
		const positions = [1, 2, 3].flatMap((i) =>
			[outline[0], outline[i]!, outline[i + 1]!].flatMap(([x, z]) => [x, 0, -z]),
		);
		geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
		geometry.setAttribute(
			'normal',
			new BufferAttribute(new Float32Array(positions.map((_, i) => (i % 3 === 1 ? 1 : 0))), 3),
		);
		const world = opticalWorld([new Mesh(geometry, new MeshLambertMaterial({ color: 0xffffff }))]);
		await world.install();
		world.take();
		const built = buildV1ReceiverGeometry({
			scene: world.scene,
			partitionGeneration: 'corner-1',
			coverageRevision: 'coverage',
			contactRevision: 'contact',
			patchSizeM: 2,
			cellSizeM: 0.25,
		});
		if (!built.ok) throw new Error(`${built.reason}: ${built.message}`);
		const leaves = built.mesh.cells.filter((cell) => cell.isLeaf);
		expect(Math.min(...leaves.map((leaf) => leaf.coveredAreaM2))).toBeLessThan(1e-6);
		const input = {
			mesh: built.mesh,
			field: makeRgbField(
				built.mesh,
				Object.fromEntries(leaves.map((leaf) => [leaf.cellId, [1, 1, 1]])),
			),
			set: {
				patches: built.patchBindings.map((binding) => ({
					key: binding.patchKey,
					path: binding.path,
					range: binding.range,
					side: binding.side,
					area: binding.area * binding.chartAreaScaleM2,
				})),
			} as never,
			bindings: built.patchBindings,
			reflectance: new Map(
				built.patchBindings.map((binding) => [binding.material, { rho: [0.5, 0.5, 0.5] }]),
			) as never,
			identity: IDENTITY,
			expected: IDENTITY,
		};
		for (const result of [
			buildCausticQOnlyRhs(input),
			await buildCausticQOnlyRhsCooperative(
				input,
				createSliceClock({ yieldTask: async () => {} } as never),
			),
		]) {
			if (!result.ok) throw new Error(`${result.reason}: ${result.message}`);
			for (const value of result.rhs) expect(value).toBeCloseTo(0.5, 9);
		}
	});
});
