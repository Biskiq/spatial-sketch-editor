/**
 * G4 Stage 2a · Correctness closeout witnesses and discriminating negative controls:
 * P1 Producer identity, P1 Physical units (coloured spectral + non-unit conversion),
 * P1 Receiver resolution & V1 surface-identity correspondence, P1 Energy accounting
 * (branch-integral, closed furnace, shading-normal reciprocity, non-passive negative
 * control), P1 Bounded execution & failure recovery, medium-stack budget exhaustion,
 * and fail-closed global-mixture control.
 */
import { describe, expect, it } from 'vitest';
import {
	BoxGeometry,
	DoubleSide,
	Mesh,
	MeshStandardMaterial,
	PlaneGeometry,
	type BufferGeometry,
	type Material,
} from 'three';
import type { OpticalSolidRecipe } from '@portfolio/project-model/materials';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { OpticalScene } from '$lib/render/optics/scene';
import type { OpticalHit, SurfaceShading } from '$lib/render/optics/types';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { evaluateSurfaceSplit, lobes } from '$lib/render/transport/surface';
import { projection, upsample } from '$lib/render/transport/spectrum';
import { createAcceptedDomain, type DomainLeaf } from '$lib/render/g4/domain';
import { computeOpticalSceneAperture } from '$lib/render/g4/forward-aperture';
import {
	computeConservativeForwardRangeBytes,
	executeForwardRange,
	runGlobalMixtureControl,
	type ForwardRangeMemoryBudget,
} from '$lib/render/g4/forward-executor';
import {
	forwardAdjointCosine,
	initForwardMediumStack,
	scatterForwardOpaqueSpecular,
	type OpaqueProposalMode,
} from '$lib/render/g4/forward-scattering';
import { computeOpaqueDirectionalAlbedo } from '$lib/render/g4/forward-walk-handlers';
import { admitForwardSources } from '$lib/render/g4/forward-source-admission';
import {
	surfaceAddressFromOpticalHit,
	traceForwardRoot,
	type ForwardTransportContext,
} from '$lib/render/g4/forward-transport';
import type { ResolvedReceiverAddress } from '$lib/render/g4/forward-surface-address';
import { createRawMeasureStore } from '$lib/render/g4/measure-store';
import { createOwnershipLedger } from '$lib/render/g4/ownership';
import { createSamplingPlan, type SamplingLaw } from '$lib/render/g4/sampling-plan';
import { createAcceptedSnapshot, acceptedSnapshotKey } from '$lib/render/g4/snapshot';
import { createBasisLayout, type SourceUnits } from '$lib/render/g4/units';
import { fieldUnits, radiometricCoupledUnits, radiometricRgbUnits, rgbPlusPowerBasis } from './g4-fixtures';

const CEILINGS = { cpu: 128 * 1024 * 1024, gpu: 64 * 1024 * 1024 } as const;
const POWER_LAYOUT = rgbPlusPowerBasis();
const SPECTRAL_LAYOUT = createBasisLayout({
	layoutVersion: 1,
	dimension: 4,
	channels: [
		{ id: 'wR', kind: 'signed-dual', signed: true, unit: 'W' },
		{ id: 'wG', kind: 'signed-dual', signed: true, unit: 'W' },
		{ id: 'wB', kind: 'signed-dual', signed: true, unit: 'W' },
		{ id: 'power', kind: 'power', signed: false, unit: 'W' },
	],
});

const opaqueShading = (over: Partial<SurfaceShading> = {}): SurfaceShading => ({
	rho: [0, 0, 0],
	f0: [0, 0, 0],
	roughness: 1,
	metalness: 0,
	emission: [0, 0, 0],
	labels: [],
	...over,
});

const budgetFor = (
	count: number,
	maxBounces = 32,
	leafCount = 2,
	basisDimension = 4,
	ceilings = CEILINGS,
): ForwardRangeMemoryBudget => {
	const est = computeConservativeForwardRangeBytes({ count, maxBounces, leafCount, basisDimension });
	return {
		stagingCpuBytes: est.minStagingCpuBytes,
		retainedCpuBytes: est.minRetainedCpuBytes,
		ceilings,
		headroomBytes: 0,
		sharedHeadroomOwner: 'g4-stage2a-closeout',
	};
};

type Part = {
	geometry: BufferGeometry;
	material: Material | Material[];
	at: readonly [number, number, number];
	uuid: string;
	rotation?: readonly [number, number, number];
};

async function buildV1Scene(parts: readonly Part[]) {
	const roots = parts.map((p) => {
		const mesh = new Mesh(p.geometry, p.material);
		mesh.uuid = p.uuid;
		mesh.position.set(p.at[0], p.at[1], p.at[2]);
		if (p.rotation) mesh.rotation.set(p.rotation[0], p.rotation[1], p.rotation[2]);
		mesh.updateMatrixWorld();
		return mesh;
	});
	const captured = await createOpticalCapture()(
		roots,
		{ project: 'g4-closeout', source: 1, assets: 0, acceptance: 1 },
		null,
	);
	const scene = new OpticalScene();
	const installed = scene.install(captured.update);
	expect(installed.status).toBe('installed');
	return { scene };
}

