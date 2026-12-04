/**
 * A minimal RuntimeScene for the P7 linked-Glow witnesses: the shipped hanging
 * fixture body, its pinned emitter at the recorded anchor, and nothing else.
 * Written by hand so the tests read the exact authored shapes the parser
 * produces.
 */
import type { RuntimeScene, SceneEntity } from '@portfolio/project-model/scene';

export function creatureFreeRuntimeScene(
	environment?: RuntimeScene['environment'],
): RuntimeScene {
	const entities: SceneEntity[] = [
		{
			kind: 'model',
			id: 'body',
			name: 'Hanging Industrial Lamp',
			assetId: 'fixture-hanging-industrial',
			fallback: 'lamp',
			position: [0, 0, 0],
			rotation: [0, 0, 0],
			scale: 1,
			fixtureGlow: { emitterId: 'emitter' },
		} as SceneEntity,
		{
			kind: 'light',
			id: 'emitter',
			name: 'Emitter',
			light: 'point',
			position: [0, -1.07433720549196, 0],
			rotation: [0, 0, 0],
			color: '#ffd6a5',
			intensity: Math.PI,
			range: 6,
			castShadow: false,
		} as SceneEntity,
	];
	return {
		entities,
		textures: [],
		materials: [],
		...(environment === undefined ? {} : { environment }),
	} as unknown as RuntimeScene;
}
