/**
 * ML10 — direct manipulation of one authored opening.
 *
 * A selected void publishes four corner knobs, a turn mark and a body press. On
 * release each voidGesture becomes **one** retained `planMoveVoid`,
 * `planSetVoidSize` or `planRotateVoid` candidate through the ordinary
 * captured-intent acceptance; pointer moves only re-evaluate proposal math, so
 * no document is planned and no history entry exists before release. Escape
 * cancels with no write.
 *
 * The span is deliberately Card-only (§6.14): handles move, resize and turn the
 * contour in Plan, never its vertical reach.
 */
import { normalizeVoidRotation, type LayoutVec2 } from '@portfolio/layout-core/geometry';
import type { LayoutVoid } from '@portfolio/layout-core/wall';
import { type LayoutManipulationPorts } from './manipulation-support';
import {
	type StageAdapterContext,
	type StageCandidatePreview,
	type StageHandleDescriptor,
	type StageKeyboardIntent,
	type StagePointerIntent,
	type GestureAcquisition,
} from '$lib/authoring/stage/stage-adapter-host';
import { isStageDrag } from '$lib/authoring/stage/stage-adapter-host';
import { pointerWorkingPlanePoint } from './stage-pointer';
import { previewCoordinates } from './manipulation-support';
import { candidatePreviewOf } from './candidate-preview';
import { selectedVoid } from './layout-subjects';
import {
	LAYOUT_VOID_MOVE_KIND,
	LAYOUT_VOID_ROTATE_KIND,
	LAYOUT_VOID_SIZE_KIND,
	voidEditIntent,
} from './void-planners';

const BODY_MARK = 'layout-void-move-mark';
const TURN_MARK = 'layout-void-turn-mark';
const CORNER_PREFIX = 'layout-void-corner:';
const MIN_SIDE_METERS = 0.05;

type MoveGesture = {
	readonly mode: 'move';
	readonly voidId: string;
	readonly levelId: string;
	readonly evaluationId: string;
	readonly pressPoint: LayoutVec2;
	readonly pressCss: readonly [number, number];
	readonly lease: Extract<GestureAcquisition, { kind: 'granted' }>;
	readonly baseline: LayoutVoid;
	readonly elevation: number;
	delta: LayoutVec2;
	refusal: string | null;
};
type ResizeGesture = {
	readonly mode: 'resize';
	readonly voidId: string;
	readonly levelId: string;
	readonly evaluationId: string;
	readonly pressCss: readonly [number, number];
	readonly lease: Extract<GestureAcquisition, { kind: 'granted' }>;
	readonly baseline: LayoutVoid;
	readonly elevation: number;
	readonly corner: number;
	readonly opposite: LayoutVec2;
	readonly axisU: LayoutVec2;
	readonly axisV: LayoutVec2;
	width: number;
	depth: number;
	center: LayoutVec2;
	refusal: string | null;
};
type RotateGesture = {
	readonly mode: 'rotate';
	readonly voidId: string;
	readonly levelId: string;
	readonly evaluationId: string;
	readonly pressCss: readonly [number, number];
	readonly lease: Extract<GestureAcquisition, { kind: 'granted' }>;
	readonly baseline: LayoutVoid;
	readonly elevation: number;
	readonly pivot: LayoutVec2;
	readonly pressAngle: number;
	rotation: number;
	refusal: string | null;
};
type VoidGesture = MoveGesture | ResizeGesture | RotateGesture;

function ringOf(contour: LayoutVoid['contour']): LayoutVec2[] {
	const { center, width, depth, rotation } = contour;
	const at = (u: number, v: number): LayoutVec2 => [
		center[0] + u * Math.cos(rotation) + v * Math.sin(rotation),
		center[1] - u * Math.sin(rotation) + v * Math.cos(rotation),
	];
	return [
		at(-width / 2, -depth / 2),
		at(width / 2, -depth / 2),
		at(width / 2, depth / 2),
		at(-width / 2, depth / 2),
	];
}

function liveRing(voidGesture: VoidGesture): LayoutVec2[] {
	if (voidGesture.mode === 'move')
		return ringOf(voidGesture.baseline.contour).map(
			([x, z]) => [x + voidGesture.delta[0], z + voidGesture.delta[1]] as LayoutVec2,
		);
	if (voidGesture.mode === 'resize')
		return ringOf({
			...voidGesture.baseline.contour,
			center: voidGesture.center,
			width: voidGesture.width,
			depth: voidGesture.depth,
		});
	return ringOf({ ...voidGesture.baseline.contour, rotation: voidGesture.rotation });
}

