/**
 * T5.P01.S01 — the native-form render derivative.
 *
 * The kernel emits positions, indices and regions only; this adapter is where
 * normals and metre-scale UVs come from, so the tests pin exactly those:
 * positions survive as Float32, every normal is unit length, caps and sides use
 * their own metre mapping, and dispose is a real lease release.
 */
import { describe, expect, it, vi } from 'vitest';
import {
	evaluatePiercedProfile,
	evaluateProfile,
	extrudeProfile,
	revolveProfile,
	type FormMesh
} from '@portfolio/geometry-core';
import { buildFormGeometry } from '$lib/render/entities/form-geometry';
import type { SceneFormPlane } from '@portfolio/project-model/scene';

function unitSquareMesh(plane: SceneFormPlane, extent = 1): FormMesh {
	const outline = [
		{ key: 1, u: 0, v: 0, smooth: false },
		{ key: 2, u: 1, v: 0, smooth: false },
		{ key: 3, u: 1, v: 1, smooth: false },
		{ key: 4, u: 0, v: 1, smooth: false }
	];
	return extrudeProfile({
		profile: evaluateProfile(outline),
		extent,
		scale: [1, 1, 1],
		plane
	});
}

describe('buildFormGeometry', () => {
	it('carries positions and indices from the canonical mesh', () => {
		const mesh = unitSquareMesh('plan');
		const geometry = buildFormGeometry(mesh, 'plan');
		const position = geometry.getAttribute('position');
		expect(position.count).toBe(mesh.positions.length / 3);
		expect(position.array).toBeInstanceOf(Float32Array);
		for (let index = 0; index < mesh.positions.length; index += 1) {
			expect(position.array[index]).toBeCloseTo(mesh.positions[index]!, 6);
		}
		expect(geometry.getIndex()!.count).toBe(mesh.indices.length);
		geometry.dispose();
	});

	it('computes one unit normal per vertex', () => {
		const geometry = buildFormGeometry(unitSquareMesh('plan'), 'plan');
		const normal = geometry.getAttribute('normal');
		expect(normal.count).toBe(geometry.getAttribute('position').count);
		for (let vertex = 0; vertex < normal.count; vertex += 1) {
			const length = Math.hypot(normal.getX(vertex), normal.getY(vertex), normal.getZ(vertex));
			expect(length).toBeCloseTo(1, 5);
		}
		geometry.dispose();
	});

	it('uses metre UVs on a plan form: caps (x, z), sides arclength and height', () => {
		const mesh = unitSquareMesh('plan');
		const geometry = buildFormGeometry(mesh, 'plan');
		const uv = geometry.getAttribute('uv');
		const points = mesh.segmentKeys.length;
		const position = mesh.positions;

		// Both cap rings project their own local (x, z).
		for (let vertex = 0; vertex < points * 2; vertex += 1) {
			expect(uv.getX(vertex)).toBeCloseTo(position[vertex * 3]!, 6);
			expect(uv.getY(vertex)).toBeCloseTo(position[vertex * 3 + 2]!, 6);
		}

		// The unit square's perimeter is 4 m; side UVs run along it, one metre per
		// profile edge, and the vertical axis is the extrusion height in metres.
		const sideStart = points * 2;
		const uValues = new Set<number>();
		for (let vertex = sideStart; vertex < uv.count; vertex += 1) {
			const u = uv.getX(vertex);
			const v = uv.getY(vertex);
			expect(u).toBeGreaterThanOrEqual(0);
			expect(u).toBeLessThanOrEqual(4);
			expect([0, 1]).toContain(v);
			uValues.add(Number(u.toFixed(6)));
		}
		expect([...uValues].sort((left, right) => left - right)).toEqual([0, 1, 2, 3]);
		geometry.dispose();
	});

	it('uses metre UVs on an elevation form: caps (x, y), sides arclength and depth', () => {
		const mesh = unitSquareMesh('elevation', 0.5);
		const geometry = buildFormGeometry(mesh, 'elevation');
		const uv = geometry.getAttribute('uv');
		const points = mesh.segmentKeys.length;

		for (let vertex = 0; vertex < points * 2; vertex += 1) {
			expect(uv.getX(vertex)).toBeCloseTo(mesh.positions[vertex * 3]!, 6);
			expect(uv.getY(vertex)).toBeCloseTo(mesh.positions[vertex * 3 + 1]!, 6);
		}
		for (let vertex = points * 2; vertex < uv.count; vertex += 1) {
			expect([0, 0.5]).toContain(Number(uv.getY(vertex).toFixed(6)));
		}
		geometry.dispose();
	});

	it('walks side arclength through smooth samples without leaving the perimeter', () => {
		const outline = [
			{ key: 1, u: 0, v: 0, smooth: false },
			{ key: 2, u: 1, v: 0, smooth: true },
			{ key: 3, u: 1, v: 1, smooth: false }
		];
		const mesh = extrudeProfile({
			profile: evaluateProfile(outline),
			extent: 1,
			scale: [1, 1, 1],
			plane: 'plan'
		});
		const geometry = buildFormGeometry(mesh, 'plan');
		const uv = geometry.getAttribute('uv');
		const points = mesh.segmentKeys.length;
		const perimeter = 2 + Math.SQRT2;
		const uValues: number[] = [];
		let previous = -Infinity;
		for (let vertex = points * 2; vertex < uv.count; vertex += 1) {
			const u = uv.getX(vertex);
			expect(u).toBeGreaterThanOrEqual(0);
			expect(u).toBeLessThanOrEqual(perimeter + 1e-6);
			// The outer loop keeps its landed seam: the closing quad runs from the
			// perimeter back to zero. Every other step runs forward along arclength.
			if (u < previous - 1e-6) {
				// Only the landed closing seam may step back, and it steps to zero.
				expect(u).toBe(0);
			}
			expect(uValues.length === 0 || u >= 0).toBe(true);
			previous = u;
			uValues.push(Number(u.toFixed(6)));
		}
		// One value per profile point: the smooth run adds samples, not repeats.
		expect(new Set(uValues).size).toBeGreaterThanOrEqual(points);
		expect([...new Set(uValues)].sort((a, b) => a - b)[0]).toBe(0);
		expect(uValues.at(-1)).toBe(0);
		geometry.dispose();
	});

	it('gives every hole loop its own arclength and duplicated closing seam', () => {
		const outline = [
			{ key: 1, u: 0, v: 0, smooth: false },
			{ key: 2, u: 4, v: 0, smooth: false },
			{ key: 3, u: 4, v: 4, smooth: false },
			{ key: 4, u: 0, v: 4, smooth: false }
		];
		const profile = evaluatePiercedProfile({
			outer: outline,
			holes: [
				{
					key: 5,
					outline: [
						{ key: 6, u: 1, v: 1, smooth: false },
						{ key: 7, u: 2, v: 1, smooth: false },
						{ key: 8, u: 2, v: 2, smooth: false },
						{ key: 9, u: 1, v: 2, smooth: false }
					]
				}
			]
		});
		const mesh = extrudeProfile({ profile, extent: 1, scale: [1, 1, 1], plane: 'plan' });
		const geometry = buildFormGeometry(mesh, 'plan');
		const uv = geometry.getAttribute('uv');
		const hole = mesh.loops.findIndex((loop) => loop.kind === 'hole');
		expect(hole).toBeGreaterThan(0);
		const values: number[] = [];
		for (let vertex = 0; vertex < uv.count; vertex += 1) {
			if (mesh.vertexLoop[vertex] !== hole) continue;
			values.push(Number(uv.getX(vertex).toFixed(6)));
		}
		expect(values.length).toBeGreaterThan(0);
		expect(values[0]).toBe(0);
		// A 1 m square hole has a 4 m perimeter; the closing quad ends there, not
		// at zero, so its texture seam is duplicated rather than mirrored.
		expect(Math.max(...values)).toBeCloseTo(4, 6);
		expect(values.every((value) => value >= 0 && value <= 4 + 1e-6)).toBe(true);
		geometry.dispose();
	});

	it('releases through dispose exactly like any other owned geometry', () => {
		const geometry = buildFormGeometry(unitSquareMesh('plan'), 'plan');
		const released = vi.fn();
		geometry.addEventListener('dispose', released);
		geometry.dispose();
		expect(released).toHaveBeenCalledTimes(1);
	});

	it('refuses a mesh with no cap layout rather than drawing garbage', () => {
		const mesh = unitSquareMesh('plan');
		const truncated = { ...mesh, positions: mesh.positions.subarray(0, 9) };
		expect(() => buildFormGeometry(truncated, 'plan')).toThrow(/base and a top cap/);
	});

	it('builds revolved geometry with welded seam normals and duplicated UV seam vertices', () => {
		const mesh = revolveProfile({
			profile: evaluateProfile([
				{ key: 1, u: 0, v: 0, smooth: false },
				{ key: 2, u: 0.5, v: 0, smooth: false },
				{ key: 3, u: 0.5, v: 1, smooth: false },
				{ key: 4, u: 0, v: 1, smooth: false }
			]),
			axis: 'y',
			seam: 0,
			scale: [1, 1, 1]
		});
		const geometry = buildFormGeometry(mesh, 'plan');
		const pos = geometry.getAttribute('position');
		const normal = geometry.getAttribute('normal');
		const uv = geometry.getAttribute('uv');
		const baseVertexCount = mesh.positions.length / 3;

		// Only the UV seam vertices at step 0 (off-axis rings) are duplicated.
		expect(pos.count).toBeGreaterThan(baseVertexCount);
		expect(geometry.getIndex()?.count).toBe(mesh.indices.length);

		// Every vertex normal is unit length.
		for (let i = 0; i < normal.count; i += 1) {
			const len = Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i));
			expect(len).toBeCloseTo(1, 5);
		}

		// Metre UVs span [0, 2πr] = [0, π] around radius 0.5 m and [0, perimeter] along V.
		let maxU = 0;
		let maxV = 0;
		for (let i = 0; i < uv.count; i += 1) {
			if (uv.getX(i) > maxU) maxU = uv.getX(i);
			if (uv.getY(i) > maxV) maxV = uv.getY(i);
		}
		expect(maxU).toBeCloseTo(Math.PI, 4);
		expect(maxV).toBeCloseTo(2.0, 4);
		// Every seam-crossing duplicated vertex shares exact position, V, and normal with a step-0 source
		// while carrying u = 2πr instead of u = 0.
		for (let d = baseVertexCount; d < pos.count; d += 1) {
			const sx = pos.getX(d);
			const sy = pos.getY(d);
			const sz = pos.getZ(d);
			const sv = uv.getY(d);
			let matched = false;
			for (let i = 0; i < baseVertexCount; i += 1) {
				if (
					Math.abs(pos.getX(i) - sx) < 1e-6 &&
					Math.abs(pos.getY(i) - sy) < 1e-6 &&
					Math.abs(pos.getZ(i) - sz) < 1e-6 &&
					Math.abs(uv.getX(i)) < 1e-6 &&
					Math.abs(uv.getY(i) - sv) < 1e-6 &&
					Math.abs(normal.getX(i) - normal.getX(d)) < 1e-5 &&
					Math.abs(normal.getY(i) - normal.getY(d)) < 1e-5 &&
					Math.abs(normal.getZ(i) - normal.getZ(d)) < 1e-5
				) {
					matched = true;
					break;
				}
			}
			expect(matched).toBe(true);
			expect(uv.getX(d)).toBeCloseTo(Math.PI, 4);
		}
		geometry.dispose();
	});

	it('preserves monotonic metric UVs under nonuniform radial scaling', () => {
		const mesh = revolveProfile({
			profile: evaluateProfile([
				{ key: 1, u: 0, v: 0, smooth: false },
				{ key: 2, u: 0.5, v: 0, smooth: false },
				{ key: 3, u: 0.5, v: 1, smooth: false },
				{ key: 4, u: 0, v: 1, smooth: false }
			]),
			axis: 'y',
			seam: 0,
			scale: [2, 1, 1]
		});
		const geometry = buildFormGeometry(mesh, 'plan');
		const uv = geometry.getAttribute('uv');
		const baseVertexCount = mesh.positions.length / 3;
		const { angularSteps, vertexStep } = mesh.revolve!;

		// Independent numerical witness for ellipse perimeter with semi-axes a = 1.0 m, b = 0.5 m.
		const samples = 4096;
		let expectedPerimeter = 0;
		for (let i = 0; i < samples; i += 1) {
			const theta = ((i + 0.5) / samples) * 2 * Math.PI;
			expectedPerimeter +=
				Math.hypot(-1.0 * Math.sin(theta), 0.5 * Math.cos(theta)) * ((2 * Math.PI) / samples);
		}

		// Ring 1 (bottom outer edge, vertices 1..64) must have strictly monotonic U in [0, expectedPerimeter).
		let prevU = -1;
		for (let step = 0; step < angularSteps; step += 1) {
			const vIdx = 1 + step;
			expect(vertexStep[vIdx]).toBe(step);
			const u = uv.getX(vIdx);
			expect(u).toBeGreaterThan(prevU);
			prevU = u;
		}
		// Duplicated seam vertices must carry exact ellipse perimeter (not 2π * 1.0 = 6.283).
		for (let d = baseVertexCount; d < uv.count; d += 1) {
			expect(uv.getX(d)).toBeCloseTo(expectedPerimeter, 4);
		}
		// Meridian arclength V on the bottom disc reflects true scaled radial distance:
		// step 0 (+X, scale 2) -> 1.0 m; step 16 (-Z, scale 1) -> 0.5 m.
		expect(uv.getY(1)).toBeCloseTo(1.0, 5);
		expect(uv.getY(1 + 16)).toBeCloseTo(0.5, 5);

		geometry.dispose();
	});
});
