/**
 * G3 · the integrator's shared state: context, statistics, the spectral band
 * of one path, and the V1 segment helpers every vertex uses.
 */
import type { BroadGuide } from './broad-guide';
import { REFERENCE_WAVELENGTH_UM, refractiveIndex } from '@portfolio/project-model/materials';
import type { FogVolume } from '@portfolio/project-model/units';
import { fogDepth } from '../weather/bounds';
import { march, type MediumWorld } from '../weather/media';
import { shadow as cloudShadow, type Weather } from '../weather/clouds';
import { queryOpticalScene } from '../optics/query';
import type { OpticalScene } from '../optics/scene';
import type { QueryResult, SolidMedium, SurfaceShading } from '../optics/types';
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import type { DiffuseClosure } from '../diffuse/engine';
import type { LightSet } from './lights';
import { LAMBDA_PDF, projection, upsample } from './spectrum';

export const FOG_STEPS = 4;

export type TraceContext = {
	scene: OpticalScene;
	lights: LightSet;
	/** Surface response by drawable (Three material uuid, V1 `drawableId`). */
	shading: ReadonlyMap<string, SurfaceShading>;
	closure: DiffuseClosure | null;
	/** Aims broad bounces at the light the closure holds. */
	guide?: BroadGuide | null;
	fog: readonly FogVolume[];
	weather?: Weather;
	/** E2's medium world for in-scatter on air segments (null without fog). */
	medium: MediumWorld | null;
	stats: TraceStats;
};

export type TraceStats = {
	paths: number;
	vertices: number;
	queries: number;
	triangles: number;
	truncatedDepth: number;
	truncatedWork: number;
	roulette: number;
	spectral: number;
	closures: number;
	closureMisses: number;
	tracedIndirect: number;
	/** Next-event segments refused through a dielectric (G4's class). */
	causticOmitted: number;
	stackOverflow: number;
	stackMismatch: number;
	/** Edge/vertex re-hits of the boundary just crossed, continued as one crossing. */
	coincident: number;
	shadingLeak: number;
	/** Terminations on V1 uncertainty, by reason. */
	uncertain: Record<string, number>;
	labels: Set<string>;
};

export function newStats(): TraceStats {
	return {
		paths: 0,
		vertices: 0,
		queries: 0,
		triangles: 0,
		truncatedDepth: 0,
		truncatedWork: 0,
		roulette: 0,
		spectral: 0,
		closures: 0,
		closureMisses: 0,
		tracedIndirect: 0,
		causticOmitted: 0,
		stackOverflow: 0,
		stackMismatch: 0,
		coincident: 0,
		shadingLeak: 0,
		uncertain: {},
		labels: new Set(),
	};
}

export type StackEntry = { path: string; medium: SolidMedium };

export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const neg = (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]];
export const luminance = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

export function toLocal(v: Vec3, t: Vec3, b: Vec3, n: Vec3): Vec3 {
	return [dot(v, t), dot(v, b), dot(v, n)];
}
export function toWorld(v: Vec3, t: Vec3, b: Vec3, n: Vec3): Vec3 {
	return [
		v[0] * t[0] + v[1] * b[0] + v[2] * n[0],
		v[0] * t[1] + v[1] * b[1] + v[2] * n[1],
		v[0] * t[2] + v[1] * b[2] + v[2] * n[2],
	];
}

/**
 * After a bounce this broad a path that glass splits keeps its three colours, and one wavelength
 * only tells how it bends. The lobe is several times as wide as glass spreads the colours, so the
 * split cannot be seen in it. A path of one wavelength would show as a coloured spot instead: few
 * of them find a bright glass, and the light of each is shared with its neighbours.
 */
export const SPLIT_LOST_BREADTH = 0.2;

/** One path's spectral state: RGB until a dispersive event fixes a wavelength. */
export class Band {
	lambda: number | null = null;
	/** The wavelength that glass bends by, while the path keeps its three colours. */
	bend: number | null = null;
	/** Spectral value of an RGB quantity (identity in RGB mode). */
	tint(v: readonly [number, number, number]): Rgb {
		if (this.lambda === null) return [v[0], v[1], v[2]];
		const s = upsample(v, this.lambda);
		return [s, s, s];
	}
	ior(medium: SolidMedium | null): number {
		if (!medium) return 1;
		return refractiveIndex(
			medium.refraction,
			(this.lambda ?? this.bend ?? 1000 * REFERENCE_WAVELENGTH_UM) / 1000,
		);
	}
	sigma(medium: SolidMedium): Rgb {
		const t = this.tint(medium.transmittance);
		return t.map((v) => (v <= 0 ? Infinity : v >= 1 ? 0 : -Math.log(v) / medium.distance)) as Rgb;
	}
	/** Add a contribution (already in this band) into RGB. */
	add(out: Rgb, c: Rgb) {
		if (this.lambda === null) {
			out[0] += c[0];
			out[1] += c[1];
			out[2] += c[2];
			return;
		}
		const w = projection(this.lambda);
		const s = c[0] / LAMBDA_PDF;
		out[0] += s * w[0];
		out[1] += s * w[1];
		out[2] += s * w[2];
	}
}

