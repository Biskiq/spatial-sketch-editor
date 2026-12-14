/**
 * S1 · correspondence between two accepted evaluations of one extrusion.
 *
 * Roles join by stable key only (`cap:base`, `cap:top`, `side:<loop>:<key>`).
 * On a joined role the map is the identity in intrinsic coordinates, valid on
 * the intersection of the two covered domains:
 *
 * - a cap point survives where it lies inside **both** pierced outlines;
 * - a side point survives on its keyed segment up to the lower of the two
 *   authored extents (extension at a fixed base preserves height).
 *
 * Anything else is a birth (new only) or a death (old only); a refused chart,
 * a plane change, a reversed segment or a reversed winding is ambiguous and
 * carries no map. The class is an isometry only when the measured first
 * fundamental form of every overlapping triangle pair is unchanged; a scale
 * change or a moved control is a deformation. Whether the surface physically
 * moved is reported separately (`worstDisplacement`, `physicallyUnchanged`).
 */
import { polygonArea, ringContains, ringStrictlyContains, type Chart2 } from './chart-geometry';
import { placementUnchanged } from './chart-placement';
import { chartDomainDefect, chartOrientation, type ChartDomainDefect } from './chart-validity';
import {
	METRIC_TOLERANCE,
	measureRelation,
	type ChartTriangle,
	type WorldBounds,
} from './chart-transition';
import type { FormMesh } from './extrude';
import { revolveSurfaceTransition } from './revolve-transition';
import { formTriangleChart, frameScales, sideRun, type FormChartFrame } from './surface-chart';

export type FormEvaluation = {
	readonly mesh: FormMesh;
	readonly frame: FormChartFrame;
	/** The accepted content identity (e.g. `formMeshDigest` plus frame). */
	readonly contentId: string;
};

import type { TransitionClass } from './chart-transition';

export type { TransitionClass } from './chart-transition';

export type FormTransitionPiece = {
	readonly roleKey: string;
	readonly class: TransitionClass;
	/** Covered intrinsic area on each side and on their intersection. */
	readonly oldArea: number;
	readonly newArea: number;
	readonly overlapArea: number;
	/** True when the overlap map is a bijection (identity on the intersection). */
	readonly bijective: boolean;
	/** `toOld` and `toNew` answer on this piece; always equal to `bijective` here. */
	readonly mapEligible: boolean;
	readonly inverseEligible: boolean;
	readonly reason: string;
	/** Worst relative distance between corresponding evaluated points (NaN when undefined). */
	readonly worstDisplacement: number;
	/** Correspondence survives and the role neither moved nor changed coverage. */
	readonly physicallyUnchanged: boolean;
	/** Evaluated local bounds of the role's old and new covered pieces. */
	readonly oldBounds: WorldBounds | null;
	readonly newBounds: WorldBounds | null;
};

export type FormTransition = {
	readonly from: string;
	readonly to: string;
	readonly pieces: readonly FormTransitionPiece[];
	/** Roles that are not physically unchanged: moved, reshaped, born, retired or refused. */
	readonly touchedRoleKeys: readonly string[];
	/** Local bounds of the touched roles' old and new coverage; null when nothing is touched. */
	readonly oldBounds: WorldBounds | null;
	readonly newBounds: WorldBounds | null;
	/** New-to-old map on intrinsic coordinates, or null where none exists. */
	readonly toOld: (roleKey: string, intrinsic: Chart2) => Chart2 | null;
	/** Old-to-new map; non-null only on a bijective piece's overlap. */
	readonly toNew: (roleKey: string, intrinsic: Chart2) => Chart2 | null;
};

type RoleDomain = {
	readonly triangles: (readonly [Chart2, Chart2, Chart2])[];
	readonly area: number;
	readonly contains: (point: Chart2) => boolean;
	readonly reversed: boolean;
	readonly defect: ChartDomainDefect | null;
	readonly bounds: WorldBounds | null;
	readonly world: readonly (readonly (readonly number[])[])[];
	/** Common chart orientation sign; a flip across revisions is a reversed side. */
	readonly orientation: 1 | -1 | 0;
};

const BOUNDARY = 1e-9;

