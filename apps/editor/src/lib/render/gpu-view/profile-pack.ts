/** G4 · the table of a light with a measured profile as the GPU reads it (`wgsl/profile.ts`). */
import { photometricSymmetry } from '@portfolio/project-model/photometry';
import type { DiffuseLight } from '../diffuse/types';
import { PROFILE_HEAD } from './wgsl/profile';

type Profile = NonNullable<Extract<DiffuseLight, { kind: 'point' }>['profile']>;

const FOLD = { rotational: 0, none: 1, bilateral: 2, quadrant: 3 } as const;

/** Values are shares of the peak, as `profileFactor` gives them. */
export function profileRows({ table, peak, axes }: Profile): Float32Array<ArrayBuffer> {
	const { vertical, horizontal, candela } = table;
	const values = [
		...vertical,
		...horizontal,
		...candela.flat().map((value) => (peak > 0 ? value / peak : 0)),
	];
	const rows = new Float32Array(4 * (PROFILE_HEAD + Math.ceil(values.length / 4)));
	new Uint32Array(rows.buffer).set([
		vertical.length,
		horizontal.length,
		FOLD[photometricSymmetry(horizontal) ?? 'rotational'],
	]);
	for (const [i, axis] of axes.entries()) rows.set(axis, 4 * (i + 1));
	rows.set(values, 4 * PROFILE_HEAD);
	return rows;
}
