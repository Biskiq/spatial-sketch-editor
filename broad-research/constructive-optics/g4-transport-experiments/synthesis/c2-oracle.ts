// CP3C.2 · what the estimators say of the east cohort against light worked out independently.
// Run from apps/editor (`sun` and `sky` may run at the same time):
//   ../../node_modules/.bin/vite-node --config vitest.config.ts ../../broad-research/constructive-optics/g4-transport-experiments/synthesis/c2-oracle.ts sun
//
// Eight seeds that no design or pilot saw, eight replicates each. The probes are chosen from a
// design seed of their own before any of them is drawn. A replicate without light on a probe
// counts as zero. Streams of different estimators share nothing.
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import {
	buildEastCohortScene,
	buildEastRig,
} from '../../../../apps/editor/tests/lib/render/g4/c2-fixture';
import { createSkyCasterGuide } from '../../../../apps/editor/src/lib/render/g4/forward-aperture';
import type { ForwardSourceCandidate } from '../../../../apps/editor/src/lib/render/g4/forward-source-admission';
import {
	traceForwardRoot,
	validateForwardProducerBinding,
} from '../../../../apps/editor/src/lib/render/g4/forward-transport';
import { createGatheredLightSteps, GATHER_BATCHES } from '../../../../apps/editor/src/lib/render/g4/gathered-light';
import {
	buildPlanarReceiverIndex,
	integratePlanarWordsSteps,
} from '../../../../apps/editor/src/lib/render/g4/planar-integrator';
import {
	PlanarBranchHistory,
	PlanarOwnershipTracker,
	type PlanarOwnedWord,
} from '../../../../apps/editor/src/lib/render/g4/planar-ownership';
import { gatherSheetsSteps, isGatheredSource } from '../../../../apps/editor/src/lib/render/g4/receiver-gather';
import { projectSpectralBundle } from '../../../../apps/editor/src/lib/render/g4/wavelength-lanes';
import { drainSteps } from '../../../../apps/editor/src/lib/render/optics/cooperative';
import { beams, CASTERS, EVERYTHING, SKY, trace, underBlock, WAYS } from './c2-independent';

const kind = process.argv[2] === 'sky' ? 'sky' : 'sun';
const SEEDS = [9201, 9202, 9203, 9204, 9205, 9206, 9207, 9208];
const DESIGN_SEED = 777;
const REPLICATES = 8;
const ROOTS = Number(process.env.ROOTS ?? 8192);
const TRUTH_SHIFTS = 16;
const TRUTH_COUNT = Number(process.env.TRUTH ?? 1 << 18);
type V = readonly [number, number, number];

const candidate: ForwardSourceCandidate | undefined =
	kind === 'sky'
		? { kind: 'sky', sourceId: 'sky', storedGain: 1, field: { kind: 'lat-long-grid', ...SKY } }
		: undefined;

const clock = <T>(name: string, run: () => T): T => {
	const from = performance.now();
	const out = run();
	timings[name] = Math.round(performance.now() - from);
	console.error(`${kind} ${name} ${timings[name]} ms`);
	return out;
};
const timings: Record<string, number> = {};

const { scene, panePath, blockPath } = await buildEastCohortScene();
const guide =
	kind === 'sky'
		? createSkyCasterGuide([panePath, blockPath].map((path) => ((b) => ({ min: b.min.toArray(), max: b.max.toArray() }))(scene.occurrences.get(path)!.bounds)))
		: null;
const rig = buildEastRig(scene, 'spectral-first', {
	...(candidate ? { source: candidate } : {}),
	...(guide ? { skyCasterGuide: guide } : {}),
});
const source = rig.sun;
if (!isGatheredSource(source)) throw new Error('source');
const plaster = [...rig.shading.values()][0]!;

const leaves = rig.v1.mesh.cells.filter((c) => c.isLeaf).sort((a, b) => (a.cellId < b.cellId ? -1 : 1));
const placeOf = new Map(leaves.map((leaf, i) => [leaf.cellId, i]));
const L = leaves.length;
const W = WAYS.length;

