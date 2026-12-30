/**
 * G4 Stage 3b · local Q radiance from the Stage 3a readback and field.
 *
 * Evaluates `H_Q(x,j) = (L_Q(x) + B_c[j] − b_c[j]) / π` at the actual hitting
 * point: local reflected exitance `L_Q(x) = ρ_Q(x) E_c⁺(x)` from the
 * reconstructed caustic field, plus the Stage 3a patch-constant caustic bounce
 * `B_c[j] − b_c[j]`. The pointer never runs a second solver and never accepts
 * a provisional, stale or withheld readback without the explicit diagnostic
 * opt-in. A missing local field/return is a labelled failure so the eye
 * estimator can take the explicit U fallback.
 */
import { bulgeOf, FLAT_WITHIN_M, placeOnCurved } from './curved-charts';
import { drainSteps } from '../optics/cooperative';
import type { Vec3 } from '../atmosphere/types';
import type { ReflectanceTable } from '../diffuse/types';
import {
	compareCodeUnits,
	issue,
	isNonEmptyString,
	isPlainObject,
	type ValidationIssue,
} from './contract';
import type { DiffuseCausticIdentity } from '../diffuse/engine-types';
import {
	polygonContainsPointHalfOpen,
	type Point2,
	type Polygon2,
	trianglesSide,
} from './chart-geometry';
import type { CausticWorldLabReadback } from './caustic-readback';
import type { OpticalHit } from '../optics/types';
import type { ReceiverCell, ReceiverMesh } from './receiver-coverage';
import type { ReconstructedReceiverField } from './receiver-reconstruction';
import { daylightIrradiance } from './received-daylight';
import type { V1PatchChartBinding } from './receiver-v1-geometry';

export const CAUSTIC_Q_PROVIDER_CONTRACT = 'g4-caustic-q-provider/v1' as const;
export const U_RECEIVER_HIT_RESOLVER_CONTRACT = 'g4-u-receiver-hit-resolver/v1' as const;

export type CausticQIdentity = DiffuseCausticIdentity;

export type CausticQProviderConfig = {
	readonly readback: CausticWorldLabReadback;
	readonly field: ReconstructedReceiverField;
	readonly mesh: ReceiverMesh;
	readonly bindings: readonly V1PatchChartBinding[];
	readonly reflectance: ReflectanceTable;
	readonly responseByCell?: Readonly<Record<string, readonly number[]>>;
	/** Accept finite signed per-cell responses (spectral-first negative lobes). */
	readonly allowSignedResponse?: boolean;
	readonly expected: CausticQIdentity;
	readonly allowProvisional?: boolean;
	readonly isLive?: () => { readonly live: boolean; readonly reason?: string };
};

export type CausticQResult =
	| {
			readonly ok: true;
			readonly radiance: readonly [number, number, number];
			readonly localExitance: readonly [number, number, number];
			/** The part of `localExitance` that receivers gathered. */
			readonly daylightExitance: readonly [number, number, number];
			readonly bounceExitance: readonly [number, number, number];
			readonly totalExitance: readonly [number, number, number];
			readonly patchKey: string;
			readonly patchIndex: number;
			readonly cellId: string;
			readonly chartKey: string;
			readonly chartPoint: Point2;
			readonly labels: readonly string[];
			readonly qualified: boolean;
	  }
	| {
			readonly ok: false;
			readonly status: 'invalid' | 'unavailable' | 'withheld';
			readonly reason: string;
			readonly message: string;
	  };

export type CausticQProvider = {
	readonly contract: typeof CAUSTIC_Q_PROVIDER_CONTRACT;
	query(hit: OpticalHit): CausticQResult;
	/** True when the readback is qualified (or explicitly provisional-opt-in). */
	isAvailable(): boolean;
};

const PI = Math.PI;
const DEFAULT_PLANE_TOLERANCE = 1e-4;
/** Absorbs zero-mean subtraction roundoff in qualified readback (for example
 * `total − firstResponse` for a patch with no return); the tolerance scales
 * with the cancelling magnitude and the certified D1 solve bound. */
const READBACK_ROUNDOFF = 1e-9;

function fail(
	status: 'invalid' | 'unavailable' | 'withheld',
	reason: string,
	message: string,
): CausticQResult {
	return Object.freeze({ ok: false as const, status, reason, message });
}

export function projectPointToChart(
	binding: V1PatchChartBinding,
	position: Vec3,
): { readonly point: Point2; readonly planeDistance: number } {
	return projectFrameToChart(binding.frame, position);
}

function projectFrameToChart(
	frame: V1PatchChartBinding['frame'],
	position: Vec3,
): { readonly point: Point2; readonly planeDistance: number } {
	const { origin, uAxis, vAxis, normal } = frame;
	const dx = position[0] - origin[0];
	const dy = position[1] - origin[1];
	const dz = position[2] - origin[2];
	return {
		point: [
			dx * uAxis[0] + dy * uAxis[1] + dz * uAxis[2],
			dx * vAxis[0] + dy * vAxis[1] + dz * vAxis[2],
		],
		planeDistance: Math.abs(dx * normal[0] + dy * normal[1] + dz * normal[2]),
	};
}

function projectedTriangle(binding: V1PatchChartBinding, triangleIndex: number): Polygon2 | null {
	const offset = triangleIndex * 9;
	if (offset + 8 >= binding.triangles.length) return null;
	const points: Point2[] = [];
	for (let corner = 0; corner < 3; corner++) {
		const base = offset + corner * 3;
		const position: Vec3 = [
			binding.triangles[base]!,
			binding.triangles[base + 1]!,
			binding.triangles[base + 2]!,
		];
		points.push(projectPointToChart(binding, position).point);
	}
	return points;
}

