/**
 * The `lift` intent: a signed height move during a reading flip.
 *
 * A lift during a flip is measured from the flip's destination, so successive
 * lifts add up instead of being lost when the flip lands. A lift that asks for
 * travel departs from the pose the view is showing now, so a retarget mid-flight
 * continues from the screen instead of jumping to an endpoint. The pose, the
 * clock and the flip are owned here; `evaluateViewport` still realises every
 * matrix.
 */
import { accept, reject, transitionPoseAt, withPose } from './evaluate';
import { liftPose } from './pose';
import { isFiniteNumber } from './state';
import type { ViewingIntent, ViewingIntentResult, ViewportCameraState } from './types';
import { VIEWPORT_READING_TRANSITION_SECONDS } from './types';

export function applyLiftIntent(
	settled: ViewportCameraState,
	intent: Extract<ViewingIntent, { kind: 'lift' }>,
	clockSeconds: number,
): ViewingIntentResult {
	if (!isFiniteNumber(intent.deltaMeters)) {
		return reject(settled, 'invalid-intent', 'A height change must be a finite number of meters');
	}
	const running = settled.transition;
	const destination = running === null ? settled.pose : running.toPose;
	const liftedDestination = liftPose(destination, intent.deltaMeters);
	if (liftedDestination === null) {
		return reject(settled, 'invalid-intent', 'That height change leaves the view degenerate');
	}
	if (intent.transition !== true) {
		if (running === null) return accept(withPose(settled, liftedDestination));
		const liftedFrom = liftPose(running.fromPose, intent.deltaMeters);
		return accept({
			...settled,
			transition: {
				...running,
				fromPose: liftedFrom ?? running.fromPose,
				toPose: liftedDestination,
			},
		});
	}
	if (intent.deltaMeters === 0) return accept(settled);
	const fromPose = running === null ? settled.pose : transitionPoseAt(running, clockSeconds);
	if (liftPose(fromPose, intent.deltaMeters) === null) {
		return reject(settled, 'invalid-intent', 'That height change leaves the view degenerate');
	}
	return accept({
		...settled,
		transition: {
			from: running === null ? settled.reading : running.from,
			to: running === null ? settled.reading : running.to,
			fromPose,
			toPose: liftedDestination,
			startSeconds: clockSeconds,
			durationSeconds:
				running === null ? VIEWPORT_READING_TRANSITION_SECONDS : running.durationSeconds,
		},
	});
}
