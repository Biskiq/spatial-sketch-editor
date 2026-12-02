/**
 * The Light Card's everyday-row mappings (Light & Sky rev 4, §3 Spec · Card rows).
 *
 * Brightness is a log slider `s ∈ [−3, 3]` with `intensity = π·2^s` and soft
 * detents at ¼×…4×. White is the warmth ramp with detents at its five names.
 * Beam is one dual-scrub row, linear in half-angle from 0 at the centre to 80°
 * at each end; its notches set the full-brightness half-angle `c`, written as
 * `penumbra = 1 − c/angle`. Reach is a log slider over 0.5…50 m whose last
 * tenth is Unlimited. Every function here is pure; the Card writes only on a
 * drag or a key, never on open.
 */
import { LIGHT_INTENSITY_REFERENCE } from '$lib/authoring/look/light-units';
import {
	LOCAL_SHADOW_REACH_MAX,
	LOCAL_SHADOW_REACH_MIN,
	LOCAL_SHADOW_SPOT_MAX_HALF_ANGLE,
	LOCAL_SHADOW_SPOT_MIN_HALF_ANGLE,
	localShadowProjection,
	type LocalShadowRefusal,
} from '$lib/light/projection';

const clamp = (value: number, low: number, high: number): number =>
	Math.min(high, Math.max(low, value));

/* ---------- Brightness ---------- */

export const CARD_BRIGHTNESS_MIN = -3;
export const CARD_BRIGHTNESS_MAX = 3;
const BRIGHTNESS_DETENTS = [-2, -1, 0, 1, 2] as const;

/** The slider ticks: ¼×, ½×, 1× (major), 2×, 4×. */
export const CARD_BRIGHTNESS_TICKS = [
	{ value: -2, label: '¼×' },
	{ value: -1, label: '½×' },
	{ value: 0, label: '1×', major: true },
	{ value: 1, label: '2×' },
	{ value: 2, label: '4×' },
] as const;

/** The stored intensity's slider position, or `null` when it pins at an end (0 included). */
export function brightnessTrackValue(intensity: number): number | null {
	if (!(Number.isFinite(intensity) && intensity > 0)) return null;
	const s = Math.log2(intensity / LIGHT_INTENSITY_REFERENCE);
	return s >= CARD_BRIGHTNESS_MIN && s <= CARD_BRIGHTNESS_MAX ? s : null;
}

/** Where a pinned thumb sits: the low end for 0 and small values, the high end above 8×. */
export function brightnessPinnedEnd(intensity: number): number {
	return Number.isFinite(intensity) && intensity > LIGHT_INTENSITY_REFERENCE
		? CARD_BRIGHTNESS_MAX
		: CARD_BRIGHTNESS_MIN;
}

/** A slider value with the ±0.08-stop detents; Alt skips them. */
export function snapBrightnessTrack(value: number, skip = false): number {
	const s = clamp(value, CARD_BRIGHTNESS_MIN, CARD_BRIGHTNESS_MAX);
	if (skip) return s;
	for (const stop of BRIGHTNESS_DETENTS) if (Math.abs(s - stop) <= 0.08) return stop;
	return s;
}

export function intensityForTrack(value: number): number {
	return LIGHT_INTENSITY_REFERENCE * 2 ** clamp(value, CARD_BRIGHTNESS_MIN, CARD_BRIGHTNESS_MAX);
}

/** "1×", "2.83×", "12×", "Off · 0×". */
export function cardBrightnessText(intensity: number): string {
	if (!(Number.isFinite(intensity) && intensity > 0)) return 'Off · 0×';
	const multiple = intensity / LIGHT_INTENSITY_REFERENCE;
	return `${Number(multiple.toPrecision(multiple >= 10 ? 2 : 3))}×`;
}

/* ---------- White (warmth ramp) ---------- */

const WARMTH_DETENTS = [-100, -50, 0, 50, 100] as const;

/** Only Candle, Neutral and Sky are labelled: five labels collide at 252 px. */
export const CARD_WARMTH_TICKS = [
	{ value: -100, label: 'Candle', align: 'start' },
	{ value: 0, label: 'Neutral' },
	{ value: 100, label: 'Sky', align: 'end' },
] as const;

export function snapWarmthTrack(value: number, skip = false): number {
	const w = clamp(value, -100, 100);
	if (skip) return w;
	for (const stop of WARMTH_DETENTS) if (Math.abs(w - stop) <= 6) return stop;
	return w;
}