function pointInTriangleInclusive(point: Point2, triangle: readonly Point2[]): boolean {
	const [a, b, c] = triangle as [Point2, Point2, Point2];
	const orient = (p: Point2, q: Point2, r: Point2) =>
		(q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
	const o1 = orient(a, b, point);
	const o2 = orient(b, c, point);
	const o3 = orient(c, a, point);
	const eps = 1e-12;
	return (o1 >= -eps && o2 >= -eps && o3 >= -eps) || (o1 <= eps && o2 <= eps && o3 <= eps);
}

function polygonContainsPointInclusive(polygon: Polygon2, point: Point2): boolean {
	if (polygonContainsPointHalfOpen(polygon, point)) return true;
	const tolerance = 1e-10;
	for (let index = 0; index < polygon.length; index++) {
		const a = polygon[index]!;
		const b = polygon[(index + 1) % polygon.length]!;
		const ex = b[0] - a[0];
		const ey = b[1] - a[1];
		const px = point[0] - a[0];
		const py = point[1] - a[1];
		const cross = ex * py - ey * px;
		if (Math.abs(cross) > tolerance * Math.max(1, Math.hypot(ex, ey))) continue;
		if (
			point[0] >= Math.min(a[0], b[0]) - tolerance &&
			point[0] <= Math.max(a[0], b[0]) + tolerance &&
			point[1] >= Math.min(a[1], b[1]) - tolerance &&
			point[1] <= Math.max(a[1], b[1]) + tolerance
		)
			return true;
	}
	return false;
}

function bindingContainsPoint(
	binding: V1PatchChartBinding,
	point: Point2,
	strictHalfOpen: boolean,
): boolean {
	const count = Math.floor(binding.triangles.length / 9);
	const triangles = binding.triangles;
	const { origin, uAxis, vAxis } = binding.frame;
	const pu = point[0];
	const pv = point[1];
	for (let index = 0; index < count; index++) {
		const offset = index * 9;
		if (offset + 8 >= triangles.length) continue;
		const ax = triangles[offset]! - origin[0];
		const ay = triangles[offset + 1]! - origin[1];
		const az = triangles[offset + 2]! - origin[2];
		const bx = triangles[offset + 3]! - origin[0];
		const by = triangles[offset + 4]! - origin[1];
		const bz = triangles[offset + 5]! - origin[2];
		const cx = triangles[offset + 6]! - origin[0];
		const cy = triangles[offset + 7]! - origin[1];
		const cz = triangles[offset + 8]! - origin[2];
		const au = ax * uAxis[0] + ay * uAxis[1] + az * uAxis[2];
		const av = ax * vAxis[0] + ay * vAxis[1] + az * vAxis[2];
		const bu = bx * uAxis[0] + by * uAxis[1] + bz * uAxis[2];
		const bv = bx * vAxis[0] + by * vAxis[1] + bz * vAxis[2];
		const cu = cx * uAxis[0] + cy * uAxis[1] + cz * uAxis[2];
		const cv = cx * vAxis[0] + cy * vAxis[1] + cz * vAxis[2];
		const o1 = (bu - au) * (pv - av) - (bv - av) * (pu - au);
		const o2 = (cu - bu) * (pv - bv) - (cv - bv) * (pu - bu);
		const o3 = (au - cu) * (pv - cv) - (av - cv) * (pu - cu);
		if (!strictHalfOpen) {
			const eps = 1e-12;
			if ((o1 >= -eps && o2 >= -eps && o3 >= -eps) || (o1 <= eps && o2 <= eps && o3 <= eps))
				return true;
			continue;
		}
		const eps = 1e-10;
		if ((o1 > eps && o2 > eps && o3 > eps) || (o1 < -eps && o2 < -eps && o3 < -eps)) return true;
		if (!((o1 >= -eps && o2 >= -eps && o3 >= -eps) || (o1 <= eps && o2 <= eps && o3 <= eps)))
			continue;
		const triangle = projectedTriangle(binding, index);
		if (triangle && polygonContainsPointHalfOpen(triangle, point, 1e-10)) return true;
	}
	return false;
}

export type CausticQBindingMatch = {
	readonly binding: V1PatchChartBinding;
	readonly point: Point2;
};

/**
 * A V1 patch binding stores the optical material identity (a JSON tuple whose
 * first element is the drawable UUID); an OpticalHit carries the drawable UUID.
 * Accept both the drawable id and the full optical material identity so real
 * V1 bindings match their hits without weakening the material boundary.
 */
function bindingMaterialMatches(binding: V1PatchChartBinding, materialId: string): boolean {
	if (binding.material === materialId) return true;
	if (!binding.material.startsWith('[')) return false;
	try {
		const parsed = JSON.parse(binding.material) as unknown;
		return Array.isArray(parsed) && typeof parsed[0] === 'string' && parsed[0] === materialId;
	} catch {
		return false;
	}
}

const BULGES = new WeakMap<V1PatchChartBinding, number>();
function bulgeOfBinding(binding: V1PatchChartBinding): number {
	let bulge = BULGES.get(binding);
	if (bulge === undefined) BULGES.set(binding, (bulge = bulgeOf(binding.frame, binding.triangles)));
	return bulge;
}
const isCurved = (binding: V1PatchChartBinding) => bulgeOfBinding(binding) > FLAT_WITHIN_M;

/** The curved patch whose own face is nearest to a hit. */
function nearestCurved(
	bindings: Iterable<V1PatchChartBinding>,
	hit: OpticalHit,
	side: 0 | 1,
): CausticQBindingMatch | null {
	let best: CausticQBindingMatch | null = null;
	let least = Infinity;
	for (const binding of bindings) {
		if (binding.path !== hit.instancePath || binding.side !== side) continue;
		if (!bindingMaterialMatches(binding, hit.materialId)) continue;
		const { frame, triangles } = binding;
		const place = placeOnCurved(frame, triangles, bulgeOfBinding(binding), hit.position);
		if (!place || place.distance >= least) continue;
		least = place.distance;
		best = { binding, point: [place.u, place.v] };
	}
	return best;
}

/** Find the unique V1 patch binding that covers an optical hit. */
export function findCausticQBindingForHit(
	bindings: readonly V1PatchChartBinding[],
	hit: OpticalHit,
): CausticQBindingMatch | null {
	const side = hit.side === 'front' ? 0 : 1;
	const curved = bindings.filter(isCurved);
	if (curved.length > 0) {
		const flat = findCausticQBindingForHit(
			bindings.filter((binding) => !isCurved(binding)),
			hit,
		);
		return flat ?? nearestCurved(curved, hit, side);
	}
	const candidates: CausticQBindingMatch[] = [];
	for (const binding of bindings) {
		if (binding.path !== hit.instancePath) continue;
		if (binding.side !== side) continue;
		if (!bindingMaterialMatches(binding, hit.materialId)) continue;
		const projected = projectPointToChart(binding, hit.position);
		const scale = Math.max(1, Math.sqrt(binding.area));
		if (projected.planeDistance > DEFAULT_PLANE_TOLERANCE * scale) continue;
		if (!bindingContainsPoint(binding, projected.point, true)) continue;
		candidates.push({ binding, point: projected.point });
	}
	if (candidates.length === 0) {
		for (const binding of bindings) {
			if (binding.path !== hit.instancePath) continue;
			if (binding.side !== side) continue;
			if (!bindingMaterialMatches(binding, hit.materialId)) continue;
			const projected = projectPointToChart(binding, hit.position);
			const scale = Math.max(1, Math.sqrt(binding.area));
			if (projected.planeDistance > DEFAULT_PLANE_TOLERANCE * scale) continue;
			if (!bindingContainsPoint(binding, projected.point, false)) continue;
			candidates.push({ binding, point: projected.point });
		}
	}
	let best: CausticQBindingMatch | null = null;
	for (const candidate of candidates)
		if (best === null || isBetterBinding(candidate.binding, best.binding, hit.normal))
			best = candidate;
	return best ?? findSeamBinding(bindings, hit, side);
}

/**
 * D1 cuts a receiver a coordinate tolerance (1e-6 of the scene's reach) outside a solid that rests
 * on it, so a visible strip some micrometres wide beside every contact belongs to no patch. A hit
 * there is on the same flat surface as the patch it borders and reads that patch at its edge.
 */
const CONTACT_SEAM = DEFAULT_PLANE_TOLERANCE;
/** How far inside the edge the point is put, beyond the 1 nm grid that cells snap to. */
const SEAM_INSET = 1e-7;

function findSeamBinding(
	bindings: Iterable<V1PatchChartBinding>,
	hit: OpticalHit,
	side: 0 | 1,
): CausticQBindingMatch | null {
	let best: CausticQBindingMatch | null = null;
	let nearest = CONTACT_SEAM;
	for (const binding of bindings) {
		if (binding.path !== hit.instancePath || binding.side !== side) continue;
		if (facing(binding.frame, hit.normal) < 1023) continue;
		if (!bindingMaterialMatches(binding, hit.materialId)) continue;
		const { point, planeDistance } = projectPointToChart(binding, hit.position);
		if (planeDistance > CONTACT_SEAM) continue;
		const chart = chartTriangles(binding);
		for (let t = 0; t < chart.length; t += 6)
			for (let i = 0; i < 6; i += 2) {
				const [au, av] = [chart[t + i]!, chart[t + i + 1]!];
				const [eu, ev] = [chart[t + ((i + 2) % 6)]! - au, chart[t + ((i + 3) % 6)]! - av];
				const along = ((point[0] - au) * eu + (point[1] - av) * ev) / (eu * eu + ev * ev);
				const at = Math.min(1, Math.max(0, along));
				const [u, v] = [au + at * eu, av + at * ev];
				const distance = Math.hypot(point[0] - u, point[1] - v);
				if (!(distance < nearest)) continue;
				nearest = distance;
				const du = (chart[t]! + chart[t + 2]! + chart[t + 4]!) / 3 - u;
				const dv = (chart[t + 1]! + chart[t + 3]! + chart[t + 5]!) / 3 - v;
				const inset = Math.min(1, SEAM_INSET / Math.hypot(du, dv));
				best = { binding, point: [u + du * inset, v + dv * inset] };
			}
	}
	return best;
}

/** How squarely a chart faces along a hit normal, coarse enough to ignore rounding. */
const facing = (frame: V1PatchChartBinding['frame'], normal: Vec3): number =>
	Math.round(
		1024 *
			Math.abs(
				frame.normal[0] * normal[0] + frame.normal[1] * normal[1] + frame.normal[2] * normal[2],
			),
	);

/**
 * A hit within the plane tolerance of an edge lies on both faces that meet there, so the face it
 * struck decides. Patches that face the same way fall back to the lowest key.
 */
function isBetterBinding(
	candidate: V1PatchChartBinding,
	best: V1PatchChartBinding,
	normal: Vec3,
): boolean {
	const lead = facing(candidate.frame, normal) - facing(best.frame, normal);
	return lead === 0 ? compareCodeUnits(candidate.patchKey, best.patchKey) < 0 : lead > 0;
}

/** Find the V1 patch binding that covers a world-space point on any receiver chart. */
export function findCausticQBindingForPoint(
	bindings: readonly V1PatchChartBinding[],
	position: Vec3,
): CausticQBindingMatch | null {
	const scan = (strictHalfOpen: boolean): CausticQBindingMatch | null => {
		const candidates: CausticQBindingMatch[] = [];
		for (const binding of bindings) {
			const projected = projectPointToChart(binding, position);
			const scale = Math.max(1, Math.sqrt(binding.area));
			if (projected.planeDistance > DEFAULT_PLANE_TOLERANCE * scale) continue;
			if (!bindingContainsPoint(binding, projected.point, strictHalfOpen)) continue;
			candidates.push({ binding, point: projected.point });
		}
		if (candidates.length === 0) return null;
		candidates.sort((a, b) => compareCodeUnits(a.binding.patchKey, b.binding.patchKey));
		return candidates[0]!;
	};
	return scan(true) ?? scan(false);
}

/** Allocation-free cell selection inside one binding's leaf-cell list. */
function findCellInList(list: readonly ReceiverCell[], point: Point2): ReceiverCell | null {
	const [px, py] = point;
	for (let pass = 0; pass < 2; pass++) {
		const strict = pass === 0;
		let best: ReceiverCell | null = null;
		for (const cell of list) {
			const b = cell.bounds;
			if (px < b.uMin - 1e-9 || px > b.uMax + 1e-9 || py < b.vMin - 1e-9 || py > b.vMax + 1e-9)
				continue;
			const inside = strict
				? polygonContainsPointHalfOpen(cell.polygon, point)
				: polygonContainsPointInclusive(cell.polygon, point);
			if (inside && (best === null || compareCodeUnits(cell.cellId, best.cellId) < 0)) best = cell;
		}
		if (best !== null) return best;
	}
	return null;
}

export function findReceiverCellForPoint(
	mesh: ReceiverMesh,
	binding: V1PatchChartBinding,
	point: Point2,
): ReceiverCell | null {
	const side = binding.side === 0 ? 'front' : 'back';
	const matching = mesh.cells.filter(
		(cell) =>
			cell.isLeaf &&
			cell.chartKey === binding.chartKey &&
			cell.occurrencePath === binding.path &&
			cell.side === side &&
			cell.component === binding.component &&
			cell.barrierGroup === binding.barrierGroup,
	);
	return findCellInList(matching, point);
}

export type CausticReceiverCellLookup = {
	find(binding: V1PatchChartBinding, point: Point2): ReceiverCell | null;
};

/**
 * Pre-index leaf receiver cells by their binding group (chart, path, side,
 * component, barrier group) once per build so per-texel lookups scan only that
 * binding's cells and allocate no arrays. `find()` returns the same canonical
 * cell as {@link findReceiverCellForPoint}.
 */
export function createCausticReceiverCellLookup(mesh: ReceiverMesh): CausticReceiverCellLookup {
	const groups = new Map<string, ReceiverCell[]>();
	for (const cell of mesh.cells) {
		if (!cell.isLeaf) continue;
		const key = cellGroupKey(
			cell.chartKey,
			cell.occurrencePath,
			cell.side,
			cell.component,
			cell.barrierGroup,
		);
		const list = groups.get(key);
		if (list) list.push(cell);
		else groups.set(key, [cell]);
	}
	return {
		find(binding, point) {
			const side = binding.side === 0 ? 'front' : 'back';
			const list = groups.get(
				cellGroupKey(binding.chartKey, binding.path, side, binding.component, binding.barrierGroup),
			);
			if (!list || list.length === 0) return null;
			return findCellInList(list, point);
		},
	};
}

type PreparedBindingTriangle = {
	readonly points: readonly [Point2, Point2, Point2];
	readonly minU: number;
	readonly maxU: number;
	readonly minV: number;
	readonly maxV: number;
};

function prepareBindingTriangles(binding: V1PatchChartBinding): PreparedBindingTriangle[] {
	const count = Math.floor(binding.triangles.length / 9);
	const out: PreparedBindingTriangle[] = [];
	for (let index = 0; index < count; index++) {
		const triangle = projectedTriangle(binding, index);
		if (!triangle) continue;
		const points = [triangle[0]!, triangle[1]!, triangle[2]!] as const;
		let minU = Number.POSITIVE_INFINITY;
		let maxU = Number.NEGATIVE_INFINITY;
		let minV = Number.POSITIVE_INFINITY;
		let maxV = Number.NEGATIVE_INFINITY;
		for (const [u, v] of points) {
			if (u < minU) minU = u;
			if (u > maxU) maxU = u;
			if (v < minV) minV = v;
			if (v > maxV) maxV = v;
		}
		out.push({ points, minU, maxU, minV, maxV });
	}
	return out;
}

function preparedContains(
	triangles: readonly PreparedBindingTriangle[],
	point: Point2,
	strict: boolean,
): boolean {
	const [u, v] = point;
	for (const triangle of triangles) {
		if (
			u < triangle.minU - 1e-9 ||
			u > triangle.maxU + 1e-9 ||
			v < triangle.minV - 1e-9 ||
			v > triangle.maxV + 1e-9
		)
			continue;
		if (
			strict
				? polygonContainsPointHalfOpen(triangle.points, point, 1e-10)
				: pointInTriangleInclusive(point, triangle.points)
		)
			return true;
	}
	return false;
}

export type CausticBindingPointLookup = {
	find(position: Vec3): CausticQBindingMatch | null;
};

/**
 * Prepare a chart point binding lookup once per build: candidate bindings are
 * sorted by patch key and their projected triangles and bounds are computed
 * once, so per-texel chart mapping does no array allocation or reprojection.
 */
export function createCausticBindingPointLookup(
	bindings: readonly V1PatchChartBinding[],
): CausticBindingPointLookup {
	const prepared = bindings
		.map((binding) => ({ binding, triangles: prepareBindingTriangles(binding) }))
		.sort((a, b) => compareCodeUnits(a.binding.patchKey, b.binding.patchKey));
	return {
		find(position) {
			for (let pass = 0; pass < 2; pass++) {
				const strict = pass === 0;
				for (const item of prepared) {
					const projected = projectPointToChart(item.binding, position);
					const scale = Math.max(1, Math.sqrt(item.binding.area));
					if (projected.planeDistance > DEFAULT_PLANE_TOLERANCE * scale) continue;
					if (!preparedContains(item.triangles, projected.point, strict)) continue;
					return { binding: item.binding, point: projected.point };
				}
			}
			return null;
		},
	};
}

function identityMismatch(
	readback: CausticWorldLabReadback,
	expected: CausticQIdentity,
): string | null {
	const p = readback.provenance;
	if (p.snapshotKey !== expected.snapshotKey) return 'snapshot-key-mismatch';
	if (p.partitionGeneration !== expected.partitionGeneration)
		return 'partition-generation-mismatch';
	if (p.coverageRevision !== expected.coverageRevision) return 'coverage-revision-mismatch';
	if (p.contactRevision !== expected.contactRevision) return 'contact-revision-mismatch';
	if (p.basisKey !== expected.basisKey) return 'basis-key-mismatch';
	return null;
}

function validateConfig(config: CausticQProviderConfig): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(config))
		return [issue('$', 'invalid-q-provider-config', 'Q provider config is required.')];
	if (
		!config.readback ||
		typeof config.readback !== 'object' ||
		!isPlainObject(config.readback.provenance) ||
		!isPlainObject(config.readback.ordinary) ||
		!isPlainObject(config.readback.ordinary.patches) ||
		!Array.isArray(config.readback.ordinary.patches.keys) ||
		!isPlainObject(config.readback.caustic)
	)
		issues.push(
			issue('$.readback', 'missing-q-provider-input', 'A structured readback is required.'),
		);
	if (
		!config.field ||
		typeof config.field !== 'object' ||
		!isPlainObject(config.field.cells) ||
		!Array.isArray(config.field.cellIds)
	)
		issues.push(issue('$.field', 'missing-q-provider-input', 'A structured field is required.'));
	if (!config.mesh || typeof config.mesh !== 'object' || !Array.isArray(config.mesh.cells))
		issues.push(issue('$.mesh', 'missing-q-provider-input', 'A receiver mesh is required.'));
	if (
		!config.reflectance ||
		typeof config.reflectance !== 'object' ||
		typeof config.reflectance.get !== 'function'
	)
		issues.push(
			issue('$.reflectance', 'missing-q-provider-input', 'A reflectance table is required.'),
		);
	if (!Array.isArray(config.bindings) || config.bindings.length === 0)
		issues.push(issue('$.bindings', 'missing-bindings', 'Patch bindings are required.'));
	if (!isPlainObject(config.expected))
		issues.push(issue('$.expected', 'missing-expected-identity', 'Expected identity is required.'));
	return issues;
}

