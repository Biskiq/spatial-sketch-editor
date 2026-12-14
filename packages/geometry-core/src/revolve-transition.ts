/**
 * S2 · correspondence between two accepted evaluations of one turned body.
 *
 * Roles join by their keyed meridian segment (`meridian:<segmentKey>`), never by
 * angular step, triangle index or draw order. On a joined role:
 *
 * - `s` is the segment-local meridian arclength. Both revisions start the
 *   segment at `s = 0`, so the covered domains intersect on
 *   `[0, min(L_old, L_new)]`;
 * - `θ` is periodic. A full turn covers the same `2π` on both sides, so the
 *   angular overlap is the whole turn wherever the meridian radius is positive.
 *
 * The map is the identity in `(s, θ)`. Its class comes from the measured first
 * fundamental form: `g_ss` is the meridian's metres per authored unit and
 * `g_θθ` is `r²`. A radius change therefore keeps `θ` and changes the class to
 * a deformation — the intended "preserve θ, recompute metres per radian".
 *
 * Poles are explicit: at `r = 0` the angle has no direction, so the map refuses
 * there even though the piece is otherwise bijective. Consumers invalidate an
 * azimuthal mark instead of interpolating an arbitrary angle.
 */
import { chartBarycentric, chartJacobian, type Chart2 } from './chart-geometry';
import { placementUnchanged } from './chart-placement';
import { METRIC_TOLERANCE, type TransitionClass, type WorldBounds } from './chart-transition';
import { degenerateChartTriangle } from './chart-validity';
import type { FormMesh } from './extrude';
import {
	REVOLVE_ANGLE_PERIOD,
	REVOLVE_POLE_RADIUS_EPSILON,
	revolveSurfacePoint,
	revolveTriangleChart,
} from './revolve-chart';

export type RevolveEvaluation = {
	readonly mesh: FormMesh;
	/** The accepted content identity (e.g. `formMeshDigest`). */
	readonly contentId: string;
};

export type RevolveTransitionPiece = {
	readonly roleKey: string;
	readonly class: TransitionClass;
	/** Chart measure: authored meridian length × `2π`. */
	readonly oldArea: number;
	readonly newArea: number;
	readonly overlapArea: number;
	/** Overlapping segment-local meridian interval in authored units. */
	readonly overlapMeridian: readonly [number, number] | null;
	/** Overlapping angular measure in radians. */
	readonly overlapAngle: number;
	/** The overlap reaches a pole, where the angle has no direction. */
	readonly poleOverlap: boolean;
	readonly bijective: boolean;
	readonly mapEligible: boolean;
	readonly inverseEligible: boolean;
	readonly reason: string;
	/** Worst relative first-fundamental-form difference over the overlap. */
	readonly worstMetricError: number;
	readonly worstDisplacement: number;
	readonly physicallyUnchanged: boolean;
	readonly oldBounds: WorldBounds | null;
	readonly newBounds: WorldBounds | null;
};

export type RevolveTransition = {
	readonly from: string;
	readonly to: string;
	readonly pieces: readonly RevolveTransitionPiece[];
	readonly touchedRoleKeys: readonly string[];
	readonly oldBounds: WorldBounds | null;
	readonly newBounds: WorldBounds | null;
	/** New-to-old map on `(s, θ)`; refuses at a pole and outside the overlap. */
	readonly toOld: (roleKey: string, intrinsic: Chart2) => Chart2 | null;
	/** Old-to-new map; refuses at a pole and outside the overlap. */
	readonly toNew: (roleKey: string, intrinsic: Chart2) => Chart2 | null;
};

type Vec3 = readonly [number, number, number];

type ChartTriangle = {
	readonly intrinsic: readonly [Chart2, Chart2, Chart2];
	readonly positions: readonly [Vec3, Vec3, Vec3];
	readonly radii: readonly [number, number, number];
};

type RoleChart = {
	readonly triangles: readonly ChartTriangle[];
	readonly length: number;
	readonly poleStart: boolean;
	readonly poleEnd: boolean;
	readonly bounds: WorldBounds | null;
};

const SAMPLE_FRACTIONS = [0.125, 0.375, 0.625, 0.875] as const;
/**
 * Angular sectors sampled at their mid-angle. A pole fan pinches to a point at
 * its `s = 0` end, so a single fixed angle leaves the fan at small `s`; a sector
 * mid-angle is interior to every triangle of that sector at every `s`.
 */
const SAMPLE_SECTORS = [0.5, 7.5, 19.5, 31.5, 43.5, 55.5] as const;

