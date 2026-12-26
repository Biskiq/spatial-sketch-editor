/**
 * G4 Stage 6b WS8 · the caustic light of every patch, solved once.
 *
 * D1 solves the bounces of the light it injects, and only between surfaces with a plain matte
 * response. Most surfaces also reflect a little, and through panes and off glossy surfaces light
 * takes ways D1 does not store. So every path from the eye had to follow all bounces itself, and
 * rarely met the few bright patches.
 *
 * Here the same eye paths start once from points of each patch. Where one lands on another patch
 * after its bounce, it records the patch and its throughput instead of going on. The recorded
 * weights form the linear system `x = own light + weights · x`, whose solution holds all bounces.
 * Eye paths then read it at their second surface. What it leaves out is the detail of caustic
 * light within a patch after a broad bounce, exactly what D1 leaves out of ordinary light.
 */
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import { queryOpticalScene } from '../optics/query';
import type { OpticalScene } from '../optics/scene';
import { shareBlocks } from '../optics/shared-blocks';
import type { OpticalHit } from '../optics/types';
import { createBroadGuide, type BroadGuide, type GuideTargets } from '../transport/broad-guide';
import { newStats, type TraceContext } from '../transport/context';
import { createPixelSampler } from '../transport/pixel-sampler';
import { diffuseClosureScale } from '../transport/surface';
import {
	CAUSTIC_CLOSURE_EMITTER,
	traceEyePathSample,
	type CausticClosure,
	type EyeTransportInput,
} from './eye-transport';
import type { DaylightReader } from './received-daylight';

/** Points of a patch whose own light is read: first of every patch, then of those that vary. */
export const READINGS = 16;
export const MORE_READINGS = 64;
/** Relative standard error of a patch's own light that needs no more readings. */
const READING_ERROR = 0.05;
/** Paths that start from each patch to find what the others send it. */
export const PATHS = 16;
/** Patches are dealt out along a Z-curve in rows of this many. */
export const ROW = 256;
export const LIFT_M = 0.02;
const SWEEPS = 64;
const SETTLED = 1e-5;
export const PATCH_STREAMS = { read: 0x57533847, more: 0x57533848, path: 0x57533849 } as const;

export type CausticSource = Pick<
	EyeTransportInput,
	'qProvider' | 'uStore' | 'uPointResolver' | 'uExpectedIdentity' | 'dispersiveReplay' | 'daylight'
>;

export type SolvedCaustic = {
	readonly guide: BroadGuide;
	readonly closure: CausticClosure;
	/** Caustic exitance of each patch, three values each. */
	readonly exitance: Float64Array;
	/** Light that each exposed patch sends out, for the guide. */
	readonly powers: Float64Array;
	readonly bytes: number;
};

export const luminance = (c: ArrayLike<number>, at = 0) =>
	0.2126 * c[at]! + 0.7152 * c[at + 1]! + 0.0722 * c[at + 2]!;

/** How many readings a patch needs instead of its first `n`, or 0 when they will do. */
export function readingsWanted(sum: number, squares: number, n: number): number {
	const mean = sum / Math.max(1, n);
	const variance = Math.max(0, squares / Math.max(1, n) - mean * mean);
	if (!(variance > (READING_ERROR * mean) ** 2 * n)) return 0;
	return Math.max(
		READINGS,
		Math.min(MORE_READINGS, Math.ceil(variance / (READING_ERROR * mean) ** 2)),
	);
}

/** What some patches send out by themselves, seen from outside. */
export type PatchReadings = {
	readonly own: Float64Array;
	/** Share of each patch that nothing covers, and what turns its radiance into exitance. */
	readonly exposed: Float64Array;
	readonly factors: Float64Array;
};
/** What other patches send to some patches. */
export type PatchPaths = {
	/** Light met on the way that no patch holds, as exitance. */
	readonly more: Float64Array;
	/** Number of links of each patch, and for each link the patch it comes from and its weights. */
	readonly links: Int32Array;
	readonly from: Int32Array;
	readonly weights: Float64Array;
};