/** The scored cells, found by where a point lies. */
const leafAt = (() => {
	const charts = new Map<string, { frame: (typeof rig.v1.patchBindings)[number]['frame']; floor: boolean; under: boolean; grid: Map<string, number[]> }>();
	const bound = new Map(rig.v1.patchBindings.map((b) => [b.chartKey, b]));
	const STEP = 0.1;
	for (const [i, leaf] of leaves.entries()) {
		const binding = bound.get(leaf.chartKey);
		if (!binding) continue;
		let chart = charts.get(leaf.chartKey);
		if (!chart) charts.set(leaf.chartKey, (chart = { frame: binding.frame, floor: leaf.occurrencePath.includes('floor'), under: binding.underDielectric === true, grid: new Map() }));
		const { uMin, uMax, vMin, vMax } = leaf.bounds;
		for (let a = Math.floor(uMin / STEP); a <= Math.floor(uMax / STEP); a++)
			for (let b = Math.floor(vMin / STEP); b <= Math.floor(vMax / STEP); b++) {
				const key = `${a},${b}`;
				const list = chart.grid.get(key);
				if (list) list.push(i);
				else chart.grid.set(key, [i]);
			}
	}
	const all = [...charts.values()];
	return (surface: 'floor' | 'plinth', p: V, n: V): number => {
		// The plinth's top has cells under the block and around it, and their boxes overlap.
		const covered = surface === 'plinth' && n[1] > 0.5 && underBlock(p);
		for (const { frame: f, floor, under, grid } of all) {
			if (floor !== (surface === 'floor') || under !== covered) continue;
			if (f.normal[0]! * n[0] + f.normal[1]! * n[1] + f.normal[2]! * n[2] < 0.999) continue;
			const q = [p[0] - f.origin[0]!, p[1] - f.origin[1]!, p[2] - f.origin[2]!];
			const off = (a: ArrayLike<number>) => q[0]! * a[0]! + q[1]! * a[1]! + q[2]! * a[2]!;
			if (Math.abs(off(f.normal)) > 1e-6) continue;
			const [u, v] = [off(f.uAxis), off(f.vAxis)];
			for (const i of grid.get(`${Math.floor(u / STEP)},${Math.floor(v / STEP)}`) ?? []) {
				const b = leaves[i]!.bounds;
				if (u >= b.uMin && u <= b.uMax && v >= b.vMin && v <= b.vMax) return i;
			}
		}
		return -1;
	};
})();

/** Light by replicate, cell and way. The extra ways hold what the two ownership rules would take, by way too. */
const [EXACT, BROAD] = [W, 2 * W];
const SLOTS = 3 * W;
const field = (replicates: number) => new Float64Array(replicates * L * SLOTS * 3);
const add = (into: Float64Array, r: number, leaf: number, way: number, rgb: ArrayLike<number>, scale = 1) => {
	const at = ((r * L + leaf) * SLOTS + way) * 3;
	for (let c = 0; c < 3; c++) into[at + c]! += rgb[c]! * scale;
};