function voidMarks(
	selected: {
		readonly voidRecord: LayoutVoid;
		readonly ring: LayoutVec2[];
		readonly elevation: number;
	},
	live: VoidGesture | null,
): StageHandleDescriptor[] {
	const { voidRecord, elevation } = selected;
	const points =
		live?.mode === 'move'
			? liveRing(live)
			: live?.mode === 'resize'
				? liveRing(live)
				: selected.ring;
	const marks: StageHandleDescriptor[] = points.map((point, index) => ({
		id: `${CORNER_PREFIX}${index}`,
		kind: 'point',
		role: 'edit',
		anchor: [point[0], elevation, point[1]],
		axis: [1, 0, 0],
		draw: { pointRadius: live?.mode === 'resize' && live.corner === index ? 6.8 : 4.6 },
		label: `Opening corner ${index + 1}`,
		fact: 'corner',
		verb: 'Resize opening',
		planner: LAYOUT_VOID_SIZE_KIND,
		value:
			live?.mode === 'resize'
				? `${live.width.toFixed(2)} × ${live.depth.toFixed(2)} m`
				: `${voidRecord.contour.width.toFixed(2)} × ${voidRecord.contour.depth.toFixed(2)} m`,
		refusal: live?.mode === 'resize' ? live.refusal : null,
	}));
	const center = voidRecord.contour.center;
	const radius = Math.max(voidRecord.contour.width, voidRecord.contour.depth) / 2;
	const cos = Math.cos(voidRecord.contour.rotation);
	const sin = Math.sin(voidRecord.contour.rotation);
	marks.push({
		id: BODY_MARK,
		kind: 'track',
		role: 'edit',
		anchor: [center[0], elevation, center[1]],
		axis: [1, 0, 0],
		extent: 0,
		bothWays: true,
		draw: { hidden: true },
		label: 'Opening position',
		fact: 'position',
		verb: 'Move opening',
		planner: LAYOUT_VOID_MOVE_KIND,
		value:
			live?.mode === 'move'
				? `Δx ${live.delta[0].toFixed(2)} · Δz ${live.delta[1].toFixed(2)} m`
				: 'Move',
		refusal: live?.mode === 'move' ? live.refusal : null,
	});
	marks.push({
		id: TURN_MARK,
		kind: 'point',
		role: 'edit',
		anchor: [center[0] + (radius + 0.5) * cos, elevation, center[1] - (radius + 0.5) * sin],
		axis: [1, 0, 0],
		draw: { cross: true },
		label: 'Opening rotation',
		fact: 'rotation',
		verb: 'Turn opening',
		planner: LAYOUT_VOID_ROTATE_KIND,
		value:
			live?.mode === 'rotate'
				? `${((live.rotation * 180) / Math.PI).toFixed(1)}°`
				: `${((voidRecord.contour.rotation * 180) / Math.PI).toFixed(1)}°`,
		refusal: live?.mode === 'rotate' ? live.refusal : null,
	});
	return marks;
}

function gesturePreviews(
	voidGesture: VoidGesture | null,
	workingY: number,
): readonly StageCandidatePreview[] | null {
	if (voidGesture === null) return null;
	const ring = liveRing(voidGesture);
	const elevation = voidGesture.elevation || workingY;
	const { world } = previewCoordinates(elevation);
	return [
		candidatePreviewOf({
			id: 'layout-void-voidGesture-candidate',
			role: 'subject',
			geometry: {
				polygons: [ring.map((point) => world(point, elevation))],
				segments: ring.map((point, index) => [
					world(point, elevation),
					world(ring[(index + 1) % ring.length]!, elevation),
				]),
			},
			labels: [{ world: world(ring[0]!, elevation), text: 'Cut opening' }],
		}),
	];
}