function hasValidRgb(values: unknown): values is readonly [number, number, number] {
	return (
		Array.isArray(values) &&
		values.length === 3 &&
		Number.isFinite(values[0]) &&
		Number.isFinite(values[1]) &&
		Number.isFinite(values[2]) &&
		(values[0] as number) >= 0 &&
		(values[1] as number) >= 0 &&
		(values[2] as number) >= 0
	);
}

function hasValidSignedRgb(values: unknown): values is readonly [number, number, number] {
	return (
		Array.isArray(values) &&
		values.length === 3 &&
		Number.isFinite(values[0]) &&
		Number.isFinite(values[1]) &&
		Number.isFinite(values[2])
	);
}

type QHeaderValidation =
	| { readonly ok: true }
	| {
			readonly ok: false;
			readonly status: 'invalid' | 'unavailable' | 'withheld';
			readonly reason: string;
			readonly message: string;
	  };

function headerFailure(
	status: 'invalid' | 'unavailable' | 'withheld',
	reason: string,
	message: string,
): QHeaderValidation {
	return { ok: false, status, reason, message };
}

/** Shared provider availability and query gate, including expected identity and patch return. */
function validateQHeader(config: CausticQProviderConfig): QHeaderValidation {
	const configIssues = validateConfig(config);
	if (configIssues.length > 0)
		return headerFailure('invalid', 'invalid-q-provider-config', configIssues[0]!.message);
	if (config.isLive) {
		const live = config.isLive();
		if (!live.live)
			return headerFailure(
				'unavailable',
				live.reason ?? 'q-provider-released',
				'Q provider is not live.',
			);
	}
	const expected = config.expected;
	if (
		!isNonEmptyString(expected.snapshotKey) ||
		!isNonEmptyString(expected.partitionGeneration) ||
		!isNonEmptyString(expected.coverageRevision) ||
		!isNonEmptyString(expected.contactRevision) ||
		!isNonEmptyString(expected.basisKey)
	)
		return headerFailure(
			'invalid',
			'invalid-expected-identity',
			'Expected caustic identity is incomplete.',
		);
	const mismatch = identityMismatch(config.readback, expected);
	if (mismatch)
		return headerFailure(
			'withheld',
			mismatch,
			'Caustic readback identity does not match the current snapshot/partition.',
		);
	const readback = config.readback;
	if (readback.domain !== 'world')
		return headerFailure(
			'withheld',
			'q-readback-domain-mismatch',
			'Q provider requires the Stage 3a world-domain caustic readback.',
		);
	if (readback.causticStatus === 'off')
		return headerFailure(
			'unavailable',
			'q-readback-off',
			'Caustic Q readback is off; the eye estimator must take explicit fallback.',
		);
	if (readback.causticStatus === 'withheld')
		return headerFailure(
			'unavailable',
			'q-readback-withheld',
			readback.withholdReason ?? 'Caustic Q readback is withheld.',
		);
	if (readback.causticStatus === 'provisional' && config.allowProvisional !== true)
		return headerFailure(
			'withheld',
			'provisional-field-not-permitted',
			'Provisional caustic readback requires explicit diagnostic opt-in.',
		);
	if (!readback.qualified && readback.causticStatus !== 'provisional')
		return headerFailure(
			'withheld',
			'q-readback-unqualified',
			'Caustic readback D1 solve is not qualified.',
		);
	const field = config.field;
	if (field.status === 'provisional' && config.allowProvisional !== true)
		return headerFailure(
			'withheld',
			'provisional-field-not-permitted',
			'Provisional reconstructed caustic field requires explicit diagnostic opt-in.',
		);
	if (field.basisKey !== expected.basisKey)
		return headerFailure(
			'withheld',
			'basis-key-mismatch',
			'Reconstructed field basis does not match the caustic identity.',
		);
	const causticPatches = readback.caustic.patches;
	if (!causticPatches || !causticPatches.bounce)
		return headerFailure(
			'unavailable',
			'q-patch-return-unavailable',
			'Caustic patch bounce readback is unavailable.',
		);
	return { ok: true };
}