/** Forward photons, told apart by what they met. */
function forward(name: string, roots: number, seeds: readonly number[], guard: boolean, gathers: { sheets: boolean; reflected?: boolean }) {
	const out = field(seeds.length * REPLICATES);
	let unresolved = 0;
	for (const [s, seed] of seeds.entries()) {
		const { ctx } = rig.makeContext(`c2-oracle-${name}-${kind}-${seed}`, REPLICATES, roots, guard, gathers);
		for (let r = 0; r < REPLICATES; r++) {
			const binding = validateForwardProducerBinding(ctx, `r${r}`, 0, roots);
			if (!binding.ok) throw new Error(binding.message);
			for (let o = 0; o < roots; o++) {
				const history = new PlanarBranchHistory();
				const owner = new PlanarOwnershipTracker(rig.ownedPlanarWords as PlanarOwnedWord[]);
				const ways: { way: number; exact: boolean; broad: boolean }[] = [];
				const { rawHistory, stats } = traceForwardRoot(ctx, `r${r}`, o, binding, undefined, (event) => {
					if (event.kind === 'opaque' && event.deposited) {
						const met = history.current();
						const opaque = met.filter((e) => e.kind === 'opaque').length;
						const first = met[0];
						const straight = first?.kind === 'sheet' && first.outcome === 'transmit';
						const exact = owner.classification(event.insidePaths).owned;
						const entry = met.findIndex((e) => e.kind === 'dielectric' && e.side === 'front' && e.event === 'transmission');
						const way = opaque
							? first?.kind === 'sheet' && met.length === 2 && met[1]!.kind === 'opaque' ? 3 : 4
							: first?.kind === 'sheet' && met.length === 1 ? (straight ? 0 : 5) : exact ? 1 : 2;
						ways.push({ way, exact, broad: straight && entry > 0 });
					}
					history.observe(event);
					owner.observe(event);
				});
				if (stats.unresolved) unresolved++;
				const sinks = rawHistory.sink.filter((sink) => sink.payload.kind !== 'no-deposit');
				if (sinks.length !== ways.length) throw new Error('deposits');
				for (const [k, sink] of sinks.entries()) {
					if (sink.payload.kind !== 'spectral-bundle') throw new Error('payload');
					const place = rig.domain.resolvePoint(sink.address, sink.domainKey);
					if (!place.ok) throw new Error(place.message);
					const leaf = placeOf.get(place.support.leafId)!;
					const rgb = projectSpectralBundle(sink.payload);
					const { way, exact, broad } = ways[k]!;
					add(out, s * REPLICATES + r, leaf, way, rgb, 1 / roots);
					if (exact) add(out, s * REPLICATES + r, leaf, EXACT + way, rgb, 1 / roots);
					if (broad) add(out, s * REPLICATES + r, leaf, BROAD + way, rgb, 1 / roots);
				}
			}
		}
	}
	return { out, unresolved };
}

function gathered(name: number, reflected: boolean) {
	const out = new Float64Array(SEEDS.length * GATHER_BATCHES * L * 3);
	const sheets = drainSteps(gatherSheetsSteps(scene, [source]));
	for (const [s, seed] of SEEDS.entries()) {
		const light = drainSteps(
			createGatheredLightSteps({
				ctx: { scene },
				mesh: rig.v1.mesh,
				bindings: rig.v1.patchBindings,
				leafPatchKeys: rig.v1.leafPatchKeys,
				sheets,
				sources: [source as never],
				seed: seed * 16 + name,
				shadingByMaterialId: rig.shading,
				...(reflected ? { reflected: { sourceIds: new Set([source.sourceId]), shading: rig.shading } } : {}),
			}),
		);
		light.ask(GATHER_BATCHES, 16);
		drainSteps(light.finishSteps() as Generator<void, void, void>);
		const { batches } = light.read(source.sourceId)!;
		for (let b = 0; b < GATHER_BATCHES; b++)
			for (const [i, id] of light.cellIds.entries())
				for (let c = 0; c < 3; c++)
					out[((s * GATHER_BATCHES + b) * L + placeOf.get(id)!) * 3 + c] = batches.sums[(b * L + i) * 3 + c]! / batches.roots[b]!;
		light.release();
	}
	return out;
}

function planar() {
	const out = new Float64Array(SEEDS.length * REPLICATES * L * 3);
	const index = buildPlanarReceiverIndex(rig.v1.mesh, rig.v1.patchBindings, rig.v1.leafPatchKeys);
	for (const [s, seed] of SEEDS.entries()) {
		const result = drainSteps(
			integratePlanarWordsSteps({ scene, index, dispatch: rig.dispatch, sources: [source], replicates: REPLICATES, seed: seed * 16 + 3, draws: { distantSmooth: 8 } }),
		).get(source.sourceId);
		if (!result) return null;
		for (let r = 0; r < REPLICATES; r++)
			for (const [i, id] of index.leafIds.entries())
				for (let c = 0; c < 3; c++)
					out[((s * REPLICATES + r) * L + placeOf.get(id)!) * 3 + c] = result.replicateExtensive[(r * L + i) * 3 + c]!;
	}
	return out;
}

