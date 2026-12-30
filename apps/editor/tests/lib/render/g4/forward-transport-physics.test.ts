/**
 * G4 Stage 2a · Physical forward transport witnesses on real V1 OpticalScene
 * geometry, retained RawMeasureStore and OwnershipLedger (A3, A4, A9, A10, C11, I1).
 */
import { describe, expect, it } from 'vitest';
import {
	BoxGeometry,
	CylinderGeometry,
	DoubleSide,
	FrontSide,
	Mesh,
	MeshStandardMaterial,
	PlaneGeometry,
	type BufferGeometry,
	type Material,
} from 'three';
import type { OpticalSolidRecipe } from '@portfolio/project-model/materials';
import type { FogVolume } from '@portfolio/project-model/units';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { OpticalScene } from '$lib/render/optics/scene';
import type { OpticalHit, SurfaceShading } from '$lib/render/optics/types';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
import { createAcceptedDomain, type DomainLeaf } from '$lib/render/g4/domain';
import { computeOpticalSceneAperture } from '$lib/render/g4/forward-aperture';
import {
	computeConservativeForwardRangeBytes,
	computeForwardRangeMemoryBoundsForStore,
	executeForwardRange,
	executeForwardRangeCooperative,
	runGlobalMixtureControl,
	type ForwardRangeMemoryBudget,
} from '$lib/render/g4/forward-executor';
import { forwardAdjointCosine, type OpaqueProposalMode } from '$lib/render/g4/forward-scattering';
import {
	admitForwardSources,
	type AdmittedForwardSource,
	type ForwardSourceCandidate,
} from '$lib/render/g4/forward-source-admission';
import {
	admitForwardSurfaceResolver,
	type ForwardSurfaceResolver,
} from '$lib/render/g4/forward-receiver-resolver';
import {
	deriveForwardProducerRecipe,
	traceForwardRoot,
	type ForwardProducerRecipe,
	type ForwardSpectralConfig,
	type ForwardTransportContext,
	type ForwardTransportLimits,
} from '$lib/render/g4/forward-transport';
import { rootNodeLimit, wavelengthsShareRoom } from '$lib/render/g4/forward-surface-address';
import { nextForwardBranch } from '$lib/render/g4/forward-walk-handlers';
import { createRawMeasureStore } from '$lib/render/g4/measure-store';
import { createOwnershipLedger } from '$lib/render/g4/ownership';
import { createSamplingPlan, type SamplingPlanSpec } from '$lib/render/g4/sampling-plan';
import { createAcceptedSnapshot, acceptedSnapshotKey } from '$lib/render/g4/snapshot';
import { createBasisLayout } from '$lib/render/g4/units';
import { fieldUnits, radiometricCoupledUnits, radiometricRgbUnits, rgbPlusPowerBasis } from './g4-fixtures';
import { projection } from '$lib/render/transport/spectrum';
import {
	gatherAtPoint,
	gatherCell,
	gatherSheetsSteps,
	gatherStream,
	isGatheredSource,
	newGatherWork,
} from '$lib/render/g4/receiver-gather';
import {
	gatherReflected,
	litPointsSteps,
	reflectedSourcesOf,
} from '$lib/render/g4/reflected-gather';
import { SpectralLanes, projectSpectralBundle } from '$lib/render/g4/wavelength-lanes';

const CEILINGS = { cpu: 512 * 1024 * 1024, gpu: 64 * 1024 * 1024 } as const;
const budgetFor = (
	count: number,
	maxBounces = 32,
	leafCount = 2,
	basisDimension = 4,
	priorTotalStoreRoots = 0,
): ForwardRangeMemoryBudget => {
	const est = computeConservativeForwardRangeBytes({
		count,
		maxBounces,
		leafCount,
		basisDimension,
		priorReplicateRoots: priorTotalStoreRoots,
		priorTotalStoreRoots,
	});
	return {
		stagingCpuBytes: est.minStagingCpuBytes,
		retainedCpuBytes: est.minRetainedCpuBytes,
		ceilings: CEILINGS,
		headroomBytes: 0,
		sharedHeadroomOwner: 'g4-stage2a-test',
	};
};
const budgetForStore = (
	store: ReturnType<typeof createRawMeasureStore>,
	transport: ForwardTransportContext,
	replicateId: string,
	count: number,
): ForwardRangeMemoryBudget => {
	const est = computeForwardRangeMemoryBoundsForStore({
		store,
		transport,
		replicateId,
		count,
	});
	return {
		stagingCpuBytes: est.minStagingCpuBytes,
		retainedCpuBytes: est.minRetainedCpuBytes,
		ceilings: CEILINGS,
		headroomBytes: 0,
		sharedHeadroomOwner: 'g4-stage2a-test',
	};
};
const MEMORY_BUDGET: ForwardRangeMemoryBudget = budgetFor(2000, 32, 2, 4, 2000);

function stableMaterial<T extends Material>(material: T, id: string): T {
	Object.defineProperty(material, 'uuid', { value: id, writable: true, configurable: true });
	return material;
}

