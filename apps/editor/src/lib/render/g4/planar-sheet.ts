/**
 * G4 · CP3C.2 shared thin-sheet law and planar eligibility.
 *
 * This module is the single owner of the smooth-delta sheet transfer and the
 * admission rule used by planar discovery, the guarded forward walker and
 * reverse receiver gather. Keeping it small avoids a dependency cycle with the
 * planar support/dispatch modules.
 */
import { fresnelDielectricSided, isSmoothDielectric } from '@portfolio/project-model/materials';
import type { Rgb } from '../diffuse/types';
import { SHEET_IOR } from '../optical/sheet-optics';
import type { Interface } from '../optics/types';
import { tintSpectralRgb } from './forward-scattering';

/** Matches `MAX_ROUGH_SHEET_BOUNCES` in `forward-scattering.ts` and `wgsl/sheet.ts`. */
export const ROUGH_SHEET_BOUNCE_LIMIT = 128;

/**
 * Exact smooth-delta thin-sheet transfer matching the actual production sheet
 * law at `roughness <= 0.045`.
 *
 * `roughness === 0` is the uncapped two-interface series shared by
 * `sheet-optics.ts`, `scatterForwardSheet` and WGSL `crossSheet`/`sheetReturn`:
 * `T = (1 - F) / (1 + F)`, `R = 2F / (1 + F)`.
 *
 * `0 < roughness <= 0.045` goes through `sampleDielectric`/`crossRough`, whose
 * loop has `ROUGH_SHEET_BOUNCE_LIMIT = 128` events. At bounce 0 (entry),
 * probability `F` reflects; `1 - F` enters glass. Inside glass, each exit hit
 * reflects with identical Fresnel `F` and transmits with `1 - F`. Even bounce
 * indices `2k` inside glass (`k = 0..63`, bounce index `2k + 1 <= 127`) transmit
 * in the exact incident direction; odd internal bounce indices (`2k + 1`, bounce
 * index `2k + 2 <= 126`) exit back along the reflected direction. The remainder
 * `(1 - F) F^127` is lost at the cap, so both branches match the point law.
 */
export function smoothSheetTransfer(
	cosTheta: number,
	roughness: number,
	sheetColour: readonly [number, number, number] | null,
	lambdaNm: number | null,
): {
	readonly smooth: boolean;
	readonly transmitProb: number;
	readonly reflectProb: number;
	readonly filter: Rgb;
	readonly transmitWeight: Rgb;
} {
	const smooth =
		Number.isFinite(roughness) &&
		roughness >= 0 &&
		isSmoothDielectric({ eta: SHEET_IOR, roughness });
	const c = Math.min(1, Math.max(0, Math.abs(cosTheta)));
	if (!smooth || !(c > 1e-9)) {
		return {
			smooth,
			transmitProb: 0,
			reflectProb: 0,
			filter: [1, 1, 1],
			transmitWeight: [0, 0, 0],
		};
	}
	const f = fresnelDielectricSided(c, SHEET_IOR);
	if (f >= 1) {
		return {
			smooth: true,
			transmitProb: 0,
			reflectProb: 1,
			filter: [1, 1, 1],
			transmitWeight: [0, 0, 0],
		};
	}
	let transmitProb: number;
	let reflectProb: number;
	if (roughness === 0) {
		const denom = 1 + f;
		transmitProb = (1 - f) / denom;
		reflectProb = (2 * f) / denom;
	} else {
		// Exact geometric sums for `bounce = 0 .. ROUGH_SHEET_BOUNCE_LIMIT - 1`:
		// Transmitted at bounce = 1, 3, ..., 127 (64 terms): (1 - f)^2 * sum_{k=0}^{63} f^{2k}
		// Reflected at bounce = 0 plus 2, 4, ..., 126 (63 internal terms): f + (1 - f)^2 * f * sum_{k=0}^{62} f^{2k}
		const denom = 1 + f;
		const fPow128 = f ** ROUGH_SHEET_BOUNCE_LIMIT;
		const fPow126 = f ** (ROUGH_SHEET_BOUNCE_LIMIT - 2);
		transmitProb = ((1 - f) / denom) * (1 - fPow128);
		reflectProb = f + (((1 - f) * f) / denom) * (1 - fPow126);
	}
	const filter = sheetColour ? tintSpectralRgb(sheetColour, lambdaNm) : ([1, 1, 1] as Rgb);
	const transmitWeight: Rgb = [
		transmitProb * filter[0],
		transmitProb * filter[1],
		transmitProb * filter[2],
	];
	return {
		smooth: true,
		transmitProb: Math.max(0, transmitProb),
		reflectProb: Math.max(0, reflectProb),
		filter,
		transmitWeight,
	};
}

/** Why a thin sheet is or is not eligible for the frozen planar dispatch. */
export type PlanarSheetEligibility =
	| { readonly eligible: true; readonly roughness: number }
	| {
			readonly eligible: false;
			readonly reason:
				| 'not-thin-sheet'
				| 'invalid-roughness'
				| 'roughness-above-smooth'
				| 'missing-sheet-colour';
	  };

/**
 * Production eligibility for a planar sheet word. Reachable qualified panes always
 * carry `sheetColour` (capture supplies it), so the Fresnel planar helper is exact
 * for them at `0 <= roughness <= 0.045`. A constant-transmission sheet without a
 * colour filter follows `scatterForwardSheet`'s constant law instead, not the
 * Fresnel series, and therefore stays with the general point owner.
 */
export function planarSheetEligibility(
	surface: Interface | null | undefined,
): PlanarSheetEligibility {
	if (!surface || surface.kind !== 'thin-sheet') {
		return { eligible: false, reason: 'not-thin-sheet' };
	}
	const roughness = surface.roughness;
	if (!Number.isFinite(roughness) || roughness < 0) {
		return { eligible: false, reason: 'invalid-roughness' };
	}
	if (!isSmoothDielectric({ eta: SHEET_IOR, roughness })) {
		return { eligible: false, reason: 'roughness-above-smooth' };
	}
	if (!surface.sheetColour) {
		return { eligible: false, reason: 'missing-sheet-colour' };
	}
	return { eligible: true, roughness };
}

export const isPlanarSheetEligible = (surface: Interface | null | undefined): boolean =>
	planarSheetEligibility(surface).eligible;
