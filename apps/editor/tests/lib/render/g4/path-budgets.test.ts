/** G4 WS9 B2 · fixed numbers of paths for each source and glass object. */
import { describe, expect, it } from 'vitest';
import { createSceneApertureFromBounds } from '$lib/render/g4/forward-aperture';
import { sampleForwardEmission, sampleForwardEmissionWithGuide } from '$lib/render/g4/forward-emission';
import { admitForwardSources, type ForwardSourceCandidate } from '$lib/render/g4/forward-source-admission';
import { createGeometryLaunchGuide, type LaunchBoxGeometry } from '$lib/render/g4/launch-guide';
import {
	PATH_CYCLE,
	budgetOfAims,
	choosePathBudget,
	evenPathBudget,
	pathAim,
	pathDraws,
	pathSeed,
	pathShares,
	plannedAims,
	validPathBudget,
	validPlannedAims,
	type PathBudget,
} from '$lib/render/g4/path-budgets';

const APERTURE = createSceneApertureFromBounds({ min: [-4, -4, -4], max: [4, 4, 4] });
const box = (name: string, min: LaunchBoxGeometry['min'], max: LaunchBoxGeometry['max']) => ({
	targetId: name,
	occurrencePath: `scene/${name}`,
	min,
	max,
});
const NEAR = box('near', [-0.5, -1, -0.5], [0.5, -0.5, 0.5]);
const LOW = box('low', [-0.2, -2, -0.2], [0.9, -1.8, 0.4]);
const DISTANT = box('distant', [3, -3.5, 3], [3.5, -2.5, 3.1]);

const SOURCES = [
	{ kind: 'distant', cone: { kind: 'cone', direction: [2 / 7, 6 / 7, 3 / 7], angularRadius: 0.02 }, irradiance: [10, 10, 10] },
	{ kind: 'sky', field: { kind: 'uniform', radiance: [1, 1, 1] } },
	{ kind: 'point', light: { kind: 'point', key: 'p', position: [0, 2, 0], intensity: [5, 5, 5] } },
	{ kind: 'rect', emitter: { kind: 'rect', center: [0, 2, 0], u: [0.5, 0, 0], v: [0, 0, 0.5] }, radiance: [2, 2, 2] },
] as const;

function admitted(source: (typeof SOURCES)[number]) {
	const candidate = { ...source, sourceId: source.kind } as unknown as ForwardSourceCandidate;
	return admitForwardSources([candidate]).admitted[0]!;
}

function guideOf(boxes: readonly LaunchBoxGeometry[]) {
	const guide = createGeometryLaunchGuide({ supportKey: 'support', boxes });
	if (!guide.ok) throw new Error(guide.issues[0]!.message);
	return guide.value;
}

const uniformsOf = (draws: ReturnType<typeof pathDraws>) => ({
	pos1: draws.launch('source-position-u'),
	pos2: draws.launch('source-position-v'),
	dir1: draws.launch('source-direction-u'),
	dir2: draws.launch('source-direction-v'),
	choice: draws.launch('proposal-choice'),
	fallback: draws.launch('launch-fallback'),
});

/** Launches of `count` ordinals; idle ones are `null`. */
function launches(
	source: ReturnType<typeof admitted>,
	boxes: readonly LaunchBoxGeometry[],
	slots: Readonly<Record<string, number>>,
	count: number,
	replicate = 'r0',
) {
	const guide = guideOf(boxes);
	const budget: PathBudget = {
		stream: 'test',
		cycle: 1024,
		general: 256,
		aimed: guide.boxes.map(({ targetId }) => slots[targetId]!),
	};
	expect(validPathBudget(budget)).toBe(true);
	return Array.from({ length: count }, (_, ordinal) => {
		const aim = pathAim(budget, ordinal);
		if (!aim) return null;
		const target = aim.box < 0 ? '' : guide.boxes[aim.box]!.targetId;
		const draws = pathDraws(pathSeed('test', source.sourceId, replicate, target), aim.index, {
			replicateId: replicate,
			ordinal,
		});
		const sample = sampleForwardEmissionWithGuide(source, APERTURE, uniformsOf(draws), guide, {
			box: aim.box,
			shares: pathShares(budget),
		});
		return { name: `${target}#${aim.index}`, sample };
	});
}

