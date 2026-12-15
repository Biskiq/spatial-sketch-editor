/**
 * G3 navigation · object-local exit-table witnesses.
 *
 * The table is qualified against the settled G3 dielectric authority
 * (`sampleDielectric`) and against independent analytic box/sphere geometry.
 * These are geometry-only tests: no camera, sky, room or occurrence transform.
 */
import { describe, expect, it } from 'vitest';
import { Box3, Ray, Sphere, Vector3 } from 'three';
import { sampleDielectric } from '@portfolio/project-model/materials';
import {
	buildSolidExitTable,
	cubeDirection,
	cubeDirectionDecode,
	cubeFaceUV,
	fresnelDielectric,
	octDecode,
	octEncode,
	SOLID_EXIT_DIRECTION_COUNT,
	SOLID_EXIT_DIRECTION_FACE_RES,
	type SolidExitCast,
	type SolidExitSample,
	type SolidExitTable,
} from '$lib/render/optics/solid-exit-table';
import { solidMedium } from '$lib/render/optical/solid-medium';
import { tangentFrame } from '$lib/render/emitters/sampling';
import { toLocal, toWorld } from '$lib/render/transport/context';

type V3 = readonly [number, number, number];

const medium = solidMedium({
	transmittance: [1, 1, 1],
	distance: 1,
	refraction: { kind: 'constant', ior: 1.5 },
	roughness: 0,
});

function boxSamples(min: V3, max: V3, res = 4): SolidExitSample[] {
	const out: SolidExitSample[] = [];
	const axis = (i: number) => [min[i]!, max[i]!] as const;
	const add = (point: V3, normal: V3) => out.push({ point, normal, area: 1 });
	for (let i = 0; i < res; i += 1)
		for (let j = 0; j < res; j += 1) {
			const u = (i + 0.5) / res;
			const v = (j + 0.5) / res;
			const x = min[0]! + u * (max[0]! - min[0]!);
			const y = min[1]! + v * (max[1]! - min[1]!);
			const z = min[2]! + v * (max[2]! - min[2]!);
			add([x, y, max[2]!], [0, 0, 1]);
			add([x, y, min[2]!], [0, 0, -1]);
			add([max[0]!, y, z], [1, 0, 0]);
			add([min[0]!, y, z], [-1, 0, 0]);
			add([x, max[1]!, z], [0, 1, 0]);
			add([x, min[1]!, z], [0, -1, 0]);
		}
	return out;
}

function boxCast(min: V3, max: V3): SolidExitCast {
	const box = new Box3(new Vector3(...min), new Vector3(...max));
	const eps = 1e-6;
	return (origin, direction, maxDistance) => {
		const ray = new Ray(new Vector3(...origin), new Vector3(...direction).normalize());
		const point = ray.intersectBox(box, new Vector3());
		if (!point) return null;
		const distance = point.distanceTo(ray.origin);
		if (!(distance > 0) || distance > maxDistance) return null;
		let normal: V3 = [0, 0, 1];
		let triangle = 0;
		if (Math.abs(point.x - min[0]!) < eps) {
			normal = [-1, 0, 0];
			triangle = 1;
		} else if (Math.abs(point.x - max[0]!) < eps) {
			normal = [1, 0, 0];
			triangle = 2;
		} else if (Math.abs(point.y - min[1]!) < eps) {
			normal = [0, -1, 0];
			triangle = 3;
		} else if (Math.abs(point.y - max[1]!) < eps) {
			normal = [0, 1, 0];
			triangle = 4;
		} else if (Math.abs(point.z - min[2]!) < eps) {
			normal = [0, 0, -1];
			triangle = 5;
		}
		return {
			distance,
			point: point.toArray() as V3,
			geometricNormal: normal,
			shadingNormal: normal,
			triangle,
		};
	};
}

function sphereSamples(radius: number, theta = 12, phi = 24): SolidExitSample[] {
	const out: SolidExitSample[] = [];
	for (let i = 0; i < theta; i += 1) {
		const t = ((i + 0.5) / theta) * Math.PI;
		for (let j = 0; j < phi; j += 1) {
			const p = ((j + 0.5) / phi) * Math.PI * 2;
			const n: V3 = [Math.sin(t) * Math.cos(p), Math.cos(t), Math.sin(t) * Math.sin(p)];
			out.push({
				point: [n[0] * radius, n[1] * radius, n[2] * radius],
				normal: n,
				area: Math.sin(t),
			});
		}
	}
	return out;
}

function sphereCast(radius: number): SolidExitCast {
	const sphere = new Sphere(new Vector3(0, 0, 0), radius);
	return (origin, direction, maxDistance) => {
		const ray = new Ray(new Vector3(...origin), new Vector3(...direction).normalize());
		const point = ray.intersectSphere(sphere, new Vector3());
		if (!point) return null;
		const distance = point.distanceTo(ray.origin);
		if (!(distance > 0) || distance > maxDistance) return null;
		const normal = point.clone().normalize().toArray() as V3;
		return {
			distance,
			point: point.toArray() as V3,
			geometricNormal: normal,
			shadingNormal: normal,
			triangle: 0,
		};
	};
}

