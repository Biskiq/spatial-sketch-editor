/** Shared D4 qualification harness: installed worlds, runs and field metrics. */
import { DiffuseEngine, type DiffuseRequest, type DiffuseResult } from '$lib/render/diffuse/engine';
import type { DiffuseOptions, Receiver } from '$lib/render/diffuse/types';
import { occurrencePath } from '$lib/render/optics/capture';
import { bindAssemblyPlan, planAssemblies } from '$lib/render/diffuse/assemblies';
import { buildPatchSet } from '$lib/render/diffuse/exchange';
import type { BayWorldOptions, CavityWorldOptions } from './fixtures';
import { cavityWorld, coupledPairWorld, d4World } from './fixtures';

export const baseOptions = (extra: Partial<DiffuseOptions> = {}): Partial<DiffuseOptions> => ({
	patch: 0.5,
	rays: 64,
	maxRays: 64,
	assemblyCageMargin: 0.02,
	tolerance: 1e-5,
	...extra,
});

export async function install(spec: BayWorldOptions) {
	const world = d4World(spec);
	const result = await world.install();
	return { world, installWork: result.work };
}

export async function installCavity(spec: CavityWorldOptions) {
	const world = cavityWorld(spec);
	const result = await world.install();
	return { world, installWork: result.work };
}

type RunWorld = Pick<
	ReturnType<typeof d4World>,
	'install' | 'reflectance' | 'sources' | 'take' | 'scene'
>;

export async function runInstalled(
	world: RunWorld,
	options: Partial<DiffuseOptions>,
	request: {
		receivers?: Receiver[];
		gatherRays?: number;
		changes?: DiffuseRequest['changes'];
		reflectanceOverride?: DiffuseRequest['reflectance'];
	} = {},
): Promise<DiffuseResult> {
	return (await new DiffuseEngine(options).update(world.scene, {
		reflectance: request.reflectanceOverride ?? world.reflectance(),
		sources: world.sources,
		receivers: request.receivers ?? [],
		changes: request.changes ?? world.take(),
		gatherRays: request.gatherRays ?? 0,
	})) as DiffuseResult;
}

export async function run(
	spec: BayWorldOptions,
	options: Partial<DiffuseOptions>,
	request: {
		receivers?: Receiver[];
		gatherRays?: number;
		changes?: DiffuseRequest['changes'];
		reflectanceOverride?: DiffuseRequest['reflectance'];
	} = {},
): Promise<{ result: DiffuseResult; world: ReturnType<typeof d4World> }> {
	const { world } = await install(spec);
	const result = await runInstalled(world, options, request);
	return { result, world };
}

export async function runCavity(
	spec: CavityWorldOptions,
	options: Partial<DiffuseOptions>,
	request: {
		receivers?: Receiver[];
		gatherRays?: number;
		changes?: DiffuseRequest['changes'];
		reflectanceOverride?: DiffuseRequest['reflectance'];
	} = {},
): Promise<{ result: DiffuseResult; world: ReturnType<typeof cavityWorld> }> {
	const { world } = await installCavity(spec);
	const result = await runInstalled(world, options, request);
	return { result, world };
}

/** Relative L2 difference of RGB patch exitance aligned by stable patch key. */
export function relativePatchDifference(a: DiffuseResult, b: DiffuseResult): number {
	const index = new Map(b.patches.keys.map((key, i) => [key, i]));
	let diff = 0;
	let base = 0;
	for (let i = 0; i < a.patches.keys.length; i++) {
		const j = index.get(a.patches.keys[i]!);
		if (j === undefined) throw new Error(`patch key missing: ${a.patches.keys[i]}`);
		for (let c = 0; c < 3; c++) {
			const av = a.patches.b[i * 3 + c]!;
			const bv = b.patches.b[j * 3 + c]!;
			diff += (av - bv) ** 2;
			base += bv ** 2;
		}
	}
	return Math.sqrt(diff / Math.max(base, 1e-30));
}

/** Relative L2 difference of RGB receivers across all channels. */
export function relativeReceiverDifference(a: DiffuseResult, b: DiffuseResult, receivers: number): number {
	let diff = 0;
	let base = 0;
	for (let i = 0; i < receivers * 3; i++) {
		const av =
			a.receivers.direct[i]! +
			a.receivers.sky[i]! +
			a.receivers.bounceOne[i]! +
			a.receivers.remaining[i]!;
		const bv =
			b.receivers.direct[i]! +
			b.receivers.sky[i]! +
			b.receivers.bounceOne[i]! +
			b.receivers.remaining[i]!;
		diff += (av - bv) ** 2;
		base += bv ** 2;
	}
	return Math.sqrt(diff / Math.max(base, 1e-30));
}

export function patchesOf(result: DiffuseResult, path: string): number[] {
	const out: number[] = [];
	for (let i = 0; i < result.patches.keys.length; i++)
		if (result.patches.keys[i]!.startsWith(`${path}|`)) out.push(i);
	return out;
}

