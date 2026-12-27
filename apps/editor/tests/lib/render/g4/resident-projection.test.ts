import { describe, expect, it } from 'vitest';
import { checkProjection } from '$lib/render/g4/caustic-rhs';

/** Two patches over four cells, one cell in both, whose reflectance differs a lot. */
const cellAreas = [1, 2, 0.5, 1.5];
const pieces = [
	{ patch: 0, cell: 0, area: 1 },
	{ patch: 0, cell: 1, area: 0.75 },
	{ patch: 1, cell: 1, area: 1.25 },
	{ patch: 1, cell: 2, area: 0.5 },
	{ patch: 1, cell: 3, area: 1.5 },
];
const patchAreas = [1.75, 3.25];
const irradiance = Float32Array.from({ length: 12 }, (_, k) => 3 + 7 * Math.abs(Math.sin(k + 1)));
const rho = Float64Array.from({ length: 12 }, (_, k) => 0.05 + 0.9 * Math.abs(Math.cos(3 * k)));
const share = Float64Array.from(pieces, ({ patch, area }) => area / patchAreas[patch]!);
const rowPtr = Uint32Array.of(0, 2, 5);
const cellIdx = Uint32Array.from(pieces, ({ cell }) => cell);

/** What a device in single precision makes of it, with a reflectance of its own. */
function projected(rhoThere: ArrayLike<number> = rho, light: Float32Array = irradiance) {
	const f = Math.fround;
	const found = {
		rhs: new Float64Array(6),
		incident: new Float64Array(6),
		naiveProduct: new Float64Array(6),
	};
	for (let p = 0; p < 2; p++)
		for (let c = 0; c < 3; c++) {
			let [product, lit, mean] = [0, 0, 0];
			for (let e = rowPtr[p]!; e < rowPtr[p + 1]!; e++) {
				const k = 3 * cellIdx[e]! + c;
				const w = f(share[e]!);
				lit = f(lit + f(w * light[k]!));
				product = f(product + f(f(w * light[k]!) * f(rhoThere[k]!)));
				mean = f(mean + f(w * f(rhoThere[k]!)));
			}
			found.rhs[3 * p + c] = product;
			found.incident[3 * p + c] = lit;
			found.naiveProduct[3 * p + c] = f(lit * mean);
		}
	return found as never;
}
const check = (found: never) =>
	checkProjection({ rowPtr, cellIdx, exact: { share, rho }, irradiance, found, patchAreas, cellAreas });
const incidentOf = (found: never) => Array.from((found as { incident: Float64Array }).incident);

describe('what patches reflect of light that stayed on the GPU', () => {
	it('is what double precision makes of it, where cells reflect differently', () => {
		const passed = check(projected())!;
		expect(passed.worst).toBeLessThan(1e-6);
		expect(passed.productFlux.every((error) => error < 1e-6)).toBe(true);
		// The mean reflectance times the mean light is another number, so the check has something to tell apart.
		const { rhs, naiveProduct } = projected() as { rhs: Float64Array; naiveProduct: Float64Array };
		expect(Math.max(...rhs.map((v, k) => Math.abs(v / naiveProduct[k]! - 1)))).toBeGreaterThan(0.01);
	});

	it('is refused with a wrong reflectance, although the same light arrives', () => {
		const wrong = rho.slice();
		wrong[3] = wrong[3]! * 1.001;
		const found = projected(wrong);
		expect(incidentOf(found)).toEqual(incidentOf(projected()));
		expect(check(found)).toBeNull();
	});

	it('is refused when two cells have changed places, although all is reflected that should be', () => {
		// Of one patch what the other lost: no total tells.
		const found = projected() as { rhs: Float64Array };
		const moved = 0.01 * found.rhs[0]!;
		found.rhs[0] = found.rhs[0]! + moved / patchAreas[0]!;
		found.rhs[3] = found.rhs[3]! - moved / patchAreas[1]!;
		expect(check(found as never)).toBeNull();
	});

	it('is refused when it is not a number', () => {
		const found = projected() as { rhs: Float64Array };
		found.rhs[2] = Number.NaN;
		expect(check(found as never)).toBeNull();
	});
});
