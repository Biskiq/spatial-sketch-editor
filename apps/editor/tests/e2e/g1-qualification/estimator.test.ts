/**
 * G1 exit, settled direct: shared-sampler emitter points traced as V1 finite
 * segments against an independent analytic-occluder quadrature (reference.ts).
 *
 * Every comparison is |estimate − reference| ≤ 4σ + a quadrature floor, with σ
 * the estimator's own reported standard error, so a biased branch, a missing
 * offset or a wrong density fails rather than hides inside a loose tolerance.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	estimateDirect,
	traceSample,
	type DirectEstimate,
	type DirectSource,
} from '$lib/render/emitters/estimator';
import { sampleEmitter, type RectEmitter, type Vec3 } from '$lib/render/emitters/sampling';
import { tableIntensity, photometricAngles, tablePeak, integrateTable, type PhotometricTable } from '@portfolio/project-model/photometry';
import { horizontalEmitterIrradiance, type Blocker } from './reference';
import { card, group, importedSlat, opticalWorld, restingBox } from './world';

const report: Record<string, unknown> = {};
const UP: Vec3 = [0, 1, 0];
const H = 2;
const floor = () => card([0, 0, 0], UP, 8);

/** A downward-facing rectangle (or disc) of half-sizes s × s at height H. */
const rect = (s: number, cx = 0): Extract<DirectSource, { kind: 'rect' }> => ({
	kind: 'rect',
	id: `rect-${s}-${cx}`,
	emitter: { kind: 'rect', center: [cx, H, 0], u: [s, 0, 0], v: [0, 0, s] },
	radiance: [1, 1, 1],
});
const receiver = (x: number, z = 0, normal: Vec3 = UP): { position: Vec3; normal: Vec3; positionError: number } => ({
	position: [x, 0, z],
	normal,
	positionError: 1e-7,
});
const within = (estimate: DirectEstimate, reference: number, floorTolerance = 2e-4) =>
	Math.abs(estimate.irradiance[0] - reference) <= 4 * estimate.standardError + floorTolerance * Math.max(1, reference);

