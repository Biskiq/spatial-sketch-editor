/**
 * G4 Stage 2a · Owned receiver-address resolver boundary (A4, A10).
 *
 * A qualified resolver is immutable plain-data configuration admitted into a
 * private registry. Arbitrary closure functions are not accepted as producer
 * inputs because their external mutable state cannot be bounded or published.
 */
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

export type ForwardSurfaceResolver = (hit: OpticalHit) => ResolvedReceiverAddress | null;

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
	| { readonly kind: 'excluded'; readonly reason?: string }
	| { readonly kind: 'unresolved'; readonly reason: string };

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
	if (m.kind !== 's1-chart' && m.kind !== 'triangle-barycentric') return false;
	if (!optional(m.domainKey, nonEmpty) || !optional(m.component, nonEmpty)) return false;
	if (!optional(m.activeRange, nonNegativeInt) || !optional(m.triangle, nonNegativeInt))
		return false;
	if (m.kind === 'triangle-barycentric') return true;
	return nonEmpty(m.chartId) && finite(m.u) && finite(m.v);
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

function matches(match: ForwardSurfaceResolverMatch, hit: OpticalHit): boolean {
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
	hit: OpticalHit,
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