function indexPatchKeys(config: unknown): Map<string, number> {
	const index = new Map<string, number>();
	const keys = (
		config as
			| {
					readonly readback?: {
						readonly ordinary?: { readonly patches?: { readonly keys?: unknown } };
					};
			  }
			| null
			| undefined
	)?.readback?.ordinary?.patches?.keys;
	if (!Array.isArray(keys)) return index;
	for (let position = 0; position < keys.length; position++) {
		const key = keys[position];
		if (typeof key === 'string' && !index.has(key)) index.set(key, position);
	}
	return index;
}

/** The drawable whose material a binding carries, as an optical hit names it. */
export function bindingDrawableId(binding: V1PatchChartBinding): string | null {
	if (!binding.material.startsWith('[')) return binding.material;
	try {
		const parsed = JSON.parse(binding.material) as unknown;
		return Array.isArray(parsed) && typeof parsed[0] === 'string' ? parsed[0] : null;
	} catch {
		return null;
	}
}

type CellGroupIndex = {
	readonly cells: readonly ReceiverCell[];
	readonly bins: readonly (readonly ReceiverCell[])[] | null;
	readonly binCountU: number;
	readonly binCountV: number;
	readonly minU: number;
	readonly maxU: number;
	readonly minV: number;
	readonly maxV: number;
};

type IndexedBinding = {
	readonly binding: V1PatchChartBinding;
	readonly drawableId: string | null;
	readonly planeTolerance: number;
	/** Chart bounds, when the binding has triangles. */
	bounds: ReturnType<typeof bindingChartBounds>;
	/** Chart coordinates of the triangles, six per triangle; made at the first hit nearby. */
	chart: Float64Array | null;
};

type BindingGroupIndex = {
	readonly bindings: readonly IndexedBinding[];
	readonly frame: V1PatchChartBinding['frame'];
	/** The largest plane tolerance of the group. */
	readonly planeTolerance: number;
	readonly bins: readonly (readonly IndexedBinding[])[] | null;
	readonly binCountU: number;
	readonly binCountV: number;
	readonly minU: number;
	readonly maxU: number;
	readonly minV: number;
	readonly maxV: number;
};

type QProviderIndex = {
	/** Gathered irradiance of a cell, when the field has any. */
	readonly daylight?: ((cellId: string) => readonly [number, number, number] | null) | null;
	readonly patchIndexByKey: ReadonlyMap<string, number>;
	readonly bindings: BindingLookup;
	readonly cells: CellLookup;
};

const CELL_BOUND_TOLERANCE = 1e-9;
const BINDING_BOUND_TOLERANCE = 1e-8;

/**
 * Uniform grid over one chart/occurrence/side/component/barrier cell group.
 * The cells are regular chart subdivisions, but a large floor or ceiling can
 * hold thousands of leaves; every eye/Q lookup must not scan all of them.
 * Every cell is registered in each bin its bounds overlap (expanded by the
 * query tolerance), so the indexed lookup sees exactly the candidate set of
 * the linear scan (same bounds test, same polygon test, same tie-break).
 */
