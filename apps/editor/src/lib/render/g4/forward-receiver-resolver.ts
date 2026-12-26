/**
 * G4 Stage 2a · Owned receiver-address resolver boundary (A4, A10).
 *
 * A qualified resolver is immutable plain-data configuration admitted into a
 * private registry. Arbitrary closure functions are not accepted as producer
 * inputs because their external mutable state cannot be bounded or published.
 */
import { placeOnCurved } from './curved-charts';
import { trianglesSide } from './chart-geometry';
import type { Vec3 } from '../atmosphere/types';
import { tangentFrame } from '../emitters/sampling';
import type { OpticalHit } from '../optics/types';
import {
	G4_IDENTITY_VERSION,
	cross3,
	dot3,
	encodeCanonicalTuple,
	freezeContract,
} from './contract';
import type { SurfaceAddress } from './domain';

export type ResolvedReceiverAddress =
	| { readonly kind?: 'address'; readonly address: SurfaceAddress; readonly domainKey?: string }
	| { readonly kind: 'excluded'; readonly reason?: string }
	| { readonly kind: 'unresolved'; readonly reason: string };

/** What a receiver is found by. */
export type SurfaceHit = Pick<
	OpticalHit,
	| 'instancePath'
	| 'materialId'
	| 'materialIndex'
	| 'groupIndex'
	| 'sourceTriangle'
	| 'meshRevision'
	| 'windingParity'
	| 'side'
	| 'position'
	| 'normal'
	| 'barycentric'
> & { readonly shading: Pick<OpticalHit['shading'], 'normal'> };

export type ForwardSurfaceResolver = (hit: SurfaceHit) => ResolvedReceiverAddress | null;

export type ForwardSurfaceResolverMapping =
	| {
			readonly kind: 'triangle-barycentric';
			readonly domainKey?: string;
			readonly component?: string;
			readonly activeRange?: number;
			readonly triangle?: number;
	  }
	| {
			readonly kind: 's1-chart';
			readonly chartId: string;
			readonly u: number;
			readonly v: number;
			readonly domainKey?: string;
			readonly component?: string;
			readonly activeRange?: number;
			readonly triangle?: number;
	  }
	| ForwardPlanarChartsMapping
	| { readonly kind: 'excluded'; readonly reason?: string }
	| { readonly kind: 'unresolved'; readonly reason: string };

/**
 * Stage 6a · one planar V1 receiver chart: its world frame (as
 * `buildV1ReceiverGeometry` derives it) and the half-open leaf rectangles that
 * tile its supported area. Plain data, so the resolver stays declarative.
 */
export type ForwardPlanarChart = {
	readonly chartId: string;
	readonly side: 'front' | 'back';
	readonly component: string;
	readonly origin: Vec3;
	readonly uAxis: Vec3;
	readonly vAxis: Vec3;
	readonly normal: Vec3;
	/** Largest admitted |n·(p - origin)| in metres for a hit to lie on this chart. */
	readonly planeToleranceM: number;
	/** Leaf rectangles `[uMin, uMax, vMin, vMax]`, half-open as the domain resolves them. */
	readonly rects: readonly (readonly [number, number, number, number])[];
	/**
	 * Exact support as triangles, six coordinates each. A chart under glass has one, because the
	 * rectangles of cut cells beside it reach across the contact line. Inside it, this chart wins.
	 */
	readonly outline?: readonly number[];
	/** World triangles of a chart whose surface leaves its plane, and by how much (`curved-charts.ts`). */
	readonly curved?: { readonly triangles: readonly number[]; readonly bulgeM: number };
};

/**
 * Stage 6a · project a hit onto the occurrence's planar receiver charts. The
 * hit's side and plane select the chart; its world position gives `(u, v)`.
 * On a curved chart the nearest of its own faces is where the hit lies.
 * A hit on no chart, or between leaf rectangles, is `excluded` (never scored,
 * never guessed into a neighbouring leaf).
 */
export type ForwardPlanarChartsMapping = {
	readonly kind: 's1-planar-charts';
	readonly domainKey: string;
	readonly charts: readonly ForwardPlanarChart[];
};