function crosses({ min, max }: LaunchBoxGeometry, o: readonly number[], w: readonly number[]) {
	let near = 0;
	let far = Infinity;
	for (let axis = 0; axis < 3; axis++) {
		const a = (min[axis]! - o[axis]!) / w[axis]!;
		const b = (max[axis]! - o[axis]!) / w[axis]!;
		near = Math.max(near, Math.min(a, b));
		far = Math.min(far, Math.max(a, b));
	}
	return near <= far;
}

describe('a budget of paths', () => {
	it('gives each aim its slots, once, in every cycle', () => {
		const budget: PathBudget = { stream: 's', cycle: 64, general: 16, aimed: [8, 0, 32] };
		const seen = new Map<number, number[]>();
		let idle = 0;
		for (let ordinal = 0; ordinal < 192; ordinal++) {
			const aim = pathAim(budget, ordinal);
			if (!aim) idle++;
			else seen.set(aim.box, [...(seen.get(aim.box) ?? []), aim.index]);
		}
		expect(idle).toBe(3 * 8);
		expect([...seen.keys()]).toEqual([-1, 0, 2]);
		for (const [target, count] of [[-1, 48], [0, 24], [2, 96]] as const)
			expect(seen.get(target)).toEqual(Array.from({ length: count }, (_, i) => i));
	});

	it('spends no more than a cycle, and never leaves a box without paths', () => {
		for (const boxes of [0, 1, 3, 8, 100, 1000]) {
			const even = evenPathBudget('s', PATH_CYCLE, boxes)!;
			expect(validPathBudget(even)).toBe(true);
			expect(even.general).toBeGreaterThanOrEqual(PATH_CYCLE / 4);
			const evidence = Array.from({ length: boxes + 1 }, (_, i) => ({ noise: i === 2 ? 1e6 : i % 3, work: 40 }));
			const chosen = choosePathBudget({ stream: 't', pilot: even, evidence })!;
			expect(validPathBudget(chosen.budget)).toBe(true);
			expect(chosen.budget.general).toBeGreaterThanOrEqual(PATH_CYCLE / 4);
			expect(Math.min(1, ...chosen.budget.aimed)).toBe(1);
			if (boxes === 100) {
				expect(chosen.budget.aimed[1]).toBeGreaterThan(8 * chosen.budget.aimed[5]!);
				expect(chosen.noiseRatio).toBeLessThan(0.2);
			}
			const names = even.aimed.map((_, i) => `b${i}`);
			const planned = plannedAims(chosen.budget, names);
			expect(validPlannedAims(planned)).toBe(true);
			expect(budgetOfAims(planned, names)).toEqual(chosen.budget);
			expect(budgetOfAims(planned, [...names, 'new'])).toBeNull();
		}
		expect(evenPathBudget('s', PATH_CYCLE, 4000)).toBeNull();
	});

	it('draws even, separate numbers that only the name of a path decides', () => {
		const seed = pathSeed('s', 'sun', 'r0', 'pane');
		const n = 40_000;
		const sums = [0, 0, 0, 0];
		const words = new Set<number>();
		for (let i = 0; i < n; i++) {
			const draws = pathDraws(seed, i, { replicateId: 'r0', ordinal: i + 7 });
			const [u, v, w] = [draws.launch('wavelength'), draws.bounce(0, 'fresnel'), draws.bounce(0, 'fresnel', { lane: 1 })];
			words.add(u);
			sums[0]! += u;
			sums[1]! += u * u;
			sums[2]! += (u - 0.5) * (v - 0.5);
			sums[3]! += (v - 0.5) * (w - 0.5);
		}
		expect(words.size).toBeGreaterThan(n - 5);
		expect(Math.abs(sums[0]! / n - 1 / 2)).toBeLessThan(4 / Math.sqrt(12 * n));
		expect(Math.abs(sums[1]! / n - 1 / 3)).toBeLessThan(4 * Math.sqrt(4 / 45 / n));
		for (const k of [2, 3]) expect(Math.abs(sums[k]! / n)).toBeLessThan(4 / (12 * Math.sqrt(n)));
		const at = (stream: string, replicate: string) =>
			pathDraws(pathSeed(stream, 'sun', replicate, 'pane'), 3, { replicateId: replicate, ordinal: 0 }).launch('wavelength');
		expect(new Set([at('s', 'r0'), at('t', 'r0'), at('s', 'r1')]).size).toBe(3);
	});
});

