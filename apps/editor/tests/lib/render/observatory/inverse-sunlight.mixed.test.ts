/**
 * E3 mixed optical result: one decision that is resolved and one that is not.
 *
 * A tested second whose finite-disc visibility stays unresolved is not a
 * negative. It must stay visible in `unresolved` even when a better-ranked
 * rejected witness exists, and it must never let the outcome become a
 * definitive negative. A valid positive candidate in the same result is kept.
 *
 * The search tree is the only synthetic input. Every certificate is the real
 * forward certification of the compiled wall fixtures.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { geographicSkyFrom, type SceneGeographicSky } from '@portfolio/project-model/units';
import { certifySunlightAt, type SunlightCertificate } from '$lib/render/observatory/certify';
import { certifyBranches } from '$lib/render/observatory/sunlight-branches';
import { inverseSunlight, sunlightOutcome } from '$lib/render/observatory/inverse-sunlight';
import {
	compareCandidates,
	type SunlightCandidate,
} from '$lib/render/observatory/sunlight-candidate';
import type { GeometricBranch, SunlightSearch } from '$lib/render/observatory/search';
import { apertureFixture, upwardReceiver, type ApertureFixture } from './v1-fixture';

const SITE = { latitude: 0, longitude: 0, elevation: 0, northBearing: 0 };
const DAY = '2026-03-20';
const TOLERANCE = 0.1;
const sky: SceneGeographicSky = geographicSkyFrom({
	site: SITE,
	instant: { utcSeconds: Date.UTC(2026, 2, 20, 18) / 1000, offsetMinutes: 0 },
});

let open: ApertureFixture;
let shutter: ApertureFixture;
let uncertain: ApertureFixture;

beforeAll(async () => {
	open = await apertureFixture({
		label: 'mixed-open',
		openingHeight: 1,
		openingWidth: 1.4,
		sill: 1,
	});
	shutter = await apertureFixture({
		label: 'mixed-shutter',
		openingHeight: 1,
		sill: 1,
		shutter: true,
	});
	uncertain = await apertureFixture({ label: 'mixed-uncertain', openingHeight: 1 });
	(uncertain.scene as unknown as { unqualified: readonly string[] }).unqualified = [
		'fixture-unqualified',
	];
});

function certificateAt(fixture: ApertureFixture, utcSeconds: number): SunlightCertificate {
	return certifySunlightAt({
		sky,
		scene: fixture.scene,
		aperture: { id: 'opening', point: fixture.a, evaluated: fixture.evaluated },
		receiver: upwardReceiver(fixture.p),
		receiverPoint: fixture.p,
		target: fixture.target,
		utcSeconds,
		angularToleranceDegrees: TOLERANCE,
		metricToleranceMeters: 0.01,
		clearFraction: 0.5,
		discSamples: 64,
	});
}

/** The best second of the open wall; the actual search, not a guess. */
function crossingSecond(): number {
	const result = inverseSunlight({
		sky,
		calendar: { kind: 'date', date: DAY },
		aperture: { id: 'opening', point: open.a, evaluated: open.evaluated },
		receiver: upwardReceiver(open.p),
		receiverPoint: open.p,
		angularToleranceDegrees: TOLERANCE,
		scene: open.scene,
	});
	const candidate = result.candidates[0];
	if (!candidate) throw new Error(`mixed fixture: no crossing (${result.status})`);
	return candidate.utcSeconds;
}

function branchOf(certificate: SunlightCertificate, rank: number): GeometricBranch {
	return {
		startUtc: certificate.utcSeconds,
		endUtc: certificate.utcSeconds,
		bestUtc: certificate.utcSeconds,
		bestErrorDegrees: certificate.angularErrorDegrees,
		season: 'turning',
		branchKey: `mixed-${rank}`,
		rank,
	};
}

function outcomeOf(
	candidates: readonly SunlightCandidate[],
	rejected: readonly SunlightCandidate[],
	unresolved: readonly SunlightCandidate[],
	branchCount: number,
) {
	return sunlightOutcome({
		candidates,
		rejected,
		unresolved,
		closest: null,
		temporalComplete: true,
		opticalComplete: true,
		branchCount,
	});
}

describe('E3 mixed optical result', () => {
	it('keeps an unresolved visibility witness out of a definitive negative', () => {
		const crossing = crossingSecond();
		const occluded = certificateAt(shutter, crossing);
		const visible = certificateAt(open, crossing + 2);
		const unresolved = certificateAt(uncertain, crossing + 6);
		expect(occluded.status).toBe('occluded');
		expect(occluded.definitive).toBe(true);
		expect(visible.status).toBe('visible');
		expect(visible.definitive).toBe(true);
		expect(unresolved.status).toBe('indeterminate');
		expect(unresolved.definitive).toBe(false);
		expect(unresolved.disc.uncertain).toBeGreaterThan(0);

		const certificates = new Map([
			[occluded.utcSeconds, occluded],
			[visible.utcSeconds, visible],
			[unresolved.utcSeconds, unresolved],
		]);
		const search: SunlightSearch = {
			branches: [branchOf(occluded, 0), branchOf(visible, 1), branchOf(unresolved, 2)],
			closest: null,
			seeds: { targetDeclinationDegrees: 0, declinationCrossings: [], transits: [] },
			cost: {
				days: 1,
				nodes: 3,
				evaluations: 3,
				pruned: 0,
				unresolvedSeconds: 0,
				seeded: 0,
				exhausted: false,
			},
			complete: true,
			startUtc: crossing - 10,
			endUtc: crossing + 10,
		};
		const certified = certifyBranches(
			search,
			sky,
			sky.instant.utcSeconds,
			null,
			(seconds) => certificates.get(seconds) ?? null,
			() => true,
		);

		// The positive survives. The decided negative is the best rejected
		// witness and the unresolved decision ranks behind it, which is exactly
		// the case that used to collapse into a definitive negative.
		expect(certified.candidates).toHaveLength(1);
		expect(certified.candidates[0]!.certificate.status).toBe('visible');
		expect(certified.rejected.map((witness) => witness.certificate.status)).toEqual([
			'occluded',
			'indeterminate',
		]);
		expect(certified.unresolved).toHaveLength(1);
		expect(certified.unresolved[0]!.certificate.status).toBe('indeterminate');
		expect(compareCandidates(certified.rejected[0]!, certified.unresolved[0]!)).toBeLessThan(0);

		const withPositive = outcomeOf(
			certified.candidates,
			certified.rejected,
			certified.unresolved,
			search.branches.length,
		);
		expect(withPositive.status).toBe('certified');

		// Without the positive, the unresolved decision still governs. It is not
		// a negative, so the result is indeterminate rather than occluded.
		const negative = outcomeOf([], certified.rejected, certified.unresolved, 2);
		expect(negative).toEqual({ status: 'indeterminate', reason: 'visibility-uncertainty' });

		// The same rejected witness alone is a decided negative. The unresolved
		// witness is the only cause of the difference.
		const decided = outcomeOf([], certified.rejected, [], 1);
		expect(decided).toEqual({ status: 'occluded', reason: 'aperture-or-disc-occluded' });
	});
});