describe('penumbra and contact', () => {
	it('widens the penumbra with blocker–receiver separation and emitter size, matching quadrature', async () => {
		const widths: Record<string, number> = {};
		for (const [s, hb] of [
			[0.1, 0.5],
			[0.1, 1.0],
			[0.2, 0.5],
		] as const) {
			// An opaque half-plane blocker at height hb with its edge over x = 0.
			const blockerMesh = card([-2, hb, 0], UP, [4, 4]);
			const scene = await opticalWorld([group(floor(), blockerMesh)]);
			const blocker: Blocker = { axis: 1, at: hb, a: [-4, 0], b: [-2, 2] };
			const source = rect(s);
			const half = (s * hb) / (H - hb); // geometric half-width of the penumbra
			const xs = Array.from({ length: 21 }, (_, i) => -1.5 * half + (3 * half * i) / 20);
			const profile = xs.map((x) => {
				const r = receiver(x);
				const estimate = estimateDirect(scene, source, r, { samples: 256, seed: 7, branch: 'plain' });
				const reference = horizontalEmitterIrradiance(
					{ h: H, cx: 0, cz: 0, hx: s, hz: s },
					r.position,
					UP,
					[blocker],
					192,
				);
				expect(within(estimate, reference.shadowed)).toBe(true);
				return { x, lit: estimate.litFraction, reference: reference.lit };
			});
			// Fully dark beyond the umbra edge, fully lit beyond the penumbra.
			expect(profile[0]!.lit).toBe(0);
			expect(profile[profile.length - 1]!.lit).toBe(1);
			// 10–90 % width from the measured profile (linear between samples).
			const cross = (level: number) => {
				for (let i = 1; i < profile.length; i++) {
					const a = profile[i - 1]!;
					const b = profile[i]!;
					if (a.lit <= level && b.lit >= level)
						return a.x + ((level - a.lit) / (b.lit - a.lit || 1)) * (b.x - a.x);
				}
				return NaN;
			};
			widths[`s=${s},hb=${hb}`] = cross(0.9) - cross(0.1);
			report[`penumbra s=${s} hb=${hb}`] = { geometricWidth: 2 * half, measured1090: widths[`s=${s},hb=${hb}`], profile };
		}
		expect(widths['s=0.1,hb=1']!).toBeGreaterThan(1.5 * widths['s=0.1,hb=0.5']!);
		expect(widths['s=0.2,hb=0.5']!).toBeGreaterThan(1.5 * widths['s=0.1,hb=0.5']!);
	});

	it('keeps a contact umbra at the foot of a resting box without self-shadow or light leaks', async () => {
		const size: Vec3 = [0.3, 0.3, 0.3];
		const scene = await opticalWorld([group(floor(), restingBox(0, 0, size))]);
		const source = rect(0.25, -0.6);
		// The box's five exposed faces as analytic blockers.
		const blockers: Blocker[] = [
			{ axis: 1, at: 0.3, a: [-0.15, 0.15], b: [-0.15, 0.15] },
			{ axis: 0, at: -0.15, a: [0, 0.3], b: [-0.15, 0.15] },
			{ axis: 0, at: 0.15, a: [0, 0.3], b: [-0.15, 0.15] },
			{ axis: 2, at: -0.15, a: [-0.15, 0.15], b: [0, 0.3] },
			{ axis: 2, at: 0.15, a: [-0.15, 0.15], b: [0, 0.3] },
		];
		const rows = [1e-4, 1e-3, 0.01, 0.05, 0.2, 0.6].map((gap) => {
			const r = receiver(0.15 + gap);
			const estimate = estimateDirect(scene, source, r, { samples: 256, seed: 11, branch: 'plain' });
			const reference = horizontalEmitterIrradiance(
				{ h: H, cx: -0.6, cz: 0, hx: 0.25, hz: 0.25 },
				r.position,
				UP,
				blockers,
				192,
			);
			expect(within(estimate, reference.shadowed)).toBe(true);
			return { gap, lit: estimate.litFraction, reference: reference.lit, uncertain: estimate.uncertain };
		});
		// Behind the box (away from the source) the contact is in full umbra, and it
		// opens monotonically with distance: no leak at the contact, no self-shadow.
		expect(rows[0]!.lit).toBe(0);
		expect(rows.every((row) => row.uncertain === 0)).toBe(true);
		for (let i = 1; i < rows.length; i++) expect(rows[i]!.lit).toBeGreaterThanOrEqual(rows[i - 1]!.lit - 0.02);
		report['contact umbra'] = rows;
	});

	it('lets an opaque imported slat clip the far edge of the source', async () => {
		const slat = await importedSlat(1.5, [0.1, 1], [-1, 1]);
		const scene = await opticalWorld([group(floor()), slat]);
		const source = rect(0.3);
		const blocker: Blocker = { axis: 1, at: 1.5, a: [0.1, 1], b: [-1, 1] };
		const rows = [-0.6, -0.3, 0, 0.2].map((x) => {
			const r = receiver(x);
			const estimate = estimateDirect(scene, source, r, { samples: 400, seed: 3, branch: 'auto' });
			const reference = horizontalEmitterIrradiance(
				{ h: H, cx: 0, cz: 0, hx: 0.3, hz: 0.3 },
				r.position,
				UP,
				[blocker],
				192,
			);
			expect(within(estimate, reference.shadowed)).toBe(true);
			expect(Math.abs(estimate.litFraction - reference.lit)).toBeLessThan(0.03);
			return { x, lit: estimate.litFraction, reference: reference.lit, branch: estimate.branch };
		});
		// At x = −0.3 the near edge is open and the far edge is clipped.
		const clipped = rows.find((row) => row.x === -0.3)!;
		expect(clipped.lit).toBeGreaterThan(0.2);
		expect(clipped.lit).toBeLessThan(0.95);
		report['imported slat'] = rows;
	});

	it('matches a disc source lit fraction and edge profile', async () => {
		const scene = await opticalWorld([group(floor(), card([-2, 1, 0], UP, [4, 4]))]);
		const disc: DirectSource = {
			kind: 'disc',
			id: 'disc',
			emitter: { kind: 'disc', center: [0, H, 0], normal: [0, -1, 0], radius: 0.2 },
			radiance: [1, 1, 1],
		};
		const blocker: Blocker = { axis: 1, at: 1, a: [-4, 0], b: [-2, 2] };
		const rows = [-0.25, -0.1, 0, 0.1, 0.25].map((x) => {
			const r = receiver(x);
			const estimate = estimateDirect(scene, disc, r, { samples: 400, seed: 5 });
			const reference = horizontalEmitterIrradiance(
				{ h: H, cx: 0, cz: 0, hx: 0.2, hz: 0.2, disc: true },
				r.position,
				UP,
				[blocker],
				384,
			);
			expect(within(estimate, reference.shadowed, 2e-3)).toBe(true);
			return { x, lit: estimate.litFraction, reference: reference.lit };
		});
		expect(rows[2]!.lit).toBeGreaterThan(0.4);
		expect(rows[2]!.lit).toBeLessThan(0.6);
		report['disc profile'] = rows;
	});
});

