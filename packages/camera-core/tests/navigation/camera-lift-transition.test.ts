/**
 * ML6a — the animated lift and the conservative in-view test.
 *
 * A Level change is travel, not a cut: `lift { transition: true }` eases from the
 * pose the view is showing **now** to the lifted destination. Three consequences
 * are pinned here because they are what "rapid navigation sums exactly" means:
 * a lift during a running transition departs from the evaluated pose, retargets
 * the running endpoints, and two lifts add their deltas. `boundsInView` is the
 * other half: a pure containment test the host uses to decide whether travel
 * also needs a Fit.
 */
import { describe, expect, it } from 'vitest';
import {
	VIEWPORT_READING_TRANSITION_SECONDS,
	boundsInView,
	createViewportCameraState,
	evaluateViewport,
	inspectionPoseFromView,
	requestViewingIntent,
	transitionPoseAt,
	type InspectionPose,
	type ViewportCameraState
} from '@portfolio/camera-core/viewport';

const RECT = { left: 0, top: 0, width: 1280, height: 800, devicePixelRatio: 1 } as const;

function stateFor(pose: InspectionPose, reading: '3d' | 'plan' = '3d'): ViewportCameraState {
	return createViewportCameraState({
		outputId: 'ml6a-test',
		sessionEpoch: 'ml6a-epoch',
		sourceRevision: 'ml6a-revision',
		pose,
		sceneRadiusMeters: 50,
		reading
	});
}

function viewPose(
	eye: [number, number, number],
	target: [number, number, number],
	fovYDegrees = 54
): InspectionPose {
	const pose = inspectionPoseFromView({ eye, target, fovYDegrees });
	if (pose === null) throw new Error('expected a representable pose');
	return pose;
}

const PLAN_POSE: InspectionPose = {
	target: [0, 1, 0],
	azimuthRadians: 0,
	elevationRadians: Math.PI / 2,
	targetPlaneHeightMeters: 12
};

function evaluationAt(state: ViewportCameraState, clockSeconds: number) {
	const result = evaluateViewport(state, RECT, clockSeconds, 0);
	if (result.kind !== 'evaluated') throw new Error(`expected an evaluation, got ${result.reason}`);
	return result.evaluation;
}

function accepted(state: ViewportCameraState, intent: Parameters<typeof requestViewingIntent>[1], clock: number) {
	const result = requestViewingIntent(state, intent, clock);
	if (result.kind !== 'accepted') throw new Error(`intent refused: ${result.code} ${result.message}`);
	return result.state;
}