/** Area-weighted mean RGB exitance of all patches of an occurrence. */
export function occurrenceMean(result: DiffuseResult, path: string): [number, number, number] {
	const sum = [0, 0, 0];
	let area = 0;
	for (let i = 0; i < result.patches.keys.length; i++) {
		if (!result.patches.keys[i]!.startsWith(`${path}|`)) continue;
		const a = result.patches.area[i]!;
		for (let c = 0; c < 3; c++) sum[c]! += result.patches.b[i * 3 + c]! * a;
		area += a;
	}
	return [
		sum[0]! / Math.max(area, 1e-30),
		sum[1]! / Math.max(area, 1e-30),
		sum[2]! / Math.max(area, 1e-30),
	];
}

/** Relative difference of per-occurrence area-weighted mean exitance. */
export function relativeOccurrenceMeanDifference(
	a: DiffuseResult,
	b: DiffuseResult,
	paths: readonly string[],
): number {
	let diff = 0;
	let base = 0;
	for (const path of paths) {
		const av = occurrenceMean(a, path);
		const bv = occurrenceMean(b, path);
		for (let c = 0; c < 3; c++) {
			diff += (av[c]! - bv[c]!) ** 2;
			base += bv[c]! ** 2;
		}
	}
	return Math.sqrt(diff / Math.max(base, 1e-30));
}

/** Mean RGB exitance of patches whose occurrence path matches a bay mesh. */
export function bayMean(result: DiffuseResult, path: string): [number, number, number] {
	return occurrenceMean(result, path);
}

export function bayPaths(world: ReturnType<typeof d4World>): string[] {
	return world.bays.map(({ mesh }) => occurrencePath(mesh).path);
}

export function bayMeanDifference(
	a: DiffuseResult,
	b: DiffuseResult,
	world: ReturnType<typeof d4World>,
): number {
	return relativeOccurrenceMeanDifference(a, b, bayPaths(world));
}

/** Member occurrence paths per cavity assembly (five inward panels). */
export function cavityMemberPaths(world: ReturnType<typeof cavityWorld>): string[][] {
	return world.assemblies.map((assembly) =>
		assembly.panels.map(({ mesh }) => occurrencePath(mesh).path),
	);
}

export function cavityPaths(world: ReturnType<typeof cavityWorld>): string[] {
	return cavityMemberPaths(world).flat();
}

export function coupledPairPaths(world: ReturnType<typeof coupledPairWorld>): string[] {
	return world.panels.map((mesh) => occurrencePath(mesh).path);
}

/** Area-weighted mean RGB exitance over the supplied occurrence paths. */
export function aggregateMeanDifference(
	a: DiffuseResult,
	b: DiffuseResult,
	paths: readonly string[],
): number {
	const sumA = [0, 0, 0];
	const sumB = [0, 0, 0];
	let area = 0;
	for (const path of paths) {
		const av = occurrenceMean(a, path);
		const bv = occurrenceMean(b, path);
		const patchArea = patchesOf(a, path).reduce((s, i) => s + a.patches.area[i]!, 0);
		for (let c = 0; c < 3; c++) {
			sumA[c]! += av[c]! * patchArea;
			sumB[c]! += bv[c]! * patchArea;
		}
		area += patchArea;
	}
	let diff = 0;
	let base = 0;
	for (let c = 0; c < 3; c++) {
		diff += (sumA[c]! / area - sumB[c]! / area) ** 2;
		base += (sumB[c]! / area) ** 2;
	}
	return Math.sqrt(diff / Math.max(base, 1e-30));
}

export function cavityAggregateMeanDifference(
	a: DiffuseResult,
	b: DiffuseResult,
	world: ReturnType<typeof cavityWorld>,
): number {
	return aggregateMeanDifference(a, b, cavityPaths(world));
}

/**
 * Independent-seed illumination-error scaling: per-occurrence RMS relative error
 * vs aggregate mean error over all occurrences. Under independent occurrence
 * sampling the squared ratio is about the occurrence count; prototype-reused
 * rows correlate repeated occurrences and lower it.
 */
export function illuminationErrorScaling(
	a: DiffuseResult,
	b: DiffuseResult,
	paths: readonly string[],
) {
	const perOccurrence = relativeOccurrenceMeanDifference(a, b, paths);
	const aggregate = aggregateMeanDifference(a, b, paths);
	const effectiveIndependent =
		aggregate > 1e-12 ? (perOccurrence / aggregate) ** 2 : Number.POSITIVE_INFINITY;
	return { perOccurrence, aggregate, effectiveIndependent };
}

export function cavityErrorScaling(
	a: DiffuseResult,
	b: DiffuseResult,
	world: ReturnType<typeof cavityWorld>,
) {
	return illuminationErrorScaling(a, b, cavityPaths(world));
}