/** The two traced parts of a solution, for any range of patches: they depend on nothing else. */
export function openCausticPatches(
	context: TraceContext,
	source: CausticSource,
	targets: GuideTargets,
	/** Gathered daylight as cell means, which are steadier over a patch than fresh samples. */
	daylightMeans: DaylightReader | null = null,
) {
	const { count, normals, targetOf } = targets;
	const ctx: TraceContext = { ...context, guide: null, stats: newStats() };
	/** The patches that the running path read, in order. */
	let read: number[] = [];
	const recorder: CausticClosure = {
		radiance(hit) {
			const target = targetOf(hit);
			if (target < 0) return null;
			read.push(target);
			return [1, 1, 1];
		},
	};
	const samplers = new Map<number, ReturnType<typeof createPixelSampler>>();
	/** The paths of a patch are spread evenly, and so are those of its neighbours. */
	const evenly = (stream: number, of: number) => {
		const key = stream * 1024 + of;
		let found = samplers.get(key);
		if (!found) samplers.set(key, (found = createPixelSampler(stream, ROW, of)));
		return found;
	};
	/** From the radiance a patch shows along its normal to its exitance. */
	const factors = new Float64Array(count);
	/**
	 * A path that starts at an even point of a patch, or `null` where something covers it: paths
	 * never land there, so what lies under it is no part of what the patch shows.
	 */
	const trace = (patch: number, stream: number, k: number, of: number, more: object) => {
		const rng = evenly(stream, of)(patch, k);
		const y = targets.point(patch, rng.next(), rng.next(), rng.next());
		const [nx, ny, nz] = [normals[patch * 3]!, normals[patch * 3 + 1]!, normals[patch * 3 + 2]!];
		const origin: Vec3 = [y[0] + LIFT_M * nx, y[1] + LIFT_M * ny, y[2] + LIFT_M * nz];
		const direction: Vec3 = [-nx, -ny, -nz];
		const first = queryOpticalScene(ctx.scene, {
			kind: 'nearest',
			ray: { origin, direction, mip: 0 },
		});
		if (first.status !== 'hit' || targetOf(first.hit) !== patch) return null;
		if (!factors[patch]) {
			const shading = ctx.shading.get(first.hit.materialId);
			if (!shading) return null;
			factors[patch] = Math.PI / Math.max(1e-3, diffuseClosureScale(shading, [0, 0, 1]).scale);
		}
		read = [];
		return traceEyePathSample({
			...source,
			ctx,
			origin,
			direction,
			first,
			sampler: rng,
			pixelOwner: 'caustic-closure',
			stratum: k,
			rotation: rng.next(),
			transient: true,
			closure: recorder,
			...more,
		});
	};

	return {
		/** One patch a step. */
		*read(start: number, end: number): Generator<void, PatchReadings, void> {
			const own = new Float64Array((end - start) * 3);
			const exposed = new Float64Array(end - start);
			for (let i = start; i < end; i++) {
				const sum: Rgb = [0, 0, 0];
				let n = 0;
				let squares = 0;
				const readings = (stream: number, of: number) => {
					for (let k = 0; k < of; k++) {
						const seen = trace(i, stream, k, of, {
							maxDepth: 1,
							daylight: daylightMeans ?? source.daylight,
						});
						if (!seen) continue;
						for (let c = 0; c < 3; c++) sum[c]! += seen.radiance[c]!;
						squares += luminance(seen.radiance) ** 2;
						n++;
					}
					exposed[i - start] = n / of;
				};
				readings(PATCH_STREAMS.read, READINGS);
				const wanted = readingsWanted(luminance(sum), squares, n);
				if (wanted) {
					// The first ones chose how many more there are, so they do not count.
					sum.fill(0);
					n = 0;
					readings(PATCH_STREAMS.more, wanted);
				}
				for (let c = 0; c < 3; c++)
					own[(i - start) * 3 + c] = (factors[i]! * sum[c]!) / Math.max(1, n);
				yield;
			}
			return { own, exposed, factors: factors.slice(start, end) };
		},
		/** One patch a step, once all have been read. */
		*paths(
			start: number,
			end: number,
			aim: BroadGuide,
			exposed: Float64Array,
		): Generator<void, PatchPaths, void> {
			const more = new Float64Array((end - start) * 3);
			const links = new Int32Array(end - start);
			const from: number[] = [];
			const weights: number[] = [];
			for (let i = start; i < end; i++) {
				const paths = [];
				for (let k = 0; k < PATHS && exposed[i]; k++) {
					const path = trace(i, PATCH_STREAMS.path, k, PATHS, { guide: aim });
					if (path) paths.push({ path, read });
				}
				const before = from.length;
				const scale = factors[i]! / Math.max(1, paths.length);
				for (const { path, read: met } of paths) {
					// Mirrored light is no part of what the patch sends out by matte reflection.
					if (path.pathWordEyeToLight.startsWith('S')) continue;
					let at = 0;
					for (const { tag } of path.contributions) {
						if (tag.emitter === CAUSTIC_CLOSURE_EMITTER) {
							from.push(met[at++]!);
							for (let c = 0; c < 3; c++) weights.push((scale * tag.rgb[c]!) / Math.PI);
						} else if (tag.eyeOrder > 0)
							for (let c = 0; c < 3; c++) more[(i - start) * 3 + c]! += scale * tag.rgb[c]!;
					}
				}
				links[i - start] = from.length - before;
				yield;
			}
			return { more, links, from: Int32Array.from(from), weights: Float64Array.from(weights) };
		},
	};
}
export type CausticPatches = ReturnType<typeof openCausticPatches>;

/** Patches of a block, about 40 ms of work. */
const BLOCK_PATCHES = 32;
const blockRange = (k: number, count: number): readonly [number, number] => [
	k * BLOCK_PATCHES,
	Math.min(count, (k + 1) * BLOCK_PATCHES),
];

/** What each patch sends out by itself, and how it guides the paths of the others. */
export type PatchAim = { readonly powers: Float64Array; readonly exposed: Float64Array };

