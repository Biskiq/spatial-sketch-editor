import { describe, expect, it } from 'vitest';
import {
	BoxGeometry,
	DoubleSide,
	Mesh,
	MeshStandardMaterial,
	PlaneGeometry,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
	buildRefractedPlanarBeams,
	buildSceneBlockerIndex,
	discoverPlanarWords,
	evaluateBeamOnReceiverTriangle,
	integrateAffineExpPolygon,
	intersectConvexPolys,
	poly2SignedArea,
	smoothSheetTransfer,
	tilesFill,
} from '$lib/render/g4/planar-words';
import {
	buildPlanarDrawStrata,
	buildPlanarReceiverIndex,
	foldPlanarBlocksSteps,
	integratePlanarWordsSteps,
	packPlanarReceiversSteps,
	planarBlockRequests,
	type PlanarBlock,
} from '$lib/render/g4/planar-integrator';
import { openPlanarBlocks } from '$lib/render/g4/planar-ahead';
import { yieldToAll } from '$lib/render/optics/yield';
import type { KeptDeposit } from '$lib/render/g4/production-u-store';
import {
	mediumIorAt,
	mediumSigmaAt,
	scatterForwardDielectric,
	scatterForwardSheet,
} from '$lib/render/g4/forward-scattering';
import { admitForwardSources } from '$lib/render/g4/forward-source-admission';
import { computeOpticalSceneAperture } from '$lib/render/g4/forward-aperture';
import {
	deriveForwardProducerRecipe,
	traceForwardRoot,
	validateForwardProducerBinding,
} from '$lib/render/g4/forward-transport';
import {
	admitForwardSurfaceResolver,
	type ForwardPlanarChart,
	type ForwardSurfaceResolverRule,
} from '$lib/render/g4/forward-receiver-resolver';
import { acceptedDomainSteps } from '$lib/render/g4/domain';
import { buildV1ReceiverGeometry } from '$lib/render/g4/receiver-v1-geometry';
import { createSamplingPlan } from '$lib/render/g4/sampling-plan';
import {
	buildProducerSnapshot,
	causticLanesFor,
	mergeRects,
	planForSource,
} from '$lib/render/g4/caustic-producer';
import { chartTriangles } from '$lib/render/g4/q-receiver';
import { acceptedSnapshotKey } from '$lib/render/g4/snapshot';
import { DEFAULT_SPECTRAL_BASIS, SPECTRAL_MEASURE_TAG } from '$lib/render/g4/spectral-contract';
import { projectSpectralBundle, SPECTRAL_BUNDLE_LANES } from '$lib/render/g4/wavelength-lanes';
import { drainSteps } from '$lib/render/optics/cooperative';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { queryOpticalScene } from '$lib/render/optics/query';
import { OpticalScene } from '$lib/render/optics/scene';
import type { OpticalHit, SurfaceShading } from '$lib/render/optics/types';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { tangentFrame } from '$lib/render/emitters/sampling';

