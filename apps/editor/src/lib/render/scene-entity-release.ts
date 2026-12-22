/** Give back one retained Scene item: root, material, views, variant and geometry. */
import { releaseEffectiveVariant } from './resources/texture-store';
import type { RetainedItem } from './scene-entity-representation';

export function releaseEntityItem(entry: RetainedItem): void {
	entry.generation += 1;
	entry.controller?.abort();
	entry.controller = null;
	entry.withdraw?.();
	entry.withdraw = null;
	entry.unregister?.();
	entry.unregister = null;
	entry.group.removeFromParent();
	entry.material.release();
	entry.views?.release();
	entry.views = null;
	if (entry.variant !== null) {
		releaseEffectiveVariant(
			entry.variant.seed,
			entry.variant.rx,
			entry.variant.ry,
			entry.variant.rotation,
			entry.variant.scope,
			entry.variant.offset,
		);
		entry.variant = null;
	}
	entry.geometry.release();
}