function roleDomains(evaluation: FormEvaluation): Map<string, RoleDomain> | null {
	const { mesh, frame } = evaluation;
	const byRole = new Map<string, (readonly [Chart2, Chart2, Chart2])[]>();
	const worldByRole = new Map<string, number[][][]>();
	for (let triangle = 0; triangle < mesh.indices.length / 3; triangle += 1) {
		const chart = formTriangleChart(mesh, frame, triangle);
		if ('kind' in chart) return null;
		const list = byRole.get(chart.roleKey) ?? [];
		list.push(chart.intrinsic);
		byRole.set(chart.roleKey, list);
		const world = worldByRole.get(chart.roleKey) ?? [];
		world.push(
			chart.vertices.map((vertex) => [
				mesh.positions[vertex * 3]!,
				mesh.positions[vertex * 3 + 1]!,
				mesh.positions[vertex * 3 + 2]!,
			]),
		);
		worldByRole.set(chart.roleKey, world);
	}
	const rings = capRings(mesh, frame);
	const domains = new Map<string, RoleDomain>();
	for (const [roleKey, triangles] of byRole) {
		let area = 0;
		for (const triangle of triangles) area += Math.abs(polygonArea(triangle));
		const world = worldByRole.get(roleKey)!;
		const checked = {
			defect: chartDomainDefect(triangles, world),
			bounds: boundsOf(world),
			world,
			orientation: chartOrientation(triangles),
		};
		if (roleKey.startsWith('cap:')) {
			domains.set(roleKey, {
				...checked,
				triangles,
				area,
				reversed: false,
				contains: (point) =>
					ringContains(rings[0]!, point, BOUNDARY) &&
					rings.slice(1).every((hole) => !ringStrictlyContains(hole, point, BOUNDARY)),
			});
			continue;
		}
		const segment = sideSegment(mesh, roleKey);
		domains.set(roleKey, {
			...checked,
			triangles,
			area,
			reversed: segment.reversed,
			contains: ([s, h]) =>
				s >= segment.interval[0] - BOUNDARY &&
				s <= segment.interval[1] + BOUNDARY &&
				h >= -BOUNDARY &&
				h <= frame.extent + BOUNDARY,
		});
	}
	return domains;
}

function boundsOf(world: readonly (readonly (readonly number[])[])[]): WorldBounds | null {
	if (world.length === 0) return null;
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (const triangle of world)
		for (const corner of triangle)
			for (let axis = 0; axis < 3; axis += 1) {
				min[axis] = Math.min(min[axis]!, corner[axis]!);
				max[axis] = Math.max(max[axis]!, corner[axis]!);
			}
	return { min: [min[0]!, min[1]!, min[2]!], max: [max[0]!, max[1]!, max[2]!] };
}

/** Authored cap rings: the outer ring, then each hole, read through the inverse scale. */
function capRings(mesh: FormMesh, frame: FormChartFrame): Chart2[][] {
	const scales = frameScales(frame);
	return mesh.loops.map((loop) => {
		const ring: Chart2[] = [];
		for (let point = 0; point < loop.pointCount; point += 1) {
			const vertex = loop.pointStart + point;
			ring.push([
				mesh.positions[vertex * 3]! / scales.u,
				mesh.positions[vertex * 3 + scales.vIndex]! / scales.v,
			]);
		}
		return ring;
	});
}

/** The evaluated edges of one keyed side segment, in run order. */
function sideSegment(
	mesh: FormMesh,
	roleKey: string,
): { interval: [number, number]; reversed: boolean } {
	let low = Infinity;
	let high = -Infinity;
	let reversed = false;
	const runs = mesh.loops.reduce((total, loop) => total + loop.pointCount, 0);
	for (let run = 0; run < runs; run += 1) {
		const located = sideRun(mesh, run)!;
		const loop = mesh.loops[located.loop]!;
		if (`side:${loop.key}:${mesh.segmentKeys[located.start]}` !== roleKey) continue;
		const s0 = mesh.segmentParams[located.start * 2]!;
		const s1 = mesh.segmentParams[located.start * 2 + 1]!;
		if (s1 < s0) reversed = true;
		low = Math.min(low, s0, s1);
		high = Math.max(high, s0, s1);
	}
	return { interval: [low, high], reversed };
}

