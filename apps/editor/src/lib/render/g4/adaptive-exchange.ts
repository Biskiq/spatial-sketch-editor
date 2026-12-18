/**
 * G4 Stage 5b · adaptive physical exchange partitions.
 *
 * The physical geometry remains D1's real clipped patch triangles. Refinement
 * splits those triangles in their own planes (exact partition, no proxy box),
 * rebuilds rows only for changed origins or reciprocal partners, and hands the
 * new partition to the same reciprocal `buildOperator` and single D1 solve.
 * Sampling contracts from Stage 5a bound split fanout/depth, while trigger
 * uncertainty uses independent replicate probes; forward ray generation remains
 * D1's area-uniform cosine law with stable per-patch streams.
 */
import type { Vec3 } from '../atmosphere/types';
import { queryOpticalScene } from '../optics/query';
import type { BuiltOccurrence, OpticalScene } from '../optics/scene';
import type { QueryResult } from '../optics/types';
import {
	countHit,
	coveredAt,
	emptyRow,
	globalPatch,
	grow,
	type CastWork,
	type PatchSet,
	type RayRow,
	samplePatch,
} from '../diffuse/exchange';
import { buildOperator, type Operator, type Projection } from '../diffuse/operator';
import { patchOfHit, type PatchGeometry } from '../diffuse/patches';
import { basis, cosineDirection, streamForKey, vec3 } from '../diffuse/random';
import { retentionDomain, retainRow, segmentHits, type Box } from '../diffuse/retention';
import { ENVELOPE } from '../diffuse/sources';
import { BURIED, ESCAPE, NON_RECEIVING, OCCLUDED, REMOVED, UNCERTAIN } from '../diffuse/types';
import { executeBoundedSplit } from './sampling-splitting';
import { meanConfidenceInterval95 } from './sampling-inference';
import { REJECTED } from '../diffuse/exchange';

export const ADAPTIVE_EXCHANGE_CONTRACT = 'g4-adaptive-exchange/v1' as const;

export type AdaptiveExchangeSignal = {
	readonly patchKey: string;
	/** Integrated incident scalar flux on the patch (same units as density × area). */
	readonly incidentFlux?: number;
	/** Flux centroid in the patch's [0,1]×[0,1] tangent bounding frame. */
	readonly fluxCentroidFraction?: readonly [number, number];
	/** RMS flux spread as a fraction of the patch's tangent bounding box. */
	readonly fluxSpread?: readonly [number, number];
	/** Explicit 0..1 concentration when the caller has a better estimator. */
	readonly fluxConcentration?: number;
	/** Relative within-patch material response variation, 0..1. */
	readonly materialVariation?: number;
	/** Nearby receiver separation divided by the patch's linear size. */
	readonly nearFieldRatio?: number;
	/** 0..1 visibility-gradient proxy from independent probes. */
	readonly visibilityGradient?: number;
	/** 0..1 independent secondary error probe. */
	readonly secondaryErrorProbe?: number;
};

export type AdaptiveRefinementMode = 'quad' | 'binary';

export type AdaptivePlanOptions = {
	readonly maxDepth?: number;
	readonly maxNewPatches?: number;
	readonly maxNewBytes?: number;
	readonly bytesPerNewPatch?: number;
	readonly mode?: AdaptiveRefinementMode;
	readonly selection?: 'combined' | 'flux-only';
	readonly minPriority?: number;
	readonly hysteresis?: number;
	readonly previouslyRefinedKeys?: ReadonlySet<string>;
	readonly minFluxShare?: number;
};

export type AdaptiveSplit = {
	readonly patchKey: string;
	readonly patchIndex: number;
	readonly mode: AdaptiveRefinementMode;
	readonly depth: number;
	readonly requestedFanout: number;
	readonly splitFraction: readonly [number, number];
	readonly priority: number;
	readonly triggers: readonly string[];
	readonly components: {
		readonly flux: number;
		readonly material: number;
		readonly nearField: number;
		readonly visibility: number;
		readonly secondaryProbe: number;
	};
	readonly ancestry: readonly number[];
};

export type AdaptivePlanRejection = {
	readonly patchKey: string;
	readonly reason: string;
	readonly priority: number;
	readonly triggers: readonly string[];
};

export type AdaptiveExchangePlan = {
	readonly contract: typeof ADAPTIVE_EXCHANGE_CONTRACT;
	readonly splits: readonly AdaptiveSplit[];
	readonly rejected: readonly AdaptivePlanRejection[];
	readonly newPatches: number;
	readonly estimatedBytes: number;
	readonly maxDepth: number;
};

type PatchFrame = {
	readonly origin: Vec3;
	readonly u: Vec3;
	readonly v: Vec3;
	readonly minU: number;
	readonly maxU: number;
	readonly minV: number;
	readonly maxV: number;
};

function dot(a: Vec3, b: Vec3) {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function sub(a: Vec3, b: Vec3): Vec3 {
	return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function clamp01(value: number) {
	return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

function patchDepth(patch: Pick<PatchGeometry, 'key'>) {
	const matches = patch.key.match(/#r\d+:[0-9a-f]+/g);
	return matches ? matches.length : 0;
}

function patchAncestry(key: string): number[] {
	const branches = key.match(/#r\d+:[0-9a-f]+[a-z0-9]/g);
	if (!branches) return [];
	return branches.map((segment) => {
		const branch = segment[segment.length - 1]!;
		return branch >= 'a' ? branch.charCodeAt(0) - 'a'.charCodeAt(0) : Number(branch);
	});
}

function geometryDigest(patch: Pick<PatchGeometry, 'triangles' | 'normals' | 'faces'>) {
	const view = new DataView(new ArrayBuffer(8));
	let hash = 0x811c9dc5;
	const addNumber = (value: number) => {
		view.setFloat64(0, value, true);
		for (let i = 0; i < 8; i++) {
			hash ^= view.getUint8(i);
			hash = Math.imul(hash, 0x01000193) >>> 0;
		}
	};
	for (const value of patch.triangles) addNumber(value);
	for (const value of patch.normals) addNumber(value);
	for (const value of patch.faces) addNumber(value);
	return hash.toString(16).padStart(8, '0');
}

function patchFrame(patch: PatchGeometry): PatchFrame {
	const [u, v] = basis(patch.normal);
	let minU = Number.POSITIVE_INFINITY;
	let maxU = Number.NEGATIVE_INFINITY;
	let minV = Number.POSITIVE_INFINITY;
	let maxV = Number.NEGATIVE_INFINITY;
	for (let i = 0; i < patch.triangles.length; i += 3) {
		const p: Vec3 = [patch.triangles[i]!, patch.triangles[i + 1]!, patch.triangles[i + 2]!];
		const pu = dot(p, u);
		const pv = dot(p, v);
		minU = Math.min(minU, pu);
		maxU = Math.max(maxU, pu);
		minV = Math.min(minV, pv);
		maxV = Math.max(maxV, pv);
	}
	if (!(maxU > minU) || !(maxV > minV)) {
		const pu = dot(patch.centroid, u);
		const pv = dot(patch.centroid, v);
		return {
			origin: patch.centroid,
			u,
			v,
			minU: pu - 1e-6,
			maxU: pu + 1e-6,
			minV: pv - 1e-6,
			maxV: pv + 1e-6,
		};
	}
	return { origin: patch.centroid, u, v, minU, maxU, minV, maxV };
}

type HalfSpace = { readonly axis: 'u' | 'v'; readonly keep: 'min' | 'max'; readonly value: number };

function clipPolygonHalfSpace(
	polygon: readonly Vec3[],
	axis: Vec3,
	splitValue: number,
	keep: 'min' | 'max',
): Vec3[] {
	const out: Vec3[] = [];
	const sign = keep === 'min' ? 1 : -1;
	const signed = (p: Vec3) => sign * (dot(p, axis) - splitValue);
	for (let i = 0; i < polygon.length; i++) {
		const a = polygon[i]!;
		const b = polygon[(i + 1) % polygon.length]!;
		const da = signed(a);
		const db = signed(b);
		const eps = 1e-12;
		if (da <= eps) out.push(a);
		if (da <= eps !== db <= eps) {
			const t = da / (da - db);
			out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])]);
		}
	}
	// Remove duplicate boundary vertices produced by on-plane triangles.
	const dedup: Vec3[] = [];
	for (const p of out) {
		const last = dedup[dedup.length - 1];
		if (!last || Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]) > 1e-11) dedup.push(p);
	}
	if (
		dedup.length > 1 &&
		Math.hypot(
			dedup[0]![0] - dedup[dedup.length - 1]![0],
			dedup[0]![1] - dedup[dedup.length - 1]![1],
			dedup[0]![2] - dedup[dedup.length - 1]![2],
		) <= 1e-11
	)
		dedup.pop();
	return dedup;
}