/* ---------- Beam (Spot) ---------- */

/** The track's half-angle at each end, in degrees. */
export const BEAM_TRACK_HALF_DEGREES = 80;
const BEAM_WIDTH_DETENTS = [15, 30, 45, 60, 90] as const;
const SOFT_DETENTS = [0, 0.5, 1] as const;

/** The full width (°) for a pointer at `distance` (0 centre … 1 track end); detents ±1.5°. */
export function beamWidthForTrack(distance: number, skip = false): number {
	let width = clamp(2 * distance * BEAM_TRACK_HALF_DEGREES, 2, 2 * BEAM_TRACK_HALF_DEGREES);
	if (!skip) for (const stop of BEAM_WIDTH_DETENTS) if (Math.abs(width - stop) <= 1.5) width = stop;
	return width;
}

/**
 * The penumbra for a notch at `distance` (0…1 of the track) under a beam of
 * `halfDegrees`: the notch marks the full-brightness half-angle `c`.
 */
export function penumbraForTrack(distance: number, halfDegrees: number, skip = false): number {
	const half = Math.min(halfDegrees, BEAM_TRACK_HALF_DEGREES);
	if (!(half > 0)) return 0;
	const core = clamp(distance * BEAM_TRACK_HALF_DEGREES, 0, half);
	let penumbra = clamp(1 - core / half, 0, 1);
	if (!skip)
		for (const stop of SOFT_DETENTS) if (Math.abs(penumbra - stop) <= 0.03) penumbra = stop;
	return penumbra;
}

/** Thumb and notch positions, −1…1 from the centre, for a stored beam. */
export function beamTrackPositions(
	halfDegrees: number,
	penumbra: number,
): {
	readonly edge: number;
	readonly core: number;
	readonly pinned: boolean;
} {
	const half = Math.min(halfDegrees, BEAM_TRACK_HALF_DEGREES);
	return {
		edge: half / BEAM_TRACK_HALF_DEGREES,
		core: (half * (1 - clamp(penumbra, 0, 1))) / BEAM_TRACK_HALF_DEGREES,
		pinned: halfDegrees > BEAM_TRACK_HALF_DEGREES,
	};
}

/** "36° wide · 40% soft". */
export function cardBeamText(halfDegrees: number, penumbra: number): string {
	return `${Math.round(2 * halfDegrees)}° wide · ${Math.round(clamp(penumbra, 0, 1) * 100)}% soft`;
}

/* ---------- Reach (Point) ---------- */

/** log10 metres: 0.5 m … 50 m, then the Unlimited tenth from `cut` to `infinity`. */
export const REACH_TRACK = {
	min: Math.log10(0.5),
	max: Math.log10(50),
	cut: 1.8,
	infinity: 1.95,
} as const;

export const CARD_REACH_TICKS = [
	{ value: REACH_TRACK.min, label: '0.5', align: 'start' },
	{ value: Math.log10(2), label: '2' },
	{ value: Math.log10(5), label: '5' },
	{ value: Math.log10(20), label: '20' },
	{ value: REACH_TRACK.infinity, label: '∞', align: 'end' },
] as const;

/** The stored reach on the track; `pinned` marks a hollow thumb (out of range, or legacy 0). */
export function reachTrackValue(range: number | undefined): {
	readonly value: number;
	readonly pinned: boolean;
} {
	if (range === undefined) return { value: REACH_TRACK.infinity, pinned: false };
	if (!(range > 0)) return { value: REACH_TRACK.infinity, pinned: true };
	if (range < 0.5) return { value: REACH_TRACK.min, pinned: true };
	if (range > 50) return { value: REACH_TRACK.max, pinned: true };
	return { value: Math.log10(range), pinned: false };
}

/** A track value's reach; `null` is Unlimited (the range is omitted). */
export function reachForTrack(value: number): number | null {
	if (value > REACH_TRACK.cut) return null;
	return 10 ** clamp(value, REACH_TRACK.min, REACH_TRACK.max);
}

/** "4.0 m", "12 m", "Unlimited", "Unlimited · stored 0". */
export function cardReachText(range: number | undefined): string {
	if (range === undefined) return 'Unlimited';
	if (!(range > 0)) return 'Unlimited · stored 0';
	return `${range.toFixed(range < 10 ? 1 : 0)} m`;
}

