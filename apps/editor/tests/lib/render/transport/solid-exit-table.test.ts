/**
 * G3 navigation · independent object-local exit-table witnesses.
 *
 * Expected values come from independent analytic geometry and Snell/Fresnel
 * formulas written here, not from production optics calls. The tests cover
 * the packing contract, identifier boundary values, adaptive coverage and
 * explicit refusal, and the CPU mirror of the shader sampler.
 */
import { describe, expect, it } from 'vitest';
import {
	buildSolidExitTable,
	cubeDirection,
	cubeDirectionDecode,
	cubeFaceUV,
	fresnelDielectric,
	octDecode,
	octEncode,
	sampleSolidExitTable,
	SOLID_EXIT_DIRECTION_COUNT,
	SOLID_EXIT_DIRECTION_FACE_RES,
	SOLID_EXIT_MAX_PATCHES,
	SOLID_EXIT_TEXELS,
	SOLID_EXIT_TOLERANCE,
	type SolidExitTable,
} from '$lib/render/optics/solid-exit-table';
import { solidTableKey } from '$lib/render/optics/solid-exit-table';
import {
	buildBoxTable,
	buildSphereTable,
	testMedium,
	type V3,
} from './solid-fixtures';

/** Independent unpolarised Fresnel from angles, not production code. */
function analyticFresnel(cosI: number, n1: number, n2: number): number {
	const sinI2 = 1 - cosI * cosI;
	const sinT2 = (n1 / n2) ** 2 * sinI2;
	if (sinT2 >= 1) return 1;
	const cosT = Math.sqrt(1 - sinT2);
	const rs = (n1 * cosI - n2 * cosT) / (n1 * cosI + n2 * cosT);
	const rp = (n2 * cosI - n1 * cosT) / (n2 * cosI + n1 * cosT);
	return 0.5 * (rs * rs + rp * rp);
}

/** Independent vector Snell refraction across an interface (n1 -> n2). */
function analyticRefract(d: V3, outward: V3, n1: number, n2: number): V3 | null {
	const eta = n1 / n2;
	const cosI = d[0] * outward[0] + d[1] * outward[1] + d[2] * outward[2];
	const sinT2 = eta * eta * (1 - cosI * cosI);
	if (sinT2 >= 1) return null;
	const cosT = Math.sqrt(1 - sinT2);
	const k = cosT - eta * cosI;
	return [
		eta * d[0] + k * outward[0],
		eta * d[1] + k * outward[1],
		eta * d[2] + k * outward[2],
	];
}

function octRoundTrip(d: V3): V3 {
	const [u, v] = octEncode(d);
	return octDecode(u, v);
}

function makeSyntheticTable(patchCount: number): SolidExitTable {
	const patchRes = 8;
	const directionFaceRes = 5;
	const directionCount = 6 * directionFaceRes ** 2;
	const intervals = directionFaceRes - 1;
	const lookup = new Float32Array(6 * patchRes ** 2).fill(-1);
	const support = new Uint8Array(patchCount * 6 * intervals ** 2).fill(1);
	const width = patchCount * 5;
	const table = new Float32Array(width * (directionCount + 1) * 4);
	const patchReps = new Float32Array(patchCount * 3);
	for (let row = 0; row < directionCount; row += 1)
		for (let patch = 0; patch < patchCount; patch += 1) {
			const base = (row * width + patch * 5) * 4;
			// Unique, exactly representable float32 identifiers (integers < 2^24).
			table[base] = patch * 1000 + row;
			table[base + 1] = patch;
			table[base + 2] = row;
			table[base + 3] = patch + 0.25;
			table[base + 4] = 0.5; // oct(up) normal
			table[base + 5] = 0.5;
			table[base + 6] = 0.5; // oct(up) direction
			table[base + 7] = 0.5;
			// Texels 2–4: zero entry-position gradients, flags, branch tag.
			table[base + 18] = 1; // valid, no TIR
			table[base + 19] = patch + 1;
		}
	const cpuBytes = lookup.byteLength + support.byteLength + table.byteLength;
	return {
		key: solidTableKey('synthetic', '1.5', [0]),
		mesh: 'synthetic',
		medium: '1.5',
		materialIndices: [0],
		bounds: { min: [-1, -1, -1], max: [1, 1, 1] },
		center: [0, 0, 0],
		half: [1, 1, 1],
		ior: 1.5,
		patchCount,
		patchRes,
		directionFaceRes,
		directionCount,
		lookup,
		support,
		table,
		patchReps,
		cpuBytes,
		gpuBytes: cpuBytes,
		bytes: cpuBytes * 2,
		scratchBytes: 0,
		transferBytes: cpuBytes,
		labels: ['solid-navigation-table'],
		stats: {
			triangles: 0,
			samples: 0,
			branches: 0,
			patches: patchCount,
			subdivisions: 0,
			discardedPatches: 0,
			maxDepth: 3,
			refusedNodes: 0,
			refusedIntervals: 0,
			invalidCells: 0,
			validationCasts: 0,
			casts: 0,
			scratchBytes: 0,
			milliseconds: 0,
		},
	};
}