function buildCellGroupIndex(cells: readonly ReceiverCell[]): CellGroupIndex {
	let minU = Number.POSITIVE_INFINITY;
	let maxU = Number.NEGATIVE_INFINITY;
	let minV = Number.POSITIVE_INFINITY;
	let maxV = Number.NEGATIVE_INFINITY;
	for (const cell of cells) {
		const b = cell.bounds;
		minU = Math.min(minU, b.uMin);
		maxU = Math.max(maxU, b.uMax);
		minV = Math.min(minV, b.vMin);
		maxV = Math.max(maxV, b.vMax);
	}
	if (cells.length <= 8 || !(maxU >= minU) || !(maxV >= minV)) {
		return {
			cells,
			bins: null,
			binCountU: 1,
			binCountV: 1,
			minU,
			maxU,
			minV,
			maxV,
		};
	}
	const width = maxU - minU;
	const height = maxV - minV;
	const target = Math.min(32, Math.max(1, Math.ceil(Math.sqrt(cells.length))));
	const binCountU = width > 0 ? target : 1;
	const binCountV = height > 0 ? target : 1;
	const bins: ReceiverCell[][] = Array.from({ length: binCountU * binCountV }, () => []);
	for (const cell of cells) {
		const b = cell.bounds;
		const iu0 =
			width > 0
				? Math.min(
						binCountU - 1,
						Math.max(0, Math.floor((b.uMin - CELL_BOUND_TOLERANCE - minU) / (width / binCountU))),
					)
				: 0;
		const iu1 =
			width > 0
				? Math.min(
						binCountU - 1,
						Math.max(0, Math.floor((b.uMax + CELL_BOUND_TOLERANCE - minU) / (width / binCountU))),
					)
				: 0;
		const iv0 =
			height > 0
				? Math.min(
						binCountV - 1,
						Math.max(0, Math.floor((b.vMin - CELL_BOUND_TOLERANCE - minV) / (height / binCountV))),
					)
				: 0;
		const iv1 =
			height > 0
				? Math.min(
						binCountV - 1,
						Math.max(0, Math.floor((b.vMax + CELL_BOUND_TOLERANCE - minV) / (height / binCountV))),
					)
				: 0;
		for (let iv = iv0; iv <= iv1; iv++)
			for (let iu = iu0; iu <= iu1; iu++) bins[iv * binCountU + iu]!.push(cell);
	}
	return {
		cells,
		bins,
		binCountU,
		binCountV,
		minU,
		maxU,
		minV,
		maxV,
	};
}

function cellGroupKey(
	chartKey: string,
	occurrencePath: string,
	side: 'front' | 'back',
	component: string,
	barrierGroup: string,
): string {
	return `${chartKey}\0${occurrencePath}\0${side}\0${component}\0${barrierGroup}`;
}

function frameSignature(frame: V1PatchChartBinding['frame']): string {
	return [...frame.origin, ...frame.uAxis, ...frame.vAxis, ...frame.normal].join(',');
}

function bindingChartBounds(binding: V1PatchChartBinding): {
	readonly minU: number;
	readonly maxU: number;
	readonly minV: number;
	readonly maxV: number;
} | null {
	let minU = Number.POSITIVE_INFINITY;
	let maxU = Number.NEGATIVE_INFINITY;
	let minV = Number.POSITIVE_INFINITY;
	let maxV = Number.NEGATIVE_INFINITY;
	const count = Math.floor(binding.triangles.length / 9);
	for (let triangle = 0; triangle < count; triangle++) {
		const offset = triangle * 9;
		for (let corner = 0; corner < 3; corner++) {
			const base = offset + corner * 3;
			const point = projectFrameToChart(binding.frame, [
				binding.triangles[base]!,
				binding.triangles[base + 1]!,
				binding.triangles[base + 2]!,
			]).point;
			minU = Math.min(minU, point[0]);
			maxU = Math.max(maxU, point[0]);
			minV = Math.min(minV, point[1]);
			maxV = Math.max(maxV, point[1]);
		}
	}
	return maxU >= minU && maxV >= minV ? { minU, maxU, minV, maxV } : null;
}

function buildBindingGroupIndex(
	bindings: readonly IndexedBinding[],
	frame: V1PatchChartBinding['frame'],
): BindingGroupIndex {
	let planeTolerance = 0;
	let minU = Number.POSITIVE_INFINITY;
	let maxU = Number.NEGATIVE_INFINITY;
	let minV = Number.POSITIVE_INFINITY;
	let maxV = Number.NEGATIVE_INFINITY;
	const bounds: ({
		readonly minU: number;
		readonly maxU: number;
		readonly minV: number;
		readonly maxV: number;
	} | null)[] = [];
	for (const entry of bindings) {
		planeTolerance = Math.max(planeTolerance, entry.planeTolerance);
		const b = (entry.bounds = bindingChartBounds(entry.binding));
		bounds.push(b);
		if (!b) continue;
		minU = Math.min(minU, b.minU);
		maxU = Math.max(maxU, b.maxU);
		minV = Math.min(minV, b.minV);
		maxV = Math.max(maxV, b.maxV);
	}
	if (bindings.length <= 8 || !(maxU >= minU) || !(maxV >= minV))
		return {
			bindings,
			frame,
			planeTolerance,
			bins: null,
			binCountU: 1,
			binCountV: 1,
			minU,
			maxU,
			minV,
			maxV,
		};
	const width = maxU - minU;
	const height = maxV - minV;
	const target = Math.min(64, Math.max(1, Math.ceil(Math.sqrt(bindings.length))));
	const binCountU = width > 0 ? target : 1;
	const binCountV = height > 0 ? target : 1;
	const bins: IndexedBinding[][] = Array.from({ length: binCountU * binCountV }, () => []);
	for (let i = 0; i < bindings.length; i++) {
		const b = bounds[i]!;
		if (!b) continue;
		const binding = bindings[i]!;
		const iu0 =
			width > 0
				? Math.min(
						binCountU - 1,
						Math.max(
							0,
							Math.floor((b.minU - BINDING_BOUND_TOLERANCE - minU) / (width / binCountU)),
						),
					)
				: 0;
		const iu1 =
			width > 0
				? Math.min(
						binCountU - 1,
						Math.max(
							0,
							Math.floor((b.maxU + BINDING_BOUND_TOLERANCE - minU) / (width / binCountU)),
						),
					)
				: 0;
		const iv0 =
			height > 0
				? Math.min(
						binCountV - 1,
						Math.max(
							0,
							Math.floor((b.minV - BINDING_BOUND_TOLERANCE - minV) / (height / binCountV)),
						),
					)
				: 0;
		const iv1 =
			height > 0
				? Math.min(
						binCountV - 1,
						Math.max(
							0,
							Math.floor((b.maxV + BINDING_BOUND_TOLERANCE - minV) / (height / binCountV)),
						),
					)
				: 0;
		for (let iv = iv0; iv <= iv1; iv++)
			for (let iu = iu0; iu <= iu1; iu++) bins[iv * binCountU + iu]!.push(binding);
	}
	return {
		bindings,
		frame,
		planeTolerance,
		bins,
		binCountU,
		binCountV,
		minU,
		maxU,
		minV,
		maxV,
	};
}

type BindingLookup = {
	/** Front and back groups of each occurrence path. */
	readonly groups: ReadonlyMap<string, readonly [BindingGroupIndex[], BindingGroupIndex[]]>;
	/** Curved patches of each occurrence path, which no plane finds. */
	readonly curved: ReadonlyMap<string, readonly V1PatchChartBinding[]>;
	/** The last answer: one hit is asked for its Q, its U point and its patch in turn. */
	last: { readonly hit: OpticalHit; readonly match: CausticQBindingMatch | null } | null;
};

type CellLookup = {
	readonly byKey: ReadonlyMap<string, CellGroupIndex>;
	/** The same groups by binding, filled as bindings are hit. */
	readonly byBinding: Map<V1PatchChartBinding, CellGroupIndex | null>;
	last: { readonly match: CausticQBindingMatch; readonly cell: ReceiverCell | null } | null;
};

/** Lookups of finished geometry built ahead of the synchronous install that needs them. */
const PREPARED_BINDINGS = new WeakMap<object, BindingLookup>();
const PREPARED_CELLS = new WeakMap<object, CellLookup>();
/** Bindings or cells indexed between two pauses. */
const LOOKUP_STEP_ITEMS = 64;

/**
 * Build the lookups of finished receiver geometry in small steps. Every provider over the same
 * geometry then shares them.
 */
export function* prepareReceiverLookupSteps(
	mesh: ReceiverMesh,
	bindings: readonly V1PatchChartBinding[],
): Generator<void, void, void> {
	if (!PREPARED_BINDINGS.has(bindings))
		PREPARED_BINDINGS.set(bindings, yield* bindingLookupSteps(bindings));
	if (!PREPARED_CELLS.has(mesh)) PREPARED_CELLS.set(mesh, yield* cellLookupSteps(mesh));
}

function buildBindingLookup(bindings: readonly V1PatchChartBinding[]): BindingLookup {
	return PREPARED_BINDINGS.get(bindings) ?? drainSteps(bindingLookupSteps(bindings));
}

