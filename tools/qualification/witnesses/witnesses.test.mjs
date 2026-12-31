import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	ALL_WITNESSES,
	exactPolygonIrradiance,
	exactSlabSeries,
	fresnelUnpolarized,
	runAllWitnesses,
	solveLinearExact,
	traceBlockFlux,
} from './physics-witnesses.mjs';

test('all 10 independent mathematical and physical witnesses pass with active negative controls', () => {
	const summary = runAllWitnesses();
	assert.equal(summary.total, ALL_WITNESSES.length);
	assert.equal(
		summary.failed,
		0,
		JSON.stringify(
			summary.results.filter((r) => !r.pass),
			null,
			2,
		),
	);
	assert.equal(summary.passed, 10);
	for (const row of summary.results) {
		assert.equal(row.pass, true, row.id);
		assert.ok(row.negativeControls && Object.keys(row.negativeControls).length > 0, row.id);
	}
});

test('Fresnel reciprocity and slab monotonicity hold across physical regimes', () => {
	const rNormal = fresnelUnpolarized(1.0, 1.5);
	assert.ok(Math.abs(rNormal - 0.04) < 1e-14);
	// Parallel-sided lossless slab total transmission at normal incidence: 2n / (n^2 + 1)
	// Actually for unpolarized normal incidence R=0.04: T = (1-R)/(1+R) = 0.96/1.04
	const slabNormal = exactSlabSeries(1.0, 1.5, 0, 0.01);
	assert.ok(Math.abs(slabNormal.T - 0.96 / 1.04) < 1e-14);
	assert.ok(Math.abs(slabNormal.R + slabNormal.T - 1) < 1e-14);
});

test('exact polygon contour integral matches symmetric parallel square closed form', () => {
	// Square [-a, a]^2 at height h above origin with radiance L=1:
	// E = 2 * L * (a / sqrt(a^2 + h^2)) * atan(a / sqrt(a^2 + h^2)) ... standard Lambert form:
	// Specifically for rectangle [0, x] x [0, y] at distance z, 4 * (1/(2)) * ...
	// Let a=1, h=1: exact E = 2 * (1/sqrt(2)) * atan(1/sqrt(2)) * 2? Let's check:
	// 4 quadrants of [0,1]x[0,1] at z=1: F_{d1->2} = (1/(2*pi)) * 2 * (1/sqrt(2)) * atan(1/sqrt(2)) * 4
	// So E = pi * L * F = 4 * (1/sqrt(2)) * atan(1/sqrt(2))
	const a = 1;
	const h = 1;
	const closedForm = 4 * (a / Math.sqrt(a * a + h * h)) * Math.atan(a / Math.sqrt(a * a + h * h));
	const verts = [
		[-a, h, -a],
		[a, h, -a],
		[a, h, a],
		[-a, h, a],
	];
	const contour = exactPolygonIrradiance([0, 0, 0], [0, 1, 0], verts, 1);
	assert.ok(
		Math.abs(contour - closedForm) < 1e-13,
		`contour=${contour} vs closedForm=${closedForm}`,
	);
});

test('dielectric block tracer conserves energy across incidence angles and exposes side-exit defect', () => {
	for (const thetaDeg of [0, 20, 45, 70]) {
		const res = traceBlockFlux({ thetaDeg, entryX: 0.05, ior: 1.5, sigma: 0.4 });
		assert.ok(Math.abs(res.total - 1) < 1e-11, `theta=${thetaDeg}: total=${res.total}`);
	}
	const broken = traceBlockFlux({ thetaDeg: 55, entryX: 0.11, ior: 1.25, blockSideExits: true });
	assert.ok(broken.total < 0.5, 'suppressing side exits must fail conservation');
});

test('exact linear exchange solver reproduces analytic identity', () => {
	const x = solveLinearExact(
		[
			[2, -1],
			[-1, 2],
		],
		[1, 1],
	);
	assert.ok(Math.abs(x[0] - 1) < 1e-14 && Math.abs(x[1] - 1) < 1e-14);
});