function entryOnFace(face: number, ix: number, iy: number): { point: V3; normal: V3 } {
	const u = (ix + 0.5) / 8;
	const v = (iy + 0.5) / 8;
	const x = u * 2 - 1;
	const y = v * 2 - 1;
	switch (face) {
		case 0:
			return { point: [1, y, x], normal: [1, 0, 0] };
		case 1:
			return { point: [-1, y, -x], normal: [-1, 0, 0] };
		case 2:
			return { point: [x, 1, -y], normal: [0, 1, 0] };
		case 3:
			return { point: [x, -1, y], normal: [0, -1, 0] };
		case 4:
			return { point: [-x, y, 1], normal: [0, 0, 1] };
		default:
			return { point: [x, y, -1], normal: [0, 0, -1] };
	}
}

describe('G3 exit table encodings and packing contract', () => {
	it('round-trips octahedral and cube-face directions across faces', () => {
		for (const d of [
			[0, 0, 1],
			[0, 0, -1],
			[1, 0, 0],
			[-1, 0, 0],
			[0, 1, 0],
			[0, -1, 0],
			[0.3, -0.4, 0.866],
			[-0.2, 0.7, -0.68],
		] as V3[]) {
			const back = octRoundTrip(d);
			for (let k = 0; k < 3; k += 1) expect(Math.abs(back[k]! - d[k]!)).toBeLessThan(6e-3);
		}
		for (let face = 0; face < 6; face += 1) {
			for (let iy = 0; iy < SOLID_EXIT_DIRECTION_FACE_RES; iy += 1)
				for (let ix = 0; ix < SOLID_EXIT_DIRECTION_FACE_RES; ix += 1) {
					const u = ix / (SOLID_EXIT_DIRECTION_FACE_RES - 1);
					const v = iy / (SOLID_EXIT_DIRECTION_FACE_RES - 1);
					const d = cubeDirectionDecode(face, u, v);
					const encoded = cubeDirection(d);
					// Dominant-axis ties at cube-face corners canonicalise to the
					// first axis, so only strict face interiors keep the face id.
					if (u > 0 && u < 1 && v > 0 && v < 1) {
						expect(encoded.face).toBe(face);
						expect(encoded.u).toBeCloseTo(u, 5);
						expect(encoded.v).toBeCloseTo(v, 5);
					}
					const back = cubeDirectionDecode(encoded.face, encoded.u, encoded.v);
					expect(Math.abs(back[0] - d[0])).toBeLessThan(1e-4);
					expect(Math.abs(back[1] - d[1])).toBeLessThan(1e-4);
					expect(Math.abs(back[2] - d[2])).toBeLessThan(1e-4);
				}
		}
		// Axis-aligned directions are exact face centres after dominant-axis normalization.
		for (const [d, face] of [
			[[1, 0, 0], 0],
			[[-1, 0, 0], 1],
			[[0, 1, 0], 2],
			[[0, -1, 0], 3],
			[[0, 0, 1], 4],
			[[0, 0, -1], 5],
		] as [V3, number][]) {
			const e = cubeDirection(d);
			expect(e.face).toBe(face);
			expect(e.u).toBeCloseTo(0.5, 9);
			expect(e.v).toBeCloseTo(0.5, 9);
		}
		// Scaling a direction must not change its dominant-axis face cell.
		for (const d of [
			[0.2, 0.9, -0.3],
			[-4, 1, -2],
			[0.1, -0.2, 5],
		] as V3[]) {
			const a = cubeDirection(d);
			const b = cubeDirection([d[0] * 37, d[1] * 37, d[2] * 37]);
			expect(b.face).toBe(a.face);
			expect(b.u).toBeCloseTo(a.u, 9);
			expect(b.v).toBeCloseTo(a.v, 9);
		}
	});

	it('qualifies patch-id boundaries 254, 255, 256 and 383 without overflow', () => {
		const table = makeSyntheticTable(SOLID_EXIT_MAX_PATCHES);
		expect(table.patchCount).toBe(384);
		const ids = [0, 253, 254, 255, 256, 257, 382, 383];
		let id = 0;
		for (let face = 0; face < 6; face += 1)
			for (let iy = 0; iy < 8; iy += 1)
				for (let ix = 0; ix < 8; ix += 1) {
					table.lookup[face * 64 + iy * 8 + ix] =
						ix === 7 && iy === 7 ? -1 : ids[id % ids.length]!;
					id += 1;
				}
		for (const patch of ids) {
			// Find one cell that points at this patch and one exact direction node.
			const cellIndex = [...table.lookup].findIndex((v) => v === patch);
			expect(cellIndex).toBeGreaterThanOrEqual(0);
			const face = Math.floor(cellIndex / 64);
			const local = cellIndex % 64;
			const iy = Math.floor(local / 8);
			const ix = local % 8;
			const { point, normal } = entryOnFace(face, ix, iy);
			// Face-centre direction node (face 4, ix=2, iy=2): canonical row 112.
			const direction = cubeDirectionDecode(4, 0.5, 0.5);
			const row = 4 * 25 + 2 * 5 + 2;
			const sampled = sampleSolidExitTable(table, point, normal, direction);
			expect(sampled.valid).toBe(true);
			expect(sampled.patch).toBe(patch);
			expect(sampled.cellX).toBe(ix);
			expect(sampled.cellY).toBe(iy);
			// Blended offset at an exact node equals that node's unique record.
			expect(sampled.offset[0]).toBeCloseTo(patch * 1000 + row, 0);
			expect(sampled.offset[1]).toBeCloseTo(patch, 3);
			expect(sampled.offset[2]).toBeCloseTo(row, 2);
			expect(sampled.direction[1]).toBeCloseTo(0, 6);
			expect(sampled.direction[2]).toBeCloseTo(1, 6);
		}
		// The sentinel cell (face 0, ix=7, iy=7) must refuse, not borrow 383.
		const refused = sampleSolidExitTable(
			table,
			entryOnFace(0, 7, 7).point,
			entryOnFace(0, 7, 7).normal,
			cubeDirectionDecode(4, 0.5, 0.5),
		);
		expect(refused.valid).toBe(false);
		expect(refused.patch).toBe(-1);
	});

	it('refuses queries whose support flag is clear or four nodes disagree', () => {
		const table = makeSyntheticTable(4);
		for (let i = 0; i < 64; i += 1) table.lookup[i] = i % 4;
		const { point, normal } = entryOnFace(0, 2, 2);
		const direction = cubeDirectionDecode(4, 0.375, 0.375);
		expect(sampleSolidExitTable(table, point, normal, direction).valid).toBe(true);
		// Support layout is row-major: support[supportRow * patchCount + patch].
		const supportRow = 4 * 4 * 4 + 1 * 4 + 1;
		const patch = table.lookup[0 * 64 + 2 * 8 + 2]!;
		table.support[supportRow * table.patchCount + patch] = 0;
		expect(sampleSolidExitTable(table, point, normal, direction).valid).toBe(false);
		table.support[supportRow * table.patchCount + patch] = 1;
		// Change one node's branch (node row face 4, iy=1, ix=1).
		const row = 4 * 25 + 1 * 5 + 1;
		const base = (row * (table.patchCount * 5) + patch * 5) * 4;
		table.table[base + 19] = 999;
		expect(sampleSolidExitTable(table, point, normal, direction).valid).toBe(false);
	});

	it('keeps table identity including sorted material ranges and medium', () => {
		expect(solidTableKey('mesh', '1.5', [2, 0, 2])).toBe('mesh|0,2|1.5');
		expect(solidTableKey('mesh', '1.5', [1])).not.toBe(solidTableKey('mesh', '1.5', [2]));
	});
});