/* Probes, before anything that is judged on them. */
const pilot = clock('design', () => forward('design', 2048, [DESIGN_SEED], false, { sheets: false }));
const seen = leaves.map((_, i) => {
	let [caustic, total] = [0, 0];
	for (let r = 0; r < REPLICATES; r++)
		for (let w = 0; w < W; w++) {
			const l = pilot.out[((r * L + i) * SLOTS + w) * 3 + 1]!;
			total += l;
			if (w === 1 || w === 2) caustic += l;
		}
	return { i, caustic, total };
});
const byCaustic = seen.filter((s) => s.caustic > 0).sort((a, b) => b.caustic - a.caustic);
const spreadOut = <T>(list: readonly T[], n: number) =>
	Array.from({ length: Math.min(n, list.length) }, (_, k) => list[Math.floor(((k + 0.5) * list.length) / Math.min(n, list.length))]!);
const dark = seen.filter((s) => s.caustic === 0);
const probes = [
	...byCaustic.slice(0, 8).map((s) => ({ ...s, chosen: 'bright' })),
	...spreadOut(byCaustic.slice(8), 8).map((s) => ({ ...s, chosen: 'spread' })),
	...spreadOut(dark, 8).map((s) => ({ ...s, chosen: 'unseen' })),
];

/* Light worked out independently. */
const truth = { mean: new Float64Array(L * W * 3), by: new Float64Array(TRUTH_SHIFTS * L * W * 3) };
let missedLeaf = 0;
const record = (keep: (way: number) => boolean) => (shift: number, arrival: { surface: 'floor' | 'plinth'; at: V; normal: V; way: number }, rgb: V) => {
	if (!keep(arrival.way)) return;
	const leaf = leafAt(arrival.surface, arrival.at, arrival.normal);
	if (leaf < 0) {
		missedLeaf += Math.abs(rgb[1]) / TRUTH_SHIFTS;
		return;
	}
	const at = ((shift * L + leaf) * W + arrival.way) * 3;
	for (let c = 0; c < 3; c++) truth.by[at + c]! += rgb[c]!;
};
const beam = beams[kind]();
const direct = clock('truth-before-plaster', () =>
	trace({ beam, corners: CASTERS, plaster, reflections: 0, shifts: TRUTH_SHIFTS, count: TRUTH_COUNT, seed: 31, tell: record((way) => way < 3 || way === 5) }));
const after = clock('truth-after-plaster', () =>
	trace({ beam, corners: EVERYTHING, plaster, reflections: 6, shifts: TRUTH_SHIFTS, count: 2 * TRUTH_COUNT, seed: 32, tell: record((way) => way === 3 || way === 4) }));

/* The estimators. */
const everything = clock('forward-everything', () => forward('all', ROOTS, SEEDS, false, { sheets: false }));
const besideGather = clock('forward-beside-gather', () => forward('beside', ROOTS, SEEDS, false, { sheets: true, reflected: kind === 'sun' }));
const guarded = rig.ownedPlanarWords.length
	? clock('forward-guarded', () => forward('guarded', ROOTS, SEEDS, true, { sheets: true, reflected: kind === 'sun' }))
	: null;
const gatherDirect = clock('gather-direct', () => gathered(1, false));
const gatherBoth = kind === 'sun' ? clock('gather-both', () => gathered(2, true)) : gatherDirect;
const words = rig.ownedPlanarWords.length ? clock('planar', planar) : null;