/** Relative difference of per-assembly area-weighted mean exitance across all panels. */
export function relativeCavityMeanDifference(
	a: DiffuseResult,
	b: DiffuseResult,
	world: ReturnType<typeof cavityWorld>,
): number {
	let diff = 0;
	let base = 0;
	for (const paths of cavityMemberPaths(world)) {
		const sumA = [0, 0, 0];
		const sumB = [0, 0, 0];
		let area = 0;
		for (const path of paths) {
			const av = occurrenceMean(a, path);
			const bv = occurrenceMean(b, path);
			const patchArea = patchesOf(a, path).reduce((s, i) => s + a.patches.area[i]!, 0);
			for (let c = 0; c < 3; c++) {
				sumA[c]! += av[c]! * patchArea;
				sumB[c]! += bv[c]! * patchArea;
			}
			area += patchArea;
		}
		for (let c = 0; c < 3; c++) {
			diff += (sumA[c]! / area - sumB[c]! / area) ** 2;
			base += (sumB[c]! / area) ** 2;
		}
	}
	return Math.sqrt(diff / Math.max(base, 1e-30));
}

export type PairErrorSample = {
	seed: number;
	perOccurrence: number;
	aggregate: number;
	effectiveIndependent: number;
};

function summarizePairSamples(samples: PairErrorSample[]) {
	const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
	const effective = samples.map((sample) => sample.effectiveIndependent).sort((a, b) => a - b);
	const middle = Math.floor(effective.length / 2);
	const median =
		effective.length % 2 ? effective[middle]! : (effective[middle - 1]! + effective[middle]!) / 2;
	return {
		samples,
		meanPerOccurrence: mean(samples.map((sample) => sample.perOccurrence)),
		meanAggregate: mean(samples.map((sample) => sample.aggregate)),
		meanEffectiveIndependent: mean(effective),
		medianEffectiveIndependent: median,
		minEffectiveIndependent: effective[0]!,
		maxEffectiveIndependent: effective[effective.length - 1]!,
	};
}

/**
 * Bounded independent-seed comparison of per-occurrence and aggregate
 * illumination error for paired-panel occurrences. The high-ray reference is
 * the off arm; each seed runs both arms with fresh scene captures.
 */
export async function coupledPairErrorComparison(seeds: readonly number[]) {
	const refWorld = coupledPairWorld();
	await refWorld.install();
	const reference = await runInstalled(
		refWorld,
		baseOptions({ assemblies: 'off', rays: 512, maxRays: 512, patch: 1, seed: 99 }),
	);
	const paths = coupledPairPaths(refWorld);
	const offSamples: PairErrorSample[] = [];
	const sharedSamples: PairErrorSample[] = [];
	for (const arm of ['off', 'shared'] as const) {
		const samples = arm === 'off' ? offSamples : sharedSamples;
		for (const seed of seeds) {
			const world = coupledPairWorld();
			await world.install();
			const result = await runInstalled(
				world,
				baseOptions({ assemblies: arm, rays: 16, maxRays: 16, patch: 1, seed }),
			);
			const scaling = illuminationErrorScaling(result, reference, paths);
			samples.push({
				seed,
				perOccurrence: scaling.perOccurrence,
				aggregate: scaling.aggregate,
				effectiveIndependent: scaling.effectiveIndependent,
			});
		}
	}
	return {
		reference: { arm: 'off' as const, rays: 512, seed: 99, status: reference.status },
		occurrences: 16,
		panels: paths.length,
		uniqueCanonicalRows: 2,
		arms: {
			off: summarizePairSamples(offSamples),
			shared: summarizePairSamples(sharedSamples),
		},
	};
}

export const positions4: [number, number, number][] = [
	[1.1, 1.4, 1.1],
	[2.2, 1.4, 1.1],
	[1.1, 1.4, 2.2],
	[2.2, 1.4, 2.2],
];

/** Build and bind a D4 plan using a fresh patch set (does not run exchange). */
export function boundPlan(
	world: { scene: ReturnType<typeof d4World>['scene']; take: ReturnType<typeof d4World>['take'] },
	options: Partial<DiffuseOptions>,
	extra: {
		hasInternalSource?: (
			box: { min: [number, number, number]; max: [number, number, number] },
			occurrence: unknown,
		) => boolean;
	} = {},
) {
	const mode = options.assemblies === 'off' ? 'off' : (options.assemblies ?? 'shared');
	const plan = planAssemblies(world.scene, {
		mode,
		minInstances: options.assemblyMinInstances ?? 16,
		cageMargin: options.assemblyCageMargin ?? 0.04,
		...(extra.hasInternalSource ? { hasInternalSource: extra.hasInternalSource as never } : {}),
	});
	const { set } = buildPatchSet(world.scene, options.patch ?? 0.5, null, world.take(), plan.localFrames);
	return bindAssemblyPlan(plan, set, world.scene);
}

export function planStats(plan: ReturnType<typeof bindAssemblyPlan>) {
	const groups = plan.groups.filter((group) => group.eligible.length > 0);
	const instances = groups.reduce((sum, group) => sum + group.eligibleInstances.length, 0);
	return {
		groups: groups.length,
		instances,
		/** Promoted member occurrences (instances × members). */
		promoted: groups.reduce((sum, group) => sum + group.eligible.length, 0),
		localPatches: groups.reduce(
			(sum, group) => sum + group.eligibleInstances.length * group.localPatches,
			0,
		),
		localPatchesUnique: groups.reduce((sum, group) => sum + group.localPatches, 0),
		excluded: plan.groups.flatMap((group) => [...group.excluded.entries()]),
	};
}
