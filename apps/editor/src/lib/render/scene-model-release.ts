/**
 * Give back a retained model entry: the drawn realization and template lease,
 * then the fallback and its root. A release rejects every load or texture
 * completion still in flight for the entity.
 */
import type { CasterChannel } from './resources/caster-channel';
import { releaseFallbackEntry } from './scene-model-runtime';
import type { SceneModelEntry } from './scene-model-representation';

export function releaseModelSource(entry: SceneModelEntry, casters: CasterChannel): void {
	entry.gate.close();
	entry.arrival = null;
	entry.loadedBounds = null;
	entry.generation += 1;
	entry.controller?.abort();
	entry.controller = null;
	entry.lease?.release();
	entry.lease = null;
	if (entry.realization !== null) {
		casters.publish({ kind: 'released', entity: entry.caster });
		entry.realization.root.removeFromParent();
		entry.realization.release();
		entry.realization = null;
	}
	// The views go back after the realization that samples them.
	entry.views?.release();
	entry.views = null;
	entry.shown = null;
	entry.textured = false;
}

export function releaseModelEntry(entry: SceneModelEntry, casters: CasterChannel): void {
	releaseModelSource(entry, casters);
	releaseFallbackEntry(entry);
	entry.unregister?.();
	entry.unregister = null;
	entry.root.removeFromParent();
}
