/**
 * S1 · independent evidence for the chart reader (dev/test only).
 *
 * The transition is never its own witness. These measures read the rendered
 * mesh and the real optical tree instead: every rendered vertex is rebuilt
 * from its owner's chart, and a mapped sample is checked by casting a ray at
 * the previous revision's rendered mesh, resolving the hit through the BV1
 * side table and comparing role, phase (chart coordinate), position and frame
 * with what the transition claimed.
 */
import { DoubleSide, Matrix4, MeshBasicMaterial, Ray, Triangle, Vector3 } from 'three';
import type { Chart2 } from '@portfolio/geometry-core';
import type { LayoutWallChart } from '$lib/render/correspondence/layout-correspondence';
import { LAYOUT_WALL_EVALUATOR, layoutWallAnswer } from '$lib/render/correspondence/layout-surface-answers';
import { resolveTraceHit, type SurfaceAnswer } from '$lib/render/correspondence/trace-correspondence';
import { traceParticipant, type TraceParticipant } from '$lib/render/correspondence/trace-participants';
import { toWallBufferGeometry } from '$lib/render/wall-geometry-adapter';

type Vec3 = readonly [number, number, number];
const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export type MeshReconstruction = {
	readonly triangles: number;
	readonly persistent: number;
	readonly revisionLocal: number;
	readonly refused: number;
	/** Worst distance between a rendered (Float32) vertex and its owner's chart evaluation. */
	readonly worstVertexError: number;
};

/** Rebuild every rendered corner from its owner's answer at a one-hot barycentric. */
export function reconstructMesh(
	triangles: number,
	rendered: (triangle: number, corner: number) => Vec3,
	answer: (triangle: number, barycentric: readonly [number, number, number]) => SurfaceAnswer,
): MeshReconstruction {
	const counts = { persistent: 0, 'revision-local': 0, refused: 0 };
	let worst = 0;
	for (let triangle = 0; triangle < triangles; triangle += 1) {
		const kinds = new Set<string>();
		for (let corner = 0; corner < 3; corner += 1) {
			const weights: [number, number, number] = [0, 0, 0];
			weights[corner] = 1;
			const result = answer(triangle, weights);
			kinds.add(result.kind);
			if (result.kind !== 'refused') worst = Math.max(worst, distance(result.position, rendered(triangle, corner)));
		}
		counts[kinds.size === 1 ? ([...kinds][0] as keyof typeof counts) : 'refused'] += 1;
	}
	return {
		triangles,
		persistent: counts.persistent,
		revisionLocal: counts['revision-local'],
		refused: counts.refused,
		worstVertexError: worst,
	};
}

export type RayWitness = {
	readonly checked: number;
	/** The ray reached another role, a revision-local face or nothing. */
	readonly mismatched: number;
	/** Worst chart-coordinate (phase) difference between the claimed and witnessed old point. */
	readonly worstPhase: number;
	readonly worstPosition: number;
	readonly worstNormal: number;
	readonly worstDerivative: number;
};

/** The previous revision's rendered Wall as a real traced participant. */
export function wallWitness(chart: LayoutWallChart): TraceParticipant {
	const rendered = toWallBufferGeometry(chart.mesh, () => ({ material: new MeshBasicMaterial() }));
	const built = traceParticipant({
		instancePath: `/study/${chart.wallId}`,
		meshRevision: 'previous',
		evaluator: LAYOUT_WALL_EVALUATOR,
		geometry: rendered.geometry,
		multiMaterial: true,
		matrixWorld: new Matrix4().elements,
		evaluate: (triangle, weights) => layoutWallAnswer(chart, triangle, weights),
	});
	if ('kind' in built) throw new Error(built.code);
	return built;
}

export type ClaimedPoint = {
	readonly oldRole: string;
	readonly oldPoint: Chart2;
	readonly position: Vec3;
	readonly normal: Vec3;
	readonly dPda: Vec3;
	readonly dPdb: Vec3;
};

export function rayWitness(witness: TraceParticipant, claims: readonly ClaimedPoint[]): RayWitness {
	const position = witness.traced.getAttribute('position');
	const index = witness.traced.getIndex()!;
	const slotOf = new Uint32Array(witness.occurrence.primitive.triangleCount);
	witness.occurrence.slotOrder.forEach((owned, slot) => {
		slotOf[owned] = slot;
	});
	const result = { checked: 0, mismatched: 0, worstPhase: 0, worstPosition: 0, worstNormal: 0, worstDerivative: 0 };
	for (const claim of claims) {
		result.checked += 1;
		const normal = new Vector3(...claim.normal);
		const origin = new Vector3(...claim.position).addScaledVector(normal, 1e-3);
		const hit = witness.bvh.raycastFirst(new Ray(origin, normal.clone().negate()), DoubleSide);
		if (hit === null) {
			result.mismatched += 1;
			continue;
		}
		const owned = hit.faceIndex!;
		const corners = [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(position, index.getX(owned * 3 + k)));
		const w = new Triangle(corners[0], corners[1], corners[2]).getBarycoord(hit.point, new Vector3())!;
		const record = resolveTraceHit([witness.occurrence], { objectIndex: 0, slot: slotOf[owned]!, barycentric: [w.x, w.y, w.z] });
		if (!('answer' in record) || record.answer.kind !== 'persistent' || record.answer.roleKey !== claim.oldRole) {
			result.mismatched += 1;
			continue;
		}
		const answer = record.answer;
		result.worstPhase = Math.max(
			result.worstPhase,
			Math.hypot(answer.intrinsic[0] - claim.oldPoint[0], answer.intrinsic[1] - claim.oldPoint[1]),
		);
		result.worstPosition = Math.max(result.worstPosition, distance(record.worldPosition!, claim.position));
		result.worstNormal = Math.max(result.worstNormal, distance(record.worldNormal!, claim.normal));
		result.worstDerivative = Math.max(
			result.worstDerivative,
			distance(record.worldDPda!, claim.dPda),
			distance(record.worldDPdb!, claim.dPdb),
		);
	}
	return result;
}
