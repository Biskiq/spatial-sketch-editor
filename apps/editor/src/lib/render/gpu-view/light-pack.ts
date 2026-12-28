/** WS8 · lamps, sun and sky as the GPU view reads them, with the chances `transport/lights.ts` gives them. */
import type { LightSet } from '../transport/lights';
import type { DiffuseSources } from '../diffuse/types';
import { airRows, scatterRows } from './air-pack';
import { profileRows } from './profile-pack';
import { SKY_COLUMNS, SKY_ROWS } from '../transport/sky-sampler';

/** Groups of four floats of one light. */
export const LIGHT_ROWS = 5;
export const LIGHT_KIND = { sky: 0, distant: 1, point: 2, rect: 3 } as const;

export type PackedLights = {
	/** Far lights, then near ones; then the sky's chances and its picture, and last the air. */
	readonly rows: Float32Array;
	readonly far: number;
	readonly near: number;
	/** Where the sky's table and picture begin, in groups of four, after the lights. */
	readonly skyTable: number;
	readonly skyImage: number;
	readonly skyWidth: number;
	readonly skyHeight: number;
};

export function packLights(sources: DiffuseSources, set: LightSet): PackedLights {
	const rows: number[] = [];
	const profiles: { readonly at: number; readonly table: Float32Array }[] = [];
	const isNear = (kind: string) => kind === 'point' || kind === 'rect';
	const ordered = [
		...set.lights.filter((l) => !isNear(l.kind)),
		...set.lights.filter((l) => isNear(l.kind)),
	];
	const far = ordered.filter((l) => !isNear(l.kind)).length;
	for (const light of ordered) {
		const kind = LIGHT_KIND[light.kind];
		const chance = set.farChance(light.key);
		if (light.kind === 'sky')
			rows.push(kind, chance, light.sampler.table().share, 0, ...new Array<number>(16).fill(0));
		else if (light.kind === 'distant')
			rows.push(
				kind,
				chance,
				light.cloud ? 1 : 0,
				0,
				...light.cone.direction,
				0,
				...light.radiance,
				0,
				...new Array<number>(8).fill(0),
			);
		else if (light.kind === 'point') {
			const { position, intensity, decay, range, cone, shadow, profile } = light.light;
			// Where its table begins is known once all lights are there.
			if (profile) profiles.push({ at: rows.length + 18, table: profileRows(profile) });
			rows.push(
				kind,
				0,
				shadow === false ? 0 : 1,
				0,
				...position,
				decay ?? 2,
				...intensity,
				range ?? 0,
			);
			rows.push(
				...(cone
					? [...cone.axis, cone.cosOuter, cone.cosInner, 1, 0, 0]
					: new Array<number>(8).fill(0)),
			);
		} else {
			const { center, u, v } = light.emitter;
			rows.push(
				kind,
				0,
				light.shadow ? 1 : 0,
				0,
				...center,
				0,
				...light.radiance,
				0,
				...u,
				0,
				...v,
				0,
			);
		}
	}
	for (const { at, table } of profiles) {
		rows[at] = rows.length / 4;
		for (const value of table) rows.push(value);
	}
	const skyTable = rows.length / 4;
	const sky = ordered.find((l) => l.kind === 'sky');
	const field = sources.sky?.field;
	if (sky && field) {
		const table = sky.sampler.table();
		for (let i = 0; i < SKY_COLUMNS * SKY_ROWS; i++)
			rows.push(table.cumulative[i]!, table.density[i]!);
	}
	const skyImage = rows.length / 4;
	const image = field ? field.width * field.height + 3 : 0;
	const air = airRows({ fog: sources.fog, weather: field?.weather });
	const scatter = scatterRows(sources);
	const packed = new Float32Array(rows.length + image * 4 + air.length + scatter.length);
	packed.set(rows);
	packed.set(air, rows.length + image * 4);
	packed.set(scatter, rows.length + image * 4 + air.length);
	if (field) {
		packed.set(
			[...field.frame.east, 0, ...field.frame.up, 0, ...field.frame.north, 0],
			rows.length,
		);
		for (let i = 0; i < field.width * field.height; i++)
			packed.set(field.data.subarray(3 * i, 3 * i + 3), rows.length + 12 + 4 * i);
	}
	return {
		rows: packed,
		far,
		near: ordered.length - far,
		skyTable,
		skyImage,
		skyWidth: field?.width ?? 0,
		skyHeight: field?.height ?? 0,
	};
}
