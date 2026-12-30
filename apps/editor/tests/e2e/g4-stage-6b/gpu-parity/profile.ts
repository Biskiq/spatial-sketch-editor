/** A made-up lamp that shines askew, to one side and hardly upwards, unlike in each of its two halves. */
import { integrateTable, PHOTOMETRIC_FORMAT } from '@portfolio/project-model/photometry';
import type { DiffuseLight } from '$lib/render/diffuse/types';

const vertical = [0, 20, 45, 80, 110, 180];
const horizontal = [0, 50, 90, 140, 180];
const candela = horizontal.map((c) =>
	vertical.map((g) => Math.round(1000 * Math.max(0.02, Math.cos((g * Math.PI) / 200)) * (1 + 0.6 * Math.cos((c * Math.PI) / 180)))),
);
const turn = (v: [number, number, number]) => {
	const [s, c] = [Math.sin(0.4), Math.cos(0.4)];
	const [x, y, z] = [c * v[0] - s * v[1], s * v[0] + c * v[1], v[2]];
	// The lamp hangs: its axis, local −Z, looks down, but for the tilt.
	return [x, z, -y] as [number, number, number];
};
const table = { format: PHOTOMETRIC_FORMAT, vertical, horizontal, candela, multiplier: 1, license: 'CC0-1.0' };
export const PROFILE = {
	table,
	integral: integrateTable(table),
	peak: Math.max(...candela.flat()),
	digest: 'askew',
	axes: [turn([1, 0, 0]), turn([0, 1, 0]), turn([0, 0, 1])],
} as unknown as NonNullable<Extract<DiffuseLight, { kind: 'point' }>['profile']>;
