import type { RuntimeScene } from '@portfolio/project-model/scene';

/**
 * Physical source identity of a Scene: every top-level member except the
 * presentation-bearing environment. A presentation-only edit (lens, halo,
 * material variant, artistic light scale) republishes `environment` and keeps
 * every other member by reference, so it must not invalidate physical optical
 * transport. Geometry, entity, material, texture and palette edits still do.
 */
export function samePhysicalScene(a: RuntimeScene, b: RuntimeScene): boolean {
	const left = a as unknown as Record<string, unknown>;
	const right = b as unknown as Record<string, unknown>;
	const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
	for (const key of keys) {
		if (key === 'environment') continue;
		if (!Object.is(left[key], right[key])) return false;
	}
	return true;
}
