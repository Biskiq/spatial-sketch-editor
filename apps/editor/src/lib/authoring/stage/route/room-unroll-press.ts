/**
 * The Room strip's press, beside the unfold gestures that own the Stage press.
 *
 * While a strip is open it is an addressed surface: one press picks its
 * canonical Wall or Opening and consumes the press. A miss returns `false` so
 * the ordinary pick still runs — it cannot reach the now-hidden boundary Walls.
 */
import { pointerRay, type ViewportEvaluation } from '@portfolio/camera-core/viewport';

import { roomUnroll } from '$lib/authoring/layout/room-unroll-store.svelte';
import { pickRoomUnroll } from '$lib/layout/room-unroll-pick';

export function pressRoomUnroll(
	input: {
		readonly selectSubject: (wallId: string, openingId: string | null) => void;
		readonly press: { readonly refuse: (pointerId: number) => void };
	},
	event: PointerEvent,
	current: ViewportEvaluation,
): boolean {
	const live = roomUnroll.state;
	// The reading persists across a 2D/3D switch, but the strip draws nothing in
	// Plan. A press there belongs to the Plan's own pick, never to an invisible band.
	if (live === null || current.settledReading === 'plan') return false;
	const ray = pointerRay([event.clientX, event.clientY], current, current.token);
	const pick = ray.kind === 'ray' ? pickRoomUnroll(live.strip, ray.ray) : null;
	if (pick === null) return false;
	input.selectSubject(pick.wallId, pick.openingId);
	input.press.refuse(event.pointerId);
	return true;
}
