/**
 * G4 Stage 6b WS4a · shared explicit non-geographic (studio/no-D1) lighting.
 *
 * G3 and G4 both consume the same punctual sources, participant reflectance
 * and weather fog for a non-geographic punctual World, so their source keys
 * agree and dependency-keyed reuse is exact. Stylized non-geographic skies
 * that are not `studio` remain withheld by the G3 stage; geographic skies use
 * D1 instead and never take this route.
 */
import type { SceneSkySource } from '@portfolio/project-model/units';
import { isGeographicSky } from '@portfolio/project-model/units';
import type { Object3D, Scene } from 'three';
import { participantReflectance, punctualSources } from '../diffuse/binding';
import type { DiffuseSources } from '../diffuse/types';
import type { D1Settled } from '../skylight/bounce-d1';
import { participants } from '../skylight/participants';
import { weatherScenes } from '../weather/playback';

export type NonGeoLighting = {
	readonly sources: DiffuseSources;
	readonly reflectance: D1Settled['reflectance'];
	readonly labels: readonly string[];
	readonly key: string;
};

/** True for `sky === null` or the explicit `studio` preset; false otherwise. */
export function nonGeoRouteAvailable(sky: SceneSkySource | null): boolean {
	if (sky === null) return true;
	if (isGeographicSky(sky)) return false;
	return sky.preset === 'studio';
}

export function resolveNonGeoLighting(
	scene: Scene,
	roots: readonly Object3D[],
): NonGeoLighting | null {
	const punctual = punctualSources(scene);
	if (punctual.lights.length === 0) return null;
	const fog = weatherScenes.get(scene)?.volumes;
	const entries = participants(roots);
	const refl = participantReflectance(entries);
	// Fog is a physical source input for both G3 and G4. It belongs to one
	// shared source key so a fog-only edit cannot reuse a stale caustic field.
	const sourcesKey = `non-geo#${punctual.key}#fog=${JSON.stringify(fog ?? [])}`;
	return {
		sources: {
			sky: null,
			fog,
			lights: punctual.lights,
			key: sourcesKey,
		},
		reflectance: refl.table,
		labels: ['non-geographic-sources', ...punctual.labels],
		key: `${sourcesKey}#${refl.key}`,
	};
}
