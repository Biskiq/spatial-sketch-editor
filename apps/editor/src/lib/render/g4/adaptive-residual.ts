/**
 * G4 Stage 5b · conservative field transfer and fine residual on a new physical
 * exchange partition.
 *
 * A refined child inherits its parent's per-area value; merging children takes
 * the area-weighted value, so integrated flux over the affected region is
 * unchanged. The residual is always evaluated on the new frozen reciprocal
 * operator with the single D1 solve `(I − K)x = b_ordinary + b_caustic_Q`.
 */
import type { Accelerator, MultigridStats } from '../diffuse/multigrid';
import { areaNorm } from '../diffuse/multigrid';
import type { Operator } from '../diffuse/operator';
import { residual, solve, type Solution } from '../diffuse/solve';
import type { Vec3 } from '../atmosphere/types';
import type { PatchSet } from '../diffuse/exchange';
import type { PatchGeometry } from '../diffuse/patches';

function dot(a: readonly number[], b: readonly number[]) {
	return a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
}

function cross(a: readonly number[], b: readonly number[]): [number, number, number] {
	return [
		a[1]! * b[2]! - a[2]! * b[1]!,
		a[2]! * b[0]! - a[0]! * b[2]!,
		a[0]! * b[1]! - a[1]! * b[0]!,
	];
}

function clipHalfSpace(
	polygon: readonly Vec3[],
	axis: Vec3,
	value: number,
	keep: 'min' | 'max',
): Vec3[] {
	const sign = keep === 'min' ? 1 : -1;
	const signed = (p: Vec3) => sign * (dot(p, axis) - value);
	const out: Vec3[] = [];
	for (let i = 0; i < polygon.length; i++) {
		const a = polygon[i]!;
		const b = polygon[(i + 1) % polygon.length]!;
		const da = signed(a);
		const db = signed(b);
		if (da <= 1e-12) out.push(a);
		if (da <= 1e-12 !== db <= 1e-12) {
			const t = da / (da - db);
			out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])]);
		}
	}
	return out;
}

function triangleArea(a: Vec3, b: Vec3, c: Vec3): number {
	const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
	const ac: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
	const cr = cross(ab, ac);
	return 0.5 * Math.hypot(cr[0], cr[1], cr[2]);
}

function unitNormal(a: Vec3, b: Vec3, c: Vec3): Vec3 | null {
	const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
	const ac: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
	const cr = cross(ab, ac);
	const length = Math.hypot(cr[0], cr[1], cr[2]);
	if (!(length > 1e-18)) return null;
	return [cr[0] / length, cr[1] / length, cr[2] / length];
}

function normalize(v: Vec3): Vec3 | null {
	const length = Math.hypot(v[0], v[1], v[2]);
	if (!(length > 1e-18)) return null;
	return [v[0] / length, v[1] / length, v[2] / length];
}

function planeDistance(point: Vec3, origin: Vec3, normal: Vec3): number {
	return Math.abs(dot([point[0] - origin[0], point[1] - origin[1], point[2] - origin[2]], normal));
}

