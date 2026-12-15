/** Shared D4 qualification harness: installed worlds, runs and field metrics. */
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import type { DiffuseOptions, DiffuseRequest, Receiver } from '$lib/render/diffuse/types';
import { occurrencePath } from '$lib/render/optics/capture';
import { bindAssemblyPlan, planAssemblies } from '$lib/render/diffuse/assemblies';
import { buildPatchSet } from '$lib/render/diffuse/exchange';
import type { BayWorldOptions } from './fixtures';
import { d4World } from './fixtures';

export const baseOptions = (extra: Partial<DiffuseOptions> = {}): Partial<DiffuseOptions> => ({
	patch: 0.5,
	rays: 64,
	maxRays: 64,
	assemblyCageMargin: 0.02,
	assemblyRays: 128,
	assemblyResidualTolerance: 0.08,
	tolerance: 1e-5,
	...extra,
});

export async function install(spec: BayWorldOptions) {
	const world = d4World(spec);
	const result = await world.install();
	return { world, installWork: result.work };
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
	const result = (await new DiffuseEngine(options).update(world.scene, {
		reflectance: request.reflectanceOverride ?? world.reflectance(),
		sources: world.sources,
		receivers: request.receivers ?? [],
		changes: request.changes ?? world.take(),
		gatherRays: request.gatherRays ?? 0,
	})) as DiffuseResult;
	return { result, world };
}

export async function runInstalled(
	world: ReturnType<typeof d4World>,
	options: Partial<DiffuseOptions>,
	request: {
		receivers?: Receiver[];
		gatherRays?: number;
		changes?: DiffuseRequest['changes'];
	} = {},
): Promise<DiffuseResult> {
	return (await new DiffuseEngine(options).update(world.scene, {
		reflectance: world.reflectance(),
		sources: world.sources,
		receivers: request.receivers ?? [],
		changes: request.changes ?? world.take(),
		gatherRays: request.gatherRays ?? 0,
	})) as DiffuseResult;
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

export function receiverTotal(result: DiffuseResult, receiver: number, channel: number): number {
	const i = receiver * 3 + channel;
	return (
		result.receivers.direct[i]! +
		result.receivers.sky[i]! +
		result.receivers.bounceOne[i]! +
		result.receivers.remaining[i]!
	);
}

export function relativeReceiverDifference(a: DiffuseResult, b: DiffuseResult, receivers: number): number {
	let diff = 0;
	let base = 0;
	for (let i = 0; i < receivers * 3; i++) {
		const av = a.receivers.direct[i]! + a.receivers.sky[i]! + a.receivers.bounceOne[i]! + a.receivers.remaining[i]!;
		const bv = b.receivers.direct[i]! + b.receivers.sky[i]! + b.receivers.bounceOne[i]! + b.receivers.remaining[i]!;
		diff += (av - bv) ** 2;
		base += bv ** 2;
	}
	return Math.sqrt(diff / Math.max(base, 1e-30));
}

export function patchKeyForComponent(result: DiffuseResult, index: number): string {
	return result.patches.keys[index]!;
}

/** Mean RGB exitance of patches whose occurrence path contains the given bay index. */
export function bayPaths(world: ReturnType<typeof d4World>): string[] {
	return world.bays.map(({ mesh }) => occurrencePath(mesh).path);
}

export function bayMean(
	result: DiffuseResult,
	path: string,
): [number, number, number] {
	const sum = [0, 0, 0];
	let count = 0;
	for (let i = 0; i < result.patches.keys.length; i++) {
		if (!result.patches.keys[i]!.startsWith(`${path}|`)) continue;
		for (let c = 0; c < 3; c++) sum[c]! += result.patches.b[i * 3 + c]!;
		count += 1;
	}
	return [sum[0]! / Math.max(1, count), sum[1]! / Math.max(1, count), sum[2]! / Math.max(1, count)];
}

export const positions4: [number, number, number][] = [
	[1.1, 1.4, 1.1],
	[2.2, 1.4, 1.1],
	[1.1, 1.4, 2.2],
	[2.2, 1.4, 2.2],
];

/** Build and bind a D4 plan using a fresh patch set (does not run exchange). */
export function boundPlan(
	world: ReturnType<typeof d4World>,
	options: Partial<DiffuseOptions>,
	extra: { hasInternalSource?: (box: { min: [number, number, number]; max: [number, number, number] }, occurrence: unknown) => boolean } = {},
) {
	const mode = options.assemblies === 'off' ? 'boundary' : (options.assemblies ?? 'boundary');
	const plan = planAssemblies(world.scene, {
		mode,
		minInstances: options.assemblyMinInstances ?? 4,
		cageMargin: options.assemblyCageMargin ?? 0.04,
		...(extra.hasInternalSource ? { hasInternalSource: extra.hasInternalSource as never } : {}),
	});
	const { set } = buildPatchSet(world.scene, options.patch ?? 0.5, null, world.take(), plan.localFrames);
	return bindAssemblyPlan(plan, set, world.scene);
}

export function planStats(plan: ReturnType<typeof bindAssemblyPlan>) {
	const groups = plan.groups.filter((group) => group.eligible.length > 0);
	return {
		groups: groups.length,
		promoted: groups.reduce((sum, group) => sum + group.eligible.length, 0),
		localPatches: groups.reduce((sum, group) => sum + group.eligible.length * group.localPatches, 0),
		localPatchesUnique: groups.reduce((sum, group) => sum + group.localPatches, 0),
		excluded: plan.groups.flatMap((group) => [...group.excluded.entries()]),
	};
}