function buildChildPatch(
	parent: PatchGeometry,
	frame: PatchFrame,
	splitU: number,
	splitV: number,
	mode: AdaptiveRefinementMode,
	childIndex: number,
	childHalfSpaces: readonly HalfSpace[],
): PatchGeometry | null {
	const triangles: number[] = [];
	const normals: number[] = [];
	const faces: number[] = [];
	let area = 0;
	let cx = 0;
	let cy = 0;
	let cz = 0;
	let nx = 0;
	let ny = 0;
	let nz = 0;
	for (let tri = 0; tri < parent.faces.length; tri++) {
		const base = tri * 9;
		let polygon: Vec3[] = [
			[parent.triangles[base]!, parent.triangles[base + 1]!, parent.triangles[base + 2]!],
			[parent.triangles[base + 3]!, parent.triangles[base + 4]!, parent.triangles[base + 5]!],
			[parent.triangles[base + 6]!, parent.triangles[base + 7]!, parent.triangles[base + 8]!],
		];
		for (const space of childHalfSpaces) {
			const axis = space.axis === 'u' ? frame.u : frame.v;
			const value = space.axis === 'u' ? splitU : splitV;
			polygon = clipPolygonHalfSpace(polygon, axis, value, space.keep);
			if (polygon.length < 3) break;
		}
		if (polygon.length < 3) continue;
		const n: Vec3 = [
			parent.normals[tri * 3]!,
			parent.normals[tri * 3 + 1]!,
			parent.normals[tri * 3 + 2]!,
		];
		for (let k = 1; k < polygon.length - 1; k++) {
			const a = polygon[0]!;
			const b = polygon[k]!;
			const c = polygon[k + 1]!;
			const ab = sub(b, a);
			const ac = sub(c, a);
			const cr = cross(ab, ac);
			const triArea = 0.5 * Math.hypot(cr[0], cr[1], cr[2]);
			if (!(triArea > 1e-14)) continue;
			triangles.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
			normals.push(n[0], n[1], n[2]);
			faces.push(parent.faces[tri]!);
			area += triArea;
			const mx = (a[0] + b[0] + c[0]) / 3;
			const my = (a[1] + b[1] + c[1]) / 3;
			const mz = (a[2] + b[2] + c[2]) / 3;
			cx += mx * triArea;
			cy += my * triArea;
			cz += mz * triArea;
			nx += n[0] * triArea;
			ny += n[1] * triArea;
			nz += n[2] * triArea;
		}
	}
	if (!(area > 1e-13) || triangles.length === 0) return null;
	const normalLength = Math.hypot(nx, ny, nz);
	const normal: Vec3 =
		normalLength > 0
			? [nx / normalLength, ny / normalLength, nz / normalLength]
			: [...parent.normal];
	const fitted: Pick<PatchGeometry, 'triangles' | 'normals' | 'faces'> = {
		triangles: Float64Array.from(triangles),
		normals: Float64Array.from(normals),
		faces: Int32Array.from(faces),
	};
	const digest = geometryDigest(fitted);
	const depth = patchDepth(parent) + 1;
	const branch = mode === 'quad' ? String(childIndex) : childIndex === 0 ? 'a' : 'b';
	const identity = `${digest}${branch}`;
	const cdf = new Float64Array(faces.length);
	let cumulative = 0;
	let offset = 0;
	for (let tri = 0; tri < faces.length; tri++) {
		const a = [triangles[offset]!, triangles[offset + 1]!, triangles[offset + 2]!] as Vec3;
		const b = [triangles[offset + 3]!, triangles[offset + 4]!, triangles[offset + 5]!] as Vec3;
		const c = [triangles[offset + 6]!, triangles[offset + 7]!, triangles[offset + 8]!] as Vec3;
		const cr = cross(sub(b, a), sub(c, a));
		cumulative += 0.5 * Math.hypot(cr[0], cr[1], cr[2]);
		cdf[tri] = cumulative;
		offset += 9;
	}
	for (let i = 0; i < cdf.length; i++) cdf[i] = cdf[i]! / cumulative;
	// The digest plus branch ordinal identifies the physical child across epochs.
	return {
		key: `${parent.key}#r${depth}:${identity}`,
		samplingKey: `${parent.key}#r${depth}:${identity}`,
		domain: `adaptive:${digest}:${branch}`,
		path: parent.path,
		range: parent.range,
		side: parent.side,
		material: parent.material,
		area,
		centroid: [cx / area, cy / area, cz / area],
		normal,
		triangles: fitted.triangles,
		normals: fitted.normals,
		faces: fitted.faces,
		cdf,
		covered: parent.covered,
	};
}

export type SplitPatchResult = {
	readonly ok: boolean;
	readonly reason: string | null;
	readonly children: readonly PatchGeometry[];
	readonly parentArea: number;
	readonly childArea: number;
};

