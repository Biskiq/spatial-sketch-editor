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
const READINGS = 16;
const MORE_READINGS = 64;
/** Relative standard error of a patch's own light that needs no more readings. */
const READING_ERROR = 0.05;
/** Paths that start from each patch to find what the others send it. */
const PATHS = 16;
/** Patches are dealt out along a Z-curve in rows of this many. */
const ROW = 256;
const LIFT_M = 0.02;
const SWEEPS = 64;
const SETTLED = 1e-5;
const [READING_STREAM, MORE_STREAM, PATH_STREAM] = [0x57533847, 0x57533848, 0x57533849];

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

const luminance = (c: ArrayLike<number>, at = 0) =>
	0.2126 * c[at]! + 0.7152 * c[at + 1]! + 0.0722 * c[at + 2]!;

/** One patch a step. */
export function* solveCausticSteps(
	context: TraceContext,
	source: CausticSource,
	targets: GuideTargets,
	/** Gathered daylight as cell means, which are steadier over a patch than fresh samples. */
	daylightMeans: DaylightReader | null = null,
): Generator<void, SolvedCaustic, void> {
	const { count, areas, normals, targetOf } = targets;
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

	const own = new Float64Array(count * 3);
	const powers = new Float64Array(count);
	const exposed = new Float64Array(count);
	for (let i = 0; i < count; i++) {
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
			exposed[i] = n / of;
		};
		readings(READING_STREAM, READINGS);
		const mean = luminance(sum) / Math.max(1, n);
		const variance = Math.max(0, squares / Math.max(1, n) - mean * mean);
		if (variance > (READING_ERROR * mean) ** 2 * n) {
			const wanted = Math.min(MORE_READINGS, Math.ceil(variance / (READING_ERROR * mean) ** 2));
			// The first ones chose how many more there are, so they do not count.
			sum.fill(0);
			n = 0;
			readings(MORE_STREAM, Math.max(READINGS, wanted));
		}
		for (let c = 0; c < 3; c++) own[i * 3 + c] = (factors[i]! * sum[c]!) / Math.max(1, n);
		powers[i] = exposed[i]! * areas[i]! * Math.max(0, luminance(own, i * 3));
		yield;
	}

	const aim = createBroadGuide({ ...targets, powers }, context.scene);
	const first = new Int32Array(count + 1);
	const from: number[] = [];
	const weights: number[] = [];
	for (let i = 0; i < count; i++) {
		const paths = [];
		for (let k = 0; k < PATHS && exposed[i]; k++) {
			const path = trace(i, PATH_STREAM, k, PATHS, { guide: aim });
			if (path) paths.push({ path, read });
		}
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
					for (let c = 0; c < 3; c++) own[i * 3 + c]! += scale * tag.rgb[c]!;
			}
		}
		first[i + 1] = from.length;
		yield;
	}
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
	for (let i = 0; i < count; i++)
		powers[i] = exposed[i]! * areas[i]! * Math.max(0, luminance(x, i * 3));
	return solvedCausticOf(targets, x, powers, context.scene);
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