/* Comparison. */
type Score = (replicate: number, leaf: number, channel: number) => number;
const R = SEEDS.length * REPLICATES;
const stats = (values: readonly number[]) => {
	const mean = values.reduce((a, b) => a + b, 0) / values.length;
	const ss = values.reduce((a, b) => a + (b - mean) ** 2, 0);
	return { mean, se: Math.sqrt(ss / (values.length * (values.length - 1))) };
};
const plain = (from: Float64Array): Score => (r, i, c) => from[(r * L + i) * 3 + c]!;
const ways = (from: Float64Array, ...of: number[]): Score => (r, i, c) =>
	of.reduce((sum, w) => sum + from[((r * L + i) * SLOTS + w) * 3 + c]!, 0);
const sum = (...of: Score[]): Score => (r, i, c) => of.reduce((total, f) => total + f(r, i, c), 0);
const less = (a: Score, b: Score): Score => (r, i, c) => a(r, i, c) - b(r, i, c);
const EVERY = WAYS.map((_, w) => w);
const taken = (rule: number) => EVERY.map((w) => rule + w);
// Without an owned word the photons cannot tell its light from that of other solids.
const apart = rig.ownedPlanarWords.length > 0;
const tests: { name: string; score: Score; ways: number[]; role: 'implemented' | 'experiment'; rest?: Score }[] = [
	...WAYS.flatMap((way, w) => {
		if (w === 1 && !apart) return [];
		const of = w === 2 && !apart ? [1, 2] : [w];
		return [{ name: `forward:${way}`, score: ways(everything.out, ...of), ways: of, role: 'implemented' as const }];
	}),
	{ name: 'gather:direct', score: plain(gatherDirect), ways: [0, 5], role: 'implemented' },
	...(kind === 'sun' ? [{ name: 'gather:direct+reflected', score: plain(gatherBoth), ways: [0, 3, 5], role: 'implemented' as const }] : []),
	{ name: 'whole:forward', score: ways(everything.out, ...EVERY), ways: EVERY, role: 'implemented' },
	{ name: 'whole:resident-stochastic', score: sum(ways(besideGather.out, ...EVERY), plain(gatherBoth)), rest: ways(besideGather.out, ...EVERY), ways: EVERY, role: 'implemented' },
	...(words && guarded
		? [
				{ name: 'planar', score: plain(words), ways: [1], role: 'implemented' as const },
				{ name: 'whole:resident-integrated', score: sum(ways(guarded.out, ...EVERY), plain(gatherBoth), plain(words)), rest: ways(guarded.out, ...EVERY), ways: EVERY, role: 'implemented' as const },
				{ name: 'subset:exact', score: sum(less(ways(besideGather.out, ...EVERY), ways(besideGather.out, ...taken(EXACT))), plain(gatherBoth), plain(words)), rest: less(ways(besideGather.out, ...EVERY), ways(besideGather.out, ...taken(EXACT))), ways: EVERY, role: 'experiment' as const },
				{ name: 'subset:broad', score: sum(less(ways(besideGather.out, ...EVERY), ways(besideGather.out, ...taken(BROAD))), plain(gatherBoth), plain(words)), rest: less(ways(besideGather.out, ...EVERY), ways(besideGather.out, ...taken(BROAD))), ways: EVERY, role: 'experiment' as const },
			]
		: []),
];
/** Where a two-sided t of 63 degrees of freedom leaves `p` outside; close enough for bounds. */
const critical = (p: number) => {
	let [a, b] = [0, 20];
	const tail = (x: number) => {
		// Simpson over the density of t(63).
		const n = 4000;
		const h = (60 - x) / n;
		const f = (t: number) => (1 + (t * t) / 63) ** -32;
		let s = f(x) + f(60);
		for (let k = 1; k < n; k++) s += f(x + k * h) * (k % 2 ? 4 : 2);
		return (2 * s * h) / 3 / 2.496715; // B(1/2, 63/2)·√63
	};
	for (let k = 0; k < 60; k++) {
		const m = (a + b) / 2;
		if (tail(m) > p) a = m;
		else b = m;
	}
	return a;
};
const truthAt = (leaf: readonly number[], of: readonly number[], c: number) =>
{
	const values = Array.from({ length: TRUTH_SHIFTS }, (_, s) =>
		leaf.reduce((total, i) => total + of.reduce((t, w) => t + truth.by[((s * L + i) * W + w) * 3 + c]!, 0), 0),
	);
	return { ...stats(values), carried: carried(values) };
};
const regions = {
	floor: leaves.flatMap((leaf, i) => (leaf.occurrencePath.includes('floor') ? [i] : [])),
	plinth: leaves.flatMap((leaf, i) => (leaf.occurrencePath.includes('plinth') ? [i] : [])),
};
/**
 * How many values carry a mean: `n` alike count as `n`, one among zeros as one. Below half of
 * them the spread says too little of the error, and the cell is limited rather than judged.
 * In a sum that goes for the photons alone: steady integrals beside them hide what they missed.
 */
