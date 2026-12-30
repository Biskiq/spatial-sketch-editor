import type { SceneArtworkStats } from './scene-artwork-representation';
import type { SceneModelStats } from './scene-model-representation';

/** What one update did, as counts — tests read these, never a stopwatch. */
export type SceneEntityRepresentationStats = {
	/** Drawable items after the update. */
	readonly items: number;
	/** Items rebuilt by this update (new or changed). */
	readonly built: number;
	/** Items kept from the previous update. */
	readonly retained: number;
	/** Of the kept items, how many now stand elsewhere. */
	readonly moved: number;
	/** Items removed and released because the Scene no longer has them. */
	readonly released: number;
	readonly forms: number;
	/** Of the built items, how many acquired a texture variant in this update. */
	readonly textured: number;
	/** The artwork handler's own counts for this update. */
	readonly artworks: SceneArtworkStats;
	/** The model handler's own counts for this update. */
	readonly models: SceneModelStats;
};

export function unchangedStats(
	items: number,
	artworks: SceneArtworkStats,
	models: SceneModelStats,
): SceneEntityRepresentationStats {
	return {
		items,
		built: 0,
		retained: items,
		moved: 0,
		released: 0,
		forms: 0,
		textured: 0,
		artworks,
		models,
	};
}
