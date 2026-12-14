/**
 * The one capture-time tag for a stage binding.
 *
 * A capture draws the scene with the real renderer and no presenter, so a bound
 * occurrence would sample the primary frame's screen-space sources at the
 * capture camera's own coordinates. The tag names what the capture must do with
 * that occurrence instead:
 *
 * - `hide` for an admitted pane: the capture then sees the world the pane
 *   transmits, exactly as the resolved background does, instead of a stale
 *   screen-space sample or an invented opaque surface. `authored` is the
 *   fallback a Stage snapshot draws instead: a snapshot must show the sheet
 *   itself, and the bound occurrence would sample the live frame's coordinates;
 * - `material` for the dominant mirror: the authored metal is drawn, so the
 *   mirror is present in the capture without a stale reflected image.
 *
 * `beginCaptureScene` applies the tag for one synchronous capture unit and
 * restores it before the next yield, so a presented frame between faces sees the
 * accepted bindings unchanged. `beginSnapshotScene` applies the same tags for a
 * Stage snapshot, where a pane is drawn authored instead of hidden.
 */
import type { Material } from 'three';

export type CaptureQuiet =
	| { readonly kind: 'hide'; readonly authored?: Material }
	| { readonly kind: 'material'; readonly material: Material };

/** The user-data key the stage writes and every capture reads. */
export const CAPTURE_QUIET = 'biskiqCaptureQuiet';

/** What a capture must do with this occurrence, or null for an ordinary surface. */
export function captureQuietOf(material: unknown): CaptureQuiet | null {
	if (material === null || material === undefined) return null;
	const quiet = (material as { userData?: Record<string, unknown> }).userData?.[CAPTURE_QUIET];
	return (quiet as CaptureQuiet | undefined) ?? null;
}

/** Tag one stage occurrence; returns an undo. */
export function tagCaptureQuiet(material: Material, quiet: CaptureQuiet): () => void {
	const values = material.userData as Record<string, unknown>;
	values[CAPTURE_QUIET] = quiet;
	return () => {
		delete values[CAPTURE_QUIET];
	};
}