function roleCharts(mesh: FormMesh): Map<string, RoleChart> | null {
	const byRole = new Map<string, RoleChart>();
	for (let triangle = 0; triangle < mesh.indices.length / 3; triangle += 1) {
		const chart = revolveTriangleChart(mesh, triangle);
		if ('kind' in chart) return null;
		if (degenerateChartTriangle(chart.intrinsic)) continue;
		const positions = chart.vertices.map(
			(vertex): Vec3 => [
				mesh.positions[vertex * 3]!,
				mesh.positions[vertex * 3 + 1]!,
				mesh.positions[vertex * 3 + 2]!,
			],
		) as unknown as [Vec3, Vec3, Vec3];
		const radii = chart.vertices.map((vertex) => mesh.revolve!.vertexRadius[vertex]!);
		const existing = byRole.get(chart.roleKey);
		const entry: ChartTriangle = {
			intrinsic: chart.intrinsic,
			positions,
			radii: radii as unknown as [number, number, number],
		};
		byRole.set(chart.roleKey, {
			triangles: [...(existing?.triangles ?? []), entry],
			length: chart.meridianInterval[1],
			poleStart: existing?.poleStart === true || chart.role.pole === 'start',
			poleEnd: existing?.poleEnd === true || chart.role.pole === 'end',
			bounds: extendBounds(existing?.bounds ?? null, positions),
		});
	}
	return byRole;
}

function extendBounds(bounds: WorldBounds | null, positions: readonly Vec3[]): WorldBounds {
	const min: [number, number, number] =
		bounds === null ? [Infinity, Infinity, Infinity] : [...bounds.min];
	const max: [number, number, number] =
		bounds === null ? [-Infinity, -Infinity, -Infinity] : [...bounds.max];
	for (const corner of positions)
		for (let axis = 0; axis < 3; axis += 1) {
			min[axis] = Math.min(min[axis], corner[axis]!);
			max[axis] = Math.max(max[axis], corner[axis]!);
		}
	return { min, max };
}

function unionBounds(boxes: readonly (WorldBounds | null)[]): WorldBounds | null {
	const present = boxes.filter((box): box is WorldBounds => box !== null);
	if (present.length === 0) return null;
	const min: [number, number, number] = [Infinity, Infinity, Infinity];
	const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
	for (const box of present)
		for (let axis = 0; axis < 3; axis += 1) {
			min[axis] = Math.min(min[axis], box.min[axis]!);
			max[axis] = Math.max(max[axis], box.max[axis]!);
		}
	return { min, max };
}

/** Chart-space weights, inside the triangle within a small tolerance. */
function weightsIn(
	point: Chart2,
	triangle: readonly [Chart2, Chart2, Chart2],
): [number, number, number] | null {
	const weights = chartBarycentric(point, triangle[0], triangle[1], triangle[2]);
	if (weights === null) return null;
	const tolerance = 1e-9;
	return weights.some((weight) => weight < -tolerance) ? null : weights;
}

type RolePoint = {
	readonly position: Vec3;
	readonly gss: number;
	readonly gst: number;
	readonly gtt: number;
	readonly radius: number;
};

/** Evaluate one role at `(s, θ)` from its own chart triangles. */
function rolePoint(role: RoleChart, s: number, angle: number): RolePoint | null {
	for (const triangle of role.triangles) {
		const low = Math.min(...triangle.intrinsic.map((corner) => corner[1]));
		const high = Math.max(...triangle.intrinsic.map((corner) => corner[1]));
		let candidate = angle - Math.floor(angle / REVOLVE_ANGLE_PERIOD) * REVOLVE_ANGLE_PERIOD;
		if (candidate < low - 1e-12) candidate += REVOLVE_ANGLE_PERIOD;
		if (candidate > high + 1e-12) candidate -= REVOLVE_ANGLE_PERIOD;
		const weights = weightsIn([s, candidate], triangle.intrinsic);
		if (weights === null) continue;
		const jacobian = chartJacobian(triangle.positions, triangle.intrinsic);
		if (jacobian === null) continue;
		const position: Vec3 = [
			weights[0] * triangle.positions[0][0] +
				weights[1] * triangle.positions[1][0] +
				weights[2] * triangle.positions[2][0],
			weights[0] * triangle.positions[0][1] +
				weights[1] * triangle.positions[1][1] +
				weights[2] * triangle.positions[2][1],
			weights[0] * triangle.positions[0][2] +
				weights[1] * triangle.positions[1][2] +
				weights[2] * triangle.positions[2][2],
		];
		const radius =
			weights[0] * triangle.radii[0] +
			weights[1] * triangle.radii[1] +
			weights[2] * triangle.radii[2];
		const dPda = jacobian.dPda;
		const dPdb = jacobian.dPdb;
		return {
			position,
			gss: dPda[0] * dPda[0] + dPda[1] * dPda[1] + dPda[2] * dPda[2],
			gst: dPda[0] * dPdb[0] + dPda[1] * dPdb[1] + dPda[2] * dPdb[2],
			gtt: dPdb[0] * dPdb[0] + dPdb[1] * dPdb[1] + dPdb[2] * dPdb[2],
			radius,
		};
	}
	return null;
}

