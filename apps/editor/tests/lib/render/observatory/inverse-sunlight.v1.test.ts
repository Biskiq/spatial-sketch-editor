/**
 * E3 V1/G1 certification: natural sunlight through a finite wall opening,
 * a shutter, a narrow slit (partial disc), a missed receiver and a clear low
 * Sun. Every positive result reads V1 visibility and G1 cone samples; the
 * horizon and E1/E2 terms come from the same LF4/E1 evaluators as the World.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { geographicSkyFrom, type SceneGeographicSky } from '@portfolio/project-model/units';
import { resolveGeographicBodies } from '$lib/render/geographic-environment';
import { certifySunlightAt } from '$lib/render/observatory/certify';
import { apertureKey } from '$lib/render/observatory/aperture';
import {
	inverseSunlight,
	proposeArtisticSunlight,
	sunlightAcceptance,
} from '$lib/render/observatory/inverse-sunlight';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { apertureFixture, upwardReceiver, type ApertureFixture } from './v1-fixture';

const SITE = { latitude: 0, longitude: 0, elevation: 0, northBearing: 0 };
const DAY = '2026-03-20';
const frameSky = (clouds?: SceneGeographicSky['clouds']): SceneGeographicSky =>
	geographicSkyFrom({
		site: SITE,
		instant: { utcSeconds: Date.UTC(2026, 2, 20, 18) / 1000, offsetMinutes: 0 },
		...(clouds ? { clouds } : {}),
	});

const sky = frameSky();
let open: ApertureFixture;
let shutter: ApertureFixture;
let low: ApertureFixture;
let slit: ApertureFixture;

beforeAll(async () => {
	open = await apertureFixture({ label: 'open', openingHeight: 1, openingWidth: 1.4, sill: 1 });
	shutter = await apertureFixture({ label: 'shutter', openingHeight: 1, sill: 1, shutter: true });
	low = await apertureFixture({
		label: 'low',
		openingHeight: 1.4,
		openingWidth: 1.4,
		sill: 1,
		receiverDistance: 2,
		rise: 0.02,
	});
	slit = await apertureFixture({
		label: 'slit',
		openingHeight: 0.06,
		openingWidth: 1.4,
		sill: 1,
		receiverDistance: 8,
		rise: 0.02,
	});
});

function query(fixture: ApertureFixture, overrides: Record<string, unknown> = {}) {
	return inverseSunlight({
		sky,
		calendar: { kind: 'date', date: DAY },
		aperture: { id: 'opening', point: fixture.a, evaluated: fixture.evaluated },
		receiver: upwardReceiver(fixture.p),
		receiverPoint: fixture.p,
		angularToleranceDegrees: 0.05,
		scene: fixture.scene,
		...overrides,
	});
}

describe('E3 V1/G1 natural certification', () => {
	it('certifies the full disc through the open wall with finite V1 rays', () => {
		const result = query(open);
		expect(result.status).toBe('certified');
		expect(result.candidates.length).toBe(1);
		const candidate = result.candidates[0]!;
		expect(candidate.certificate.status).toBe('visible');
		expect(candidate.certificate.aperture.status).toBe('clear');
		expect(candidate.certificate.disc.fraction).toBe(1);
		expect(candidate.certificate.disc.uncertain).toBe(0);
		expect(candidate.certificate.causes).toContain('geometric-reachability');
		expect(candidate.certificate.metric.missMeters).toBeLessThan(
			candidate.certificate.metric.limitMeters,
		);
		expect(result.visibilityCost.rays).toBeGreaterThan(0);
		expect(result.visibilityCost.seconds).toBeGreaterThan(0);
		expect(candidate.certificate.atmosphere.directNormalIlluminanceLux).toBeGreaterThan(0);

		// The accepted sparse instant is read by the same production body owner.
		const accepted = {
			...sky,
			instant: { ...sky.instant, utcSeconds: candidate.utcSeconds },
		};
		const bodies = resolveGeographicBodies(accepted);
		for (let axis = 0; axis < 3; axis++)
			expect(bodies.sun.direction[axis]).toBeCloseTo(candidate.certificate.direction[axis]!, 9);

		// The same compiled opening, selected point and V1 generation bind the
		// proposal to the accepted source before F.4 writes it.
		const binding = {
			revision: { projectId: 'e3-v1', revisionId: 'revision-1' },
			sourceContentId: 'content-1',
		};
		const bound = query(open, { binding });
		const boundCandidate = bound.candidates[0]!;
		const acceptance = sunlightAcceptance(sky, boundCandidate, {
			current: () => ({
				revision: binding.revision,
				sourceContentId: binding.sourceContentId,
				apertureKey: apertureKey({
					id: 'opening',
					point: open.a,
					evaluated: open.evaluated,
				}),
				opticalEpoch: open.scene.epoch(),
			}),
		});
		expect(acceptance.kind).toBe('accepted');
		const movedPoint = sunlightAcceptance(sky, boundCandidate, {
			current: () => ({
				revision: binding.revision,
				sourceContentId: binding.sourceContentId,
				apertureKey: apertureKey({
					id: 'opening',
					point: [open.a[0], open.a[1] + 0.01, open.a[2]],
					evaluated: open.evaluated,
				}),
				opticalEpoch: open.scene.epoch(),
			}),
		});
		expect(movedPoint).toEqual({ kind: 'refused', reason: 'stale-aperture' });
	});

	it('refuses a selected point that is outside the evaluated opening', () => {
		// The point is above the lintel. The request still names the real
		// compiled opening, so identity and cross-section admission refuse it
		// before any V1 path can be counted as passage through that opening.
		const pinned = proposeArtisticSunlight({
			sky,
			scene: open.scene,
			aperture: {
				id: 'opening',
				point: [0, 2.1, 0],
				evaluated: open.evaluated,
			},
			receiver: upwardReceiver(open.p),
			receiverPoint: open.p,
			direction: [-0.8444, 0.5358, 0],
		});
		expect(pinned).not.toBeNull();
		expect(pinned!.certificate.status).toBe('invalid-aperture');
		expect(pinned!.certificate.causes).toContain('invalid-aperture');
		expect(pinned!.certificate.aperture.reason).toBe('point-outside-opening');
		expect(sunlightAcceptance(sky, pinned!).kind).toBe('refused');
	});

	it('reports the shutter as occlusion, not as an unreachable Sun', () => {
		const result = query(shutter);
		expect(result.candidates).toEqual([]);
		expect(result.status).toBe('occluded');
		expect(result.branches.length).toBe(1);
		expect(result.rejected[0]?.certificate.status).toBe('occluded');
		expect(result.rejected[0]?.certificate.causes).toContain('occlusion');
		expect(result.rejected[0]?.certificate.disc.fraction).toBe(0);
	});

	it('keeps a clear low Sun distinct from a cloud and reports grazing sensitivity', () => {
		const result = query(low, { angularToleranceDegrees: 0.1 });
		expect(result.status).toBe('certified');
		const candidate = result.candidates[0]!;
		expect(candidate.certificate.altitudeDegrees).toBeGreaterThan(0);
		expect(candidate.certificate.altitudeDegrees).toBeLessThan(5);
		expect(candidate.certificate.causes).toContain('grazing-sensitivity');
		expect(candidate.certificate.causes).not.toContain('atmospheric-attenuation');
		expect(candidate.certificate.grazing.perTenthDegreeMeters).toBeGreaterThan(0);
	});

	it('reports a narrow slit as a partial disc and respects the declared clear fraction', () => {
		const permissive = query(slit, { angularToleranceDegrees: 0.1, clearFraction: 0.2 });
		expect(permissive.status).toBe('certified');
		const candidate = permissive.candidates[0]!;
		expect(candidate.certificate.disc.fraction).toBeGreaterThan(0);
		expect(candidate.certificate.disc.fraction).toBeLessThan(1);
		expect(candidate.certificate.causes).toContain('partial-disc');
		const strict = query(slit, { angularToleranceDegrees: 0.1, clearFraction: 0.95 });
		expect(strict.candidates).toEqual([]);
		expect(['partial-disc', 'occluded', 'indeterminate']).toContain(strict.status);
	});

	it('reports a heavy cloud layer as atmospheric attenuation at the receiver', () => {
		const clouds = {
			base: 300,
			top: 600,
			originX: 0,
			originZ: 0,
			phaseX: 0,
			phaseZ: 0,
			coverage: 1,
			opticalDepth: 20,
			seed: 1,
			precipitation: 0,
		};
		const cloudy = frameSky(clouds);
		const result = inverseSunlight({
			sky: cloudy,
			calendar: { kind: 'date', date: DAY },
			aperture: { id: 'opening', point: open.a, evaluated: open.evaluated },
			receiver: upwardReceiver(open.p),
			receiverPoint: open.p,
			angularToleranceDegrees: 0.05,
			scene: open.scene,
		});
		expect(result.candidates).toEqual([]);
		expect(result.status).toBe('atmospheric');
		expect(result.rejected[0]?.certificate.status).toBe('atmospheric');
		expect(result.rejected[0]?.certificate.causes).toContain('atmospheric-attenuation');
		expect(result.rejected[0]?.certificate.atmosphere.cloudTransmission).toBeLessThan(0.05);
	});

	it('reports a finite receiver that the beam misses', () => {
		const result = query(open);
		const candidate = result.candidates[0]!;
		// Move the receiving plane centre 1 cm away from the authored point and
		// keep a 5 mm half-extent: the beam reaches p, outside this receiver.
		const missed = certifySunlightAt({
			sky,
			scene: open.scene,
			aperture: { id: 'opening', point: open.a, evaluated: open.evaluated },
			receiver: {
				kind: 'plane',
				plane: {
					point: [open.p[0], open.p[1] + 0.01, open.p[2]],
					normal: [0, 1, 0],
					u: [1, 0, 0],
					v: [0, 0, 1],
					halfWidth: 0.005,
					halfHeight: 0.005,
				},
			},
			target: open.target as Vec3,
			utcSeconds: candidate.utcSeconds,
			angularToleranceDegrees: 0.05,
			metricToleranceMeters: 0.01,
			clearFraction: 0.5,
			discSamples: 64,
		});
		expect(missed.status).toBe('missed-receiver');
		expect(missed.causes).toContain('missed-receiver');
		expect(missed.projection.status).toBe('miss');
	});
});