function cellAt(table: SolidExitTable, point: V3, normal: V3, direction: V3) {
	const { face, u, v } = cubeFaceUV(point, normal, table.center, table.half);
	const ix = Math.min(table.patchRes - 1, Math.floor(u * table.patchRes));
	const iy = Math.min(table.patchRes - 1, Math.floor(v * table.patchRes));
	const patch = table.lookup[face * table.patchRes ** 2 + iy * table.patchRes + ix]!;
	const dir = cubeDirection(direction);
	const dx = Math.min(
		table.directionFaceRes - 1,
		Math.floor(dir.u * table.directionFaceRes),
	);
	const dy = Math.min(
		table.directionFaceRes - 1,
		Math.floor(dir.v * table.directionFaceRes),
	);
	const d =
		dir.face * table.directionFaceRes ** 2 +
		dy * table.directionFaceRes +
		dx;
	const width = table.patchCount * 3;
	const base = (d * width + patch * 3) * 4;
	const a = table.table.slice(base, base + 4);
	const b = table.table.slice(base + 4, base + 8);
	const c = table.table.slice(base + 8, base + 12);
	const meta = c[3]!;
	return {
		patch,
		d,
		offset: [a[0]!, a[1]!, a[2]!] as V3,
		distance: a[3]!,
		normal: octDecode(b[0]!, b[1]!),
		direction: octDecode(b[2]!, b[3]!),
		transmission: [c[0]!, c[1]!, c[2]!] as V3,
		valid: meta % 2 >= 0.5,
		tir: Math.floor(meta / 2) % 8,
	};
}

function representativeFor(
	samples: readonly SolidExitSample[],
	table: SolidExitTable,
	point: V3,
	normal: V3,
): V3 {
	const { face, u, v } = cubeFaceUV(point, normal, table.center, table.half);
	const baseX = Math.min(3, Math.floor(u * 4));
	const baseY = Math.min(3, Math.floor(v * 4));
	let sum: V3 = [0, 0, 0];
	let count = 0;
	for (const sample of samples) {
		const cell = cubeFaceUV(sample.point, sample.normal, table.center, table.half);
		if (cell.face !== face) continue;
		const x = Math.min(7, Math.floor(cell.u * 8));
		const y = Math.min(7, Math.floor(cell.v * 8));
		if (x < baseX * 2 || x >= baseX * 2 + 2 || y < baseY * 2 || y >= baseY * 2 + 2) continue;
		sum = [sum[0] + sample.point[0], sum[1] + sample.point[1], sum[2] + sample.point[2]];
		count += 1;
	}
	return [sum[0] / count, sum[1] / count, sum[2] / count];
}