function mulberry32(seed: number) {
	let s = seed | 0;
	return () => {
		s = (s + 0x6d2b79f5) | 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** Build the real exhibition east-cohort geometry (`pane-east`, rotated `exhibit-glass-block`,
 * `plinth-glass-block`, `gallery-ground-floor`, plus an optional blocker box). */
async function buildEastCohortScene(options: {
	readonly blockRoughness?: number;
	readonly blockerAt?: readonly [number, number, number] | null;
	readonly pane?: false;
	/** A ceiling as Rooms have it: one face, seen from below. */
	readonly lid?: true;
	/** A ceiling inside the glazing, that the block can throw light up to. */
	readonly ceiling?: true;
	/** How far the plinth stands from under the block. */
	readonly plinthShift?: number;
	/** A wall between the sun and the block that is one mesh with the floor. */
	readonly floorWall?: true;
}) {
	const blockRoughness = options.blockRoughness ?? 0.03;
	const capture = createOpticalCapture();

	const paneRecipe = createThinPaneMaterial({
		colour: '#a9d6ea',
		roughness: 0.04,
	});
	const paneMat = paneRecipe.material;
	const paneMesh = new Mesh(new PlaneGeometry(2.6, 1.8), paneMat);
	paneMesh.position.set(14, 1.75, 4.5);
	paneMesh.rotation.set(0, Math.PI / 2, 0);
	paneMesh.name = 'pane-east';
	paneMesh.uuid = 'pane-east';
	paneMesh.updateMatrixWorld(true);

	const blockMat = createOpticalSolidMaterial({
		transmittance: [0.96, 0.72, 0.36],
		distance: 0.8,
		refraction: { kind: 'cauchy', a: 1.49, b: 0.008 },
		roughness: blockRoughness,
	});
	const blockMesh = new Mesh(new BoxGeometry(0.5, 0.8, 0.42), blockMat);
	blockMesh.position.set(11.4, 1.0, 4.4);
	blockMesh.rotation.set(0, 0.18, 0);
	blockMesh.name = 'exhibit-glass-block';
	blockMesh.uuid = 'exhibit-glass-block';
	blockMesh.updateMatrixWorld(true);

	const plasterMat = new MeshStandardMaterial({ color: '#c8c0b2', roughness: 0.85, metalness: 0 });
	const plinthMesh = new Mesh(new BoxGeometry(0.9, 0.6, 0.9), plasterMat);
	plinthMesh.position.set(11.4 + (options.plinthShift ?? 0), 0.3, 4.4);
	plinthMesh.name = 'plinth-glass-block';
	plinthMesh.uuid = 'plinth-glass-block';
	plinthMesh.updateMatrixWorld(true);

	const floorMat = new MeshStandardMaterial({
		color: '#c8c0b2',
		roughness: 0.85,
		metalness: 0,
		side: DoubleSide,
	});
	const floorGeometry = new PlaneGeometry(14, 9);
	// Upright once the floor is laid down.
	const wall = new BoxGeometry(0.2, 9, 5).translate(6.5, 0, 2.5);
	const floorMesh = new Mesh(
		options.floorWall ? mergeGeometries([floorGeometry, wall])! : floorGeometry,
		floorMat,
	);
	floorMesh.position.set(7, 0, 4.5);
	floorMesh.rotation.set(-Math.PI / 2, 0, 0);
	floorMesh.name = 'gallery-ground-floor';
	floorMesh.uuid = 'gallery-ground-floor';
	floorMesh.updateMatrixWorld(true);

	const roots: Mesh[] = [blockMesh, plinthMesh, floorMesh];
	if (options.pane !== false) roots.push(paneMesh);
	const lidMat = new MeshStandardMaterial({ color: '#c8c0b2', roughness: 0.85, metalness: 0 });
	if (options.lid) {
		const lid = new Mesh(new PlaneGeometry(40, 40), lidMat);
		lid.position.set(11, 3, 4);
		lid.rotation.set(Math.PI / 2, 0, 0);
		lid.name = lid.uuid = 'lid';
		lid.updateMatrixWorld(true);
		roots.push(lid);
	}
	if (options.ceiling) {
		const ceiling = new Mesh(new PlaneGeometry(13.9, 9), lidMat);
		ceiling.position.set(6.95, 3, 4.5);
		ceiling.rotation.set(Math.PI / 2, 0, 0);
		ceiling.name = ceiling.uuid = 'ceiling';
		ceiling.updateMatrixWorld(true);
		roots.push(ceiling);
	}
	if (options.blockerAt) {
		const blockerMesh = new Mesh(new BoxGeometry(0.4, 1.4, 0.6), plasterMat);
		blockerMesh.position.set(options.blockerAt[0], options.blockerAt[1], options.blockerAt[2]);
		blockerMesh.name = 'moved-blocker';
		blockerMesh.uuid = 'moved-blocker';
		blockerMesh.updateMatrixWorld(true);
		roots.push(blockerMesh);
	}

	const epoch = { project: 'p', source: 1, assets: 0, acceptance: 1 };
	const captured = await capture(roots, epoch, null);
	const scene = new OpticalScene();
	scene.install(captured.update);

	const panePath = [...scene.occurrences.keys()].find((k) => k.includes('pane-east'))!;
	const blockPath = [...scene.occurrences.keys()].find((k) => k.includes('exhibit-glass-block'))!;
	const plinthPath = [...scene.occurrences.keys()].find((k) => k.includes('plinth-glass-block'))!;
	const floorPath = [...scene.occurrences.keys()].find((k) => k.includes('gallery-ground-floor'))!;

	return {
		scene,
		panePath,
		blockPath,
		plinthPath,
		floorPath,
		dispose: () => {
			for (const m of roots) m.geometry.dispose();
			paneMat.dispose();
			blockMat.dispose();
			plasterMat.dispose();
			floorMat.dispose();
			lidMat.dispose();
		},
	};
}

/** Brute-force Monte Carlo reference for `L(d0) -> pane-east(T) -> block(T_in -> T_out) -> targetPath`
 * at fixed direction `d0` and wavelength `lambdaNm`, launching uniformly across a launch disk
 * enclosing the glass block. */
function bruteForceWordFlux(
	scene: OpticalScene,
	panePath: string,
	blockPath: string,
	targetPath: string,
	d0: Vec3,
	lambdaNm: number,
	center: Vec3,
	diskRadius: number,
	samples: number,
	seed: number,
): { readonly mean: number; readonly se: number } {
	const rng = mulberry32(seed);
	const [eu, ev] = tangentFrame(d0);
	const diskArea = Math.PI * diskRadius * diskRadius;
	let sum = 0;
	let sum2 = 0;
	for (let i = 0; i < samples; i++) {
		const r = diskRadius * Math.sqrt(rng());
		const phi = 2 * Math.PI * rng();
		const u = r * Math.cos(phi);
		const v = r * Math.sin(phi);
		// Launch far upstream of pane-east (`x = 14` -> 20 m back along `-d0`).
		let origin: Vec3 = [
			center[0] + u * eu[0] + v * ev[0] - 20 * d0[0],
			center[1] + u * eu[1] + v * ev[1] - 20 * d0[1],
			center[2] + u * eu[2] + v * ev[2] - 20 * d0[2],
		];
		let dir: Vec3 = d0;
		let from: { position: Vec3; normal: Vec3; positionError: number } | undefined;
		let weight = diskArea;
		// Hit 1: must be pane-east
		const h1 = queryOpticalScene(scene, {
			kind: 'nearest',
			ignoreRefusedDielectrics: true,
			ray: { origin, direction: dir, mip: 0, blockBackfaces: true },
		});
		if (h1.status !== 'hit' || h1.hit.instancePath !== panePath) continue;
		const s1 = scatterForwardSheet(h1.hit, dir, lambdaNm, rng(), rng);
		if (s1.outcome !== 'transmit') continue;
		weight *= s1.weight[0];
		origin = h1.hit.position as Vec3;
		dir = s1.outgoingDirection;
		from = { position: origin, normal: h1.hit.normal as Vec3, positionError: h1.hit.positionError };

		// Hit 2: must be block front entry
		const h2 = queryOpticalScene(scene, {
			kind: 'nearest',
			ignoreRefusedDielectrics: true,
			ray: { origin, direction: dir, mip: 0, from, blockBackfaces: true },
		});
		if (
			h2.status !== 'hit' ||
			h2.hit.instancePath !== blockPath ||
			h2.hit.side !== 'front' ||
			h2.hit.mediumInterface.kind !== 'dielectric'
		)
			continue;
		const med = h2.hit.mediumInterface.medium;
		const s2 = scatterForwardDielectric(h2.hit, med, dir, [], lambdaNm, rng(), rng(), rng());
		if (s2.outcome !== 'scatter') continue;
		weight *= s2.weight;
		origin = h2.hit.position as Vec3;
		dir = s2.outgoingDirection;
		from = { position: origin, normal: h2.hit.normal as Vec3, positionError: h2.hit.positionError };
		if (s2.event === 'reflection') {
			if (!s2.delta) continue;
			const hr = queryOpticalScene(scene, {
				kind: 'nearest',
				ignoreRefusedDielectrics: true,
				ray: { origin, direction: dir, mip: 0, from, blockBackfaces: true },
			});
			if (hr.status === 'hit' && hr.hit.instancePath === targetPath && hr.hit.mediumInterface.kind === 'opaque') {
				sum += weight;
				sum2 += weight * weight;
			}
			continue;
		}

		// Inside glass: allow `order = 0` or `order = 1` smooth-delta internal reflection
		const sigma = mediumSigmaAt(med, lambdaNm)[0];
		let stack = s2.nextStack;
		for (let bounce = 0; bounce < 2; bounce++) {
			const hIn = queryOpticalScene(scene, {
				kind: 'nearest',
				ignoreRefusedDielectrics: true,
				ray: { origin, direction: dir, mip: 0, from, blockBackfaces: true },
			});
			if (hIn.status !== 'hit') break;
			weight *= Math.exp(-sigma * hIn.hit.distance);
			if (hIn.hit.instancePath === targetPath && hIn.hit.mediumInterface.kind === 'opaque') {
				sum += weight;
				sum2 += weight * weight;
				break;
			}
			if (
				hIn.hit.instancePath !== blockPath ||
				hIn.hit.side !== 'back' ||
				hIn.hit.mediumInterface.kind !== 'dielectric'
			)
				break;
			const sIn = scatterForwardDielectric(hIn.hit, med, dir, stack, lambdaNm, rng(), rng(), rng());
			if (sIn.outcome !== 'scatter') break;
			weight *= sIn.weight;
			origin = hIn.hit.position as Vec3;
			dir = sIn.outgoingDirection;
			from = { position: origin, normal: hIn.hit.normal as Vec3, positionError: hIn.hit.positionError };
			stack = sIn.nextStack;
			if (sIn.event === 'transmission') {
				const hOut = queryOpticalScene(scene, {
					kind: 'nearest',
					ignoreRefusedDielectrics: true,
					ray: { origin, direction: dir, mip: 0, from, blockBackfaces: true },
				});
				if (hOut.status === 'hit' && hOut.hit.instancePath === targetPath && hOut.hit.mediumInterface.kind === 'opaque') {
					sum += weight;
					sum2 += weight * weight;
				}
				break;
			}
			if (!sIn.delta) break;
		}
	}
	const mean = sum / samples;
	const variance = (sum2 / samples - mean * mean) / samples;
	return { mean, se: Math.sqrt(Math.max(0, variance)) };
}

describe('planar-words: smooth-delta thin-sheet transfer & affine Beer polygon integral', () => {
	it('matches Monte Carlo scatterRoughForwardSheet at roughness 0.04 across angles', () => {
		const colour: [number, number, number] = [0.4, 0.67, 0.82];
		for (const deg of [5, 30, 55, 75]) {
			const rad = (deg * Math.PI) / 180;
			const dir: Vec3 = [Math.sin(rad), 0, -Math.cos(rad)];
			const normal: Vec3 = [0, 0, 1];
			const hit = {
				distance: 1,
				position: [0, 0, 0],
				normal,
				shading: { normal, basis: { kind: 'sampling', axis: [1, 0, 0] } },
				side: 'front',
				instancePath: 'sheet',
				materialId: 'glazing',
				materialIndex: 0,
				groupIndex: 0,
				sourceTriangle: 0,
				meshRevision: 'm0',
				windingParity: 1,
				positionError: 1e-6,
				barycentric: [1 / 3, 1 / 3, 1 / 3],
				mediumInterface: {
					kind: 'thin-sheet',
					roughness: 0.04,
					transmission: colour,
					sheetColour: colour,
				},
			} as unknown as OpticalHit;
			const exact = smoothSheetTransfer(Math.cos(rad), 0.04, colour, 550);
			expect(exact.smooth).toBe(true);
			expect(exact.transmitProb + exact.reflectProb).toBeCloseTo(1, 10);

			const rng = mulberry32(1000 + deg);
			const N = 40_000;
			let tSum = 0;
			let rSum = 0;
			for (let i = 0; i < N; i++) {
				const res = scatterForwardSheet(hit, dir, 550, rng(), rng);
				if (res.outcome === 'transmit') {
					expect(
						Math.hypot(
							res.outgoingDirection[0] - dir[0],
							res.outgoingDirection[1] - dir[1],
							res.outgoingDirection[2] - dir[2],
						),
					).toBeLessThan(1e-12);
					tSum += res.weight[0];
				} else if (res.outcome === 'reflect') {
					rSum += res.weight[0];
				}
			}
			const mcT = tSum / N;
			const mcR = rSum / N;
			const seT =
				Math.sqrt((exact.transmitProb * (1 - exact.transmitProb)) / N) * exact.filter[0];
			const seR = Math.sqrt((exact.reflectProb * (1 - exact.reflectProb)) / N);
			expect(Math.abs(mcT - exact.transmitWeight[0])).toBeLessThan(4 * seT + 1e-4);
			expect(Math.abs(mcR - exact.reflectProb)).toBeLessThan(4 * seR + 1e-4);
		}
		const rough = smoothSheetTransfer(0.8, 0.05, colour, 550);
		expect(rough.smooth).toBe(false);
	});

	it('integrates exp(a + b*u + c*v) over arbitrary convex polygons to < 1e-11 vs 2D Gauss quadrature', () => {
		const poly: [number, number][] = [
			[0.1, -0.2],
			[0.85, -0.05],
			[0.7, 0.6],
			[0.25, 0.75],
			[-0.1, 0.3],
		];
		const a = -0.35;
		const b = -0.82;
		const c = 0.47;
		const analytic = integrateAffineExpPolygon(poly, a, b, c);

		const glX = [-0.8611363115940526, -0.3399810435848563, 0.3399810435848563, 0.8611363115940526];
		const glW = [0.3478548451374538, 0.6521451548625461, 0.6521451548625461, 0.3478548451374538];
		let ref = 0;
		const p0 = poly[0]!;
		for (let i = 1; i + 1 < poly.length; i++) {
			const p1 = poly[i]!;
			const p2 = poly[i + 1]!;
			const area2 = Math.abs(
				(p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]),
			);
			for (let iu = 0; iu < 4; iu++) {
				const s = 0.5 * (glX[iu]! + 1);
				const ws = 0.5 * glW[iu]!;
				for (let iv = 0; iv < 4; iv++) {
					const t = 0.5 * (glX[iv]! + 1);
					const wt = 0.5 * glW[iv]!;
					const ub = 1 - s;
					const vb = s * (1 - t);
					const wb = s * t;
					const u = ub * p0[0] + vb * p1[0] + wb * p2[0];
					const v = ub * p0[1] + vb * p1[1] + wb * p2[1];
					ref += ws * wt * s * area2 * Math.exp(a + b * u + c * v);
				}
			}
		}
		expect(Math.abs(analytic - ref) / ref).toBeLessThan(1e-11);

		const constant = integrateAffineExpPolygon(poly, -0.5, 0, 0);
		expect(Math.abs(constant - poly2SignedArea(poly) * Math.exp(-0.5))).toBeLessThan(1e-13);

		const clipLeft: [number, number][] = [
			[-1, -1],
			[0.4, -1],
			[0.4, 2],
			[-1, 2],
		];
		const clipRight: [number, number][] = [
			[0.4, -1],
			[2, -1],
			[2, 2],
			[0.4, 2],
		];
		const aL = poly2SignedArea(intersectConvexPolys(poly, clipLeft));
		const aR = poly2SignedArea(intersectConvexPolys(poly, clipRight));
		expect(Math.abs(aL + aR - poly2SignedArea(poly))).toBeLessThan(1e-13);
	});

	it('discovers rotated east-pane -> glass-block cohort, matches brute-force MC on smooth (0.03), rough (0.05), and moved blocker', async () => {
		// Low eastern sun shining through pane-east (x=14) onto glass block (x=11.4, y=1.0, z=4.4)
		const sunTowardLen = Math.hypot(0.86, 0.48, -0.17);
		const sunToward: Vec3 = [0.86 / sunTowardLen, 0.48 / sunTowardLen, -0.17 / sunTowardLen];
		const d0: Vec3 = [-sunToward[0], -sunToward[1], -sunToward[2]];
		const lambdaNm = 550;

		const admitted = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				storedGain: 1,
				irradiance: [1, 1, 1],
				cone: { kind: 'cone', direction: sunToward, angularRadius: 0.00465 },
			},
		]).admitted;

		// 1) Default smooth-delta regime (roughness = 0.03)
		const s0 = await buildEastCohortScene({ blockRoughness: 0.03 });
		try {
			const table = discoverPlanarWords(s0.scene, admitted);
			expect(table.entries.length).toBe(2);
			const word = table.entries.find((e) => e.sheet !== null)!;
			expect(word.solid.faces.length).toBe(6);
			expect(word.solid.regime).toBe('smooth-delta');

			const beams = buildRefractedPlanarBeams(word, d0, lambdaNm);
			// Multiple exit faces (opposite + side + bottom under-dielectric) survive!
			expect(beams.length).toBeGreaterThanOrEqual(2);

			// Evaluate analytic beam integral over the floor (2 triangles covering [0,14] x [0,9] at y=0)
			const floorTris: readonly [Vec3, Vec3, Vec3][] = [
				[
					[0, 0, 0],
					[0, 0, 9],
					[14, 0, 9],
				],
				[
					[0, 0, 0],
					[14, 0, 9],
					[14, 0, 0],
				],
			];
			const rng = mulberry32(12345);
			let floorFlux = 0;
			for (const beam of beams) {
				for (const [a, b, c] of floorTris) {
					floorFlux += evaluateBeamOnReceiverTriangle(
						s0.scene,
						word,
						beam,
						a,
						b,
						c,
						[0, 1, 0],
						s0.floorPath,
						rng,
					).flux;
				}
			}
			// Compare against brute-force Monte Carlo reference on the exact same V1 OpticalScene
			const mcFloor = bruteForceWordFlux(
				s0.scene,
				s0.panePath,
				s0.blockPath,
				s0.floorPath,
				d0,
				lambdaNm,
				word.solid.center,
				1.2,
				25_000,
				777,
			);
			expect(floorFlux).toBeGreaterThan(0.05);
			expect(Math.abs(floorFlux - mcFloor.mean)).toBeLessThan(3.5 * mcFloor.se + 1e-3);

			// Also verify plinth-top (`y = 0.6`, including `under-dielectric` bottom-face exit!)
			const plinthTris: readonly [Vec3, Vec3, Vec3][] = [
				[
					[10.95, 0.6, 3.95],
					[10.95, 0.6, 4.85],
					[11.85, 0.6, 4.85],
				],
				[
					[10.95, 0.6, 3.95],
					[11.85, 0.6, 4.85],
					[11.85, 0.6, 3.95],
				],
			];
			let plinthFlux = 0;
			for (const beam of beams) {
				for (const [a, b, c] of plinthTris) {
					plinthFlux += evaluateBeamOnReceiverTriangle(
						s0.scene,
						word,
						beam,
						a,
						b,
						c,
						[0, 1, 0],
						s0.plinthPath,
						rng,
					).flux;
				}
			}
			const mcPlinth = bruteForceWordFlux(
				s0.scene,
				s0.panePath,
				s0.blockPath,
				s0.plinthPath,
				d0,
				lambdaNm,
				word.solid.center,
				1.2,
				25_000,
				778,
			);
			expect(plinthFlux).toBeGreaterThan(0.01);
			expect(Math.abs(plinthFlux - mcPlinth.mean)).toBeLessThan(3.5 * mcPlinth.se + 1e-3);

			// 2) Blocker moved directly into an old miss between pane-east (x=14) and glass block (x=11.4):
			//    x = 12.7, y = 1.4, z = 4.2 sits squarely on the incoming beam!
			const sBlocked = await buildEastCohortScene({
				blockRoughness: 0.03,
				blockerAt: [12.7, 1.4, 4.2],
			});
			try {
				const bTable = discoverPlanarWords(sBlocked.scene, admitted);
				const bWord = bTable.entries.find((e) => e.sheet !== null)!;
				const bBeams = buildRefractedPlanarBeams(bWord, d0, lambdaNm);
				let blockedFloorFlux = 0;
				const bRng = mulberry32(555);
				for (const beam of bBeams) {
					for (const [a, b, c] of floorTris) {
						blockedFloorFlux += evaluateBeamOnReceiverTriangle(
							sBlocked.scene,
							bWord,
							beam,
							a,
							b,
							c,
							[0, 1, 0],
							sBlocked.floorPath,
							bRng,
						).flux;
					}
				}
				const mcBlocked = bruteForceWordFlux(
					sBlocked.scene,
					sBlocked.panePath,
					sBlocked.blockPath,
					sBlocked.floorPath,
					d0,
					lambdaNm,
					bWord.solid.center,
					1.2,
					15_000,
					779,
				);
				// Blocker removes most/all of the floor flux and matches MC
				expect(blockedFloorFlux).toBeLessThan(floorFlux * 0.5);
				expect(Math.abs(blockedFloorFlux - mcBlocked.mean)).toBeLessThan(
					3.5 * mcBlocked.se + 5e-3,
				);
			} finally {
				sBlocked.dispose();
			}

			// 3) Crossing roughness threshold (0.03 -> 0.05 mediumEdit): switches to `rough-ggx`
			const sRough = await buildEastCohortScene({ blockRoughness: 0.05 });
			try {
				const rTable = discoverPlanarWords(sRough.scene, admitted);
				expect(rTable.entries.length).toBe(2);
				const rWord = rTable.entries.find((e) => e.sheet !== null)!;
				expect(rWord.solid.regime).toBe('rough-ggx');

				// Average over 128 GGX normal draws
				const rRng = mulberry32(2026);
				const N_DRAWS = 128;
				let roughFloorSum = 0;
				for (let k = 0; k < N_DRAWS; k++) {
					const rBeams = buildRefractedPlanarBeams(rWord, d0, lambdaNm, [
						rRng(),
						rRng(),
						rRng(),
						rRng(),
					]);
					for (const beam of rBeams) {
						for (const [a, b, c] of floorTris) {
							roughFloorSum += evaluateBeamOnReceiverTriangle(
								sRough.scene,
								rWord,
								beam,
								a,
								b,
								c,
								[0, 1, 0],
								sRough.floorPath,
								rRng,
							).flux;
						}
					}
				}
				const roughFloorMean = roughFloorSum / N_DRAWS;
				const mcRough = bruteForceWordFlux(
					sRough.scene,
					sRough.panePath,
					sRough.blockPath,
					sRough.floorPath,
					d0,
					lambdaNm,
					rWord.solid.center,
					1.2,
					25_000,
					780,
				);
				expect(roughFloorMean).toBeGreaterThan(0.04);
				expect(Math.abs(roughFloorMean - mcRough.mean)).toBeLessThan(
					4 * mcRough.se + 0.01,
				);
			} finally {
				sRough.dispose();
			}
		} finally {
			s0.dispose();
		}
	});

	it('disjoint partition: (planarIntegrator + guarded traceForwardRoot) matches unguarded traceForwardRoot in full spectral-first mode', async () => {
		const sunTowardLen = Math.hypot(0.86, 0.48, -0.17);
		const sunToward: Vec3 = [0.86 / sunTowardLen, 0.48 / sunTowardLen, -0.17 / sunTowardLen];

		const s0 = await buildEastCohortScene({ blockRoughness: 0.03 });
		try {
			const shading = new Map<string, SurfaceShading>();
			for (const occ of s0.scene.occurrences.values()) {
				for (const mat of occ.materials) {
					if (!mat || mat.surface.kind !== 'opaque') continue;
					const s: SurfaceShading = {
						rho: [0.7, 0.65, 0.58],
						f0: [0.04, 0.04, 0.04],
						roughness: 0.85,
						metalness: 0,
						emission: [0, 0, 0],
						labels: [],
					};
					shading.set(mat.id, s);
					if (mat.drawableId) shading.set(mat.drawableId, s);
				}
			}

			const lanes = causticLanesFor('spectral-first');
			const snapshot = buildProducerSnapshot(
				s0.scene,
				{
					project: 'p',
					source: 1,
					assets: 0,
					acceptance: 1,
				},
				'rev-1',
				lanes,
			);
			const v1 = buildV1ReceiverGeometry({
				scene: s0.scene,
				partitionGeneration: 'gen-1',
				coverageRevision: snapshot.coverage.revision,
				contactRevision: snapshot.coverage.contactRevision,
				cellSizeM: 0.5,
			});
			if (!v1.ok) throw new Error(v1.message);
			const domain = drainSteps(
				acceptedDomainSteps(snapshot, {
					identityVersion: 1,
					snapshotKey: acceptedSnapshotKey(snapshot),
					partitionGeneration: v1.mesh.partitionGeneration,
					coverageRevision: v1.mesh.coverageRevision,
					contactRevision: v1.mesh.contactRevision,
					leaves: v1.mesh.cells
						.filter((cell) => cell.isLeaf)
						.map((cell) => ({
							leafId: cell.cellId,
							domainKey: cell.domainKey,
							occurrencePath: cell.occurrencePath,
							meshRevision: cell.meshRevision,
							side: cell.side,
							component: cell.component,
							chart: cell.chart,
							bounds: cell.bounds,
							geometricAreaM2: cell.geometricAreaM2,
							coveredAreaM2: cell.coveredAreaM2,
							supportErrorM2: cell.supportErrorM2,
							coverageStatus: cell.coverageStatus,
						})),
				}),
			);

			const frameByChart = new Map<string, (typeof v1.patchBindings)[number]>();
			const outlines = new Map<string, number[]>();
			for (const b of v1.patchBindings) {
				if (!frameByChart.has(b.chartKey)) frameByChart.set(b.chartKey, b);
				if (!b.underDielectric) continue;
				const outline = outlines.get(b.chartKey) ?? [];
				outlines.set(b.chartKey, outline);
				for (const val of chartTriangles(b)) outline.push(val);
			}
			const byPath = new Map<
				string,
				{
					domainKey: string;
					charts: Map<string, ForwardPlanarChart & { rects: [number, number, number, number][] }>;
				}
			>();
			for (const cell of v1.mesh.cells) {
				if (!cell.isLeaf || cell.chart.kind !== 's1-chart') continue;
				const binding = frameByChart.get(cell.chartKey);
				if (!binding) continue;
				let entry = byPath.get(cell.occurrencePath);
				if (!entry) {
					entry = { domainKey: cell.domainKey, charts: new Map() };
					byPath.set(cell.occurrencePath, entry);
				}
				let chart = entry.charts.get(cell.chartKey);
				if (!chart) {
					const f = binding.frame;
					chart = {
						chartId: cell.chart.chartId,
						side: cell.side,
						component: cell.component,
						origin: [f.origin[0]!, f.origin[1]!, f.origin[2]!],
						uAxis: [f.uAxis[0]!, f.uAxis[1]!, f.uAxis[2]!],
						vAxis: [f.vAxis[0]!, f.vAxis[1]!, f.vAxis[2]!],
						normal: [f.normal[0]!, f.normal[1]!, f.normal[2]!],
						planeToleranceM: 1e-4,
						rects: [],
						...(outlines.has(cell.chartKey) ? { outline: outlines.get(cell.chartKey)! } : {}),
					};
					entry.charts.set(cell.chartKey, chart);
				}
				chart.rects.push([cell.bounds.uMin, cell.bounds.uMax, cell.bounds.vMin, cell.bounds.vMax]);
			}
			const rules: ForwardSurfaceResolverRule[] = [...byPath.entries()].map(
				([occurrencePath, entry]) => ({
					match: { occurrencePath },
					result: {
						kind: 's1-planar-charts',
						domainKey: entry.domainKey,
						charts: [...entry.charts.values()].map((ch) => ({
							...ch,
							rects: mergeRects(ch.rects),
						})),
					},
				}),
			);
			const resolveSurfaceAddress = admitForwardSurfaceResolver({
				coverageRevision: snapshot.coverage.revision,
				default: { kind: 'excluded', reason: 'non-receiver-surface' },
				rules,
			});

			const admitted = admitForwardSources([
				{
					kind: 'distant',
					sourceId: 'sun',
					storedGain: 1,
					irradiance: [120, 105, 85],
					cone: { kind: 'cone', direction: sunToward, angularRadius: 0.00465 },
					calibration: 'exact-normal-irradiance',
				},
			]).admitted;
			const sun = admitted[0]!;
			const aperture = computeOpticalSceneAperture(s0.scene);
			const spectral = {
				mode: 'hero-wavelength-bundle' as const,
				laneCount: SPECTRAL_BUNDLE_LANES,
				spectralBasisId: DEFAULT_SPECTRAL_BASIS.basisId,
				measureTag: SPECTRAL_MEASURE_TAG,
			};

			const dispatch = discoverPlanarWords(s0.scene, admitted);
			expect(dispatch.entries.length).toBe(2);
			const ownedPlanarWords = dispatch.entries.map((e) => ({
				sheetPath: e.sheet ? e.sheet.path : null,
				solidPath: e.solid.occurrencePath,
			}));

			// 1) Run planar integrator on the exact receiver mesh
			const receiverIndex = buildPlanarReceiverIndex(v1.mesh, v1.patchBindings, v1.leafPatchKeys);
			const planarMap = drainSteps(
				integratePlanarWordsSteps({
					scene: s0.scene,
					index: receiverIndex,
					dispatch,
					sources: admitted,
					replicates: 8,
					seed: 42,
					draws: { distantSmooth: 8 },
				}),
			);
			const planarRes = planarMap.get('sun')!;
			const leafCount = receiverIndex.leafIds.length;

			// Sum planar flux per RGB channel across all leaves (average across 8 replicates)
			const planarTotals = [0, 0, 0];
			const planarRepTotals: number[][] = [];
			for (let r = 0; r < 8; r++) {
				const rt = [0, 0, 0];
				for (let li = 0; li < leafCount; li++) {
					const base = (r * leafCount + li) * 3;
					rt[0]! += planarRes.replicateExtensive[base]!;
					rt[1]! += planarRes.replicateExtensive[base + 1]!;
					rt[2]! += planarRes.replicateExtensive[base + 2]!;
				}
				planarRepTotals.push(rt);
				planarTotals[0]! += rt[0]! / 8;
				planarTotals[1]! += rt[1]! / 8;
				planarTotals[2]! += rt[2]! / 8;
			}

			// Helper to trace N roots across 8 replicates of `traceForwardRoot` with or without guard
			const runForward = (withGuard: boolean, rootsPerRep: number) => {
				const recipe = deriveForwardProducerRecipe({
					source: sun,
					aperture,
					spectral,
					scene: s0.scene,
					shading,
					resolveSurfaceAddress,
					gatheredSheets: [s0.panePath],
					...(withGuard ? { ownedPlanarWords } : {}),
				});
				const plan = planForSource(
					lanes,
					domain.snapshotKey,
					sun,
					recipe,
					{ replicates: 8, rootsPerReplicate: rootsPerRep },
					withGuard ? 'd-guard' : 'd-base',
				);
				const ctx = {
					scene: s0.scene,
					domain,
					plan,
					source: sun,
					aperture,
					shading,
					coverageRevision: v1.mesh.coverageRevision,
					resolveSurfaceAddress,
					spectral,
					gatheredSheets: [s0.panePath],
					...(withGuard ? { ownedPlanarWords } : {}),
				};
				const repTotals: number[][] = [];
				let deposits = 0;
				for (let r = 0; r < 8; r++) {
					const repId = `r${r}`;
					const binding = validateForwardProducerBinding(ctx, repId, 0, rootsPerRep);
					expect(binding.ok).toBe(true);
					const sum = [0, 0, 0];
					for (let o = 0; o < rootsPerRep; o++) {
						const res = traceForwardRoot(ctx, repId, o, binding);
						expect(res.stats.unresolvedReason).toBeNull();
						for (const sink of res.rawHistory.sink) {
							if (sink.payload.kind === 'spectral-bundle') {
								deposits++;
								const rgb = projectSpectralBundle(sink.payload);
								sum[0]! += rgb[0]!;
								sum[1]! += rgb[1]!;
								sum[2]! += rgb[2]!;
							}
						}
					}
					repTotals.push([sum[0]! / rootsPerRep, sum[1]! / rootsPerRep, sum[2]! / rootsPerRep]);
				}
				const mean = [0, 0, 0];
				const se = [0, 0, 0];
				for (let c = 0; c < 3; c++) {
					const m = repTotals.reduce((a, v) => a + v[c]!, 0) / 8;
					const v = repTotals.reduce((a, x) => a + (x[c]! - m) ** 2, 0) / (8 * 7);
					mean[c] = m;
					se[c] = Math.sqrt(v);
				}
				return { mean, se, repTotals, deposits };
			};

			// Run incumbent (unguarded) vs guarded complement on 4000 roots/rep (32,000 total)
			const base = runForward(false, 4000);
			const guard = runForward(true, 4000);

			// Combined = planar + guarded complement
			const combinedMean = [0, 1, 2].map((c) => planarTotals[c]! + guard.mean[c]!);
			const combinedSe = [0, 1, 2].map((c) => {
				const reps = Array.from(
					{ length: 8 },
					(_, r) => planarRepTotals[r]![c]! + guard.repTotals[r]![c]!,
				);
				const m = reps.reduce((a, v) => a + v, 0) / 8;
				const v = reps.reduce((a, x) => a + (x - m) ** 2, 0) / (8 * 7);
				return Math.sqrt(v);
			});

			// Diagnostic summary if any check fails
			const diag = {
				planarTotals,
				guardMean: guard.mean,
				combinedMean,
				baseMean: base.mean,
				baseSe: base.se,
				combinedSe,
				baseDeposits: base.deposits,
				guardDeposits: guard.deposits,
			};
			// 1) Planar word captures significant caustic flux through pane-east -> block
			expect(planarTotals[0]!, JSON.stringify(diag)).toBeGreaterThan(5);
			// 2) Guarded complement has substantially fewer deposits than unguarded
			expect(guard.deposits, JSON.stringify(diag)).toBeLessThan(base.deposits * 0.7);
			// 3) Combined (planar + guarded complement) matches incumbent unguarded mean on EVERY channel
			//    within 3.5 combined SE (zero double-counting, zero missing modes!)
			for (let c = 0; c < 3; c++) {
				const diff = Math.abs(combinedMean[c]! - base.mean[c]!);
				const tol = 3.5 * Math.hypot(base.se[c]!, combinedSe[c]!) + 1e-2;
				expect(diff, JSON.stringify(diag)).toBeLessThan(tol);
			}
			// 4) Massive variance reduction on the combined estimator!
			//    Verify luminance SE (combining all 3 channels) drops sharply while every
			//    individual channel is conserved within 3.5 combined SE.
			const lum = (v: readonly number[]) => 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!;
			const baseLumReps = base.repTotals.map(lum);
			const combLumReps = Array.from({ length: 8 }, (_, r) =>
				lum([
					planarRepTotals[r]![0]! + guard.repTotals[r]![0]!,
					planarRepTotals[r]![1]! + guard.repTotals[r]![1]!,
					planarRepTotals[r]![2]! + guard.repTotals[r]![2]!,
				]),
			);
			const seOf = (vals: readonly number[]) => {
				const m = vals.reduce((a, x) => a + x, 0) / vals.length;
				return Math.sqrt(vals.reduce((a, x) => a + (x - m) ** 2, 0) / (vals.length * (vals.length - 1)));
			};
			expect(seOf(combLumReps), JSON.stringify(diag)).toBeLessThan(seOf(baseLumReps) * 0.75);
		} finally {
			s0.dispose();
		}
	});

	it('turns no light back at a face that rests on something, and all of it where the face hangs free', async () => {
		const length = Math.hypot(0.86, 0.48, -0.17);
		const toward: Vec3 = [0.86 / length, 0.48 / length, -0.17 / length];
		const d0: Vec3 = [-toward[0], -toward[1], -toward[2]];
		const sources = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				storedGain: 1,
				irradiance: [1, 1, 1],
				cone: { kind: 'cone', direction: toward, angularRadius: 0.00465 },
			},
		]).admitted;
		const up: number[] = [];
		// On the plinth, half over its edge, and beside it.
		for (const plinthShift of [0, 0.45, 1.2]) {
			const s = await buildEastCohortScene({ ceiling: true, plinthShift });
			try {
				const ceilingPath = [...s.scene.occurrences.keys()].find((k) => k.includes('ceiling'))!;
				const word = discoverPlanarWords(s.scene, sources).entries.find((e) => e.sheet !== null)!;
				const beams = buildRefractedPlanarBeams(word, d0, 550);
				const rng = mulberry32(99);
				const lightOn = (path: string, normal: Vec3, y: number) => {
					const corners: Vec3[] = [
						[0, y, 0],
						[13.9, y, 0],
						[13.9, y, 9],
						[0, y, 9],
					];
					let flux = 0;
					for (const beam of beams)
						for (const i of [1, 2])
							flux += evaluateBeamOnReceiverTriangle(
								s.scene, word, beam, corners[0]!, corners[i]!, corners[i + 1]!, normal, path, rng, 4096,
							).flux;
					return flux;
				};
				for (const [path, normal, y] of [
					[ceilingPath, [0, -1, 0], 3],
					[s.floorPath, [0, 1, 0], 0],
				] as const) {
					const flux = lightOn(path, normal, y);
					const mc = bruteForceWordFlux(
						s.scene, s.panePath, s.blockPath, path, d0, 550, word.solid.center, 0.7, 60_000, 31,
					);
					expect(Math.abs(flux - mc.mean), JSON.stringify({ plinthShift, y, flux, mc })).toBeLessThan(
						3.5 * mc.se + 1e-3,
					);
					if (y) up.push(flux);
				}
			} finally {
				s.dispose();
			}
		}
		expect(up[0]).toBeLessThan(1e-9);
		expect(up[1]).toBeGreaterThan(5e-3);
		expect(up[2]).toBeGreaterThan(up[1]!);
	});

	it('is stopped by whatever is in its way: a ceiling seen from behind, and a wall that is one with the floor', async () => {
		const length = Math.hypot(0.6, 0.78, -0.17);
		const sources = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				storedGain: 1,
				irradiance: [100, 100, 100],
				cone: { kind: 'cone', direction: [0.6 / length, 0.78 / length, -0.17 / length], angularRadius: 0.00465 },
			},
		]).admitted;
		const scenes = await Promise.all([
			buildEastCohortScene({ pane: false }),
			buildEastCohortScene({ pane: false, lid: true }),
			buildEastCohortScene({ pane: false, floorWall: true }),
		]);
		try {
			const open = discoverPlanarWords(scenes[0]!.scene, sources);
			expect(open.entries).toHaveLength(1);
			expect(discoverPlanarWords(scenes[1]!.scene, sources).entries).toHaveLength(0);
			const fluxIn = ({ scene }: (typeof scenes)[number], lit = sources) => {
				const { coverage } = buildProducerSnapshot(
					scene,
					{ project: 'p', source: 1, assets: 0, acceptance: 1 },
					'rev-blocked',
					causticLanesFor('spectral-first'),
				);
				const v1 = buildV1ReceiverGeometry({
					scene,
					partitionGeneration: 'gen-blocked',
					coverageRevision: coverage.revision,
					contactRevision: coverage.contactRevision,
					cellSizeM: 0.5,
				});
				if (!v1.ok) throw new Error(v1.message);
				const steps = integratePlanarWordsSteps({
					scene,
					index: buildPlanarReceiverIndex(v1.mesh, v1.patchBindings, v1.leafPatchKeys),
					dispatch: open,
					sources: lit,
					replicates: 1,
					seed: 5,
					draws: { distantSmooth: 2 },
				});
				return drainSteps(steps).get('sun')!.flux[1];
			};
			expect(fluxIn(scenes[0]!)).toBeGreaterThan(1);
			expect(fluxIn(scenes[1]!)).toBe(0);
			expect(fluxIn(scenes[2]!)).toBe(0);
			// Light ends at the face of an area lamp that shines, as photons do, and passes the other.
			const under = (way: 1 | -1) =>
				admitForwardSources([
					{ kind: 'rect', sourceId: 'lamp', storedGain: 1, radiance: [1, 1, 1], emitter: { kind: 'rect', center: [11.4, 3, 4], u: [9, 0, 0], v: [0, 0, 9 * way] } },
				]).admitted;
			expect(fluxIn(scenes[0]!, [...sources, ...under(-1)])).toBe(0);
			expect(fluxIn(scenes[0]!, [...sources, ...under(1)])).toBeGreaterThan(1);
		} finally {
			for (const { dispose } of scenes) dispose();
		}
	});

	it('Finding A: direction and hero-wavelength strata are independent with full joint support for square and non-square draws', () => {
		const rng = mulberry32(2026);
		// Test both square (4, 16) and non-square (5, 6, 8, 12) draw counts
		for (const n of [4, 5, 6, 8, 12, 16]) {
			const quad = [0, 0, 0, 0];
			const trials = 4000;
			let estSum = 0;
			let estSq = 0;
			// Non-separable angularly-varying + dispersive integrand:
			// True expectation = E[1 + 2*(uDir2>=0.5)] * E[1 + 4*(heroU>=0.5)] = 2 * 3 = 6.0
			// (Correlated diagonal sampling gave (1*1 + 3*5)/2 = 8.0, a +33% systematic bias!)
			for (let t = 0; t < trials; t++) {
				const { uDir1, uDir2, heroU } = buildPlanarDrawStrata(n, rng);
				expect(uDir1.length).toBe(n);
				expect(uDir2.length).toBe(n);
				expect(heroU.length).toBe(n);
				// Marginal heroU must hit every 1/n stratum exactly once!
				const heroBins = new Uint8Array(n);
				let trialMean = 0;
				for (let k = 0; k < n; k++) {
					const d1 = uDir1[k]!;
					const d2 = uDir2[k]!;
					const h = heroU[k]!;
					expect(d1).toBeGreaterThanOrEqual(0);
					expect(d1).toBeLessThan(1);
					expect(d2).toBeGreaterThanOrEqual(0);
					expect(d2).toBeLessThan(1);
					expect(h).toBeGreaterThanOrEqual(0);
					expect(h).toBeLessThan(1);
					heroBins[Math.floor(h * n)]! += 1;
					const q = (d2 >= 0.5 ? 2 : 0) + (h >= 0.5 ? 1 : 0);
					quad[q]! += 1;
					trialMean += ((d2 < 0.5 ? 1 : 3) * (h < 0.5 ? 1 : 5)) / n;
				}
				for (let b = 0; b < n; b++) expect(heroBins[b]).toBe(1);
				estSum += trialMean;
				estSq += trialMean * trialMean;
			}
			const totalDraws = trials * n;
			// Every quadrant of (uDir2 < 0.5) x (heroU < 0.5) MUST be 0.25 +/- 0.015 (including off-diagonal!)
			for (let q = 0; q < 4; q++) {
				const p = quad[q]! / totalDraws;
				expect(Math.abs(p - 0.25)).toBeLessThan(0.015);
			}
			const mean = estSum / trials;
			const se = Math.sqrt(Math.max(0, estSq / trials - mean * mean) / trials);
			// Zero systematic bias (< 3.5 SE + 0.05)
			expect(Math.abs(mean - 6.0)).toBeLessThan(3.5 * se + 0.05);
		}
	});

	it('Finding C: dispersive planar U-deposits preserve distinct incoming directions per wavelength/beam', async () => {
		const s0 = await buildEastCohortScene({ blockRoughness: 0.03 });
		try {
			const rawSun = [2.6, 0.75, 0.1] as const;
			const sunLen = Math.hypot(rawSun[0], rawSun[1], rawSun[2]);
			const sources = admitForwardSources([
				{
					kind: 'distant',
					sourceId: 'sun',
					storedGain: 1,
					irradiance: [120, 105, 85],
					cone: {
						kind: 'cone',
						direction: [rawSun[0] / sunLen, rawSun[1] / sunLen, rawSun[2] / sunLen],
						angularRadius: 0.00465,
					},
					calibration: 'exact-normal-irradiance',
				},
			]).admitted;
			const lanes = causticLanesFor('spectral-first');
			const snapshot = buildProducerSnapshot(
				s0.scene,
				{ project: 'p', source: 1, assets: 0, acceptance: 1 },
				'rev-finding-c',
				lanes,
			);
			const v1 = buildV1ReceiverGeometry({
				scene: s0.scene,
				partitionGeneration: 'gen-finding-c',
				coverageRevision: snapshot.coverage.revision,
				contactRevision: snapshot.coverage.contactRevision,
				cellSizeM: 0.25,
			});
			if (!v1.ok) throw new Error(v1.message);
			const index = buildPlanarReceiverIndex(v1.mesh, v1.patchBindings, v1.leafPatchKeys);
			const dispatch = discoverPlanarWords(s0.scene, sources);
			expect(dispatch.entries.length).toBeGreaterThan(0);

			const dirsByLeaf = new Map<string, Set<string>>();
			let totalUDrawnPower = 0;
			const resMap = drainSteps(
				integratePlanarWordsSteps({
					scene: s0.scene,
					index,
					dispatch,
					sources,
					replicates: 2,
					seed: 77,
					draws: { distantSmooth: 4 },
					onUDeposit: (dep) => {
						const key = `${dep.incomingDirection[0].toFixed(5)},${dep.incomingDirection[1].toFixed(5)},${dep.incomingDirection[2].toFixed(5)}`;
						let set = dirsByLeaf.get(dep.leafId);
						if (!set) {
							set = new Set();
							dirsByLeaf.set(dep.leafId, set);
						}
						set.add(key);
						for (const w of dep.payload.kind === 'spectral-bundle' ? dep.payload.weights : []) {
							totalUDrawnPower += w;
						}
					},
				}),
			);
			// Blocks made elsewhere, from a copy and in any order, add up to the same bits.
			const deposits = (run: (onUDeposit: (deposit: KeptDeposit) => void) => unknown) => {
				const all: KeptDeposit[] = [];
				return { result: run((deposit) => all.push(deposit)), all };
			};
			const draws = { distantSmooth: 4 };
			const own = { scene: s0.scene, index, dispatch, sources, replicates: 2, seed: 77, draws };
			const alone = deposits((onUDeposit) => drainSteps(integratePlanarWordsSteps({ ...own, onUDeposit })));
			const setup = { dispatch, sources, replicates: 2, seed: 77, draws, directions: true };
			const receivers = drainSteps(packPlanarReceiversSteps(v1.mesh, v1.patchBindings, v1.leafPatchKeys));
			const { draw } = openPlanarBlocks(s0.scene, structuredClone(setup), structuredClone(receivers));
			const requests = planarBlockRequests(setup);
			const blocks = requests.map((request) => ({ request, block: null as PlanarBlock | null }));
			for (const entry of blocks.toReversed()) entry.block = structuredClone(await draw(entry.request));
			// Nobody wants them any more: neither the one under way is made to its end, nor any after it.
			const long = openPlanarBlocks(s0.scene, { ...setup, draws: { distantSmooth: 50_000 } }, receivers);
			const unwanted = [long.draw(requests[0]!), long.draw(requests[1]!)];
			await yieldToAll();
			long.end();
			expect(await Promise.all(unwanted)).toEqual([null, null]);
			const shared = deposits((onUDeposit) =>
				drainSteps(foldPlanarBlocksSteps(setup, index.leafIds, blocks.map(({ block }) => block!), onUDeposit)),
			);
			const plain = (result: unknown) =>
				[...(result as typeof resMap)].map(([id, found]) => [
					id,
					{ ...found, elapsedMs: 0, accumulator: found.accumulator.words },
				]);
			expect(alone.all.length).toBeGreaterThan(100);
			expect(shared.all).toEqual(alone.all);
			expect(plain(shared.result)).toEqual(plain(alone.result));
			const sunRes = resMap.get('sun');
			expect(sunRes).toBeDefined();
			expect(totalUDrawnPower).toBeGreaterThan(0);
			// Because `exhibit-glass-block` uses Cauchy dispersion (`b = 0.008`), lit leaves MUST
			// receive multiple distinct incoming directions rather than collapsing all wavelengths onto one!
			const maxDistinctDirs = Math.max(...[...dirsByLeaf.values()].map((s) => s.size));
			expect(maxDistinctDirs).toBeGreaterThan(1);
			// All of it aimed at the block, and each watt is met first by one caster only. Pure colours
			// have a little less than none of another, which counts as light here.
			const { casters, replicateExtensive } = sunRes!;
			const all = replicateExtensive
				.subarray(0, replicateExtensive.length / casters.aimed.get(s0.blockPath)!.length)
				.reduce((sum, light) => sum + light, 0);
			expect(casters.aimed.get(s0.blockPath)![0]! / all).toBeCloseTo(1, 3);
			expect([...casters.met.values()].reduce((sum, [light]) => sum + light!, 0) / all).toBeCloseTo(1, 3);
		} finally {
			s0.dispose();
		}
	});
});

