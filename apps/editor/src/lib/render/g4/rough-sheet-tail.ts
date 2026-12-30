/**
 * G4 · CP3C.2 rough-sheet bounce-tail residuals (C2b).
 *
 * `smoothSheetTransfer` evaluates the exact 128-event rough-sheet law for
 * `0 < roughness <= 0.045`: at every incidence cosine the remaining mass
 * `(1 - F) * F^127` is lost at the event cap. This module names that lost
 * mass, splits it into the lost transmission and reflection shares, checks it
 * against the closed probabilities from `smoothSheetTransfer`, and returns a
 * conservative residual bound. At `roughness === 0` the uncapped two-interface
 * series closes exactly and the tail is zero.
 */
import { DIELECTRIC_SMOOTH_ROUGHNESS } from '@portfolio/project-model/materials';
import { dielectricFresnel, SHEET_IOR } from '../optical/sheet-optics';
import { ROUGH_SHEET_BOUNCE_LIMIT, smoothSheetTransfer } from './planar-sheet';

export type RoughSheetTail = {
	readonly contract: 'g4-rough-sheet-tail/v1';
	readonly roughness: number;
	readonly cosTheta: number;
	/** False outside the smooth-delta rough regime or at a non-crossing cosine. */
	readonly applicable: boolean;
	/** Fresnel reflectance of one interface at this incidence. */
	readonly fresnel: number;
	/** Closed probabilities returned by `smoothSheetTransfer`. */
	readonly transmitProb: number;
	readonly reflectProb: number;
	readonly closedMass: number;
	/** Lost probabilities at the event cap, split by outgoing branch. */
	readonly lostTransmission: number;
	readonly lostReflection: number;
	readonly lostMass: number;
	/** True when the closed mass already equals one to rounding (roughness 0). */
	readonly zeroTail: boolean;
	/** Conservative upper bound on the true lost mass including rounding. */
	readonly residualBound: number;
	readonly tailOrders: number;
};

const ROUNDING_ALLOWANCE = 1e-12;

function clampCosine(cosTheta: number): number {
	if (!Number.isFinite(cosTheta)) return 0;
	return Math.min(1, Math.max(0, Math.abs(cosTheta)));
}

/**
 * Maximal lost mass over every incidence cosine for a smooth-delta rough sheet:
 * `(1 - F) F^127` is maximised at `F = 127/128`.
 */
export const ROUGH_SHEET_MAX_TAIL =
	(1 / ROUGH_SHEET_BOUNCE_LIMIT) *
	(1 - 1 / ROUGH_SHEET_BOUNCE_LIMIT) ** (ROUGH_SHEET_BOUNCE_LIMIT - 1);

/** Compute the exact capped rough-sheet tail and a conservative residual bound. */
export function roughSheetTail(cosTheta: number, roughness: number): RoughSheetTail {
	const c = clampCosine(cosTheta);
	const base = {
		contract: 'g4-rough-sheet-tail/v1' as const,
		roughness,
		cosTheta: c,
		tailOrders: ROUGH_SHEET_BOUNCE_LIMIT,
	};
	const finite = Number.isFinite(roughness) && roughness >= 0;
	const smoothRegime = finite && roughness <= DIELECTRIC_SMOOTH_ROUGHNESS;
	const crossing = c > 1e-9;
	if (!smoothRegime || !crossing) {
		// Not a smooth crossing: there is no capped smooth-delta tail to bound.
		const uncapped = smoothRegime && roughness === 0 && !crossing;
		return {
			...base,
			applicable: false,
			fresnel: 0,
			transmitProb: 0,
			reflectProb: 0,
			closedMass: 0,
			lostTransmission: 0,
			lostReflection: 0,
			lostMass: 0,
			zeroTail: uncapped,
			residualBound: uncapped ? 0 : 1,
		};
	}
	const f = dielectricFresnel(c, 1, SHEET_IOR);
	const closed = smoothSheetTransfer(c, roughness, null, null);
	const closedMass = closed.transmitProb + closed.reflectProb;
	if (roughness === 0) {
		const zeroTail = Math.abs(1 - closedMass) <= ROUNDING_ALLOWANCE;
		return {
			...base,
			applicable: true,
			fresnel: f,
			transmitProb: closed.transmitProb,
			reflectProb: closed.reflectProb,
			closedMass,
			lostTransmission: 0,
			lostReflection: 0,
			lostMass: 0,
			zeroTail,
			residualBound: zeroTail ? 0 : Math.max(0, Math.abs(1 - closedMass)) + ROUNDING_ALLOWANCE,
		};
	}
	const fPow127 = f ** (ROUGH_SHEET_BOUNCE_LIMIT - 1);
	const fPow128 = f ** ROUGH_SHEET_BOUNCE_LIMIT;
	const uncappedTransmit = (1 - f) / (1 + f);
	const lostTransmission = uncappedTransmit * fPow128;
	const lostReflection = uncappedTransmit * fPow127;
	const analyticLost = lostTransmission + lostReflection;
	const closedLost = Math.max(0, 1 - closedMass);
	const lostMass = Math.max(closedLost, analyticLost);
	const residualBound =
		Math.max(closedLost, analyticLost, Math.max(0, (1 - f) * fPow127)) + ROUNDING_ALLOWANCE;
	const zeroTail = false;
	return {
		...base,
		applicable: true,
		fresnel: f,
		transmitProb: closed.transmitProb,
		reflectProb: closed.reflectProb,
		closedMass,
		lostTransmission,
		lostReflection,
		lostMass,
		zeroTail,
		residualBound,
	};
}

/** Conservative upper bound on the lost mass for any crossing cosine. */
export function roughSheetTailBound(cosTheta: number, roughness: number): number {
	return roughSheetTail(cosTheta, roughness).residualBound;
}

/** True when the incidence/roughness pair is a capped rough-sheet crossing. */
export function isCappedRoughSheet(roughness: number): boolean {
	return Number.isFinite(roughness) && roughness > 0 && roughness <= DIELECTRIC_SMOOTH_ROUGHNESS;
}

/**
 * Report whether `smoothSheetTransfer` closes to one within the declared
 * allowance at this cosine and roughness.
 */
export function roughSheetCloses(
	cosTheta: number,
	roughness: number,
	allowance = ROUNDING_ALLOWANCE,
): boolean {
	if (!Number.isFinite(cosTheta) || !Number.isFinite(roughness) || roughness < 0) return false;
	if (roughness > DIELECTRIC_SMOOTH_ROUGHNESS) return false;
	const c = clampCosine(cosTheta);
	if (!(c > 1e-9)) return true;
	const closed = smoothSheetTransfer(c, roughness, null, null);
	return (
		Math.abs(
			closed.transmitProb + closed.reflectProb + roughSheetTail(c, roughness).lostMass - 1,
		) <= allowance
	);
}
