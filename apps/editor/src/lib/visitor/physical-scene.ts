import type { RuntimeScene } from '@portfolio/project-model/scene';

/**
 * Physical source identity of a Scene: every top-level member except the
 * presentation-bearing environment, and every entity except the lights. A presentation-only edit (lens, halo,
 * material variant, artistic light scale) republishes `environment` and keeps
 * every other member by reference, so it must not invalidate physical optical
 * transport. Geometry, entity, material, texture and palette edits still do.
 * A light is no surface: it reaches transport as a source, by its own route.
 */
export function samePhysicalScene(a: RuntimeScene, b: RuntimeScene): boolean {
	const left = a as unknown as Record<string, unknown>;
	const right = b as unknown as Record<string, unknown>;
	const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
	for (const key of keys) {
		if (key === 'environment') continue;
		if (key === 'entities') {
			const [before, after] = [a, b].map((scene) =>
				scene.entities.filter((entity) => entity.kind !== 'light'),
			) as [RuntimeScene['entities'], RuntimeScene['entities']];
			if (before.length !== after.length || before.some((entity, i) => entity !== after[i]))
				return false;
			continue;
		}
		if (!Object.is(left[key], right[key])) return false;
	}
	return true;
}
