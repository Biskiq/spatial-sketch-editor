/**
 * X1 · surviving marks and their actual reprojection error.
 *
 * A mark survives when S1 says its intrinsic coordinate survives. The mark
 * engine never re-identifies a mark by its position: it asks the accepted
 * `ChartTransition.toNew` for the same role and intrinsic point.
 *
 * The measurement below is the qualification's one numerical reference. It
 * evaluates the *drawn* mark's world point in the next revision through the same
 * `chartDomainPoint` the layout used, projects both the previous and the next
 * point through a real pinhole camera, and reports the pixel residual. It also
 * counts marks whose intrinsic point lies outside the new chart: those are not
 * drawn, which is the "no old pigment on a cut reveal" check.
 */
import {
	chartDomainPoint,
	locateChartTriangle,
	type Chart2,
	type ChartDomain,
} from '@portfolio/geometry-core';
import { pixelDistance, projectStylePoint, type StyleCamera, type StyleVec3 } from './projection';
import type { StyleMark } from './marks';

type TransitionLike = {
	readonly toNew: (
		roleKey: string,
		point: Chart2,
	) => { readonly roleKey: string; readonly point: Chart2 } | null;
};

export type SurvivedMark = {
	readonly mark: StyleMark;
	readonly nextRoleKey: string;
	readonly nextIntrinsic: readonly [number, number];
};

export type StyleSurvival = {
	readonly survived: readonly SurvivedMark[];
	readonly refused: number;
	readonly died: number;
};

/** Map every previous mark through S1; never infer identity from position. */
export function surviveStyleMarks(
	marks: readonly StyleMark[],
	transition: TransitionLike,
): StyleSurvival {
	const survived: SurvivedMark[] = [];
	let refused = 0;
	for (const mark of marks) {
		const mapped = transition.toNew(mark.roleKey, mark.intrinsic as Chart2);
		if (mapped === null) {
			refused += 1;
			continue;
		}
		survived.push({
			mark,
			nextRoleKey: mapped.roleKey,
			nextIntrinsic: [mapped.point[0], mapped.point[1]],
		});
	}
	return { survived, refused, died: refused };
}

/** Resolve an intrinsic point on the current chart to its world point. */
export function worldOnDomain(
	domains: readonly ChartDomain[],
	roleKey: string,
	point: Chart2,
): StyleVec3 | null {
	const domain = domains.find((candidate) => candidate.roleKey === roleKey);
	if (domain === undefined) return null;
	const triangle = locateChartTriangle(domain.chart, point);
	if (triangle < 0) return null;
	const chart = domain.chart[triangle]!;
	const weights = weightsOf(point, chart[0], chart[1], chart[2]);
	if (weights === null) return null;
	const evaluated = chartDomainPoint(domain, triangle, weights);
	return evaluated === null ? null : (evaluated.position as unknown as StyleVec3);
}

function weightsOf(
	point: Chart2,
	a: Chart2,
	b: Chart2,
	c: Chart2,
): readonly [number, number, number] | null {
	const v0x = b[0] - a[0];
	const v0y = b[1] - a[1];
	const v1x = c[0] - a[0];
	const v1y = c[1] - a[1];
	const det = v0x * v1y - v1x * v0y;
	if (!(Math.abs(det) > 1e-300)) return null;
	const dx = point[0] - a[0];
	const dy = point[1] - a[1];
	const wb = (dx * v1y - v1x * dy) / det;
	const wc = (v0x * dy - dx * v0y) / det;
	return [1 - wb - wc, wb, wc];
}

export type PoseResidual = {
	readonly eye: StyleVec3;
	readonly marks: number;
	readonly worstPx: number;
	readonly meanPx: number;
	readonly worstIntrinsicMeters: number;
};

export type SurvivalMeasurement = {
	readonly poses: readonly PoseResidual[];
	readonly worstPx: number;
	/** Marks whose S1 mapping has no covered point in the new chart. */
	readonly unmapped: number;
	readonly survived: number;
	readonly refused: number;
};

/**
 * Measure surviving marks at several poses; a fixed viewport makes every value
 * directly comparable with the approved one-pixel criterion.
 */
export function measureStyleSurvival(input: {
	readonly survival: StyleSurvival;
	readonly nextDomains: readonly ChartDomain[];
	readonly cameras: readonly StyleCamera[];
}): SurvivalMeasurement {
	const poses: PoseResidual[] = [];
	let unmapped = 0;
	let worstPx = 0;
	for (const camera of input.cameras) {
		let count = 0;
		let sum = 0;
		let poseWorst = 0;
		let worstIntrinsic = 0;
		for (const survived of input.survival.survived) {
			const nextWorld = worldOnDomain(
				input.nextDomains,
				survived.nextRoleKey,
				survived.nextIntrinsic as Chart2,
			);
			if (nextWorld === null) {
				unmapped += 1;
				continue;
			}
			const residual = pixelDistance(
				projectStylePoint(camera, survived.mark.position),
				projectStylePoint(camera, nextWorld),
			);
			const intrinsic = Math.hypot(
				survived.nextIntrinsic[0] - survived.mark.intrinsic[0],
				survived.nextIntrinsic[1] - survived.mark.intrinsic[1],
			);
			worstIntrinsic = Math.max(worstIntrinsic, intrinsic);
			if (residual === null) continue;
			count += 1;
			sum += residual;
			poseWorst = Math.max(poseWorst, residual);
			worstPx = Math.max(worstPx, residual);
		}
		poses.push({
			eye: camera.eye,
			marks: count,
			worstPx: poseWorst,
			meanPx: count === 0 ? 0 : sum / count,
			worstIntrinsicMeters: worstIntrinsic,
		});
	}
	return {
		poses,
		worstPx,
		unmapped,
		survived: input.survival.survived.length,
		refused: input.survival.refused,
	};
}