export type ForwardSurfaceResolverMatch = {
	readonly occurrencePath?: string;
	readonly materialId?: string;
	readonly groupIndex?: number;
	readonly materialIndex?: number;
	readonly sourceTriangle?: number;
};

export type ForwardSurfaceResolverRule = {
	readonly match: ForwardSurfaceResolverMatch;
	readonly result: ForwardSurfaceResolverMapping | null;
};

export type ForwardSurfaceResolverSpec = {
	readonly coverageRevision: string;
	readonly default: ForwardSurfaceResolverMapping | null;
	readonly rules?: readonly ForwardSurfaceResolverRule[];
};

const ADMITTED_SURFACE_RESOLVERS = new WeakMap<
	ForwardSurfaceResolver,
	{ readonly descriptor: string }
>();
const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const finite = (value: unknown): value is number =>
	typeof value === 'number' && Number.isFinite(value);
const nonNegativeInt = (value: unknown): value is number =>
	Number.isInteger(value) && (value as number) >= 0;
const optional = (value: unknown, test: (candidate: unknown) => boolean): boolean =>
	value === undefined || test(value);

function validMapping(value: unknown): boolean {
	if (value === null) return true;
	if (typeof value !== 'object' || Array.isArray(value)) return false;
	const m = value as Record<string, unknown>;
	if (m.kind === 'excluded') return optional(m.reason, (v) => typeof v === 'string');
	if (m.kind === 'unresolved') return nonEmpty(m.reason);
	if (m.kind === 's1-planar-charts') return validPlanarCharts(m);
	if (m.kind !== 's1-chart' && m.kind !== 'triangle-barycentric') return false;
	if (!optional(m.domainKey, nonEmpty) || !optional(m.component, nonEmpty)) return false;
	if (!optional(m.activeRange, nonNegativeInt) || !optional(m.triangle, nonNegativeInt))
		return false;
	if (m.kind === 'triangle-barycentric') return true;
	return nonEmpty(m.chartId) && finite(m.u) && finite(m.v);
}

const finiteVec3 = (value: unknown): boolean =>
	Array.isArray(value) && value.length === 3 && value.every(finite);

function validCurved(value: unknown): boolean {
	const { triangles, bulgeM } = (value ?? {}) as Record<string, unknown>;
	return (
		Array.isArray(triangles) &&
		triangles.length > 0 &&
		triangles.length % 9 === 0 &&
		triangles.every(finite) &&
		finite(bulgeM) &&
		bulgeM > 0
	);
}

function validPlanarCharts(m: Record<string, unknown>): boolean {
	if (!nonEmpty(m.domainKey) || !Array.isArray(m.charts) || m.charts.length === 0) return false;
	const ids = new Set<string>();
	for (const chart of m.charts as unknown[]) {
		if (typeof chart !== 'object' || chart === null) return false;
		const c = chart as Record<string, unknown>;
		if (!nonEmpty(c.chartId) || !nonEmpty(c.component)) return false;
		if (c.side !== 'front' && c.side !== 'back') return false;
		const key = `${c.chartId}|${c.side}|${c.component}`;
		if (ids.has(key)) return false;
		ids.add(key);
		if (![c.origin, c.uAxis, c.vAxis, c.normal].every(finiteVec3)) return false;
		if (!finite(c.planeToleranceM) || (c.planeToleranceM as number) <= 0) return false;
		if (!Array.isArray(c.rects) || c.rects.length === 0) return false;
		if (
			!optional(
				c.outline,
				(o) => Array.isArray(o) && o.length > 0 && o.length % 6 === 0 && o.every(finite),
			)
		)
			return false;
		if (!optional(c.curved, validCurved)) return false;
		for (const rect of c.rects as unknown[]) {
			if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(finite)) return false;
			if (
				!((rect[1] as number) > (rect[0] as number)) ||
				!((rect[3] as number) > (rect[2] as number))
			)
				return false;
		}
	}
	return true;
}