/** The local meridian radius at `s`; radius varies linearly along a segment. */
function radiusAt(role: RoleChart, s: number): number {
	for (const triangle of role.triangles) {
		let lowCorner = 0;
		let highCorner = 0;
		for (let corner = 1; corner < 3; corner += 1) {
			if (triangle.intrinsic[corner]![0] < triangle.intrinsic[lowCorner]![0]) lowCorner = corner;
			if (triangle.intrinsic[corner]![0] > triangle.intrinsic[highCorner]![0]) highCorner = corner;
		}
		const low = triangle.intrinsic[lowCorner]![0];
		const high = triangle.intrinsic[highCorner]![0];
		if (!(high > low)) continue;
		if (s < low - 1e-12 || s > high + 1e-12) continue;
		const t = Math.min(1, Math.max(0, (s - low) / (high - low)));
		return (
			triangle.radii[lowCorner]! + t * (triangle.radii[highCorner]! - triangle.radii[lowCorner]!)
		);
	}
	return 0;
}

/** Angular steps per turn; both sides of one body use the pinned kernel count. */
function angularStepsOf(previous: FormMesh, next: FormMesh): number {
	return Math.min(previous.revolve?.angularSteps ?? 0, next.revolve?.angularSteps ?? 0) || 64;
}

function relativeDelta(left: number, right: number): number {
	const scale = Math.max(Math.abs(left), Math.abs(right), 1e-12);
	return Math.abs(left - right) / scale;
}