/** Exact coplanar intersection area, clipping source triangles by target triangle edges. */
function overlapAreaWithTarget(source: PatchGeometry, target: PatchGeometry): number {
	let total = 0;
	for (let targetTri = 0; targetTri < target.faces.length; targetTri++) {
		const tb = targetTri * 9;
		const t0: Vec3 = [target.triangles[tb]!, target.triangles[tb + 1]!, target.triangles[tb + 2]!];
		const t1: Vec3 = [
			target.triangles[tb + 3]!,
			target.triangles[tb + 4]!,
			target.triangles[tb + 5]!,
		];
		const t2: Vec3 = [
			target.triangles[tb + 6]!,
			target.triangles[tb + 7]!,
			target.triangles[tb + 8]!,
		];
		const triNormal = unitNormal(t0, t1, t2);
		if (!triNormal) continue;
		const centroid: Vec3 = [
			(t0[0] + t1[0] + t2[0]) / 3,
			(t0[1] + t1[1] + t2[1]) / 3,
			(t0[2] + t1[2] + t2[2]) / 3,
		];
		const coordinateScale = Math.max(
			1,
			Math.hypot(t0[0], t0[1], t0[2]),
			Math.hypot(t1[0], t1[1], t1[2]),
			Math.hypot(t2[0], t2[1], t2[2]),
		);
		const planeTolerance = 1e-6 * coordinateScale;
		const edges: readonly (readonly [Vec3, Vec3])[] = [
			[t0, t1],
			[t1, t2],
			[t2, t0],
		];
		for (let sourceTri = 0; sourceTri < source.faces.length; sourceTri++) {
			const sb = sourceTri * 9;
			const s0: Vec3 = [
				source.triangles[sb]!,
				source.triangles[sb + 1]!,
				source.triangles[sb + 2]!,
			];
			const s1: Vec3 = [
				source.triangles[sb + 3]!,
				source.triangles[sb + 4]!,
				source.triangles[sb + 5]!,
			];
			const s2: Vec3 = [
				source.triangles[sb + 6]!,
				source.triangles[sb + 7]!,
				source.triangles[sb + 8]!,
			];
			const sourceNormal = unitNormal(s0, s1, s2);
			if (!sourceNormal) continue;
			if (Math.abs(dot(sourceNormal, triNormal)) < 1 - 1e-6) continue;
			if (
				planeDistance(s0, t0, triNormal) > planeTolerance ||
				planeDistance(s1, t0, triNormal) > planeTolerance ||
				planeDistance(s2, t0, triNormal) > planeTolerance
			)
				continue;
			let polygon: Vec3[] = [s0, s1, s2];
			for (const [edgeA, edgeB] of edges) {
				const edge: Vec3 = [edgeB[0] - edgeA[0], edgeB[1] - edgeA[1], edgeB[2] - edgeA[2]];
				let axis = normalize(cross(triNormal, edge));
				if (!axis) continue;
				const side = dot(axis, centroid) - dot(axis, edgeA);
				if (side < 0) axis = [-axis[0], -axis[1], -axis[2]];
				polygon = clipHalfSpace(polygon, axis, dot(axis, edgeA), 'max');
				if (polygon.length < 3) break;
			}
			if (polygon.length < 3) continue;
			for (let k = 1; k < polygon.length - 1; k++)
				total += triangleArea(polygon[0]!, polygon[k]!, polygon[k + 1]!);
		}
	}
	return total;
}

export type AdaptiveFieldTransferResult =
	| {
			readonly ok: true;
			readonly values: Float64Array;
			readonly dimension: number;
			readonly sourceIntegrated: readonly number[];
			readonly targetIntegrated: readonly number[];
			readonly conservationRelativeError: readonly number[];
			readonly exactRows: number;
			readonly splitRows: number;
			readonly mergedRows: number;
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string };

