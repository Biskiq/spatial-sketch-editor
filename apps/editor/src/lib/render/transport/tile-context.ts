/** G3 · what the paths of a view tile need to know of the world, made from the job's sources. */
import type { DiffuseClosure } from '../diffuse/engine-types';
import type { DiffuseSources, Rgb } from '../diffuse/types';
import type { OpticalScene } from '../optics/scene';
import type { SurfaceShading } from '../optics/types';
import type { BroadGuide } from './broad-guide';
import { newStats, type TraceContext } from './context';
import { createLightSet } from './lights';

export function traceContextOf(
	scene: OpticalScene,
	sources: DiffuseSources,
	shading: ReadonlyMap<string, SurfaceShading>,
	closure: DiffuseClosure | null,
	guide: BroadGuide | null,
): TraceContext {
	const weather = sources.sky?.field.weather;
	return {
		scene,
		lights: createLightSet(sources),
		shading,
		closure,
		fog: sources.fog ?? [],
		weather,
		medium: sources.fog?.length
			? {
					scene,
					volumes: sources.fog,
					lights: sources.lights,
					weather,
					diffuse: (sources.skyIrradiance ?? [0, 0, 0]).map((e) => e / Math.PI) as Rgb,
					work: { uncertain: 0 },
				}
			: null,
		stats: newStats(),
		guide,
	};
}
