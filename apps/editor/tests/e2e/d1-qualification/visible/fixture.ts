/**
 * An open three-wall court (8 × 6 m, 3 m tall, open to the north) compiled by the
 * production Layout compiler: the Stage and the detached Preview draw the same
 * compiled Layout, and its sky-lit inner faces exchange diffuse light.
 */
import { compileWallFirstLayoutGeometry, type CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import { createEmptyWallFirstLayoutDocument, planWallChain } from '@portfolio/layout-core/wall';
import { geographicSkyFrom, type SceneExposureHold } from '@portfolio/project-model/units';
import { captureFor } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

export function courtGeometry(): CompiledLayoutGeometry {
	const baseline = createEmptyWallFirstLayoutDocument();
	const walls = planWallChain({
		baseline,
		points: [[0, 6], [0, 0], [8, 0], [8, 6]],
		close: false,
		height: 3,
		thickness: 0.2,
		capture: captureFor('d1-visible-court'),
		levelId: baseline.levels[0]!.id,
	});
	if (walls.kind !== 'success') throw new Error('court refused');
	const compiled = compileWallFirstLayoutGeometry(walls.document);
	if (compiled.issues.length > 0) throw new Error('court Layout refused');
	return compiled.geometry;
}

/** Toronto, equinox noon; held exposure so Stage and Preview share one gain. */
export const SKY = geographicSkyFrom({
	site: { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 },
	instant: { utcSeconds: 1742486400, offsetMinutes: -240 },
	atmosphere: { haze: 0.15 },
});
export const HOLD: SceneExposureHold = { mode: 'held', baselineEV: -16 };
/** One level pose for both surfaces: inside the court, looking south at the closed wall. */
export const POSE = { eye: [4, 1.6, 5.5] as [number, number, number], target: [4, 1.6, 0] as [number, number, number], fov: 60 };