function segmentBaseKey(key: string) {
	return key.replace(/(?:#r\d+:[0-9a-f]+[a-z0-9]*)+$/, '');
}

function ancestorsOf(key: string): string[] {
	const ancestors: string[] = [];
	let current = key;
	while (true) {
		const match = current.match(/^(.*)#r\d+:[0-9a-f]+[a-z0-9]*$/);
		if (!match) break;
		current = match[1]!;
		ancestors.push(current);
	}
	return ancestors;
}

/**
 * Transfer a per-area scalar/vector field between a coarse and a refined
 * physical partition. Only exact or ancestor/descendant patches may transfer;
 * anything else fails closed rather than blending unrelated surfaces.
 */
export function transferAdaptiveField(input: {
	readonly from: PatchSet;
	readonly to: PatchSet;
	readonly values: Float64Array | readonly number[];
	readonly dimension?: number;
}): AdaptiveFieldTransferResult {
	if (input.values.length === 0)
		return { ok: false, reason: 'empty-values', message: 'Field values are empty.' };
	const sourceCount = input.from.patches.length;
	let dimension = input.dimension ?? 0;
	if (dimension === 0) {
		if (sourceCount === 0 || input.values.length % sourceCount !== 0)
			return {
				ok: false,
				reason: 'invalid-dimension',
				message: 'Values do not divide evenly over source patches.',
			};
		dimension = input.values.length / sourceCount;
	}
	if (!Number.isInteger(dimension) || dimension <= 0)
		return { ok: false, reason: 'invalid-dimension', message: 'Dimension must be positive.' };
	if (input.values.length !== sourceCount * dimension)
		return {
			ok: false,
			reason: 'length-mismatch',
			message: 'Value length does not match from-patches and dimension.',
		};
	for (let i = 0; i < input.values.length; i++) {
		if (!Number.isFinite(input.values[i]!))
			return { ok: false, reason: 'non-finite-value', message: 'Field has a non-finite value.' };
	}
	const fromByKey = new Map<string, number>();
	input.from.patches.forEach((patch, index) => {
		fromByKey.set(`${patch.key}\u0000${patch.domain}`, index);
	});
	const toValues = new Float64Array(input.to.patches.length * dimension);
	const sourceIntegrated = new Array<number>(dimension).fill(0);
	const targetIntegrated = new Array<number>(dimension).fill(0);
	for (let i = 0; i < sourceCount; i++) {
		const patch = input.from.patches[i]!;
		for (let channel = 0; channel < dimension; channel++)
			sourceIntegrated[channel] =
				sourceIntegrated[channel]! + patch.area * input.values[i * dimension + channel]!;
	}
	let exactRows = 0;
	let splitRows = 0;
	let mergedRows = 0;
	const missing: string[] = [];
	for (let targetIndex = 0; targetIndex < input.to.patches.length; targetIndex++) {
		const target = input.to.patches[targetIndex]!;
		const exactKey = `${target.key}\u0000${target.domain}`;
		const exact = fromByKey.get(exactKey);
		if (exact !== undefined) {
			for (let c = 0; c < dimension; c++)
				toValues[targetIndex * dimension + c] = input.values[exact * dimension + c]!;
			exactRows++;
			continue;
		}
		// Parent smaller partition: child target inherits its nearest ancestor.
		let ancestor: number | undefined;
		for (const candidate of ancestorsOf(target.key)) {
			for (let i = 0; i < sourceCount; i++) {
				const patch = input.from.patches[i]!;
				if (
					patch.key === candidate &&
					patch.path === target.path &&
					segmentBaseKey(target.key) === segmentBaseKey(patch.key)
				) {
					ancestor = i;
					break;
				}
			}
			if (ancestor !== undefined) break;
		}
		if (ancestor !== undefined) {
			for (let c = 0; c < dimension; c++)
				toValues[targetIndex * dimension + c] = input.values[ancestor * dimension + c]!;
			splitRows++;
			continue;
		}
		// Coarser target after merge: area-average all descendant source leaves.
		const descendants: number[] = [];
		for (let i = 0; i < sourceCount; i++) {
			const patch: PatchGeometry = input.from.patches[i]!;
			if (patch.key.startsWith(`${target.key}#r`) && patch.path === target.path)
				descendants.push(i);
		}
		if (descendants.length > 0) {
			let area = 0;
			for (const i of descendants) area += input.from.patches[i]!.area;
			const tolerance = Math.max(1e-10, 1e-5 * Math.max(target.area, area));
			if (!(area > 0) || Math.abs(area - target.area) > tolerance) {
				missing.push(target.key);
				continue;
			}
			for (let c = 0; c < dimension; c++) {
				let sum = 0;
				for (const i of descendants)
					sum += input.from.patches[i]!.area * input.values[i * dimension + c]!;
				toValues[targetIndex * dimension + c] = sum / area;
			}
			mergedRows++;
			continue;
		}
		// Same physical base patch but different split positions: use exact
		// coplanar target-triangle overlap, rejecting non-coplanar pairs.
		const targetBase = segmentBaseKey(target.key);
		const sourceGroup: number[] = [];
		for (let i = 0; i < sourceCount; i++) {
			const source = input.from.patches[i]!;
			if (segmentBaseKey(source.key) === targetBase && source.path === target.path)
				sourceGroup.push(i);
		}
		if (sourceGroup.length > 0) {
			const overlaps = sourceGroup.map((i) => ({
				sourceIndex: i,
				area: overlapAreaWithTarget(input.from.patches[i]!, target),
			}));
			const overlapSum = overlaps.reduce((sum, entry) => sum + entry.area, 0);
			const tolerance = Math.max(1e-10, 1e-5 * Math.max(target.area, overlapSum));
			if (
				overlaps.some((entry) => entry.area > 1e-13) &&
				Math.abs(overlapSum - target.area) <= tolerance
			) {
				let area = 0;
				for (const entry of overlaps) area += entry.area;
				if (area > 0) {
					for (let c = 0; c < dimension; c++) {
						let sum = 0;
						for (const entry of overlaps)
							sum += entry.area * input.values[entry.sourceIndex * dimension + c]!;
						toValues[targetIndex * dimension + c] = sum / area;
					}
					mergedRows++;
					continue;
				}
			}
		}
		missing.push(target.key);
	}
	if (missing.length > 0)
		return {
			ok: false,
			reason: 'unmapped-patch',
			message: `Cannot transfer field across unrelated patches: ${missing.slice(0, 4).join(', ')}.`,
		};
	for (let targetIndex = 0; targetIndex < input.to.patches.length; targetIndex++) {
		const area = input.to.patches[targetIndex]!.area;
		for (let c = 0; c < dimension; c++)
			targetIntegrated[c] = targetIntegrated[c]! + area * toValues[targetIndex * dimension + c]!;
	}
	const conservationRelativeError = targetIntegrated.map((target, channel) => {
		const source = sourceIntegrated[channel]!;
		const scale = Math.max(Math.abs(source), 1e-30);
		return Math.abs(target - source) / scale;
	});
	return {
		ok: true,
		values: toValues,
		dimension,
		sourceIntegrated,
		targetIntegrated,
		conservationRelativeError,
		exactRows,
		splitRows,
		mergedRows,
	};
}

export type FineResidualMeasurement = {
	readonly maxAbs: number;
	readonly areaNorm: number;
	readonly sourceMaxAbs: number;
	readonly relativeMaxAbs: number;
	readonly relativeAreaNorm: number;
	readonly channels: number;
};

/** True fine residual on the frozen operator, including the caustic RHS if present. */
export function measureFineResidual(input: {
	readonly operator: Operator;
	readonly rho: Float64Array;
	readonly h0: Float64Array;
	readonly causticRhs?: Float64Array | null;
	readonly x: Float64Array;
}): FineResidualMeasurement {
	const n = input.operator.n;
	const b = new Float64Array(3 * n);
	for (let k = 0; k < b.length; k++)
		b[k] = input.rho[k]! * input.h0[k]! + (input.causticRhs?.[k] ?? 0);
	const r = new Float64Array(3 * n);
	const maxAbs = residual(input.operator, input.rho, b, input.x, r);
	const sourceMaxAbs = maxAbsOf(b);
	const rArea = areaNorm(input.operator.area, r);
	const bArea = areaNorm(input.operator.area, b);
	return {
		maxAbs,
		areaNorm: rArea,
		sourceMaxAbs,
		relativeMaxAbs: maxAbs / Math.max(sourceMaxAbs, 1e-30),
		relativeAreaNorm: rArea / Math.max(bArea, 1e-30),
		channels: 3,
	};
}

function maxAbsOf(values: Float64Array) {
	let max = 0;
	for (const value of values) max = Math.max(max, Math.abs(value));
	return max;
}

export type AdaptiveSolveResult = {
	readonly solution: Solution;
	readonly operator: Operator;
	/** Exchange-ray casts performed by this residual solve; always zero. */
	readonly exchangeRaysCast: number;
	readonly initialResidual: FineResidualMeasurement | null;
	readonly finalResidual: FineResidualMeasurement;
	readonly warmStarted: boolean;
	readonly multigrid: MultigridStats | null;
};

/**
 * Converge the new frozen system with the existing single D1 solve. A warm
 * start from the conservatively transferred old field is only a residual state;
 * no old-field contribution is added to the source.
 */
export function solveAdaptiveFineResidual(input: {
	readonly operator: Operator;
	readonly rho: Float64Array;
	readonly h0: Float64Array;
	readonly causticRhs?: Float64Array | null;
	readonly x0?: Float64Array | null;
	readonly tolerance: number;
	readonly maxSweeps: number;
	readonly solver: 'sweep' | 'cg';
	readonly accelerator?: Accelerator;
}): AdaptiveSolveResult {
	const initialResidual = input.x0
		? measureFineResidual({
				operator: input.operator,
				rho: input.rho,
				h0: input.h0,
				causticRhs: input.causticRhs,
				x: input.x0,
			})
		: null;
	const solution = solve(
		input.operator,
		input.rho,
		input.h0,
		input.x0 ?? null,
		{ tolerance: input.tolerance, maxSweeps: input.maxSweeps, solver: input.solver },
		input.accelerator,
		input.causticRhs ?? null,
	);
	const finalResidual = measureFineResidual({
		operator: input.operator,
		rho: input.rho,
		h0: input.h0,
		causticRhs: input.causticRhs,
		x: solution.x,
	});
	return {
		solution,
		operator: input.operator,
		exchangeRaysCast: 0,
		initialResidual,
		finalResidual,
		warmStarted: input.x0 !== null && input.x0 !== undefined,
		multigrid: solution.multigrid,
	};
}