/** Split a physical patch by planes through its tangent bounding box. */
export function splitPatchGeometry(
	patch: PatchGeometry,
	options: {
		readonly mode?: AdaptiveRefinementMode;
		readonly splitFraction?: readonly [number, number];
	} = {},
): SplitPatchResult {
	const mode = options.mode ?? 'quad';
	const fraction = options.splitFraction ?? [0.5, 0.5];
	const frame = patchFrame(patch);
	const fu = Math.max(0.25, Math.min(0.75, Number.isFinite(fraction[0]) ? fraction[0] : 0.5));
	const fv = Math.max(0.25, Math.min(0.75, Number.isFinite(fraction[1]) ? fraction[1] : 0.5));
	const splitU = frame.minU + fu * (frame.maxU - frame.minU);
	const splitV = frame.minV + fv * (frame.maxV - frame.minV);
	const specs: { spaces: readonly HalfSpace[]; index: number }[] = [];
	if (mode === 'quad') {
		const uMin: HalfSpace = { axis: 'u', keep: 'min', value: splitU };
		const uMax: HalfSpace = { axis: 'u', keep: 'max', value: splitU };
		const vMin: HalfSpace = { axis: 'v', keep: 'min', value: splitV };
		const vMax: HalfSpace = { axis: 'v', keep: 'max', value: splitV };
		specs.push({ spaces: [uMin, vMin], index: 0 });
		specs.push({ spaces: [uMax, vMin], index: 1 });
		specs.push({ spaces: [uMin, vMax], index: 2 });
		specs.push({ spaces: [uMax, vMax], index: 3 });
	} else {
		const axis = Math.abs(fu - 0.5) > Math.abs(fv - 0.5) ? 'u' : 'v';
		const value = axis === 'u' ? splitU : splitV;
		specs.push({ spaces: [{ axis, keep: 'min', value }], index: 0 });
		specs.push({ spaces: [{ axis, keep: 'max', value }], index: 1 });
	}
	const children: PatchGeometry[] = [];
	for (const spec of specs) {
		const child = buildChildPatch(patch, frame, splitU, splitV, mode, spec.index, spec.spaces);
		if (child) children.push(child);
	}
	const childArea = children.reduce((sum, child) => sum + child.area, 0);
	const expected = mode === 'quad' ? 4 : 2;
	const ok =
		children.length === expected &&
		Math.abs(childArea - patch.area) <= Math.max(1e-10, 2e-9 * patch.area);
	return {
		ok,
		reason: ok ? null : children.length !== expected ? 'empty-child' : 'area-not-conserved',
		children: ok ? children : [],
		parentArea: patch.area,
		childArea,
	};
}

function projectToFraction(frame: PatchFrame, p: Vec3): [number, number] {
	return [
		(dot(p, frame.u) - frame.minU) / (frame.maxU - frame.minU),
		(dot(p, frame.v) - frame.minV) / (frame.maxV - frame.minV),
	];
}

const TRIANGLE_QUAD_POINTS: readonly (readonly [number, number, number, number])[] = [
	[1 / 3, 1 / 3, 1 / 3, 0.225],
	[0.0597158717, 0.4701420641, 0.4701420641, 0.1323941527],
	[0.4701420641, 0.0597158717, 0.4701420641, 0.1323941527],
	[0.4701420641, 0.4701420641, 0.0597158717, 0.1323941527],
	[0.7974269853, 0.1012865073, 0.1012865073, 0.1259391805],
	[0.1012865073, 0.7974269853, 0.1012865073, 0.1259391805],
	[0.1012865073, 0.1012865073, 0.7974269853, 0.1259391805],
];

/**
 * Measure physical patch signals on the real clipped triangles: flux centroid
 * and spread, within-patch response variation and nearest different-surface
 * separation. `densityAt` may wrap a Stage 3a reconstructed field or any
 * independent physical probe.
 */
export function measureAdaptiveExchangeSignals(input: {
	readonly set: PatchSet;
	readonly densityAt?: (position: Vec3) => number;
	readonly responseAt?: (position: Vec3) => number;
}): Map<string, AdaptiveExchangeSignal> {
	const frames = input.set.patches.map((patch) => patchFrame(patch));
	const out = new Map<string, AdaptiveExchangeSignal>();
	const patches = input.set.patches;
	for (let index = 0; index < patches.length; index++) {
		const patch = patches[index]!;
		const frame = frames[index]!;
		let totalFlux = 0;
		let momentU = 0;
		let momentV = 0;
		let momentUU = 0;
		let momentVV = 0;
		let responseWeight = 0;
		let responseSum = 0;
		let responseSquareSum = 0;
		for (let tri = 0; tri < patch.faces.length; tri++) {
			const base = tri * 9;
			const a: Vec3 = [
				patch.triangles[base]!,
				patch.triangles[base + 1]!,
				patch.triangles[base + 2]!,
			];
			const b: Vec3 = [
				patch.triangles[base + 3]!,
				patch.triangles[base + 4]!,
				patch.triangles[base + 5]!,
			];
			const c: Vec3 = [
				patch.triangles[base + 6]!,
				patch.triangles[base + 7]!,
				patch.triangles[base + 8]!,
			];
			const cr = cross(sub(b, a), sub(c, a));
			const triArea = 0.5 * Math.hypot(cr[0], cr[1], cr[2]);
			for (const [l0, l1, l2, weight] of TRIANGLE_QUAD_POINTS) {
				const p: Vec3 = [
					l0 * a[0] + l1 * b[0] + l2 * c[0],
					l0 * a[1] + l1 * b[1] + l2 * c[1],
					l0 * a[2] + l1 * b[2] + l2 * c[2],
				];
				const sampleArea = triArea * weight;
				const density = input.densityAt ? Math.max(0, input.densityAt(p)) : 1;
				const fluxWeight = density * sampleArea;
				totalFlux += fluxWeight;
				const [fu, fv] = projectToFraction(frame, p);
				momentU += fluxWeight * fu;
				momentV += fluxWeight * fv;
				momentUU += fluxWeight * fu * fu;
				momentVV += fluxWeight * fv * fv;
				const response = input.responseAt ? Math.max(0, input.responseAt(p)) : 1;
				responseWeight += sampleArea;
				responseSum += sampleArea * response;
				responseSquareSum += sampleArea * response * response;
			}
		}
		let fluxCentroidFraction: [number, number] | undefined;
		let fluxSpread: [number, number] | undefined;
		let fluxConcentration: number | undefined;
		if (totalFlux > 0) {
			const cu = momentU / totalFlux;
			const cv = momentV / totalFlux;
			const varianceU = Math.max(0, momentUU / totalFlux - cu * cu);
			const varianceV = Math.max(0, momentVV / totalFlux - cv * cv);
			const spreadU = Math.sqrt(varianceU);
			const spreadV = Math.sqrt(varianceV);
			fluxCentroidFraction = [cu, cv];
			fluxSpread = [spreadU, spreadV];
			// A uniform patch has RMS spread ~0.289 per axis. A localized spot has
			// small spread and a high concentration; density magnitude is normalized
			// by the planner against the set's peak.
			fluxConcentration = clamp01(1 - Math.hypot(spreadU, spreadV) / 0.4);
		}
		let materialVariation: number | undefined;
		if (responseWeight > 0) {
			const mean = responseSum / responseWeight;
			const variance = Math.max(0, responseSquareSum / responseWeight - mean * mean);
			materialVariation = clamp01(Math.sqrt(variance) / Math.max(mean, 1e-9));
		}
		let nearFieldRatio: number | undefined;
		let minDistance = Number.POSITIVE_INFINITY;
		const linearSize = Math.max(1e-9, Math.sqrt(Math.max(patch.area, 0)));
		for (let otherIndex = 0; otherIndex < patches.length; otherIndex++) {
			if (otherIndex === index) continue;
			const other = patches[otherIndex]!;
			if (other.path === patch.path) continue;
			const distance = Math.hypot(
				other.centroid[0] - patch.centroid[0],
				other.centroid[1] - patch.centroid[1],
				other.centroid[2] - patch.centroid[2],
			);
			if (distance < minDistance) minDistance = distance;
		}
		if (Number.isFinite(minDistance)) nearFieldRatio = minDistance / linearSize;
		const signal: AdaptiveExchangeSignal = {
			patchKey: patch.key,
			...(input.densityAt ? { incidentFlux: totalFlux } : {}),
			...(fluxCentroidFraction ? { fluxCentroidFraction } : {}),
			...(fluxSpread ? { fluxSpread } : {}),
			...(fluxConcentration !== undefined ? { fluxConcentration } : {}),
			...(materialVariation !== undefined ? { materialVariation } : {}),
			...(nearFieldRatio !== undefined ? { nearFieldRatio } : {}),
		};
		out.set(patch.key, signal);
	}
	return out;
}