function buildRig(
	scene: OpticalScene,
	units: SourceUnits,
	sensorSpecs: readonly {
		readonly uuid: string;
		readonly leafId: string;
		readonly areaM2: number;
		readonly coverageStatus?: DomainLeaf['coverageStatus'];
		readonly side?: 'front' | 'back';
		readonly chart?: DomainLeaf['chart'];
	}[],
	planOver: {
		sourceId?: string;
		baseGain?: number;
		samplingLaw?: SamplingLaw;
		spectralSampling?: { kind: 'full-domain-sampling'; minNm: number; maxNm: number; expectedLane: number };
		count?: number;
		proposalKeys?: readonly string[];
	} = {},
) {
	const participants = [...scene.occurrences.entries()].map(([path, occ]) => ({
		path,
		meshRevision: occ.mesh.data.key,
		matrix: [...occ.record.world] as unknown as readonly [
			number, number, number, number,
			number, number, number, number,
			number, number, number, number,
			number, number, number, number,
		],
		parity: 1 as const,
		coverageDigest: 'cov-1',
		descriptorKey: `desc-${path}`,
	}));
	const snapshot = createAcceptedSnapshot({
		identityVersion: 1,
		epoch: { project: 'g4-closeout', source: 1, assets: 0, acceptance: 1 },
		acceptedRevision: { projectId: 'g4-closeout', revisionId: 'rev-1' },
		session: { id: 'sess-1', epoch: 1 },
		pins: [{ key: 'scene-pin', expectedDigest: 'sha256:aaa', actualDigest: 'sha256:aaa' }],
		contentDigests: [{ key: 'world', digest: 'sha256:bbb' }],
		units: fieldUnits(units),
		participants,
		coverage: { revision: 'cov-1', contactRevision: 'con-1', complete: true, errors: [] },
	});
	const snapshotKey = acceptedSnapshotKey(snapshot);
	const sensorMap = new Map<string, string>();
	const leaves: DomainLeaf[] = sensorSpecs.map((s) => {
		const found = [...scene.occurrences.entries()].find(([p]) => p.includes(s.uuid))!;
		sensorMap.set(found[0], s.leafId);
		return {
			leafId: s.leafId,
			domainKey: 'world',
			occurrencePath: found[0],
			meshRevision: found[1].mesh.data.key,
			side: s.side ?? 'front',
			component: 'c0',
			chart: s.chart ?? { kind: 's1-chart', chartId: s.leafId },
			bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
			geometricAreaM2: s.areaM2,
			coveredAreaM2: s.coverageStatus === 'excluded' ? 0 : s.areaM2,
			supportErrorM2: 0,
			coverageStatus: s.coverageStatus ?? 'supported',
		};
	});
	const domain = createAcceptedDomain(snapshot, {
		identityVersion: 1,
		partitionGeneration: 'part-1',
		snapshotKey,
		coverageRevision: 'cov-1',
		contactRevision: 'con-1',
		leaves,
	});
	const plan = createSamplingPlan({
		identityVersion: 1,
		recipeVersion: 1,
		dimensionMapVersion: 1,
		branchMapVersion: 1,
		snapshotKey,
		measurementEpoch: 'meas-1',
		sourceId: planOver.sourceId ?? 'sun',
		units,
		...(planOver.spectralSampling ? { spectralSampling: planOver.spectralSampling } : {}),
		baseGain: planOver.baseGain ?? 1,
		shapeKey: 'shape-1',
		spectrumKey: 'spec-1',
		mediumKey: 'air',
		physicalRecipeKey: 'phys-1',
		samplingRecipeKey: 'samp-1',
		pdfFamily: 'forward-v1',
		proposalEpoch: 'prop-0',
		proposalKeys: planOver.proposalKeys ?? ['p0'],
		proposalOrigin: { kind: 'analytic-fixed' },
		designKind: 'per-source-complete',
		purpose: 'estimation',
		designEpoch: 'design-1',
		replicates: [{ replicateId: 'r0', randomizationId: 'rand-0' }],
		plannedIntervals: [
			{
				replicateId: 'r0',
				sequenceId: 'seq-0',
				firstOrdinal: 0,
				count: planOver.count ?? 1000,
				samplingLaw: planOver.samplingLaw ?? { kind: 'iid', lawKey: 'iid-v1' },
			},
		],
	});
	const resolveSurfaceAddress = (hit: OpticalHit): ResolvedReceiverAddress => {
		const leafId = sensorMap.get(hit.instancePath);
		if (!leafId) return { kind: 'excluded', reason: 'non-sensor-surface' };
		return {
			kind: 'address',
			address: surfaceAddressFromOpticalHit(hit, 'cov-1', {
				chart: { kind: 's1-chart', chartId: leafId, u: 0.5, v: 0.5 },
			}),
			domainKey: 'world',
		};
	};
	return { snapshot, snapshotKey, domain, plan, resolveSurfaceAddress };
}

function lcg(seed: number): () => number {
	let s = seed >>> 0;
	return () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return s / 4294967296;
	};
}

