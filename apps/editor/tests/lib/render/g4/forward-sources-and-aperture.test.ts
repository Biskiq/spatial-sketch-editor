/**
 * G4 Stage 2a · Source admission, A7 emissive-proxy exclusion, forward emission
 * measures (A1) and enclosing scene aperture projection (A2).
 */
import { describe, expect, it } from 'vitest';
import { BoxGeometry, Mesh, MeshStandardMaterial } from 'three';
import {
	integrateTable,
	tablePeak,
	type PhotometricTable,
} from '@portfolio/project-model/photometry';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { OpticalScene } from '$lib/render/optics/scene';
import { coneSolidAngle } from '$lib/render/emitters/sampling';
import {
	computeOpticalSceneAperture,
	createSceneApertureFromBounds,
	createSkyCasterGuide,
	verifyApertureEnclosesBounds,
} from '$lib/render/g4/forward-aperture';
import {
	admitForwardSources,
	type ForwardSourceCandidate,
} from '$lib/render/g4/forward-source-admission';
import {
	evaluateForwardDirectionPdf,
	pointDirectionalFactor,
	pointDistanceFalloffResidual,
	sampleForwardEmission,
} from '$lib/render/g4/forward-emission';

const TYPE_C_TABLE: PhotometricTable = {
	format: 'lm63-type-c',
	vertical: [0, 30, 60, 90, 120, 180],
	horizontal: [0, 90, 180, 270, 360],
	candela: [
		[400, 360, 200, 60, 10, 0],
		[400, 300, 150, 40, 5, 0],
		[400, 260, 110, 25, 2, 0],
		[400, 310, 160, 45, 6, 0],
		[400, 360, 200, 60, 10, 0],
	],
	multiplier: 1,
	license: 'CC0 synthetic',
};

function lcg(seed: number): () => number {
	let s = seed >>> 0;
	return () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return s / 4294967296;
	};
}