function scoreSignal(
	signal: AdaptiveExchangeSignal,
	maxFlux: number,
	selection: 'combined' | 'flux-only',
): {
	priority: number;
	triggers: string[];
	components: {
		flux: number;
		material: number;
		nearField: number;
		visibility: number;
		secondaryProbe: number;
	};
} {
	const fluxPresence =
		maxFlux > 0 && signal.incidentFlux !== undefined
			? Math.sqrt(clamp01(signal.incidentFlux / maxFlux))
			: 0;
	const concentration =
		signal.fluxConcentration ??
		(signal.fluxSpread
			? clamp01(1 - Math.hypot(signal.fluxSpread[0], signal.fluxSpread[1]) / 0.4)
			: 0);
	const flux = clamp01(concentration * (0.35 + 0.65 * fluxPresence));
	const material = clamp01(signal.materialVariation ?? 0);
	const nearField =
		signal.nearFieldRatio !== undefined && Number.isFinite(signal.nearFieldRatio)
			? clamp01(1 - Math.max(0, signal.nearFieldRatio))
			: 0;
	const visibility = clamp01(signal.visibilityGradient ?? 0);
	const secondaryProbe = clamp01(signal.secondaryErrorProbe ?? 0);
	const triggers: string[] = [];
	if (flux >= 0.35) triggers.push('flux-concentration');
	if (selection === 'combined') {
		if (material >= 0.25) triggers.push('material-variation');
		if (nearField >= 0.35) triggers.push('near-field');
		if (visibility >= 0.35) triggers.push('visibility-gradient');
		if (secondaryProbe >= 0.35) triggers.push('secondary-probe');
	}
	const priority =
		selection === 'flux-only'
			? flux
			: Math.max(flux, 0.8 * material, 0.9 * nearField, 0.7 * visibility, 1.1 * secondaryProbe);
	return {
		priority,
		triggers,
		components: { flux, material, nearField, visibility, secondaryProbe },
	};
}

/** Choose bounded physical patch splits from measured signals. */
export function planAdaptiveExchangeRefinement(input: {
	readonly set: PatchSet;
	readonly signals: ReadonlyMap<string, AdaptiveExchangeSignal> | readonly AdaptiveExchangeSignal[];
	readonly options?: AdaptivePlanOptions;
}): AdaptiveExchangePlan {
	const options = input.options ?? {};
	const maxDepth = Math.max(0, Math.floor(options.maxDepth ?? 2));
	const maxNewPatches = Math.max(0, Math.floor(options.maxNewPatches ?? 32));
	const maxNewBytes = options.maxNewBytes ?? Number.POSITIVE_INFINITY;
	const bytesPerNewPatch = options.bytesPerNewPatch ?? 1024;
	const mode = options.mode ?? 'quad';
	const selection = options.selection ?? 'combined';
	const minPriority = Math.max(0, options.minPriority ?? 0.25);
	const hysteresis = clamp01(options.hysteresis ?? 0.15);
	const minFluxShare = Math.max(0, options.minFluxShare ?? 0.02);
	const signalList =
		input.signals instanceof Map ? [...input.signals.values()] : [...input.signals];
	const byKey = new Map(signalList.map((signal) => [signal.patchKey, signal]));
	let maxFlux = 0;
	for (const patch of input.set.patches) {
		const flux = byKey.get(patch.key)?.incidentFlux ?? 0;
		if (Number.isFinite(flux)) maxFlux = Math.max(maxFlux, flux);
	}
	const candidates: {
		patch: PatchGeometry;
		index: number;
		depth: number;
		priority: number;
		triggers: string[];
		components: AdaptiveSplit['components'];
		splitFraction: [number, number];
		ancestry: number[];
	}[] = [];
	const rejected: AdaptivePlanRejection[] = [];
	for (let index = 0; index < input.set.patches.length; index++) {
		const patch = input.set.patches[index]!;
		const signal = byKey.get(patch.key);
		if (!signal) {
			rejected.push({ patchKey: patch.key, reason: 'missing-signal', priority: 0, triggers: [] });
			continue;
		}
		const depth = patchDepth(patch);
		if (depth >= maxDepth) {
			rejected.push({
				patchKey: patch.key,
				reason: 'max-depth',
				priority: 0,
				triggers: [],
			});
			continue;
		}
		if (
			selection === 'flux-only' &&
			maxFlux > 0 &&
			(signal.incidentFlux ?? 0) / maxFlux < minFluxShare
		) {
			rejected.push({
				patchKey: patch.key,
				reason: 'low-flux-share',
				priority: 0,
				triggers: [],
			});
			continue;
		}
		const scored = scoreSignal(signal, maxFlux, selection);
		const previouslyRefined = options.previouslyRefinedKeys?.has(patch.key) === true;
		const threshold = previouslyRefined ? minPriority * (1 - hysteresis) : minPriority;
		if (scored.triggers.length === 0 || scored.priority < threshold) {
			rejected.push({
				patchKey: patch.key,
				reason: scored.triggers.length === 0 ? 'no-trigger' : 'low-priority',
				priority: scored.priority,
				triggers: scored.triggers,
			});
			continue;
		}
		const centroid = signal.fluxCentroidFraction ?? [0.5, 0.5];
		const spread = signal.fluxSpread ?? [0, 0];
		let fraction: [number, number] = [clamp01(centroid[0]), clamp01(centroid[1])];
		if (mode === 'binary') {
			const useU =
				Math.abs(centroid[0] - 0.5) + spread[0] >= Math.abs(centroid[1] - 0.5) + spread[1];
			fraction = useU ? [clamp01(centroid[0]), 0.5] : [0.5, clamp01(centroid[1])];
		}
		candidates.push({
			patch,
			index,
			depth,
			priority: scored.priority,
			triggers: scored.triggers,
			components: scored.components,
			splitFraction: fraction,
			ancestry: patchAncestry(patch.key),
		});
	}
	candidates.sort((a, b) => b.priority - a.priority || a.patch.key.localeCompare(b.patch.key));
	const splits: AdaptiveSplit[] = [];
	let activeDescendants = input.set.patches.length;
	let newPatches = 0;
	let estimatedBytes = 0;
	for (const candidate of candidates) {
		const fanout = mode === 'quad' ? 4 : 2;
		const added = fanout - 1;
		if (newPatches + added > maxNewPatches) {
			rejected.push({
				patchKey: candidate.patch.key,
				reason: 'patch-budget',
				priority: candidate.priority,
				triggers: candidate.triggers,
			});
			continue;
		}
		if (estimatedBytes + added * bytesPerNewPatch > maxNewBytes) {
			rejected.push({
				patchKey: candidate.patch.key,
				reason: 'byte-budget',
				priority: candidate.priority,
				triggers: candidate.triggers,
			});
			continue;
		}
		const decision = executeBoundedSplit<null>({
			parentScore: candidate.priority,
			parentAncestry: candidate.ancestry,
			requestedFanout: fanout,
			activeDescendants: Math.max(0, activeDescendants - 1),
			// Planning enforces the exact maxNewPatches/maxDepth budgets below; this
			// padded executeBoundedSplit call is currently only an ancestry/depth
			// contract gate until Stage 5c supplies real child estimates and caps.
			budget: {
				maxFanout: 4,
				maxActiveDescendants: Math.max(1, input.set.patches.length + maxNewPatches + 3),
				maxAncestryDepth: Math.max(1, maxDepth + 1),
			},
			sampleUnsplit: () => ({ score: candidate.priority, value: null }),
			sampleChild: (childIndex, _ancestry) => ({
				score: candidate.priority * (1 - 0.05 * childIndex),
				value: null,
			}),
		});
		if (decision.status !== 'split') {
			rejected.push({
				patchKey: candidate.patch.key,
				reason: decision.reason,
				priority: candidate.priority,
				triggers: candidate.triggers,
			});
			continue;
		}
		const child = decision.children[0]!;
		splits.push({
			patchKey: candidate.patch.key,
			patchIndex: candidate.index,
			mode,
			depth: candidate.depth + 1,
			requestedFanout: decision.fanout,
			splitFraction: candidate.splitFraction,
			priority: candidate.priority,
			triggers: candidate.triggers,
			components: candidate.components,
			ancestry: child.splitAncestry,
		});
		activeDescendants = activeDescendants - 1 + decision.fanout;
		newPatches += added;
		estimatedBytes += added * bytesPerNewPatch;
	}
	return {
		contract: ADAPTIVE_EXCHANGE_CONTRACT,
		splits,
		rejected,
		newPatches,
		estimatedBytes,
		maxDepth,
	};
}

