import { describe, expect, it } from 'vitest';
import {
	GeometryCoreError,
	REVOLVE_ANGULAR_STEPS,
	REVOLVE_MAX_TRIANGLES,
	REVOLVE_UNIT_CIRCLE_TABLE,
	evaluateProfile,
	formMeshDigest,
	revolveProfile,
	type ProfileAnchor,
} from '../src';

/** Harvested from `prototypes/native-form-lab/src/fixtures/journeys.ts` (`Turned ornament`). */
const TURNED_ORNAMENT_MERIDIAN: readonly ProfileAnchor[] = [
	{ key: 1, u: 0, v: 0, smooth: false },
	{ key: 2, u: 0.3, v: 0, smooth: false },
	{ key: 3, u: 0.39, v: 0.22, smooth: false },
	{ key: 4, u: 0.24, v: 0.43, smooth: false },
	{ key: 5, u: 0.36, v: 0.78, smooth: false },
	{ key: 6, u: 0.25, v: 1.03, smooth: false },
	{ key: 7, u: 0, v: 1.24, smooth: false },
];

const STUDY_SOCLE_MERIDIAN: readonly ProfileAnchor[] = [
	{ key: 10, u: 0, v: 0, smooth: false },
	{ key: 11, u: 0.24, v: 0, smooth: false },
	{ key: 12, u: 0.24, v: 0.06, smooth: false },
	{ key: 13, u: 0.17, v: 0.11, smooth: true },
	{ key: 14, u: 0.21, v: 0.18, smooth: true },
	{ key: 15, u: 0.15, v: 0.24, smooth: false },
	{ key: 16, u: 0, v: 0.24, smooth: false },
];

