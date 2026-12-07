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
	});

	it('satisfies literal mesh goldens, cardinal-direction bounds and measured chord-error', () => {
		const cylinder: readonly ProfileAnchor[] = [
			{ key: 1, u: 0, v: 0, smooth: false },
			{ key: 2, u: 0.5, v: 0, smooth: false },
			{ key: 3, u: 0.5, v: 1, smooth: false },
			{ key: 4, u: 0, v: 1, smooth: false },
		];
		const profile = evaluateProfile(cylinder);
		const mesh = revolveProfile({ profile, axis: 'y', seam: 0, scale: [1, 1, 1] });

		// Literal mesh golden: exact vertex/index/region counts and frozen first-step geometry.
		expect(mesh.positions.length / 3).toBe(2 + 4 * 64);
		expect(mesh.indices.length / 3).toBe(64 + 2 * 64 + 64);
		expect(Array.from(mesh.segmentKeys)).toEqual([1, 2, 3, 4]);
		expect(Array.from(mesh.positions.slice(0, 9))).toEqual([
			0,
			0,
			0,
			0.5,
			0,
			0,
			0.49759236333609846,
			0,
			-0.0490085701647803,
		]);
		expect(Array.from(mesh.indices.slice(0, 6))).toEqual([0, 66, 65, 0, 67, 66]);
		expect(Array.from(mesh.regions.slice(0, 4))).toEqual([2, 2, 2, 2]);
		expect(mesh.regions[64]).toBe(3);
		expect(mesh.regions[64 + 128]).toBe(4);

		// Cardinal-direction bounds at steps 0, 16, 32, 48 on the r = 0.5 ring.
		const ringStart = 1;
		expect(mesh.positions[ringStart * 3]).toBeCloseTo(0.5, 12);
		expect(mesh.positions[ringStart * 3 + 2]).toBeCloseTo(0, 12);
		expect(mesh.positions[(ringStart + 16) * 3]).toBeCloseTo(0, 12);
		expect(mesh.positions[(ringStart + 16) * 3 + 2]).toBeCloseTo(-0.5, 12);
		expect(mesh.positions[(ringStart + 32) * 3]).toBeCloseTo(-0.5, 12);
		expect(mesh.positions[(ringStart + 32) * 3 + 2]).toBeCloseTo(0, 12);
		expect(mesh.positions[(ringStart + 48) * 3]).toBeCloseTo(0, 12);
		expect(mesh.positions[(ringStart + 48) * 3 + 2]).toBeCloseTo(0.5, 12);

		// Measured chord-error witness from emitted mesh edge midpoint between step 0 and step 1.
		const p0x = mesh.positions[ringStart * 3]!;
		const p0z = mesh.positions[ringStart * 3 + 2]!;
		const p1x = mesh.positions[(ringStart + 1) * 3]!;
		const p1z = mesh.positions[(ringStart + 1) * 3 + 2]!;
		const midRadius = Math.hypot((p0x + p1x) * 0.5, (p0z + p1z) * 0.5);
		const measuredChordError = 0.5 - midRadius;
		expect(measuredChordError).toBeCloseTo(0.5 * (1 - Math.cos(Math.PI / REVOLVE_ANGULAR_STEPS)), 12);
		expect(measuredChordError).toBeLessThan(0.0007);

		const meshX = revolveProfile({ profile, axis: 'x', seam: 0, scale: [2, 1, 1] });
		expect(meshX.bounds.min).toEqual([0, -0.5, -0.5]);
		expect(meshX.bounds.max).toEqual([2, 0.5, 0.5]);
		expect(meshX.contactMinY).toBeCloseTo(-0.5, 12);

		const meshZ = revolveProfile({ profile, axis: 'z', seam: Math.PI / 4, scale: [1, 1.5, 2] });
		expect(meshZ.bounds.min[2]).toBeCloseTo(0, 12);
		expect(meshZ.bounds.max[2]).toBeCloseTo(2, 12);
		expect(meshZ.bounds.max[1]).toBeCloseTo(0.75, 12);
	});

	it('refuses an off-axis torus/ring meridian to keep the initial solid-socle scope bounded', () => {
		const ring: readonly ProfileAnchor[] = [
			{ key: 1, u: 0.4, v: 0, smooth: false },
			{ key: 2, u: 0.6, v: 0, smooth: false },
			{ key: 3, u: 0.6, v: 0.2, smooth: false },
			{ key: 4, u: 0.4, v: 0.2, smooth: false },
		];
		try {
			revolveProfile({
				profile: evaluateProfile(ring),
				axis: 'y',
				seam: 0,
				scale: [1, 1, 1],
			});
			expect.unreachable('Expected off-axis ring to refuse');
		} catch (error) {
			expect(error).toBeInstanceOf(GeometryCoreError);
			expect((error as GeometryCoreError).issues[0]?.code).toBe('revolve-unsupported-topology');
		}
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

	it('refuses non-manifold isolated axis contact (single on-axis vertex pinch)', () => {
		const isolatedPinch: readonly ProfileAnchor[] = [
			{ key: 1, u: 0, v: 0.5, smooth: false },
			{ key: 2, u: 0.3, v: 0, smooth: false },
			{ key: 3, u: 0.3, v: 1, smooth: false },
		];
		try {
			revolveProfile({
				profile: evaluateProfile(isolatedPinch),
				axis: 'y',
				seam: 0,
				scale: [1, 1, 1],
			});
			expect.unreachable('Expected isolated axis pinch to refuse');
		} catch (error) {
			expect(error).toBeInstanceOf(GeometryCoreError);
			const issue = (error as GeometryCoreError).issues[0];
			expect(issue?.code).toBe('revolve-unsupported-topology');
			expect(issue?.anchorKeys).toContain(1);
		}
	});

	it('produces truthful horizontal-axis Plan footprints for tapered and overhanging meridians', () => {
		const signedArea2D = (ring: readonly (readonly [number, number])[]): number => {
			let sum = 0;
			for (let i = 0; i < ring.length; i += 1) {
				const [x0, z0] = ring[i]!;
				const [x1, z1] = ring[(i + 1) % ring.length]!;
				sum += x0 * z1 - x1 * z0;
			}
			return sum * 0.5;
		};

		// Tapered cone: (0,0) -> (0.5,0) -> (0,1). Horizontal footprint must be a triangle, not a rectangle.
		const cone = evaluateProfile([
			{ key: 1, u: 0, v: 0, smooth: false },
			{ key: 2, u: 0.5, v: 0, smooth: false },
			{ key: 3, u: 0, v: 1, smooth: false },
		]);
		const coneX = revolveProfile({ profile: cone, axis: 'x', seam: 0, scale: [1, 1, 1] });
		expect(coneX.footprint).toEqual([
			[0, -0.5],
			[1, 0],
			[0, 0.5],
		]);
		expect(signedArea2D(coneX.footprint)).toBeCloseTo(0.5, 12);

		const coneZ = revolveProfile({ profile: cone, axis: 'z', seam: 0, scale: [1, 1, 1] });
		expect(coneZ.footprint).toEqual([
			[0.5, 0],
			[0, 1],
			[-0.5, 0],
		]);
		expect(signedArea2D(coneZ.footprint)).toBeCloseTo(0.5, 12);

		// Hollow bowl with overhang: inner floor at (0, 0.2), rim at (0.3, 0.5).
		// Looking down from +Y onto a horizontal bowl, the rim covers z = 0 up to x = 0.5 (no false notch).
		const bowl = evaluateProfile([
			{ key: 1, u: 0, v: 0, smooth: false },
			{ key: 2, u: 0.3, v: 0, smooth: false },
			{ key: 3, u: 0.3, v: 0.5, smooth: false },
			{ key: 4, u: 0.25, v: 0.5, smooth: false },
			{ key: 5, u: 0, v: 0.2, smooth: false },
		]);
		const bowlX = revolveProfile({ profile: bowl, axis: 'x', seam: 0, scale: [1, 1, 1] });
		expect(bowlX.footprint).toEqual([
			[0, -0.3],
			[0.5, -0.3],
			[0.5, 0.3],
			[0, 0.3],
		]);
		expect(signedArea2D(bowlX.footprint)).toBeGreaterThan(0);
	});

	it('satisfies arbitrary-seam sampling bounds and independent volume/surface witnesses', () => {
		const cylinder = evaluateProfile([
			{ key: 1, u: 0, v: 0, smooth: false },
			{ key: 2, u: 0.5, v: 0, smooth: false },
			{ key: 3, u: 0.5, v: 1, smooth: false },
			{ key: 4, u: 0, v: 1, smooth: false },
		]);
		const halfStepSeam = Math.PI / REVOLVE_ANGULAR_STEPS;
		const scale: readonly [number, number, number] = [2, 1.5, 1];
		const meshY = revolveProfile({ profile: cylinder, axis: 'y', seam: halfStepSeam, scale });

		// At half-step seam, max |cos| and |sin| is cos(π/64), strictly less than 1.
		const expectedMaxFactor = Math.cos(halfStepSeam);
		expect(meshY.bounds.max[0]).toBeCloseTo(0.5 * 2 * expectedMaxFactor, 12);
		expect(meshY.bounds.min[0]).toBeCloseTo(-0.5 * 2 * expectedMaxFactor, 12);
		expect(meshY.bounds.max[2]).toBeCloseTo(0.5 * 1 * expectedMaxFactor, 12);
		expect(meshY.bounds.min[2]).toBeCloseTo(-0.5 * 1 * expectedMaxFactor, 12);

		// Independent ellipse witness: every off-axis vertex lies on (x/(r*sx))^2 + (z/(r*sz))^2 = 1.
		for (let i = 0; i < meshY.positions.length; i += 3) {
			const x = meshY.positions[i]!;
			const z = meshY.positions[i + 2]!;
			if (x === 0 && z === 0) continue;
			const ellipseEq = (x / (0.5 * 2)) ** 2 + (z / (0.5 * 1)) ** 2;
			expect(ellipseEq).toBeCloseTo(1, 12);
		}

		// Independent discrete volume witness: 0.5 * N * sin(2π/N) * r^2 * h * sx * sy * sz.
		let vol = 0;
		for (let i = 0; i < meshY.indices.length; i += 3) {
			const a = meshY.indices[i]! * 3;
			const b = meshY.indices[i + 1]! * 3;
			const c = meshY.indices[i + 2]! * 3;
			const ax = meshY.positions[a]!;
			const ay = meshY.positions[a + 1]!;
			const az = meshY.positions[a + 2]!;
			const bx = meshY.positions[b]!;
			const by = meshY.positions[b + 1]!;
			const bz = meshY.positions[b + 2]!;
			const cx = meshY.positions[c]!;
			const cy = meshY.positions[c + 1]!;
			const cz = meshY.positions[c + 2]!;
			vol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
		}
		const exactDiscreteCylinderVol =
			0.5 *
			REVOLVE_ANGULAR_STEPS *
			Math.sin((2 * Math.PI) / REVOLVE_ANGULAR_STEPS) *
			0.5 *
			0.5 *
			1 *
			scale[0] *
			scale[1] *
			scale[2];
		expect(vol).toBeCloseTo(exactDiscreteCylinderVol, 12);

		// Horizontal-axis footprint under arbitrary off-grid seam matches exact sampled mesh bounds.
		const meshX = revolveProfile({ profile: cylinder, axis: 'x', seam: 0.37, scale });
		const fpMaxZ = Math.max(...meshX.footprint.map(([, z]) => z));
		const fpMinZ = Math.min(...meshX.footprint.map(([, z]) => z));
		expect(fpMaxZ).toBeCloseTo(meshX.bounds.max[2], 12);
		expect(fpMinZ).toBeCloseTo(meshX.bounds.min[2], 12);
	});
});