type AdaptiveHit = {
	readonly target: number;
	readonly distance: number;
	readonly transmission: Vec3;
} | null;

export type AdaptiveResolution = {
	readonly baseSet: PatchSet;
	readonly childrenByBase: readonly (readonly number[])[];
	readonly patches: readonly PatchGeometry[];
	/** Root base-set patch index for each current adaptive patch. */
	readonly baseIndexOf: readonly number[];
};

function pointInPatch(patch: PatchGeometry, point: Vec3): boolean {
	for (let tri = 0; tri < patch.faces.length; tri++) {
		const base = tri * 9;
		const a: Vec3 = [
			patch.triangles[base]!,
			patch.triangles[base + 1]!,
			patch.triangles[base + 2]!,
		];
		const b: Vec3 = [
			patch.triangles[base + 3]!,
			patch.triangles[base + 4]!,
			patch.triangles[base + 5]!,
		];
		const c: Vec3 = [
			patch.triangles[base + 6]!,
			patch.triangles[base + 7]!,
			patch.triangles[base + 8]!,
		];
		const n = cross(sub(b, a), sub(c, a));
		const n2 = dot(n, n);
		if (!(n2 > 0)) continue;
		const edgeScale = Math.sqrt(n2);
		const planeDistance = Math.abs(dot(sub(point, a), n)) / edgeScale;
		if (planeDistance > Math.max(1e-4, 1e-3 * edgeScale)) continue;
		const u = dot(cross(sub(b, point), sub(c, point)), n) / n2;
		const v = dot(cross(sub(c, point), sub(a, point)), n) / n2;
		const w = 1 - u - v;
		if (u >= -1e-5 && v >= -1e-5 && w >= -1e-5) return true;
	}
	return false;
}

/** Locate the physical patch containing a point, or null when no patch covers it. */
export function locatePhysicalPatch(set: PatchSet, point: Vec3): number | null {
	for (let i = 0; i < set.patches.length; i++) {
		const patch = set.patches[i]!;
		if (pointInPatch(patch, point)) return i;
	}
	return null;
}

function resolveAdaptiveTarget(
	resolution: AdaptiveResolution,
	entry: ReturnType<PatchSet['occurrences']['get']>,
	local: number,
	position: Vec3,
): number {
	if (local < 0 || !entry) return local;
	const baseTarget = globalPatch(entry, local, position);
	if (baseTarget < 0) return baseTarget;
	const children = resolution.childrenByBase[baseTarget];
	if (!children || children.length <= 1) return children?.[0] ?? baseTarget;
	for (const index of children) {
		const patch = resolution.patches[index];
		if (patch && pointInPatch(patch, position)) return index;
	}
	// Numerical boundary fallback: nearest child centroid within the parent.
	let best = children[0]!;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (const index of children) {
		const patch = resolution.patches[index]!;
		const center = patch.centroid;
		const distance = Math.hypot(
			center[0] - position[0],
			center[1] - position[1],
			center[2] - position[2],
		);
		if (distance < bestDistance) {
			bestDistance = distance;
			best = index;
		}
	}
	return best;
}

function classifyAdaptive(resolution: AdaptiveResolution, result: QueryResult): AdaptiveHit {
	if (result.status === 'uncertain')
		return { target: UNCERTAIN, distance: 0, transmission: [0, 0, 0] };
	if (result.status !== 'incident' && result.status !== 'segment')
		return { target: OCCLUDED, distance: 0, transmission: [0, 0, 0] };
	if (result.termination !== 'surface' || !result.hit)
		return {
			target: ESCAPE,
			distance: Infinity,
			transmission: result.transmission,
		};
	const { hit } = result;
	if (result.transmission.some((value) => value !== 1))
		return { target: OCCLUDED, distance: hit.distance, transmission: [0, 0, 0] };
	const entry = resolution.baseSet.occurrences.get(hit.instancePath);
	if (!hit.receives)
		return {
			target: entry?.local.closed ? BURIED : NON_RECEIVING,
			distance: hit.distance,
			transmission: [0, 0, 0],
		};
	const local = patchOfHit(entry?.local, hit);
	const target = local < 0 ? local : resolveAdaptiveTarget(resolution, entry, local, hit.position);
	if (target === REMOVED)
		return { target: REMOVED, distance: hit.distance, transmission: [0, 0, 0] };
	return { target, distance: hit.distance, transmission: [0, 0, 0] };
}