describe('a face that is taken to stop all light', () => {
	type Tile = readonly [Vec3, Vec3, Vec3];
	const up: Vec3 = [0, 1, 0];
	const square = [
		{ normal: [1, 0, 0] as Vec3, d: 0 },
		{ normal: [-1, 0, 0] as Vec3, d: 1 },
		{ normal: [0, 0, 1] as Vec3, d: 0 },
		{ normal: [0, 0, -1] as Vec3, d: 1 },
	];
	const at = (x: number, z: number): Vec3 => [x, 0, z];
	const rect = (x0: number, z0: number, x1: number, z1: number): Tile[] => [
		[at(x0, z0), at(x0, z1), at(x1, z1)],
		[at(x0, z0), at(x1, z1), at(x1, z0)],
	];

	it('has tiles over all of it, whichever way they are turned', () => {
		const [a, b] = rect(0, 0, 1, 1) as [Tile, Tile];
		expect(tilesFill([a, b], up, square)).toBe(true);
		expect(tilesFill([a, [b[0], b[2], b[1]]], up, square)).toBe(true);
		expect(tilesFill([a], up, square)).toBe(false);
		expect(tilesFill([], up, square)).toBe(false);
	});

	it('has no hole, however small, also where an overlap makes up for its area', () => {
		const h = 1e-4;
		const [lo, hi] = [0.5 - h, 0.5 + h];
		// A frame of eight rectangles that share whole edges, around a hole 0.2 mm wide.
		const cuts = [0, lo, hi, 1] as const;
		const frame = [0, 1, 2].flatMap((i) =>
			[0, 1, 2].flatMap((j) =>
				i === 1 && j === 1 ? [] : rect(cuts[i]!, cuts[j]!, cuts[i + 1]!, cuts[j + 1]!),
			),
		);
		expect(tilesFill([...frame, ...rect(lo, lo, hi, hi)], up, square)).toBe(true);
		expect(tilesFill(frame, up, square)).toBe(false);
		expect(tilesFill([...frame, ...rect(0.1, 0.1, 0.1 + 2 * h, 0.1 + 2 * h)], up, square)).toBe(false);
	});

	it('is not one whose tiles meet in the middle of an edge, for that may be a slit', () => {
		expect(tilesFill([...rect(0, 0, 0.5, 1), ...rect(0.5, 0, 1, 0.5), ...rect(0.5, 0.5, 1, 1)], up, square)).toBe(false);
	});

	it('is of a material that is opaque everywhere, and flat', () => {
		const facesOf = (material: object, exact?: object) => {
			const position = Float32Array.from(rect(0, 0, 1, 1).flat(2));
			const world = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
			const occurrence = {
				bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 0, z: 1 } },
				mesh: { data: { position, index: null } },
				record: { world },
				materials: [material],
				...(exact ? { exact } : {}),
			};
			const [found] = buildSceneBlockerIndex({ occurrences: new Map([['face', occurrence]]) } as never);
			return found!.opaqueFaces.length;
		};
		const opaque = { surface: { kind: 'opaque' }, coverage: null };
		expect(facesOf(opaque)).toBe(1);
		expect(facesOf({ ...opaque, coverage: { alphaTest: 0.5 } })).toBe(0);
		expect(facesOf({ surface: { kind: 'sheet' }, coverage: null })).toBe(0);
		expect(facesOf(opaque, {})).toBe(0);
	});
});
