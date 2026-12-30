// CP3C.2 · the reverse integral of direct light against the point route that has it now.
// Run from apps/editor:
//   ../../node_modules/.bin/vite-node --config vitest.config.ts ../../broad-research/constructive-optics/g4-transport-experiments/synthesis/c2-reverse.ts
//
// Both arms are the production gather of the east cohort, on every cell. The reverse arm pays for
// its certificates and still gathers the cells it may not own by points. The two are paired by
// seed, with streams of their own and in random order. What decides is variance times time.
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { buildEastCohortScene, buildEastRig } from '../../../../apps/editor/tests/lib/render/g4/c2-fixture';
import { createGatheredLightSteps, GATHER_BATCHES } from '../../../../apps/editor/src/lib/render/g4/gathered-light';
import { gatherSheetsSteps, isGatheredSource, type GatheredSource } from '../../../../apps/editor/src/lib/render/g4/receiver-gather';
import { drainSteps } from '../../../../apps/editor/src/lib/render/optics/cooperative';
import { beams, CASTERS, SKY, trace } from './c2-independent';

const PAIRS = 32;
const { scene } = await buildEastCohortScene();
let state = 5;
const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
const mean = (v: readonly number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const variance = (v: readonly number[]) => {
	const m = mean(v);
	return v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1);
};
const median = (v: readonly number[]) => [...v].sort((a, b) => a - b)[v.length >> 1]!;

