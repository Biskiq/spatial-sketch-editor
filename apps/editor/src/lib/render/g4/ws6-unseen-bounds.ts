/**
 * WS6 · the most light that a stratum can hold in which no sample found any.
 *
 * A caster that no path of a source showed is not proven dark. These bounds say what may have been
 * missed, and never change the verdict: such a stratum stays sparse, and the solve limited.
 *
 * - `blocked`: receivers gather through a sheet only what reaches it in a straight line, and opaque
 *   surfaces are proven to cover it from the whole source. That light is zero.
 * - `through-sheet`: no more passes a sheet than falls on it when nothing shades it. The receivers get
 *   it at once and again off one surface.
 * - `no-hit`: `n` independent roots, none of which left light, put the chance of one that does below
 *   `ln(1 / 0.05) / n`, with 95% confidence. It holds for roots split among aims in fixed numbers too.
 *   No root leaves more than its launch weight, raised by each roulette it may survive, at each bounce.
 *
 * All values are light on the receivers, per channel, as the sums of a solve hold it at its own gains.
 */
import type { Rgb } from '../diffuse/types';
import type { FlatSheet } from '../optics/flat-sheet';
import { LAMBDA_PDF } from '../transport/spectrum';
import type { AdmittedForwardSource } from './forward-source-admission';
import { pathShares, type PathBudget } from './path-budgets';
import { WAVELENGTH_NODES, wavelengthTables } from './wavelength-lanes';

export type Ws6UnseenBound = {
	readonly kind: 'blocked' | 'through-sheet' | 'no-hit';
	readonly flux: Rgb;
	/** 1 where geometry proves the bound. */
	readonly confidence: number;
};

const MISS = 0.05;
/** The most that one survived roulette multiplies a path by which still carries its share. */
const ROULETTE_GAIN = 1 / 0.95;

/** The most that a bundle of `lanes` wavelengths of this light, however absorbed, adds to each channel. */
export function largestBundle(light: Rgb, lanes: number): Rgb {
	const { basis, dual } = wavelengthTables();
	const apart = WAVELENGTH_NODES / lanes;
	const most: [number, number, number] = [0, 0, 0];
	for (let first = 0; first < apart; first++)
		for (let c = 0; c < 3; c++) {
			let sum = 0;
			for (let node = first; node < WAVELENGTH_NODES; node += apart) {
				let value = 0;
				for (let k = 0; k < 3; k++) value += basis[node * 3 + k]! * light[k]!;
				sum += Math.abs(dual[node * 3 + c]! * value);
			}
			most[c] = Math.max(most[c]!, sum / (lanes * LAMBDA_PDF));
		}
	return most;
}

/** What a sheet that receivers gather through may hold; null when nothing bounds it. */
export function unseenSheetBound(
	source: AdmittedForwardSource,
	sheet: FlatSheet,
	blocked: boolean,
): Ws6UnseenBound | null {
	if (source.kind !== 'distant') return null;
	if (blocked) return { kind: 'blocked', flux: [0, 0, 0], confidence: 1 };
	const { direction, angularRadius } = source.cone;
	const cos = Math.abs(sheet.normal.reduce((sum, n, k) => sum + n * direction[k]!, 0));
	// The whole cone at its steepest, received twice.
	const facing = 2 * sheet.area * Math.min(1, cos + Math.sin(angularRadius));
	const flux = source.irradiance.map((value) => value * facing) as [number, number, number];
	return { kind: 'through-sheet', flux, confidence: 1 };
}

/** What a caster may hold that none of `roots` photons showed; null when a root has no known limit. */
export function unseenCasterBound(input: {
	readonly source: AdmittedForwardSource;
	readonly roots: number;
	readonly pathBudget: PathBudget | undefined;
	readonly lanes: number;
	readonly maxBounces: number;
	readonly rouletteStartBounce: number;
}): Ws6UnseenBound | null {
	const { source, roots, pathBudget, lanes, maxBounces, rouletteStartBounce } = input;
	if (!pathBudget || !(roots > 0)) return null;
	const power = launchPower(source);
	if (!power) return null;
	const roulettes = Math.max(0, maxBounces - rouletteStartBounce + 1);
	const most = (ROULETTE_GAIN ** roulettes * maxBounces) / pathShares(pathBudget)[0]!;
	const chance = -Math.log(MISS) / roots;
	const flux = largestBundle(power, lanes).map((value) => value * most * chance);
	return {
		kind: 'no-hit',
		flux: flux as [number, number, number],
		confidence: 1 - MISS,
	};
}

/** Emission over the density of a root that starts anywhere, where that is the same for every one. */
function launchPower(source: AdmittedForwardSource): Rgb | null {
	if (source.kind !== 'point') return null;
	const { intensity, decay, profile } = source.light;
	// Profiles have a proposal of their own, and other decays grow with distance.
	if (profile || (decay ?? 2) !== 2) return null;
	return intensity.map((value) => value * 4 * Math.PI) as [number, number, number];
}
