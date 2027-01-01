/** WS6-correct · every D1 patch is restricted with its own material response. */
import { BufferAttribute, BufferGeometry, Mesh, MeshLambertMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import {
	buildCausticQOnlyRhs,
	buildCausticQOnlyRhsCooperative,
	type GpuProjectQToPatches,
} from '$lib/render/g4/caustic-rhs';
import { createKeptOverlaps } from '$lib/render/g4/kept-overlaps';
import { buildV1ReceiverGeometry } from '$lib/render/g4/receiver-v1-geometry';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createSliceClock } from '$lib/render/optics/cooperative';
import { opticalWorld } from '../../diffuse/world';
import { IDENTITY, makeRgbField } from '../stage-3a-fixtures';

/** One flat 2 m floor whose two materials meet at x = 0.3, off the cell grid. */
async function splitFloor(partitionGeneration = 'split-1') {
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
		partitionGeneration,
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

	it('hands on other light over the areas that it found before, to the last bit', async () => {
		const built = await splitFloor();
		const bindings = built.patchBindings;
		const reflectance = new Map(bindings.map(({ material }) => [material, { rho: [0.8, 0.3, 0.1] as const }]));
		const leaves = built.mesh.cells.filter((cell) => cell.isLeaf);
		const fieldOf = (gain: number) =>
			makeRgbField(built.mesh, Object.fromEntries(leaves.map((leaf, i) => [leaf.cellId, [gain / (1 + i), gain * i, 3]])));
		const patchesOf = () => bindings.map((binding) => ({
			key: binding.patchKey,
			path: binding.path,
			range: binding.range,
			side: binding.side,
			area: binding.area * binding.chartAreaScaleM2,
		}));
		const capacity = createOpticalCapacity();
		const kept = createKeptOverlaps(capacity);
		const solve = async (gain: number, withKept: boolean, patches = patchesOf()) => {
			const result = await buildCausticQOnlyRhsCooperative(
				{
					mesh: built.mesh,
					field: fieldOf(gain),
					set: { patches } as never,
					bindings,
					reflectance: reflectance as never,
					identity: IDENTITY,
					expected: IDENTITY,
					...(withKept ? { kept } : {}),
				},
				createSliceClock({ yieldTask: async () => {} } as never),
			);
			return result.ok ? { ...result } : result;
		};
		expect(await solve(1, true)).toEqual(await solve(1, false));
		const { made, bytes } = kept.stats();
		expect(made).toBeGreaterThan(0);
		expect(capacity.stats().used.cpu).toBe(bytes);

		// Every solve has a patch set of its own. The light and the colour differ, the areas do not.
		for (const entry of reflectance.values()) (entry as { rho: readonly number[] }).rho = [0.2, 0.5, 0.7];
		expect(await solve(7, true)).toEqual(await solve(7, false));
		expect(kept.stats()).toEqual({ worlds: 1, bytes, made, taken: made });

		// Other patches, or the same in another order, share other areas.
		expect(await solve(7, true, patchesOf().reverse())).toEqual(await solve(7, false, patchesOf().reverse()));
		expect(kept.stats().made).toBe(2 * made);
		// Those from before are still there for an undo, until a third set takes their place.
		await solve(7, true);
		expect(kept.stats().made).toBe(2 * made);
		await solve(7, true, [...patchesOf().slice(1), patchesOf()[0]!]);
		const third = kept.stats().made;
		expect(third).toBeGreaterThan(2 * made);
		expect(kept.stats().worlds).toBe(2);
		await solve(7, true, patchesOf().reverse());
		expect(kept.stats().made).toBeGreaterThan(third);
		kept.release();
		expect(capacity.stats().used.cpu).toBe(0);
	});

	it('leaves nothing behind when it is stopped at any point, and the next build is whole', async () => {
		const built = await splitFloor();
		const bindings = built.patchBindings;
		const leaves = built.mesh.cells.filter((cell) => cell.isLeaf);
		const capacity = createOpticalCapacity();
		const kept = createKeptOverlaps(capacity);
		let time = 0;
		const solve = (own: typeof kept | undefined, stop: () => boolean) =>
			buildCausticQOnlyRhsCooperative(
				{
					mesh: built.mesh,
					field: makeRgbField(
						built.mesh,
						Object.fromEntries(leaves.map((leaf, i) => [leaf.cellId, [i, 1, 3]])),
					),
					set: {
						patches: bindings.map((binding) => ({
							key: binding.patchKey,
							path: binding.path,
							range: binding.range,
							side: binding.side,
							area: binding.area * binding.chartAreaScaleM2,
						})),
					} as never,
					bindings,
					reflectance: new Map(
						bindings.map(({ material }) => [material, { rho: [0.8, 0.3, 0.1] }]),
					) as never,
					identity: IDENTITY,
					expected: IDENTITY,
					...(own ? { kept: own } : {}),
				},
				// Every pause that is offered is taken, and asks whether to go on.
				createSliceClock({ yieldTask: async () => {}, now: () => (time += 100) } as never),
				stop,
			);
		let asked = 0;
		const whole = await solve(undefined, () => ++asked < 0);
		let stoppedWithMade = 0;
		for (let at = 1; at < asked; at++) {
			let count = 0;
			const before = kept.stats().made;
			const result = await solve(kept, () => ++count >= at);
			expect(result.ok).toBe(false);
			if (kept.stats().worlds) break;
			stoppedWithMade += kept.stats().made > before ? 1 : 0;
			expect(kept.stats().taken).toBe(0);
			expect(kept.stats().bytes).toBe(0);
			expect(capacity.stats().leases).toBe(0);
		}
		expect(stoppedWithMade).toBeGreaterThan(0);
		expect({ ...(await solve(kept, () => false)) }).toEqual({ ...whole });
		kept.release();
		expect(capacity.stats().leases).toBe(0);
	});

	it('takes the areas of charts that an edit left alone, and only under the same patches', async () => {
		const [before, after] = [await splitFloor(), await splitFloor('split-2')];
		expect(after.mesh).not.toBe(before.mesh);
		const capacity = createOpticalCapacity();
		const kept = createKeptOverlaps(capacity);
		const solve = async (built: typeof before, own?: typeof kept, dyed = '') => {
			// An object that an edit leaves alone keeps its material as well.
			const bindings = built.patchBindings.map((binding, i) => ({
				...binding,
				material: before.patchBindings[i]!.material + dyed,
			}));
			const set = {
				patches: bindings.map((binding) => ({
					key: binding.patchKey,
					path: binding.path,
					range: binding.range,
					side: binding.side,
					area: binding.area * binding.chartAreaScaleM2,
				})),
			} as never;
			const leaves = built.mesh.cells.filter((cell) => cell.isLeaf);
			const result = await buildCausticQOnlyRhsCooperative(
				{
					mesh: built.mesh,
					field: makeRgbField(
						built.mesh,
						Object.fromEntries(leaves.map((leaf, i) => [leaf.cellId, [i, 1, 3]])),
					),
					set,
					bindings,
					reflectance: new Map(
						bindings.map(({ material }, i) => [material, { rho: [0.8, dyed ? 0.1 : 0.3, i / 100] }]),
					) as never,
					identity: IDENTITY,
					expected: IDENTITY,
					...(own ? { kept: own } : {}),
				},
				createSliceClock({ yieldTask: async () => {} } as never),
			);
			if (!result.ok) throw new Error(result.message);
			return { ...result };
		};
		await solve(before, kept);
		const { made, bytes } = kept.stats();
		expect(await solve(after, kept)).toEqual(await solve(after));
		const second = kept.stats();
		expect(second.taken).toBeGreaterThan(0);
		expect(second.made).toBe(made);
		// Both Worlds hold the same areas, which are charged once. Only the names of the patches are not.
		expect(second.worlds).toBe(2);
		expect(second.bytes - bytes).toBeLessThan(0.1 * bytes);
		expect(capacity.stats().used.cpu).toBe(second.bytes);
		// The same patches of another colour cover the same areas with another material.
		const dyed = await solve(after, kept, '-dyed');
		expect(dyed).toEqual(await solve(after, undefined, '-dyed'));
		expect(dyed).not.toEqual(await solve(after));
		kept.release();
		expect(capacity.stats().used.cpu).toBe(0);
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

/** What a GPU makes of light: the same sums in single precision. */
const projectWith =
	(light: Float32Array): GpuProjectQToPatches =>
	async ({ patchCount, rowPtr, cellIdx, areaShare, cellRho }) => {
		const [rhs, incident, naiveProduct] = [0, 1, 2].map(() => new Float64Array(3 * patchCount));
		const f = Math.fround;
		for (let k = 0; k < 3 * patchCount; k++) {
			let [product, lit, mean] = [0, 0, 0];
			for (let e = rowPtr[Math.floor(k / 3)]!; e < rowPtr[Math.floor(k / 3) + 1]!; e++) {
				const at = 3 * cellIdx[e]! + (k % 3);
				const own = f(areaShare[e]! * light[at]!);
				lit = f(lit + own);
				product = f(product + f(own * cellRho[at]!));
				mean = f(mean + f(areaShare[e]! * cellRho[at]!));
			}
			rhs![k] = product;
			incident![k] = lit;
			naiveProduct![k] = f(lit * mean);
		}
		return { rhs: rhs!, incident: incident!, naiveProduct: naiveProduct! };
	};

describe('patches whose light stayed on the GPU', () => {
	async function rig() {
		const built = await splitFloor();
		const bindings = built.patchBindings;
		const ids = [...new Set(bindings.map(({ material }) => material))];
		const reflectance = new Map(
			ids.map((id, i) => [id, { rho: i ? [0.1, 0.3, 0.8] : [0.8, 0.2, 0.1] }]),
		);
		const leaves = built.mesh.cells.filter((cell) => cell.isLeaf);
		const values = leaves.map((_, i) => [1 + i, 2 + 3 * i, 1 / (1 + i)]);
		const field = makeRgbField(
			built.mesh,
			Object.fromEntries(leaves.map((leaf, i) => [leaf.cellId, values[i]!])),
		);
		const areas = new Map(leaves.map((leaf) => [leaf.cellId, leaf.coveredAreaM2]));
		const light = new Float32Array(3 * field.cellIds.length);
		const flux = [0, 0, 0];
		for (const [row, id] of field.cellIds.entries())
			for (let c = 0; c < 3; c++) {
				light[3 * row + c] = field.cells[id]!.combinedValues[c]!;
				flux[c]! += areas.get(id)! * light[3 * row + c]!;
			}
		const solve = (project: GpuProjectQToPatches | null, read = async () => light as Float32Array | null) =>
			buildCausticQOnlyRhsCooperative(
				{
					mesh: built.mesh,
					field,
					set: {
						patches: bindings.map((binding) => ({
							key: binding.patchKey,
							path: binding.path,
							range: binding.range,
							side: binding.side,
							area: binding.area * binding.chartAreaScaleM2,
						})),
					} as never,
					bindings,
					reflectance: reflectance as never,
					identity: IDENTITY,
					expected: IDENTITY,
					...(project ? { resident: { irradiance: {} as never, flux, read }, gpuProjectQToPatches: project } : {}),
				},
				createSliceClock({ yieldTask: async () => {} } as never),
			);
		return { light, flux, solve };
	}

	it('is what the host makes of the same light', async () => {
		const { light, solve } = await rig();
		const [there, here] = [await solve(projectWith(light)), await solve(null)];
		if (!there.ok || !here.ok) throw new Error('no right-hand side');
		expect(there.provenance.labels).toContain('d1-restriction-resident');
		for (const [k, value] of here.rhs.entries())
			expect(Math.abs(there.rhs[k]! - value)).toBeLessThanOrEqual(1e-6 * Math.abs(value));
	});

	/** The answer of a sound GPU, with something wrong in it. */
	type Answer = NonNullable<Awaited<ReturnType<GpuProjectQToPatches>>>;
	const wrong: readonly [string, (found: Answer) => unknown][] = [
		['one patch is off by a thousandth', ({ rhs }) => (rhs[0]! *= 1.001)],
		['two patches have each other\u2019s light', ({ rhs }) => ([rhs[0], rhs[3]] = [rhs[3]!, rhs[0]!])],
		['what arrives is off', ({ incident }) => (incident[4]! *= 1.001)],
		['the plain product is off', ({ naiveProduct }) => (naiveProduct[2]! *= 1.001)],
		['a value is no number', ({ rhs }) => (rhs[1] = Number.NaN)],
		['a value has no end', ({ incident }) => (incident[1] = Number.POSITIVE_INFINITY)],
		['light is less than nothing', ({ rhs }) => (rhs[1]! *= -1)],
		['it is all dark, as of a device that is gone', (all) => Object.values(all).map((v) => v.fill(0))],
	];
	it.each(wrong)('is asked of the host where %s', async (_, spoil) => {
		const { light, solve } = await rig();
		const found = await solve(async (asked) => {
			const sound = (await projectWith(light)(asked))!;
			spoil(sound);
			return sound;
		});
		expect(found).toMatchObject({ ok: false, reason: 'light-on-gpu' });
	});

	it('is asked of the host where the GPU has no room, fails, or cannot be checked', async () => {
		const { light, solve } = await rig();
		const broken = async () => Promise.reject(new Error('lost'));
		for (const found of [
			await solve(async () => null),
			await solve(broken),
			await solve(projectWith(light), async () => null),
			await solve(projectWith(light), broken),
		])
			expect(found).toMatchObject({ ok: false, reason: 'light-on-gpu' });
	});
});
