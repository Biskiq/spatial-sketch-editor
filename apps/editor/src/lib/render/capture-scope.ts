/**
 * The capture scope: which Canvas generation is drawing an optical capture.
 *
 * A capture draw is neither a presented frame nor a due shadow pass. It renders
 * the settled World into an offscreen face with the display response disabled,
 * so anything that observes renderer activity must be able to tell the three
 * apart. The scope is a counter on the renderer record, scoped to one generation:
 * a replacement Canvas starts with no capture in flight, exactly as it starts
 * with no reflection products.
 */
import type { CanvasRendererState } from './renderer-context';

/** The object every capture unit writes; null when no Canvas host exists. */
export type CaptureScopeOwner = Pick<CanvasRendererState, 'capture'>;

/**
 * Mark the start of one named capture unit. The returned function ends it and is
 * idempotent; nested units keep the reason of the outermost start.
 */
export function beginCaptureScope(owner: CaptureScopeOwner | null, reason: string): () => void {
	if (owner === null) return () => {};
	owner.capture.depth += 1;
	if (owner.capture.depth === 1) owner.capture.reason = reason;
	let ended = false;
	return () => {
		if (ended) return;
		ended = true;
		owner.capture.depth = Math.max(0, owner.capture.depth - 1);
		if (owner.capture.depth === 0) owner.capture.reason = null;
	};
}