const glassRecipe = (over: Partial<OpticalSolidRecipe> = {}): OpticalSolidRecipe => ({
	profile: 'optical-solid/v1',
	transmittance: [1, 1, 1],
	distance: 1,
	refraction: { kind: 'constant', ior: 1.5 },
	roughness: 0,
	...over,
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

type Part = {
	geometry: BufferGeometry;
	material: Material;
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
		{ project: 'g4-stage2a', source: 1, assets: 0, acceptance: 1 },
		null,
	);
	const scene = new OpticalScene();
	const installed = scene.install(captured.update);
	expect(installed.status).toBe('installed');
	return { scene, installed, roots };
}

function buildDomainForSensors(
	scene: OpticalScene,
	sensors: readonly { readonly occurrencePath: string; readonly leafId: string; readonly areaM2: number }[],
	sourceUnits = radiometricRgbUnits(),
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
		epoch: { project: 'g4-stage2a', source: 1, assets: 0, acceptance: 1 },
		acceptedRevision: { projectId: 'g4-stage2a', revisionId: 'rev-1' },
		session: { id: 'sess-1', epoch: 1 },
		pins: [{ key: 'scene-pin', expectedDigest: 'sha256:aaa', actualDigest: 'sha256:aaa' }],
		contentDigests: [{ key: 'world', digest: 'sha256:bbb' }],
		units: fieldUnits(sourceUnits),
		participants,
		coverage: {
			revision: 'cov-1',
			contactRevision: 'con-1',
			complete: true,
			errors: [],
		},
	});
	const snapshotKey = acceptedSnapshotKey(snapshot);
	const sensorMap = new Map<string, string>();
	const leaves: DomainLeaf[] = sensors.map((s) => {
		const found = [...scene.occurrences.entries()].find(
			([p]) => p === s.occurrencePath || p === JSON.stringify(['mesh', s.occurrencePath]),
		);
		if (!found) {
			throw new Error(
				`Missing sensor occurrence ${s.occurrencePath} (have: ${[...scene.occurrences.keys()].join(', ')})`,
			);
		}
		const [actualPath, occ] = found;
		sensorMap.set(actualPath, s.leafId);
		return {
			leafId: s.leafId,
			domainKey: 'world',
			occurrencePath: actualPath,
			meshRevision: occ.mesh.data.key,
			side: 'front',
			component: 'c0',
			chart: { kind: 's1-chart', chartId: s.leafId },
			bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
			geometricAreaM2: s.areaM2,
			coveredAreaM2: s.areaM2,
			supportErrorM2: 0,
			coverageStatus: 'supported',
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
	const resolveSurfaceAddress = admitForwardSurfaceResolver({
		coverageRevision: 'cov-1',
		default: { kind: 'excluded', reason: 'non-sensor-surface' },
		rules: [...sensorMap].map(([occurrencePath, leafId]) => ({
			match: { occurrencePath },
			result: { kind: 's1-chart' as const, chartId: leafId, u: 0.5, v: 0.5, domainKey: 'world' },
		})),
	});
	return { snapshot, snapshotKey, domain, resolveSurfaceAddress };
}

function buildPlan(
	snapshotKey: string,
	source: AdmittedForwardSource,
	scene: OpticalScene,
	shading: ReadonlyMap<string, SurfaceShading>,
	aperture: ReturnType<typeof computeOpticalSceneAperture>,
	replicates: readonly { readonly replicateId: string; readonly randomizationId: string; readonly count: number }[],
	options: {
		readonly baseGain?: number;
		readonly spectral?: ForwardSpectralConfig;
		readonly opaqueProposalMode?: OpaqueProposalMode;
		readonly limits?: Partial<ForwardTransportLimits>;
		readonly fog?: readonly FogVolume[];
		readonly resolveSurfaceAddress?: ForwardSurfaceResolver;
		readonly gatheredSheets?: readonly string[];
		readonly gathersReflected?: boolean;
	} = {},
) {
	const recipe: ForwardProducerRecipe = deriveForwardProducerRecipe({
		source,
		aperture,
		scene,
		shading,
		resolveSurfaceAddress: options.resolveSurfaceAddress,
		fog: options.fog,
		spectral: options.spectral ?? { mode: 'rgb-control', powerBasis: 'calibrated-W' },
		opaqueProposalMode: options.opaqueProposalMode,
		limits: options.limits,
		...(options.gatheredSheets ? { gatheredSheets: options.gatheredSheets } : {}),
		...(options.gathersReflected ? { gathersReflected: true } : {}),
	});
	const spec: SamplingPlanSpec = {
		identityVersion: 1,
		recipeVersion: 1,
		dimensionMapVersion: 1,
		branchMapVersion: 1,
		snapshotKey,
		measurementEpoch: 'meas-1',
		sourceId: source.sourceId,
		units:
			options.spectral?.mode === 'hero-wavelength-bundle'
				? radiometricCoupledUnits()
				: radiometricRgbUnits(),
		...(options.spectral?.mode === 'hero-wavelength-bundle'
			? {
					spectralSampling: {
						kind: 'hero-wavelength-bundle' as const,
						minNm: 380,
						maxNm: 780,
						laneCount: options.spectral.laneCount,
					},
				}
			: {}),
		baseGain: options.baseGain ?? source.storedGain,
		shapeKey: 'shape-1',
		spectrumKey: 'flat-white',
		mediumKey: 'air',
		physicalRecipeKey: recipe.physicalRecipeKey,
		samplingRecipeKey: recipe.samplingRecipeKey,
		pdfFamily: recipe.pdfFamily,
		proposalEpoch: 'prop-0',
		proposalKeys: [recipe.proposalKey],
		proposalOrigin: { kind: 'analytic-fixed' },
		designKind: 'per-source-complete',
		purpose: 'estimation',
		designEpoch: 'design-1',
		replicates: replicates.map((r) => ({
			replicateId: r.replicateId,
			randomizationId: r.randomizationId,
		})),
		plannedIntervals: replicates.map((r) => ({
			replicateId: r.replicateId,
			sequenceId: `seq-${r.replicateId}`,
			firstOrdinal: 0,
			count: r.count,
			samplingLaw: { kind: 'iid', lawKey: 'iid-v1' },
		})),
	};
	return createSamplingPlan(spec);
}

const POWER_LAYOUT = rgbPlusPowerBasis();

/** Vitest gives up on a worker that does not answer for a minute, so a long test pauses. */
const answerRunner = () => new Promise((resolve) => setTimeout(resolve));

describe('G4 Stage 2a · Physical forward transport on V1', () => {
	it('A10 & A4: smooth glass slab entry+exit matches 12/13 in importance mode', async () => {
		const sensorMat = stableMaterial(new MeshStandardMaterial({ side: DoubleSide }), 'sensor-slab');
		const glassMat = stableMaterial(
			createOpticalSolidMaterial(glassRecipe({ refraction: { kind: 'constant', ior: 1.5 } })),
			'glass-slab',
		);
		// Slab at z ∈ [-0.5, +0.5], 4x4 m; black sensor behind at z = -1.5 facing +z
		const { scene } = await buildV1Scene([
			{ geometry: new BoxGeometry(4, 4, 1), material: glassMat, at: [0, 0, 0], uuid: 'slab' },
			{ geometry: new PlaneGeometry(4, 4), material: sensorMat, at: [0, 0, -1.5], uuid: 'sensor-behind' },
		]);
		const { snapshot, snapshotKey, domain, resolveSurfaceAddress } = buildDomainForSensors(scene, [
			{ occurrencePath: 'sensor-behind', leafId: 'leaf-behind', areaM2: 16 },
		]);
		const aperture = computeOpticalSceneAperture(scene);
		const E = 100; // W/m²
		const admitted = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [E, E, E],
				irradiancePower: E,
			},
		]);
		const shading = new Map<string, SurfaceShading>([
			[sensorMat.uuid, opaqueShading({ rho: [0, 0, 0], f0: [0, 0, 0] })],
		]);
		const plan = buildPlan(
			snapshotKey,
			admitted.admitted[0]!,
			scene,
			shading,
			aperture,
			[{ replicateId: 'r0', randomizationId: 'rand-0', count: 6000 }],
			{
				limits: { maxBounces: 24, rouletteStartBounce: 16 },
				resolveSurfaceAddress,
			},
		);
		const ownership = createOwnershipLedger(snapshot, CEILINGS);
		const store = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: POWER_LAYOUT,
			plans: [plan],
		});
		const transport: ForwardTransportContext = {
			scene,
			domain,
			plan,
			source: admitted.admitted[0]!,
			aperture,
			shading,
			coverageRevision: 'cov-1',
			resolveSurfaceAddress,
			spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
			limits: { maxBounces: 24, rouletteStartBounce: 16 },
		};

		const exec = executeForwardRange({
			transport,
			ownership,
			store,
			snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 6000,
			attemptId: 'slab-1',
			memory: budgetFor(6000, 24, 1, 4),
		});
		expect(exec.status).toBe('committed');
		expect(
			Math.abs(exec.stats.exclusiveLedger.balanceDifference) /
				Math.max(1, exec.stats.exclusiveLedger.launchPower),
		).toBeLessThan(1e-12);

		const read = store.readRawMeasure({
			functional: { kind: 'power' },
			support: { kind: 'leaf', leafId: 'leaf-behind' },
			sourceFilter: null,
			gains: { sun: 1 },
		});
		expect(read.status).toBe('measured');
		if (read.status === 'measured') {
			// Analytic normal-incidence multi-bounce glass slab transmittance = 12/13
			const expectedIrradiance = E * (12 / 13);
			expect(Math.abs(read.combinedDensity[0]! - expectedIrradiance) / expectedIrradiance).toBeLessThan(0.035);
		}
	}, 15_000);

	it('A10: intermediate η=1.5 interior sensor matches 0.96 (kills 1/η² radiance bug)', async () => {
		const glassMat = stableMaterial(
			createOpticalSolidMaterial(glassRecipe({ refraction: { kind: 'constant', ior: 1.5 } })),
			'glass-interior',
		);
		const E = 100;
		const admitted = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [E, E, E],
				irradiancePower: E,
			},
		]);
		const sensorInsideMat = stableMaterial(
			new MeshStandardMaterial({ side: DoubleSide }),
			'sensor-interior',
		);
		const { scene: insideScene } = await buildV1Scene([
			{ geometry: new BoxGeometry(4, 4, 2), material: glassMat, at: [0, 0, 0], uuid: 'slab-thick' },
			{ geometry: new PlaneGeometry(4, 4), material: sensorInsideMat, at: [0, 0, 0], uuid: 'sensor-inside' },
		]);
		const insideDom = buildDomainForSensors(insideScene, [
			{ occurrencePath: 'sensor-inside', leafId: 'leaf-inside', areaM2: 16 },
		]);
		const insideAperture = computeOpticalSceneAperture(insideScene);
		const insideShading = new Map([[sensorInsideMat.uuid, opaqueShading()]]);
		const insidePlan = buildPlan(
			insideDom.snapshotKey,
			admitted.admitted[0]!,
			insideScene,
			insideShading,
			insideAperture,
			[{ replicateId: 'r0', randomizationId: 'rand-in', count: 6000 }],
			{ resolveSurfaceAddress: insideDom.resolveSurfaceAddress },
		);
		const insideOwn = createOwnershipLedger(insideDom.snapshot, CEILINGS);
		const insideStore = createRawMeasureStore({
			domain: insideDom.domain,
			ownership: insideOwn,
			basisLayout: POWER_LAYOUT,
			plans: [insidePlan],
		});
		const insideExec = executeForwardRange({
			transport: {
				scene: insideScene,
				domain: insideDom.domain,
				plan: insidePlan,
				source: admitted.admitted[0]!,
				aperture: computeOpticalSceneAperture(insideScene),
				shading: new Map([[sensorInsideMat.uuid, opaqueShading()]]),
				coverageRevision: 'cov-1',
				resolveSurfaceAddress: insideDom.resolveSurfaceAddress,
				spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
			},
			ownership: insideOwn,
			store: insideStore,
			snapshot: insideDom.snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 6000,
			attemptId: 'slab-inside',
			memory: budgetFor(6000, 32, 1, 4),
		});
		expect(insideExec.status).toBe('committed');
		const readInside = insideStore.readRawMeasure({
			functional: { kind: 'power' },
			support: { kind: 'leaf', leafId: 'leaf-inside' },
			sourceFilter: null,
			gains: { sun: 1 },
		});
		expect(readInside.status).toBe('measured');
		if (readInside.status === 'measured') {
			// Single entry interface Fresnel transmittance = 1 - 0.04 = 0.96 (NOT 0.96 / 2.25 = 0.4267!)
			const expectedInside = E * 0.96;
			expect(Math.abs(readInside.combinedDensity[0]! - expectedInside) / expectedInside).toBeLessThan(0.035);
		}
	}, 15_000);

	it('A4: verifies Beer-Lambert absorption, matched-index delta, thin-sheet R/T prefix gating and E2 fog', async () => {
		// 1. Beer-Lambert + matched-index delta (η = 1.0, thickness = 1.0 m, transmittance = [0.5, 0.25, 1.0])
		const sensorMat = stableMaterial(new MeshStandardMaterial({ side: DoubleSide }), 'sensor-beer');
		const matchedBeer = stableMaterial(
			createOpticalSolidMaterial(
				glassRecipe({
					refraction: { kind: 'constant', ior: 1.0 },
					transmittance: [0.5, 0.25, 1.0],
					distance: 1.0,
				}),
			),
			'glass-beer',
		);
		const { scene } = await buildV1Scene([
			{ geometry: new BoxGeometry(4, 4, 1), material: matchedBeer, at: [0, 0, 0], uuid: 'beer-slab' },
			{ geometry: new PlaneGeometry(4, 4), material: sensorMat, at: [0, 0, -1.5], uuid: 'sensor-beer' },
		]);
		const dom = buildDomainForSensors(scene, [
			{ occurrencePath: 'sensor-beer', leafId: 'leaf-beer', areaM2: 16 },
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
		const fog: FogVolume[] = [
			{
				id: 'fog-1',
				center: [0, 0, -1.0],
				halfSize: [10, 10, 0.25], // thickness 0.5 m along z in air between slab (-0.5) and sensor (-1.5)
				yaw: 0,
				density: 0.4, // exp(-0.5 * 0.4) = exp(-0.2)
				albedo: [0.5, 0.5, 0.5],
				g: 0,
			},
		];
		const beerShading = new Map([[sensorMat.uuid, opaqueShading()]]);
		const plan = buildPlan(
			dom.snapshotKey,
			src,
			scene,
			beerShading,
			computeOpticalSceneAperture(scene),
			[{ replicateId: 'r0', randomizationId: 'rand-beer', count: 5000 }],
			{ fog, resolveSurfaceAddress: dom.resolveSurfaceAddress },
		);
		const ownership = createOwnershipLedger(dom.snapshot, CEILINGS);
		const store = createRawMeasureStore({
			domain: dom.domain,
			ownership,
			basisLayout: POWER_LAYOUT,
			plans: [plan],
		});
		const exec = executeForwardRange({
			transport: {
				scene,
				domain: dom.domain,
				plan,
				source: src,
				aperture: computeOpticalSceneAperture(scene),
				shading: new Map([[sensorMat.uuid, opaqueShading()]]),
				fog,
				coverageRevision: 'cov-1',
				resolveSurfaceAddress: dom.resolveSurfaceAddress,
				spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
			},
			ownership,
			store,
			snapshot: dom.snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 5000,
			attemptId: 'beer-fog',
			memory: budgetFor(5000, 32, 1, 4),
		});
		expect(exec.status).toBe('committed');
		expect(
			Math.abs(exec.stats.exclusiveLedger.balanceDifference) /
				Math.max(1, exec.stats.exclusiveLedger.launchPower),
		).toBeLessThan(1e-12);
		const read = store.readRawMeasure({
			functional: { kind: 'basis-channels' },
			support: { kind: 'leaf', leafId: 'leaf-beer' },
			sourceFilter: null,
			gains: { sun: 1 },
		});
		expect(read.status).toBe('measured');
		if (read.status === 'measured') {
			const tFog = Math.exp(-0.2);
			expect(Math.abs(read.combinedDensity[0]! - 50 * tFog) / (50 * tFog)).toBeLessThan(0.03);
			expect(Math.abs(read.combinedDensity[1]! - 25 * tFog) / (25 * tFog)).toBeLessThan(0.03);
			expect(Math.abs(read.combinedDensity[2]! - 100 * tFog) / (100 * tFog)).toBeLessThan(0.03);
		}

		// 2. Thin-sheet G2 pane: straight transmission T does NOT set hasSpecular (behind sensor stays 0),
		//    while sheet reflection S DOES set hasSpecular (front sensor receives R_sheet = 1/13)
		const paneMat = stableMaterial(
			createThinPaneMaterial({ colour: '#ffffff', roughness: 0 }).material,
			'pane-sheet',
		);
		const backSensorMat = stableMaterial(
			new MeshStandardMaterial({ side: DoubleSide }),
			'sensor-pane-back',
		);
		const { scene: paneScene } = await buildV1Scene([
			{ geometry: new PlaneGeometry(4, 4), material: paneMat, at: [0, 0, 0], uuid: 'pane' },
			{ geometry: new PlaneGeometry(4, 4), material: backSensorMat, at: [0, 0, -1], uuid: 'behind-pane' },
		]);
		const paneDom = buildDomainForSensors(paneScene, [
			{ occurrencePath: 'behind-pane', leafId: 'leaf-behind-pane', areaM2: 16 },
		]);
		const paneShading = new Map([[backSensorMat.uuid, opaqueShading({ rho: [0.5, 0.5, 0.5] })]]);
		const panePlan = buildPlan(
			paneDom.snapshotKey,
			src,
			paneScene,
			paneShading,
			computeOpticalSceneAperture(paneScene),
			[{ replicateId: 'r0', randomizationId: 'rand-pane', count: 400 }],
			{ resolveSurfaceAddress: paneDom.resolveSurfaceAddress },
		);
		const paneOwn = createOwnershipLedger(paneDom.snapshot, CEILINGS);
		const paneStore = createRawMeasureStore({
			domain: paneDom.domain,
			ownership: paneOwn,
			basisLayout: POWER_LAYOUT,
			plans: [panePlan],
		});
		const paneExec = executeForwardRange({
			transport: {
				scene: paneScene,
				domain: paneDom.domain,
				plan: panePlan,
				source: src,
				aperture: computeOpticalSceneAperture(paneScene),
				shading: new Map([[backSensorMat.uuid, opaqueShading({ rho: [0.5, 0.5, 0.5] })]]),
				coverageRevision: 'cov-1',
				resolveSurfaceAddress: paneDom.resolveSurfaceAddress,
				spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
			},
			ownership: paneOwn,
			store: paneStore,
			snapshot: paneDom.snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 400,
			attemptId: 'pane-1',
			memory: MEMORY_BUDGET,
		});
		expect(paneExec.status).toBe('committed');
		expect(paneExec.stats.deposits).toBe(0); // Straight-through T without prior S never deposits!
		const readPane = paneStore.readRawMeasure({
			functional: { kind: 'power' },
			support: { kind: 'leaf', leafId: 'leaf-behind-pane' },
			sourceFilter: null,
			gains: { sun: 1 },
		});
		expect(readPane.status).toBe('measured');
		if (readPane.status === 'measured') {
			expect(readPane.isSampledZero).toBe(true);
			expect(readPane.combinedDensity[0]).toBe(0);
		}
	}, 15_000);

	it('A8 & A1(1): rough-sheet transmission deposits as S, and a shadow-off source transports none', async () => {
		const count = 4000;
		const E = 100;
		async function throughPane(roughness: number, shadow: boolean) {
			const paneMat = stableMaterial(
				createThinPaneMaterial({ colour: '#ffffff', roughness }).material,
				'pane-a8',
			);
			const sensorMat = stableMaterial(new MeshStandardMaterial({ side: DoubleSide }), 'sensor-a8');
			const { scene } = await buildV1Scene([
				{ geometry: new PlaneGeometry(4, 4), material: paneMat, at: [0, 0, 0], uuid: 'pane-a8' },
				{ geometry: new PlaneGeometry(40, 40), material: sensorMat, at: [0, 0, -1], uuid: 'behind-a8' },
			]);
			const dom = buildDomainForSensors(scene, [
				{ occurrencePath: 'behind-a8', leafId: 'leaf-a8', areaM2: 1600 },
			]);
			const shading = new Map([[sensorMat.uuid, opaqueShading({ rho: [0.5, 0.5, 0.5] })]]);
			const source = admitForwardSources([
				{
					kind: 'rect',
					sourceId: 'lamp',
					emitter: { kind: 'rect', center: [0, 0, 1], u: [0.05, 0, 0], v: [0, -0.05, 0] },
					radiance: [E, E, E],
					radiancePower: E,
					shadow,
				},
			]).admitted[0]!;
			const aperture = computeOpticalSceneAperture(scene);
			const plan = buildPlan(
				dom.snapshotKey,
				source,
				scene,
				shading,
				aperture,
				[{ replicateId: 'r0', randomizationId: 'rand-a8', count }],
				{ resolveSurfaceAddress: dom.resolveSurfaceAddress },
			);
			const transport: ForwardTransportContext = {
				scene,
				domain: dom.domain,
				plan,
				source,
				aperture,
				shading,
				coverageRevision: 'cov-1',
				resolveSurfaceAddress: dom.resolveSurfaceAddress,
				spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
			};
			let launched = 0;
			let sensed = 0;
			let deposits = 0;
			let transmitted = 0;
			const labels = new Set<string>();
			for (let ordinal = 0; ordinal < count; ordinal++) {
				const root = traceForwardRoot(transport, 'r0', ordinal);
				expect(root.admissionIssues).toEqual([]);
				launched += root.exclusiveBreakdown.launchPower;
				sensed += root.sensorPower;
				deposits += root.stats.deposits;
				for (const label of root.labels) labels.add(label);
				if (root.rawHistory.descendants.some((node) => node.event.endsWith('transmission')))
					transmitted += 1;
			}
			return { launched, sensed, deposits, transmitted, labels };
		}
		// Most of the lamp crosses the rough pane; D1 holds a G4-owned zero there,
		// so G4 must deposit it. Before the fix every such root was dropped.
		const rough = await throughPane(0.2, true);
		expect(rough.transmitted).toBeGreaterThan(count / 2);
		expect(rough.deposits).toBeGreaterThan(count / 2);
		expect(rough.sensed / rough.launched).toBeGreaterThan(0.6);
		expect(rough.sensed / rough.launched).toBeLessThan(12 / 13);

		// D1 keeps the shadow-off lamp open (T = 1) through the same pane.
		const open = await throughPane(0.2, false);
		expect(open.transmitted).toBe(0);
		expect(open.deposits).toBe(0);
		expect(open.labels.has('shadow-disabled-refraction-suppressed')).toBe(true);

		// A smooth sheet stays T on both settings: D1 owns it.
		expect((await throughPane(0, true)).deposits).toBe(0);
	}, 30_000);

	it('WS8: wavelengths go on apart from dispersive glass, with the energy of one-wavelength paths', async () => {
		const floorMat = stableMaterial(new MeshStandardMaterial({ side: DoubleSide }), 'floor-prism');
		const glassMat = stableMaterial(
			createOpticalSolidMaterial(
				glassRecipe({
					transmittance: [0.9, 0.7, 0.5],
					refraction: { kind: 'cauchy', a: 1.49, b: 0.008, unit: 'micrometre' },
				}),
			),
			'glass-prism',
		);
		// Flat faces: a normal smoothed around the corner would bend light the wrong way.
		const prism = new CylinderGeometry(0.5, 0.5, 1, 3).toNonIndexed();
		prism.computeVertexNormals();
		const { scene } = await buildV1Scene([
			{ geometry: prism, material: glassMat, at: [0, 0, 0], uuid: 'prism' },
			{
				geometry: new PlaneGeometry(4, 4),
				material: floorMat,
				at: [0, -1, 0],
				uuid: 'floor-prism',
				rotation: [-Math.PI / 2, 0, 0],
			},
		]);
		const dom = buildDomainForSensors(
			scene,
			[{ occurrencePath: 'floor-prism', leafId: 'leaf-prism', areaM2: 16 }],
			radiometricCoupledUnits(),
		);
		const shading = new Map([[floorMat.uuid, opaqueShading({ rho: [0.5, 0.5, 0.5] })]]);
		const source = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				cone: { kind: 'cone', direction: [0.1, 0.6, Math.sqrt(0.63)], angularRadius: 0 },
				irradiance: [100, 100, 100],
				calibration: 'exact-normal-irradiance',
			},
		]).admitted[0]!;
		const aperture = computeOpticalSceneAperture(scene);
		const count = 12_000;
		const run = (laneCount: number, maxBounces = 16) => {
			const spectral: ForwardSpectralConfig = {
				mode: 'hero-wavelength-bundle',
				laneCount,
				spectralBasisId: 'basis',
				measureTag: 'radiometric-extensive',
			};
			const recipe = {
				resolveSurfaceAddress: dom.resolveSurfaceAddress,
				spectral,
				limits: { maxBounces, rouletteStartBounce: 4 },
			};
			const context: ForwardTransportContext = {
				scene,
				domain: dom.domain,
				plan: buildPlan(
					dom.snapshotKey,
					source,
					scene,
					shading,
					aperture,
					[{ replicateId: 'r0', randomizationId: `rand-prism-${laneCount}`, count }],
					recipe,
				),
				source,
				aperture,
				shading,
				coverageRevision: 'cov-1',
				...recipe,
			};
			return Array.from({ length: count }, (_, ordinal) => traceForwardRoot(context, 'r0', ordinal));
		};
		const one = run(1);
		const eight = run(8);
		let ordered = 0;
		for (const root of eight) {
			expect(root.admissionIssues).toEqual([]);
			const e = root.exclusiveBreakdown;
			const booked =
				e.diffuseTerminatedPower +
				e.absorbedPower +
				e.escapedPower +
				e.interceptedPower +
				e.omittedMassBound +
				e.rouletteResidual;
			expect(booked / e.launchPower).toBeCloseTo(1, 12);
			const landed = root.rawHistory.sink.filter((event) => event.payload?.kind === 'spectral-bundle');
			if (landed.length < 8) continue;
			const across = landed.map((event) => ({
				node: (event.payload as { firstNode: number }).firstNode,
				across: event.incomingDirection![0],
			}));
			across.sort((a, b) => a.node - b.node);
			// Same prism face in and out: shorter waves turn further, so the order never breaks.
			const steps = across.slice(1).map((entry, i) => entry.across - across[i]!.across);
			if (steps.every((step) => step > 0) || steps.every((step) => step < 0)) ordered += 1;
		}
		expect(ordered).toBeGreaterThan(50);
		const moments = (roots: typeof one) => {
			const rgb = roots.map((root) => {
				const sum = [0, 0, 0];
				for (const { payload } of root.rawHistory.sink)
					if (payload?.kind === 'spectral-bundle')
						projectSpectralBundle(payload).forEach((value, c) => (sum[c]! += value));
				return sum;
			});
			return [0, 1, 2].map((c) => {
				const mean = rgb.reduce((sum, v) => sum + v[c]!, 0) / count;
				const spread = rgb.reduce((sum, v) => sum + (v[c]! - mean) ** 2, 0) / (count - 1);
				return { mean, error2: spread / count };
			});
		};
		const [single, split] = [moments(one), moments(eight)];
		for (let c = 0; c < 3; c++) {
			const [a, b] = [single[c]!, split[c]!];
			expect(b.mean).toBeGreaterThan(0);
			expect(Math.abs(a.mean - b.mean)).toBeLessThan(4 * Math.sqrt(a.error2 + b.error2));
			// The colour noise of one wavelength a path is gone.
			expect(b.error2).toBeLessThan(a.error2 / 2);
		}
		// A root holds what the memory bound was charged for, however short its bounce limit.
		for (const root of run(8, 2))
			expect(root.rawHistory.descendants.length).toBeLessThanOrEqual(rootNodeLimit(2));
	}, 60_000);

	it('WS8: a root short of room draws one waiting wavelength to carry the rest, on average exactly', () => {
		const maxBounces = 16;
		// Whichever bounce parts the wavelengths, the first and the next each fit whole.
		for (let step = 0; step <= maxBounces; step++)
			expect(wavelengthsShareRoom(step, step, maxBounces)).toBe(true);
		const pick = (u: number, nodes: number) => {
			const lanes = new SpectralLanes(8, 0.03);
			lanes.scale([0.9, 0.4, 0.05]);
			const waiting = lanes.part().map((part, index) => ({
				lanes: part,
				index,
				count: 8,
				step: 1,
				lane: 0,
				at: { branchShare: 1 / 8 },
			}));
			waiting.splice(0, 2);
			waiting.reverse();
			const before = waiting.map((branch) => ({ index: branch.lanes.heroNm, mean: branch.lanes.mean }));
			const ws = {
				waiting,
				mNodes: { length: nodes },
				limits: { maxBounces },
				rng: { bounce: () => u },
			} as unknown as Parameters<typeof nextForwardBranch>[0];
			return { next: nextForwardBranch(ws)!, left: ws.waiting.length, before };
		};
		const roomy = pick(0.5, 10);
		expect([roomy.next.index, roomy.next.count, roomy.left]).toEqual([2, 8, 5]);

		const full = rootNodeLimit(maxBounces) - (maxBounces + 1);
		const draws = 20_000;
		const carried = new Map<number, number>();
		let total = 0;
		for (let i = 0; i < draws; i++) {
			const { next, left, before } = pick((i + 0.5) / draws, full);
			total = before.reduce((sum, branch) => sum + branch.mean, 0);
			expect([next.index, next.count, left]).toEqual([2, 3, 0]);
			expect(next.lanes.mean).toBeCloseTo(total, 12);
			expect(next.at.branchShare).toBeCloseTo(6 / 8, 12);
			carried.set(next.lanes.heroNm, (carried.get(next.lanes.heroNm) ?? 0) + next.lanes.mean / draws);
		}
		for (const { index, mean } of pick(0, full).before)
			expect(Math.abs((carried.get(index) ?? 0) - mean)).toBeLessThan((2 * total) / draws);
	});

	it('A1: the unlit back of a one-sided ceiling stops light, as D1 and G3 require', async () => {
		const count = 500;
		async function underCeiling(ceilingSide: typeof FrontSide | null) {
			const paneMat = stableMaterial(
				createThinPaneMaterial({ colour: '#ffffff', roughness: 0.2 }).material,
				'pane-lid',
			);
			const sensorMat = stableMaterial(new MeshStandardMaterial({ side: DoubleSide }), 'sensor-lid');
			const lidMat = stableMaterial(new MeshStandardMaterial({ side: FrontSide }), 'ceiling-lid');
			const { scene } = await buildV1Scene([
				{ geometry: new PlaneGeometry(4, 4), material: paneMat, at: [0, 0, 0], uuid: 'pane-lid' },
				{ geometry: new PlaneGeometry(40, 40), material: sensorMat, at: [0, 0, -1], uuid: 'floor-lid' },
				...(ceilingSide === null
					? []
					: [
							{
								// So wide that no grazing ray of these gets past its edge.
								geometry: new PlaneGeometry(4000, 4000),
								material: lidMat,
								at: [0, 0, 0.5] as const,
								uuid: 'ceiling-lid',
								// Faces the room below, so the lamp above meets its back.
								rotation: [Math.PI, 0, 0] as const,
							},
						]),
			]);
			const dom = buildDomainForSensors(scene, [
				{ occurrencePath: 'floor-lid', leafId: 'leaf-lid', areaM2: 1600 },
			]);
			const shading = new Map([
				[sensorMat.uuid, opaqueShading({ rho: [0.5, 0.5, 0.5] })],
				[lidMat.uuid, opaqueShading({ rho: [0.5, 0.5, 0.5], f0: [0.04, 0.04, 0.04] })],
			]);
			const source = admitForwardSources([
				{
					kind: 'rect',
					sourceId: 'lamp',
					emitter: { kind: 'rect', center: [0, 0, 1], u: [0.05, 0, 0], v: [0, -0.05, 0] },
					radiance: [100, 100, 100],
					radiancePower: 100,
					shadow: true,
				},
			]).admitted[0]!;
			const aperture = computeOpticalSceneAperture(scene);
			const plan = buildPlan(
				dom.snapshotKey,
				source,
				scene,
				shading,
				aperture,
				[{ replicateId: 'r0', randomizationId: 'rand-lid', count }],
				{ resolveSurfaceAddress: dom.resolveSurfaceAddress },
			);
			const totals = { launched: 0, sensed: 0, absorbed: 0, deposits: 0, unresolved: 0 };
			for (let ordinal = 0; ordinal < count; ordinal++) {
				const root = traceForwardRoot(
					{
						scene,
						domain: dom.domain,
						plan,
						source,
						aperture,
						shading,
						coverageRevision: 'cov-1',
						resolveSurfaceAddress: dom.resolveSurfaceAddress,
						spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
					},
					'r0',
					ordinal,
				);
				totals.launched += root.exclusiveBreakdown.launchPower;
				totals.sensed += root.sensorPower;
				totals.absorbed += root.exclusiveBreakdown.absorbedPower;
				totals.deposits += root.stats.deposits;
				totals.unresolved += root.exclusiveBreakdown.omittedMassBound;
			}
			return totals;
		}
		const open = await underCeiling(null);
		expect(open.sensed / open.launched).toBeGreaterThan(0.6);

		const covered = await underCeiling(FrontSide);
		expect(covered.deposits).toBe(0);
		expect(covered.sensed).toBe(0);
		expect(covered.unresolved).toBe(0);
		// Every watt is accounted for: blocked light is absorbed, not lost from the ledger.
		expect(covered.absorbed / covered.launched).toBeCloseTo(1, 10);
	}, 30_000);

	it('WS8: receivers gather exactly the light that photons leave to them', async () => {
		const pane = (id: string, roughness: number) =>
			stableMaterial(createThinPaneMaterial({ colour: '#e8f0e0', roughness }).material, id);
		const [rough, clear] = [pane('rough-pane', 0.3), pane('clear-pane', 0)];
		const matte = (id: string) => stableMaterial(new MeshStandardMaterial({ side: FrontSide }), id);
		const [floor, wall, mirror] = [matte('floor-mat'), matte('wall-mat'), matte('mirror-mat')];
		const flat = [-Math.PI / 2, 0, 0] as const;
		const part = (
			uuid: string,
			material: Material,
			size: readonly [number, number],
			at: readonly [number, number, number],
			rotation: readonly [number, number, number],
		): Part => ({ geometry: new PlaneGeometry(...size), material, at, uuid, rotation });
		// A rough skylight, half of it under clear glass, over a floor, a wall and a mirror.
		const { scene } = await buildV1Scene([
			part('rough', rough, [1, 1], [0, 1.5, 0], flat),
			part('clear', clear, [1.5, 3], [-0.75, 1.8, 0], flat),
			part('floor', floor, [2, 2], [0, 0, 0], flat),
			part('wall', wall, [2, 1], [0, 0.5, -1], [0, 0, 0]),
			part('mirror', mirror, [0.4, 0.4], [0.3, 0.6, 0.2], [-Math.PI / 3, 0, 0]),
		]);
		const areas = { floor: 4, wall: 2 };
		const dom = buildDomainForSensors(
			scene,
			Object.entries(areas).map(([id, areaM2]) => ({ occurrencePath: id, leafId: id, areaM2 })),
			radiometricCoupledUnits(),
		);
		const white = opaqueShading({ rho: [0.5, 0.5, 0.5] });
		const shading = new Map([
			[floor.uuid, white],
			[wall.uuid, white],
			[mirror.uuid, opaqueShading({ f0: [0.9, 0.9, 0.9], roughness: 0.2, metalness: 1 })],
		]);
		const [columns, rows] = [16, 8];
		// A sky with a bright spot, so both the even part and the halo are sampled.
		const rgb = Array.from({ length: columns * rows * 3 }, (_, i) =>
			Math.floor(i / 3) === columns + 4 ? 40 : 1 + (i % 3) * 0.2,
		);
		const admitted = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				cone: { kind: 'cone', direction: [0.36, 0.8, 0.48], angularRadius: 0.01 },
				irradiance: [90, 80, 60],
				calibration: 'exact-normal-irradiance',
			},
			{ kind: 'sky', sourceId: 'sky', field: { kind: 'lat-long-grid', columns, rows, rgb } },
		]).admitted;
		expect(admitted).toHaveLength(2);
		const scan = gatherSheetsSteps(scene);
		let found = scan.next();
		while (!found.done) found = scan.next();
		const sheets = found.value;
		// Clear glass is crossed, never gathered from.
		expect([...sheets.byPath.keys()]).toHaveLength(1);
		const spectral: ForwardSpectralConfig = {
			mode: 'hero-wavelength-bundle',
			laneCount: 8,
			spectralBasisId: 'basis',
			measureTag: 'radiometric-extensive',
		};
		const aperture = computeOpticalSceneAperture(scene);
		const green = (light: { payload: Parameters<typeof projectSpectralBundle>[0] }) =>
			projectSpectralBundle(light.payload)[1];
		for (const source of admitted) {
			if (!isGatheredSource(source)) throw new Error('unexpected source');
			// Few photons of a whole sky find the pane.
			const count = source.kind === 'sky' ? 120_000 : 40_000;
			const run = (gatheredSheets?: readonly string[]) => {
				const recipe = { resolveSurfaceAddress: dom.resolveSurfaceAddress, spectral };
				const plan = buildPlan(
					dom.snapshotKey,
					source,
					scene,
					shading,
					aperture,
					[{ replicateId: 'r0', randomizationId: 'rand-gather', count }],
					{ ...recipe, ...(gatheredSheets ? { gatheredSheets } : {}) },
				);
				const context: ForwardTransportContext = {
					scene,
					domain: dom.domain,
					plan,
					source,
					aperture,
					shading,
					coverageRevision: 'cov-1',
					...recipe,
					...(gatheredSheets ? { gatheredSheets } : {}),
				};
				let refused = 0;
				const lights = Array.from({ length: count }, (_, ordinal) => {
					const root = traceForwardRoot(context, 'r0', ordinal);
					refused += root.admissionIssues.length;
					const light = { floor: 0, wall: 0 };
					for (const { address, payload } of root.rawHistory.sink) {
						if (!address || payload?.kind !== 'spectral-bundle') continue;
						light[address.occurrencePath.includes('floor') ? 'floor' : 'wall'] += green({ payload });
					}
					return light;
				});
				expect(refused).toBe(0);
				return lights;
			};
			const all = run();
			await answerRunner();
			const kept = run([...sheets.byPath.keys()]);
			for (const id of ['floor', 'wall'] as const) {
				await answerRunner();
				// The same roots: what the option removes is what the receivers must supply.
				const left = all.map((root, i) => root[id] - kept[i]![id]);
				expect(all.filter((root) => root[id] !== 0).length).toBeGreaterThan(
					kept.filter((root) => root[id] !== 0).length,
				);
				// The mirror and the clear glass still send light by photon.
				if (id === 'floor') expect(kept.some((root) => root[id] !== 0)).toBe(true);
				const stats = (values: readonly number[]) => {
					const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
					const spread = values.reduce((sum, v) => sum + (v - mean) ** 2, 0);
					return { mean, variance: spread / (values.length * (values.length - 1)) };
				};
				const cell =
					id === 'floor'
						? {
								normal: [0, 1, 0] as const,
								corners: [[-1, 0, 1], [1, 0, 1], [1, 0, -1], [-1, 0, -1]] as const,
							}
						: {
								normal: [0, 0, 1] as const,
								corners: [[-1, 0, -1], [1, 0, -1], [1, 1, -1], [-1, 1, -1]] as const,
							};
				const half = areas[id] / 2;
				const batches = Array.from({ length: source.kind === 'sky' ? 2000 : 16_000 }, (_, batch) => {
					let light = 0;
					gatherCell(
						{ scene },
						sheets,
						source,
						{
							normal: [...cell.normal],
							corners: [0, 1, 2, 0, 2, 3].map(
								(k) => [...cell.corners[k]!] as [number, number, number],
							),
							cumulativeArea: Float64Array.of(half, 2 * half),
						},
						2,
						gatherStream(7, batch, 1, 0),
						newGatherWork(),
						(lanes) => {
							light += green({ payload: lanes.payload('basis', 'radiometric-extensive') }) / 2;
						},
					);
					return light * areas[id];
				});
				// Eye paths sample the sun at single points.
				const points = Array.from({ length: source.kind === 'sky' ? 0 : 40_000 }, (_, i) => {
					if (source.kind === 'sky') return 0;
					const random = gatherStream(11, i, 1, 0);
					const [u, v] = [random(), random()];
					const [from, right, , up] = cell.corners;
					const position = from.map(
						(x, c) => x + u * (right[c]! - x) + v * (up[c]! - x),
					) as [number, number, number];
					let light = 0;
					gatherAtPoint(
						{ scene },
						sheets,
						source,
						{ position, normal: [...cell.normal], positionError: 1e-7 },
						() => new SpectralLanes(8, random()),
						random,
						newGatherWork(),
						(lanes) => {
							light += green({ payload: lanes.payload('basis', 'radiometric-extensive') });
						},
					);
					return light * areas[id];
				});
				const photons = stats(left);
				expect(photons.mean).toBeGreaterThan(0);
				for (const gathered of points.length ? [stats(batches), stats(points)] : [stats(batches)]) {
					const error = Math.sqrt(photons.variance + gathered.variance);
					expect(error / photons.mean).toBeLessThan(0.05);
					expect(Math.abs(gathered.mean - photons.mean) / error).toBeLessThan(4);
				}
			}
		}
	}, 180_000);

	it('WS8: receivers gather exactly the light that photons leave to them after one reflection', async () => {
		const pane = stableMaterial(
			createThinPaneMaterial({ colour: '#e8f0e0', roughness: 0.3 }).material,
			'rough-pane',
		);
		const matte = (id: string) => stableMaterial(new MeshStandardMaterial({ side: FrontSide }), id);
		const [floor, wall] = [matte('floor-mat'), matte('wall-mat')];
		const [block, mirror] = [matte('block-mat'), matte('mirror-mat')];
		const flat = [-Math.PI / 2, 0, 0] as const;
		const part = (
			uuid: string,
			material: Material,
			size: readonly [number, number],
			at: readonly [number, number, number],
			rotation: readonly [number, number, number],
		): Part => ({ geometry: new PlaneGeometry(...size), material, at, uuid, rotation });
		// The floor and the wall meet, so both estimators matter; the block shades part of the wall.
		const { scene } = await buildV1Scene([
			part('rough', pane, [1, 1], [0, 1.5, 0], flat),
			part('rough-2', pane, [0.3, 0.6], [0.8, 1.5, 0], flat),
			part('floor', floor, [2, 2], [0, 0, 0], flat),
			part('wall', wall, [2, 1], [0, 0.5, -1], [0, 0, 0]),
			part('block', block, [0.4, 0.4], [-0.3, 0.3, -0.6], [0, 0, 0]),
			part('mirror', mirror, [0.4, 0.4], [0.3, 0.6, 0.2], [-Math.PI / 3, 0, 0]),
		]);
		const areas = { floor: 4, wall: 2 };
		const dom = buildDomainForSensors(
			scene,
			Object.entries(areas).map(([id, areaM2]) => ({ occurrencePath: id, leafId: id, areaM2 })),
			radiometricCoupledUnits(),
		);
		const gloss = opaqueShading({ rho: [0.4, 0.3, 0.2], f0: [0.5, 0.4, 0.3], roughness: 0.45, metalness: 1 });
		const shading = new Map([
			[floor.uuid, gloss],
			[wall.uuid, gloss],
			[block.uuid, opaqueShading({ rho: [0.5, 0.5, 0.5] })],
			// Too smooth to gather from: photons keep what it reflects.
			[mirror.uuid, opaqueShading({ f0: [0.9, 0.9, 0.9], roughness: 0.2, metalness: 1 })],
		]);
		const admitted = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				cone: { kind: 'cone', direction: [0.2, 0.9, Math.sqrt(0.15)], angularRadius: 0.01 },
				irradiance: [90, 80, 60],
				calibration: 'exact-normal-irradiance',
			},
			{
				kind: 'distant',
				sourceId: 'faint',
				cone: { kind: 'cone', direction: [0.2, 0.9, Math.sqrt(0.15)], angularRadius: 0.01 },
				irradiance: [1e-4, 1e-4, 1e-4],
				calibration: 'exact-normal-irradiance',
			},
		]).admitted.filter(isGatheredSource);
		expect([...reflectedSourcesOf(admitted, shading.values())]).toEqual(['sun']);
		const source = admitted.find((entry) => entry.sourceId === 'sun')!;
		if (source.kind !== 'distant') throw new Error('unexpected source');
		const scan = gatherSheetsSteps(scene);
		let found = scan.next();
		while (!found.done) found = scan.next();
		const sheets = found.value;
		const spectral: ForwardSpectralConfig = {
			mode: 'hero-wavelength-bundle',
			laneCount: 8,
			spectralBasisId: 'basis',
			measureTag: 'radiometric-extensive',
		};
		const aperture = computeOpticalSceneAperture(scene);
		const green = (light: { payload: Parameters<typeof projectSpectralBundle>[0] }) =>
			projectSpectralBundle(light.payload)[1];
		// 1.5 million roots and 4,000 batches agree to 1.2 % on the wall and 3 % on the floor.
		const count = 60_000;
		const run = (gathersReflected: boolean) => {
			const recipe = {
				resolveSurfaceAddress: dom.resolveSurfaceAddress,
				spectral,
				gatheredSheets: [...sheets.byPath.keys()],
				gathersReflected,
			};
			const context: ForwardTransportContext = {
				scene,
				domain: dom.domain,
				plan: buildPlan(
					dom.snapshotKey,
					source,
					scene,
					shading,
					aperture,
					[{ replicateId: 'r0', randomizationId: 'rand-reflected', count }],
					recipe,
				),
				source,
				aperture,
				shading,
				coverageRevision: 'cov-1',
				...recipe,
			};
			return Array.from({ length: count }, (_, ordinal) => {
				const root = traceForwardRoot(context, 'r0', ordinal);
				expect(root.admissionIssues).toHaveLength(0);
				const light = { floor: 0, wall: 0 };
				for (const { address, payload } of root.rawHistory.sink) {
					if (!address || payload?.kind !== 'spectral-bundle') continue;
					light[address.occurrencePath.includes('floor') ? 'floor' : 'wall'] += green({ payload });
				}
				return light;
			});
		};
		const [before, after] = [run(false), run(true)];
		const stats = (values: readonly number[]) => {
			const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
			const spread = values.reduce((sum, v) => sum + (v - mean) ** 2, 0);
			return { mean, variance: spread / (values.length * (values.length - 1)) };
		};
		const surfaces = {
			floor: { normal: [0, 1, 0], from: [-1, 0, 1], u: [2, 0, 0], v: [0, 0, -2] },
			wall: { normal: [0, 0, 1], from: [-1, 0, -1], u: [2, 0, 0], v: [0, 1, 0] },
		} as const;
		for (const id of ['floor', 'wall'] as const) {
			const photons = stats(before.map((root, i) => root[id] - after[i]![id]));
			expect(photons.mean).toBeGreaterThan(0);
			// The mirror still sends its light by photon.
			if (id === 'floor') expect(after.some((root) => root[id] !== 0)).toBe(true);
			const { normal, from, u, v } = surfaces[id];
			// Each batch has its own lit points, so batches are independent.
			const gathered = stats(
				Array.from({ length: 300 }, (_, batch) => {
					const work = newGatherWork();
					const ctx = { scene, shading };
					const random = gatherStream(5, batch, 2, 0);
					const tracing = litPointsSteps(ctx, sheets, source, 64, random, work);
					let lit = tracing.next();
					while (!lit.done) lit = tracing.next();
					let light = 0;
					const draws = 64;
					for (let i = 0; i < draws; i++) {
						const [a, b] = [random(), random()];
						gatherReflected(
							ctx,
							sheets,
							source,
							lit.value,
							{
								position: from.map((x, c) => x + a * u[c]! + b * v[c]!) as unknown as [
									number,
									number,
									number,
								],
								normal: [...normal],
								positionError: 1e-7,
							},
							random,
							work,
							(lanes) => {
								light += green({ payload: lanes.payload('basis', 'radiometric-extensive') });
							},
						);
					}
					return (light / draws) * areas[id];
				}),
			);
			const error = Math.sqrt(photons.variance + gathered.variance);
			expect(error / photons.mean).toBeLessThan(0.2);
			expect(Math.abs(gathered.mean - photons.mean) / error).toBeLessThan(4);
		}
	}, 180_000);

	it('A10: shading-normal adjoint satisfies exact Veach reciprocity and rejects grazing leaks', () => {
		const ng: readonly [number, number, number] = [0, 0, 1];
		const thetaN = 0.25;
		const ns: readonly [number, number, number] = [Math.sin(thetaN), 0, Math.cos(thetaN)];
		const wo: readonly [number, number, number] = [0.2, 0.1, Math.sqrt(1 - 0.05)];
		const wi: readonly [number, number, number] = [-0.3, 0.2, Math.sqrt(1 - 0.13)];

		// Veach reciprocity: forwardAdjointCosine(wo, wi, ns, ng) / |ng·wi| == |ns·wo| / |ng·wo|
		const adj = forwardAdjointCosine(wo, wi, ns, ng)!;
		const cosShadIn = wo[0] * ns[0] + wo[1] * ns[1] + wo[2] * ns[2];
		const cosGeoIn = wo[2];
		const cosGeoOut = wi[2];
		expect(adj).toBeCloseTo((cosShadIn / cosGeoIn) * cosGeoOut, 12);

		// Matched normals reduce identically to |ns·wi|
		expect(forwardAdjointCosine(wo, wi, ng, ng)).toBeCloseTo(wi[2], 12);

		// Grazing degenerate direction rejected cleanly
		expect(forwardAdjointCosine([1, 0, 0], wi, ns, ng)).toBeNull();
	});

	it('A9 & C11: scores mixed receiver before selection, continues S onto black sensor (sensor > launch, exclusive balanced)', async () => {
		// Collimated beam (+z -> -z) hits smooth dielectric slab (S), then 45°-tilted mixed receiver 1
		// (metallic+diffuse), reflecting specularly onto black sensor 2 (rho=0, f0=0) at x = 2.0 facing -x.
		const glassMat = stableMaterial(
			createOpticalSolidMaterial(
				glassRecipe({ refraction: { kind: 'constant', ior: 1.0 } }), // matched-index S
			),
			'glass-mixed-entry',
		);
		const mixedMat = stableMaterial(new MeshStandardMaterial({ side: DoubleSide }), 'mixed-surface');
		const blackMat = stableMaterial(new MeshStandardMaterial({ side: DoubleSide }), 'black-surface');
		const { scene } = await buildV1Scene([
			{ geometry: new BoxGeometry(3, 3, 0.2), material: glassMat, at: [0, 0, 1.0], uuid: 'entry-s' },
			{
				geometry: new PlaneGeometry(3, 3),
				material: mixedMat,
				at: [0, 0, -1.0],
				rotation: [0, Math.PI / 4, 0], // normal points (+1/√2, 0, +1/√2), reflects -z beam to +x!
				uuid: 'mixed-1',
			},
			{
				geometry: new PlaneGeometry(6, 6),
				material: blackMat,
				at: [2.5, 0, -1.0],
				rotation: [0, -Math.PI / 2, 0], // faces -x toward mixed-1
				uuid: 'black-2',
			},
		]);
		const dom = buildDomainForSensors(scene, [
			{ occurrencePath: 'mixed-1', leafId: 'leaf-mixed', areaM2: 9 },
			{ occurrencePath: 'black-2', leafId: 'leaf-black', areaM2: 36 },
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
		const shading = new Map<string, SurfaceShading>([
			[
				mixedMat.uuid,
				opaqueShading({
					rho: [0.4, 0.4, 0.4],
					f0: [0.5, 0.5, 0.5],
					roughness: 0.15,
					metalness: 0.5,
				}),
			],
			[blackMat.uuid, opaqueShading({ rho: [0, 0, 0], f0: [0, 0, 0] })],
		]);
		const plan = buildPlan(
			dom.snapshotKey,
			src,
			scene,
			shading,
			computeOpticalSceneAperture(scene),
			[{ replicateId: 'r0', randomizationId: 'rand-mix', count: 2000 }],
			{
				opaqueProposalMode: 's-only-proposal',
				resolveSurfaceAddress: dom.resolveSurfaceAddress,
			},
		);

		let totalSensorPower = 0;
		let totalLaunchPower = 0;
		let maxBalanceErr = 0;
		let multiDepositRoots = 0;

		const ctx: ForwardTransportContext = {
			scene,
			domain: dom.domain,
			plan,
			source: src,
			aperture: computeOpticalSceneAperture(scene),
			shading,
			coverageRevision: 'cov-1',
			resolveSurfaceAddress: dom.resolveSurfaceAddress,
			spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
			opaqueProposalMode: 's-only-proposal',
		};

		const mixedPath = [...scene.occurrences.keys()].find(
			(path) => path === 'mixed-1' || path === JSON.stringify(['mesh', 'mixed-1']),
		)!;
		const attributedCtx: ForwardTransportContext = {
			...ctx,
			casterOccurrencePaths: [mixedPath],
		};
		let attributedCasterRoots = 0;
		for (let ord = 0; ord < 500; ord += 1) {
			const res = traceForwardRoot(attributedCtx, 'r0', ord);
			expect(res.closedRoot).not.toBeNull();
			if (res.firstCasterOccurrencePath !== undefined) {
				expect(res.firstCasterOccurrencePath).toBe(mixedPath);
				attributedCasterRoots += 1;
			}
			totalSensorPower += res.sensorPower;
			totalLaunchPower += res.exclusiveLedger.launchPower;
			maxBalanceErr = Math.max(maxBalanceErr, Math.abs(res.exclusiveLedger.balanceDifference));
			if (res.stats.deposits >= 2) {
				multiDepositRoots += 1;
				// Consecutive sensors on a single root can exceed launch power!
				expect(res.sensorPower).toBeGreaterThan(res.exclusiveLedger.launchPower);
			}
		}
		expect(multiDepositRoots).toBeGreaterThan(20);
		expect(attributedCasterRoots).toBeGreaterThan(20);
		expect(maxBalanceErr).toBeLessThan(1e-10);
		expect(totalSensorPower).toBeGreaterThan(0);
		expect(totalLaunchPower).toBeGreaterThan(0);
	});

	it('carries the reflection of a coat at its own small weight, through all the glass behind it', async () => {
		// A beam meets paint at 45°, and what the coat reflects crosses three panes of matched index.
		const paint = stableMaterial(new MeshStandardMaterial({ side: DoubleSide }), 'paint');
		const black = stableMaterial(new MeshStandardMaterial({ side: DoubleSide }), 'black');
		const pane = stableMaterial(
			createOpticalSolidMaterial(glassRecipe({ refraction: { kind: 'constant', ior: 1 } })),
			'pane',
		);
		const { scene } = await buildV1Scene([
			{
				geometry: new PlaneGeometry(3, 3),
				material: paint,
				at: [0, 0, 0],
				rotation: [0, Math.PI / 4, 0],
				uuid: 'wall',
			},
			...[3, 3.5, 4].map((x, i) => ({
				geometry: new BoxGeometry(0.1, 20, 20),
				material: pane,
				at: [x, 0, 0] as const,
				uuid: `pane-${i}`,
			})),
			{
				geometry: new PlaneGeometry(20, 20),
				material: black,
				at: [5, 0, 0],
				rotation: [0, -Math.PI / 2, 0],
				uuid: 'screen',
			},
		]);
		const { snapshotKey, domain, resolveSurfaceAddress } = buildDomainForSensors(scene, [
			{ occurrencePath: 'screen', leafId: 'leaf-screen', areaM2: 400 },
		]);
		const source = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [100, 100, 100],
				irradiancePower: 100,
			},
		]).admitted[0]!;
		const shading = new Map<string, SurfaceShading>([
			[
				paint.uuid,
				opaqueShading({ rho: [0.8, 0.8, 0.8], f0: [0.04, 0.04, 0.04], roughness: 0.2 }),
			],
			[black.uuid, opaqueShading()],
		]);
		const aperture = computeOpticalSceneAperture(scene);
		const count = 40_000;
		const arrivals = async (opaqueProposalMode?: OpaqueProposalMode) => {
			const options = { opaqueProposalMode, resolveSurfaceAddress };
			const ctx: ForwardTransportContext = {
				scene,
				domain,
				plan: buildPlan(
					snapshotKey,
					source,
					scene,
					shading,
					aperture,
					[{ replicateId: 'r0', randomizationId: 'coat', count }],
					options,
				),
				source,
				aperture,
				shading,
				coverageRevision: 'cov-1',
				spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
				...options,
			};
			const shares: number[] = [];
			for (let ordinal = 0; ordinal < count; ordinal++) {
				if (ordinal % 4000 === 0) await answerRunner();
				const { sensorPower, exclusiveLedger } = traceForwardRoot(ctx, 'r0', ordinal);
				shares.push(exclusiveLedger.launchPower > 0 ? sensorPower / exclusiveLedger.launchPower : 0);
			}
			const mean = shares.reduce((sum, share) => sum + share, 0) / count;
			const variance = shares.reduce((sum, share) => sum + (share - mean) ** 2, 0) / count;
			return { mean, error: Math.sqrt(variance / count), most: Math.max(...shares) };
		};
		const carried = await arrivals();
		const picked = await arrivals('label-after-direction');
		expect(picked.most).toBeGreaterThan(0.5);
		expect(carried.most).toBeLessThan(0.12);
		expect(carried.mean).toBeGreaterThan(0);
		expect(Math.abs(carried.mean - picked.mean)).toBeLessThan(
			4 * Math.hypot(carried.error, picked.error),
		);
		expect(carried.error).toBeLessThan(picked.error / 3);
	});

	it('A3 & I1: chunk invariance, exact gain recombination, global-mixture parity, clean cancellation & memory refusal', async () => {
		const glassMat = stableMaterial(
			createOpticalSolidMaterial(
				glassRecipe({ refraction: { kind: 'constant', ior: 1.0 } }),
			),
			'glass-chunk',
		);
		const sensorMat = stableMaterial(new MeshStandardMaterial({ side: DoubleSide }), 'sensor-chunk');
		const { scene } = await buildV1Scene([
			{ geometry: new BoxGeometry(4, 4, 0.2), material: glassMat, at: [0, 0, 0.5], uuid: 'pane-s' },
			{ geometry: new PlaneGeometry(4, 4), material: sensorMat, at: [0, 0, -1.0], uuid: 'sensor' },
		]);
		const dom = buildDomainForSensors(scene, [
			{ occurrencePath: 'sensor', leafId: 'leaf-s', areaM2: 16 },
		]);
		const aperture = computeOpticalSceneAperture(scene);
		const admitted = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'srcA',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [60, 60, 60],
				irradiancePower: 60,
			},
			{
				kind: 'distant',
				sourceId: 'srcB',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [40, 40, 40],
				irradiancePower: 40,
			},
		]);
		const shading = new Map([[sensorMat.uuid, opaqueShading()]]);
		const [srcA, srcB] = admitted.admitted;
		const planA = buildPlan(
			dom.snapshotKey,
			srcA!,
			scene,
			shading,
			aperture,
			[
				{ replicateId: 'r0', randomizationId: 'ra0', count: 2000 },
				{ replicateId: 'r1', randomizationId: 'ra1', count: 2000 },
			],
			{ resolveSurfaceAddress: dom.resolveSurfaceAddress },
		);
		const planB = buildPlan(
			dom.snapshotKey,
			srcB!,
			scene,
			shading,
			aperture,
			[
				{ replicateId: 'r0', randomizationId: 'rb0', count: 2000 },
				{ replicateId: 'r1', randomizationId: 'rb1', count: 2000 },
			],
			{ resolveSurfaceAddress: dom.resolveSurfaceAddress },
		);

		const makeTransport = (source: typeof srcA, plan: typeof planA): ForwardTransportContext => ({
			scene,
			domain: dom.domain,
			plan,
			source: source!,
			aperture,
			shading,
			coverageRevision: 'cov-1',
			resolveSurfaceAddress: dom.resolveSurfaceAddress,
			spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
		});

		// Store 1: single monolithic batch [0, 1000) per source/replicate
		const own1 = createOwnershipLedger(dom.snapshot, CEILINGS);
		const store1 = createRawMeasureStore({
			domain: dom.domain,
			ownership: own1,
			basisLayout: POWER_LAYOUT,
			plans: [planA, planB],
		});
		for (const [src, plan] of [
			[srcA, planA],
			[srcB, planB],
		] as const) {
			for (const rep of ['r0', 'r1']) {
				const r = executeForwardRange({
					transport: makeTransport(src, plan),
					ownership: own1,
					store: store1,
					snapshot: dom.snapshot,
					replicateId: rep,
					firstOrdinal: 0,
					count: 400,
					attemptId: `mono-${plan.sourceId}-${rep}`,
					memory: MEMORY_BUDGET,
				});
				expect(r.status).toBe('committed');
			}
		}

		// Store 2: chunked [0, 100) + [100, 300) + [300, 400) must be bit-identical
		const own2 = createOwnershipLedger(dom.snapshot, CEILINGS);
		const store2 = createRawMeasureStore({
			domain: dom.domain,
			ownership: own2,
			basisLayout: POWER_LAYOUT,
			plans: [planA, planB],
		});
		for (const [src, plan] of [
			[srcA, planA],
			[srcB, planB],
		] as const) {
			for (const rep of ['r0', 'r1']) {
				for (const [start, cnt] of [
					[0, 100],
					[100, 200],
					[300, 100],
				] as const) {
					const r = executeForwardRange({
						transport: makeTransport(src, plan),
						ownership: own2,
						store: store2,
						snapshot: dom.snapshot,
						replicateId: rep,
						firstOrdinal: start,
						count: cnt,
						attemptId: `chunk-${plan.sourceId}-${rep}-${start}`,
						memory: MEMORY_BUDGET,
					});
					expect(r.status).toBe('committed');
				}
			}
		}

		const read1 = store1.readRawMeasure({
			functional: { kind: 'power' },
			support: { kind: 'leaf', leafId: 'leaf-s' },
			sourceFilter: null,
			gains: { srcA: 1, srcB: 1 },
		});
		const read2 = store2.readRawMeasure({
			functional: { kind: 'power' },
			support: { kind: 'leaf', leafId: 'leaf-s' },
			sourceFilter: null,
			gains: { srcA: 1, srcB: 1 },
		});
		expect(read1.status).toBe('measured');
		expect(read2.status).toBe('measured');
		if (read1.status === 'measured' && read2.status === 'measured') {
			expect(read2.combinedDensity[0]).toBeCloseTo(read1.combinedDensity[0]!, 12);
		}

		// Exact gain recombination: 3 * qA + 0.5 * qB
		const readA = store1.readRawMeasure({
			functional: { kind: 'power' },
			support: { kind: 'leaf', leafId: 'leaf-s' },
			sourceFilter: null,
			gains: { srcA: 1, srcB: 0 },
		});
		const readB = store1.readRawMeasure({
			functional: { kind: 'power' },
			support: { kind: 'leaf', leafId: 'leaf-s' },
			sourceFilter: null,
			gains: { srcA: 0, srcB: 1 },
		});
		const readRecomb = store1.readRawMeasure({
			functional: { kind: 'power' },
			support: { kind: 'leaf', leafId: 'leaf-s' },
			sourceFilter: null,
			gains: { srcA: 3, srcB: 0.5 },
		});
		if (readA.status === 'measured' && readB.status === 'measured' && readRecomb.status === 'measured') {
			expect(readRecomb.combinedDensity[0]).toBeCloseTo(
				3 * readA.combinedDensity[0]! + 0.5 * readB.combinedDensity[0]!,
				11,
			);
		}

		// A3 Global-mixture control parity (P_A = 0.6, P_B = 0.4)
		const mix = runGlobalMixtureControl(
			[
				{
					sourceId: 'srcA',
					selectionProbability: 0.6,
					transport: makeTransport(srcA, planA),
					replicateId: 'r0',
					firstOrdinal: 0,
				},
				{
					sourceId: 'srcB',
					selectionProbability: 0.4,
					transport: makeTransport(srcB, planB),
					replicateId: 'r0',
					firstOrdinal: 0,
				},
			],
			2000,
		);
		expect(mix.ok).toBe(true);
		if (mix.ok) {
			const mixIrradiance = (mix.meanIncidentPowerByLeaf['leaf-s'] ?? 0) / 16;
			expect(Math.abs(mixIrradiance - 100) / 100).toBeLessThan(0.05);
		}

		// Clean mid-batch cancellation leaves zero partial commit & releases reservation
		const genBefore = store1.getGeneration();
		const cancelled = executeForwardRange({
			transport: makeTransport(srcA, planA),
			ownership: own1,
			store: store1,
			snapshot: dom.snapshot,
			replicateId: 'r0',
			firstOrdinal: 1000,
			count: 100,
			attemptId: 'cancel-test',
			memory: MEMORY_BUDGET,
			shouldCancel: (i) => i === 5,
		});
		expect(cancelled.status).toBe('cancelled');
		expect(store1.getGeneration()).toBe(genBefore);
		expect(own1.getStatus().activeReservationCount).toBe(0);

		// Over-ceiling memory budget refused before tracing
		const refused = executeForwardRange({
			transport: makeTransport(srcA, planA),
			ownership: own1,
			store: store1,
			snapshot: dom.snapshot,
			replicateId: 'r0',
			firstOrdinal: 1000,
			count: 100,
			attemptId: 'over-budget',
			memory: { ...MEMORY_BUDGET, stagingCpuBytes: 600 * 1024 * 1024 },
		});
		expect(refused.status).toBe('reservation-refused');
		expect(refused.stats.rootsTraced).toBe(0);
	}, 15_000);

	it('streams ordered ranges into the store with whole-commit parity, clean cancellation and verified replay', async () => {
		const sensorMat = stableMaterial(new MeshStandardMaterial({ side: DoubleSide }), 'sensor-ordered');
		const mirrorMat = stableMaterial(new MeshStandardMaterial({ side: DoubleSide }), 'mirror-ordered');
		const { scene } = await buildV1Scene([
			{
				geometry: new PlaneGeometry(3, 3),
				material: mirrorMat,
				at: [0, 0, -1],
				rotation: [0, Math.PI / 4, 0], // turns the -z beam to +x
				uuid: 'mirror-ordered',
			},
			{
				geometry: new PlaneGeometry(6, 6),
				material: sensorMat,
				at: [2.5, 0, -1],
				rotation: [0, -Math.PI / 2, 0], // faces the mirror
				uuid: 'sensor-ordered',
			},
		]);
		const dom = buildDomainForSensors(scene, [
			{ occurrencePath: 'sensor-ordered', leafId: 'leaf-ordered', areaM2: 36 },
		]);
		const aperture = computeOpticalSceneAperture(scene);
		const source = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [100, 100, 100],
				irradiancePower: 100,
			},
		]).admitted[0]!;
		const shading = new Map<string, SurfaceShading>([
			[sensorMat.uuid, opaqueShading({ rho: [0.5, 0.5, 0.5], f0: [0, 0, 0] })],
			[
				mirrorMat.uuid,
				opaqueShading({ rho: [0, 0, 0], f0: [0.9, 0.9, 0.9], roughness: 0, metalness: 1 }),
			],
		]);
		const { resolveSurfaceAddress } = dom;
		const plan = buildPlan(
			dom.snapshotKey,
			source,
			scene,
			shading,
			aperture,
			[{ replicateId: 'r0', randomizationId: 'rand-0', count: 512 }],
			{ resolveSurfaceAddress },
		);
		const transport: ForwardTransportContext = {
			scene,
			domain: dom.domain,
			plan,
			source,
			aperture,
			shading,
			coverageRevision: 'cov-1',
			resolveSurfaceAddress,
			spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
		};
		const open = (orderedPrefix: boolean) => {
			const ownership = createOwnershipLedger(dom.snapshot, CEILINGS);
			const store = createRawMeasureStore({
				domain: dom.domain,
				ownership,
				basisLayout: POWER_LAYOUT,
				plans: [plan],
				orderedPrefix,
				...(orderedPrefix
					? {
							replayOrderedBlock: (block: {
								readonly replicateId: string;
								readonly firstOrdinal: number;
								readonly count: number;
							}) =>
								Array.from(
									{ length: block.count },
									(_, i) =>
										traceForwardRoot(transport, block.replicateId, block.firstOrdinal + i).rawHistory,
								),
						}
					: {}),
			});
			const request = (firstOrdinal: number, attemptId: string) => ({
				transport,
				ownership,
				store,
				snapshot: dom.snapshot,
				replicateId: 'r0',
				firstOrdinal,
				count: 256,
				attemptId,
				memory: budgetForStore(store, transport, 'r0', 256),
			});
			const read = () => {
				const result = store.readRawMeasure({
					functional: { kind: 'power' },
					support: { kind: 'leaf', leafId: 'leaf-ordered' },
					sourceFilter: null,
					gains: { sun: 1 },
				});
				if (result.status !== 'measured') throw new Error(result.status);
				return result.combinedDensity[0]!;
			};
			return { ownership, store, request, read };
		};
		const whole = open(false);
		const ordered = open(true);
		for (const first of [0, 256]) {
			expect(executeForwardRange(whole.request(first, `w${first}`)).status).toBe('committed');

			// Stopping at the last checkpoint, when every root is already admitted, commits nothing.
			const generation = ordered.store.getGeneration();
			let checkpoints = 0;
			const cancelled = await executeForwardRangeCooperative(
				ordered.request(first, `c${first}`),
				async () => ++checkpoints < 34,
			);
			expect(cancelled.status).toBe('cancelled');
			expect(cancelled.stats.rootsTraced).toBe(256);
			expect(ordered.store.getGeneration()).toBe(generation);
			expect(ordered.ownership.getStatus().activeReservationCount).toBe(0);

			const committed = await executeForwardRangeCooperative(
				ordered.request(first, `o${first}`),
				async () => true,
			);
			expect(committed.status).toBe('committed');
		}
		expect(whole.read()).toBeGreaterThan(0);
		expect(ordered.read()).toBe(whole.read());

		const replayed = executeForwardRange(ordered.request(0, 'again'));
		expect(replayed.status === 'committed' && replayed.commit).toMatchObject({
			ok: true,
			idempotentDuplicate: true,
			committedCount: 0,
		});
		expect(ordered.read()).toBe(whole.read());
	}, 15_000);

	it('A4 & Stage 1 contract controls: calibrated full-domain spectral transport, unshaded refusal and bounded truncation provisionality', async () => {
		const cauchyGlass = stableMaterial(
			createOpticalSolidMaterial(
				glassRecipe({ refraction: { kind: 'cauchy', a: 1.5, b: 0.015, unit: 'micrometre' } }),
			),
			'glass-spectral',
		);
		const sensorMat = stableMaterial(
			new MeshStandardMaterial({ side: DoubleSide }),
			'sensor-spectral',
		);
		const { scene } = await buildV1Scene([
			{ geometry: new BoxGeometry(4, 4, 1), material: cauchyGlass, at: [0, 0, 0], uuid: 'cauchy-slab' },
			{ geometry: new PlaneGeometry(4, 4), material: sensorMat, at: [0, 0, -1.5], uuid: 'spec-sensor' },
		]);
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
		const spectralUnits = radiometricCoupledUnits();
		const snapshot = createAcceptedSnapshot({
			identityVersion: 1,
			epoch: { project: 'g4-stage2a', source: 1, assets: 0, acceptance: 1 },
			acceptedRevision: { projectId: 'g4-stage2a-spec', revisionId: 'rev-1' },
			session: { id: 'sess-1', epoch: 1 },
			pins: [{ key: 'scene-pin', expectedDigest: 'sha256:aaa', actualDigest: 'sha256:aaa' }],
			contentDigests: [{ key: 'world', digest: 'sha256:bbb' }],
			units: fieldUnits(spectralUnits),
			participants,
			coverage: { revision: 'cov-1', contactRevision: 'con-1', complete: true, errors: [] },
		});
		const snapshotKey = acceptedSnapshotKey(snapshot);
		const sensorOcc = [...scene.occurrences.entries()].find(([p]) =>
			p.includes('spec-sensor'),
		)!;
		const domain = createAcceptedDomain(snapshot, {
			identityVersion: 1,
			partitionGeneration: 'part-spec',
			snapshotKey,
			coverageRevision: 'cov-1',
			contactRevision: 'con-1',
			leaves: [
				{
					leafId: 'leaf-spec',
					domainKey: 'world',
					occurrencePath: sensorOcc[0],
					meshRevision: sensorOcc[1].mesh.data.key,
					side: 'front',
					component: 'c0',
					chart: { kind: 's1-chart', chartId: 'leaf-spec' },
					bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
					geometricAreaM2: 16,
					coveredAreaM2: 16,
					supportErrorM2: 0,
					coverageStatus: 'supported',
				},
			],
		});
		const src = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun-spec',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [100, 100, 100],
			},
		]).admitted[0]!;
		const specAperture = computeOpticalSceneAperture(scene);
		const spectralCfg: ForwardSpectralConfig = {
			mode: 'hero-wavelength-bundle',
			laneCount: 1,
			spectralBasisId: 'cie-1931-2deg-smooth-v1',
			measureTag: 'radiometric-extensive',
		};
		const specShading = new Map([[sensorMat.uuid, opaqueShading()]]);
		const resolveAddr = admitForwardSurfaceResolver({
			coverageRevision: 'cov-1',
			default: { kind: 'excluded', reason: 'non-sensor-surface' },
			rules: [
				{
					match: { occurrencePath: sensorOcc[0]! },
					result: { kind: 's1-chart', chartId: 'leaf-spec', u: 0.5, v: 0.5, domainKey: 'world' },
				},
			],
		});
		const specRecipe = deriveForwardProducerRecipe({
			source: src,
			aperture: specAperture,
			scene,
			shading: specShading,
			resolveSurfaceAddress: resolveAddr,
			spectral: spectralCfg,
		});
		const plan = createSamplingPlan({
			identityVersion: 1,
			recipeVersion: 1,
			dimensionMapVersion: 1,
			branchMapVersion: 1,
			snapshotKey,
			measurementEpoch: 'meas-spec',
			sourceId: 'sun-spec',
			units: spectralUnits,
			spectralSampling: {
				kind: 'hero-wavelength-bundle',
				minNm: 380,
				maxNm: 780,
				laneCount: 1
			},
			baseGain: 1,
			shapeKey: 'shape-1',
			spectrumKey: 'flat-white',
			mediumKey: 'air',
			physicalRecipeKey: specRecipe.physicalRecipeKey,
			samplingRecipeKey: specRecipe.samplingRecipeKey,
			pdfFamily: specRecipe.pdfFamily,
			proposalEpoch: 'prop-0',
			proposalKeys: [specRecipe.proposalKey],
			proposalOrigin: { kind: 'analytic-fixed' },
			designKind: 'per-source-complete',
			purpose: 'estimation',
			designEpoch: 'design-spec',
			replicates: [{ replicateId: 'r0', randomizationId: 'rand-spec' }],
			plannedIntervals: [
				{
					replicateId: 'r0',
					sequenceId: 'seq-0',
					firstOrdinal: 0,
					count: 1000,
					samplingLaw: { kind: 'iid', lawKey: 'iid-v1' },
				},
			],
		});
			const spectralLayout = createBasisLayout({
			layoutVersion: 1,
			dimension: 4,
			channels: [
				{ id: 'wR', kind: 'signed-dual', signed: true, unit: 'W' },
				{ id: 'wG', kind: 'signed-dual', signed: true, unit: 'W' },
				{ id: 'wB', kind: 'signed-dual', signed: true, unit: 'W' },
				{ id: 'power', kind: 'power', signed: false, unit: 'W' },
			],
		});
		const own = createOwnershipLedger(snapshot, CEILINGS);
		const store = createRawMeasureStore({
			domain,
			ownership: own,
			basisLayout: spectralLayout,
			plans: [plan],
			spectralDualMap: (nm) => projection(nm),
		});
		const exec = executeForwardRange({
			transport: {
				scene,
				domain,
				plan,
				source: src,
				aperture: computeOpticalSceneAperture(scene),
				shading: new Map([[sensorMat.uuid, opaqueShading()]]),
				coverageRevision: 'cov-1',
				resolveSurfaceAddress: resolveAddr,
				spectral: {
					mode: 'hero-wavelength-bundle',
					laneCount: 1,
					spectralBasisId: 'cie-1931-2deg-smooth-v1',
					measureTag: 'radiometric-extensive',
				},
			},
			ownership: own,
			store,
			snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 500,
			attemptId: 'spec-run',
			memory: MEMORY_BUDGET,
		});
		expect(exec.status).toBe('committed');
		expect(
			Math.abs(exec.stats.exclusiveLedger.balanceDifference) /
				Math.max(1, exec.stats.exclusiveLedger.launchPower),
		).toBeLessThan(1e-12);

		// Negative control 1: unshaded opaque sensor produces unresolved root refused by commitRange
		const unshadedRecipe = deriveForwardProducerRecipe({
			source: src,
			aperture: specAperture,
			scene,
			shading: new Map(),
			resolveSurfaceAddress: resolveAddr,
			spectral: spectralCfg,
		});
		const unshadedPlan = createSamplingPlan({
			...plan.getSpec(),
			physicalRecipeKey: unshadedRecipe.physicalRecipeKey,
			samplingRecipeKey: unshadedRecipe.samplingRecipeKey,
			pdfFamily: unshadedRecipe.pdfFamily,
			proposalKeys: [unshadedRecipe.proposalKey],
		});
		const unshadedOwn = createOwnershipLedger(snapshot, CEILINGS);
		const unshadedStore = createRawMeasureStore({
			domain,
			ownership: unshadedOwn,
			basisLayout: spectralLayout,
			plans: [unshadedPlan],
			spectralDualMap: (nm) => projection(nm),
		});
		const unshadedExec = executeForwardRange({
			transport: {
				scene,
				domain,
				plan: unshadedPlan,
				source: src,
				aperture: specAperture,
				shading: new Map(), // missing sensorMat!
				coverageRevision: 'cov-1',
				resolveSurfaceAddress: resolveAddr,
				spectral: spectralCfg,
			},
			ownership: unshadedOwn,
			store: unshadedStore,
			snapshot,
			replicateId: 'r0',
			firstOrdinal: 500,
			count: 100,
			attemptId: 'unshaded-refusal',
			memory: MEMORY_BUDGET,
		});
		expect(unshadedExec.status).toBe('commit-refused');
		expect(unshadedExec.stats.unresolvedRoots).toBeGreaterThan(0);
		expect(unshadedExec.stats.exclusiveLedger.omittedMassBound).toBeGreaterThan(0);

		// Negative control 2: maxBounces = 1 truncates glass traversal -> refused without allowBoundedTruncation
		const truncLimits: Partial<ForwardTransportLimits> = {
			maxBounces: 1,
			allowBoundedTruncation: false,
		};
		const truncRecipe = deriveForwardProducerRecipe({
			source: src,
			aperture: specAperture,
			scene,
			shading: specShading,
			resolveSurfaceAddress: resolveAddr,
			spectral: spectralCfg,
			limits: truncLimits,
		});
		const truncPlan = createSamplingPlan({
			...plan.getSpec(),
			physicalRecipeKey: truncRecipe.physicalRecipeKey,
			samplingRecipeKey: truncRecipe.samplingRecipeKey,
			pdfFamily: truncRecipe.pdfFamily,
			proposalKeys: [truncRecipe.proposalKey],
		});
		const truncOwn = createOwnershipLedger(snapshot, CEILINGS);
		const truncStore = createRawMeasureStore({
			domain,
			ownership: truncOwn,
			basisLayout: spectralLayout,
			plans: [truncPlan],
			spectralDualMap: (nm) => projection(nm),
		});
		const truncTransport: ForwardTransportContext = {
			scene,
			domain,
			plan: truncPlan,
			source: src,
			aperture: specAperture,
			shading: new Map([[sensorMat.uuid, opaqueShading()]]),
			coverageRevision: 'cov-1',
			resolveSurfaceAddress: resolveAddr,
			spectral: spectralCfg,
			limits: truncLimits,
		};
		const truncExec = executeForwardRange({
			transport: truncTransport,
			ownership: truncOwn,
			store: truncStore,
			snapshot,
			replicateId: 'r0',
			firstOrdinal: 600,
			count: 100,
			attemptId: 'trunc-refusal',
			memory: budgetForStore(truncStore, truncTransport, 'r0', 100),
		});
		expect(truncExec.status).toBe('commit-refused');
		expect(truncExec.stats.truncatedRoots).toBeGreaterThan(0);
		expect(truncExec.stats.exclusiveLedger.omittedMassBound).toBeGreaterThan(0);
	});

	it('A4: folds grazing internal dielectric reflections into one outer bounce step without truncating closed histories', async () => {
		const glassMat = stableMaterial(
			createOpticalSolidMaterial(
				glassRecipe({ transmittance: [1, 1, 1], roughness: 0, refraction: { kind: 'constant', ior: 1.5 } }),
			),
			'glass-rod',
		);
		const sensorMat = stableMaterial(new MeshStandardMaterial({ side: DoubleSide }), 'sensor-rod');
		const { scene } = await buildV1Scene([
			{ geometry: new BoxGeometry(0.04, 0.04, 1), material: glassMat, at: [0, 0, 0.5], uuid: 'rod' },
			{
				geometry: new PlaneGeometry(2, 2),
				material: sensorMat,
				at: [0, 0, 1.2],
				rotation: [0, Math.PI, 0],
				uuid: 'sensor-rod-plane',
			},
		]);
		const { snapshot, snapshotKey, domain, resolveSurfaceAddress } = buildDomainForSensors(scene, [
			{ occurrencePath: 'sensor-rod-plane', leafId: 'leaf-rod', areaM2: 4 },
		]);
		const aperture = computeOpticalSceneAperture(scene);
		const emitted = admitForwardSources([
			{
				kind: 'rect',
				sourceId: 'rod-lamp',
				emitter: { kind: 'rect', center: [0, 0, -0.001], u: [0.02, 0, 0], v: [0, 0.02, 0] },
				radiance: [1, 1, 1],
				radiancePower: 1,
				shadow: true,
			},
		]).admitted[0]!;
		const shading = new Map<string, SurfaceShading>([
			[sensorMat.uuid, opaqueShading({ rho: [0, 0, 0], f0: [0, 0, 0] })],
		]);
		const limits: Partial<ForwardTransportLimits> = { maxBounces: 16, rouletteStartBounce: 4 };
		const plan = buildPlan(
			snapshotKey,
			emitted,
			scene,
			shading,
			aperture,
			[{ replicateId: 'r0', randomizationId: 'rand-rod', count: 256 }],
			{ limits, resolveSurfaceAddress },
		);
		const ownership = createOwnershipLedger(snapshot, CEILINGS);
		const store = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: POWER_LAYOUT,
			plans: [plan],
		});
		const transport: ForwardTransportContext = {
			scene,
			domain,
			plan,
			source: emitted,
			aperture,
			shading,
			coverageRevision: 'cov-1',
			resolveSurfaceAddress,
			spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
			limits,
		};
		const exec = executeForwardRange({
			transport,
			ownership,
			store,
			snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 256,
			attemptId: 'rod-fold',
			memory: budgetFor(256, 16, 1, 4),
		});
		expect(exec.status).toBe('committed');
		expect(exec.stats.truncatedRoots).toBe(0);
		expect(exec.stats.rootsAdmitted).toBe(256);
		expect(exec.stats.deposits).toBeGreaterThan(0);
		expect(
			Math.abs(exec.stats.exclusiveLedger.balanceDifference) /
				Math.max(1, exec.stats.exclusiveLedger.launchPower),
		).toBeLessThan(1e-12);
	});
});