function castAdaptiveRecord(input: {
	scene: OpticalScene;
	occurrence: BuiltOccurrence;
	patch: PatchGeometry;
	resolution: AdaptiveResolution;
	sample: (index: number, dimension: number) => number;
	row: RayRow;
	k: number;
	offset: number;
	work: CastWork;
}) {
	const point = samplePatch(
		input.patch,
		input.sample(input.k, 0),
		input.sample(input.k, 1),
		input.sample(input.k, 2),
	);
	if (
		input.patch.covered &&
		!coveredAt(input.occurrence, input.patch, point.face, point.position)
	) {
		input.row.target[input.k] = REJECTED;
		input.row.distance[input.k] = 0;
		input.row.weight[input.k] = 0;
		return;
	}
	const origin = vec3((j) => point.position[j]! + point.normal[j]! * input.offset);
	const direction = cosineDirection(
		point.normal,
		basis(point.normal),
		input.sample(input.k, 3),
		input.sample(input.k, 4),
	);
	const result = queryOpticalScene(input.scene, {
		kind: 'incident',
		ray: { origin, direction, mip: 0, blockBackfaces: true },
	});
	input.work.rays++;
	input.work.triangles += result.work.triangles;
	if (result.status === 'uncertain') input.work.uncertain++;
	const hit = classifyAdaptive(input.resolution, result);
	if (!hit) {
		input.row.target[input.k] = UNCERTAIN;
		input.row.distance[input.k] = 0;
		input.row.weight[input.k] = 0;
		return;
	}
	countHit(input.work, hit.target);
	input.row.target[input.k] = hit.target;
	input.row.distance[input.k] = hit.distance;
	input.row.origin.set(origin, input.k * 3);
	input.row.direction.set(direction, input.k * 3);
	input.row.transmission.set(hit.transmission, input.k * 3);
	input.row.weight[input.k] = 1;
}

export type AdaptiveExchangeWork = {
	readonly basePatches: number;
	readonly patches: number;
	readonly splitPatches: number;
	readonly skippedSplits: number;
	readonly newPatches: number;
	readonly retainedRows: number;
	readonly newRows: number;
	readonly affectedRows: number;
	readonly retainedRecords: number;
	readonly recastRecords: number;
	readonly reciprocalRecordsRecast: number;
	readonly targetChangedRecords: number;
	readonly invalidatedPathRecords: number;
	readonly newRecords: number;
	readonly castRays: number;
	readonly triangles: number;
	readonly uncertain: number;
	readonly recastSamples: number;
	readonly geometryAreaBefore: number;
	readonly geometryAreaAfter: number;
	readonly geometryAreaError: number;
	readonly maxChildAreaError: number;
	readonly predicateBytes: number;
	readonly rowBytes: number;
	readonly operatorBytes: number;
	readonly totalBytes: number;
	readonly projectedMass: number;
	readonly rawMass: number;
	readonly maxReciprocityErrorM2: number;
	readonly maxRowSum: number;
	readonly reciprocalProjection: string;
	readonly generation: number;
	readonly milliseconds: number;
};

export type AdaptiveExchangeState = {
	readonly contract: typeof ADAPTIVE_EXCHANGE_CONTRACT;
	readonly set: PatchSet;
	readonly rows: readonly RayRow[];
	readonly operator: Operator;
	readonly resolution: AdaptiveResolution;
	readonly generation: number;
	readonly seed: number;
	readonly rays: number;
	readonly plan: AdaptiveExchangePlan;
	readonly work: AdaptiveExchangeWork;
};

function patchArrayBytes(patch: PatchGeometry) {
	return (
		patch.triangles.byteLength +
		patch.normals.byteLength +
		patch.faces.byteLength +
		patch.cdf.byteLength +
		256
	);
}

function rowArrayBytes(row: RayRow) {
	return (
		row.target.byteLength +
		row.distance.byteLength +
		row.origin.byteLength +
		row.direction.byteLength +
		row.transmission.byteLength +
		row.weight.byteLength
	);
}

function operatorReciprocityError(operator: Operator) {
	let max = 0;
	const lookup = (i: number, j: number) => {
		for (let e = operator.rowPtr[i]!; e < operator.rowPtr[i + 1]!; e++)
			if (operator.col[e] === j) return operator.value[e]!;
		return 0;
	};
	for (let i = 0; i < operator.n; i++)
		for (let e = operator.rowPtr[i]!; e < operator.rowPtr[i + 1]!; e++) {
			const j = operator.col[e]!;
			if (j < i) continue;
			const a = operator.area[i]! * operator.value[e]!;
			const b = operator.area[j]! * lookup(j, i);
			max = Math.max(max, Math.abs(a - b));
		}
	return max;
}

