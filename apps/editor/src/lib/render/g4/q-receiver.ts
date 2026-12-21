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
import type { Vec3 } from '../atmosphere/types';
import type { ReflectanceTable } from '../diffuse/types';
import {
	compareCodeUnits,
	freezeContract,
	issue,
	isNonEmptyString,
	isPlainObject,
	type ValidationIssue,
} from './contract';
import type { DiffuseCausticIdentity } from '../diffuse/engine-types';
import { polygonContainsPointHalfOpen, type Point2, type Polygon2 } from './chart-geometry';
import type { CausticWorldLabReadback } from './caustic-readback';
import type { OpticalHit } from '../optics/types';
import type { ReceiverCell, ReceiverMesh } from './receiver-coverage';
import type { ReconstructedReceiverField } from './receiver-reconstruction';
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
	return freezeContract({ ok: false as const, status, reason, message });
}

export function projectPointToChart(
	binding: V1PatchChartBinding,
	position: Vec3,
): { readonly point: Point2; readonly planeDistance: number } {
	const { origin, uAxis, vAxis, normal } = binding.frame;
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
	for (let index = 0; index < count; index++) {
		const triangle = projectedTriangle(binding, index);
		if (!triangle) continue;
		if (
			strictHalfOpen
				? polygonContainsPointHalfOpen(triangle, point, 1e-10)
				: pointInTriangleInclusive(point, triangle)
		)
			return true;
	}
	return false;
}

export type CausticQBindingMatch = {
	readonly binding: V1PatchChartBinding;
	readonly point: Point2;
};

/** Find the unique V1 patch binding that covers an optical hit. */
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

export function findCausticQBindingForHit(
	bindings: readonly V1PatchChartBinding[],
	hit: OpticalHit,
): CausticQBindingMatch | null {
	const side = hit.side === 'front' ? 0 : 1;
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
	if (candidates.length === 0) return null;
	candidates.sort((a, b) => compareCodeUnits(a.binding.patchKey, b.binding.patchKey));
	return candidates[0]!;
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
		values.every((value) => Number.isFinite(value) && value >= 0)
	);
}

function hasValidSignedRgb(values: unknown): values is readonly [number, number, number] {
	return Array.isArray(values) && values.length === 3 && values.every(Number.isFinite);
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

function bindingDrawableId(binding: V1PatchChartBinding): string | null {
	if (!binding.material.startsWith('[')) return binding.material;
	try {
		const parsed = JSON.parse(binding.material) as unknown;
		return Array.isArray(parsed) && typeof parsed[0] === 'string' ? parsed[0] : null;
	} catch {
		return null;
	}
}

type QProviderIndex = {
	readonly patchIndexByKey: ReadonlyMap<string, number>;
	readonly bindingsByPathSide: ReadonlyMap<string, readonly V1PatchChartBinding[]>;
	readonly drawableIdByBinding: ReadonlyMap<V1PatchChartBinding, string | null>;
	readonly cellsByKey: ReadonlyMap<string, readonly ReceiverCell[]>;
};

function cellGroupKey(
	chartKey: string,
	occurrencePath: string,
	side: 'front' | 'back',
	component: string,
	barrierGroup: string,
): string {
	return `${chartKey}\0${occurrencePath}\0${side}\0${component}\0${barrierGroup}`;
}

function buildQProviderIndex(config: CausticQProviderConfig): QProviderIndex {
	const patchIndexByKey = indexPatchKeys(config);
	const bindingsByPathSide = new Map<string, V1PatchChartBinding[]>();
	const drawableIdByBinding = new Map<V1PatchChartBinding, string | null>();
	if (Array.isArray(config.bindings)) {
		for (const binding of config.bindings) {
			const key = `${binding.path}\0${binding.side}`;
			const list = bindingsByPathSide.get(key);
			if (list) list.push(binding);
			else bindingsByPathSide.set(key, [binding]);
			drawableIdByBinding.set(binding, bindingDrawableId(binding));
		}
	}
	const cellsByKey = new Map<string, ReceiverCell[]>();
	if (Array.isArray(config.mesh?.cells)) {
		for (const cell of config.mesh.cells) {
			if (!cell.isLeaf) continue;
			const key = cellGroupKey(
				cell.chartKey,
				cell.occurrencePath,
				cell.side,
				cell.component,
				cell.barrierGroup,
			);
			const list = cellsByKey.get(key);
			if (list) list.push(cell);
			else cellsByKey.set(key, [cell]);
		}
	}
	return { patchIndexByKey, bindingsByPathSide, drawableIdByBinding, cellsByKey };
}

function findIndexedBindingForHit(
	index: QProviderIndex,
	hit: OpticalHit,
): CausticQBindingMatch | null {
	const side = hit.side === 'front' ? 0 : 1;
	const list = index.bindingsByPathSide.get(`${hit.instancePath}\0${side}`);
	if (!list || list.length === 0) return null;
	const matchMaterial = (binding: V1PatchChartBinding) =>
		binding.material === hit.materialId ||
		index.drawableIdByBinding.get(binding) === hit.materialId;
	const scan = (strictHalfOpen: boolean): CausticQBindingMatch | null => {
		const candidates: CausticQBindingMatch[] = [];
		for (const binding of list) {
			if (!matchMaterial(binding)) continue;
			const projected = projectPointToChart(binding, hit.position);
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

function findIndexedCellForPoint(
	index: QProviderIndex,
	binding: V1PatchChartBinding,
	point: Point2,
): ReceiverCell | null {
	const side = binding.side === 0 ? 'front' : 'back';
	const list = index.cellsByKey.get(
		cellGroupKey(binding.chartKey, binding.path, side, binding.component, binding.barrierGroup),
	);
	if (!list || list.length === 0) return null;
	return findCellInList(list, point);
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
		? findIndexedCellForPoint(index, match.binding, match.point)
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
	if (patchIndex < 0 || causticPatches.bounce.length !== 3 * patchKeys.length)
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
	for (let offset = 0; offset < 3; offset++) {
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
	const totalExitance: [number, number, number] = [
		localExitance[0] + bounceExitance[0],
		localExitance[1] + bounceExitance[1],
		localExitance[2] + bounceExitance[2],
	];
	if (
		!totalExitance.every(Number.isFinite) ||
		!localExitance.every(Number.isFinite) ||
		!bounceExitance.every(Number.isFinite)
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
	return freezeContract({
		ok: true as const,
		radiance,
		localExitance,
		bounceExitance,
		totalExitance,
		patchKey: match.binding.patchKey,
		patchIndex,
		cellId: cell.cellId,
		chartKey: match.binding.chartKey,
		chartPoint: match.point,
		labels,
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
	return {
		contract: U_RECEIVER_HIT_RESOLVER_CONTRACT,
		resolve(hit) {
			const match = findCausticQBindingForHit(input.bindings, hit);
			if (!match) return null;
			const cell = findReceiverCellForPoint(input.mesh, match.binding, match.point);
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
			return findCausticQBindingForHit(input.bindings, hit)?.binding.patchKey ?? null;
		},
	};
}