function resolvePlanarCharts(
	mapping: ForwardPlanarChartsMapping,
	hit: SurfaceHit,
	coverageRevision: string,
): ResolvedReceiverAddress {
	let best: { chart: ForwardPlanarChart; u: number; v: number; distance: number } | null = null;
	for (const chart of mapping.charts) {
		if (chart.side !== hit.side) continue;
		const dx = hit.position[0] - chart.origin[0];
		const dy = hit.position[1] - chart.origin[1];
		const dz = hit.position[2] - chart.origin[2];
		if (chart.curved) continue;
		const distance = Math.abs(dx * chart.normal[0] + dy * chart.normal[1] + dz * chart.normal[2]);
		if (!(distance <= chart.planeToleranceM)) continue;
		const u = dx * chart.uAxis[0] + dy * chart.uAxis[1] + dz * chart.uAxis[2];
		const v = dx * chart.vAxis[0] + dy * chart.vAxis[1] + dz * chart.vAxis[2];
		if (!chart.rects.some((r) => u >= r[0] && u < r[1] && v >= r[2] && v < r[3])) continue;
		if (chart.outline && trianglesSide(chart.outline, u, v) <= 0) continue;
		if (
			best === null ||
			distance < best.distance ||
			(distance === best.distance && chart.outline !== undefined)
		)
			best = { chart, u, v, distance };
	}
	// The flat parts of a thing come first: a hit near an edge can lie as near to a round part.
	if (best === null)
		for (const chart of mapping.charts) {
			if (chart.side !== hit.side || !chart.curved) continue;
			const { triangles, bulgeM } = chart.curved;
			const place = placeOnCurved(chart, triangles, bulgeM, hit.position);
			if (place && (best === null || place.distance < best.distance)) best = { chart, ...place };
		}
	if (best === null) return { kind: 'excluded', reason: 'outside-receiver-charts' };
	return {
		kind: 'address',
		address: surfaceAddressFromOpticalHit(hit, coverageRevision, {
			component: best.chart.component,
			chart: { kind: 's1-chart', chartId: best.chart.chartId, u: best.u, v: best.v },
		}),
		domainKey: mapping.domainKey,
	};
}

const MATCH_KEYS = new Set([
	'occurrencePath',
	'materialId',
	'groupIndex',
	'materialIndex',
	'sourceTriangle',
]);

function validMatch(value: unknown): boolean {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
	const match = value as Record<string, unknown>;
	const keys = Object.keys(match);
	if (keys.length === 0 || keys.some((key) => !MATCH_KEYS.has(key))) return false;
	return (
		optional(match.occurrencePath, nonEmpty) &&
		optional(match.materialId, nonEmpty) &&
		optional(match.groupIndex, nonNegativeInt) &&
		optional(match.materialIndex, nonNegativeInt) &&
		optional(match.sourceTriangle, nonNegativeInt)
	);
}

function matches(match: ForwardSurfaceResolverMatch, hit: SurfaceHit): boolean {
	return (
		(match.occurrencePath === undefined || match.occurrencePath === hit.instancePath) &&
		(match.materialId === undefined || match.materialId === hit.materialId) &&
		(match.groupIndex === undefined || match.groupIndex === hit.groupIndex) &&
		(match.materialIndex === undefined || match.materialIndex === hit.materialIndex) &&
		(match.sourceTriangle === undefined || match.sourceTriangle === hit.sourceTriangle)
	);
}

/**
 * Default adapter mapping a V1 `OpticalHit` to a Stage 1 `SurfaceAddress`
 * using triangle-barycentric coordinates and parity-matched orthonormal frame.
 */