describe('finite segments against V1 near the endpoints', () => {
	it('does not block a flush-mounted emitter on its own ceiling but blocks anything off the plane', async () => {
		const source = rect(0.2);
		const r = receiver(0.1);
		const flush = await opticalWorld([group(floor(), card([0, H, 0], [0, -1, 0], 6))]);
		expect(estimateDirect(flush, source, r, { samples: 64, seed: 1 }).litFraction).toBe(1);
		const nearEmitter = await opticalWorld([group(floor(), card([0, H - 1e-3, 0], [0, -1, 0], 1))]);
		expect(estimateDirect(nearEmitter, source, r, { samples: 64, seed: 1 }).litFraction).toBe(0);
		const nearReceiver = await opticalWorld([group(floor(), card([0.1, 1e-4, 0], UP, 0.05))]);
		expect(estimateDirect(nearReceiver, source, r, { samples: 64, seed: 1 }).litFraction).toBe(0);
		// The receiver's own floor never shadows it.
		const open = await opticalWorld([group(floor())]);
		expect(estimateDirect(open, source, r, { samples: 64, seed: 1 }).litFraction).toBe(1);
	});

	it('recomputes the segment after offsetting both endpoints', async () => {
		const scene = await opticalWorld([group(floor())]);
		const sample = sampleEmitter(rect(0.2).emitter as RectEmitter, [0, 0, 0], 0.25, 0.75)!;
		const work = { rays: 0, triangles: 0 };
		expect(traceSample(scene, receiver(0), sample, {}, work)).toEqual([1, 1, 1]);
		expect(work.rays).toBe(1);
	});
});