/** Build a new adaptive partition, retaining unaffected rows and recasting affected ones. */
export function refineExchangePartition(input: {
	readonly scene: OpticalScene;
	readonly baseSet: PatchSet;
	readonly plan: AdaptiveExchangePlan;
	readonly previous?: AdaptiveExchangeState | null;
	readonly seed?: number;
	readonly rays?: number;
	readonly offset?: number;
	readonly generation?: number;
	readonly projection?: Projection;
	readonly invalidatedPaths?: ReadonlySet<string>;
	readonly changedBoxes?: readonly { readonly min: Vec3; readonly max: Vec3 }[];
}): AdaptiveExchangeState {
	const start = performance.now();
	const projection = input.projection ?? 'balance';
	const seed = input.seed ?? 0x51b5;
	const rays = Math.max(1, Math.floor(input.rays ?? 128));
	const offset = input.offset ?? 1e-4;
	// Never mix retained rows from a previous state built with another seed:
	// treat that state as absent (cold rebuild), or reject chained calls below.
	const previous =
		input.previous !== undefined && input.previous !== null && input.previous.seed === seed
			? input.previous
			: null;
	const generation = input.generation ?? (previous?.generation ?? 0) + 1;
	const splitByKey = new Map(input.plan.splits.map((split) => [split.patchKey, split]));
	const chained =
		input.baseSet.occurrences.size === 0 && previous !== null && previous.set === input.baseSet;
	if (input.baseSet.occurrences.size === 0 && !chained)
		throw new Error('refineExchangePartition needs base occurrences or a matching previous state.');
	const rootBaseSet = chained ? previous!.resolution.baseSet : input.baseSet;
	const patches: PatchGeometry[] = [];
	const rootBaseToAdaptive: number[][] = rootBaseSet.patches.map(() => []);
	const adaptiveToRootBase: number[] = [];
	let splitPatches = 0;
	let skippedSplits = 0;
	let maxChildAreaError = 0;
	for (let baseIndex = 0; baseIndex < input.baseSet.patches.length; baseIndex++) {
		const basePatch = input.baseSet.patches[baseIndex]!;
		const rootBaseIndex = chained ? previous!.resolution.baseIndexOf[baseIndex]! : baseIndex;
		const split = splitByKey.get(basePatch.key);
		let produced: PatchGeometry[] = [];
		if (split) {
			const result = splitPatchGeometry(basePatch, {
				mode: split.mode,
				splitFraction: split.splitFraction,
			});
			maxChildAreaError = Math.max(
				maxChildAreaError,
				Math.abs(result.childArea - result.parentArea),
			);
			if (result.ok) {
				produced = [...result.children];
				splitPatches++;
			} else skippedSplits++;
		}
		if (produced.length === 0) produced = [basePatch];
		for (const patch of produced) {
			const adaptiveIndex = patches.length;
			patches.push(patch);
			rootBaseToAdaptive[rootBaseIndex]!.push(adaptiveIndex);
			adaptiveToRootBase.push(rootBaseIndex);
		}
	}
	const nextSet: PatchSet = {
		patches,
		occurrences: new Map(),
		index: new Map(patches.map((patch, index) => [patch.key, index])),
		contacts: new Map(),
		h: rootBaseSet.h,
	};
	const resolution: AdaptiveResolution = {
		baseSet: rootBaseSet,
		childrenByBase: rootBaseToAdaptive,
		patches,
		baseIndexOf: adaptiveToRootBase,
	};
	const nextIndex = new Map<string, number>();
	patches.forEach((patch, index) => {
		nextIndex.set(`${patch.key}\u0000${patch.domain}`, index);
	});
	const previousIndex = new Map<string, number>();
	if (previous) {
		previous.set.patches.forEach((patch, index) => {
			previousIndex.set(`${patch.key}\u0000${patch.domain}`, index);
		});
	}
	const rows: RayRow[] = new Array(patches.length);
	const castWork: CastWork = { rays: 0, triangles: 0, uncertain: 0 };
	let newRows = 0;
	let retainedRows = 0;
	let affectedRows = 0;
	let retainedRecords = 0;
	let recastRecords = 0;
	let reciprocalRecordsRecast = 0;
	let targetChangedRecords = 0;
	let invalidatedPathRecords = 0;
	let newRecords = 0;
	let recastSamples = 0;
	const invalidatedPaths = input.invalidatedPaths ?? new Set<string>();
	const rawChangedBoxes = input.changedBoxes ?? [];
	let changedBoxes: readonly Box[] = [];
	let globalInvalidation = false;
	if (rawChangedBoxes.length > 0) {
		const pad = 1e-4;
		const padded: Box[] = rawChangedBoxes.map((box) => ({
			min: [box.min[0] - pad, box.min[1] - pad, box.min[2] - pad],
			max: [box.max[0] + pad, box.max[1] + pad, box.max[2] + pad],
		}));
		const domain = retentionDomain(patches, padded);
		if (!domain) globalInvalidation = true;
		else
			changedBoxes = padded.map((box) => ({
				min: [box.min[0] - domain.pad, box.min[1] - domain.pad, box.min[2] - domain.pad],
				max: [box.max[0] + domain.pad, box.max[1] + domain.pad, box.max[2] + domain.pad],
			}));
	}
	for (let i = 0; i < patches.length; i++) {
		const patch = patches[i]!;
		const occurrence = input.scene.occurrences.get(patch.path)!;
		const sample = streamForKey(seed, patch.samplingKey ?? patch.key, '');
		const oldIndex = previousIndex.get(`${patch.key}\u0000${patch.domain}`);
		const oldRow = oldIndex !== undefined ? previous!.rows[oldIndex] : undefined;
		const originInvalidated = invalidatedPaths.has(patch.path);
		if (!oldRow || originInvalidated) {
			const row = emptyRow(patch.key);
			row.target = grow(row.target, rays);
			row.distance = grow(row.distance, rays);
			row.origin = grow(row.origin, rays * 3);
			row.direction = grow(row.direction, rays * 3);
			row.transmission = grow(row.transmission, rays * 3);
			row.weight = grow(row.weight, rays);
			for (let k = 0; k < rays; k++) {
				castAdaptiveRecord({
					scene: input.scene,
					occurrence,
					patch,
					resolution,
					sample,
					row,
					k,
					offset,
					work: castWork,
				});
				recastSamples++;
			}
			row.stored = rays;
			row.cast = rays;
			recountAdaptiveRow(row);
			rows[i] = row;
			affectedRows++;
			if (oldRow) {
				recastRecords += rays;
				if (originInvalidated) invalidatedPathRecords += rays;
			} else {
				newRows++;
				newRecords += rays;
			}
			continue;
		}
		let stale: number[] = [];
		let targetRemap: Int32Array | null = null;
		for (let k = 0; k < Math.min(oldRow.stored, rays); k++) {
			const target = oldRow.target[k]!;
			if (target === REJECTED) continue;
			if (target === UNCERTAIN) {
				stale.push(k);
				continue;
			}
			let targetPathChanged = false;
			if (target >= 0) {
				const oldTargetPatch = previous!.set.patches[target]!;
				if (invalidatedPaths.has(oldTargetPatch.path)) {
					targetPathChanged = true;
					stale.push(k);
					invalidatedPathRecords++;
					continue;
				}
				const mapped = nextIndex.get(`${oldTargetPatch.key}\u0000${oldTargetPatch.domain}`);
				if (mapped === undefined) {
					stale.push(k);
					targetChangedRecords++;
					reciprocalRecordsRecast++;
					continue;
				}
				if (mapped !== target) {
					targetRemap ??= oldRow.target.slice();
					targetRemap[k] = mapped;
				}
			}
			if (targetPathChanged) continue;
			const distance = Number.isFinite(oldRow.distance[k]!) ? oldRow.distance[k]! : ENVELOPE;
			if (
				(globalInvalidation ||
					(changedBoxes.length > 0 &&
						segmentHits(changedBoxes, oldRow.origin, oldRow.direction, k * 3, distance))) &&
				!stale.includes(k)
			) {
				stale.push(k);
				invalidatedPathRecords++;
			}
		}
		if (oldRow.stored < rays) {
			for (let k = oldRow.stored; k < rays; k++) stale.push(k);
		}
		const needsWrite = stale.length > 0 || oldRow.stored < rays;
		const row = retainRow(oldRow, needsWrite, targetRemap);
		row.key = patch.key;
		if (oldRow.stored < rays) {
			row.target = grow(row.target, rays);
			row.distance = grow(row.distance, rays);
			row.origin = grow(row.origin, rays * 3);
			row.direction = grow(row.direction, rays * 3);
			row.transmission = grow(row.transmission, rays * 3);
			row.weight = grow(row.weight, rays);
		}
		stale = stale.filter((k) => k < rays);
		if (stale.length > 0) {
			for (const k of stale) {
				castAdaptiveRecord({
					scene: input.scene,
					occurrence,
					patch,
					resolution,
					sample,
					row,
					k,
					offset,
					work: castWork,
				});
				recastSamples++;
			}
			recastRecords += stale.length;
			affectedRows++;
			retainedRecords += Math.max(0, rays - stale.length);
			row.stored = Math.max(row.stored, rays);
		} else {
			retainedRows++;
			retainedRecords += rays;
		}
		row.cast = rays;
		recountAdaptiveRow(row);
		rows[i] = row;
	}
	const operator = buildOperator(nextSet, rows, generation, projection);
	const geometryAreaBefore = input.baseSet.patches.reduce((sum, patch) => sum + patch.area, 0);
	const geometryAreaAfter = nextSet.patches.reduce((sum, patch) => sum + patch.area, 0);
	let maxRowSum = 0;
	for (const value of operator.rowSum) maxRowSum = Math.max(maxRowSum, value);
	const predicateBytes = nextSet.patches.reduce((sum, patch) => sum + patchArrayBytes(patch), 0);
	const rowBytes = rows.reduce((sum, row) => sum + rowArrayBytes(row), 0);
	const work: AdaptiveExchangeWork = {
		basePatches: input.baseSet.patches.length,
		patches: nextSet.patches.length,
		splitPatches,
		skippedSplits,
		newPatches: nextSet.patches.length - input.baseSet.patches.length,
		retainedRows,
		newRows,
		affectedRows,
		retainedRecords,
		recastRecords,
		reciprocalRecordsRecast,
		targetChangedRecords,
		invalidatedPathRecords,
		newRecords,
		castRays: castWork.rays,
		triangles: castWork.triangles,
		uncertain: castWork.uncertain,
		recastSamples,
		geometryAreaBefore,
		geometryAreaAfter,
		geometryAreaError: Math.abs(geometryAreaAfter - geometryAreaBefore),
		maxChildAreaError,
		predicateBytes,
		rowBytes,
		operatorBytes: operator.bytes,
		totalBytes: predicateBytes + rowBytes + operator.bytes,
		projectedMass: operator.projectionMass,
		rawMass: operator.rawMass,
		maxReciprocityErrorM2: operatorReciprocityError(operator),
		maxRowSum,
		reciprocalProjection: operator.projection,
		generation,
		milliseconds: performance.now() - start,
	};
	return {
		contract: ADAPTIVE_EXCHANGE_CONTRACT,
		set: nextSet,
		rows,
		operator,
		resolution,
		generation,
		seed,
		rays,
		plan: input.plan,
		work,
	};
}

