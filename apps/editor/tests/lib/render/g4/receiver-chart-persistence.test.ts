/**
 * A receiver mesh takes the charts, cells and links that an earlier mesh already has. It must be the
 * mesh that a page which never saw another would build, value for value, support included.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Coverage = typeof import('$lib/render/g4/receiver-coverage');
type Specs = Parameters<Coverage['createReceiverMesh']>[0]['cells'];
type Rect = { u: number; v: number; w: number; h: number; cut?: number };

const fresh = async (): Promise<Coverage> => {
	vi.resetModules();
	return import('$lib/render/g4/receiver-coverage');
};

function random(seed: number) {
	let state = seed;
	return () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state / 2 ** 32;
	};
}

/** Cells of a chart; a cut keeps the lower left triangle of a cell. */
const specsOf = (chart: string, rects: readonly Rect[]): Specs =>
	rects.map(({ u, v, w, h, cut }) => {
		const area = cut ? (w * h) / 2 : w * h;
		const bounds = { uMin: u, uMax: u + w, vMin: v, vMax: v + h };
		return {
			leaf: {
				leafId: `${chart}-${u.toFixed(3)}-${v.toFixed(3)}-${w}-${h}-${cut ?? 0}`,
				domainKey: 'domain',
				occurrencePath: `occ/${chart}`,
				meshRevision: '1',
				side: 'front' as const,
				component: `comp-${chart}`,
				chart: { kind: 's1-chart' as const, chartId: chart },
				bounds,
				geometricAreaM2: w * h,
				coveredAreaM2: area,
				supportErrorM2: 0,
				coverageStatus: 'supported' as const,
			},
			barrierGroup: `barrier-${chart}`,
			...(cut
				? {
						coveragePolygons: [
							[
								[u, v],
								[u + w, v],
								[u, v + h],
							],
						] as const,
					}
				: {}),
		};
	});

const grid = (n: number, size: number): Rect[] =>
	Array.from({ length: n * n }, (_, i) => ({
		u: (i % n) * size,
		v: Math.floor(i / n) * size,
		w: size,
		h: size,
	}));

type World = Map<string, Rect[]>;
const inputOf = (world: World, generation: string) => ({
	partitionGeneration: generation,
	coverageRevision: `coverage-${generation}`,
	contactRevision: `contact-${generation}`,
	cells: [...world].flatMap(([chart, rects]) => specsOf(chart, rects)),
});

/** Drops, halves, cuts or restores a few cells of a chart, or moves the chart. */
function edit(world: World, next: () => number): World {
	const edited = new Map(world);
	const names = [...world.keys()];
	const chart = names[Math.floor(next() * names.length)]!;
	const rects = [...world.get(chart)!];
	for (let turns = 1 + Math.floor(next() * 3); turns > 0 && rects.length > 4; turns--) {
		const at = Math.floor(next() * rects.length);
		const { u, v, w, h } = rects[at]!;
		const kind = next();
		if (kind < 0.3) rects.splice(at, 1);
		else if (kind < 0.6)
			rects.splice(at, 1, { u, v, w: w / 2, h }, { u: u + w / 2, v, w: w / 2, h });
		else if (kind < 0.9) rects[at] = { u, v, w, h, cut: 1 };
		else for (const [i, rect] of rects.entries()) rects[i] = { ...rect, u: rect.u + 0.125 };
	}
	edited.set(chart, rects);
	return edited;
}

/** All that is read of a mesh. */
function contentOf(coverage: Coverage, mesh: Parameters<Coverage['receiverMeshLeaves']>[0]) {
	const support = coverage.getRegisteredReceiverMeshSupport(mesh)!;
	const { estimatedBytes: _, ...values } = mesh;
	return {
		...values,
		faceLinks: mesh.faceLinks,
		neighbors: mesh.neighbors,
		support: support.entries.map(({ context, cells, index, restriction }) => ({
			context,
			cells,
			partition: index.partitionGeneration,
			leaves: index.listLeaves(),
			fragments: restriction().fragments,
		})),
		diagnostics: support.diagnostics,
		bytes: support.bytes,
	};
}