describe('the animated lift', () => {
	it('travels in place in Plan: the eye and target rise without changing XZ or zoom', () => {
		const settled = stateFor(PLAN_POSE, 'plan');
		const before = evaluationAt(settled, 0);
		const lifted = accepted(settled, { kind: 'lift', deltaMeters: 2, transition: true }, 10);
		expect(lifted.transition).not.toBeNull();
		expect(lifted.transition?.from).toBe('plan');
		expect(lifted.transition?.to).toBe('plan');
		expect(lifted.transition?.startSeconds).toBe(10);
		expect(lifted.transition?.durationSeconds).toBe(VIEWPORT_READING_TRANSITION_SECONDS);

		// The departure pose is exactly what was on screen when the lift began.
		const departure = evaluationAt(lifted, 10);
		expect(departure.eye[0]).toBeCloseTo(before.eye[0], 9);
		expect(departure.eye[1]).toBeCloseTo(before.eye[1], 9);
		expect(departure.eye[2]).toBeCloseTo(before.eye[2], 9);

		// The destination is the same reading lifted by the delta.
		const landing = evaluationAt(lifted, 10 + VIEWPORT_READING_TRANSITION_SECONDS);
		expect(landing.projectionKind).toBe('plan-orthographic');
		expect(landing.target[0]).toBeCloseTo(before.target[0], 9);
		expect(landing.target[2]).toBeCloseTo(before.target[2], 9);
		expect(landing.target[1]).toBeCloseTo(before.target[1] + 2, 9);
		expect(landing.eye[1]).toBeCloseTo(before.eye[1] + 2, 9);
	});

	it('keeps a settled lift instantaneous and never animates Plan', () => {
		const planSettled = stateFor(PLAN_POSE, 'plan');
		const planLift = accepted(planSettled, { kind: 'lift', deltaMeters: 2 }, 0);
		expect(planLift.transition).toBeNull();
		expect(evaluationAt(planLift, 0).target[1]).toBeCloseTo(3, 9);
	});

	it('departs from the pose a running transition shows, with no jump on the screen', () => {
		const start = stateFor(viewPose([2, 2, 5], [0, 1, 0]));
		const flipping = accepted(
			start,
			{ kind: 'set-view', eye: [9, 4, 9], target: [1, 2, 1], fovYDegrees: 40, transition: true },
			0
		);
		const midClock = VIEWPORT_READING_TRANSITION_SECONDS / 2;
		const shownMid = evaluationAt(flipping, midClock);
		const retargeted = accepted(flipping, { kind: 'lift', deltaMeters: 1.5, transition: true }, midClock);

		// The new move starts from the evaluated mid-flight pose: the pixel the eye
		// occupies does not jump at the instant the second lift is issued.
		const afterIssue = evaluationAt(retargeted, midClock);
		expect(afterIssue.eye[0]).toBeCloseTo(shownMid.eye[0], 9);
		expect(afterIssue.eye[1]).toBeCloseTo(shownMid.eye[1], 9);
		expect(afterIssue.eye[2]).toBeCloseTo(shownMid.eye[2], 9);
		expect(retargeted.transition?.from).toBe('3d');
		expect(retargeted.transition?.to).toBe('3d');

		// Both the reading endpoints and the pose endpoints carry the lift, so the
		// running flip still lands on the lifted destination.
		expect(retargeted.transition?.toPose.target[1]).toBeCloseTo(
			(flipping.transition?.toPose.target[1] ?? 0) + 1.5,
			9
		);
		const landing = evaluationAt(retargeted, midClock + VIEWPORT_READING_TRANSITION_SECONDS);
		expect(landing.target[1]).toBeCloseTo((flipping.transition?.toPose.target[1] ?? 0) + 1.5, 9);
	});

	it('sums rapid lifts exactly: 1.5 m then 0.7 m lands 2.2 m up', () => {
		const start = stateFor(viewPose([2, 2, 5], [0, 1, 0]));
		const first = accepted(start, { kind: 'lift', deltaMeters: 1.5, transition: true }, 0);
		const second = accepted(first, { kind: 'lift', deltaMeters: 0.7, transition: true }, 0.25);
		expect(second.transition?.fromPose).toEqual(transitionPoseAt(second.transition!, 0.25));
		const landing = evaluationAt(second, 0.25 + VIEWPORT_READING_TRANSITION_SECONDS);
		expect(landing.target[1]).toBeCloseTo(1 + 1.5 + 0.7, 9);
	});

	it('lifts the endpoints of a running flip when the lift is not animated', () => {
		const start = stateFor(viewPose([2, 2, 5], [0, 1, 0]));
		const flipping = accepted(
			start,
			{ kind: 'set-view', eye: [9, 4, 9], target: [1, 2, 1], fovYDegrees: 40, transition: true },
			0
		);
		const retargeted = accepted(flipping, { kind: 'lift', deltaMeters: 0.5 }, 0.3);
		expect(retargeted.transition?.startSeconds).toBe(0);
		expect(retargeted.transition?.durationSeconds).toBe(VIEWPORT_READING_TRANSITION_SECONDS);
		expect(retargeted.transition?.toPose.target[1]).toBeCloseTo(2.5, 9);
		expect(retargeted.transition?.fromPose.target[1]).toBeCloseTo(1.5, 9);
	});
});

describe('boundsInView', () => {
	const BOUNDS: {
		readonly min: [number, number, number];
		readonly max: [number, number, number];
	} = { min: [-1, 0, -1], max: [1, 2, 1] };

	function pose(eye: [number, number, number], target: [number, number, number]) {
		return viewPose(eye, target);
	}

	it('is in view when a corner is framed', () => {
		const result = boundsInView({ bounds: BOUNDS, pose: pose([0, 1, 6], [0, 1, 0]), rect: RECT });
		expect(result).toEqual({ kind: 'in-view', witness: 'corner' });
	});

	it('is out of view when the box is entirely behind the eye', () => {
		const result = boundsInView({ bounds: BOUNDS, pose: pose([0, 1, -6], [0, 1, -20]), rect: RECT });
		expect(result.kind).toBe('out-of-view');
	});

	it('is in view from inside the box, and from above its footprint looking away', () => {
		expect(boundsInView({ bounds: BOUNDS, pose: pose([0, 1, 0], [0, 1, -5]), rect: RECT })).toEqual({
			kind: 'in-view',
			witness: 'eye-inside'
		});
		expect(
			boundsInView({ bounds: BOUNDS, pose: pose([0, 3, 0], [0, 3, -10]), rect: RECT })
		).toEqual({ kind: 'in-view', witness: 'near-plane-over-footprint' });
	});

	it('is conservative in Plan: the orthographic slice frames what is on screen', () => {
		const planPose: InspectionPose = { ...PLAN_POSE, target: [0, 1, 0] };
		expect(boundsInView({ bounds: BOUNDS, pose: planPose, rect: RECT, reading: 'plan' })).toEqual({
			kind: 'in-view',
			witness: 'corner'
		});
	});

	it('refuses malformed bounds and an unusable viewport instead of guessing', () => {
		const inverted = boundsInView({
			bounds: { min: [1, 0, 0], max: [-1, 2, 1] },
			pose: pose([0, 1, 6], [0, 1, 0]),
			rect: RECT
		});
		expect(inverted).toEqual({ kind: 'unavailable', reason: 'invalid-bounds' });
		const empty = boundsInView({
			bounds: BOUNDS,
			pose: pose([0, 1, 6], [0, 1, 0]),
			rect: { ...RECT, width: 0 }
		});
		expect(empty.kind).toBe('unavailable');
	});
});