export function surfaceAddressFromOpticalHit(
	hit: SurfaceHit,
	coverageRevision: string,
	options: {
		readonly component?: string;
		readonly activeRange?: number;
		readonly chart?: SurfaceAddress['chart'];
	} = {},
): SurfaceAddress {
	const ng: Vec3 = [hit.normal[0], hit.normal[1], hit.normal[2]];
	const ns: Vec3 = [hit.shading.normal[0], hit.shading.normal[1], hit.shading.normal[2]];
	const [t, bRight] = tangentFrame(ng);
	const parity: 1 | -1 = hit.windingParity === -1 ? -1 : 1;
	const bitangent: Vec3 =
		parity === 1 ? [bRight[0], bRight[1], bRight[2]] : [-bRight[0], -bRight[1], -bRight[2]];
	const check = dot3(cross3(t, bitangent), ng);
	const fixedBitangent: Vec3 =
		check * parity >= 0 ? bitangent : [-bitangent[0], -bitangent[1], -bitangent[2]];
	return {
		identityVersion: G4_IDENTITY_VERSION,
		occurrencePath: hit.instancePath,
		meshRevision: hit.meshRevision,
		activeRange: options.activeRange ?? hit.materialIndex,
		group: hit.groupIndex,
		triangle: hit.sourceTriangle,
		side: hit.side,
		component: options.component ?? 'c0',
		chart: options.chart ?? {
			kind: 'triangle-barycentric',
			barycentric: [hit.barycentric[0], hit.barycentric[1], hit.barycentric[2]],
		},
		position: [hit.position[0], hit.position[1], hit.position[2]],
		geometricNormal: ng,
		shadingNormal: ns,
		frame: { normal: ng, tangent: t, bitangent: fixedBitangent },
		parity,
		coverageRevision,
	};
}

/** Admit one immutable, declarative receiver resolver owned by the producer. */
export function admitForwardSurfaceResolver(
	spec: ForwardSurfaceResolverSpec,
): ForwardSurfaceResolver {
	let owned: ForwardSurfaceResolverSpec;
	try {
		owned = freezeContract(spec);
	} catch (error) {
		throw new Error(
			`unqualified-receiver-resolver: Invalid resolver specification (${error instanceof Error ? error.message : 'invalid'}).`,
		);
	}
	if (
		!nonEmpty(owned.coverageRevision) ||
		!validMapping(owned.default) ||
		(owned.rules !== undefined &&
			(!Array.isArray(owned.rules) ||
				!owned.rules.every(
					(rule) =>
						typeof rule === 'object' &&
						rule !== null &&
						validMatch(rule.match) &&
						validMapping(rule.result),
				)))
	) {
		throw new Error('unqualified-receiver-resolver: Invalid resolver specification.');
	}
	const rules = owned.rules ?? [];
	const resolver: ForwardSurfaceResolver = (hit) => {
		const rule = rules.find((entry) => matches(entry.match, hit));
		const result = rule ? rule.result : owned.default;
		if (result === null) return null;
		if (result.kind === 'excluded')
			return result.reason === undefined
				? { kind: 'excluded' }
				: { kind: 'excluded', reason: result.reason };
		if (result.kind === 'unresolved') return { kind: 'unresolved', reason: result.reason };
		if (result.kind === 's1-planar-charts')
			return resolvePlanarCharts(result, hit, owned.coverageRevision);
		const base = surfaceAddressFromOpticalHit(hit, owned.coverageRevision, {
			...(result.component !== undefined ? { component: result.component } : {}),
			...(result.activeRange !== undefined ? { activeRange: result.activeRange } : {}),
			...(result.kind === 's1-chart'
				? {
						chart: { kind: 's1-chart' as const, chartId: result.chartId, u: result.u, v: result.v },
					}
				: {}),
		});
		const address = result.triangle !== undefined ? { ...base, triangle: result.triangle } : base;
		return {
			kind: 'address',
			address,
			...(result.domainKey !== undefined ? { domainKey: result.domainKey } : {}),
		};
	};
	Object.freeze(resolver);
	ADMITTED_SURFACE_RESOLVERS.set(resolver, {
		descriptor: encodeCanonicalTuple(['g4-forward-receiver-resolver/v1', owned]),
	});
	return resolver;
}

export function isAdmittedForwardSurfaceResolver(value: unknown): value is ForwardSurfaceResolver {
	return (
		typeof value === 'function' && ADMITTED_SURFACE_RESOLVERS.has(value as ForwardSurfaceResolver)
	);
}

export function admittedForwardSurfaceResolverDescriptor(
	resolver: ForwardSurfaceResolver,
): string | null {
	return ADMITTED_SURFACE_RESOLVERS.get(resolver)?.descriptor ?? null;
}