describe('receiver charts between meshes', () => {
	let coverage: Coverage;
	beforeEach(async () => {
		coverage = await fresh();
	});
	const build = (from: Coverage, world: World, generation: string) => {
		const built = from.createReceiverMesh(inputOf(world, generation));
		if (!built.ok) throw new Error(built.message);
		return built.mesh;
	};
	const refine = (from: Coverage, mesh: ReturnType<typeof build>, picks: readonly number[]) => {
		const refined = from.refineReceiverMesh(
			mesh,
			picks.map((share) => ({ cellId: mesh.leafIds[Math.floor(share * mesh.leafIds.length)]! })),
		);
		if (!refined.ok) throw new Error(refined.message);
		return refined.mesh;
	};

	it('builds after any edit the mesh and support that would be built alone', async () => {
		const next = random(7);
		let world: World = new Map([
			['a', grid(8, 0.25)],
			['b', grid(5, 0.25)],
			['c', [{ u: 0, v: 0, w: 1, h: 1, cut: 1 }, ...grid(3, 0.25).map((r) => ({ ...r, u: r.u + 1 }))]],
		]);
		const first = world;
		const held = [];
		for (let round = 0; round < 14; round++) {
			const picks = [next(), next()];
			const base = build(coverage, world, `g${round}`);
			const refined = refine(coverage, base, picks);
			held.push(base, refined);
			const alone = await fresh();
			const aloneBase = build(alone, world, `g${round}`);
			expect(contentOf(coverage, refined)).toEqual(
				contentOf(alone, refine(alone, aloneBase, picks)),
			);
			expect(contentOf(coverage, base)).toEqual(contentOf(alone, aloneBase));
			// Cells of two meshes share fewer corner points, which are counted as they are.
			expect(base.estimatedBytes).toBeGreaterThanOrEqual(aloneBase.estimatedBytes);
			expect(base.estimatedBytes).toBeLessThan(1.05 * aloneBase.estimatedBytes);
			world = round === 9 ? first : edit(world, next);
		}
		expect(held).toHaveLength(28);
	});

	it('takes an unchanged chart whole, with its support, and binds it to the new partition', () => {
		const world: World = new Map([
			['a', grid(6, 0.25)],
			['b', grid(6, 0.25)],
		]);
		const before = build(coverage, world, 'before');
		const supportBefore = coverage.getRegisteredReceiverMeshSupport(before)!;
		const after = build(coverage, new Map(world).set('b', grid(5, 0.25)), 'after');
		const supportAfter = coverage.getRegisteredReceiverMeshSupport(after)!;
		const [a, b] = [...coverage.receiverCharts(before).values()];
		const [a2, b2] = [...coverage.receiverCharts(after).values()];
		expect(a2).toBe(a);
		expect(b2).not.toBe(b);
		// All but the seven that now lie on the outline stay the same objects.
		expect(b2!.cells.filter((cell) => b!.cells.includes(cell)).length).toBe(18);
		expect(supportAfter.entries[0]).toBe(supportBefore.entries[0]);
		expect(supportAfter.entries[1]).not.toBe(supportBefore.entries[1]);
	});

	it('takes nothing of a chart whose covering changed under the same cells', () => {
		const covered = (cut: number) => {
			const input = inputOf(new Map([['a', [{ u: 0, v: 0, w: 1, h: 1, cut: 1 }]]]), `p${cut}`);
			const [spec] = input.cells;
			return {
				...input,
				cells: [
					{
						...spec!,
						coveragePolygons: [
							cut
								? ([
										[1, 1],
										[0, 1],
										[1, 0],
									] as const)
								: spec!.coveragePolygons![0]!,
						],
					},
				],
			};
		};
		const [one, two] = [0, 1].map((cut) => {
			const built = coverage.createReceiverMesh(covered(cut));
			if (!built.ok) throw new Error(built.message);
			return coverage.getRegisteredReceiverMeshSupport(built.mesh)!.entries[0]!;
		});
		expect(two!.index).not.toBe(one!.index);
		expect(two!.index.resolvePoint({ pointChart: [0.9, 0.9] }).ok).toBe(true);
		expect(one!.index.resolvePoint({ pointChart: [0.9, 0.9] }).ok).toBe(false);
	});
});