describe('G4 Stage 2a · Producer correctness closeout controls', () => {
	it('P1 Producer identity: refuses mismatched sourceId, storedGain, snapshot, recipes, proposalId and non-iid sampling laws before tracing', async () => {
		const sensorMat = new MeshStandardMaterial({ side: DoubleSide });
		const { scene } = await buildV1Scene([
			{ geometry: new PlaneGeometry(4, 4), material: sensorMat, at: [0, 0, -1], uuid: 's1' },
		]);
		const units = radiometricRgbUnits();
		const rig = buildRig(scene, units, [{ uuid: 's1', leafId: 'leaf-1', areaM2: 16 }], {
			sourceId: 'sun-a',
			baseGain: 2,
		});
		const own = createOwnershipLedger(rig.snapshot, CEILINGS);
		const store = createRawMeasureStore({
			domain: rig.domain,
			ownership: own,
			basisLayout: POWER_LAYOUT,
			plans: [rig.plan],
		});
		const srcRight = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun-a',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [10, 10, 10],
				irradiancePower: 10,
				storedGain: 2,
			},
		]).admitted[0]!;
		const srcWrongId = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun-b',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [10, 10, 10],
				irradiancePower: 10,
				storedGain: 2,
			},
		]).admitted[0]!;
		const srcWrongGain = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun-a',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [10, 10, 10],
				irradiancePower: 10,
				storedGain: 1, // plan baseGain is 2
			},
		]).admitted[0]!;
		const baseCtx: ForwardTransportContext = {
			scene,
			domain: rig.domain,
			plan: rig.plan,
			source: srcRight,
			aperture: computeOpticalSceneAperture(scene),
			shading: new Map([[sensorMat.uuid, opaqueShading()]]),
			coverageRevision: 'cov-1',
			resolveSurfaceAddress: rig.resolveSurfaceAddress,
			spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
		};
		const run = (over: Partial<ForwardTransportContext>, attemptId: string) =>
			executeForwardRange({
				transport: { ...baseCtx, ...over },
				ownership: own,
				store,
				snapshot: rig.snapshot,
				replicateId: 'r0',
				firstOrdinal: 0,
				count: 10,
				attemptId,
				memory: budgetFor(10),
			});

		for (const [over, expectedReason] of [
			[{ source: srcWrongId }, 'source-id-mismatch'],
			[{ source: srcWrongGain }, 'stored-gain-mismatch'],
			[{ expectedPhysicalRecipeKey: 'wrong-phys' }, 'physical-recipe-mismatch'],
			[{ expectedSamplingRecipeKey: 'wrong-samp' }, 'sampling-recipe-mismatch'],
			[{ proposalId: 'unknown-proposal' }, 'unknown-proposal-id'],
		] as const) {
			const res = run(over, `refuse-${expectedReason}`);
			expect(res.status).toBe('producer-refused');
			if (res.status === 'producer-refused') expect(res.reason).toContain(expectedReason);
			expect(res.stats.rootsTraced).toBe(0);
		}

		// Unsupported sampling laws (rqmc-prefix & mixture) refused before tracing
		for (const law of [
			{ kind: 'rqmc-prefix', lawKey: 'sobol-v1', scrambleKind: 'owens' } as const,
			{ kind: 'mixture', lawKey: 'mix-v1', componentKeys: ['a', 'b'] } as const,
		]) {
			const lawRig = buildRig(scene, units, [{ uuid: 's1', leafId: 'leaf-1', areaM2: 16 }], {
				sourceId: 'sun-a',
				baseGain: 2,
				samplingLaw: law,
				count: 16,
			});
			const lawOwn = createOwnershipLedger(lawRig.snapshot, CEILINGS);
			const lawStore = createRawMeasureStore({
				domain: lawRig.domain,
				ownership: lawOwn,
				basisLayout: POWER_LAYOUT,
				plans: [lawRig.plan],
			});
			const res = executeForwardRange({
				transport: { ...baseCtx, domain: lawRig.domain, plan: lawRig.plan },
				ownership: lawOwn,
				store: lawStore,
				snapshot: lawRig.snapshot,
				replicateId: 'r0',
				firstOrdinal: 0,
				count: 16,
				attemptId: `law-${law.kind}`,
				memory: budgetFor(16),
			});
			expect(res.status).toBe('producer-refused');
			if (res.status === 'producer-refused') expect(res.reason).toContain('unsupported-sampling-law');
			expect(res.stats.rootsTraced).toBe(0);
		}
	});

	it('P1 Physical units: refuses RGB luminance power inference, applies non-unit conversion once, and matches analytic coloured spectral integrals', async () => {
		const matchedRecipe: OpticalSolidRecipe = {
			profile: 'optical-solid/v1',
			transmittance: [1, 1, 1],
			distance: 1,
			refraction: { kind: 'constant', ior: 1.0 },
			roughness: 0,
		};
		const matchedPane = createOpticalSolidMaterial(matchedRecipe);
		const sensorMat = new MeshStandardMaterial({ side: DoubleSide });
		const { scene } = await buildV1Scene([
			{ geometry: new BoxGeometry(4, 4, 0.2), material: matchedPane, at: [0, 0, 0.5], uuid: 'pane-unit' },
			{ geometry: new PlaneGeometry(4, 4), material: sensorMat, at: [0, 0, -1], uuid: 's-unit' },
		]);

		// 1. rgb-control without independent source power MUST refuse powerBasis
		const baseRgb = radiometricRgbUnits();
		if (baseRgb.kind !== 'radiometric') throw new Error('expected radiometric');
		const rgbUnits: SourceUnits = {
			...baseRgb,
			spectrumScale: 0.5,
			powerConversion: 2.5,
		};
		const rgbRig = buildRig(scene, rgbUnits, [{ uuid: 's-unit', leafId: 'leaf-u', areaM2: 16 }]);
		const ownRgb = createOwnershipLedger(rgbRig.snapshot, CEILINGS);
		const storeRgb = createRawMeasureStore({
			domain: rgbRig.domain,
			ownership: ownRgb,
			basisLayout: POWER_LAYOUT,
			plans: [rgbRig.plan],
		});
		const srcNoPower = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [100, 0, 0],
			},
		]).admitted[0]!;
		const refusedNoPower = executeForwardRange({
			transport: {
				scene,
				domain: rgbRig.domain,
				plan: rgbRig.plan,
				source: srcNoPower,
				aperture: computeOpticalSceneAperture(scene),
				shading: new Map([[sensorMat.uuid, opaqueShading()]]),
				coverageRevision: 'cov-1',
				resolveSurfaceAddress: rgbRig.resolveSurfaceAddress,
				spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
			},
			ownership: ownRgb,
			store: storeRgb,
			snapshot: rgbRig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 50,
			attemptId: 'no-power',
			memory: budgetFor(50),
		});
		expect(refusedNoPower.status).toBe('producer-refused');
		if (refusedNoPower.status === 'producer-refused') {
			expect(refusedNoPower.reason).toContain('missing-independent-source-power');
		}

		// 2. Coloured rgb-control with explicit irradiancePower=40 and spectrumScale=0.5, powerConversion=2.5 => 50 W/m²
		const srcColouredRgb = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [100, 0, 0], // luminance would be 21.26 — must NOT be used!
				irradiancePower: 40,
			},
		]).admitted[0]!;
		const execRgb = executeForwardRange({
			transport: {
				scene,
				domain: rgbRig.domain,
				plan: rgbRig.plan,
				source: srcColouredRgb,
				aperture: computeOpticalSceneAperture(scene),
				shading: new Map([[sensorMat.uuid, opaqueShading()]]),
				coverageRevision: 'cov-1',
				resolveSurfaceAddress: rgbRig.resolveSurfaceAddress,
				spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
			},
			ownership: ownRgb,
			store: storeRgb,
			snapshot: rgbRig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 1000,
			attemptId: 'coloured-rgb',
			memory: budgetFor(1000),
		});
		expect(execRgb.status).toBe('committed');
		const readRgb = storeRgb.readRawMeasure({
			functional: { kind: 'power' },
			support: { kind: 'leaf', leafId: 'leaf-u' },
			sourceFilter: null,
			gains: { sun: 1 },
		});
		expect(readRgb.status).toBe('measured');
		if (readRgb.status === 'measured') {
			// Exact expected irradiance = 40 * 0.5 * 2.5 = 50 W/m²
			expect(Math.abs(readRgb.combinedDensity[0]! - 50) / 50).toBeLessThan(0.05);
		}

		// 3. Calibrated full-domain spectral transport on pure RED [100,0,0] and pure BLUE [0,0,100]
		// with non-unit spectrumScale=0.0025 and powerConversion=2.4
		const spectrumScale = 0.0025;
		const powerConversion = 2.4;
		const baseSpec = radiometricCoupledUnits();
		if (baseSpec.kind !== 'radiometric') throw new Error('expected radiometric');
		const specUnits: SourceUnits = {
			...baseSpec,
			spectrumScale,
			powerConversion,
		};
		for (const [label, rgb] of [
			['red', [100, 0, 0] as const],
			['blue', [0, 0, 100] as const],
		] as const) {
			// Independent 2000-bin midpoint quadrature of ∫_{380}^{780} upsample(rgb, λ) dλ * spectrumScale * powerConversion
			let analyticIrradiance = 0;
			const M = 2000;
			const dLam = 400 / M;
			for (let i = 0; i < M; i += 1) {
				analyticIrradiance += upsample(rgb, 380 + (i + 0.5) * dLam) * dLam;
			}
			analyticIrradiance *= spectrumScale * powerConversion;

			const specRig = buildRig(scene, specUnits, [{ uuid: 's-unit', leafId: 'leaf-u', areaM2: 16 }], {
				sourceId: `sun-${label}`,
				spectralSampling: { kind: 'full-domain-sampling', minNm: 380, maxNm: 780, expectedLane: 0 },
				count: 4000,
			});
			const ownSpec = createOwnershipLedger(specRig.snapshot, CEILINGS);
			const storeSpec = createRawMeasureStore({
				domain: specRig.domain,
				ownership: ownSpec,
				basisLayout: SPECTRAL_LAYOUT,
				plans: [specRig.plan],
				spectralDualMap: (nm) => projection(nm),
			});
			const srcSpec = admitForwardSources([
				{
					kind: 'distant',
					sourceId: `sun-${label}`,
					cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
					irradiance: [rgb[0], rgb[1], rgb[2]],
				},
			]).admitted[0]!;
			const execSpec = executeForwardRange({
				transport: {
					scene,
					domain: specRig.domain,
					plan: specRig.plan,
					source: srcSpec,
					aperture: computeOpticalSceneAperture(scene),
					shading: new Map([[sensorMat.uuid, opaqueShading()]]),
					coverageRevision: 'cov-1',
					resolveSurfaceAddress: specRig.resolveSurfaceAddress,
					spectral: {
						mode: 'full-domain-sampling',
						spectralBasisId: 'cie-1931-2deg-smooth-v1',
						measureTag: 'radiometric-extensive',
					},
				},
				ownership: ownSpec,
				store: storeSpec,
				snapshot: specRig.snapshot,
				replicateId: 'r0',
				firstOrdinal: 0,
				count: 4000,
				attemptId: `spec-${label}`,
				memory: budgetFor(4000),
			});
			expect(execSpec.status).toBe('committed');
			const readSpec = storeSpec.readRawMeasure({
				functional: { kind: 'power' },
				support: { kind: 'leaf', leafId: 'leaf-u' },
				sourceFilter: null,
				gains: { [`sun-${label}`]: 1 },
			});
			expect(readSpec.status).toBe('measured');
			if (readSpec.status === 'measured') {
				expect(
					Math.abs(readSpec.combinedDensity[0]! - analyticIrradiance) / analyticIrradiance,
				).toBeLessThan(0.05);
			}
		}
	}, 20_000);

	it('P1 Receiver resolution: verifies V1 multi-group/triangle identity, distinguishes intentional exclusion from invalid/stale/uncertain support (never sampled-zero)', async () => {
		// Multi-group geometry (2 triangles in PlaneGeometry: group 0 = tri 0, group 1 = tri 1)
		const multiGeom = new PlaneGeometry(4, 4);
		multiGeom.clearGroups();
		multiGeom.addGroup(0, 3, 0);
		multiGeom.addGroup(3, 3, 1);
		const matA = new MeshStandardMaterial({ side: DoubleSide });
		const matB = new MeshStandardMaterial({ side: DoubleSide });
		const matchedRecipe: OpticalSolidRecipe = {
			profile: 'optical-solid/v1',
			transmittance: [1, 1, 1],
			distance: 1,
			refraction: { kind: 'constant', ior: 1.0 },
			roughness: 0,
		};
		const matchedPane = createOpticalSolidMaterial(matchedRecipe);
		const { scene } = await buildV1Scene([
			{ geometry: new BoxGeometry(16, 6, 0.2), material: matchedPane, at: [2, 0, 0.5], uuid: 'pane-tri' },
			{ geometry: multiGeom, material: [matA, matA], at: [0, 0, -1], uuid: 'multi-plane' },
			{ geometry: new PlaneGeometry(2, 2), material: matB, at: [5, 0, -1], uuid: 'excluded-plane' },
		]);
		const units = radiometricRgbUnits();
		const rig = buildRig(scene, units, [
			{
				uuid: 'multi-plane',
				leafId: 'leaf-tri-0',
				areaM2: 8,
				chart: { kind: 'triangle-barycentric', activeRange: 0, group: 0, triangle: 0 },
			},
			{
				uuid: 'multi-plane',
				leafId: 'leaf-tri-1',
				areaM2: 8,
				chart: { kind: 'triangle-barycentric', activeRange: 1, group: 1, triangle: 1 },
			},
			{
				uuid: 'excluded-plane',
				leafId: 'leaf-excl',
				areaM2: 4,
				coverageStatus: 'excluded',
			},
		]);
		const src = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [50, 50, 50],
				irradiancePower: 50,
			},
		]).admitted[0]!;
		const seenGroups = new Set<number>();
		const seenTriangles = new Set<number>();
		const resolveTri = (hit: OpticalHit): ResolvedReceiverAddress => {
			if (hit.instancePath.includes('excluded-plane')) {
				return { kind: 'excluded', reason: 'explicitly-excluded-surface' };
			}
			const addr = surfaceAddressFromOpticalHit(hit, 'cov-1');
			seenGroups.add(addr.group);
			seenTriangles.add(addr.triangle);
			return { kind: 'address', address: addr, domainKey: 'world' };
		};
		const own = createOwnershipLedger(rig.snapshot, CEILINGS);
		const store = createRawMeasureStore({
			domain: rig.domain,
			ownership: own,
			basisLayout: POWER_LAYOUT,
			plans: [rig.plan],
		});
		const shading = new Map([
			[matA.uuid, opaqueShading()],
			[matB.uuid, opaqueShading()],
		]);
		const okExec = executeForwardRange({
			transport: {
				scene,
				domain: rig.domain,
				plan: rig.plan,
				source: src,
				aperture: computeOpticalSceneAperture(scene),
				shading,
				coverageRevision: 'cov-1',
				resolveSurfaceAddress: resolveTri,
				spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
			},
			ownership: own,
			store,
			snapshot: rig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 200,
			attemptId: 'v1-tri-correspondence',
			memory: budgetFor(200, 32, 3),
		});
		expect(okExec.status).toBe('committed');
		expect(seenGroups.has(0)).toBe(true);
		expect(seenGroups.has(1)).toBe(true);
		expect(seenTriangles.has(0)).toBe(true);
		expect(seenTriangles.has(1)).toBe(true);

		// Stale partition generation, invalid address, ambiguous domain, uncertain leaf, and wrong side
		// MUST terminate unresolved with omittedMassBound > 0 and be REFUSED (never committed as sampled-zero!)
		const unresolvedCases: readonly {
			readonly name: string;
			readonly resolver: (hit: OpticalHit) => ResolvedReceiverAddress;
			readonly expectedPartitionGeneration?: string;
			readonly leafOver?: Partial<{ coverageStatus: DomainLeaf['coverageStatus']; side: 'front' | 'back' }>;
		}[] = [
			{
				name: 'stale-partition',
				resolver: resolveTri,
				expectedPartitionGeneration: 'stale-part-999',
			},
			{
				name: 'invalid-address',
				resolver: () => ({ kind: 'unresolved', reason: 'corrupt-uv' }),
			},
			{
				name: 'ambiguous-domain',
				resolver: () => ({ kind: 'unresolved', reason: 'ambiguous-domain' }),
			},
			{
				name: 'uncertain-leaf',
				resolver: resolveTri,
				leafOver: { coverageStatus: 'uncertain' },
			},
			{
				name: 'coverage-revision-mismatch',
				resolver: (hit) => ({
					kind: 'address',
					address: surfaceAddressFromOpticalHit(hit, 'stale-cov-999'),
					domainKey: 'world',
				}),
			},
		];

		for (const c of unresolvedCases) {
			const cRig = buildRig(scene, units, [
				{
					uuid: 'multi-plane',
					leafId: 'leaf-tri-0',
					areaM2: 8,
					chart: { kind: 'triangle-barycentric', activeRange: 0, group: 0, triangle: 0 },
					...c.leafOver,
				},
				{
					uuid: 'multi-plane',
					leafId: 'leaf-tri-1',
					areaM2: 8,
					chart: { kind: 'triangle-barycentric', activeRange: 1, group: 1, triangle: 1 },
					...c.leafOver,
				},
			]);
			const cOwn = createOwnershipLedger(cRig.snapshot, CEILINGS);
			const cStore = createRawMeasureStore({
				domain: cRig.domain,
				ownership: cOwn,
				basisLayout: POWER_LAYOUT,
				plans: [cRig.plan],
			});
			const res = executeForwardRange({
				transport: {
					scene,
					domain: cRig.domain,
					plan: cRig.plan,
					source: src,
					aperture: computeOpticalSceneAperture(scene),
					shading,
					coverageRevision: 'cov-1',
					...(c.expectedPartitionGeneration
						? { expectedPartitionGeneration: c.expectedPartitionGeneration }
						: {}),
					resolveSurfaceAddress: c.resolver,
					spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
				},
				ownership: cOwn,
				store: cStore,
				snapshot: cRig.snapshot,
				replicateId: 'r0',
				firstOrdinal: 0,
				count: 100,
				attemptId: `unres-${c.name}`,
				memory: budgetFor(100),
			});
			expect(res.status, c.name).toBe('commit-refused');
			expect(res.stats.unresolvedRoots, c.name).toBeGreaterThan(0);
			expect(res.stats.exclusiveBreakdown.omittedMassBound, c.name).toBeGreaterThan(0);
			// Crucially, the store must NOT report completed sampled-zero ('measured')!
			const readAfter = cStore.readRawMeasure({
				functional: { kind: 'power' },
				support: { kind: 'leaf', leafId: 'leaf-tri-0' },
				sourceFilter: null,
				gains: { sun: 1 },
			});
			expect(['pending', 'unavailable'], c.name).toContain(readAfter.status);
		}
	});

	it('P1 Energy accounting: branch-integral matches deterministic lobe albedo, closed furnace conserves 100%, shading-normal reciprocity holds, and non-passive negative control fails explicitly', async () => {
		// 1. Independent 2D quadrature vs computeOpaqueDirectionalAlbedo & scatterForwardOpaqueSpecular (all 3 modes)
		const glossy = opaqueShading({
			rho: [0.35, 0.25, 0.2],
			f0: [0.15, 0.15, 0.15],
			roughness: 0.25,
			metalness: 0.3,
		});
		const wo: readonly [number, number, number] = [0.6, 0, 0.8];
		const ng: readonly [number, number, number] = [0, 0, 1];
		const albedo = computeOpaqueDirectionalAlbedo(glossy, wo, null);
		expect(albedo.passive).toBe(true);
		expect(albedo.passivityExcess).toBe(0);

		// Independent fine 2D midpoint quadrature of evaluateSurfaceSplit
		const lobe = lobes(glossy, wo, false);
		let refDiff = 0;
		let refSpec = 0;
		const nt = 64;
		const np = 64;
		for (let i = 0; i < nt; i += 1) {
			const cosT = (i + 0.5) / nt;
			const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
			for (let j = 0; j < np; j += 1) {
				const phi = ((j + 0.5) * 2 * Math.PI) / np;
				const wi: readonly [number, number, number] = [sinT * Math.cos(phi), sinT * Math.sin(phi), cosT];
				const sp = evaluateSurfaceSplit(lobe, wo, wi);
				const dw = (1 / nt) * ((2 * Math.PI) / np) * cosT;
				refDiff += (0.2126 * sp.diffuse[0] + 0.7152 * sp.diffuse[1] + 0.0722 * sp.diffuse[2]) * dw;
				refSpec += (0.2126 * sp.specular[0] + 0.7152 * sp.specular[1] + 0.0722 * sp.specular[2]) * dw;
			}
		}
		expect(Math.abs(albedo.diffuseAlbedo - refDiff)).toBeLessThan(0.01);
		expect(Math.abs(albedo.specularAlbedo - refSpec)).toBeLessThan(0.01);

		const syntheticHit = {
			normal: ng,
			shading: { normal: ng },
		} as unknown as OpticalHit;
		const rayIn: readonly [number, number, number] = [-wo[0], -wo[1], -wo[2]];
		const modes: readonly OpaqueProposalMode[] = ['label-after-direction', 'full-mixture', 's-only-proposal'];
		for (const mode of modes) {
			const rand = lcg(9001);
			let sumW = 0;
			const N = 8000;
			for (let i = 0; i < N; i += 1) {
				const s = scatterForwardOpaqueSpecular(
					syntheticHit,
					glossy,
					rayIn,
					null,
					rand(),
					rand(),
					rand(),
					rand(),
					mode,
				);
				if (s.outcome === 'continue-specular') {
					sumW += 0.2126 * s.weight[0] + 0.7152 * s.weight[1] + 0.0722 * s.weight[2];
				}
			}
			const meanSpec = sumW / N;
			expect(Math.abs(meanSpec - refSpec) / refSpec, mode).toBeLessThan(0.04);
		}

		// 2. Actual shading-normal reciprocity on tilted shading normal (25° from ng)
		const tilt = (25 * Math.PI) / 180;
		const nsTilted: readonly [number, number, number] = [Math.sin(tilt), 0, Math.cos(tilt)];
		const txTilted: readonly [number, number, number] = [Math.cos(tilt), 0, -Math.sin(tilt)];
		const bxTilted: readonly [number, number, number] = [0, 1, 0];
		const metal = opaqueShading({ rho: [0, 0, 0], f0: [0.8, 0.8, 0.8], roughness: 0.3, metalness: 1 });
		const woWorld: readonly [number, number, number] = [0.2, 0.3, Math.sqrt(1 - 0.04 - 0.09)];
		const wiWorld: readonly [number, number, number] = [-0.1, 0.2, Math.sqrt(1 - 0.01 - 0.04)];
		const toTilted = (v: readonly [number, number, number]): readonly [number, number, number] => [
			v[0] * txTilted[0] + v[1] * txTilted[1] + v[2] * txTilted[2],
			v[0] * bxTilted[0] + v[1] * bxTilted[1] + v[2] * bxTilted[2],
			v[0] * nsTilted[0] + v[1] * nsTilted[1] + v[2] * nsTilted[2],
		];
		const woL = toTilted(woWorld);
		const wiL = toTilted(wiWorld);
		const fFwd = evaluateSurfaceSplit(lobes(metal, woL, false), woL, wiL).specular[0];
		const fRev = evaluateSurfaceSplit(lobes(metal, wiL, false), wiL, woL).specular[0];
		const adjCos = forwardAdjointCosine(woWorld, wiWorld, nsTilted, ng)!;
		const ngDotWi = Math.abs(wiWorld[2]);
		const ngDotWo = Math.abs(woWorld[2]);
		const nsDotWo = Math.abs(woL[2]);
		// Exact Veach reciprocity: f_fwd * adjCos * |ng·wo| === f_rev * |ns·wo| * |ng·wi|
		expect(fFwd * adjCos * ngDotWo).toBeCloseTo(fRev * nsDotWo * ngDotWi, 10);
		// Grazing shading-leak rejection (ns·wi > 0 while ng·wi < 0)
		const leakHit = { normal: ng, shading: { normal: nsTilted } } as unknown as OpticalHit;
		let leakRejections = 0;
		const leakRand = lcg(42);
		for (let i = 0; i < 200; i += 1) {
			const s = scatterForwardOpaqueSpecular(
				leakHit,
				opaqueShading({ rho: [0, 0, 0], f0: [0.8, 0.8, 0.8], roughness: 0.9, metalness: 1 }),
				[-0.95, 0, -Math.sqrt(1 - 0.95 * 0.95)], // grazing incoming ray
				null,
				leakRand(),
				leakRand(),
				leakRand(),
				leakRand(),
				's-only-proposal',
			);
			if (s.outcome === 'stop-diffuse-or-absorbed' && s.reason === 'shading-leak') {
				leakRejections += 1;
			}
		}
		expect(leakRejections).toBeGreaterThan(0);

		// 3. Closed white Lambertian furnace (rho = [1, 1, 1], interior point source)
		const wallMat = new MeshStandardMaterial({ side: DoubleSide });
		const { scene: furnaceScene } = await buildV1Scene([
			{ geometry: new BoxGeometry(4, 4, 4), material: wallMat, at: [0, 0, 0], uuid: 'furnace-box' },
		]);
		const furnaceRig = buildRig(furnaceScene, radiometricRgbUnits(), [
			{ uuid: 'furnace-box', leafId: 'leaf-furnace', areaM2: 96, side: 'back' },
		]);
		const ptSrc = admitForwardSources([
			{
				kind: 'point',
				sourceId: 'sun',
				light: { kind: 'point', key: 'pt', position: [0, 0, 0], intensity: [10, 10, 10] },
				intensityPower: 10,
			},
		]).admitted[0]!;
		const fOwn = createOwnershipLedger(furnaceRig.snapshot, CEILINGS);
		const fStore = createRawMeasureStore({
			domain: furnaceRig.domain,
			ownership: fOwn,
			basisLayout: POWER_LAYOUT,
			plans: [furnaceRig.plan],
		});
		const fExec = executeForwardRange({
			transport: {
				scene: furnaceScene,
				domain: furnaceRig.domain,
				plan: furnaceRig.plan,
				source: ptSrc,
				aperture: computeOpticalSceneAperture(furnaceScene),
				shading: new Map([[wallMat.uuid, opaqueShading({ rho: [1, 1, 1], f0: [0, 0, 0] })]]),
				coverageRevision: 'cov-1',
				resolveSurfaceAddress: furnaceRig.resolveSurfaceAddress,
				spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
			},
			ownership: fOwn,
			store: fStore,
			snapshot: furnaceRig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 500,
			attemptId: 'white-furnace',
			memory: budgetFor(500),
		});
		expect(fExec.status).toBe('committed');
		expect(fExec.stats.exclusiveBreakdown.absorbedPower).toBe(0);
		expect(fExec.stats.exclusiveBreakdown.escapedPower).toBe(0);
		expect(fExec.stats.exclusiveBreakdown.diffuseTerminatedPower).toBeCloseTo(
			fExec.stats.exclusiveLedger.launchPower,
			6,
		);
		expect(fExec.stats.nonPassiveEvents).toBe(0);

		// 4. Non-passive negative control (R_D + R_S > 1): MUST be explicitly flagged!
		const nonPassiveMat = opaqueShading({
			rho: [0.85, 0.85, 0.85],
			f0: [0.6, 0.6, 0.6],
			roughness: 0.2,
			metalness: 0.6,
		});
		const npAlbedo = computeOpaqueDirectionalAlbedo(nonPassiveMat, [0, 0, 1], null);
		expect(npAlbedo.passive).toBe(false);
		expect(npAlbedo.passivityExcess).toBeGreaterThan(0.1);

		const npExec = executeForwardRange({
			transport: {
				scene: furnaceScene,
				domain: furnaceRig.domain,
				plan: furnaceRig.plan,
				source: ptSrc,
				aperture: computeOpticalSceneAperture(furnaceScene),
				shading: new Map([[wallMat.uuid, nonPassiveMat]]),
				coverageRevision: 'cov-1',
				resolveSurfaceAddress: furnaceRig.resolveSurfaceAddress,
				spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
			},
			ownership: fOwn,
			store: fStore,
			snapshot: furnaceRig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 500,
			count: 50,
			attemptId: 'non-passive-control',
			memory: budgetFor(50),
		});
		expect(npExec.stats.nonPassiveEvents).toBeGreaterThan(0);
		expect(npExec.stats.exclusiveBreakdown.passivityExcess).toBeGreaterThan(0);
		expect(npExec.labels).toContain('non-passive-surface');
	});

	it('P1 Bounded execution & additional controls: underdeclared memory, V1 triangle budget, exception reservation retirement, medium-stack exhaustion and fail-closed global mixture', async () => {
		const glassRecipe: OpticalSolidRecipe = {
			profile: 'optical-solid/v1',
			transmittance: [1, 1, 1],
			distance: 1,
			refraction: { kind: 'constant', ior: 1.5 },
			roughness: 0,
		};
		const glassMat = createOpticalSolidMaterial(glassRecipe);
		const sensorMat = new MeshStandardMaterial({ side: DoubleSide });
		const { scene } = await buildV1Scene([
			{ geometry: new BoxGeometry(4, 4, 2), material: glassMat, at: [0, 0, 0], uuid: 'slab-b' },
			{ geometry: new PlaneGeometry(4, 4), material: sensorMat, at: [0, 0, -2], uuid: 'sensor-b' },
		]);
		const rig = buildRig(scene, radiometricRgbUnits(), [
			{ uuid: 'sensor-b', leafId: 'leaf-b', areaM2: 16 },
		]);
		const src = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [100, 100, 100],
				irradiancePower: 100,
			},
		]).admitted[0]!;
		const own = createOwnershipLedger(rig.snapshot, CEILINGS);
		const store = createRawMeasureStore({
			domain: rig.domain,
			ownership: own,
			basisLayout: POWER_LAYOUT,
			plans: [rig.plan],
		});
		const baseCtx: ForwardTransportContext = {
			scene,
			domain: rig.domain,
			plan: rig.plan,
			source: src,
			aperture: computeOpticalSceneAperture(scene),
			shading: new Map([[sensorMat.uuid, opaqueShading()]]),
			coverageRevision: 'cov-1',
			resolveSurfaceAddress: rig.resolveSurfaceAddress,
			spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
		};

		// 1. Underdeclared memory budget refused BEFORE tracing
		const under = executeForwardRange({
			transport: baseCtx,
			ownership: own,
			store,
			snapshot: rig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 500,
			attemptId: 'underdeclared',
			memory: {
				stagingCpuBytes: 1024, // far below conservative bound
				retainedCpuBytes: 1024,
				ceilings: CEILINGS,
				headroomBytes: 0,
				sharedHeadroomOwner: 'g4-stage2a-closeout',
			},
		});
		expect(under.status).toBe('reservation-refused');
		if (under.status === 'reservation-refused') expect(under.reason).toContain('underdeclared-memory-budget');
		expect(under.stats.rootsTraced).toBe(0);
		expect(own.getStatus().activeReservationCount).toBe(0);

		// 2. Tight V1 triangle budget enforced inside queryOpticalScene -> truncated & provisional
		let truncatedCount = 0;
		let totalOmitted = 0;
		for (let ord = 0; ord < 40; ord += 1) {
			const tightRoot = traceForwardRoot(
				{ ...baseCtx, limits: { maxTrianglesPerRoot: 1, allowBoundedTruncation: true } },
				'r0',
				ord,
			);
			if (tightRoot.stats.truncated) {
				truncatedCount += 1;
				expect(tightRoot.closedRoot?.quality).toBe('provisional-truncated');
				totalOmitted += tightRoot.exclusiveBreakdown.omittedMassBound;
			}
		}
		expect(truncatedCount).toBeGreaterThan(0);
		expect(totalOmitted).toBeGreaterThan(0);

		// 3. Exception thrown mid-batch STILL retires ownership reservation via finally!
		expect(() =>
			executeForwardRange({
				transport: baseCtx,
				ownership: own,
				store,
				snapshot: rig.snapshot,
				replicateId: 'r0',
				firstOrdinal: 0,
				count: 100,
				attemptId: 'throw-mid-batch',
				memory: budgetFor(100),
				shouldCancel: (i) => {
					if (i === 3) throw new Error('injected-mid-batch-fault');
					return false;
				},
			}),
		).toThrow('injected-mid-batch-fault');
		expect(own.getStatus().activeReservationCount).toBe(0);

		// 4. Medium-stack discovery exhausting maxProbeSteps without reaching clear MUST refuse
		const stackFail = initForwardMediumStack(scene, [0, 0, 0], { maxProbeSteps: 1 });
		expect(stackFail.ok).toBe(false);
		if (!stackFail.ok) expect(stackFail.reason).toBe('medium-stack-probe-budget-exhausted');

		// 5. Global-mixture control fails closed when a root is unresolved (never counts as a miss)
		const badMix = runGlobalMixtureControl(
			[
				{
					sourceId: 'sun',
					selectionProbability: 1,
					transport: { ...baseCtx, shading: new Map() }, // unshaded sensor => unresolved roots!
					replicateId: 'r0',
					firstOrdinal: 0,
				},
			],
			50,
		);
		expect(badMix.ok).toBe(false);
		if (!badMix.ok) {
			expect(badMix.reason).toContain('refused-root-in-mixture');
			expect(badMix.refusedRoots).toBeGreaterThan(0);
		}
	});
});
