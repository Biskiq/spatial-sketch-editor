/**
 * T5 `studio.profile-holes` — authored inner loops in the one extrusion kernel.
 *
 * A pierced body is still one deterministic closed 2-manifold. The suite pins
 * the analytic volume, cap/side loop layout, footprint holes, loop-local UV
 * arclength and every named refusal, then proves the same source evaluates
 * identically twice and that feature separation is an evaluated-metre promise.
 */
import { describe, expect, it } from 'vitest';
import {
	GeometryCoreError,
	evaluatePiercedProfile,
	evaluateProfile,
	extrudeProfile,
	formMeshDigest,
	type EvaluatedProfile,
	type FormMesh,
	type ProfileAnchor,
	type ProfileHole,
} from '@portfolio/geometry-core';

const RECT: ProfileAnchor[] = [
	{ key: 1, u: 0, v: 0, smooth: false },
	{ key: 2, u: 2, v: 0, smooth: false },
	{ key: 3, u: 2, v: 2, smooth: false },
	{ key: 4, u: 0, v: 2, smooth: false },
];

function squareHole(
	key: number,
	minU: number,
	minV: number,
	maxU: number,
	maxV: number,
	firstAnchorKey = key * 10,
): ProfileHole {
	return {
		key,
		outline: [
			{ key: firstAnchorKey + 1, u: minU, v: minV, smooth: false },
			{ key: firstAnchorKey + 2, u: maxU, v: minV, smooth: false },
			{ key: firstAnchorKey + 3, u: maxU, v: maxV, smooth: false },
			{ key: firstAnchorKey + 4, u: minU, v: maxV, smooth: false },
		],
	};
}

function pierced(plane: 'plan' | 'elevation', holes: readonly ProfileHole[] = [squareHole(5, 0.5, 0.5, 1.5, 1.5)]) {
	return evaluatePiercedProfile({ outer: RECT, holes });
}

function extrude(
	profile: EvaluatedProfile,
	plane: 'plan' | 'elevation' = 'plan',
	extent = 0.2,
	scale: readonly [number, number, number] = [1, 1, 1],
): FormMesh {
	return extrudeProfile({ profile, extent, scale, plane });
}

function signedVolume(mesh: FormMesh): number {
	let total = 0;
	for (let index = 0; index < mesh.indices.length; index += 3) {
		const a = mesh.indices[index]! * 3;
		const b = mesh.indices[index + 1]! * 3;
		const c = mesh.indices[index + 2]! * 3;
		total +=
			mesh.positions[a]! *
				(mesh.positions[b + 1]! * mesh.positions[c + 2]! -
					mesh.positions[b + 2]! * mesh.positions[c + 1]!) +
			mesh.positions[a + 1]! *
				(mesh.positions[b + 2]! * mesh.positions[c]! -
					mesh.positions[b]! * mesh.positions[c + 2]!) +
			mesh.positions[a + 2]! *
				(mesh.positions[b]! * mesh.positions[c + 1]! -
					mesh.positions[b + 1]! * mesh.positions[c]!);
	}
	return total / 6;
}

function positionKey(mesh: FormMesh, vertex: number): string {
	return `${mesh.positions[vertex * 3]!}|${mesh.positions[vertex * 3 + 1]!}|${mesh.positions[vertex * 3 + 2]!}`;
}

/** Every geometric edge is used in both directions exactly once. */
function expectClosedOutward(mesh: FormMesh): void {
	expect(signedVolume(mesh)).toBeGreaterThan(0);
	const edges = new Map<string, number>();
	for (let index = 0; index < mesh.indices.length; index += 3) {
		const a = mesh.indices[index]!;
		const b = mesh.indices[index + 1]!;
		const c = mesh.indices[index + 2]!;
		expect(triangleOrientation(mesh, a, b, c)).not.toBe(0);
		for (const [from, to] of [
			[a, b],
			[b, c],
			[c, a],
		] as const) {
			const key = `${positionKey(mesh, from)}>${positionKey(mesh, to)}`;
			edges.set(key, (edges.get(key) ?? 0) + 1);
		}
	}
	for (const [key, count] of edges) {
		const [from, to] = key.split('>');
		expect(edges.get(`${to}>${from}`), `edge ${key} has no opposite partner`).toBe(count);
	}
}