describe('estimator branches', () => {
	it('reproduces the exact open irradiance on the control branch and agrees with the plain one', async () => {
		const scene = await opticalWorld([group(floor())]);
		const source = rect(0.3);
		const r = receiver(0.4, 0.1);
		const control = estimateDirect(scene, source, r, { samples: 64, seed: 2, branch: 'control' });
		const plain = estimateDirect(scene, source, r, { samples: 1024, seed: 2, branch: 'plain' });
		const auto = estimateDirect(scene, source, r, { samples: 64, seed: 2, branch: 'auto' });
		expect(control.irradiance[0]).toBeCloseTo(control.open![0], 12);
		expect(control.standardError).toBe(0);
		expect(within(plain, control.open![0], 0)).toBe(true);
		expect(auto.branch).toBe('control');
		const reference = horizontalEmitterIrradiance({ h: H, cx: 0, cz: 0, hx: 0.3, hz: 0.3 }, r.position, UP, [], 512);
		expect(Math.abs(control.open![0] - reference.open) / reference.open).toBeLessThan(1e-5);
		report['branches open receiver'] = { open: control.open![0], plain: plain.irradiance[0], plainSigma: plain.standardError, auto: auto.pilot };
	});

	it('chooses plain in deep shadow and keeps the signed correction unbiased', async () => {
		const scene = await opticalWorld([group(floor(), card([-2, 1, 0], UP, [4, 4]))]);
		const source = rect(0.2);
		const r = receiver(-0.15); // mostly shadowed
		const auto = estimateDirect(scene, source, r, { samples: 256, seed: 9, branch: 'auto' });
		const control = estimateDirect(scene, source, r, { samples: 256, seed: 9, branch: 'control' });
		const reference = horizontalEmitterIrradiance(
			{ h: H, cx: 0, cz: 0, hx: 0.2, hz: 0.2 },
			r.position,
			UP,
			[{ axis: 1, at: 1, a: [-4, 0], b: [-2, 2] }],
			256,
		);
		expect(auto.branch).toBe('plain');
		expect(within(auto, reference.shadowed)).toBe(true);
		expect(within(control, reference.shadowed)).toBe(true);
		report['branches shadowed receiver'] = { reference: reference.shadowed, auto: auto.irradiance[0], control: control.irradiance[0], pilot: auto.pilot };
	});

	it('tags an artistic shadow-off or Reach taper and never reports it physical', async () => {
		const scene = await opticalWorld([group(floor(), card([0, 1, 0], UP, 2))]);
		const off = estimateDirect(scene, rect(0.2), receiver(0), { samples: 16, seed: 1, shadow: false });
		expect(off.quality).toBe('artistic');
		expect(off.labels).toContain('artistic-shadow-off');
		expect(off.litFraction).toBe(1);
		const reach = estimateDirect(
			scene,
			{ kind: 'point', id: 'p', position: [0, 3, 0], intensity: [100, 100, 100], reach: 5 },
			receiver(2),
			{ samples: 1, seed: 1 },
		);
		expect(reach.quality).toBe('artistic');
		expect(reach.labels).toContain('artistic-reach');
	});
});