const carried = (values: readonly number[]) => {
	const total = values.reduce((t, v) => t + Math.abs(v), 0);
	return total ? total ** 2 / values.reduce((t, v) => t + v * v, 0) : 0;
};
const sound = (c: { carried: number; truthCarried: number }) => c.carried >= R / 2 && c.truthCarried >= TRUTH_SHIFTS / 2;
const compare = (test: (typeof tests)[number], cells: readonly number[]) =>
	[0, 1, 2].map((c) => {
		const values = Array.from({ length: R }, (_, r) => cells.reduce((t, i) => t + test.score(r, i, c), 0));
		const est = stats(values);
		const ref = truthAt(cells, test.ways, c);
		const se = Math.hypot(est.se, ref.se);
		return {
			estimate: est.mean,
			se: est.se,
			truth: ref.mean,
			truthSe: ref.se,
			lit: values.filter((v) => v !== 0).length,
			carried: Math.min(
				carried(values),
				test.rest ? carried(Array.from({ length: R }, (_, r) => cells.reduce((t, i) => t + test.rest!(r, i, c), 0))) : Infinity,
			),
			truthCarried: ref.carried,
			z: se > 0 ? (est.mean - ref.mean) / se : null,
		};
	});
/**
 * One seed is what a solve has: eight replicates. How often its own standard error covers the truth
 * is asked of the cells that all seeds together can judge.
 */