const rows = [];
for (const kind of ['distant', 'sky'] as const) {
	const rig = buildEastRig(scene, 'spectral-first', kind === 'sky' ? { source: { kind: 'sky', sourceId: 'sky', storedGain: 1, field: { kind: 'lat-long-grid', ...SKY } } } : {});
	const source = rig.sun;
	if (!isGatheredSource(source)) throw new Error('source');
	const sheets = drainSteps(gatherSheetsSteps(scene, [source]));
	const run = (seed: number, admitted: ReadonlySet<GatheredSource['kind']>) => {
		const from = performance.now();
		const light = drainSteps(
			createGatheredLightSteps({ ctx: { scene }, mesh: rig.v1.mesh, bindings: rig.v1.patchBindings, leafPatchKeys: rig.v1.leafPatchKeys, sheets, sources: [source], seed, shadingByMaterialId: rig.shading, reverseAdmitted: admitted }),
		);
		light.ask(GATHER_BATCHES, 16);
		drainSteps(light.finishSteps() as Generator<void, void, void>);
		const ms = performance.now() - from;
		const { density } = light.read(source.sourceId)!;
		const { reverse } = light.setup;
		light.release();
		return { ms, density, queries: light.work.queries, reverse };
	};
	const point = new Set<GatheredSource['kind']>();
	const both = new Set<GatheredSource['kind']>([kind]);
	const { reverse } = run(1, both);
	const owned = [...(reverse!.rows.find((row) => row.source === 0)?.cells ?? [])];
	const pairs = Array.from({ length: PAIRS }, (_, k) => {
		const first = random() < 0.5;
		const a = first ? run(2 * k + 100, point) : null;
		const b = run(2 * k + 101, both);
		return { point: a ?? run(2 * k + 100, point), reverse: b };
	});
	// Only cells that the integral owns and that have light can tell the two apart.
	const lit = owned.filter((i) => pairs.some((p) => p.point.density[3 * i + 1]! > 0 || p.reverse.density[3 * i + 1]! > 0));
	const cells = lit.map((i) => {
		const of = (arm: 'point' | 'reverse') => pairs.map((p) => p[arm].density[3 * i + 1]!);
		const [a, b] = [of('point'), of('reverse')];
		const se = Math.sqrt((variance(a) + variance(b)) / PAIRS);
		return { z: se > 0 ? (mean(b) - mean(a)) / se : 0, relative: mean(b) / mean(a) - 1, point: variance(a), reverse: variance(b), mean: mean(a) };
	});
	/* The integral against light worked out without either route. A cell of the floor is its box. */
	const frames = new Map(rig.v1.patchBindings.map((b) => [b.chartKey, b.frame]));
	const leaves = rig.v1.mesh.cells.filter((c) => c.isLeaf).sort((a, b) => (a.cellId < b.cellId ? -1 : 1));
	const boxes = owned.flatMap((i) => {
		const leaf = leaves[i]!;
		const f = frames.get(leaf.chartKey)!;
		if (!leaf.occurrencePath.includes('floor') || f.normal[1]! < 0.9) return [];
		const { uMin, uMax, vMin, vMax } = leaf.bounds;
		const at = (u: number, v: number, k: 0 | 2) => f.origin[k]! + u * f.uAxis[k]! + v * f.vAxis[k]!;
		const x = [at(uMin, vMin, 0), at(uMax, vMax, 0)].sort((a, b) => a - b);
		const z = [at(uMin, vMin, 2), at(uMax, vMax, 2)].sort((a, b) => a - b);
		return [{ i, x0: x[0]!, x1: x[1]!, z0: z[0]!, z1: z[1]!, area: leaf.coveredAreaM2, by: new Float64Array(16) }];
	});
	if (boxes.length)
		trace({
			beam: beams.sun(), corners: CASTERS, plaster: [...rig.shading.values()][0]!, reflections: 0, shifts: 16, count: 1 << 18, seed: 77,
			tell(shift, { surface, at, way }, rgb) {
				if (surface !== 'floor' || way !== 0) return;
				for (const box of boxes)
					if (at[0] >= box.x0 && at[0] < box.x1 && at[2] >= box.z0 && at[2] < box.z1) box.by[shift]! += rgb[1] / box.area;
			},
		});
	const checked = boxes.map((box) => {
		const values = pairs.map((p) => p.reverse.density[3 * box.i + 1]!);
		const by = [...box.by];
		const se = Math.sqrt(variance(values) / PAIRS + variance(by) / 16);
		return { estimate: mean(values), truth: mean(by), z: se > 0 ? (mean(values) - mean(by)) / se : 0 };
	});
	const work = (sample: typeof pairs) => {
		const total = (arm: 'point' | 'reverse') =>
			lit.reduce((s, i) => s + variance(sample.map((p) => p[arm].density[3 * i + 1]!)), 0) * median(sample.map((p) => p[arm].ms));
		return total('point') / total('reverse');
	};
	const boot = lit.length ? Array.from({ length: 1000 }, () => work(pairs.map(() => pairs[Math.floor(random() * PAIRS)]!))).sort((a, b) => a - b) : [];
	const interval = boot.length ? [boot[25]!, boot[974]!] : null;
	rows.push({
		source: kind,
		cells: rig.v1.mesh.cells.filter((c) => c.isLeaf).length,
		owned: owned.length,
		ownedWithLight: lit.length,
		excluded: reverse!.excluded,
		pointMs: median(pairs.map((p) => p.point.ms)),
		reverseMs: median(pairs.map((p) => p.reverse.ms)),
		pointQueries: median(pairs.map((p) => p.point.queries)),
		reverseQueries: median(pairs.map((p) => p.reverse.queries)),
		/** Cells whose sliver of light no point of any pair fell into. */
		missedByPoints: cells.filter((c) => c.mean === 0).length,
		againstPoints: { cells: cells.filter((c) => c.mean > 0).length, worstZ: Math.max(0, ...cells.filter((c) => c.mean > 0).map((c) => Math.abs(c.z))) },
		againstTruth: { cells: checked.length, worstZ: Math.max(0, ...checked.map((c) => Math.abs(c.z))), rmsZ: checked.length ? Math.sqrt(mean(checked.map((c) => c.z ** 2))) : 0, slivers: checked.filter((c) => c.truth < 1) },
		varianceTimesTime: lit.length ? { ratio: work(pairs), interval95: interval } : null,
		faster: interval ? interval[0]! > 1 : null,
	});
}
const result = { contract: 'c2-reverse/v2', scene: 'east cohort', pairs: PAIRS, samplesPerBatch: 16, batches: GATHER_BATCHES, rows };
writeFileSync(new URL('./c2-reverse-result.json', import.meta.url), `${JSON.stringify(result, (_, v) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(5)) : v), '\t')}\n`);
console.log(JSON.stringify(rows, null, 1));