/* ---------- Shadow projection ---------- */

/** The authored light fields the projection rule reads; no fixture association. */
export type CardShadowLight = {
	readonly light: 'point' | 'spot';
	readonly range?: number;
	readonly angle?: number;
	readonly castShadow: boolean;
};

/**
 * Why a requested local shadow has no finite projection, or null when it has one.
 * The Card shows this beside the existing Shadow toggle; it never edits Reach or
 * Beam, and the light keeps illuminating exactly as authored.
 */
export function cardShadowRefusal(light: CardShadowLight): LocalShadowRefusal | null {
	if (!light.castShadow) return null;
	const projection = localShadowProjection({
		kind: light.light,
		distance: light.range ?? 0,
		angle: light.angle,
	});
	return projection.kind === 'refused' ? projection.reason : null;
}

/** The one-line reason shown under the Shadow row, or null. */
export function cardShadowReason(light: CardShadowLight): string | null {
	const refusal = cardShadowRefusal(light);
	if (refusal === null) return null;
	if (refusal === 'reach-out-of-range') {
		return `Shadow unavailable: Reach is outside ${LOCAL_SHADOW_REACH_MIN}–${LOCAL_SHADOW_REACH_MAX.toLocaleString('en-US')} m. The light and Reach are unchanged.`;
	}
	return `Shadow unavailable: Beam half-angle is outside ${(LOCAL_SHADOW_SPOT_MIN_HALF_ANGLE * 180) / Math.PI}°–${(LOCAL_SHADOW_SPOT_MAX_HALF_ANGLE * 180) / Math.PI}°. The light and Beam are unchanged.`;
}

/* ---------- Foot ---------- */

/** The foot summary: `36° · 1× · shadow` for a Spot, `4.0 m · 1×` for a Point. */
export function cardSummary(
	light:
		| {
				readonly light: 'spot';
				readonly angleDegrees: number;
				readonly intensity: number;
				readonly castShadow: boolean;
		  }
		| { readonly light: 'point'; readonly range: number | undefined; readonly intensity: number },
): string {
	const brightness = cardBrightnessText(light.intensity);
	if (light.light === 'spot') {
		return `${Math.round(2 * light.angleDegrees)}° · ${brightness} · ${light.castShadow ? 'shadow' : 'no shadow'}`;
	}
	const reach =
		light.range === undefined || !(light.range > 0) ? '∞' : `${light.range.toFixed(1)} m`;
	return `${reach} · ${brightness}`;
}

/** A tick's left offset along a track from `min` to `max`, as a CSS percentage. */
export function trackPercent(value: number, min: number, max: number): string {
	return `${(((value - min) / (max - min)) * 100).toFixed(2)}%`;
}

/* ----- One Card track's handlers, shared by the rows and their parts ----- */

export type CardTrackTick = {
	readonly value: number;
	readonly label: string;
	readonly major?: boolean;
	readonly align?: 'start' | 'end';
};

export type CardTrackSteps = {
	readonly step: number;
	readonly big: number;
	readonly min: number;
	readonly max: number;
};

/** The value one key moves a track to (Shift for a big step, Home/End), or null. */
export function cardTrackKeyValue(
	key: string,
	shift: boolean,
	current: number,
	steps: CardTrackSteps,
): number | null {
	let next: number | null = null;
	if (key === 'ArrowRight' || key === 'ArrowUp') next = current + (shift ? steps.big : steps.step);
	else if (key === 'ArrowLeft' || key === 'ArrowDown')
		next = current - (shift ? steps.big : steps.step);
	else if (key === 'Home') next = steps.min;
	else if (key === 'End') next = steps.max;
	return next === null ? null : Math.min(steps.max, Math.max(steps.min, next));
}

/**
 * How a Card part writes: a pointer press starts a drag (Alt skips detents),
 * input previews, change writes once, and a key writes one step.
 */
export type CardTrackWriter = {
	readonly skipDetents: () => boolean;
	readonly down: (event: PointerEvent) => void;
	readonly input: (update: Record<string, unknown>) => void;
	readonly change: (update: Record<string, unknown>) => void;
	readonly key: (
		event: KeyboardEvent,
		current: number,
		steps: CardTrackSteps,
		write: (value: number) => Record<string, unknown>,
	) => void;
	readonly preview: (update: Record<string, unknown> | null) => void;
	readonly commit: (update: Record<string, unknown>) => void;
};