function recountAdaptiveRow(row: RayRow) {
	let accepted = 0;
	for (let k = 0; k < row.cast; k++) if (row.target[k] !== REJECTED) accepted++;
	row.accepted = accepted;
}

export type AdaptiveProbeReplicateEvidence = {
	readonly patchKey: string;
	readonly probes: number;
	readonly primaryObserved: number;
	readonly hitFractions: readonly number[];
	readonly mixedShares: readonly number[];
	/** Per-probe acceptance weights: 1 for an accepted hit, 0 otherwise. */
	readonly rayWeights: readonly number[];
};

/** Independent probe rays in separate stream domains; never feed the frozen operator. */
export function probeAdaptiveExchangeSignals(input: {
	readonly state: AdaptiveExchangeState;
	readonly scene: OpticalScene;
	readonly seed?: number;
	readonly probes?: number;
	readonly replicates?: number;
	/** Optional caller-owned work accumulator for total-cost accounting. */
	readonly work?: { rays: number; triangles: number; uncertain: number };
	/** Optional collector for measured replicate and ray-weight evidence. */
	readonly evidence?: AdaptiveProbeReplicateEvidence[];
}): Map<string, AdaptiveExchangeSignal> {
	const probes = Math.max(2, Math.floor(input.probes ?? 4));
	const replicates = Math.max(2, Math.floor(input.replicates ?? 4));
	const seed = input.seed ?? 0x9e37;
	const out = new Map<string, AdaptiveExchangeSignal>();
	const work: { rays: number; triangles: number; uncertain: number } = input.work ?? {
		rays: 0,
		triangles: 0,
		uncertain: 0,
	};
	for (let i = 0; i < input.state.set.patches.length; i++) {
		const patch = input.state.set.patches[i]!;
		const occurrence = input.scene.occurrences.get(patch.path)!;
		const hitFractions: number[] = [];
		const mixedShares: number[] = [];
		const rayWeights: number[] = [];
		let primaryHits = 0;
		let primaryAccepted = 0;
		const primary = input.state.rows[i]!;
		for (let k = 0; k < primary.cast; k++) {
			if (primary.target[k] === REJECTED) continue;
			primaryAccepted++;
			if (primary.target[k]! >= 0) primaryHits++;
		}
		const primaryObserved = primaryAccepted > 0 ? primaryHits / primaryAccepted : 0;
		for (let rep = 0; rep < replicates; rep++) {
			const sample = streamForKey(seed, patch.key, `g4-stage-5b-probe-${rep}`);
			const counts = new Map<number, number>();
			let hits = 0;
			for (let k = 0; k < probes; k++) {
				const point = samplePatch(patch, sample(k, 0), sample(k, 1), sample(k, 2));
				let target = REJECTED;
				if (!patch.covered || coveredAt(occurrence, patch, point.face, point.position)) {
					const origin = vec3((j) => point.position[j]! + point.normal[j]! * 1e-4);
					const direction = cosineDirection(
						point.normal,
						basis(point.normal),
						sample(k, 3),
						sample(k, 4),
					);
					const result = queryOpticalScene(input.scene, {
						kind: 'incident',
						ray: { origin, direction, mip: 0, blockBackfaces: true },
					});
					work.rays++;
					work.triangles += result.work.triangles;
					if (result.status === 'uncertain') work.uncertain++;
					const hit = classifyAdaptive(input.state.resolution, result);
					target = hit?.target ?? UNCERTAIN;
				}
				if (target >= 0) {
					hits++;
					counts.set(target, (counts.get(target) ?? 0) + 1);
					rayWeights.push(1);
				} else rayWeights.push(0);
			}
			const hitFraction = hits / probes;
			const dominant = counts.size > 0 ? Math.max(...counts.values()) / probes : 0;
			hitFractions.push(hitFraction);
			mixedShares.push(1 - dominant);
		}
		const ci = meanConfidenceInterval95(hitFractions);
		const meanMixed = mixedShares.reduce((sum, value) => sum + value, 0) / replicates;
		const mixedVariance =
			mixedShares.reduce((sum, value) => sum + (value - meanMixed) ** 2, 0) /
			Math.max(1, replicates - 1);
		const mixedCi = meanConfidenceInterval95(mixedShares);
		const meanHit = hitFractions.reduce((sum, value) => sum + value, 0) / replicates;
		const probeError = Math.max(
			Math.abs(primaryObserved - meanHit),
			ci.halfWidth,
			0.5 * mixedCi.halfWidth,
		);
		out.set(patch.key, {
			patchKey: patch.key,
			visibilityGradient: clamp01(Math.sqrt(mixedVariance) + meanMixed * 0.5),
			secondaryErrorProbe: clamp01(probeError / Math.max(meanHit, 1 / probes)),
		});
		input.evidence?.push({
			patchKey: patch.key,
			probes,
			primaryObserved,
			hitFractions,
			mixedShares,
			rayWeights,
		});
	}
	return out;
}

export function mergeAdaptiveSignals(
	base: ReadonlyMap<string, AdaptiveExchangeSignal>,
	extra: ReadonlyMap<string, AdaptiveExchangeSignal>,
): Map<string, AdaptiveExchangeSignal> {
	const out = new Map<string, AdaptiveExchangeSignal>();
	for (const [key, signal] of base) {
		const addition = extra.get(key);
		out.set(key, addition ? { ...signal, ...addition, patchKey: key } : signal);
	}
	for (const [key, signal] of extra) if (!out.has(key)) out.set(key, signal);
	return out;
}
