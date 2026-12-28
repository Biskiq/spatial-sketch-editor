/** G4 · fog and clouds as the GPU reads them (`wgsl/air.ts`). */
import type { DiffuseSources } from '../diffuse/types';
import type { Fog } from '../weather/bounds';
import { cloudTurn, type Weather } from '../weather/clouds';
import { AIR_ROWS } from './wgsl/air';

/** How many boxes of fog there are and where the clouds begin, then both. */
export function airRows({
	fog = [],
	weather,
}: {
	readonly fog?: Fog;
	readonly weather?: Pick<Weather, 'layer'>;
}): Float32Array {
	const cloud = AIR_ROWS.header + AIR_ROWS.fog * fog.length;
	const rows = new Float32Array(4 * (cloud + (weather ? AIR_ROWS.cloud : 0)));
	new Uint32Array(rows.buffer).set([fog.length, weather ? cloud : 0]);
	for (const [i, { center, density, halfSize, yaw }] of fog.entries())
		rows.set(
			[...center, density, ...halfSize, Math.cos(yaw), Math.sin(yaw)],
			4 * (AIR_ROWS.header + AIR_ROWS.fog * i),
		);
	if (weather) {
		const c = weather.layer;
		// The pattern repeats every 4096 m, which leaves single precision its digits.
		const [x, z] = [c.originX + c.phaseX, c.originZ + c.phaseZ].map((v) => v % 4096);
		rows.set([c.base, c.top - c.base, c.opticalDepth, c.coverage, x!, z!, cloudTurn(c)], 4 * cloud);
	}
	return rows;
}

/** What fog scatters towards the eye: the sky's even light, then colour and lean of each box. */
export function scatterRows({ fog, skyIrradiance }: DiffuseSources): Float32Array {
	const even = (skyIrradiance ?? [0, 0, 0]).map((e) => e / Math.PI);
	return Float32Array.from([...even, 0, ...(fog ?? []).flatMap(({ albedo, g }) => [...albedo, g])]);
}
