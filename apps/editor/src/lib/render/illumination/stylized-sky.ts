/**
 * X1 · the stylized World's visible sky environment as a radiance map for the
 * optical solver.
 *
 * A stylized sky is not a geographic Earth sky, but it still has a rendered
 * sky dome and ground environment (`sky-atmosphere.ts`). This module turns that
 * same visible dome into the radiance map D1's transport solver accepts, so a
 * presentation mark on a stylized World is lit by actual solved transport of
 * the World's lights and environment rather than an independent evaluation of
 * authored light entities. It is not a geographic optical product and never
 * enters a geographic optical key.
 */
import { isGeographicSky, type SceneSkySource } from '@portfolio/project-model/units';
import type { SkyInput } from '../skylight/atlas';
import { fieldRowElevation, SKY_FIELD_LAYOUT } from '../atmosphere/spectral/field';
import type { Vec3 } from '../atmosphere/types';
import { resolveSkyLook } from '../sky-atmosphere';

const WIDTH = 16;
const HEIGHT = 8;

export type StylizedSkyOptical = {
	readonly sky: SkyInput | null;
	readonly skyIrradiance: Vec3;
	readonly key: string;
};

const mix = (a: readonly number[], b: readonly number[], t: number): [number, number, number] => [
	a[0]! + (b[0]! - a[0]!) * t,
	a[1]! + (b[1]! - a[1]!) * t,
	a[2]! + (b[2]! - a[2]!) * t,
];

export function stylizedSkyOptical(source: SceneSkySource | null): StylizedSkyOptical {
	if (source === null) return { sky: null, skyIrradiance: [0, 0, 0], key: 'none' };
	if (isGeographicSky(source)) return { sky: null, skyIrradiance: [0, 0, 0], key: 'geographic' };
	if (source.preset === 'studio') return { sky: null, skyIrradiance: [0, 0, 0], key: 'studio' };
	const look = resolveSkyLook(source);
	const intensity = Math.max(0, look.hemisphere.intensity);
	const ambient = Math.max(0, look.ambient) / Math.PI;
	const upper = (el: number): [number, number, number] => {
		const t = Math.min(1, Math.max(0, Math.sin(Math.max(0, el))));
		const color = mix(look.horizon, look.zenith, t);
		return [
			color[0] * intensity + ambient,
			color[1] * intensity + ambient,
			color[2] * intensity + ambient,
		];
	};
	const ground: [number, number, number] = [
		look.ground[0] * intensity + ambient,
		look.ground[1] * intensity + ambient,
		look.ground[2] * intensity + ambient,
	];
	const data = new Float32Array(WIDTH * HEIGHT * 3);
	const half = HEIGHT / 2;
	for (let y = 0; y < HEIGHT; y++) {
		const el = fieldRowElevation((y + 0.5) / HEIGHT);
		const color = y >= half ? upper(el) : ground;
		for (let x = 0; x < WIDTH; x++) {
			const at = (y * WIDTH + x) * 3;
			data[at] = color[0];
			data[at + 1] = color[1];
			data[at + 2] = color[2];
		}
	}
	const top = upper(Math.PI / 2);
	const horizon = upper(0);
	const skyIrradiance: Vec3 = [
		Math.PI * 0.5 * (top[0] + horizon[0]),
		Math.PI * 0.5 * (top[1] + horizon[1]),
		Math.PI * 0.5 * (top[2] + horizon[2]),
	];
	return {
		sky: {
			field: {
				layout: SKY_FIELD_LAYOUT,
				width: WIDTH,
				height: HEIGHT,
				profileKey: 'stylized',
				observerHeightMeters: 0,
				frame: { up: [0, 1, 0], north: [0, 0, -1], east: [1, 0, 0] },
				sourcesKey: 'stylized',
				recipeKey: 'stylized',
				data,
			},
		},
		skyIrradiance,
		key: JSON.stringify(source),
	};
}