const T7 = 3.499; // Two-sided 1 % of Student's t with seven degrees of freedom.
const ofSeed = (test: (typeof tests)[number], seed: number, s: number) => {
	let [compared, outside, silent] = [0, 0, 0];
	const relative: number[] = [];
	for (const probe of probes) {
		if (!compare(test, [probe.i]).every(sound)) continue;
		for (let c = 0; c < 3; c++) {
			const { mean, se } = stats(Array.from({ length: REPLICATES }, (_, r) => test.score(s * REPLICATES + r, probe.i, c)));
			const ref = truthAt([probe.i], test.ways, c);
			compared++;
			if (se === 0) silent++;
			else if (Math.abs(mean - ref.mean) > T7 * Math.hypot(se, ref.se)) outside++;
			if (ref.mean) relative.push(se / Math.abs(ref.mean));
		}
	}
	const region = (cells: readonly number[]) => {
		const { mean, se } = stats(Array.from({ length: REPLICATES }, (_, r) => cells.reduce((t, i) => t + test.score(s * REPLICATES + r, i, 1), 0)));
		return { mean, se };
	};
	return { seed, comparisons: compared, outside, withoutSpread: silent, medianRelativeSe: relative.sort((a, b) => a - b)[relative.length >> 1] ?? null, green: Object.fromEntries(Object.entries(regions).map(([name, cells]) => [name, region(cells)])) };
};
const report = tests.map((test) => {
	const at = probes.map((probe) => {
		const channels = compare(test, [probe.i]);
		return { cell: leaves[probe.i]!.cellId, chosen: probe.chosen, status: channels.every(sound) ? 'judged' : channels.every((c) => c.lit === 0) && channels.every((c) => c.truth === 0) ? 'dark' : 'limited', channels };
	});
	const total = Object.fromEntries(Object.entries(regions).map(([name, cells]) => [name, compare(test, cells)]));
	const judgedCells = at.filter((p) => p.status === 'judged');
	const [ofCells, ofRegions] = [judgedCells.flatMap((p) => p.channels), Object.values(total).flat().filter(sound)];
	// One family of comparisons shares its chance of a false alarm, whichever account they are in.
	const bound = critical(0.01 / Math.max(1, ofCells.length + ofRegions.length));
	const account = (channels: typeof ofCells) => {
		const worst = Math.max(0, ...channels.map((c) => Math.abs(c.z ?? 0)));
		return {
			comparisons: channels.length,
			worst,
			rms: channels.length ? Math.sqrt(channels.reduce((s, c) => s + (c.z ?? 0) ** 2, 0) / channels.length) : null,
			// Nothing was compared, so nothing agrees.
			agrees: channels.length ? worst <= bound : null,
		};
	};
	return {
		name: test.name,
		role: test.role,
		bound,
		cells: { judged: judgedCells.length, limited: at.filter((p) => p.status === 'limited').length, dark: at.filter((p) => p.status === 'dark').length, rgb: account(ofCells) },
		/** Totals of the floor and the plinth, by channel: they say nothing of where the light lies. */
		regionalTotals: { judged: Object.values(total).filter((channels) => channels.every(sound)).length, of: Object.keys(total).length, rgb: account(ofRegions) },
		seeds: SEEDS.map((seed, s) => ofSeed(test, seed, s)),
		probes: at,
		regions: total,
	};
});
/**
 * What a part's own integral in its place saves, by channel, from the same draws. The variance is that
 * of eight replicates, as one solve has them, with the covariance of both parts within a stream. The
 * spread only compares arms that estimate the same light, so the two means are held against each other
 * first; where they differ the arm is another estimate, and only its distance to the truth counts.
 */
const rowsOf = [...probes.map((p) => ({ name: leaves[p.i]!.cellId, cells: [p.i] })), ...Object.entries(regions).map(([name, cells]) => ({ name, cells }))];
type Part = { readonly arm: string; readonly taken: Score; readonly put: Score | null; readonly from: Score };
const beside = ways(besideGather.out, ...EVERY);
const parts: Part[] = [
	...(words
		? ([['exact', EXACT], ['broad', BROAD]] as const).map(([rule, at]) => ({ arm: `ownership:${rule}`, taken: ways(besideGather.out, ...taken(at)), put: plain(words), from: sum(beside, plain(gatherBoth)) }))
		: []),
	// Their own means in their place: the share of the spread that each part has, and no saving.
	{ arm: 'mean:forward', taken: beside, put: null, from: sum(beside, plain(gatherBoth)) },
	{ arm: 'mean:gather', taken: plain(gatherBoth), put: null, from: sum(beside, plain(gatherBoth)) },
	{ arm: 'mean:forward+gather', taken: sum(beside, plain(gatherBoth)), put: null, from: sum(beside, plain(gatherBoth)) },
];
const substitution = parts.map(({ arm, taken: part, put, from }) => ({
	arm,
	rows: rowsOf.map(({ name, cells }) => ({
		name,
		channels: [0, 1, 2].map((c) => {
			const values = (score: Score) => Array.from({ length: R }, (_, r) => cells.reduce((t, i) => t + score(r, i, c), 0));
			const [all, own] = [values(from), values(part)];
			// Within a seed, so that no difference between seeds counts as spread of a stream.
			const within = (a: readonly number[], b: readonly number[]) => {
				let total = 0;
				for (let s = 0; s < SEEDS.length; s++) {
					const [x, y] = [a, b].map((v) => v.slice(s * REPLICATES, (s + 1) * REPLICATES));
					const [mx, my] = [stats(x!).mean, stats(y!).mean];
					total += x!.reduce((t, v, r) => t + (v - mx) * (y![r]! - my), 0) / (REPLICATES * (REPLICATES - 1));
				}
				return total / SEEDS.length;
			};
			const [before, ofPart, covariance] = [within(all, all), within(own, own), within(all, own)];
			const placed = put && values(put);
			const gap = placed && [stats(placed), stats(own)];
			const z = gap && (Math.hypot(gap[0]!.se, gap[1]!.se) > 0 ? (gap[0]!.mean - gap[1]!.mean) / Math.hypot(gap[0]!.se, gap[1]!.se) : gap[0]!.mean === gap[1]!.mean ? 0 : null);
			return {
				variance: before,
				taken: ofPart,
				covariance,
				left: Math.max(0, before + ofPart - 2 * covariance) + (placed ? within(placed, placed) : 0),
				...(gap ? { means: { put: gap[0]!.mean, sampled: gap[1]!.mean, z, sameLight: z !== null && Math.abs(z) <= 4 && carried(own) >= R / 2 } } : {}),
			};
		}),
	})),
}));
/** What is left for the photons once a rule took its part: by way, on the green of both regions. */
const survivors = ([['exact', EXACT], ['broad', BROAD]] as const).map(([rule, at]) => ({
	rule,
	regions: Object.fromEntries(
		Object.entries(regions).map(([name, cells]) => [
			name,
			Object.fromEntries(
				WAYS.map((way, w) => {
					const left = stats(Array.from({ length: R }, (_, r) => cells.reduce((t, i) => t + less(ways(besideGather.out, w), ways(besideGather.out, at + w))(r, i, 1), 0)));
					return [way, { mean: left.mean, se: left.se }];
				}),
			),
		]),
	),
}));