/** A helper with the same scene, targets and source. */
export type PatchHelper = {
	readonly room: number;
	read(start: number, end: number): Promise<PatchReadings | null>;
	paths(start: number, end: number, aim: PatchAim): Promise<PatchPaths | null>;
};

/** Solve with whoever helps; `null` when stopped. The result is the same with and without. */
export async function solveCaustic(input: {
	readonly patches: CausticPatches;
	readonly targets: GuideTargets;
	readonly scene: OpticalScene;
	readonly helpers?: () => readonly PatchHelper[];
	readonly due: () => boolean;
	readonly pause: () => Promise<boolean>;
}): Promise<SolvedCaustic | null> {
	const { patches, targets, scene, due, pause } = input;
	const { count, areas } = targets;
	const own = new Float64Array(count * 3);
	const powers = new Float64Array(count);
	const exposed = new Float64Array(count);
	const share = <B>(
		steps: (start: number, end: number) => Generator<void, B, void>,
		ask: (helper: PatchHelper, start: number, end: number) => Promise<B | null>,
		finish: (start: number, block: B, k: number) => void,
	) =>
		shareBlocks<B>({
			count: Math.ceil(count / BLOCK_PATCHES),
			steps: (k) => steps(...blockRange(k, count)),
			helpers: () =>
				(input.helpers?.() ?? []).map((helper) => ({
					get room() {
						return helper.room;
					},
					ask: (k) => ask(helper, ...blockRange(k, count)),
				})),
			due,
			pause,
			finish: (k, block) => finish(k * BLOCK_PATCHES, block, k),
		});
	const read = await share(
		patches.read,
		(helper, start, end) => helper.read(start, end),
		(start, block) => {
			own.set(block.own, start * 3);
			exposed.set(block.exposed, start);
		},
	);
	if (!read) return null;
	for (let i = 0; i < count; i++)
		powers[i] = exposed[i]! * areas[i]! * Math.max(0, luminance(own, i * 3));
	const aim = createBroadGuide({ ...targets, powers }, scene);
	const found: PatchPaths[] = [];
	const traced = await share(
		(start, end) => patches.paths(start, end, aim, exposed),
		(helper, start, end) => helper.paths(start, end, { powers, exposed }),
		(_, block, k) => {
			found[k] = block;
		},
	);
	if (!traced) return null;
	const steps = gatherPatchesSteps(targets, own, exposed, found, scene);
	for (let step = steps.next(); ; step = steps.next()) {
		if (step.done) return step.value;
		if (due() && !(await pause())) return null;
	}
}

/** Sum all bounces between the patches. */
export function* gatherPatchesSteps(
	targets: GuideTargets,
	own: Float64Array,
	exposed: Float64Array,
	blocks: readonly PatchPaths[],
	scene: OpticalScene,
): Generator<void, SolvedCaustic, void> {
	const { count, areas } = targets;
	const first = new Int32Array(count + 1);
	const total = blocks.reduce((sum, block) => sum + block.from.length, 0);
	const from = new Int32Array(total);
	const weights = new Float64Array(total * 3);
	let patch = 0;
	let link = 0;
	for (const block of blocks) {
		from.set(block.from, link);
		weights.set(block.weights, link * 3);
		for (let i = 0; i < block.links.length; i++, patch++) {
			for (let c = 0; c < 3; c++) own[patch * 3 + c]! += block.more[i * 3 + c]!;
			link += block.links[i]!;
			first[patch + 1] = link;
		}
	}
	yield;
	const x = Float64Array.from(own);
	for (let sweep = 0; sweep < SWEEPS; sweep++) {
		let change = 0;
		let size = 0;
		for (let i = 0; i < count; i++) {
			for (let c = 0; c < 3; c++) {
				let value = own[i * 3 + c]!;
				for (let e = first[i]!; e < first[i + 1]!; e++)
					value += weights[e * 3 + c]! * x[from[e]! * 3 + c]!;
				change += areas[i]! * Math.abs(value - x[i * 3 + c]!);
				size += areas[i]! * Math.abs(value);
				x[i * 3 + c] = value;
			}
		}
		yield;
		if (change <= SETTLED * size) break;
	}
	const powers = new Float64Array(count);
	for (let i = 0; i < count; i++)
		powers[i] = exposed[i]! * areas[i]! * Math.max(0, luminance(x, i * 3));
	return solvedCausticOf(targets, x, powers, scene);
}

/** The readers of a solution, for whoever holds the patches. */
export function solvedCausticOf(
	targets: GuideTargets,
	x: Float64Array,
	powers: Float64Array,
	scene: OpticalScene,
): SolvedCaustic {
	const { targetOf } = targets;
	const guide = createBroadGuide({ ...targets, powers }, scene);
	return {
		guide,
		exitance: x,
		powers,
		closure: {
			radiance(hit: OpticalHit): Rgb | null {
				const i = targetOf(hit);
				if (i < 0) return null;
				return [x[3 * i]! / Math.PI, x[3 * i + 1]! / Math.PI, x[3 * i + 2]! / Math.PI];
			},
		},
		get bytes() {
			return guide.bytes + x.byteLength + powers.byteLength;
		},
	};
}
