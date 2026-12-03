/**
 * T2 P6 — the finite projection domain of one local shadow.
 *
 * This is authored-light domain math, not renderer state: the Stage and the
 * Light Card must agree on whether a stored Reach/Beam can project a shadow, so
 * the rule lives outside the render tree and outside any adapter. It is pure and
 * reads no Scene or descriptor. The render descriptor derives its camera values
 * from here; the Card explains a refusal from the same result.
 */

/**
 * The finite projection domain of a local shadow (P6).
 *
 * These are camera limits, not Reach or Beam authoring limits: a stored value
 * outside them keeps its authored light and direct illumination.
 */
export const LOCAL_SHADOW_REACH_MIN = 0.0001;
export const LOCAL_SHADOW_REACH_MAX = 1_000_000;
/** An Unlimited (absent, or stored 0) Reach projects this far. */
export const LOCAL_SHADOW_UNLIMITED_FAR = 500;
/** The ordinary near plane never exceeds this, nor `far / 16`. */
export const LOCAL_SHADOW_NEAR_MAX = 0.5;
/** The near plane of an exact admitted fixture-and-emitter association. */
export const QUALIFIED_FIXTURE_SHADOW_NEAR_MAX = 0.02;
export const LOCAL_SHADOW_SPOT_MIN_HALF_ANGLE = (0.01 * Math.PI) / 180;
export const LOCAL_SHADOW_SPOT_MAX_HALF_ANGLE = (89 * Math.PI) / 180;

/** Why a requested local shadow has no finite projection. */
export type LocalShadowRefusal = 'reach-out-of-range' | 'spot-half-angle-out-of-range';

/** The derived shadow camera projection, or the reason there is none. */
export type LocalShadowProjection =
	| { readonly kind: 'projected'; readonly near: number; readonly far: number }
	| { readonly kind: 'refused'; readonly reason: LocalShadowRefusal };

/**
 * Derive the shadow camera of one local light.
 *
 * `distance` is the descriptor's Reach: `0` is Unlimited. Ordinary lights use a
 * 0.5 m near plane; only an exact admitted fixture-and-emitter association asks
 * for the 0.02 m rule, and only through `qualifiedFixture`.
 */
export function localShadowProjection(
	light: { readonly kind: 'point' | 'spot'; readonly distance: number; readonly angle?: number },
	options: { readonly qualifiedFixture?: boolean } = {},
): LocalShadowProjection {
	const { distance } = light;
	let far: number;
	if (!Number.isFinite(distance) || distance < 0) {
		return { kind: 'refused', reason: 'reach-out-of-range' };
	}
	if (distance === 0) {
		far = LOCAL_SHADOW_UNLIMITED_FAR;
	} else if (distance < LOCAL_SHADOW_REACH_MIN || distance > LOCAL_SHADOW_REACH_MAX) {
		return { kind: 'refused', reason: 'reach-out-of-range' };
	} else {
		far = distance;
	}
	if (light.kind === 'spot') {
		const angle = light.angle;
		if (
			angle === undefined ||
			!Number.isFinite(angle) ||
			angle < LOCAL_SHADOW_SPOT_MIN_HALF_ANGLE ||
			angle > LOCAL_SHADOW_SPOT_MAX_HALF_ANGLE
		) {
			return { kind: 'refused', reason: 'spot-half-angle-out-of-range' };
		}
	}
	const nearMax = options.qualifiedFixture
		? QUALIFIED_FIXTURE_SHADOW_NEAR_MAX
		: LOCAL_SHADOW_NEAR_MAX;
	return { kind: 'projected', near: Math.min(nearMax, far / 16), far };
}