export type From = { position: Vec3; normal: Vec3; positionError: number };

export function nearest(ctx: TraceContext, origin: Vec3, direction: Vec3, from: From | null) {
	const result = queryOpticalScene(ctx.scene, {
		kind: 'nearest',
		ray: { origin, direction, mip: 0, ...(from ? { from } : {}) },
	});
	ctx.stats.queries++;
	ctx.stats.triangles += result.work.triangles;
	return result;
}

export function uncertain(ctx: TraceContext, reason: string) {
	ctx.stats.uncertain[reason] = (ctx.stats.uncertain[reason] ?? 0) + 1;
}

/**
 * Transmittance of a next-event segment in air: V1 visibility (sheets included), fog, cloud.
 * With `afterDiffuse`, light through a rough sheet is G4's: `'caustic'` says it was stopped there.
 */
export function visibility(
	ctx: TraceContext,
	origin: Vec3,
	from: From,
	direction: Vec3,
	end: Vec3 | null,
	cloud: boolean,
	onUncertain?: () => void,
	afterDiffuse = false,
): Rgb | 'caustic' | null {
	const policy = afterDiffuse ? ({ dielectrics: 'g4-owned-zero' } as const) : {};
	const result: QueryResult = end
		? queryOpticalScene(ctx.scene, {
				kind: 'segment',
				start: origin,
				end,
				mip: 0,
				from,
				blockBackfaces: true,
				...policy,
			})
		: queryOpticalScene(ctx.scene, {
				kind: 'incident',
				ray: { origin, direction, mip: 0, from, blockBackfaces: true },
				...policy,
			});
	ctx.stats.queries++;
	ctx.stats.triangles += result.work.triangles;
	if (result.status === 'uncertain') {
		if (result.reason === 'refracted-path-required') ctx.stats.causticOmitted++;
		else {
			uncertain(ctx, result.reason);
			onUncertain?.();
		}
		return null;
	}
	if ((result.status === 'incident' || result.status === 'segment') && result.dielectric?.g4Owned) {
		ctx.stats.causticOmitted++;
		return 'caustic';
	}
	const open =
		(result.status === 'incident' && result.termination === 'environment') ||
		(result.status === 'segment' && result.termination === 'endpoint');
	if (!open || (result.status !== 'incident' && result.status !== 'segment')) return null;
	let t = 1;
	if (ctx.fog.length) {
		const far = end
			? Math.hypot(end[0] - origin[0], end[1] - origin[1], end[2] - origin[2])
			: Infinity;
		t *= Math.exp(-fogDepth(ctx.fog, origin, direction, far));
	}
	if (cloud && ctx.weather) t *= cloudShadow(ctx.weather.layer, origin, direction);
	return [result.transmission[0] * t, result.transmission[1] * t, result.transmission[2] * t];
}

/** E2 on one air segment: in-scatter added, transmittance returned. */
export function airSegment(
	ctx: TraceContext,
	band: Band,
	beta: Rgb,
	origin: Vec3,
	direction: Vec3,
	far: number,
	out: Rgb,
): Rgb {
	if (!ctx.medium || !ctx.fog.length) return [1, 1, 1];
	let length = far;
	if (!Number.isFinite(length)) {
		// Bound an escaping segment by the farthest fog interval it meets.
		const tau = fogDepth(ctx.fog, origin, direction, Infinity);
		if (!(tau > 0)) return [1, 1, 1];
		length = 0;
		for (const v of ctx.fog) {
			const r = Math.hypot(...v.halfSize) * 2;
			const c = Math.hypot(
				v.center[0] - origin[0],
				v.center[1] - origin[1],
				v.center[2] - origin[2],
			);
			length = Math.max(length, c + r);
		}
	}
	if (!(fogDepth(ctx.fog, origin, direction, length) > 0)) return [1, 1, 1];
	const segment = march(ctx.medium, origin, direction, length, FOG_STEPS);
	const s = band.tint(segment.S as Rgb);
	band.add(out, [beta[0] * s[0], beta[1] * s[1], beta[2] * s[2]]);
	return band.tint(segment.T as Rgb);
}