/** Correspondence between two accepted evaluations of one turned body. */
export function revolveSurfaceTransition(
	previous: RevolveEvaluation,
	next: RevolveEvaluation,
): RevolveTransition {
	const oldRoles = previous.mesh.revolve === undefined ? null : roleCharts(previous.mesh);
	const newRoles = next.mesh.revolve === undefined ? null : roleCharts(next.mesh);
	const usable = oldRoles !== null && newRoles !== null;
	const pieces: RevolveTransitionPiece[] = [];
	const mapped = new Set<string>();
	/** Per role: the meridian length both sides cover, which bounds the map. */
	const overlapByRole = new Map<string, number>();
	const keys = new Set<string>([...(oldRoles?.keys() ?? []), ...(newRoles?.keys() ?? [])]);
	const empty = (
		roleKey: string,
		before: RoleChart | undefined,
		after: RoleChart | undefined,
		values: Partial<RevolveTransitionPiece> & Pick<RevolveTransitionPiece, 'class' | 'reason'>,
	): RevolveTransitionPiece => ({
		roleKey,
		oldArea: (before?.length ?? 0) * REVOLVE_ANGLE_PERIOD,
		newArea: (after?.length ?? 0) * REVOLVE_ANGLE_PERIOD,
		overlapArea: 0,
		overlapMeridian: null,
		overlapAngle: 0,
		poleOverlap: false,
		bijective: false,
		mapEligible: false,
		inverseEligible: false,
		worstMetricError: Number.NaN,
		worstDisplacement: Number.NaN,
		physicallyUnchanged: false,
		oldBounds: before?.bounds ?? null,
		newBounds: after?.bounds ?? null,
		...values,
	});

	for (const roleKey of [...keys].sort()) {
		const before = oldRoles?.get(roleKey);
		const after = newRoles?.get(roleKey);
		if (!usable) {
			pieces.push(empty(roleKey, before, after, { class: 'ambiguous', reason: 'chart-refused' }));
			continue;
		}
		if (before === undefined || after === undefined) {
			pieces.push(
				empty(roleKey, before, after, {
					class: before === undefined ? 'birth' : 'death',
					reason: before === undefined ? 'new-key' : 'retired-key',
				}),
			);
			continue;
		}
		const overlapLength = Math.min(before.length, after.length);
		const overlap = overlapLength > 0 ? ([0, overlapLength] as const) : null;
		const oldArea = before.length * REVOLVE_ANGLE_PERIOD;
		const newArea = after.length * REVOLVE_ANGLE_PERIOD;
		const overlapArea = overlap === null ? 0 : overlapLength * REVOLVE_ANGLE_PERIOD;
		let worstMetricError = 0;
		let worstDisplacement = 0;
		let sampled = overlap !== null;
		const poleOverlap =
			overlap !== null && (before.poleStart || after.poleStart || before.poleEnd || after.poleEnd);
		if (overlap !== null) {
			for (const sector of SAMPLE_SECTORS) {
				const angle = (sector * REVOLVE_ANGLE_PERIOD) / angularStepsOf(previous.mesh, next.mesh);
				for (const fraction of SAMPLE_FRACTIONS) {
					const s = overlap[0] + (overlap[1] - overlap[0]) * fraction;
					const oldPoint = rolePoint(before, s, angle);
					const newPoint = rolePoint(after, s, angle);
					if (oldPoint === null || newPoint === null) {
						sampled = false;
						break;
					}
					worstMetricError = Math.max(
						worstMetricError,
						relativeDelta(oldPoint.gss, newPoint.gss),
						relativeDelta(oldPoint.gst, newPoint.gst),
						relativeDelta(oldPoint.gtt, newPoint.gtt),
					);
					let squared = 0;
					let scale = 1;
					for (let axis = 0; axis < 3; axis += 1) {
						const delta = newPoint.position[axis]! - oldPoint.position[axis]!;
						squared += delta * delta;
						scale = Math.max(
							scale,
							Math.abs(newPoint.position[axis]!),
							Math.abs(oldPoint.position[axis]!),
						);
					}
					worstDisplacement = Math.max(worstDisplacement, Math.sqrt(squared) / scale);
				}
				if (!sampled) break;
			}
		}
		const unchanged = sampled && overlap !== null && worstMetricError <= METRIC_TOLERANCE;
		const bijective = sampled && overlap !== null && overlapArea > 0;
		const physical = {
			class: (!bijective ? 'death' : unchanged ? 'isometry' : 'deformation') as TransitionClass,
			bijective,
			mapEligible: bijective,
			oldArea,
			newArea,
			overlapArea,
			worstDisplacement,
		};
		const piece: RevolveTransitionPiece = {
			roleKey,
			class: physical.class,
			oldArea,
			newArea,
			overlapArea,
			overlapMeridian: overlap,
			overlapAngle: overlap === null ? 0 : REVOLVE_ANGLE_PERIOD,
			poleOverlap,
			bijective,
			mapEligible: bijective,
			inverseEligible: bijective,
			reason:
				overlap === null
					? 'no-meridian-overlap'
					: !sampled
						? 'sample-refused'
						: unchanged
							? 'same-key-same-metric'
							: 'same-key-new-radius',
			worstMetricError,
			worstDisplacement,
			physicallyUnchanged: placementUnchanged(physical),
			oldBounds: before.bounds,
			newBounds: after.bounds,
		};
		pieces.push(piece);
		if (bijective) {
			mapped.add(roleKey);
			overlapByRole.set(roleKey, overlap?.[1] ?? 0);
		}
	}

	const touched = pieces.filter((piece) => !piece.physicallyUnchanged);
	const map =
		(target: Map<string, RoleChart> | null) =>
		(roleKey: string, intrinsic: Chart2): Chart2 | null => {
			if (!mapped.has(roleKey) || target === null) return null;
			const role = target.get(roleKey);
			if (role === undefined) return null;
			// A shrunken role has no correspondent past the shared meridian extent.
			const shared = overlapByRole.get(roleKey) ?? 0;
			if (!(intrinsic[0] >= -1e-12 && intrinsic[0] <= shared + 1e-12)) return null;
			// At a pole the angle has no direction: refuse rather than invent one.
			if (radiusAt(role, intrinsic[0]) <= REVOLVE_POLE_RADIUS_EPSILON) return null;
			const wrapped =
				intrinsic[1] - Math.floor(intrinsic[1] / REVOLVE_ANGLE_PERIOD) * REVOLVE_ANGLE_PERIOD;
			return [intrinsic[0], wrapped >= REVOLVE_ANGLE_PERIOD ? 0 : wrapped];
		};

	return {
		from: previous.contentId,
		to: next.contentId,
		pieces,
		touchedRoleKeys: touched.map((piece) => piece.roleKey),
		oldBounds: unionBounds(touched.map((piece) => piece.oldBounds)),
		newBounds: unionBounds(touched.map((piece) => piece.newBounds)),
		toOld: map(oldRoles),
		toNew: map(newRoles),
	};
}

/** Read one turned hit through the kernel chart; convenience for qualification. */
export function revolvePointAt(
	evaluation: RevolveEvaluation,
	roleKey: string,
	intrinsic: Chart2,
): { readonly triangle: number; readonly barycentric: readonly [number, number, number] } | null {
	const mesh = evaluation.mesh;
	for (let triangle = 0; triangle < mesh.indices.length / 3; triangle += 1) {
		const chart = revolveTriangleChart(mesh, triangle);
		if ('kind' in chart || chart.roleKey !== roleKey) continue;
		const weights = weightsIn(intrinsic, chart.intrinsic);
		if (weights === null) continue;
		const point = revolveSurfacePoint(mesh, triangle, weights);
		if ('kind' in point) continue;
		return { triangle, barycentric: weights };
	}
	return null;
}