describe('G3 exit table analytic slab witnesses', () => {
	const min: V3 = [-1, -1, -0.25];
	const max: V3 = [1, 1, 0.25];

	it('reconstructs normal-incidence exit, path length and exit Fresnel', () => {
		const table = buildBoxTable('slab', min, max);
		expect(table).not.toBeNull();
		const t = table!;
		expect(t.key).toBe(solidTableKey('slab', testMedium.key, [0]));
		expect(t.patchCount).toBeGreaterThan(0);
		expect(t.patchCount).toBeLessThanOrEqual(SOLID_EXIT_MAX_PATCHES);
		expect(t.lookup.length).toBe(6 * 8 * 8);
		expect(t.table.length).toBe(
		t.patchCount * SOLID_EXIT_TEXELS * (SOLID_EXIT_DIRECTION_COUNT + 1) * 4,
	);
		const sampled = sampleSolidExitTable(t, [0, 0, 0.25], [0, 0, 1], [0, 0, -1]);
		expect(sampled.valid).toBe(true);
		expect(sampled.offset[0]).toBeCloseTo(0, 3);
		expect(sampled.offset[1]).toBeCloseTo(0, 3);
		expect(sampled.offset[2]).toBeCloseTo(-0.5, 3);
		expect(sampled.distance).toBeCloseTo(0.5, 3);
		expect(sampled.normal[2]).toBeCloseTo(-1, 4);
		expect(sampled.direction[2]).toBeCloseTo(-1, 4);
		const expectedT = 1 - analyticFresnel(1, 1.5, 1);
		expect(sampled.transmission).toBeCloseTo(expectedT, 3);
	});

	it('matches independent vector Snell and Fresnel at an oblique exit node', () => {
		const table = buildBoxTable('slab-oblique', min, max)!;
		// Exact direction node on the −Z cube face: (-0.5, 0, -1) normalised.
		const direction = cubeDirectionDecode(5, 0.25, 0.5);
		const d: V3 = [direction[0], direction[1], direction[2]];
		const normal: V3 = [0, 0, 1];
		const sampled = sampleSolidExitTable(table, [-0.25, 0, 0.25], normal, d);
		expect(sampled.valid).toBe(true);
		// Independent straight line inside the slab to z = −0.25.
		const tHit = (-0.5) / d[2];
		const offset: V3 = [d[0] * tHit, d[1] * tHit, d[2] * tHit];
		expect(sampled.offset[0]).toBeCloseTo(offset[0], 2);
		expect(sampled.offset[1]).toBeCloseTo(offset[1], 2);
		expect(sampled.offset[2]).toBeCloseTo(offset[2], 2);
		expect(sampled.distance).toBeCloseTo(Math.hypot(...offset), 2);
		expect(sampled.normal[2]).toBeCloseTo(-1, 3);
		const outward: V3 = [0, 0, -1];
		const expectedDirection = analyticRefract(d, outward, 1.5, 1)!;
		expect(expectedDirection).not.toBeNull();
		for (let k = 0; k < 3; k += 1)
			expect(sampled.direction[k]).toBeCloseTo(expectedDirection[k]!, 2);
		const cosI = d[0] * outward[0] + d[1] * outward[1] + d[2] * outward[2];
		expect(sampled.transmission).toBeCloseTo(1 - analyticFresnel(cosI, 1.5, 1), 2);
	});

	it('refuses an unclosed body instead of inventing an exit', () => {
		const table = buildSolidExitTable({
			mesh: 'open',
			medium: testMedium,
			bounds: { min, max },
			triangles: [],
			cast: () => null,
		});
		expect(table).toBeNull();
	});

	it('qualifies an analytic sphere with bounded exits over the full surface and refuses trapped TIR', () => {
		const table = buildSphereTable('sphere', 1)!;
		expect(table).not.toBeNull();
		expect(table.analytic?.kind).toBe('sphere');
		expect(table.analytic?.radius).toBeCloseTo(1, 6);
		expect(table.patchCount).toBe(0);
		expect(table.lookup.length).toBe(0);
		expect(table.table.length).toBe(0);
		expect(table.bytes).toBe(0);
		expect(table.labels).toContain('solid-navigation-analytic-sphere');
		expect(table.labels).toContain('solid-navigation-validated');
		const diag = Math.hypot(2, 2, 2);
		let maxOffset = 0;
		let maxDistance = 0;
		let minDirectionDot = 1;
		let maxTransmissionError = 0;
		let valid = 0;
		const total = 300;
		for (let i = 0; i < total; i += 1) {
			const y = 1 - (2 * (i + 0.5)) / total;
			const ring = Math.sqrt(1 - y * y);
			const phi = i * Math.PI * (3 - Math.sqrt(5));
			const n: V3 = [Math.cos(phi) * ring, y, Math.sin(phi) * ring];
			// Tangent basis for an inward direction tilted below the critical angle.
			const ref: V3 = Math.abs(n[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
			const tRaw: V3 = [
				ref[0] - n[0] * (ref[0] * n[0] + ref[1] * n[1] + ref[2] * n[2]),
				ref[1] - n[1] * (ref[0] * n[0] + ref[1] * n[1] + ref[2] * n[2]),
				ref[2] - n[2] * (ref[0] * n[0] + ref[1] * n[1] + ref[2] * n[2]),
			];
			const tl = Math.hypot(...tRaw);
			const t: V3 = [tRaw[0] / tl, tRaw[1] / tl, tRaw[2] / tl];
			const b: V3 = [
				n[1] * t[2] - n[2] * t[1],
				n[2] * t[0] - n[0] * t[2],
				n[0] * t[1] - n[1] * t[0],
			];
			const tiltDeg = [0, 20, 35][i % 3]!;
			const tilt = (tiltDeg * Math.PI) / 180;
			const phiT = i * 2.399963;
			const dRaw: V3 = [
				n[0] * -Math.cos(tilt) + (t[0] * Math.cos(phiT) + b[0] * Math.sin(phiT)) * Math.sin(tilt),
				n[1] * -Math.cos(tilt) + (t[1] * Math.cos(phiT) + b[1] * Math.sin(phiT)) * Math.sin(tilt),
				n[2] * -Math.cos(tilt) + (t[2] * Math.cos(phiT) + b[2] * Math.sin(phiT)) * Math.sin(tilt),
			];
			const dl = Math.hypot(...dRaw);
			const d: V3 = [dRaw[0] / dl, dRaw[1] / dl, dRaw[2] / dl];
			const sampled = sampleSolidExitTable(table, n, n, d);
			expect(sampled.valid).toBe(true);
			valid += 1;
			// Independent sphere geometry: t = -2 (p · d) for p on the unit sphere.
			const tHit = -2 * (n[0] * d[0] + n[1] * d[1] + n[2] * d[2]);
			const exit: V3 = [n[0] + d[0] * tHit, n[1] + d[1] * tHit, n[2] + d[2] * tHit];
			const exitN: V3 = [exit[0], exit[1], exit[2]];
			const expectedOffset: V3 = [exit[0] - n[0], exit[1] - n[1], exit[2] - n[2]];
			maxOffset = Math.max(
				maxOffset,
				Math.hypot(
					sampled.offset[0] - expectedOffset[0],
					sampled.offset[1] - expectedOffset[1],
					sampled.offset[2] - expectedOffset[2],
				),
			);
			maxDistance = Math.max(maxDistance, Math.abs(sampled.distance - tHit));
			const expectedDirection = analyticRefract(d, exitN, 1.5, 1)!;
			const dirDot =
				sampled.direction[0] * expectedDirection[0] +
				sampled.direction[1] * expectedDirection[1] +
				sampled.direction[2] * expectedDirection[2];
			minDirectionDot = Math.min(minDirectionDot, dirDot);
			const cosI = d[0] * exitN[0] + d[1] * exitN[1] + d[2] * exitN[2];
			maxTransmissionError = Math.max(
				maxTransmissionError,
				Math.abs(sampled.transmission - (1 - analyticFresnel(cosI, 1.5, 1))),
			);
		}
		expect(valid).toBe(total);
		expect(maxOffset).toBeLessThanOrEqual(SOLID_EXIT_TOLERANCE.offset * diag);
		expect(maxDistance).toBeLessThanOrEqual(SOLID_EXIT_TOLERANCE.distance * diag);
		expect(minDirectionDot).toBeGreaterThanOrEqual(SOLID_EXIT_TOLERANCE.directionDot);
		expect(maxTransmissionError).toBeLessThanOrEqual(SOLID_EXIT_TOLERANCE.transmission);
		// 50° inside a sphere exceeds the critical angle: TIR never exits, so refuse.
		const n: V3 = [0, 0, 1];
		const tilt = (50 * Math.PI) / 180;
		const trapped: V3 = [Math.sin(tilt), 0, -Math.cos(tilt)];
		const refused = sampleSolidExitTable(table, n, n, trapped);
		expect(refused.valid).toBe(false);
	});
});