/** Correspondence between two accepted evaluations of the same Form source. */
export function formSurfaceTransition(
	previous: FormEvaluation,
	next: FormEvaluation,
): FormTransition {
	// A turned body reads its keyed meridian roles through the S2 reader. A
	// generator-kind change has no shared chart family and is fully ambiguous.
	if (previous.mesh.revolve !== undefined || next.mesh.revolve !== undefined) {
		return revolveSurfaceTransition(previous, next);
	}
	const oldDomains = roleDomains(previous);
	const newDomains = roleDomains(next);
	const planeChanged = previous.frame.plane !== next.frame.plane;
	const pieces: FormTransitionPiece[] = [];
	const push = (
		piece: Omit<
			FormTransitionPiece,
			| 'mapEligible'
			| 'inverseEligible'
			| 'oldBounds'
			| 'newBounds'
			| 'worstDisplacement'
			| 'physicallyUnchanged'
		> & { worstDisplacement?: number },
		before: RoleDomain | undefined,
		after: RoleDomain | undefined,
	) => {
		const full = {
			...piece,
			worstDisplacement: piece.worstDisplacement ?? 0,
			mapEligible: piece.bijective,
			inverseEligible: piece.bijective,
			oldBounds: before?.bounds ?? null,
			newBounds: after?.bounds ?? null,
		};
		pieces.push({ ...full, physicallyUnchanged: placementUnchanged(full) });
	};
	const mapped = new Map<string, { bijective: boolean }>();
	const keys = new Set<string>([...(oldDomains?.keys() ?? []), ...(newDomains?.keys() ?? [])]);
	for (const roleKey of [...keys].sort()) {
		const before = oldDomains?.get(roleKey);
		const after = newDomains?.get(roleKey);
		if (oldDomains === null || newDomains === null || planeChanged) {
			push(
				{
					roleKey,
					class: 'ambiguous',
					oldArea: before?.area ?? 0,
					newArea: after?.area ?? 0,
					overlapArea: 0,
					bijective: false,
					reason: planeChanged ? 'plane-changed' : 'chart-refused',
				},
				before,
				after,
			);
			continue;
		}
		if (before === undefined || after === undefined) {
			push(
				{
					roleKey,
					class: before === undefined ? 'birth' : 'death',
					oldArea: before?.area ?? 0,
					newArea: after?.area ?? 0,
					overlapArea: 0,
					bijective: false,
					reason: before === undefined ? 'new-key' : 'retired-key',
				},
				before,
				after,
			);
			continue;
		}
		const refusal =
			before.reversed !== after.reversed
				? 'segment-reversed'
				: after.defect !== null
					? `successor-${after.defect}`
					: before.defect !== null
						? `predecessor-${before.defect}`
						: before.orientation !== 0 &&
								after.orientation !== 0 &&
								before.orientation !== after.orientation
							? 'reversed-orientation'
							: null;
		if (refusal !== null) {
			push(
				{
					roleKey,
					class: 'ambiguous',
					oldArea: before.area,
					newArea: after.area,
					overlapArea: 0,
					bijective: false,
					reason: refusal,
				},
				before,
				after,
			);
			continue;
		}
		const asDomain = (domain: RoleDomain) => ({
			roleKey,
			chart: domain.triangles as readonly ChartTriangle[],
			world: domain.world as unknown as readonly [number[], number[], number[]][],
		});
		const measured = measureRelation(asDomain(after), asDomain(before), [0, 0]);
		const overlap = measured.area;
		const unchanged = measured.worst <= METRIC_TOLERANCE;
		push(
			{
				roleKey,
				class: !(overlap > 0)
					? 'death'
					: measured.nonfinite
						? 'ambiguous'
						: unchanged
							? 'isometry'
							: 'deformation',
				oldArea: before.area,
				newArea: after.area,
				overlapArea: overlap,
				bijective: overlap > 0 && !measured.nonfinite,
				reason: measured.nonfinite
					? 'nonfinite-metric'
					: unchanged
						? 'same-key-same-metric'
						: 'same-key-new-metric',
				worstDisplacement: measured.displacement,
			},
			before,
			after,
		);
		if (overlap > 0) mapped.set(roleKey, { bijective: true });
	}
	const touchedPieces = pieces.filter((piece) => !piece.physicallyUnchanged);
	const touched = touchedPieces.map((piece) => piece.roleKey);
	const union = (boxes: readonly (WorldBounds | null)[]) =>
		boundsOf(
			boxes.filter((box): box is WorldBounds => box !== null).map((box) => [box.min, box.max]),
		);
	const map =
		(from: Map<string, RoleDomain> | null, to: Map<string, RoleDomain> | null) =>
		(roleKey: string, intrinsic: Chart2): Chart2 | null => {
			if (!mapped.has(roleKey) || from === null || to === null) return null;
			const source = from.get(roleKey);
			const target = to.get(roleKey);
			if (source === undefined || target === undefined) return null;
			if (!source.contains(intrinsic) || !target.contains(intrinsic)) return null;
			return [intrinsic[0], intrinsic[1]];
		};
	return {
		from: previous.contentId,
		to: next.contentId,
		pieces,
		touchedRoleKeys: touched,
		oldBounds: union(touchedPieces.map((piece) => piece.oldBounds)),
		newBounds: union(touchedPieces.map((piece) => piece.newBounds)),
		toOld: map(newDomains, oldDomains),
		toNew: map(oldDomains, newDomains),
	};
}