describe('revolveProfile', () => {
	it('freezes the 64-step unit-circle table with exact cardinal directions', () => {
		expect(REVOLVE_UNIT_CIRCLE_TABLE.length).toBe(REVOLVE_ANGULAR_STEPS);
		expect(REVOLVE_UNIT_CIRCLE_TABLE[0]).toEqual([1, 0]);
		expect(REVOLVE_UNIT_CIRCLE_TABLE[16]).toEqual([0, 1]);
		expect(REVOLVE_UNIT_CIRCLE_TABLE[32]).toEqual([-1, 0]);
		expect(REVOLVE_UNIT_CIRCLE_TABLE[48]).toEqual([0, -1]);
		for (let step = 0; step < REVOLVE_ANGULAR_STEPS; step += 1) {
			const [c, s] = REVOLVE_UNIT_CIRCLE_TABLE[step]!;
			const angle = (2 * Math.PI * step) / REVOLVE_ANGULAR_STEPS;
			expect(Math.hypot(c, s)).toBeCloseTo(1, 14);
			expect(c).toBeCloseTo(Math.cos(angle), 14);
			expect(s).toBeCloseTo(Math.sin(angle), 14);
		}
	});

	it('evaluates the harvested turned-ornament meridian with exact bounds, poles and digest', () => {
		const profile = evaluateProfile(TURNED_ORNAMENT_MERIDIAN);
		const mesh = revolveProfile({
			profile,
			axis: 'y',
			seam: 0,
			scale: [1, 1, 1],
		});

		expect(mesh.capVertexCount).toBe(0);
		expect(mesh.profilePointCount).toBe(7);
		// 6 non-degenerate segments: 2 pole fans (64 tris each) + 4 quads (128 tris each) = 640 tris
		expect(mesh.indices.length / 3).toBe(640);
		expect(mesh.bounds.min[0]).toBeCloseTo(-0.39, 12);
		expect(mesh.bounds.max[0]).toBeCloseTo(0.39, 12);
		expect(mesh.bounds.min[1]).toBeCloseTo(0, 12);
		expect(mesh.bounds.max[1]).toBeCloseTo(1.24, 12);
		expect(mesh.bounds.min[2]).toBeCloseTo(-0.39, 12);
		expect(mesh.bounds.max[2]).toBeCloseTo(0.39, 12);
		expect(mesh.contactMinY).toBeCloseTo(0, 12);
		expect(mesh.footprint.length).toBe(REVOLVE_ANGULAR_STEPS);
		expect(mesh.footprintHoles).toEqual([]);

		// Every triangle carries a source-keyed meridian segment region >= 2.
		for (let t = 0; t < mesh.regions.length; t += 1) {
			const seg = mesh.regions[t]! - 2;
			expect(seg).toBeGreaterThanOrEqual(0);
			expect(seg).toBeLessThan(6); // segment 6 (anchor 7 -> 1) is on-axis and omitted
			expect(mesh.segmentKeys[seg]).toBe(seg + 1);
		}

		// Deterministic digest is pinned across runs.
		expect(formMeshDigest(mesh)).toBe(
			formMeshDigest(
				revolveProfile({
					profile: evaluateProfile(TURNED_ORNAMENT_MERIDIAN),
					axis: 'y',
					seam: 0,
					scale: [1, 1, 1],
				}),
			),
		);
	});

	it('evaluates a smooth Study socle and matches chordal error bounds', () => {
		const profile = evaluateProfile(STUDY_SOCLE_MERIDIAN);
		const mesh = revolveProfile({
			profile,
			axis: 'y',
			seam: 0,
			scale: [1, 1, 1],
		});

		expect(mesh.bounds.min).toEqual([-0.24, 0, -0.24]);
		expect(mesh.bounds.max).toEqual([0.24, 0.24, 0.24]);
		expect(mesh.revolve?.axis).toBe('y');
		expect(mesh.revolve?.angularSteps).toBe(64);
		// Maximum radial chord error for 64 steps at r = 0.24 m is r * (1 - cos(pi/64)) < 0.3 mm.
		const midStepAngle = Math.PI / REVOLVE_ANGULAR_STEPS;
		const chordError = 0.24 * (1 - Math.cos(midStepAngle));
		expect(chordError).toBeLessThan(0.0004);
	});

	it('supports x and z turning axes and per-axis scale with exact bounds', () => {
		const cylinder: readonly ProfileAnchor[] = [
			{ key: 1, u: 0, v: 0, smooth: false },
			{ key: 2, u: 0.5, v: 0, smooth: false },
			{ key: 3, u: 0.5, v: 1, smooth: false },
			{ key: 4, u: 0, v: 1, smooth: false },
		];
		const profile = evaluateProfile(cylinder);

		const meshX = revolveProfile({ profile, axis: 'x', seam: 0, scale: [2, 1, 1] });
		expect(meshX.bounds.min).toEqual([0, -0.5, -0.5]);
		expect(meshX.bounds.max).toEqual([2, 0.5, 0.5]);
		expect(meshX.contactMinY).toBeCloseTo(-0.5, 12);

		const meshZ = revolveProfile({ profile, axis: 'z', seam: Math.PI / 4, scale: [1, 1.5, 2] });
		expect(meshZ.bounds.min[2]).toBeCloseTo(0, 12);
		expect(meshZ.bounds.max[2]).toBeCloseTo(2, 12);
		expect(meshZ.bounds.max[1]).toBeCloseTo(0.75, 12);
	});

	it('admits an off-axis torus/ring meridian with zero poles', () => {
		const ring: readonly ProfileAnchor[] = [
			{ key: 1, u: 0.4, v: 0, smooth: false },
			{ key: 2, u: 0.6, v: 0, smooth: false },
			{ key: 3, u: 0.6, v: 0.2, smooth: false },
			{ key: 4, u: 0.4, v: 0.2, smooth: false },
		];
		const mesh = revolveProfile({
			profile: evaluateProfile(ring),
			axis: 'y',
			seam: 0,
			scale: [1, 1, 1],
		});
		expect(mesh.indices.length / 3).toBe(4 * 2 * REVOLVE_ANGULAR_STEPS);
		expect(mesh.bounds.min).toEqual([-0.6, 0, -0.6]);
		expect(mesh.bounds.max).toEqual([0.6, 0.2, 0.6]);
	});

	it('refuses negative radius, multiple axis runs and oversized triangle counts', () => {
		const negativeRadius = evaluateProfile([
			{ key: 1, u: -0.1, v: 0, smooth: false },
			{ key: 2, u: 0.3, v: 0, smooth: false },
			{ key: 3, u: 0.3, v: 0.5, smooth: false },
			{ key: 4, u: -0.1, v: 0.5, smooth: false },
		]);
		expect(() =>
			revolveProfile({ profile: negativeRadius, axis: 'y', seam: 0, scale: [1, 1, 1] }),
		).toThrowError(GeometryCoreError);
		try {
			revolveProfile({ profile: negativeRadius, axis: 'y', seam: 0, scale: [1, 1, 1] });
		} catch (error) {
			expect(error).toBeInstanceOf(GeometryCoreError);
			expect((error as GeometryCoreError).issues[0]?.code).toBe('revolve-negative-radius');
		}

		// Two separate on-axis runs without self-intersection.
		const twoAxisRuns = evaluateProfile([
			{ key: 1, u: 0, v: 0, smooth: false },
			{ key: 2, u: 0.3, v: 0, smooth: false },
			{ key: 3, u: 0.3, v: 1, smooth: false },
			{ key: 4, u: 0.1, v: 1, smooth: false },
			{ key: 5, u: 0.1, v: 0.6, smooth: false },
			{ key: 6, u: 0, v: 0.5, smooth: false },
			{ key: 7, u: 0.1, v: 0.4, smooth: false },
			{ key: 8, u: 0.1, v: 0.2, smooth: false },
		]);
		try {
			revolveProfile({ profile: twoAxisRuns, axis: 'y', seam: 0, scale: [1, 1, 1] });
			expect.unreachable('Expected multiple axis runs to refuse');
		} catch (error) {
			expect(error).toBeInstanceOf(GeometryCoreError);
			expect((error as GeometryCoreError).issues[0]?.code).toBe('revolve-unsupported-topology');
		}

		// Triangle budget: > 100,000 triangles refuses before allocation.
		const manyAnchors: ProfileAnchor[] = [{ key: 1, u: 0, v: 0, smooth: false }];
		for (let i = 0; i < 800; i += 1) {
			manyAnchors.push({ key: i + 2, u: 0.2 + (i % 2) * 0.01, v: (i + 1) * 0.01, smooth: false });
		}
		manyAnchors.push({ key: 900, u: 0, v: 8.01, smooth: false });
		const hugeProfile = {
			...evaluateProfile(TURNED_ORNAMENT_MERIDIAN),
			points: new Float64Array(
				Array.from({ length: 1000 }, (_, idx) => [
					idx === 0 || idx === 999 ? 0 : 0.2 + (idx % 2) * 0.01,
					idx * 0.01,
				]).flat(),
			),
			pointEdgeKeys: new Float64Array(Array.from({ length: 1000 }, (_, idx) => idx + 1)),
			pointCreases: new Uint8Array(1000).fill(1),
		};
		try {
			revolveProfile({ profile: hugeProfile, axis: 'y', seam: 0, scale: [1, 1, 1] });
			expect.unreachable('Expected oversized revolve to refuse');
		} catch (error) {
			expect(error).toBeInstanceOf(GeometryCoreError);
			expect((error as GeometryCoreError).issues[0]?.code).toBe('revolve-geometry-limit');
			expect(REVOLVE_MAX_TRIANGLES).toBe(100_000);
		}
	});
});