describe('G3 navigation exit table', () => {
	it('round-trips octahedral directions', () => {
		for (const d of [
			[0, 0, 1],
			[0, 0, -1],
			[1, 0, 0],
			[-1, 0, 0],
			[0.3, -0.4, 0.866],
			[-0.2, 0.7, -0.68],
		] as V3[]) {
			const [u, v] = octEncode(d);
			const back = octDecode(u, v);
			expect(Math.abs(back[0] - d[0])).toBeLessThan(5e-3);
			expect(Math.abs(back[1] - d[1])).toBeLessThan(5e-3);
			expect(Math.abs(back[2] - d[2])).toBeLessThan(5e-3);
		}
	});

	it('reconstructs a slab exit, distance, normal and exit Fresnel', () => {
		const min: V3 = [-1, -1, -0.25];
		const max: V3 = [1, 1, 0.25];
		const samples = boxSamples(min, max);
		const table = buildSolidExitTable({
			mesh: 'slab',
			medium,
			bounds: { min, max },
			samples,
			cast: boxCast(min, max),
		});
		expect(table).not.toBeNull();
		const cell = cellAt(table!, [0, 0, 0.25], [0, 0, 1], [0, 0, -1]);
		expect(cell.valid).toBe(true);
		expect(cell.offset[0]).toBeCloseTo(0, 5);
		expect(cell.offset[1]).toBeCloseTo(0, 5);
		expect(cell.offset[2]).toBeCloseTo(-0.5, 5);
		expect(cell.distance).toBeCloseTo(0.5, 5);
		expect(cell.normal[2]).toBeCloseTo(-1, 5);
		expect(cell.direction[2]).toBeCloseTo(1, 5);
		expect(cell.transmission[0]).toBeCloseTo(1 - fresnelDielectric(1, 1 / 1.5, 1), 5);
	});

	it('matches the settled G3 dielectric authority at an oblique exit', () => {
		const min: V3 = [-1, -1, -0.25];
		const max: V3 = [1, 1, 0.25];
		const samples = boxSamples(min, max);
		const table = buildSolidExitTable({
			mesh: 'slab-oblique',
			medium,
			bounds: { min, max },
			samples,
			cast: boxCast(min, max),
		})!;
		const entry: V3 = [0.1, -0.05, 0.25];
		const normal: V3 = [0, 0, 1];
		const direction = cubeDirectionDecode(
			5,
			(3 + 0.5) / SOLID_EXIT_DIRECTION_FACE_RES,
			(2 + 0.5) / SOLID_EXIT_DIRECTION_FACE_RES,
		);
		const cell = cellAt(table, entry, normal, direction);
		expect(cell.valid).toBe(true);
		const rep = representativeFor(samples, table, entry, normal);
		const cast = boxCast(min, max);
		const hit = cast(
			[rep[0] + direction[0] * 1e-4, rep[1] + direction[1] * 1e-4, rep[2] + direction[2] * 1e-4],
			direction,
			10,
		)!;
		expect(hit).not.toBeNull();
		const reconstructed: V3 = [
			rep[0] + cell.offset[0],
			rep[1] + cell.offset[1],
			rep[2] + cell.offset[2],
		];
		expect(reconstructed[0]).toBeCloseTo(hit.point[0], 4);
		expect(reconstructed[1]).toBeCloseTo(hit.point[1], 4);
		expect(reconstructed[2]).toBeCloseTo(hit.point[2], 4);
		// The table stores the outward exit normal; G3's local frame uses the
		// inward normal on the arrival side.
		const inward: V3 = [-hit.geometricNormal[0], -hit.geometricNormal[1], -hit.geometricNormal[2]];
		const [tx, bx] = tangentFrame(inward);
		const wo = toLocal(direction, tx, bx, inward);
		const sample = sampleDielectric(
			{ eta: 1.5, roughness: 0 },
			wo,
			1,
			0.5,
			0.5,
			'radiance',
		);
		expect(sample?.event).toBe('transmission');
		const expected = toWorld(sample!.wi, tx, bx, inward);
		expect(cell.direction[0]).toBeCloseTo(expected[0], 4);
		expect(cell.direction[1]).toBeCloseTo(expected[1], 4);
		expect(cell.direction[2]).toBeCloseTo(expected[2], 4);
	});

	it('records a TIR chain and a valid final exit', () => {
		const min: V3 = [-1, -1, -0.25];
		const max: V3 = [1, 1, 0.25];
		const samples = boxSamples(min, max);
		const table = buildSolidExitTable({
			mesh: 'slab-tir',
			medium,
			bounds: { min, max },
			samples,
			cast: boxCast(min, max),
		})!;
		let found = false;
		for (let face = 0; face < 6 && !found; face += 1)
			for (let iy = 0; iy < SOLID_EXIT_DIRECTION_FACE_RES && !found; iy += 1)
				for (let ix = 0; ix < SOLID_EXIT_DIRECTION_FACE_RES && !found; ix += 1) {
					const direction = cubeDirectionDecode(
						face,
						(ix + 0.5) / SOLID_EXIT_DIRECTION_FACE_RES,
						(iy + 0.5) / SOLID_EXIT_DIRECTION_FACE_RES,
					);
					const cell = cellAt(table, [0, 0, 0.25], [0, 0, 1], direction);
					if (cell.valid && cell.tir > 0) {
						found = true;
						expect(cell.direction.every(Number.isFinite)).toBe(true);
						expect(Math.hypot(...cell.direction)).toBeCloseTo(1, 4);
					}
				}
		expect(found).toBe(true);
		expect(SOLID_EXIT_DIRECTION_COUNT).toBe(150);
	});

	it('subdivides a curved body where the exit offset varies', () => {
		const radius = 1;
		const min: V3 = [-radius, -radius, -radius];
		const max: V3 = [radius, radius, radius];
		const table = buildSolidExitTable({
			mesh: 'sphere',
			medium,
			bounds: { min, max },
			samples: sphereSamples(radius),
			cast: sphereCast(radius),
		})!;
		expect(table.patchCount).toBeGreaterThan(96);
		expect(table.patchCount).toBeLessThanOrEqual(384);
		expect(table.stats.subdivisions).toBeGreaterThan(0);
		expect(table.bytes).toBeLessThan(2 * 1024 * 1024);
	});

	it('marks an unclosed body invalid instead of inventing an exit', () => {
		const min: V3 = [-1, -1, -0.25];
		const max: V3 = [1, 1, 0.25];
		const samples = boxSamples(min, max);
		const table = buildSolidExitTable({
			mesh: 'open',
			medium,
			bounds: { min, max },
			samples,
			cast: () => null,
		})!;
		const cell = cellAt(table, [0, 0, 0.25], [0, 0, 1], [0, 0, -1]);
		expect(cell.valid).toBe(false);
		expect(cell.transmission).toEqual([0, 0, 0]);
	});
});
