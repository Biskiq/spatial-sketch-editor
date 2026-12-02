/**
 * Light & Sky rev 4 §3 — the Light Card's everyday-row mappings.
 */
import { describe, expect, it } from 'vitest';
import {
	beamTrackPositions,
	beamWidthForTrack,
	brightnessPinnedEnd,
	brightnessTrackValue,
	cardBeamText,
	cardBrightnessText,
	cardReachText,
	cardShadowReason,
	cardShadowRefusal,
	cardSummary,
	intensityForTrack,
	penumbraForTrack,
	REACH_TRACK,
	reachForTrack,
	reachTrackValue,
	snapBrightnessTrack,
	snapWarmthTrack
} from '$lib/authoring/adapters/light/light-card-controls';
import { beamDiagram } from '$lib/authoring/adapters/light/light-beam-diagram';

describe('Brightness', () => {
	it('maps intensity = π·2^s and pins 0 and out-of-range values', () => {
		expect(brightnessTrackValue(Math.PI)).toBeCloseTo(0, 12);
		expect(brightnessTrackValue(Math.PI * 4)).toBeCloseTo(2, 12);
		expect(brightnessTrackValue(0)).toBeNull();
		expect(brightnessTrackValue(Math.PI * 12)).toBeNull();
		expect(brightnessPinnedEnd(0)).toBe(-3);
		expect(brightnessPinnedEnd(Math.PI * 12)).toBe(3);
		expect(intensityForTrack(-1)).toBeCloseTo(Math.PI / 2, 12);
	});

	it('snaps to ¼×…4× within ±0.08 of a stop unless Alt skips', () => {
		expect(snapBrightnessTrack(1.07)).toBe(1);
		expect(snapBrightnessTrack(1.09)).toBeCloseTo(1.09, 12);
		expect(snapBrightnessTrack(1.07, true)).toBeCloseTo(1.07, 12);
	});

	it('reads 1×, 2.83×, 12× and Off · 0×', () => {
		expect(cardBrightnessText(Math.PI)).toBe('1×');
		expect(cardBrightnessText(Math.PI * 2 ** 1.5)).toBe('2.83×');
		expect(cardBrightnessText(Math.PI * 12)).toBe('12×');
		expect(cardBrightnessText(0)).toBe('Off · 0×');
	});
});

describe('White ramp', () => {
	it('snaps within ±6 of a named stop', () => {
		expect(snapWarmthTrack(-45)).toBe(-50);
		expect(snapWarmthTrack(-43)).toBe(-43);
		expect(snapWarmthTrack(-45, true)).toBe(-45);
	});
});

describe('Beam', () => {
	it('is linear in half-angle with width detents at 15…90°', () => {
		expect(beamWidthForTrack(0.5)).toBe(80);
		expect(beamWidthForTrack(30 / 160)).toBe(30);
		expect(beamWidthForTrack(31 / 160)).toBe(30);
		expect(beamWidthForTrack(31 / 160, true)).toBeCloseTo(31, 9);
		expect(beamWidthForTrack(0)).toBe(2);
		expect(beamWidthForTrack(2)).toBe(160);
	});

	it('writes penumbra = 1 − c/angle from the notch, with 0/50/100% detents', () => {
		// a 40° half-angle beam with its notch at 20° is 50% soft
		expect(penumbraForTrack(20 / 80, 40)).toBe(0.5);
		expect(penumbraForTrack(10 / 80, 40)).toBeCloseTo(0.75, 9);
		expect(penumbraForTrack(39.5 / 80, 40)).toBe(0);
		expect(penumbraForTrack(1, 40)).toBe(0);
	});

	it('places thumbs and notches and pins half-angles past 80°', () => {
		expect(beamTrackPositions(40, 0.5)).toEqual({ edge: 0.5, core: 0.25, pinned: false });
		expect(beamTrackPositions(85, 0)).toMatchObject({ edge: 1, pinned: true });
		expect(cardBeamText(18, 0.4)).toBe('36° wide · 40% soft');
	});

	it('draws the true full width and no core for a fully soft beam', () => {
		const soft = beamDiagram(18, 1);
		expect(soft.label.text).toBe('36°');
		expect(soft.core).toBeNull();
		expect(soft.fall).toHaveLength(18);
		const hard = beamDiagram(18, 0);
		expect(hard.core).not.toBeNull();
		expect(hard.fall).toHaveLength(0);
	});
});

describe('Reach', () => {
	it('maps 0.5…50 m logarithmically and the last tenth to Unlimited', () => {
		expect(reachForTrack(Math.log10(4))).toBeCloseTo(4, 9);
		expect(reachForTrack(REACH_TRACK.cut + 0.01)).toBeNull();
		expect(reachForTrack(REACH_TRACK.max + 0.05)).toBeCloseTo(50, 9);
		expect(reachTrackValue(undefined)).toEqual({ value: REACH_TRACK.infinity, pinned: false });
		expect(reachTrackValue(0)).toEqual({ value: REACH_TRACK.infinity, pinned: true });
		expect(reachTrackValue(0.2)).toEqual({ value: REACH_TRACK.min, pinned: true });
	});

	it('reads 4.0 m, 12 m, Unlimited and the legacy stored 0', () => {
		expect(cardReachText(4)).toBe('4.0 m');
		expect(cardReachText(12)).toBe('12 m');
		expect(cardReachText(undefined)).toBe('Unlimited');
		expect(cardReachText(0)).toBe('Unlimited · stored 0');
	});
});

describe('Shadow projection reason', () => {
	it('is absent while Shadow is off or the authored values project', () => {
		expect(cardShadowRefusal({ light: 'point', castShadow: false, range: 2_000_000 })).toBeNull();
		expect(cardShadowReason({ light: 'point', castShadow: false, range: 2_000_000 })).toBeNull();
		expect(cardShadowRefusal({ light: 'point', castShadow: true, range: 6 })).toBeNull();
		expect(cardShadowRefusal({ light: 'point', castShadow: true, range: undefined })).toBeNull();
		expect(cardShadowRefusal({ light: 'spot', castShadow: true, range: 6, angle: Math.PI / 5 })).toBeNull();
	});

	it('names the refused limit beside the existing control without editing it', () => {
		expect(cardShadowRefusal({ light: 'point', castShadow: true, range: 2_000_000 })).toBe(
			'reach-out-of-range'
		);
		expect(cardShadowReason({ light: 'point', castShadow: true, range: 2_000_000 })).toContain(
			'Reach is outside'
		);
		expect(
			cardShadowReason({ light: 'spot', castShadow: true, range: 6, angle: 0.00001 })
		).toContain('Beam half-angle is outside');
	});
});

describe('Foot summary', () => {
	it('summarises the values the rows show', () => {
		expect(cardSummary({ light: 'spot', angleDegrees: 18, intensity: Math.PI, castShadow: true })).toBe(
			'36° · 1× · shadow'
		);
		expect(cardSummary({ light: 'point', range: 4, intensity: Math.PI * 2 })).toBe('4.0 m · 2×');
		expect(cardSummary({ light: 'point', range: undefined, intensity: Math.PI })).toBe('∞ · 1×');
	});
});