async function commitVoidGesture(
	services: LayoutManipulationPorts['services'],
	ports: LayoutManipulationPorts,
	voidGesture: VoidGesture,
): Promise<void> {
	const snapshot = services.stage.snapshot();
	const kind =
		voidGesture.mode === 'move'
			? LAYOUT_VOID_MOVE_KIND
			: voidGesture.mode === 'resize'
				? LAYOUT_VOID_SIZE_KIND
				: LAYOUT_VOID_ROTATE_KIND;
	const payload =
		voidGesture.mode === 'move'
			? { deltaX: voidGesture.delta[0], deltaZ: voidGesture.delta[1] }
			: voidGesture.mode === 'resize'
				? { width: voidGesture.width, depth: voidGesture.depth }
				: { rotation: voidGesture.rotation };
	const outcome = await services.authoring.accept(
		voidEditIntent({
			kind,
			voidId: voidGesture.voidId,
			levelId: voidGesture.levelId,
			payload,
			operationId: globalThis.crypto.randomUUID(),
			projectId: snapshot.acceptedRevision.projectId,
			revisionId: services.authoring.acceptedRevision().revisionId,
			contentRevision: snapshot.domain.unitRevisions.layout,
		}),
	);
	if (outcome.kind === 'refused') {
		ports.publishRefusal(outcome.message);
		return;
	}
	ports.publishRefusal(null);
	services.stage.notifySurfaceChange();
}

