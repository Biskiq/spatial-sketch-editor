/**
 * S1 · trace participants: one occurrence per rendered geometry, built from
 * the geometry's own index, draw range and material groups, and answered by
 * the geometry's surface owner.
 *
 * `traceParticipant` derives the active ranges, builds the owned primitive,
 * builds the qualified BV1 indirect tree on it and reads the slot order once.
 * The rendered geometry is never modified. `formSurfaceAnswer` adapts the
 * native Form chart; Layout and imported answers live with their owners.
 */
import { BufferAttribute, BufferGeometry } from 'three';
import {
	FORM_SURFACE_CHART_VERSION,
	REVOLVE_SURFACE_CHART_VERSION,
	formSurfacePoint,
	type FormChartFrame,
	type FormMesh,
} from '@portfolio/geometry-core';
import { buildOpticalMeshBVH, opticalBvhSlotOrder } from '$lib/render/bvh-adapter';
import {
	prepareTraceOccurrence,
	type SurfaceAnswer,
	type SurfaceEvaluator,
	type TraceOccurrence,
	type TraceOccurrenceRefusal,
} from './trace-correspondence';
import {
	activeTraceRanges,
	ownedTracePrimitive,
	type Matrix4Elements,
	type TracePrimitiveRefusal,
} from './trace-primitive';

export const FORM_EVALUATOR = FORM_SURFACE_CHART_VERSION;
/**
 * The evaluator that produced a mesh: the S2 turned chart for a revolve, the S1
 * extrusion chart otherwise. One answer shape covers both.
 */
export const FORM_REVOLVE_EVALUATOR = REVOLVE_SURFACE_CHART_VERSION;

export function formEvaluatorOf(mesh: FormMesh): string {
	return mesh.revolve === undefined ? FORM_EVALUATOR : FORM_REVOLVE_EVALUATOR;
}

export type TraceParticipant = {
	readonly occurrence: TraceOccurrence;
	/** The tree over the owned primitive; `raycastFirst` face indices are owned triangles. */
	readonly bvh: ReturnType<typeof buildOpticalMeshBVH>;
	readonly traced: BufferGeometry;
};

/** Build one occurrence of a rendered geometry under the LF6 draw policy. */
export function traceParticipant(input: {
	readonly instancePath: string;
	readonly meshRevision: string;
	readonly evaluator: string;
	readonly geometry: BufferGeometry;
	/** True when the mesh carries a material array, so its groups are drawn. */
	readonly multiMaterial: boolean;
	readonly matrixWorld: Matrix4Elements;
	readonly evaluate: SurfaceEvaluator;
	readonly targetLeafSize?: number;
}): TraceParticipant | TracePrimitiveRefusal | TraceOccurrenceRefusal {
	const { geometry } = input;
	const index = geometry.getIndex();
	const position = geometry.getAttribute('position');
	const ranges = activeTraceRanges({
		indexCount: index ? index.count : position.count,
		drawRange: geometry.drawRange,
		groups: input.multiMaterial ? geometry.groups : null,
	});
	if ('kind' in ranges) return ranges;
	const primitive = ownedTracePrimitive(index ? index.array : null, ranges);
	const traced = new BufferGeometry();
	traced.setAttribute('position', position);
	traced.setIndex(new BufferAttribute(primitive.indices, 1));
	const bvh = buildOpticalMeshBVH(traced, { targetLeafSize: input.targetLeafSize ?? 1 });
	const occurrence = prepareTraceOccurrence({
		instancePath: input.instancePath,
		meshRevision: input.meshRevision,
		evaluator: input.evaluator,
		primitive,
		slotOrder: opticalBvhSlotOrder(bvh, primitive.triangleCount),
		matrixWorld: input.matrixWorld,
		evaluate: input.evaluate,
	});
	if ('kind' in occurrence) return occurrence;
	return { occurrence, bvh, traced };
}

/** The native Form chart as a shared surface answer. */
export function formSurfaceAnswer(mesh: FormMesh, frame: FormChartFrame): SurfaceEvaluator {
	return (triangle, barycentric): SurfaceAnswer => {
		const point = formSurfacePoint(mesh, frame, triangle, barycentric);
		if ('kind' in point) return { kind: 'refused', owner: 'form', code: point.code };
		const { role } = point;
		return {
			kind: 'persistent',
			owner: 'form',
			roleKey: point.roleKey,
			chartKind: point.chart,
			orientedSide:
				role.kind === 'cap'
					? role.cap
					: role.kind === 'side'
						? role.loopKind === 'outer'
							? 'outward'
							: 'hole'
						: // A turned role presents the outward stock surface; its pole
							// end is reported through the construction hints, not the side.
							'outward',
			intrinsic: point.intrinsic,
			position: point.position,
			normal: point.normal,
			dPda: point.dPda,
			dPdb: point.dPdb,
			chartParity: point.parity,
			hints: point.hints,
		};
	};
}