describe('G4 Stage 2a · A1 source emission measures, A2 enclosing aperture & A7 admission', () => {
	it('A1: integrates rect, disc, isotropic point, spot cone and pinned Type C profile against independent quadrature', () => {
		const aperture = createSceneApertureFromBounds({ min: [-2, -2, -2], max: [2, 2, 2] });
		const peak = tablePeak(TYPE_C_TABLE).value;
		const integral = integrateTable(TYPE_C_TABLE);
		const candidates: ForwardSourceCandidate[] = [
			{
				kind: 'rect',
				sourceId: 'rect-1',
				emitter: { kind: 'rect', center: [0, 2, 0], u: [0.5, 0, 0], v: [0, 0, 0.5] },
				radiance: [10, 10, 10],
			},
			{
				kind: 'disc',
				sourceId: 'disc-1',
				emitter: { kind: 'disc', center: [0, 2, 0], normal: [0, -1, 0], radius: 0.5 },
				radiance: [8, 8, 8],
			},
			{
				kind: 'point',
				sourceId: 'iso-point',
				light: { kind: 'point', key: 'iso', position: [0, 1, 0], intensity: [100, 100, 100] },
			},
			{
				kind: 'point',
				sourceId: 'spot-cone',
				light: {
					kind: 'point',
					key: 'spot',
					position: [0, 2, 0],
					intensity: [50, 50, 50],
					cone: { axis: [0, -1, 0], cosOuter: Math.cos(Math.PI / 4), cosInner: Math.cos(Math.PI / 6) },
				},
			},
			{
				kind: 'point',
				sourceId: 'type-c',
				light: {
					kind: 'point',
					key: 'type-c',
					position: [0, 2, 0],
					intensity: [peak, peak, peak],
					profile: {
						table: TYPE_C_TABLE,
						peak,
						axes: [
							[1, 0, 0],
							[0, 1, 0],
							[0, 0, 1],
						],
						digest: 'type-c-test',
						integral,
					},
				},
			},
		];

		const report = admitForwardSources(candidates);
		expect(report.admitted).toHaveLength(5);
		expect(report.withheldSources).toHaveLength(0);

		const rand = lcg(20261215);

		// 1. Rect: exact π A L_e = π * 1.0 * 10
		const rectSrc = report.admitted[0]!;
		const rectSample = sampleForwardEmission(rectSrc, aperture, 0.3, 0.7, 0.4, 0.6, 0.5);
		expect(rectSample.scoreRgb[0]).toBeCloseTo(Math.PI * 1.0 * 10, 12);
		expect(evaluateForwardDirectionPdf(rectSrc, rectSample.direction)).toBeCloseTo(
			rectSample.pdfDirection,
			12,
		);

		// Reversed winding negative control: swapping u and v flips emission hemisphere
		const reversedReport = admitForwardSources([
			{
				kind: 'rect',
				sourceId: 'rect-rev',
				emitter: { kind: 'rect', center: [0, 2, 0], u: [0, 0, 0.5], v: [0.5, 0, 0] },
				radiance: [10, 10, 10],
			},
		]);
		const revSample = sampleForwardEmission(
			reversedReport.admitted[0]!,
			aperture,
			0.3,
			0.7,
			0.4,
			0.6,
			0.5,
		);
		expect(rectSample.direction[1] * revSample.direction[1]).toBeLessThan(0);

		// 2. Disc: exact π * (π r^2) * L_e
		const discSrc = report.admitted[1]!;
		const discSample = sampleForwardEmission(discSrc, aperture, 0.2, 0.8, 0.5, 0.3, 0.1);
		expect(discSample.scoreRgb[0]).toBeCloseTo(Math.PI * Math.PI * 0.25 * 8, 12);

		// 3. Isotropic point: exact 4π I
		const isoSrc = report.admitted[2]!;
		const isoSample = sampleForwardEmission(isoSrc, aperture, 0, 0, 0.3, 0.7, 0.5);
		expect(isoSample.scoreRgb[0]).toBeCloseTo(4 * Math.PI * 100, 12);
		expect(evaluateForwardDirectionPdf(isoSrc, isoSample.direction)).toBeCloseTo(
			1 / (4 * Math.PI),
			12,
		);

		// 4. Spot cone: compare Monte Carlo mean against direct 1D midpoint quadrature
		const spotSrc = report.admitted[3]!;
		const spotLight = (spotSrc as Extract<typeof spotSrc, { kind: 'point' }>).light;
		let spotQuad = 0;
		const M = 2000;
		const cosO = spotLight.cone!.cosOuter;
		const dCos = (1 - cosO) / M;
		for (let i = 0; i < M; i += 1) {
			const c = cosO + (i + 0.5) * dCos;
			const s = Math.sqrt(Math.max(0, 1 - c * c));
			spotQuad += pointDirectionalFactor(spotLight, [s, -c, 0]) * 2 * Math.PI * dCos * 50;
		}
		let spotMc = 0;
		const N = 20_000;
		for (let i = 0; i < N; i += 1) {
			spotMc += sampleForwardEmission(spotSrc, aperture, 0, 0, rand(), rand(), rand()).scoreRgb[0];
		}
		spotMc /= N;
		expect(Math.abs(spotMc - spotQuad) / spotQuad).toBeLessThan(0.01);

		// 5. Pinned Type C: verify proposal PDF integrates to 1 and MC power matches integrateTable
		const typeCSrc = report.admitted[4]!;
		let typeCMc = 0;
		let pdfIntegralCheck = 0;
		for (let i = 0; i < N; i += 1) {
			const s = sampleForwardEmission(typeCSrc, aperture, 0, 0, rand(), rand(), rand());
			typeCMc += s.scoreRgb[0];
			expect(s.pdfDirection).toBeGreaterThan(0);
			// Importance-sampled 1 / p(d) integrates to 4π (the sphere solid angle)
			pdfIntegralCheck += 1 / s.pdfDirection;
		}
		typeCMc /= N;
		pdfIntegralCheck /= N;
		expect(Math.abs(pdfIntegralCheck - 4 * Math.PI) / (4 * Math.PI)).toBeLessThan(0.03);
		expect(Math.abs(typeCMc - integral) / integral).toBeLessThan(0.02);
	});

	it('A1: verifies distant cone G3 vs exact-normal calibration, sky sampler and nonphysical point residuals', () => {
		const aperture = createSceneApertureFromBounds({ min: [-1, -1, -1], max: [1, 1, 1] });
		const alpha = 0.25; // wide test cone to clearly separate (1+cos α)/2 from 1
		const E = 100;

		const report = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun-g3',
				cone: { kind: 'cone', direction: [0, 1, 0], angularRadius: alpha },
				irradiance: [E, E, E],
				calibration: 'g3-cone-radiance',
			},
			{
				kind: 'distant',
				sourceId: 'sun-exact',
				cone: { kind: 'cone', direction: [0, 1, 0], angularRadius: alpha },
				irradiance: [E, E, E],
				calibration: 'exact-normal-irradiance',
			},
			{
				kind: 'distant',
				sourceId: 'sun-delta',
				cone: { kind: 'cone', direction: [0, 1, 0], angularRadius: 0 },
				irradiance: [E, E, E],
			},
			{
				kind: 'sky',
				sourceId: 'uniform-sky',
				field: { kind: 'uniform', radiance: [3, 3, 3] },
			},
			{
				kind: 'point',
				sourceId: 'reach-point',
				light: {
					kind: 'point',
					key: 'reach',
					position: [0, 1, 0],
					intensity: [10, 10, 10],
					decay: 1,
					range: 4,
					shadow: false,
				},
			},
		]);

		const sunG3 = report.admitted[0]!;
		const sunExact = report.admitted[1]!;
		const sunDelta = report.admitted[2]!;
		const sky = report.admitted[3]!;
		const reachPt = report.admitted[4]!;

		// Check axial irradiance: E[Φ * cos(theta) / A_aperture]
		const rand = lcg(777);
		let irrG3 = 0;
		let irrExact = 0;
		const N = 20_000;
		for (let i = 0; i < N; i += 1) {
			const u1 = rand();
			const u2 = rand();
			const s1 = sampleForwardEmission(sunG3, aperture, 0.5, 0.5, u1, u2, 0.5);
			const s2 = sampleForwardEmission(sunExact, aperture, 0.5, 0.5, u1, u2, 0.5);
			irrG3 += (s1.scoreRgb[0] * Math.abs(s1.direction[1])) / aperture.area;
			irrExact += (s2.scoreRgb[0] * Math.abs(s2.direction[1])) / aperture.area;
		}
		irrG3 /= N;
		irrExact /= N;
		const expectedG3Axial = (E * (1 + Math.cos(alpha))) / 2;
		expect(Math.abs(irrG3 - expectedG3Axial) / expectedG3Axial).toBeLessThan(0.005);
		expect(Math.abs(irrExact - E) / E).toBeLessThan(0.005);

		// Delta distant limit
		const sDelta = sampleForwardEmission(sunDelta, aperture, 0.5, 0.5, 0.5, 0.5, 0.5);
		expect(sDelta.deltaDirection).toBe(true);
		expect(sDelta.scoreRgb[0]).toBeCloseTo(E * aperture.area, 12);

		// Uniform sky total power = 4π * L * A_aperture
		let skyMean = 0;
		for (let i = 0; i < 4000; i += 1) {
			skyMean += sampleForwardEmission(sky, aperture, rand(), rand(), rand(), rand(), rand())
				.scoreRgb[0];
		}
		skyMean /= 4000;
		expect(Math.abs(skyMean - 4 * Math.PI * 3 * aperture.area) / (4 * Math.PI * 3 * aperture.area)).toBeLessThan(0.01);

		// Nonphysical distance falloff residual & labels
		expect(reachPt.labels).toContain('nonphysical-distance-falloff');
		expect(reachPt.labels).toContain('reach-cutoff');
		expect(reachPt.labels).toContain('shadow-disabled');
		const physPoint = { kind: 'point' as const, key: 'p', position: [0, 0, 0] as const, intensity: [1, 1, 1] as [number, number, number] };
		expect(pointDistanceFalloffResidual(physPoint, 2.0)).toBeCloseTo(1, 12);
		expect(pointDistanceFalloffResidual(physPoint, 0.05)).toBeCloseTo(0.0025 / 0.01, 12);
		const reachLight = (reachPt as Extract<typeof reachPt, { kind: 'point' }>).light;
		expect(pointDistanceFalloffResidual(reachLight, 5.0)).toBe(0); // beyond range=4
		expect(coneSolidAngle(alpha)).toBeGreaterThan(0);
	});

	it('A7: caster-guided sky mixture is unbiased for smooth and frosted caster bounds', () => {
		const aperture = createSceneApertureFromBounds({ min: [-3, -3, -3], max: [3, 3, 3] });
		const report = admitForwardSources([
			{ kind: 'sky', sourceId: 'sky', field: { kind: 'uniform', radiance: [2, 3, 4] } },
		]);
		const sky = report.admitted[0]!;
		const configs: {
			name: string;
			bounds: import('$lib/render/g4/forward-aperture').SceneBox[];
		}[] = [
			{
				name: 'smooth',
				bounds: [{ min: [-0.7, -0.9, 0.4], max: [0.6, -0.1, 1.4] }],
			},
			{
				name: 'frosted layered bounds',
				bounds: [
					{ min: [-1.1, -1.2, 0.2], max: [0.8, -0.2, 1.2] },
					{ min: [-0.3, -0.8, -0.6], max: [1.0, 0.7, 0.5] },
				],
			},
			{
				name: 'flat pane beside a solid',
				bounds: [
					{ min: [-1.2, -1.0, 0.3], max: [1.1, 0.9, 0.3] },
					{ min: [-0.7, -0.9, -1.2], max: [0.6, -0.1, -0.4] },
				],
			},
		];
		for (const config of configs) {
			const guide = createSkyCasterGuide(config.bounds);
			expect(guide, config.name).not.toBeNull();
			expect(guide!.boxes, config.name).toHaveLength(config.bounds.length);
			// Fixed direction draws; average the guided mixture over independent
			// guide-choice and position grids. Baseline score is exact for each
			// fixed direction, so any density-normalization error shows directly.
			for (const [uDir1, uDir2, uChoice] of [
				[0.17, 0.31, 0.42],
				[0.73, 0.19, 0.88],
			] as const) {
				const baseline = sampleForwardEmission(sky, aperture, 0.5, 0.5, uDir1, uDir2, uChoice);
				let sum = 0;
				let samples = 0;
				for (let g = 0; g < 24; g++) {
					const guideChoice = (g + 0.5) / 24;
					for (let i = 0; i < 40; i++) {
						for (let j = 0; j < 40; j++) {
							const sample = sampleForwardEmission(
								sky,
								aperture,
								(i + 0.5) / 40,
								(j + 0.5) / 40,
								uDir1,
								uDir2,
								uChoice,
								guide,
								guideChoice,
							);
							sum += sample.scoreRgb[0];
							samples += 1;
						}
					}
				}
				const guided = sum / samples;
				expect(Math.abs(guided - baseline.scoreRgb[0]) / baseline.scoreRgb[0], config.name).toBeLessThan(0.02);
			}
		}
	});

	it('A2: half-diagonal enclosing sphere covers all 8 corners across directions while max-coordinate radius fails', async () => {
		// Elongated scene + remote caster matching Stage 1b sealed-room bounds
		const room = new Mesh(new BoxGeometry(4, 3, 3), new MeshStandardMaterial());
		room.uuid = 'room-box';
		room.position.set(0, 1.5, 0);
		room.updateMatrixWorld();
		const remote = new Mesh(new BoxGeometry(2, 0.2, 2), new MeshStandardMaterial());
		remote.uuid = 'remote-pad';
		remote.position.set(16, 0.1, 0);
		remote.updateMatrixWorld();

		const captured = await createOpticalCapture()(
			[room, remote],
			{ project: 'a2-bounds', source: 1, assets: 0, acceptance: 1 },
			null,
		);
		const scene = new OpticalScene();
		expect(scene.install(captured.update).status).toBe('installed');

		const aperture = computeOpticalSceneAperture(scene);
		const dirs: readonly [number, number, number][] = [
			[0, 1, 0],
			[1, 0, 0],
			[0, 0, 1],
			[1, 1, 1],
			[1, 2, -1],
		];
		for (const d of dirs) {
			const check = verifyApertureEnclosesBounds(aperture, d);
			expect(check.enclosed).toBe(true);
			expect(check.margin).toBeGreaterThanOrEqual(0);
		}

		// Negative control: undersized max-coordinate half-extent clips corners on +Y
		const dx = aperture.bounds.max[0] - aperture.bounds.min[0];
		const undersized = {
			...aperture,
			radius: 0.5 * dx,
		};
		const badCheck = verifyApertureEnclosesBounds(undersized, [0, 1, 0]);
		expect(badCheck.enclosed).toBe(false);
		expect(badCheck.margin).toBeLessThan(0);
	});

	it('A7: excludes linked fixture Glow/proxy, withholds unnormalized emissive meshes, and admits normalized compare arm', () => {
		const candidates: ForwardSourceCandidate[] = [
			{
				kind: 'rect',
				sourceId: 'area-fixture-1',
				emitter: { kind: 'rect', center: [0, 2.8, 0], u: [0.5, 0, 0], v: [0, 0, 0.5] },
				radiance: [10, 10, 10],
				linkedProxyPaths: ['fixture-1/glow-proxy'],
				linkedProxyMaterialIds: ['mat-glow-1'],
			},
			{
				kind: 'emissive-mesh',
				sourceId: 'proxy-duplicate',
				occurrencePath: 'fixture-1/glow-proxy',
				materialId: 'mat-glow-1',
				normalized: true,
				triangles: [
					{
						a: [-0.5, 2.8, -0.5],
						b: [0.5, 2.8, -0.5],
						c: [0.5, 2.8, 0.5],
						normal: [0, -1, 0],
						area: 0.5,
						radiance: [10, 10, 10],
					},
				],
			},
			{
				kind: 'emissive-mesh',
				sourceId: 'unnormalized-decor',
				occurrencePath: 'decor/neon-sign',
				materialId: 'mat-neon',
				normalized: false,
			},
			{
				kind: 'emissive-mesh',
				sourceId: 'normalized-decor',
				occurrencePath: 'decor/lamp-shade',
				materialId: 'mat-shade',
				normalized: true,
				triangles: [
					{
						a: [0, 1, 0],
						b: [1, 1, 0],
						c: [0, 1, 1],
						normal: [0, -1, 0],
						area: 0.5,
						radiance: [4, 4, 4],
					},
					{
						a: [1, 1, 0],
						b: [1, 1, 1],
						c: [0, 1, 1],
						normal: [0, -1, 0],
						area: 0.5,
						radiance: [4, 4, 4],
					},
				],
			},
		];

		// Default production admission: Area admitted once, proxy excluded, both emissive meshes withheld
		const prod = admitForwardSources(candidates);
		expect(prod.admitted.map((s) => s.sourceId)).toEqual(['area-fixture-1']);
		expect(prod.excludedProxies).toHaveLength(1);
		expect(prod.excludedProxies[0]!.sourceId).toBe('proxy-duplicate');
		expect(prod.excludedProxies[0]!.reason).toBe('linked-fixture-proxy');
		expect(prod.withheldSources.map((w) => w.sourceId)).toEqual([
			'unnormalized-decor',
			'normalized-decor',
		]);
		expect(prod.labels).toContain('linked-fixture-proxy-excluded');
		expect(prod.labels).toContain('emissive-mesh-withheld');

		// A7 compare arm: normalized non-proxy emissive mesh admitted with exact total power π * A_total * L
		const compare = admitForwardSources(candidates, { allowNormalizedEmissiveMesh: true });
		expect(compare.admitted.map((s) => s.sourceId)).toEqual([
			'area-fixture-1',
			'normalized-decor',
		]);
		expect(compare.excludedProxies).toHaveLength(1);
		const meshSrc = compare.admitted[1]!;
		const aperture = createSceneApertureFromBounds({ min: [-2, -2, -2], max: [2, 2, 2] });
		const sample = sampleForwardEmission(meshSrc, aperture, 0.25, 0.5, 0.3, 0.7, 0.4);
		expect(sample.scoreRgb[0]).toBeCloseTo(Math.PI * 1.0 * 4, 12);
	});

	it('enforces unique physical sourceId, validates normalized emissive-mesh geometry & preserves independent scorePower', () => {
		const aperture = createSceneApertureFromBounds({ min: [-2, -2, -2], max: [2, 2, 2] });

		// 1. Duplicate physical sourceId refused across families
		const dupReport = admitForwardSources([
			{
				kind: 'rect',
				sourceId: 'dup-id',
				emitter: { kind: 'rect', center: [0, 2, 0], u: [0.5, 0, 0], v: [0, 0, 0.5] },
				radiance: [100, 0, 0],
				radiancePower: 25,
				storedGain: 2,
			},
			{
				kind: 'disc',
				sourceId: 'dup-id',
				emitter: { kind: 'disc', center: [0, 2, 0], normal: [0, -1, 0], radius: 0.5 },
				radiance: [10, 10, 10],
			},
		]);
		expect(dupReport.admitted).toHaveLength(1);
		expect(dupReport.withheldSources).toHaveLength(1);
		expect(dupReport.withheldSources[0]!.reason).toBe('duplicate-source-id');
		expect(dupReport.labels).toContain('duplicate-source-refused');

		// Coloured rect preserves independent scorePower = π * A * 25 (NOT luminance([100, 0, 0]))
		const rectSrc = dupReport.admitted[0]!;
		expect(rectSrc.storedGain).toBe(2);
		const rectSample = sampleForwardEmission(rectSrc, aperture, 0.3, 0.7, 0.4, 0.6, 0.5);
		expect(rectSample.scoreRgb).toEqual([Math.PI * 100, 0, 0]);
		expect(rectSample.scorePower).toBeCloseTo(Math.PI * 25, 12);

		// Invalid storedGain withheld
		const badGain = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'bad-gain',
				cone: { kind: 'cone', direction: [0, 1, 0], angularRadius: 0 },
				irradiance: [10, 10, 10],
				storedGain: 0,
			},
		]);
		expect(badGain.admitted).toHaveLength(0);
		expect(badGain.withheldSources[0]!.reason).toBe('invalid-emitter');

		// 2. Normalized emissive-mesh geometry & measure validation
		const badMeshes = admitForwardSources(
			[
				{
					kind: 'emissive-mesh',
					sourceId: 'wrong-area',
					occurrencePath: 'mesh/a',
					materialId: 'm1',
					normalized: true,
					triangles: [
						{
							a: [0, 1, 0],
							b: [1, 1, 0],
							c: [0, 1, 1],
							normal: [0, -1, 0],
							area: 2.0, // actual area is 0.5
							radiance: [5, 5, 5],
						},
					],
				},
				{
					kind: 'emissive-mesh',
					sourceId: 'flipped-normal',
					occurrencePath: 'mesh/b',
					materialId: 'm2',
					normalized: true,
					triangles: [
						{
							a: [0, 1, 0],
							b: [1, 1, 0],
							c: [0, 1, 1],
							normal: [0, 1, 0], // opposite of (b-a)x(c-a) = (0, -1, 0)
							area: 0.5,
							radiance: [5, 5, 5],
						},
					],
				},
				{
					kind: 'emissive-mesh',
					sourceId: 'degenerate-tri',
					occurrencePath: 'mesh/c',
					materialId: 'm3',
					normalized: true,
					triangles: [
						{
							a: [0, 1, 0],
							b: [1, 1, 0],
							c: [2, 1, 0], // collinear
							normal: [0, -1, 0],
							area: 0.5,
							radiance: [5, 5, 5],
						},
					],
				},
				{
					kind: 'emissive-mesh',
					sourceId: 'inconsistent-power',
					occurrencePath: 'mesh/d',
					materialId: 'm4',
					normalized: true,
					triangles: [
						{
							a: [0, 1, 0],
							b: [1, 1, 0],
							c: [0, 1, 1],
							normal: [0, -1, 0],
							area: 0.5,
							radiance: [5, 5, 5],
							radiancePower: -1,
						},
					],
				},
			],
			{ allowNormalizedEmissiveMesh: true },
		);
		expect(badMeshes.admitted).toHaveLength(0);
		expect(badMeshes.withheldSources).toHaveLength(4);
		for (const w of badMeshes.withheldSources) {
			expect(w.reason).toBe('invalid-emitter');
		}
	});
});