describe('punctual limits and photometric profiles', () => {
	it('follows the cosine law and inverse square on a normal-facing card', async () => {
		const scene = await opticalWorld([group(floor())]);
		const point: DirectSource = { kind: 'point', id: 'p', position: [0, 2, 0], intensity: [100, 100, 100] };
		for (const tilt of [0, 30, 60, 85]) {
			const t = (tilt * Math.PI) / 180;
			const e = estimateDirect(scene, point, receiver(0, 0, [Math.sin(t), Math.cos(t), 0]), { samples: 1, seed: 0 });
			expect(e.irradiance[0]).toBeCloseTo((100 * Math.cos(t)) / 4, 10);
		}
		// The rectangle converges to the analytic point limit with I = L A.
		const s = 0.005;
		const small = estimateDirect(scene, { ...rect(s), radiance: [100 / (4 * s * s), 0, 0] }, receiver(0), {
			samples: 64,
			seed: 0,
			branch: 'control',
		});
		// The exact square falls short of the point limit by 2⟨ρ²⟩/h² = (4/3)(s/h)² ≈ 8.3e-6.
		expect(small.irradiance[0] / 25).toBeCloseTo(1 - (4 / 3) * (s / H) ** 2, 9);
	});

	it('integrates the profiled point to the table flux and peaks where the table peaks', async () => {
		const table: PhotometricTable = {
			format: 'lm63-type-c',
			vertical: Array.from({ length: 19 }, (_, i) => i * 10),
			horizontal: [0, 45, 90, 135, 180],
			candela: [0, 45, 90, 135, 180].map((c) =>
				Array.from({ length: 19 }, (_, i) => 200 + 800 * Math.exp(-(((i * 10 - 40) / 15) ** 2)) * (c === 90 ? 1 : 0.6)),
			),
			multiplier: 1.5,
			license: 'CC0-1.0',
		};
		const profile = (out: Vec3) => {
			// Local frame = world here: the axis −Z, C = 0 toward +X, C = 90 toward +Y.
			const { gamma, c } = photometricAngles(out);
			return tableIntensity(table, gamma, c);
		};
		const scene = await opticalWorld([group(card([0, -50, 0], UP, 1))]);
		const source: DirectSource = { kind: 'point', id: 'ies', position: [0, 0, 0], intensity: [1.5, 1.5, 1.5], profile };
		// A sphere of inward-facing receivers at radius R collects the whole flux.
		const R = 3;
		const n = 90;
		let flux = 0;
		let best = { value: -1, dir: [0, 0, 0] as Vec3 };
		for (let i = 0; i < n; i++) {
			const cosT = 1 - (2 * (i + 0.5)) / n;
			const sinT = Math.sqrt(1 - cosT * cosT);
			for (let j = 0; j < 2 * n; j++) {
				const phi = ((j + 0.5) / (2 * n)) * 2 * Math.PI;
				const dir: Vec3 = [sinT * Math.cos(phi), sinT * Math.sin(phi), cosT];
				const e = estimateDirect(
					scene,
					source,
					{ position: [dir[0] * R, dir[1] * R, dir[2] * R], normal: [-dir[0], -dir[1], -dir[2]], positionError: 0 },
					{ samples: 1, seed: 0, shadow: false },
				);
				flux += e.irradiance[0] * R * R * (2 / n) * (Math.PI / n);
				if (e.irradiance[0] > best.value) best = { value: e.irradiance[0], dir };
			}
		}
		const expected = 1.5 * integrateTable(table);
		expect(Math.abs(flux - expected) / expected).toBeLessThan(2e-3);
		const peak = tablePeak(table);
		const found = photometricAngles(best.dir);
		expect(Math.abs(found.gamma - peak.gamma)).toBeLessThan(4);
		expect(Math.min(Math.abs(found.c - 90), Math.abs(found.c - 270))).toBeLessThan(4);
		// Declared bilateral symmetry: mirrored C directions read the same intensity.
		for (const [g, c] of [[25, 30], [70, 120]] as const) {
			expect(tableIntensity(table, g, c)).toBeCloseTo(tableIntensity(table, g, 360 - c), 12);
		}
		report['profiled point'] = { flux, expected, peak, found };
	});
});

describe('distant discs', () => {
	it('certifies a half-covered solar disc behind a straight edge through the receiver', async () => {
		// A huge wall whose top edge is exactly at the receiver's line of sight to the disc centre.
		const scene = await opticalWorld([group(card([0, 0.5, -50], [0, 0, 1], [200, 100 + 1e-9]))]);
		const sun: DirectSource = {
			kind: 'cone',
			id: 'sun',
			emitter: { kind: 'cone', direction: [0, Math.sin(Math.atan2(50.5, 50)), -Math.cos(Math.atan2(50.5, 50))], angularRadius: 0.0046 },
			radiance: [1, 1, 1],
		};
		const e = estimateDirect(scene, sun, { position: [0, 0, 0], normal: UP, positionError: 0 }, { samples: 1024, seed: 4 });
		expect(Math.abs(e.litFraction - 0.5)).toBeLessThan(0.03);
		report['partial sun disc'] = { lit: e.litFraction };
	});
});

it('writes the qualification report when asked', () => {
	if (!process.env.G1_EVIDENCE) return;
	mkdirSync('tests/e2e/g1-qualification/evidence', { recursive: true });
	writeFileSync('tests/e2e/g1-qualification/evidence/estimator.json', JSON.stringify(report, null, '\t') + '\n');
});
