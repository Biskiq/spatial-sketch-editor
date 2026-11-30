/**
 * The one open saved-item draft's texture overlay.
 *
 * A draft's synthetic ids load from the draft's own verified readers; every
 * ordinary project id keeps the project loader. Only one overlay can be current
 * because only one draft editor is open. The overlay only adds ids and pins;
 * clearing it returns the texture scope to the project's own set.
 */
import type { DraftTextureOverlay } from '$lib/render/materials/inspection-subject';
import type {
	ProjectTexturePin,
	ProjectTextureResolution,
} from '$lib/render/resources/project-texture-scope';

export function createDraftTextureOverlayHolder() {
	let overlay: DraftTextureOverlay | null = null;
	return {
		/** Resolve a synthetic id from the draft, or defer to the project loader. */
		load(
			assetId: string,
			signal: AbortSignal,
			project:
				| ((assetId: string, signal: AbortSignal) => Promise<ProjectTextureResolution>)
				| undefined,
		): Promise<ProjectTextureResolution> {
			if (overlay !== null && overlay.assetIds.has(assetId)) return overlay.load(assetId, signal);
			return project === undefined
				? Promise.reject(new Error('Finish image storage is unavailable.'))
				: project(assetId, signal);
		},
		/** The project's pins plus the draft's synthetic pins. */
		pins(project: ReadonlyMap<string, ProjectTexturePin>): ReadonlyMap<string, ProjectTexturePin> {
			if (overlay === null) return project;
			const merged = new Map(project);
			for (const [id, pin] of overlay.pins) merged.set(id, pin);
			return merged;
		},
		set(next: DraftTextureOverlay | null): void {
			overlay = next;
		},
	};
}
