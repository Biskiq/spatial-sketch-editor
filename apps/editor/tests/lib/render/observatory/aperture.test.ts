/**
 * E3 actual aperture and partial-disc policy.
 *
 * The V1 wall is compiled from wall-first source. The E3 request names that
 * compiled opening, so identity, selected point and per-path opening crossing
 * are checked against the same evaluated architecture Stage draws.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { geographicSkyFrom } from '@portfolio/project-model/units';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { certifySunlightAt } from '$lib/render/observatory/certify';
import {
	apertureCrossing,
	evaluateAperture,
} from '$lib/render/observatory/aperture';
import { inverseSunlight } from '$lib/render/observatory/inverse-sunlight';
import { apertureFixture, upwardReceiver, type ApertureFixture } from './v1-fixture';

const SITE = { latitude: 0, longitude: 0, elevation: 0, northBearing: 0 };
const DAY = '2026-03-20';
const sky = geographicSkyFrom({
	site: SITE,
	instant: { utcSeconds: Date.UTC(2026, 2, 20, 18) / 1000, offsetMinutes: 0 },
});

let open: ApertureFixture;
let slit: ApertureFixture;
let uncertain: ApertureFixture;

beforeAll(async () => {
	open = await apertureFixture({ label: 'aperture-open', openingHeight: 1, openingWidth: 1.4 });
	slit = await apertureFixture({
		label: 'aperture-slit',
		openingHeight: 0.06,
		openingWidth: 1.4,
		receiverDistance: 8,
		rise: 0.02,
	});
	uncertain = await apertureFixture({ label: 'aperture-uncertain', openingHeight: 1 });
	(uncertain.scene as unknown as { unqualified: readonly string[] }).unqualified = [
		'fixture-unqualified',
	];
});

function natural(
	fixture: ApertureFixture,
	overrides: Record<string, unknown> = {},
): ReturnType<typeof inverseSunlight> {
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

describe('E3 evaluated aperture identity and path', () => {
	it('admits the selected point only on the compiled opening cross-section', () => {
		const valid = evaluateAperture({
			id: 'opening',
			point: open.a,
			evaluated: open.evaluated,
		});
		expect(valid.status).toBe('qualified');
		if (valid.status !== 'qualified') return;
		expect(valid.pointValid).toBe(true);
		expect(valid.frame.vertices.length).toBeGreaterThanOrEqual(4);

		const wrongIdentity = evaluateAperture({
			id: 'another-opening',
			point: open.a,
			evaluated: open.evaluated,
		});
		expect(wrongIdentity).toMatchObject({ status: 'invalid', reason: 'opening-identity-mismatch' });

		// A compiled opening can arrive without a profile shape. The rectangular
		// fallback must be the same closed rectangle, not a self-crossing loop.
		const fallbackEvaluated = {
			...open.evaluated,
			opening: { ...open.evaluated.opening, profileShape: undefined },
		};
		const tangent = open.evaluated.opening.center.tangent;
		const offCentre = evaluateAperture({
			id: 'opening',
			point: [
				open.a[0] + tangent[0] * 0.3,
				open.a[1],
				open.a[2] + tangent[1] * 0.3,
			],
			evaluated: fallbackEvaluated,
		});
		expect(offCentre.status).toBe('qualified');

		const lintel = evaluateAperture({
			id: 'opening',
			point: [open.a[0], open.a[1] + 1, open.a[2]],
			evaluated: open.evaluated,
		});
		expect(lintel).toMatchObject({ status: 'invalid', reason: 'point-outside-opening' });

		const inSolid = evaluateAperture({
			id: 'opening',
			point: [open.a[0], open.a[1], open.a[2] + 1.2],
			evaluated: open.evaluated,
		});
		expect(inSolid).toMatchObject({ status: 'invalid', reason: 'point-outside-opening' });
	});

	it('counts a path only when it crosses the selected finite opening', () => {
		const evaluated = evaluateAperture({
			id: 'opening',
			point: open.a,
			evaluated: open.evaluated,
		});
		expect(evaluated.status).toBe('qualified');
		if (evaluated.status !== 'qualified') return;
		const toward = [
			open.a[0] - open.p[0],
			open.a[1] - open.p[1],
			open.a[2] - open.p[2],
		] as Vec3;
		const length = Math.hypot(...toward);
		const direction: Vec3 = [toward[0] / length, toward[1] / length, toward[2] / length];
		expect(apertureCrossing(evaluated.frame, open.p, direction)).not.toBeNull();
		// The same ray that misses the opening (through solid wall) is not a
		// crossing, even if V1 would find another hole somewhere else.
		const elsewhere: Vec3 = [
			(direction[0] - open.p[0] * 0.0) * 1,
			direction[1],
			0.9,
		] as Vec3;
		const normalized: Vec3 = [
			elsewhere[0] / Math.hypot(...elsewhere),
			elsewhere[1] / Math.hypot(...elsewhere),
			elsewhere[2] / Math.hypot(...elsewhere),
		];
		expect(apertureCrossing(evaluated.frame, open.p, normalized)).toBeNull();
	});

	it('certifies the natural beam against that opening and records the crossing', () => {
		const result = natural(open);
		expect(result.status).toBe('certified');
		const certificate = result.candidates[0]!.certificate;
		expect(certificate.aperture.identity).toBe('opening');
		expect(certificate.aperture.pointValid).toBe(true);
		expect(certificate.aperture.crossed).toBe(true);
		expect(certificate.disc.outsideOpening).toBe(0);
		expect(certificate.disc.fractionLower).toBeLessThanOrEqual(certificate.disc.fraction);
		expect(certificate.disc.fractionUpper).toBeGreaterThanOrEqual(certificate.disc.fraction);
	});
});

describe('E3 partial-disc threshold and uncertainty', () => {
	it('treats the exact resolved fraction as a pass and the next band as partial', () => {
		const permissive = natural(slit, { angularToleranceDegrees: 0.1, clearFraction: 0.2 });
		expect(permissive.status).toBe('certified');
		const candidate = permissive.candidates[0]!;
		const exact = certifySunlightAt({
			sky,
			scene: slit.scene,
			aperture: { id: 'opening', point: slit.a, evaluated: slit.evaluated },
			receiver: upwardReceiver(slit.p),
			receiverPoint: slit.p,
			target: slit.target,
			utcSeconds: candidate.utcSeconds,
			angularToleranceDegrees: 0.1,
			metricToleranceMeters: 0.01,
			clearFraction: candidate.certificate.disc.fraction,
			discSamples: 64,
		});
		expect(exact.disc.uncertain).toBe(0);
		expect(exact.status).toBe('visible');
		expect(exact.definitive).toBe(true);
		expect(exact.disc.passed).toBe(true);

		const above = certifySunlightAt({
			sky,
			scene: slit.scene,
			aperture: { id: 'opening', point: slit.a, evaluated: slit.evaluated },
			receiver: upwardReceiver(slit.p),
			receiverPoint: slit.p,
			target: slit.target,
			utcSeconds: candidate.utcSeconds,
			angularToleranceDegrees: 0.1,
			metricToleranceMeters: 0.01,
			clearFraction: Math.min(1, candidate.certificate.disc.fraction + 0.01),
			discSamples: 64,
		});
		expect(above.disc.uncertain).toBe(0);
		expect(above.disc.passed).toBe(false);
		expect(above.status).toBe('partial-disc');
		expect(above.definitive).toBe(true);
	});

	it('never reports a definitive result when V1 directions are unresolved', () => {
		const result = natural(uncertain);
		expect(result.candidates).toEqual([]);
		expect(result.status).toBe('indeterminate');
		const witness = result.rejected[0]!;
		expect(witness.certificate.status).toBe('indeterminate');
		expect(witness.certificate.definitive).toBe(false);
		expect(witness.certificate.disc.uncertain).toBeGreaterThan(0);
		expect(witness.confidence).toBe('indeterminate');
	});
});