const result = {
	contract: 'c2-oracle/v3',
	source: kind,
	command: `vite-node synthesis/c2-oracle.ts ${kind}`,
	seeds: SEEDS,
	designSeed: DESIGN_SEED,
	replicatesPerSeed: REPLICATES,
	rootsPerReplicate: ROOTS,
	truth: { shifts: TRUTH_SHIFTS, raysPerShift: [TRUTH_COUNT, 2 * TRUTH_COUNT], droppedGreenPower: [direct.dropped, after.dropped], outsideCells: missedLeaf },
	ownedWords: rig.ownedPlanarWords.length,
	unresolvedRoots: { everything: everything.unresolved, besideGather: besideGather.unresolved, guarded: guarded?.unresolved ?? null },
	timings,
	tests: report,
	substitution,
	survivors,
};
writeFileSync(process.env.OUT ?? new URL(`./c2-oracle-${kind}.json`, import.meta.url), `${JSON.stringify(result, (_, v) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(6)) : v), '\t')}\n`);
const say = (a: { comparisons: number; worst: number; agrees: boolean | null }) => `${a.comparisons} rgb worst ${a.worst.toFixed(2)} ${a.agrees === null ? 'none' : a.agrees ? 'agrees' : 'DISAGREES'}`;
for (const t of report) {
	const f = t.regions.floor![1]!;
	const p = t.regions.plinth![1]!;
	console.log(`${t.name.padEnd(28)} cells ${String(t.cells.judged).padStart(2)} judged ${t.cells.limited} limited ${t.cells.dark} dark, ${say(t.cells.rgb)} | totals ${t.regionalTotals.judged}/${t.regionalTotals.of}, ${say(t.regionalTotals.rgb)} | bound ${t.bound.toFixed(2)} | R8 outside ${t.seeds.map((own) => `${own.outside}/${own.comparisons}`).join(' ')} | floor ${f.estimate.toPrecision(5)}±${f.se.toPrecision(2)} vs ${f.truth.toPrecision(5)}±${f.truthSe.toPrecision(2)} | plinth ${p.estimate.toPrecision(5)}±${p.se.toPrecision(2)} vs ${p.truth.toPrecision(5)}±${p.truthSe.toPrecision(2)}`);
}
console.log(JSON.stringify({ truth: result.truth, unresolved: result.unresolvedRoots, words: result.ownedWords }));