describe.each(SOURCES.map((source) => [source.kind, source] as const))('light of a %s source', (_, spec) => {
	const source = admitted(spec);

	it('has the same power, in all and through each box, however the paths are shared out', () => {
		const boxes = [NEAR, LOW, DISTANT];
		const count = 64 * 1024;
		const budgeted = launches(source, boxes, { near: 512, low: 128, distant: 16 }, count);
		const plain = Array.from({ length: count }, (_, i) => {
			const u = uniformsOf(pathDraws([1, 2], i, { replicateId: 'p', ordinal: i }));
			return sampleForwardEmission(source, APERTURE, u.pos1, u.pos2, u.dir1, u.dir2, u.choice);
		});
		const estimate = (samples: readonly (typeof plain[number] | null)[], through?: LaunchBoxGeometry) => {
			let sum = 0;
			let squares = 0;
			for (const sample of samples) {
				if (!sample || (through && !crosses(through, sample.origin, sample.direction))) continue;
				sum += sample.scoreRgb[0];
				squares += sample.scoreRgb[0] ** 2;
			}
			const mean = sum / count;
			return { mean, variance: Math.max(0, squares / count - mean * mean) / count };
		};
		const samples = budgeted.map((launch) => launch?.sample ?? null);
		for (const through of [undefined, ...boxes]) {
			const a = estimate(samples, through);
			const b = estimate(plain, through);
			expect(b.mean).toBeGreaterThan(0);
			expect(Math.abs(a.mean - b.mean)).toBeLessThan(4 * Math.sqrt(a.variance + b.variance) + 1e-9 * b.mean);
		}
		expect(estimate(samples, NEAR).variance).toBeLessThan(estimate(plain, NEAR).variance);
	});

	it('keeps every path that misses a new pane, to the bit', () => {
		const slots = { near: 256, low: 128, distant: 64 };
		const before = launches(source, [NEAR, LOW], slots, 4096);
		const after = new Map(
			launches(source, [DISTANT, NEAR, LOW], slots, 4096).flatMap((l) => (l ? [[l.name, l.sample]] : [])),
		);
		let kept = 0;
		let met = 0;
		for (const launch of before) {
			if (!launch) continue;
			const now = after.get(launch.name)!;
			expect(now.origin).toEqual(launch.sample.origin);
			expect(now.direction).toEqual(launch.sample.direction);
			if (crosses(DISTANT, now.origin, now.direction)) {
				met++;
				expect(now.scoreRgb[0]).toBeLessThan(launch.sample.scoreRgb[0]);
			} else {
				kept++;
				expect(now.scoreRgb).toEqual(launch.sample.scoreRgb);
			}
		}
		expect(kept).toBeGreaterThan(2000);
		expect(met).toBeLessThan(kept / 20);
	});
});

describe('path seeds', () => {
	it('take both words from the digest, so that every source, replicate and aim has its own', () => {
		const names = Array.from({ length: 2000 }, (_, i) => `lamp-${String(i * 43).padStart(6, '0')}`);
		const seeds = [
			...names.map((name) => pathSeed('run:production', name, 'r0', '')),
			...Array.from({ length: 2000 }, (_, i) => pathSeed(`run-${i}:production`, 'sun', 'r0', '')),
			...Array.from({ length: 8 }, (_, i) => pathSeed('run:production', 'sun', `r${i}`, 'orb')),
		];
		for (const word of [0, 1] as const) {
			const words = seeds.map((seed) => seed[word]);
			expect(words.every((w) => Number.isInteger(w) && w >= 0 && w < 2 ** 32)).toBe(true);
			// Two of 4,008 random words meet about once in 500 such sets.
			expect(new Set(words).size).toBeGreaterThan(words.length - 2);
			for (let bit = 0; bit < 32; bit++) {
				const share = words.filter((w) => (w >>> bit) & 1).length / words.length;
				expect(Math.abs(share - 0.5)).toBeLessThan(0.05);
			}
		}
	});
});

describe('the aims of the solve before', () => {
	const pilot = evenPathBudget('pilot', PATH_CYCLE, 2)!;
	const choose = (noise: readonly number[], before?: PathBudget) =>
		choosePathBudget({ stream: 'production', pilot, evidence: noise.map((n) => ({ noise: n, work: 1 })), before })!;
	it('stay while they fit, and go once light comes from elsewhere', () => {
		const before = choose([1, 100, 1]).budget;
		expect(choose([1, 90, 1.2], before).budget).toBe(before);
		const elsewhere = choose([1, 1, 100], before);
		expect(elsewhere.budget).toEqual(choose([1, 1, 100]).budget);
		expect(elsewhere.budget).not.toEqual(before);
		expect(choose([1, 90, 1.2], { ...before, stream: 'other' }).budget.stream).toBe('production');
	});
});
