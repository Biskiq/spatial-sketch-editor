import { worldReflectionSources } from '../world-reflection';
import type { SceneSkySource } from '@portfolio/project-model/units';
export function spatialSources(sky: () => SceneSkySource | null, revision: () => number) {
	let weatherOrigin = $state.raw<readonly [number, number, number] | undefined>(undefined);
	const sources = $derived.by(() => {
		revision();
		return worldReflectionSources(sky(), undefined, {
			allowSyncGeographic: false,
			origin: weatherOrigin,
		});
	});

	return {
		get value() {
			return sources;
		},
		set(origin: typeof weatherOrigin) {
			weatherOrigin = origin;
		},
	};
}