function* bindingLookupSteps(
	bindings: readonly V1PatchChartBinding[],
): Generator<void, BindingLookup, void> {
	const grouped = new Map<string, [Map<string, IndexedBinding[]>, Map<string, IndexedBinding[]>]>();
	const curved = new Map<string, V1PatchChartBinding[]>();
	let indexed = 0;
	for (const binding of bindings) {
		if (++indexed % LOOKUP_STEP_ITEMS === 0) yield;
		if (isCurved(binding)) {
			const list = curved.get(binding.path);
			if (list) list.push(binding);
			else curved.set(binding.path, [binding]);
			continue;
		}
		let sides = grouped.get(binding.path);
		if (!sides) grouped.set(binding.path, (sides = [new Map(), new Map()]));
		const byFrame = sides[binding.side];
		const sig = frameSignature(binding.frame);
		const entry: IndexedBinding = {
			binding,
			drawableId: bindingDrawableId(binding),
			planeTolerance: DEFAULT_PLANE_TOLERANCE * Math.max(1, Math.sqrt(binding.area)),
			bounds: null,
			chart: null,
		};
		const list = byFrame.get(sig);
		if (list) list.push(entry);
		else byFrame.set(sig, [entry]);
	}
	const groups = new Map<string, [BindingGroupIndex[], BindingGroupIndex[]]>();
	for (const [path, sides] of grouped) {
		const built: [BindingGroupIndex[], BindingGroupIndex[]] = [[], []];
		for (const side of [0, 1] as const)
			for (const list of sides[side].values()) {
				built[side].push(buildBindingGroupIndex(list, list[0]!.binding.frame));
				yield;
			}
		groups.set(path, built);
	}
	return { groups, curved, last: null };
}

function buildCellLookup(mesh: ReceiverMesh | undefined): CellLookup {
	return (mesh && PREPARED_CELLS.get(mesh)) ?? drainSteps(cellLookupSteps(mesh));
}

function* cellLookupSteps(mesh: ReceiverMesh | undefined): Generator<void, CellLookup, void> {
	const grouped = new Map<string, ReceiverCell[]>();
	if (Array.isArray(mesh?.cells)) {
		let indexed = 0;
		for (const cell of mesh.cells) {
			if (++indexed % LOOKUP_STEP_ITEMS === 0) yield;
			if (!cell.isLeaf) continue;
			const key = cellGroupKey(
				cell.chartKey,
				cell.occurrencePath,
				cell.side,
				cell.component,
				cell.barrierGroup,
			);
			const list = grouped.get(key);
			if (list) list.push(cell);
			else grouped.set(key, [cell]);
		}
	}
	const cellsByKey = new Map<string, CellGroupIndex>();
	for (const [key, cells] of grouped) {
		cellsByKey.set(key, buildCellGroupIndex(cells));
		yield;
	}
	return { byKey: cellsByKey, byBinding: new Map(), last: null };
}

function buildQProviderIndex(config: CausticQProviderConfig): QProviderIndex {
	const patchIndexByKey = indexPatchKeys(config);
	return {
		patchIndexByKey,
		bindings: buildBindingLookup(Array.isArray(config.bindings) ? config.bindings : []),
		cells: buildCellLookup(config.mesh),
		daylight: daylightIrradiance(config.field),
	};
}

/** Chart coordinates of a binding's triangles, six per triangle. */
export function chartTriangles(binding: V1PatchChartBinding): Float64Array {
	const count = Math.floor(binding.triangles.length / 9) * 3;
	const { origin, uAxis, vAxis } = binding.frame;
	const out = new Float64Array(count * 2);
	for (let corner = 0; corner < count; corner++) {
		const x = binding.triangles[corner * 3]! - origin[0];
		const y = binding.triangles[corner * 3 + 1]! - origin[1];
		const z = binding.triangles[corner * 3 + 2]! - origin[2];
		out[corner * 2] = x * uAxis[0] + y * uAxis[1] + z * uAxis[2];
		out[corner * 2 + 1] = x * vAxis[0] + y * vAxis[1] + z * vAxis[2];
	}
	return out;
}

function findIndexedBindingForHit(
	index: QProviderIndex,
	hit: OpticalHit,
): CausticQBindingMatch | null {
	const lookup = index.bindings;
	if (lookup.last?.hit === hit) return lookup.last.match;
	const groups = lookup.groups.get(hit.instancePath)?.[hit.side === 'front' ? 0 : 1];
	const match = groups
		? (scanBindings(groups, hit, true) ??
			scanBindings(groups, hit, false) ??
			findSeamBinding(seamCandidates(groups, hit), hit, hit.side === 'front' ? 0 : 1) ??
			nearestCurved(lookup.curved.get(hit.instancePath) ?? [], hit, hit.side === 'front' ? 0 : 1))
		: nearestCurved(lookup.curved.get(hit.instancePath) ?? [], hit, hit.side === 'front' ? 0 : 1);
	lookup.last = { hit, match };
	return match;
}

/** Patches whose chart bounds come within a contact seam of the hit. */
function* seamCandidates(
	groups: readonly BindingGroupIndex[],
	hit: OpticalHit,
): Generator<V1PatchChartBinding, void, void> {
	for (const group of groups) {
		const { point, planeDistance } = projectFrameToChart(group.frame, hit.position);
		if (planeDistance > CONTACT_SEAM) continue;
		const [u, v] = point;
		for (const { binding, bounds } of group.bindings)
			if (
				bounds &&
				u >= bounds.minU - CONTACT_SEAM &&
				u <= bounds.maxU + CONTACT_SEAM &&
				v >= bounds.minV - CONTACT_SEAM &&
				v <= bounds.maxV + CONTACT_SEAM
			)
				yield binding;
	}
}

function scanBindings(
	groups: readonly BindingGroupIndex[],
	hit: OpticalHit,
	strictHalfOpen: boolean,
): CausticQBindingMatch | null {
	let best: CausticQBindingMatch | null = null;
	const [x, y, z] = hit.position;
	for (const group of groups) {
		const { origin, uAxis, vAxis, normal } = group.frame;
		const dx = x - origin[0];
		const dy = y - origin[1];
		const dz = z - origin[2];
		const plane = Math.abs(dx * normal[0] + dy * normal[1] + dz * normal[2]);
		if (plane > group.planeTolerance) continue;
		const px = dx * uAxis[0] + dy * uAxis[1] + dz * uAxis[2];
		const py = dx * vAxis[0] + dy * vAxis[1] + dz * vAxis[2];
		let candidates = group.bindings;
		if (group.bins !== null) {
			if (
				px < group.minU - BINDING_BOUND_TOLERANCE ||
				px > group.maxU + BINDING_BOUND_TOLERANCE ||
				py < group.minV - BINDING_BOUND_TOLERANCE ||
				py > group.maxV + BINDING_BOUND_TOLERANCE
			)
				continue;
			const width = group.maxU - group.minU;
			const height = group.maxV - group.minV;
			const iu =
				width > 0
					? Math.min(
							group.binCountU - 1,
							Math.max(0, Math.floor((px - group.minU) / (width / group.binCountU))),
						)
					: 0;
			const iv =
				height > 0
					? Math.min(
							group.binCountV - 1,
							Math.max(0, Math.floor((py - group.minV) / (height / group.binCountV))),
						)
					: 0;
			candidates = group.bins[iv * group.binCountU + iu]!;
		}
		for (const entry of candidates) {
			const { binding } = entry;
			if (binding.material !== hit.materialId && entry.drawableId !== hit.materialId) continue;
			if (plane > entry.planeTolerance) continue;
			const { bounds } = entry;
			if (
				!bounds ||
				px < bounds.minU - BINDING_BOUND_TOLERANCE ||
				px > bounds.maxU + BINDING_BOUND_TOLERANCE ||
				py < bounds.minV - BINDING_BOUND_TOLERANCE ||
				py > bounds.maxV + BINDING_BOUND_TOLERANCE
			)
				continue;
			// Only a point near an edge needs the exact ownership test.
			entry.chart ??= chartTriangles(binding);
			const side = trianglesSide(entry.chart, px, py);
			if (side < 0 || (side === 0 && !bindingContainsPoint(binding, [px, py], strictHalfOpen)))
				continue;
			if (best === null || isBetterBinding(binding, best.binding, hit.normal))
				best = { binding, point: [px, py] };
		}
	}
	return best;
}