export function createVoidGestureSession(ports: LayoutManipulationPorts) {
	const { services } = ports;
	let voidGesture: VoidGesture | null = null;
	let dragging = false;

	function acquire(
		owner: string,
		intent: StagePointerIntent,
	): Extract<GestureAcquisition, { kind: 'granted' }> | null {
		const lease = services.stage.acquireGesture({
			owner,
			evaluationId: intent.evaluationId,
			policy: 'cancel-on-reading-change',
		});
		return lease.kind === 'granted' ? lease : null;
	}

	function pointAt(
		ctx: StageAdapterContext,
		css: readonly [number, number],
		y: number,
	): LayoutVec2 | null {
		const point = pointerWorkingPlanePoint(ctx, css, y);
		return point === null ? null : [point[0], point[1]];
	}

	/** The Plan cut the contour is drawn at, so handles share its visible plane. */
	function planCutElevation(ctx: StageAdapterContext): number | null {
		if (ctx.evaluation.renderedReading !== 'plan') return null;
		const result = services.stage.plan();
		return result.kind === 'evaluated' ? result.plan.cutElevationMeters : null;
	}

	function descriptors(ctx: StageAdapterContext): readonly StageHandleDescriptor[] {
		if (services.stage.session.task() !== null) return [];
		const selected = selectedVoid(ports.document, ctx, planCutElevation(ctx));
		return selected === null
			? []
			: voidMarks(selected, voidGesture?.voidId === selected.voidRecord.id ? voidGesture : null);
	}

	function beginMove(intent: StagePointerIntent, ctx: StageAdapterContext): boolean {
		const selected = selectedVoid(ports.document, ctx, planCutElevation(ctx));
		if (selected === null) return false;
		const point = pointAt(ctx, intent.css, selected.elevation);
		if (point === null) return false;
		const lease = acquire('layout-void-move', intent);
		if (lease === null) return false;
		dragging = false;
		voidGesture = {
			mode: 'move',
			voidId: selected.voidRecord.id,
			levelId: selected.voidRecord.levelId,
			evaluationId: intent.evaluationId,
			pressPoint: point,
			pressCss: intent.css,
			lease,
			baseline: selected.voidRecord,
			elevation: selected.elevation,
			delta: [0, 0],
			refusal: null,
		};
		return true;
	}

	function beginResize(
		intent: StagePointerIntent,
		ctx: StageAdapterContext,
		corner: number,
	): boolean {
		const selected = selectedVoid(ports.document, ctx, planCutElevation(ctx));
		if (selected === null) return false;
		const lease = acquire('layout-void-resize', intent);
		if (lease === null) return false;
		const rotation = selected.voidRecord.contour.rotation;
		dragging = false;
		voidGesture = {
			mode: 'resize',
			voidId: selected.voidRecord.id,
			levelId: selected.voidRecord.levelId,
			evaluationId: intent.evaluationId,
			pressCss: intent.css,
			lease,
			baseline: selected.voidRecord,
			elevation: selected.elevation,
			corner,
			opposite: selected.ring[(corner + 2) % selected.ring.length]!,
			axisU: [Math.cos(rotation), -Math.sin(rotation)],
			axisV: [Math.sin(rotation), Math.cos(rotation)],
			width: selected.voidRecord.contour.width,
			depth: selected.voidRecord.contour.depth,
			center: selected.voidRecord.contour.center,
			refusal: null,
		};
		return true;
	}

	function beginRotate(intent: StagePointerIntent, ctx: StageAdapterContext): boolean {
		const selected = selectedVoid(ports.document, ctx, planCutElevation(ctx));
		if (selected === null) return false;
		const pivot = selected.voidRecord.contour.center;
		const point = pointAt(ctx, intent.css, selected.elevation);
		if (point === null) return false;
		const lease = acquire('layout-void-turn', intent);
		if (lease === null) return false;
		dragging = false;
		voidGesture = {
			mode: 'rotate',
			voidId: selected.voidRecord.id,
			levelId: selected.voidRecord.levelId,
			evaluationId: intent.evaluationId,
			pressCss: intent.css,
			lease,
			baseline: selected.voidRecord,
			elevation: selected.elevation,
			pivot,
			pressAngle: Math.atan2(-(point[1] - pivot[1]), point[0] - pivot[0]),
			rotation: selected.voidRecord.contour.rotation,
			refusal: null,
		};
		return true;
	}

	function moveGesture(current: VoidGesture, point: LayoutVec2): void {
		if (current.mode === 'move') {
			current.delta = [point[0] - current.pressPoint[0], point[1] - current.pressPoint[1]];
			current.refusal =
				Math.abs(current.delta[0]) + Math.abs(current.delta[1]) < 1e-9
					? 'Move the opening to edit its position.'
					: null;
		} else if (current.mode === 'resize') {
			const dx = point[0] - current.opposite[0];
			const dz = point[1] - current.opposite[1];
			current.width = Math.abs(dx * current.axisU[0] + dz * current.axisU[1]);
			current.depth = Math.abs(dx * current.axisV[0] + dz * current.axisV[1]);
			current.center = [(current.opposite[0] + point[0]) / 2, (current.opposite[1] + point[1]) / 2];
			current.refusal =
				current.width < MIN_SIDE_METERS || current.depth < MIN_SIDE_METERS
					? `An opening needs at least ${MIN_SIDE_METERS.toFixed(2)} m on both sides.`
					: null;
		} else {
			const angle = Math.atan2(-(point[1] - current.pivot[1]), point[0] - current.pivot[0]);
			current.rotation = normalizeVoidRotation(
				current.baseline.contour.rotation - (angle - current.pressAngle),
			);
			current.refusal = null;
		}
	}

	function pointers(intent: StagePointerIntent, ctx: StageAdapterContext): boolean {
		if (intent.phase === 'down') {
			if (intent.handleId?.startsWith(CORNER_PREFIX)) {
				const corner = Number(intent.handleId.slice(CORNER_PREFIX.length));
				return Number.isInteger(corner) && corner >= 0 && corner <= 3
					? beginResize(intent, ctx, corner)
					: false;
			}
			if (intent.handleId === TURN_MARK) return beginRotate(intent, ctx);
			if (intent.handleId === BODY_MARK) return beginMove(intent, ctx);
			return false;
		}
		const current = voidGesture;
		if (current === null) return false;
		if (
			intent.phase === 'cancel' ||
			intent.evaluationId !== current.evaluationId ||
			!current.lease.lease.active
		) {
			voidGesture = null;
			services.stage.notifySurfaceChange();
			return true;
		}
		if (intent.phase === 'move') {
			const point = pointAt(ctx, intent.css, current.elevation);
			dragging =
				dragging ||
				isStageDrag(
					{ x: current.pressCss[0], y: current.pressCss[1] },
					{ x: intent.css[0], y: intent.css[1] },
				);
			if (point !== null) moveGesture(current, point);
			services.stage.notifySurfaceChange();
			return true;
		}
		voidGesture = null;
		if (intent.phase === 'up' && dragging) void commitVoidGesture(services, ports, current);
		services.stage.notifySurfaceChange();
		return true;
	}

	function previews(
		_ctx: StageAdapterContext,
		workingY: number,
	): readonly StageCandidatePreview[] | null {
		return gesturePreviews(voidGesture, workingY);
	}

	function key(intent: StageKeyboardIntent): boolean {
		if (intent.kind !== 'cancel' || voidGesture === null) return false;
		voidGesture = null;
		dragging = false;
		services.stage.notifySurfaceChange();
		return true;
	}

	return { descriptors, pointer: pointers, beginBody: beginMove, key, previews };
}

export type VoidGestureSession = ReturnType<typeof createVoidGestureSession>;