function triangleOrientation(mesh: FormMesh, a: number, b: number, c: number): number {
	const ax = mesh.positions[a * 3]!;
	const ay = mesh.positions[a * 3 + 1]!;
	const az = mesh.positions[a * 3 + 2]!;
	const ux = mesh.positions[b * 3]! - ax;
	const uy = mesh.positions[b * 3 + 1]! - ay;
	const uz = mesh.positions[b * 3 + 2]! - az;
	const vx = mesh.positions[c * 3]! - ax;
	const vy = mesh.positions[c * 3 + 1]! - ay;
	const vz = mesh.positions[c * 3 + 2]! - az;
	return (uy * vz - uz * vy) ** 2 + (uz * vx - ux * vz) ** 2 + (ux * vy - uy * vx) ** 2;
}

function refusal(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		if (error instanceof GeometryCoreError) return error.issues[0]?.code ?? 'unknown';
		throw error;
	}
	throw new Error('expected the pierced profile to refuse');
}

describe('profile holes — evaluated body', () => {
	it('extrudes a plan panel with one square hole at the analytic volume', () => {
		const profile = pierced('plan');
		const mesh = extrude(profile);
		expectClosedOutward(mesh);
		expect(signedVolume(mesh)).toBeCloseTo(3 * 0.2, 12);
		expect(mesh.contactMinY).toBe(0);
		expect(mesh.bounds.min[1]).toBe(0);
		expect(mesh.bounds.max[1]).toBeCloseTo(0.2, 12);
		expect(mesh.footprint).toEqual([
			[0, 0],
			[2, 0],
			[2, 2],
			[0, 2],
		]);
		expect(mesh.footprintHoles).toEqual([
			[
				[0.5, 0.5],
				[1.5, 0.5],
				[1.5, 1.5],
				[0.5, 1.5],
			],
		]);
		expect(mesh.profilePointCount).toBe(8);
		expect(mesh.capVertexCount).toBe(16);
		expect(mesh.loops.map((loop) => [loop.kind, loop.key, loop.pointCount])).toEqual([
			['outer', 0, 4],
			['hole', 5, 4],
		]);
		expect(mesh.loops[1]!.triangleStart).toBe(mesh.loops[0]!.triangleStart + mesh.loops[0]!.triangleCount);
		expect([...new Set(mesh.regions)].sort((a, b) => a - b)).toEqual([
			0, 1, 2, 3, 4, 5, 6, 7, 8, 9,
		]);
	});

	it('keeps every cap vertex on its profile-plane coordinates and closes the hole seam', () => {
		const mesh = extrude(pierced('plan'));
		// Cap UVs are positional; loop UVs are arclength. The outer loop keeps the
		// landed closing-point mapping, the hole duplicates its own seam.
		for (let vertex = 0; vertex < mesh.capVertexCount; vertex += 1) {
			expect(mesh.vertexLoop[vertex]).toBe(-1);
		}
		const outerUv = new Set<number>();
		const holeUv = new Set<number>();
		for (let vertex = mesh.capVertexCount; vertex < mesh.positions.length / 3; vertex += 1) {
			const loop = mesh.vertexLoop[vertex]!;
			expect(loop === 0 || loop === 1).toBe(true);
			(loop === 0 ? outerUv : holeUv).add(Number(mesh.vertexArclength[vertex]!.toFixed(9)));
		}
		expect([...outerUv].sort((a, b) => a - b)).toEqual([0, 2, 4, 6]);
		expect([...holeUv].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
	});

	it('extrudes an elevation panel through its depth and keeps the plan footprint solid', () => {
		const mesh = extrude(pierced('elevation'), 'elevation', 0.3, [1, 1, 1]);
		expectClosedOutward(mesh);
		expect(signedVolume(mesh)).toBeCloseTo(3 * 0.3, 12);
		expect(mesh.footprintHoles).toEqual([]);
		expect(mesh.footprint).toEqual([
			[0, 0],
			[2, 0],
			[2, 0.3],
			[0, 0.3],
		]);
		expect(mesh.contactMinY).toBe(0);
	});

	it('handles a concave outer ring with a hole', () => {
		const outer: ProfileAnchor[] = [
			{ key: 1, u: 0, v: 0, smooth: false },
			{ key: 2, u: 3, v: 0, smooth: false },
			{ key: 3, u: 3, v: 1, smooth: false },
			{ key: 4, u: 1, v: 1, smooth: false },
			{ key: 5, u: 1, v: 3, smooth: false },
			{ key: 6, u: 0, v: 3, smooth: false },
		];
		const hole = squareHole(11, 0.2, 0.2, 0.8, 0.8);
		const mesh = extrude(evaluatePiercedProfile({ outer, holes: [hole] }));
		expectClosedOutward(mesh);
		expect(signedVolume(mesh)).toBeCloseTo((5 - 0.36) * 0.2, 12);
	});

	it('is deterministic and independent of hole order only by its source order', () => {
		const profile = pierced('plan');
		const first = formMeshDigest(extrude(profile));
		const repeated = formMeshDigest(extrude(pierced('plan')));
		expect(repeated).toBe(first);
		const moved = evaluatePiercedProfile({
			outer: RECT,
			holes: [squareHole(5, 0.6, 0.6, 1.6, 1.6)],
		});
		expect(formMeshDigest(extrude(moved))).not.toBe(first);
		expect(signedVolume(extrude(moved))).toBeCloseTo(3 * 0.2, 12);
	});

	it('measures feature separation in evaluated object metres after scale', () => {
		// 2.5 mm of source separation is admitted at scale 1 and refused when a
		// per-axis scale shrinks it below the 1 mm promise.
		const near = evaluatePiercedProfile({
			outer: RECT,
			holes: [squareHole(5, 0.0025, 0.0025, 1.5, 1.5)],
		});
		expect(() => extrude(near, 'plan', 0.2, [1, 1, 1])).not.toThrow();
		expect(refusal(() => extrude(near, 'plan', 0.2, [0.3, 1, 0.3]))).toBe('hole-touching');
	});

	it('refuses a whole-object size whose scale collapses the promise', () => {
		const near = evaluatePiercedProfile({
			outer: RECT,
			holes: [squareHole(5, 0.0015, 0.0015, 1.5, 1.5)],
		});
		expect(() => extrude(near, 'plan', 0.2, [1, 1, 1])).not.toThrow();
		expect(refusal(() => extrude(near, 'plan', 0.2, [0.5, 1, 0.5]))).toBe('hole-touching');
	});
});

describe('profile holes — refusals', () => {
	it('refuses a hole touching or crossing the outer ring', () => {
		expect(refusal(() => pierced('plan', [squareHole(5, 0, 0.5, 1, 1.5)]))).toBe('hole-touching');
		expect(refusal(() => pierced('plan', [squareHole(5, 1.5, 0.5, 2.5, 1.5)]))).toBe('hole-outside');
	});

	it('refuses a near-touching hole before triangulation', () => {
		const close = evaluatePiercedProfile({
			outer: RECT,
			holes: [squareHole(5, 0.0005, 0.0005, 1, 1)],
		});
		expect(refusal(() => extrude(close))).toBe('hole-touching');
	});

	it('refuses nested holes and overlapping holes', () => {
		expect(
			refusal(() =>
				evaluatePiercedProfile({
					outer: RECT,
					holes: [squareHole(5, 0.2, 0.2, 1.8, 1.8), squareHole(6, 0.5, 0.5, 1, 1)],
				}),
			),
		).toBe('hole-nesting');
		expect(
			refusal(() =>
				evaluatePiercedProfile({
					outer: RECT,
					holes: [squareHole(5, 0.2, 0.2, 1.2, 1.2), squareHole(6, 1, 1, 1.8, 1.8)],
				}),
			),
		).toBe('hole-touching');
	});

	it('refuses a zero-area or self-intersecting hole', () => {
		const collinear: ProfileHole = {
			key: 5,
			outline: [
				{ key: 51, u: 0.5, v: 0.5, smooth: false },
				{ key: 52, u: 1, v: 0.5, smooth: false },
				{ key: 53, u: 1.5, v: 0.5, smooth: false },
			],
		};
		expect(refusal(() => evaluatePiercedProfile({ outer: RECT, holes: [collinear] }))).toBe('collinear');
		const bowtie: ProfileHole = {
			key: 6,
			outline: [
				{ key: 61, u: 0.5, v: 0.5, smooth: false },
				{ key: 62, u: 1.5, v: 1.5, smooth: false },
				{ key: 63, u: 1.5, v: 0.5, smooth: false },
				{ key: 64, u: 0.5, v: 1.5, smooth: false },
			],
		};
		expect(refusal(() => evaluatePiercedProfile({ outer: RECT, holes: [bowtie] }))).toBe(
			'self-intersecting',
		);
	});

	it('refuses curved, nested-by-design and duplicate hole identities', () => {
		const curved = squareHole(5, 0.5, 0.5, 1.5, 1.5);
		expect(
			refusal(() =>
				evaluatePiercedProfile({
					outer: RECT,
					holes: [{ ...curved, outline: curved.outline.map((anchor) => ({ ...anchor, smooth: true })) }],
				}),
			),
		).toBe('curved-hole');
		expect(
			refusal(() =>
				evaluatePiercedProfile({
					outer: RECT,
					holes: [squareHole(5, 0.5, 0.5, 1.5, 1.5), squareHole(5, 0.3, 0.3, 1.7, 1.7, 100)],
				}),
			),
		).toBe('duplicate-key');
	});

	it('refuses more than eight holes and more than 256 control vertices', () => {
		const many = Array.from({ length: 9 }, (_, index) =>
			squareHole(10 + index, 0.02 * index, 0.02 * index, 0.02 * index + 0.015, 0.02 * index + 0.015),
		);
		expect(refusal(() => evaluatePiercedProfile({ outer: RECT, holes: many }))).toBe('too-many-holes');

		const outline: ProfileAnchor[] = [];
		const radius = 1;
		for (let index = 0; index < 253; index += 1) {
			const angle = (Math.PI * 2 * index) / 253;
			outline.push({
				key: index + 1,
				u: Math.cos(angle) * radius,
				v: Math.sin(angle) * radius,
				smooth: false,
			});
		}
		expect(
			refusal(() =>
				evaluatePiercedProfile({
					outer: outline,
					holes: [squareHole(500, -0.1, -0.1, 0.1, 0.1, 501)],
				}),
			),
		).toBe('too-many-vertices');
	});

	it('refuses a hole outside the outer ring', () => {
		expect(refusal(() => pierced('plan', [squareHole(5, 3, 3, 4, 4)]))).toBe('hole-outside');
	});

	it('refuses a clockwise hole rather than silently reversing accepted source', () => {
		const clockwise = squareHole(5, 0.5, 0.5, 1.5, 1.5);
		expect(
			refusal(() =>
				evaluatePiercedProfile({
					outer: RECT,
					holes: [{ ...clockwise, outline: [...clockwise.outline].reverse() }],
				}),
			),
		).toBe('clockwise');
	});
});