function cellGroupOf(lookup: CellLookup, binding: V1PatchChartBinding): CellGroupIndex | null {
	let group = lookup.byBinding.get(binding);
	if (group === undefined) {
		const side = binding.side === 0 ? 'front' : 'back';
		group =
			lookup.byKey.get(
				cellGroupKey(binding.chartKey, binding.path, side, binding.component, binding.barrierGroup),
			) ?? null;
		lookup.byBinding.set(binding, group);
	}
	return group;
}

/** Whether a point lies clear of the edges of a cell that fills its whole bounds. */
function insideFullCell(cell: ReceiverCell, px: number, py: number): boolean {
	const { bounds: b, polygon } = cell;
	if (
		polygon.length !== 4 ||
		px < b.uMin + CELL_BOUND_TOLERANCE ||
		px > b.uMax - CELL_BOUND_TOLERANCE ||
		py < b.vMin + CELL_BOUND_TOLERANCE ||
		py > b.vMax - CELL_BOUND_TOLERANCE
	)
		return false;
	for (let i = 0; i < 4; i++) {
		const [u, v] = polygon[i]!;
		if ((u !== b.uMin && u !== b.uMax) || (v !== b.vMin && v !== b.vMax)) return false;
		const [nextU, nextV] = polygon[(i + 1) & 3]!;
		if ((u === nextU) === (v === nextV)) return false;
	}
	return true;
}

/** The leaf at a matched point. */
function findIndexedCell(index: QProviderIndex, match: CausticQBindingMatch): ReceiverCell | null {
	const lookup = index.cells;
	if (lookup.last?.match === match) return lookup.last.cell;
	const cell = findIndexedCellForPoint(index, match.binding, match.point);
	lookup.last = { match, cell };
	return cell;
}

function findIndexedCellForPoint(
	index: QProviderIndex,
	binding: V1PatchChartBinding,
	point: Point2,
): ReceiverCell | null {
	const group = cellGroupOf(index.cells, binding);
	if (!group || group.cells.length === 0) return null;
	const [px, py] = point;
	let candidates: ReceiverCell[] = [];
	const considerHalfOpen = (cell: ReceiverCell): void => {
		const b = cell.bounds;
		if (
			px < b.uMin - CELL_BOUND_TOLERANCE ||
			px > b.uMax + CELL_BOUND_TOLERANCE ||
			py < b.vMin - CELL_BOUND_TOLERANCE ||
			py > b.vMax + CELL_BOUND_TOLERANCE
		)
			return;
		if (insideFullCell(cell, px, py) || polygonContainsPointHalfOpen(cell.polygon, point))
			candidates.push(cell);
	};
	const considerInclusive = (cell: ReceiverCell): void => {
		const b = cell.bounds;
		if (
			px < b.uMin - CELL_BOUND_TOLERANCE ||
			px > b.uMax + CELL_BOUND_TOLERANCE ||
			py < b.vMin - CELL_BOUND_TOLERANCE ||
			py > b.vMax + CELL_BOUND_TOLERANCE
		)
			return;
		if (polygonContainsPointInclusive(cell.polygon, point)) candidates.push(cell);
	};
	const scan = (visit: (cell: ReceiverCell) => void): void => {
		if (group.bins === null) {
			for (const cell of group.cells) visit(cell);
			return;
		}
		if (
			px < group.minU - CELL_BOUND_TOLERANCE ||
			px > group.maxU + CELL_BOUND_TOLERANCE ||
			py < group.minV - CELL_BOUND_TOLERANCE ||
			py > group.maxV + CELL_BOUND_TOLERANCE
		)
			return;
		const width = group.maxU - group.minU;
		const height = group.maxV - group.minV;
		const cellWidth = width > 0 ? width / group.binCountU : 0;
		const cellHeight = height > 0 ? height / group.binCountV : 0;
		const iu0 =
			width > 0
				? Math.min(
						group.binCountU - 1,
						Math.max(0, Math.floor((px - CELL_BOUND_TOLERANCE - group.minU) / cellWidth)),
					)
				: 0;
		const iu1 =
			width > 0
				? Math.min(
						group.binCountU - 1,
						Math.max(0, Math.floor((px + CELL_BOUND_TOLERANCE - group.minU) / cellWidth)),
					)
				: 0;
		const iv0 =
			height > 0
				? Math.min(
						group.binCountV - 1,
						Math.max(0, Math.floor((py - CELL_BOUND_TOLERANCE - group.minV) / cellHeight)),
					)
				: 0;
		const iv1 =
			height > 0
				? Math.min(
						group.binCountV - 1,
						Math.max(0, Math.floor((py + CELL_BOUND_TOLERANCE - group.minV) / cellHeight)),
					)
				: 0;
		if (iu0 === iu1 && iv0 === iv1) {
			for (const cell of group.bins[iv0 * group.binCountU + iu0]!) {
				visit(cell);
				if (candidates.length === 1 && insideFullCell(cell, px, py)) return;
			}
			return;
		}
		const seen = new Set<ReceiverCell>();
		for (let iv = iv0; iv <= iv1; iv++)
			for (let iu = iu0; iu <= iu1; iu++)
				for (const cell of group.bins[iv * group.binCountU + iu]!) {
					if (seen.has(cell)) continue;
					seen.add(cell);
					visit(cell);
				}
	};
	scan(considerHalfOpen);
	if (candidates.length === 0) scan(considerInclusive);
	if (candidates.length === 0) return null;
	candidates.sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	return candidates[0]!;
}

function queryCausticQAtHitWithIndex(
	config: CausticQProviderConfig,
	hit: OpticalHit,
	patchIndexByKey: ReadonlyMap<string, number>,
	index?: QProviderIndex,
	skipHeader?: boolean,
): CausticQResult {
	if (!skipHeader) {
		const header = validateQHeader(config);
		if (!header.ok) return fail(header.status, header.reason, header.message);
	} else if (config.isLive) {
		const live = config.isLive();
		if (!live.live)
			return fail('unavailable', live.reason ?? 'q-provider-released', 'Q provider is not live.');
	}
	const readback = config.readback;
	const field = config.field;
	const match = index
		? findIndexedBindingForHit(index, hit)
		: findCausticQBindingForHit(config.bindings, hit);
	if (!match)
		return fail(
			'unavailable',
			'q-point-uncovered',
			'Hit point does not lie inside any V1 patch chart binding.',
		);
	const cell = index
		? findIndexedCell(index, match)
		: findReceiverCellForPoint(config.mesh, match.binding, match.point);
	if (!cell)
		return fail(
			'unavailable',
			'q-cell-missing',
			'No receiver leaf covers the Q query point in the matching chart.',
		);
	const causticPatches = readback.caustic.patches;
	if (!causticPatches || !causticPatches.bounce)
		return fail(
			'unavailable',
			'q-patch-return-unavailable',
			'Caustic patch bounce readback is unavailable.',
		);
	const patchKeys = readback.ordinary.patches.keys;
	const patchIndex = patchIndexByKey.get(match.binding.patchKey) ?? -1;
	// D1 has no patch under glass, so nothing returns there; only the light through the glass does.
	const underGlass = match.binding.underDielectric === true;
	if ((patchIndex < 0 && !underGlass) || causticPatches.bounce.length !== 3 * patchKeys.length)
		return fail(
			'unavailable',
			'q-patch-missing',
			'Caustic readback has no entry for the hitting patch.',
		);
	const channels = causticPatches.bounce.length;
	const ordinaryExitance = readback.ordinary?.patches?.exitance;
	const combinedExitance = readback.combined?.patches?.exitance;
	const hasExitanceScale =
		ordinaryExitance?.length === channels && combinedExitance?.length === channels;
	const firstResponse = causticPatches.firstResponse;
	const hasFirstResponse = firstResponse?.length === channels;
	const certificate = readback.provenance?.d1Certificate;
	const solverBound =
		certificate?.kind === 'd1-physical' &&
		Number.isFinite(certificate.bound) &&
		certificate.bound > 0
			? certificate.bound
			: 0;
	const bounceExitance: [number, number, number] = [0, 0, 0];
	for (let offset = 0; offset < 3 && !underGlass; offset++) {
		const channel = patchIndex * 3 + offset;
		const value = causticPatches.bounce[channel]!;
		const exitanceScale = hasExitanceScale
			? Math.max(Math.abs(ordinaryExitance[channel]!), Math.abs(combinedExitance[channel]!))
			: 0;
		const bounceScale = Math.max(
			exitanceScale,
			Math.abs(causticPatches.total?.[channel] ?? 0),
			hasFirstResponse ? Math.abs(firstResponse[channel]!) : 0,
		);
		const tolerance = READBACK_ROUNDOFF * Math.max(1, bounceScale) + 2 * solverBound;
		if (config.allowSignedResponse === true) {
			if (!Number.isFinite(value))
				return fail(
					'withheld',
					'invalid-caustic-bounce',
					'Caustic patch bounce readback is non-finite.',
				);
			bounceExitance[offset] = value;
		} else {
			if (!Number.isFinite(value) || value < -tolerance)
				return fail(
					'withheld',
					'invalid-caustic-bounce',
					'Caustic patch bounce readback is negative or non-finite.',
				);
			bounceExitance[offset] = Math.max(0, value);
		}
	}
	const fieldCell = field.cells[cell.cellId];
	const validFieldValues =
		config.allowSignedResponse === true
			? fieldCell && hasValidSignedRgb(fieldCell.combinedValues)
			: fieldCell && hasValidRgb(fieldCell.combinedValues);
	if (!validFieldValues)
		return fail(
			'unavailable',
			'q-field-cell-missing',
			'Reconstructed caustic field has no valid cell value at the query point.',
		);
	let rho: readonly [number, number, number] | null = null;
	if (config.responseByCell) {
		const direct = config.responseByCell[cell.cellId];
		if (config.allowSignedResponse === true) {
			if (hasValidSignedRgb(direct)) rho = direct;
			else
				return fail(
					'withheld',
					'invalid-cell-response',
					'Per-cell local response is missing or invalid at the query point.',
				);
		} else if (hasValidRgb(direct)) {
			rho = direct;
		} else {
			return fail(
				'withheld',
				'invalid-cell-response',
				'Per-cell local response is missing or invalid at the query point.',
			);
		}
	} else {
		const entry = config.reflectance.get(match.binding.material);
		if (entry && hasValidRgb(entry.rho)) rho = entry.rho;
		else
			return fail(
				'withheld',
				'missing-cell-reflectance',
				'Local material reflectance is missing or invalid at the query point.',
			);
	}
	if (!rho)
		return fail(
			'withheld',
			'missing-cell-reflectance',
			'Local material reflectance is missing at the query point.',
		);
	const localExitance: [number, number, number] = [
		rho[0] * fieldCell.combinedValues[0],
		rho[1] * fieldCell.combinedValues[1],
		rho[2] * fieldCell.combinedValues[2],
	];
	const held = (index ? index.daylight : daylightIrradiance(field))?.(cell.cellId);
	const daylightExitance: [number, number, number] = held
		? [rho[0] * held[0], rho[1] * held[1], rho[2] * held[2]]
		: [0, 0, 0];
	const totalExitance: [number, number, number] = [
		localExitance[0] + bounceExitance[0],
		localExitance[1] + bounceExitance[1],
		localExitance[2] + bounceExitance[2],
	];
	if (
		!Number.isFinite(totalExitance[0]) ||
		!Number.isFinite(totalExitance[1]) ||
		!Number.isFinite(totalExitance[2]) ||
		!Number.isFinite(localExitance[0]) ||
		!Number.isFinite(localExitance[1]) ||
		!Number.isFinite(localExitance[2]) ||
		!Number.isFinite(bounceExitance[0]) ||
		!Number.isFinite(bounceExitance[1]) ||
		!Number.isFinite(bounceExitance[2])
	)
		return fail('withheld', 'non-finite-q-radiance', 'Q radiance is non-finite.');
	const radiance: [number, number, number] = [
		totalExitance[0] / PI,
		totalExitance[1] / PI,
		totalExitance[2] / PI,
	];
	const diagnostic = field.status === 'provisional' || readback.causticStatus === 'provisional';
	const labels: string[] = ['local-q-exact'];
	if (config.allowSignedResponse === true) {
		labels.push('linear-spectral-first');
		if (
			bounceExitance.some((value) => value < 0) ||
			localExitance.some((value) => value < 0) ||
			fieldCell.combinedValues.some((value) => value < 0)
		)
			labels.push('signed-negative-lobe-preserved');
	}
	if (readback.provenance.route === 'studio-no-d1')
		labels.push('studio-no-d1', 'explicit-diffuse-route');
	if (bounceExitance.some((value) => value !== 0)) labels.push('patch-constant-bounce');
	if (diagnostic) labels.push('caustic-provisional-diagnostic');
	if (radiance.every((value) => value === 0)) labels.push('sampled-zero');
	if (hasValidRgb(bounceExitance) && bounceExitance.some((value) => value > 0))
		labels.push('stage-3a-caustic-bounce');
	if (radiance.some((value) => value < 0)) labels.push('signed-negative-lobe-preserved');
	return Object.freeze({
		ok: true as const,
		radiance: Object.freeze(radiance),
		localExitance: Object.freeze(localExitance),
		daylightExitance: Object.freeze(daylightExitance),
		bounceExitance: Object.freeze(bounceExitance),
		totalExitance: Object.freeze(totalExitance),
		patchKey: match.binding.patchKey,
		patchIndex,
		cellId: cell.cellId,
		chartKey: match.binding.chartKey,
		chartPoint: Object.freeze(match.point),
		labels: Object.freeze(labels),
		qualified: !diagnostic,
	});
}

export function queryCausticQAtHit(
	config: CausticQProviderConfig,
	hit: OpticalHit,
): CausticQResult {
	return queryCausticQAtHitWithIndex(config, hit, indexPatchKeys(config));
}

export function createCausticQProvider(config: CausticQProviderConfig): CausticQProvider {
	const header = validateQHeader(config);
	const index = header.ok ? buildQProviderIndex(config) : null;
	return {
		contract: CAUSTIC_Q_PROVIDER_CONTRACT,
		query: (hit) => {
			if (!header.ok) return fail(header.status, header.reason, header.message);
			return queryCausticQAtHitWithIndex(config, hit, index!.patchIndexByKey, index!, true);
		},
		isAvailable: () => validateQHeader(config).ok,
	};
}

export type UReceiverHitQueryPoint =
	| {
			readonly kind: 's1-chart';
			readonly chartKey: string;
			readonly chartId?: string;
			readonly point: Point2;
			readonly side: 'front' | 'back';
			readonly leafId: string;
	  }
	| {
			readonly kind: 'triangle-barycentric';
			readonly chartKey?: string;
			readonly occurrencePath: string;
			readonly activeRange: number;
			readonly group: number;
			readonly triangle: number;
			readonly side: 'front' | 'back';
			readonly barycentric: Vec3;
			readonly leafId: string;
	  };

export type UReceiverHitResolver = {
	readonly contract: typeof U_RECEIVER_HIT_RESOLVER_CONTRACT;
	resolve(hit: OpticalHit): UReceiverHitQueryPoint | null;
	patchKeyFor(hit: OpticalHit): string | null;
};

/**
 * Map a V1 optical hit onto the shared receiver leaf chart and triangle
 * identity without duplicating the S1 `SurfaceAddress` or Stage 2c geometry.
 */
export function createV1UReceiverHitResolver(input: {
	readonly mesh: ReceiverMesh;
	readonly bindings: readonly V1PatchChartBinding[];
}): UReceiverHitResolver {
	// Build the same path/side binding lookup and cell grid the Q provider
	// uses once, instead of scanning every binding and mesh cell per eye hit.
	const index: QProviderIndex = {
		patchIndexByKey: new Map(),
		bindings: buildBindingLookup(input.bindings),
		cells: buildCellLookup(input.mesh),
	};
	const indexedBinding = (hit: OpticalHit): CausticQBindingMatch | null =>
		findIndexedBindingForHit(index, hit);
	return {
		contract: U_RECEIVER_HIT_RESOLVER_CONTRACT,
		resolve(hit) {
			const match = indexedBinding(hit);
			if (!match) return null;
			const cell = findIndexedCell(index, match);
			if (!cell || cell.chart.kind !== 's1-chart') return null;
			const side = hit.side;
			return {
				kind: 's1-chart',
				chartKey: cell.chartKey,
				chartId: cell.chart.chartId,
				point: match.point,
				side,
				leafId: cell.cellId,
			};
		},
		patchKeyFor(hit) {
			return indexedBinding(hit)?.binding.patchKey ?? null;
		},
	};
}
