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
	computeForwardRangeMemoryBoundsForStore,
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
import { evaluateForwardSkyField } from '$lib/render/g4/forward-emission';
import {
	admitForwardSources,
	type AdmittedForwardSource,
} from '$lib/render/g4/forward-source-admission';
import {
	admitForwardSurfaceResolver,
	type ForwardSurfaceResolver,
} from '$lib/render/g4/forward-receiver-resolver';
import {
	deriveForwardProducerRecipe,
	traceForwardRoot,
	validateForwardProducerBinding,
	validatedForwardTransportContextFor,
	type ForwardSpectralConfig,
	type ForwardTransportContext,
	type ForwardTransportLimits,
} from '$lib/render/g4/forward-transport';
import { createRawMeasureStore } from '$lib/render/g4/measure-store';
import { createOwnershipLedger } from '$lib/render/g4/ownership';
import { createSamplingPlan, type SamplingLaw } from '$lib/render/g4/sampling-plan';
import { createAcceptedSnapshot, acceptedSnapshotKey } from '$lib/render/g4/snapshot';
import { createBasisLayout, type SourceUnits } from '$lib/render/g4/units';
import { fieldUnits, radiometricCoupledUnits, radiometricRgbUnits, rgbPlusPowerBasis } from './g4-fixtures';

const CEILINGS = { cpu: 512 * 1024 * 1024, gpu: 64 * 1024 * 1024 } as const;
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

const budgetForStore = (
	store: ReturnType<typeof createRawMeasureStore>,
	transport: ForwardTransportContext,
	replicateId: string,
	count: number,
	ceilings = CEILINGS,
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
		source?: AdmittedForwardSource;
		shading?: ReadonlyMap<string, SurfaceShading>;
		sourceId?: string;
		baseGain?: number;
		samplingLaw?: SamplingLaw;
		spectral?: ForwardSpectralConfig;
		spectralSampling?: { kind: 'hero-wavelength-bundle'; minNm: number; maxNm: number; laneCount: number };
		opaqueProposalMode?: OpaqueProposalMode;
		limits?: Partial<ForwardTransportLimits>;
		count?: number;
		replicates?: readonly { readonly replicateId: string; readonly randomizationId: string; readonly count: number }[];
		proposalKeys?: readonly string[];
		resolveSurfaceAddress?: ForwardSurfaceResolver;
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
	const aperture = computeOpticalSceneAperture(scene);
	const defaultResolver = admitForwardSurfaceResolver({
		coverageRevision: 'cov-1',
		default: { kind: 'excluded', reason: 'non-sensor-surface' },
		rules: [...sensorMap].map(([occurrencePath, leafId]) => ({
			match: { occurrencePath },
			result: { kind: 's1-chart' as const, chartId: leafId, u: 0.5, v: 0.5, domainKey: 'world' },
		})),
	});
	const resolveSurfaceAddress = planOver.resolveSurfaceAddress ?? defaultResolver;
	const derivedRecipe = planOver.source
		? deriveForwardProducerRecipe({
				source: planOver.source,
				aperture,
				scene,
				shading: planOver.shading ?? new Map(),
				resolveSurfaceAddress,
				spectral:
					planOver.spectral ??
					(planOver.spectralSampling
						? {
								mode: 'hero-wavelength-bundle',
								laneCount: 1,
								spectralBasisId: 'cie-1931-2deg-smooth-v1',
								measureTag: 'radiometric-extensive',
							}
						: { mode: 'rgb-control', powerBasis: 'calibrated-W' }),
				opaqueProposalMode: planOver.opaqueProposalMode,
				limits: planOver.limits,
			})
		: null;
	const repList = planOver.replicates ?? [
		{ replicateId: 'r0', randomizationId: 'rand-0', count: planOver.count ?? 1000 },
	];
	const plan = createSamplingPlan({
		identityVersion: 1,
		recipeVersion: 1,
		dimensionMapVersion: 1,
		branchMapVersion: 1,
		snapshotKey,
		measurementEpoch: 'meas-1',
		sourceId: planOver.sourceId ?? planOver.source?.sourceId ?? 'sun',
		units,
		...(planOver.spectralSampling ? { spectralSampling: planOver.spectralSampling } : {}),
		baseGain: planOver.baseGain ?? planOver.source?.storedGain ?? 1,
		shapeKey: 'shape-1',
		spectrumKey: 'spec-1',
		mediumKey: 'air',
		physicalRecipeKey: derivedRecipe?.physicalRecipeKey ?? 'phys-1',
		samplingRecipeKey: derivedRecipe?.samplingRecipeKey ?? 'samp-1',
		pdfFamily: derivedRecipe?.pdfFamily ?? 'g4-forward-transport/v1',
		proposalEpoch: 'prop-0',
		proposalKeys: planOver.proposalKeys ?? (derivedRecipe ? [derivedRecipe.proposalKey] : ['p0']),
		proposalOrigin: { kind: 'analytic-fixed' },
		designKind: 'per-source-complete',
		purpose: 'estimation',
		designEpoch: 'design-1',
		replicates: repList.map((r) => ({ replicateId: r.replicateId, randomizationId: r.randomizationId })),
		plannedIntervals: repList.map((r) => ({
			replicateId: r.replicateId,
			sequenceId: `seq-${r.replicateId}`,
			firstOrdinal: 0,
			count: r.count,
			samplingLaw: planOver.samplingLaw ?? { kind: 'iid', lawKey: 'iid-v1' },
		})),
	});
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
	it('P1 Producer identity: unconditionally binds actual physical emitter contents, implemented proposals and sampling law to SamplingPlan', async () => {
		const sensorMat = new MeshStandardMaterial({ side: DoubleSide });
		const { scene } = await buildV1Scene([
			{ geometry: new PlaneGeometry(4, 4), material: sensorMat, at: [0, 0, -1], uuid: 's1' },
		]);
		const units = radiometricRgbUnits();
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
		// Same-ID, same-gain, same-plan physical emitter substitutions (no caller expected strings!)
		const srcSubstIrradiance = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun-a',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [25, 10, 10],
				irradiancePower: 10,
				storedGain: 2,
			},
		]).admitted[0]!;
		const srcSubstDirection = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun-a',
				cone: { kind: 'cone', direction: [0, 0.1, Math.sqrt(0.99)], angularRadius: 0 },
				irradiance: [10, 10, 10],
				irradiancePower: 10,
				storedGain: 2,
			},
		]).admitted[0]!;
		const srcSubstKind = admitForwardSources([
			{
				kind: 'rect',
				sourceId: 'sun-a',
				emitter: { kind: 'rect', center: [0, 0, 2], u: [1, 0, 0], v: [0, 1, 0] },
				radiance: [10, 10, 10],
				radiancePower: 10,
				storedGain: 2,
			},
		]).admitted[0]!;

		const baseShading = new Map([[sensorMat.uuid, opaqueShading()]]);
		const rig = buildRig(scene, units, [{ uuid: 's1', leafId: 'leaf-1', areaM2: 16 }], {
			source: srcRight,
			shading: baseShading,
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
		const baseCtx: ForwardTransportContext = {
			scene,
			domain: rig.domain,
			plan: rig.plan,
			source: srcRight,
			aperture: computeOpticalSceneAperture(scene),
			shading: baseShading,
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

		// Second OpticalScene with moved sensor (same epoch) and with different epoch
		const { scene: movedScene } = await buildV1Scene([
			{ geometry: new PlaneGeometry(4, 4), material: sensorMat, at: [0, 0, -2], uuid: 's1' },
		]);
		const epochMesh = new Mesh(new PlaneGeometry(4, 4), sensorMat);
		epochMesh.uuid = 's1';
		epochMesh.position.set(0, 0, -1);
		epochMesh.updateMatrixWorld();
		const capturedEpoch2 = await createOpticalCapture()(
			[epochMesh],
			{ project: 'g4-closeout', source: 2, assets: 0, acceptance: 1 },
			null,
		);
		const epoch2Scene = new OpticalScene();
		epoch2Scene.install(capturedEpoch2.update);

		for (const [over, expectedReason] of [
			[{ source: srcWrongId }, 'source-id-mismatch'],
			[{ source: srcWrongGain }, 'stored-gain-mismatch'],
			[{ source: srcSubstIrradiance }, 'physical-recipe-mismatch'],
			[{ source: srcSubstDirection }, 'physical-recipe-mismatch'],
			[{ source: srcSubstKind }, 'physical-recipe-mismatch'],
			[{ opaqueProposalMode: 'label-after-direction' }, 'sampling-recipe-mismatch'],
			[{ opaqueProposalMode: 'full-mixture' }, 'sampling-recipe-mismatch'],
			[{ limits: { maxBounces: 8 } }, 'sampling-recipe-mismatch'],
			[{ proposalId: 'spoofed-proposal' }, 'proposal-mismatch'],
			// Passive transport-input substitutions under unchanged measurement identity
			[{ shading: new Map([[sensorMat.uuid, opaqueShading({ rho: [0.4, 0.4, 0.4] })]]) }, 'physical-recipe-mismatch'],
			[
				{
					fog: [
						{
							id: 'fog-subst',
							center: [0, 0, 0],
							halfSize: [2, 2, 2],
							yaw: 0,
							density: 0.2,
							albedo: [0.5, 0.5, 0.5],
							g: 0,
						},
					],
				},
				'physical-recipe-mismatch',
			],
			[
				{
					weather: {
						layer: {
							base: 100,
							top: 200,
							coverage: 0.5,
							opticalDepth: 2,
							originX: 0,
							originZ: 0,
							phaseX: 0,
							phaseZ: 0,
							seed: 1,
							precipitation: 0,
						},
						bodies: [],
						sky: [1, 1, 1],
						ground: [0.1, 0.1, 0.1],
					},
				},
				'physical-recipe-mismatch',
			],
			[
				{
					rectEmitters: [
						{ kind: 'rect', center: [0, 0, 0], u: [0.5, 0, 0], v: [0, 0.5, 0] },
					],
				},
				'physical-recipe-mismatch',
			],
			[{ scene: movedScene }, 'scene-snapshot-mismatch'],
			[{ scene: epoch2Scene }, 'scene-epoch-mismatch'],
		] as const) {
			const res = run(over, `refuse-${expectedReason}-${Math.random()}`);
			expect(res.status, expectedReason).toBe('producer-refused');
			if (res.status === 'producer-refused') expect(res.reason).toContain(expectedReason);
			expect(res.stats.rootsTraced).toBe(0);
		}

		// Sky substitution agreeing at all 6 cardinal probes (±X, ±Y, ±Z) but differing off-axis
		const cols = 8;
		const rows = 4;
		const rgbA = new Array<number>(cols * rows * 3).fill(1);
		const powerA = new Array<number>(cols * rows).fill(1);
		const rgbB = [...rgbA];
		const powerB = [...powerA];
		// Mutate off-axis cell (col=1, row=1): never hit by ±X, ±Y, ±Z!
		const offAxisCell = 1 * cols + 1;
		rgbB[offAxisCell * 3] = 9;
		rgbB[offAxisCell * 3 + 1] = 2;
		rgbB[offAxisCell * 3 + 2] = 0.5;
		powerB[offAxisCell] = 4;
		const skyA = admitForwardSources([
			{
				kind: 'sky',
				sourceId: 'sky-1',
				storedGain: 1,
				field: { kind: 'lat-long-grid', columns: cols, rows, rgb: rgbA, power: powerA },
			},
		]).admitted[0]!;
		const skyB = admitForwardSources([
			{
				kind: 'sky',
				sourceId: 'sky-1',
				storedGain: 1,
				field: { kind: 'lat-long-grid', columns: cols, rows, rgb: rgbB, power: powerB },
			},
		]).admitted[0]!;
		expect(skyA.kind === 'sky' && skyB.kind === 'sky').toBe(true);
		if (skyA.kind === 'sky' && skyB.kind === 'sky') {
			for (const probe of [
				[1, 0, 0],
				[-1, 0, 0],
				[0, 1, 0],
				[0, -1, 0],
				[0, 0, 1],
				[0, 0, -1],
			] as const) {
				expect(evaluateForwardSkyField(skyA.field, probe)).toEqual(
					evaluateForwardSkyField(skyB.field, probe),
				);
			}
		}
		const skyRig = buildRig(scene, units, [{ uuid: 's1', leafId: 'leaf-1', areaM2: 16 }], {
			source: skyA,
			shading: baseShading,
			sourceId: 'sky-1',
			baseGain: 1,
		});
		const skyOwn = createOwnershipLedger(skyRig.snapshot, CEILINGS);
		const skyStore = createRawMeasureStore({
			domain: skyRig.domain,
			ownership: skyOwn,
			basisLayout: POWER_LAYOUT,
			plans: [skyRig.plan],
		});
		const skySubst = executeForwardRange({
			transport: {
				...baseCtx,
				domain: skyRig.domain,
				plan: skyRig.plan,
				source: skyB,
			},
			ownership: skyOwn,
			store: skyStore,
			snapshot: skyRig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 10,
			attemptId: 'sky-offaxis-subst',
			memory: budgetFor(10),
		});
		expect(skySubst.status).toBe('producer-refused');
		if (skySubst.status === 'producer-refused') {
			expect(skySubst.reason).toContain('physical-recipe-mismatch');
		}
		expect(skySubst.stats.rootsTraced).toBe(0);

		// Opaque closure-only sky (no complete field data) MUST be explicitly withheld!
		const opaqueSkyReport = admitForwardSources([
			{
				kind: 'sky',
				sourceId: 'sky-opaque',
				storedGain: 1,
			},
		]);
		expect(opaqueSkyReport.admitted).toHaveLength(0);
		expect(opaqueSkyReport.withheldSources[0]?.reason).toBe('unverifiable-sky-identity');
		const opaqueSky = { ...skyA, field: null } as unknown as AdmittedForwardSource;
		expect(() =>
			deriveForwardProducerRecipe({
				source: opaqueSky,
				aperture: computeOpticalSceneAperture(scene),
				scene,
				shading: baseShading,
				spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
			}),
		).toThrow('unverifiable-sky-identity');
		const opaqueSkyExec = executeForwardRange({
			transport: {
				...baseCtx,
				domain: skyRig.domain,
				plan: skyRig.plan,
				source: opaqueSky,
			},
			ownership: skyOwn,
			store: skyStore,
			snapshot: skyRig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 10,
			attemptId: 'sky-opaque-refuse',
			memory: budgetFor(10),
		});
		expect(opaqueSkyExec.status).toBe('producer-refused');
		if (opaqueSkyExec.status === 'producer-refused') {
			expect(opaqueSkyExec.reason).toContain('unverifiable-sky-identity');
		}
		expect(opaqueSkyExec.stats.rootsTraced).toBe(0);

		// Unsupported sampling laws (rqmc-prefix & mixture) refused before tracing
		for (const law of [
			{ kind: 'rqmc-prefix', lawKey: 'sobol-v1', scrambleKind: 'owens' } as const,
			{ kind: 'mixture', lawKey: 'mix-v1', componentKeys: ['a', 'b'] } as const,
		]) {
			const lawRig = buildRig(scene, units, [{ uuid: 's1', leafId: 'leaf-1', areaM2: 16 }], {
				source: srcRight,
				shading: baseShading,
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
		Object.defineProperty(matchedPane, 'uuid', { value: 'p1-physical-units-pane' });
		const sensorMat = new MeshStandardMaterial({ side: DoubleSide });
		Object.defineProperty(sensorMat, 'uuid', { value: 'p1-physical-units-sensor' });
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
		const srcNoPower = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [100, 0, 0],
			},
		]).admitted[0]!;
		const unitShading = new Map([[sensorMat.uuid, opaqueShading()]]);
		const noPowerRig = buildRig(scene, rgbUnits, [{ uuid: 's-unit', leafId: 'leaf-u', areaM2: 16 }], {
			source: srcNoPower,
			shading: unitShading,
		});
		const ownNoPower = createOwnershipLedger(noPowerRig.snapshot, CEILINGS);
		const storeNoPower = createRawMeasureStore({
			domain: noPowerRig.domain,
			ownership: ownNoPower,
			basisLayout: POWER_LAYOUT,
			plans: [noPowerRig.plan],
		});
		const refusedNoPower = executeForwardRange({
			transport: {
				scene,
				domain: noPowerRig.domain,
				plan: noPowerRig.plan,
				source: srcNoPower,
				aperture: computeOpticalSceneAperture(scene),
				shading: new Map([[sensorMat.uuid, opaqueShading()]]),
				coverageRevision: 'cov-1',
				resolveSurfaceAddress: noPowerRig.resolveSurfaceAddress,
				spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
			},
			ownership: ownNoPower,
			store: storeNoPower,
			snapshot: noPowerRig.snapshot,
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
		const rgbRig = buildRig(scene, rgbUnits, [{ uuid: 's-unit', leafId: 'leaf-u', areaM2: 16 }], {
			source: srcColouredRgb,
			shading: unitShading,
			count: 4000,
		});
		const ownRgb = createOwnershipLedger(rgbRig.snapshot, CEILINGS);
		const storeRgb = createRawMeasureStore({
			domain: rgbRig.domain,
			ownership: ownRgb,
			basisLayout: POWER_LAYOUT,
			plans: [rgbRig.plan],
		});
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
			count: 4000,
			attemptId: 'coloured-rgb',
			memory: budgetFor(4000),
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

			const srcSpec = admitForwardSources([
				{
					kind: 'distant',
					sourceId: `sun-${label}`,
					cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
					irradiance: [rgb[0], rgb[1], rgb[2]],
				},
			]).admitted[0]!;
			const specLimits: Partial<ForwardTransportLimits> = { maxBounces: 4 };
			const specRig = buildRig(scene, specUnits, [{ uuid: 's-unit', leafId: 'leaf-u', areaM2: 16 }], {
				source: srcSpec,
				shading: unitShading,
				sourceId: `sun-${label}`,
				spectralSampling: { kind: 'hero-wavelength-bundle', minNm: 380, maxNm: 780, laneCount: 1 },
				limits: specLimits,
				count: 8000,
			});
			const ownSpec = createOwnershipLedger(specRig.snapshot, CEILINGS);
			const storeSpec = createRawMeasureStore({
				domain: specRig.domain,
				ownership: ownSpec,
				basisLayout: SPECTRAL_LAYOUT,
				plans: [specRig.plan],
				spectralDualMap: (nm) => projection(nm),
			});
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
						mode: 'hero-wavelength-bundle',
						laneCount: 1,
						spectralBasisId: 'cie-1931-2deg-smooth-v1',
						measureTag: 'radiometric-extensive',
					},
					limits: specLimits,
				},
				ownership: ownSpec,
				store: storeSpec,
				snapshot: specRig.snapshot,
				replicateId: 'r0',
				firstOrdinal: 0,
				count: 8000,
				attemptId: `spec-${label}`,
				memory: budgetFor(8000, 4, 1, 4),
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
	}, 45_000);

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
		const src = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [50, 50, 50],
				irradiancePower: 50,
			},
		]).admitted[0]!;
		const shading = new Map([
			[matA.uuid, opaqueShading()],
			[matB.uuid, opaqueShading()],
		]);
		const pathOf = (uuid: string) => [...scene.occurrences.keys()].find((p) => p.includes(uuid))!;
		const multiPath = pathOf('multi-plane');
		const excludedPath = pathOf('excluded-plane');
		// For excluded-plane, map to its real domain address to prove coverageStatus 'excluded'
		// is recognized as proven intentional exclusion via AcceptedDomain.
		const resolveTri = admitForwardSurfaceResolver({
			coverageRevision: 'cov-1',
			default: { kind: 'excluded', reason: 'non-sensor-surface' },
			rules: [
				{
					match: { occurrencePath: multiPath },
					result: { kind: 'triangle-barycentric', domainKey: 'world' },
				},
				{
					match: { occurrencePath: excludedPath },
					result: { kind: 's1-chart', chartId: 'leaf-excl', u: 0.5, v: 0.5, domainKey: 'world' },
				},
			],
		});
		const rig = buildRig(
			scene,
			units,
			[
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
			],
			{ source: src, shading, resolveSurfaceAddress: resolveTri },
		);
		const own = createOwnershipLedger(rig.snapshot, CEILINGS);
		const store = createRawMeasureStore({
			domain: rig.domain,
			ownership: own,
			basisLayout: POWER_LAYOUT,
			plans: [rig.plan],
		});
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
		for (const leafId of ['leaf-tri-0', 'leaf-tri-1']) {
			const readTri = store.readRawMeasure({
				functional: { kind: 'power' },
				support: { kind: 'leaf', leafId },
				sourceFilter: null,
				gains: { sun: 1 },
			});
			expect(readTri.status, leafId).toBe('measured');
			if (readTri.status === 'measured') {
				expect(readTri.combinedDensity[0], leafId).toBeGreaterThan(0);
			}
		}

		// Stale partition generation, invalid address, ambiguous domain, uncertain leaf, and wrong side
		// MUST terminate unresolved with omittedMassBound > 0 and be REFUSED (never committed as sampled-zero!)
		const unresolvedCases: readonly {
			readonly name: string;
			readonly resolver: ForwardSurfaceResolver;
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
				resolver: admitForwardSurfaceResolver({
					coverageRevision: 'cov-1',
					default: { kind: 'unresolved', reason: 'corrupt-uv' },
				}),
			},
			{
				name: 'ambiguous-domain',
				resolver: admitForwardSurfaceResolver({
					coverageRevision: 'cov-1',
					default: { kind: 'unresolved', reason: 'ambiguous-domain' },
				}),
			},
			{
				name: 'uncertain-leaf',
				resolver: resolveTri,
				leafOver: { coverageStatus: 'uncertain' },
			},
			{
				name: 'coverage-revision-mismatch',
				resolver: admitForwardSurfaceResolver({
					coverageRevision: 'stale-cov-999',
					default: { kind: 'excluded', reason: 'non-sensor-surface' },
					rules: [
						{
							match: { occurrencePath: multiPath },
							result: { kind: 'triangle-barycentric', domainKey: 'world' },
						},
					],
				}),
			},
			{
				name: 'null-resolver-result',
				resolver: admitForwardSurfaceResolver({ coverageRevision: 'cov-1', default: null }),
			},
			{
				name: 'nonexistent-domain-key',
				resolver: admitForwardSurfaceResolver({
					coverageRevision: 'cov-1',
					default: { kind: 'excluded', reason: 'non-sensor-surface' },
					rules: [
						{
							match: { occurrencePath: multiPath },
							result: { kind: 'triangle-barycentric', domainKey: 'nonexistent-domain' },
						},
					],
				}),
			},
			{
				name: 'wrong-chart-id',
				resolver: admitForwardSurfaceResolver({
					coverageRevision: 'cov-1',
					default: {
						kind: 's1-chart',
						chartId: 'wrong-chart-id',
						u: 0.5,
						v: 0.5,
						domainKey: 'world',
					},
				}),
			},
			{
				name: 'out-of-bounds-chart-uv',
				resolver: admitForwardSurfaceResolver({
					coverageRevision: 'cov-1',
					default: { kind: 's1-chart', chartId: 'leaf-tri-0', u: 1.5, v: 0.5, domainKey: 'world' },
				}),
			},
			{
				name: 'wrong-triangle-index',
				resolver: admitForwardSurfaceResolver({
					coverageRevision: 'cov-1',
					default: { kind: 'excluded', reason: 'non-sensor-surface' },
					rules: [
						{
							match: { occurrencePath: multiPath },
							result: { kind: 'triangle-barycentric', triangle: 999, domainKey: 'world' },
						},
					],
				}),
			},
		];

		for (const c of unresolvedCases) {
			const cRig = buildRig(
				scene,
				units,
				[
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
				],
				{ source: src, shading, resolveSurfaceAddress: c.resolver },
			);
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
		const ptSrc = admitForwardSources([
			{
				kind: 'point',
				sourceId: 'sun',
				light: { kind: 'point', key: 'pt', position: [0, 0, 0], intensity: [10, 10, 10] },
				intensityPower: 10,
			},
		]).admitted[0]!;
		const furnaceShading = new Map([[wallMat.uuid, opaqueShading({ rho: [1, 1, 1], f0: [0, 0, 0] })]]);
		const furnaceRig = buildRig(
			furnaceScene,
			radiometricRgbUnits(),
			[{ uuid: 'furnace-box', leafId: 'leaf-furnace', areaM2: 96, side: 'back' }],
			{ source: ptSrc, shading: furnaceShading },
		);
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

		// 4. Non-passive negative control (R_D + R_S > 1): MUST refuse commitment and NEVER publish exact measurement!
		const nonPassiveMat = opaqueShading({
			rho: [0.85, 0.85, 0.85],
			f0: [0.6, 0.6, 0.6],
			roughness: 0.2,
			metalness: 0.6,
		});
		const npAlbedo = computeOpaqueDirectionalAlbedo(nonPassiveMat, [0, 0, 1], null);
		expect(npAlbedo.passive).toBe(false);
		expect(npAlbedo.passivityExcess).toBeGreaterThan(0.1);

		const npShading = new Map([[wallMat.uuid, nonPassiveMat]]);
		const npRig = buildRig(
			furnaceScene,
			radiometricRgbUnits(),
			[{ uuid: 'furnace-box', leafId: 'leaf-furnace', areaM2: 96, side: 'back' }],
			{ source: ptSrc, shading: npShading },
		);
		const npOwn = createOwnershipLedger(npRig.snapshot, CEILINGS);
		const npStore = createRawMeasureStore({
			domain: npRig.domain,
			ownership: npOwn,
			basisLayout: POWER_LAYOUT,
			plans: [npRig.plan],
		});
		const npExec = executeForwardRange({
			transport: {
				scene: furnaceScene,
				domain: npRig.domain,
				plan: npRig.plan,
				source: ptSrc,
				aperture: computeOpticalSceneAperture(furnaceScene),
				shading: npShading,
				coverageRevision: 'cov-1',
				resolveSurfaceAddress: npRig.resolveSurfaceAddress,
				spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
			},
			ownership: npOwn,
			store: npStore,
			snapshot: npRig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 50,
			attemptId: 'non-passive-control',
			memory: budgetFor(50),
		});
		expect(npExec.status).toBe('commit-refused');
		expect(npExec.stats.nonPassiveEvents).toBeGreaterThan(0);
		expect(npExec.stats.unresolvedRoots).toBeGreaterThan(0);
		expect(npExec.stats.exclusiveBreakdown.passivityExcess).toBeGreaterThan(0);
		expect(npExec.labels).toContain('non-passive-surface');
		expect(npOwn.getStatus().activeReservationCount).toBe(0);
		const npRead = npStore.readRawMeasure({
			functional: { kind: 'power' },
			support: { kind: 'leaf', leafId: 'leaf-furnace' },
			sourceFilter: null,
			gains: { sun: 1 },
		});
		expect(npRead.status).toBe('pending');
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
		const src = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [100, 100, 100],
				irradiancePower: 100,
			},
		]).admitted[0]!;
		const boundedShading = new Map([[sensorMat.uuid, opaqueShading()]]);
		const rig = buildRig(
			scene,
			radiometricRgbUnits(),
			[{ uuid: 'sensor-b', leafId: 'leaf-b', areaM2: 16 }],
			{
				source: src,
				shading: boundedShading,
				replicates: [
					{ replicateId: 'r0', randomizationId: 'rand-0', count: 1000 },
					{ replicateId: 'r1', randomizationId: 'rand-1', count: 1000 },
				],
			},
		);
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

		// 2. Deep history (O(B²) splitAncestry) & accumulated replicate state bounds
		const shallowEst = computeConservativeForwardRangeBytes({
			count: 20,
			maxBounces: 16,
			basisDimension: 4,
			leafCount: 1,
		});
		const deepEst = computeConservativeForwardRangeBytes({
			count: 20,
			maxBounces: 128,
			basisDimension: 4,
			leafCount: 1,
		});
		// Superlinear scaling: 8x bounce depth requires > 8x staging due to O(B²) splitAncestry
		expect(deepEst.minStagingCpuBytes).toBeGreaterThan(shallowEst.minStagingCpuBytes * 8);
		const deepRig = buildRig(
			scene,
			radiometricRgbUnits(),
			[{ uuid: 'sensor-b', leafId: 'leaf-b', areaM2: 16 }],
			{ source: src, shading: boundedShading, limits: { maxBounces: 128 } },
		);
		const deepOwn = createOwnershipLedger(deepRig.snapshot, CEILINGS);
		const deepStore = createRawMeasureStore({
			domain: deepRig.domain,
			ownership: deepOwn,
			basisLayout: POWER_LAYOUT,
			plans: [deepRig.plan],
		});
		const deepCtx: ForwardTransportContext = {
			...baseCtx,
			domain: deepRig.domain,
			plan: deepRig.plan,
			limits: { maxBounces: 128 },
		};
		// Naive linear-in-maxBounces staging budget MUST be refused on deep histories
		const deepUnder = executeForwardRange({
			transport: deepCtx,
			ownership: deepOwn,
			store: deepStore,
			snapshot: deepRig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 20,
			attemptId: 'deep-linear-under',
			memory: {
				stagingCpuBytes: shallowEst.minStagingCpuBytes * 8,
				retainedCpuBytes: deepEst.minRetainedCpuBytes,
				ceilings: CEILINGS,
				headroomBytes: 0,
				sharedHeadroomOwner: 'g4-stage2a-closeout',
			},
		});
		expect(deepUnder.status).toBe('reservation-refused');
		expect(deepUnder.stats.rootsTraced).toBe(0);
		const deepOk = executeForwardRange({
			transport: deepCtx,
			ownership: deepOwn,
			store: deepStore,
			snapshot: deepRig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 20,
			attemptId: 'deep-ok',
			memory: budgetForStore(deepStore, deepCtx, 'r0', 20),
		});
		expect(deepOk.status).toBe('committed');

		// Accumulated replicate state: committing range 1 grows both staging (cloneReplicateState)
		// and retained (committedLaunchKeys + intervals[].rootDigests) bounds for range 2!
		const freshBounds = computeForwardRangeMemoryBoundsForStore({
			store,
			transport: baseCtx,
			replicateId: 'r0',
			count: 200,
		});
		const range1 = executeForwardRange({
			transport: baseCtx,
			ownership: own,
			store,
			snapshot: rig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 200,
			attemptId: 'accum-r0-1',
			memory: budgetForStore(store, baseCtx, 'r0', 200),
		});
		expect(range1.status).toBe('committed');
		const staleBudgetReuse = executeForwardRange({
			transport: baseCtx,
			ownership: own,
			store,
			snapshot: rig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 200,
			count: 200,
			attemptId: 'accum-r0-stale',
			memory: {
				stagingCpuBytes: freshBounds.minStagingCpuBytes,
				retainedCpuBytes: freshBounds.minRetainedCpuBytes,
				ceilings: CEILINGS,
				headroomBytes: 0,
				sharedHeadroomOwner: 'g4-stage2a-closeout',
			},
		});
		expect(staleBudgetReuse.status).toBe('reservation-refused');
		if (staleBudgetReuse.status === 'reservation-refused') {
			expect(staleBudgetReuse.reason).toContain('underdeclared-memory-budget');
		}
		expect(staleBudgetReuse.stats.rootsTraced).toBe(0);
		const accumBounds = computeForwardRangeMemoryBoundsForStore({
			store,
			transport: baseCtx,
			replicateId: 'r0',
			count: 200,
		});
		expect(accumBounds.minStagingCpuBytes).toBeGreaterThan(freshBounds.minStagingCpuBytes);
		expect(accumBounds.minRetainedCpuBytes).toBeGreaterThan(freshBounds.minRetainedCpuBytes);
		const range2 = executeForwardRange({
			transport: baseCtx,
			ownership: own,
			store,
			snapshot: rig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 200,
			count: 200,
			attemptId: 'accum-r0-2',
			memory: budgetForStore(store, baseCtx, 'r0', 200),
		});
		expect(range2.status).toBe('committed');
		const multiRepBounds = computeForwardRangeMemoryBoundsForStore({
			store,
			transport: baseCtx,
			replicateId: 'r1',
			count: 200,
		});
		expect(multiRepBounds.minRetainedCpuBytes).toBeGreaterThan(accumBounds.minRetainedCpuBytes);

		// 3. Tight V1 triangle budget enforced inside queryOpticalScene -> truncated & provisional
		const tightLimits: Partial<ForwardTransportLimits> = {
			maxTrianglesPerRoot: 1,
			allowBoundedTruncation: true,
		};
		const tightRig = buildRig(
			scene,
			radiometricRgbUnits(),
			[{ uuid: 'sensor-b', leafId: 'leaf-b', areaM2: 16 }],
			{ source: src, shading: boundedShading, limits: tightLimits },
		);
		let truncatedCount = 0;
		let totalOmitted = 0;
		for (let ord = 0; ord < 40; ord += 1) {
			const tightRoot = traceForwardRoot(
				{ ...baseCtx, domain: tightRig.domain, plan: tightRig.plan, limits: tightLimits },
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

		// 4. Exception thrown mid-batch STILL retires ownership reservation via finally!
		expect(() =>
			executeForwardRange({
				transport: baseCtx,
				ownership: own,
				store,
				snapshot: rig.snapshot,
				replicateId: 'r0',
				firstOrdinal: 400,
				count: 100,
				attemptId: 'throw-mid-batch',
				memory: budgetForStore(store, baseCtx, 'r0', 100),
				shouldCancel: (i) => {
					if (i === 3) throw new Error('injected-mid-batch-fault');
					return false;
				},
			}),
		).toThrow('injected-mid-batch-fault');
		expect(own.getStatus().activeReservationCount).toBe(0);

		// 5. Authoritative store basis layout: 16-channel store rejects 4-channel budget & unregistered store refused
		const wideLayout = createBasisLayout({
			layoutVersion: 1,
			dimension: 16,
			channels: [
				...Array.from({ length: 15 }, (_, i) => ({
					id: `dual-${i}`,
					kind: 'signed-dual' as const,
					signed: true,
					unit: 'W',
				})),
				{ id: 'power', kind: 'power' as const, signed: false, unit: 'W' },
			],
		});
		const wideUnits = radiometricCoupledUnits();
		const wideSrc = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [100, 100, 100],
			},
		]).admitted[0]!;
		const wideRig = buildRig(
			scene,
			wideUnits,
			[{ uuid: 'sensor-b', leafId: 'leaf-b', areaM2: 16 }],
			{
				source: wideSrc,
				shading: boundedShading,
				spectralSampling: { kind: 'hero-wavelength-bundle', minNm: 380, maxNm: 780, laneCount: 1 },
			},
		);
		const wideOwn = createOwnershipLedger(wideRig.snapshot, CEILINGS);
		const wideStore = createRawMeasureStore({
			domain: wideRig.domain,
			ownership: wideOwn,
			basisLayout: wideLayout,
			plans: [wideRig.plan],
			spectralDualMap: () => new Array<number>(15).fill(1),
		});
		const wideCtx: ForwardTransportContext = {
			scene,
			domain: wideRig.domain,
			plan: wideRig.plan,
			source: wideSrc,
			aperture: computeOpticalSceneAperture(scene),
			shading: boundedShading,
			coverageRevision: 'cov-1',
			resolveSurfaceAddress: wideRig.resolveSurfaceAddress,
			spectral: {
				mode: 'hero-wavelength-bundle',
				laneCount: 1,
				spectralBasisId: 'cie-1931-2deg-smooth-v1',
				measureTag: 'radiometric-extensive',
			},
		};
		const narrowBudget = budgetFor(20, 32, 1, 4);
		const wideBounds = computeForwardRangeMemoryBoundsForStore({
			store: wideStore,
			transport: wideCtx,
			replicateId: 'r0',
			count: 20,
		});
		expect(wideBounds.minStagingCpuBytes).toBeGreaterThan(narrowBudget.stagingCpuBytes);
		expect(wideBounds.minRetainedCpuBytes).toBeGreaterThan(narrowBudget.retainedCpuBytes);
		const underWide = executeForwardRange({
			transport: wideCtx,
			ownership: wideOwn,
			store: wideStore,
			snapshot: wideRig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 20,
			attemptId: 'wide-store-4ch-budget',
			memory: narrowBudget,
		});
		expect(underWide.status).toBe('reservation-refused');
		if (underWide.status === 'reservation-refused') {
			expect(underWide.reason).toContain('underdeclared-memory-budget');
		}
		expect(underWide.stats.rootsTraced).toBe(0);
		const okWide = executeForwardRange({
			transport: wideCtx,
			ownership: wideOwn,
			store: wideStore,
			snapshot: wideRig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 20,
			attemptId: 'wide-store-ok',
			memory: budgetForStore(wideStore, wideCtx, 'r0', 20),
		});
		expect(okWide.status).toBe('committed');
		const unregRefusal = executeForwardRange({
			transport: wideCtx,
			ownership: wideOwn,
			store: { ...wideStore },
			snapshot: wideRig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 20,
			count: 20,
			attemptId: 'unreg-store',
			memory: budgetForStore(wideStore, wideCtx, 'r0', 20),
		});
		expect(unregRefusal.status).toBe('producer-refused');
		if (unregRefusal.status === 'producer-refused') {
			expect(unregRefusal.reason).toContain('unregistered-measure-store');
		}
		expect(unregRefusal.stats.rootsTraced).toBe(0);

		// 6. Medium-stack discovery exhausting maxProbeSteps without reaching clear MUST refuse
		const stackFail = initForwardMediumStack(scene, [0, 0, 0], { maxProbeSteps: 1 });
		expect(stackFail.ok).toBe(false);
		if (!stackFail.ok) expect(stackFail.reason).toBe('medium-stack-probe-budget-exhausted');

		// 7. Global-mixture control fails closed when a root is unresolved (never counts as a miss)
		const unshadedMixRig = buildRig(
			scene,
			radiometricRgbUnits(),
			[{ uuid: 'sensor-b', leafId: 'leaf-b', areaM2: 16 }],
			{ source: src, shading: new Map() },
		);
		const badMix = runGlobalMixtureControl(
			[
				{
					sourceId: 'sun',
					selectionProbability: 1,
					transport: {
						...baseCtx,
						domain: unshadedMixRig.domain,
						plan: unshadedMixRig.plan,
						shading: new Map(), // unshaded sensor => unresolved roots!
					},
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

	it('Ownership seam: admitted sources are frozen field-only data, candidate mutation cannot alter plan or sampling, and fabricated executable skies are refused', async () => {
		const sensorMat = new MeshStandardMaterial({ side: DoubleSide });
		const { scene } = await buildV1Scene([
			{ geometry: new PlaneGeometry(4, 4), material: sensorMat, at: [0, 0, -1], uuid: 's1' },
		]);
		const units = radiometricRgbUnits();
		const cols = 4;
		const rows = 2;
		const rgbInput = new Array<number>(cols * rows * 3).fill(2);
		const powerInput = new Array<number>(cols * rows).fill(2);
		const fieldInput = {
			kind: 'lat-long-grid' as const,
			columns: cols,
			rows,
			rgb: rgbInput,
			power: powerInput,
		};
		const report = admitForwardSources([
			{ kind: 'sky', sourceId: 'sky-owned', field: fieldInput },
		]);
		expect(report.admitted).toHaveLength(1);
		const sky = report.admitted[0]!;
		expect(sky.kind).toBe('sky');
		if (sky.kind !== 'sky') throw new Error('expected admitted sky');
		expect(Object.isFrozen(sky)).toBe(true);
		expect(Object.isFrozen(sky.field)).toBe(true);
		expect(Object.hasOwn(sky, 'radiance')).toBe(false);
		expect(Object.hasOwn(sky, 'radiancePower')).toBe(false);
		expect(Object.hasOwn(sky, 'sampler')).toBe(false);
		for (const value of Object.values(sky)) expect(typeof value).not.toBe('function');
		const probe: readonly [number, number, number] = [0, 1, 0];
		const beforeField = evaluateForwardSkyField(sky.field, probe);
		const shading = new Map([[sensorMat.uuid, opaqueShading()]]);
		const aperture = computeOpticalSceneAperture(scene);
		const resolver = admitForwardSurfaceResolver({
			coverageRevision: 'cov-1',
			default: { kind: 'excluded', reason: 'non-sensor-surface' },
			rules: [
				{
					match: {
						occurrencePath: [...scene.occurrences.keys()].find((p) => p.includes('s1'))!,
					},
					result: { kind: 's1-chart', chartId: 'leaf-1', u: 0.5, v: 0.5, domainKey: 'world' },
				},
			],
		});
		const recipeBefore = deriveForwardProducerRecipe({
			source: sky,
			aperture,
			scene,
			shading,
			resolveSurfaceAddress: resolver,
			spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
		});
		// Mutate every caller-retained candidate buffer/object after admission.
		rgbInput[0] = 999;
		powerInput[0] = 999;
		(fieldInput as { columns: number }).columns = cols * 2;
		expect(evaluateForwardSkyField(sky.field, probe)).toEqual(beforeField);
		const recipeAfter = deriveForwardProducerRecipe({
			source: sky,
			aperture,
			scene,
			shading,
			resolveSurfaceAddress: resolver,
			spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
		});
		expect(recipeAfter).toEqual(recipeBefore);
		const skyRig = buildRig(scene, units, [{ uuid: 's1', leafId: 'leaf-1', areaM2: 16 }], {
			source: sky,
			shading,
			sourceId: 'sky-owned',
			baseGain: 1,
		});
		expect(skyRig.plan.getSpec().physicalRecipeKey).toBe(recipeBefore.physicalRecipeKey);
		expect(skyRig.plan.getSpec().samplingRecipeKey).toBe(recipeBefore.samplingRecipeKey);

		const fabricatedSky = {
			...sky,
			radiance: () => [999, 999, 999],
			radiancePower: () => 999,
			sampler: () => null,
		} as unknown as AdmittedForwardSource;
		expect(() =>
			deriveForwardProducerRecipe({
				source: fabricatedSky,
				aperture,
				scene,
				shading,
				spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
			}),
		).toThrow('unregistered-forward-source');
		const own = createOwnershipLedger(skyRig.snapshot, CEILINGS);
		const store = createRawMeasureStore({
			domain: skyRig.domain,
			ownership: own,
			basisLayout: POWER_LAYOUT,
			plans: [skyRig.plan],
		});
		const baseCtx: ForwardTransportContext = {
			scene,
			domain: skyRig.domain,
			plan: skyRig.plan,
			source: fabricatedSky,
			aperture,
			shading,
			coverageRevision: 'cov-1',
			resolveSurfaceAddress: skyRig.resolveSurfaceAddress,
			spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
		};
		const refused = executeForwardRange({
			transport: baseCtx,
			ownership: own,
			store,
			snapshot: skyRig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 4,
			attemptId: 'sky-fabricated-unregistered',
			memory: budgetFor(4),
		});
		expect(refused.status).toBe('producer-refused');
		if (refused.status === 'producer-refused') {
			expect(refused.reason).toContain('unregistered-forward-source');
		}
		expect(refused.stats.rootsTraced).toBe(0);
		const accepted = executeForwardRange({
			transport: { ...baseCtx, source: sky },
			ownership: own,
			store,
			snapshot: skyRig.snapshot,
			replicateId: 'r0',
			firstOrdinal: 0,
			count: 4,
			attemptId: 'sky-owned-accepted',
			memory: budgetForStore(store, { ...baseCtx, source: sky }, 'r0', 4),
		});
		expect(accepted.status).toBe('committed');
		if (accepted.status === 'committed') expect(accepted.stats.rootsTraced).toBe(4);
	});

	it('Ownership seam: a validated binding token consumes its immutable input snapshot even when live caller context is mutated', async () => {
		const sensorMat = new MeshStandardMaterial({ side: DoubleSide });
		const { scene } = await buildV1Scene([
			{ geometry: new PlaneGeometry(4, 4), material: sensorMat, at: [0, 0, -1], uuid: 's1' },
		]);
		const units = radiometricRgbUnits();
		const source = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun-snap',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0.05 },
				irradiance: [10, 10, 10],
				irradiancePower: 10,
				storedGain: 1,
			},
		]).admitted[0]!;
		const otherSource = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun-other',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0.05 },
				irradiance: [100, 100, 100],
				irradiancePower: 100,
				storedGain: 1,
			},
		]).admitted[0]!;
		const shading = new Map([[sensorMat.uuid, opaqueShading()]]);
		const aperture = computeOpticalSceneAperture(scene);
		const rig = buildRig(scene, units, [{ uuid: 's1', leafId: 'leaf-1', areaM2: 16 }], {
			source,
			shading,
			sourceId: 'sun-snap',
			baseGain: 1,
		});
		const ctx: ForwardTransportContext = {
			scene,
			domain: rig.domain,
			plan: rig.plan,
			source,
			aperture,
			shading,
			coverageRevision: 'cov-1',
			resolveSurfaceAddress: rig.resolveSurfaceAddress,
			spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
		};
		const baseline = traceForwardRoot(ctx, 'r0', 0);
		const binding = validateForwardProducerBinding(ctx, 'r0', 0, 2);
		expect(binding.ok).toBe(true);
		const live = ctx as unknown as Record<string, unknown>;
		(shading as Map<string, SurfaceShading>).clear();
		(shading as Map<string, SurfaceShading>).set(
			sensorMat.uuid,
			opaqueShading({ rho: [0.9, 0.9, 0.9] }),
		);
		live.limits = {
			maxBounces: 1,
			maxTrianglesPerRoot: 1,
			rouletteStartBounce: 0,
			allowBoundedTruncation: true,
			maxMediumProbeSteps: 1,
		};
		live.aperture = {
			...aperture,
			center: [0, 0, 0],
			radius: aperture.radius * 4 + 1,
			area: aperture.area * 16,
			launchDistance: aperture.launchDistance * 3,
		};
		live.fog = [
			{
				id: 'fog-injected',
				center: [0, 0, 0],
				halfSize: [4, 4, 4],
				yaw: 0,
				density: 5,
				albedo: [0.5, 0.5, 0.5],
				g: 0,
			},
		];
		live.weather = { layer: null, bodies: [], sky: [0, 0, 0], ground: [0, 0, 0] };
		live.rectEmitters = [
			{ kind: 'rect', center: [0, 0, -0.5], u: [10, 0, 0], v: [0, 10, 0] },
		];
		live.resolveSurfaceAddress = () => ({ kind: 'excluded', reason: 'mutated-resolver' });
		live.source = otherSource;
		live.scene = new OpticalScene();
		live.spectral = {
			mode: 'hero-wavelength-bundle',
			laneCount: 1,
			spectralBasisId: 'mutated-basis',
			measureTag: 'radiometric-extensive',
		};
		live.unitConversion = undefined;
		const afterMutation = traceForwardRoot(ctx, 'r0', 0, binding);
		expect(afterMutation).toEqual(baseline);
		const revalidated = validateForwardProducerBinding(ctx, 'r0', 0, 2);
		expect(revalidated.ok).toBe(false);
	});

	it('Ownership seam: binding tokens permit only planned iid interval reuse and reject transport accessors', async () => {
		const sensorMat = new MeshStandardMaterial({ side: DoubleSide });
		const { scene } = await buildV1Scene([
			{ geometry: new PlaneGeometry(4, 4), material: sensorMat, at: [0, 0, -1], uuid: 's1' },
		]);
		const source = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun-token',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0.05 },
				irradiance: [10, 10, 10],
				irradiancePower: 10,
				storedGain: 1,
			},
		]).admitted[0]!;
		const shading = new Map([[sensorMat.uuid, opaqueShading()]]);
		const rig = buildRig(scene, radiometricRgbUnits(), [{ uuid: 's1', leafId: 'leaf-1', areaM2: 16 }], {
			source,
			shading,
			sourceId: 'sun-token',
			baseGain: 1,
			count: 4,
		});
		const ctx: ForwardTransportContext = {
			scene,
			domain: rig.domain,
			plan: rig.plan,
			source,
			aperture: computeOpticalSceneAperture(scene),
			shading,
			coverageRevision: 'cov-1',
			resolveSurfaceAddress: rig.resolveSurfaceAddress,
			spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
		};
		const token = validateForwardProducerBinding(ctx, 'r0', 0, 1);
		expect(token.ok).toBe(true);
		expect(() => traceForwardRoot(ctx, 'r0', 1, token)).not.toThrow();
		expect(() => traceForwardRoot(ctx, 'r0', 4, token)).toThrow('interval-outside-plan');

		const mixedPlan = createSamplingPlan({
			...rig.plan.getSpec(),
			plannedIntervals: [
				{
					replicateId: 'r0',
					sequenceId: 'seq-iid',
					firstOrdinal: 0,
					count: 2,
					samplingLaw: { kind: 'iid', lawKey: 'iid-v1' },
				},
				{
					replicateId: 'r0',
					sequenceId: 'seq-rqmc',
					firstOrdinal: 2,
					count: 2,
					samplingLaw: { kind: 'rqmc-prefix', lawKey: 'sobol-v1', scrambleKind: 'owens' },
				},
			],
		});
		const mixedCtx: ForwardTransportContext = { ...ctx, plan: mixedPlan };
		const mixedToken = validateForwardProducerBinding(mixedCtx, 'r0', 0, 1);
		expect(mixedToken.ok).toBe(true);
		expect(() => traceForwardRoot(mixedCtx, 'r0', 2, mixedToken)).toThrow('unsupported-sampling-law');

		const accessorCtx = { ...ctx } as Record<string, unknown>;
		Object.defineProperty(accessorCtx, 'scene', { enumerable: true, get: () => scene });
		const accessorRes = validateForwardProducerBinding(
			accessorCtx as unknown as ForwardTransportContext,
			'r0',
			0,
			1,
		);
		expect(accessorRes.ok).toBe(false);
		if (!accessorRes.ok) expect(accessorRes.reason).toBe('invalid-transport-input');
	});

	it('Ownership seam: live transport mutation between roots cannot contaminate an accepted range', async () => {
		const sensorMat = new MeshStandardMaterial({ side: DoubleSide });
		const { scene } = await buildV1Scene([
			{ geometry: new PlaneGeometry(4, 4), material: sensorMat, at: [0, 0, -1], uuid: 's1' },
		]);
		const units = radiometricRgbUnits();
		const source = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun-range',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0.05 },
				irradiance: [10, 10, 10],
				irradiancePower: 10,
				storedGain: 1,
			},
		]).admitted[0]!;
		const otherSource = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun-range-other',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0.05 },
				irradiance: [100, 100, 100],
				irradiancePower: 100,
				storedGain: 1,
			},
		]).admitted[0]!;
		const shading = new Map([[sensorMat.uuid, opaqueShading()]]);
		const aperture = computeOpticalSceneAperture(scene);
		const rig = buildRig(scene, units, [{ uuid: 's1', leafId: 'leaf-1', areaM2: 16 }], {
			source,
			shading,
			sourceId: 'sun-range',
			baseGain: 1,
		});
		const makeContext = (): ForwardTransportContext => ({
			scene,
			domain: rig.domain,
			plan: rig.plan,
			source,
			aperture,
			shading,
			coverageRevision: 'cov-1',
			resolveSurfaceAddress: rig.resolveSurfaceAddress,
			spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
		});
		const run = (
			ctx: ForwardTransportContext,
			attemptId: string,
			shouldCancel?: (i: number) => boolean,
		) => {
			const own = createOwnershipLedger(rig.snapshot, CEILINGS);
			const store = createRawMeasureStore({
				domain: rig.domain,
				ownership: own,
				basisLayout: POWER_LAYOUT,
				plans: [rig.plan],
			});
			const res = executeForwardRange({
				transport: ctx,
				ownership: own,
				store,
				snapshot: rig.snapshot,
				replicateId: 'r0',
				firstOrdinal: 0,
				count: 4,
				attemptId,
				memory: budgetForStore(store, ctx, 'r0', 4),
				...(shouldCancel ? { shouldCancel } : {}),
			});
			return { res, own, store };
		};
		const baseline = run(makeContext(), 'range-baseline');
		expect(baseline.res.status).toBe('committed');
		const mutatedCtx = makeContext();
		const live = mutatedCtx as unknown as Record<string, unknown>;
		const mutated = run(mutatedCtx, 'range-mutated', (i) => {
			if (i === 1) {
				(shading as Map<string, SurfaceShading>).clear();
				(shading as Map<string, SurfaceShading>).set(
					sensorMat.uuid,
					opaqueShading({ rho: [0.9, 0.9, 0.9] }),
				);
				live.limits = {
					maxBounces: 1,
					maxTrianglesPerRoot: 1,
					rouletteStartBounce: 0,
					allowBoundedTruncation: true,
					maxMediumProbeSteps: 1,
				};
				live.aperture = {
					...aperture,
					center: [0, 0, 0],
					radius: aperture.radius * 4 + 1,
					area: aperture.area * 16,
					launchDistance: aperture.launchDistance * 3,
				};
				live.fog = [
					{
						id: 'fog-injected',
						center: [0, 0, 0],
						halfSize: [4, 4, 4],
						yaw: 0,
						density: 5,
						albedo: [0.5, 0.5, 0.5],
						g: 0,
					},
				];
				live.weather = { layer: null, bodies: [], sky: [0, 0, 0], ground: [0, 0, 0] };
				live.rectEmitters = [
					{ kind: 'rect', center: [0, 0, -0.5], u: [10, 0, 0], v: [0, 10, 0] },
				];
				live.resolveSurfaceAddress = () => ({ kind: 'excluded', reason: 'mutated-resolver' });
				live.source = otherSource;
				live.scene = new OpticalScene();
			}
			return false;
		});
		expect(mutated.res.status).toBe('committed');
		if (mutated.res.status !== 'committed' || baseline.res.status !== 'committed') return;
		expect(mutated.res.stats).toEqual(baseline.res.stats);
		expect(mutated.res.labels).toEqual(baseline.res.labels);
		expect(mutated.store.getCommittedCounts().bySource).toEqual(
			baseline.store.getCommittedCounts().bySource,
		);
		expect(mutated.store.getCommittedCounts().bySourceReplicate).toEqual(
			baseline.store.getCommittedCounts().bySourceReplicate,
		);
	});

	it('Ownership seam: scene-generation drift after validation refuses reuse and retires an in-flight reservation without commit', async () => {
		const sensorMat = new MeshStandardMaterial({ side: DoubleSide });
		const makeSceneAndNext = async () => {
			const parts = [
				{ geometry: new PlaneGeometry(4, 4), material: sensorMat, at: [0, 0, -1] as const, uuid: 's1' },
			];
			const { scene } = await buildV1Scene(parts);
			const nextMesh = new Mesh(new PlaneGeometry(4, 4), sensorMat);
			nextMesh.uuid = 's1';
			nextMesh.position.set(0, 0, -1);
			nextMesh.updateMatrixWorld();
			const nextCapture = await createOpticalCapture()(
				[nextMesh],
				{ project: 'g4-closeout', source: 2, assets: 0, acceptance: 2 },
				null,
			);
			return { scene, nextUpdate: nextCapture.update };
		};
		const source = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun-scene',
				cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
				irradiance: [10, 10, 10],
				irradiancePower: 10,
				storedGain: 1,
			},
		]).admitted[0]!;
		const units = radiometricRgbUnits();
		const { scene, nextUpdate } = await makeSceneAndNext();
		const shading = new Map([[sensorMat.uuid, opaqueShading()]]);
		const rig = buildRig(scene, units, [{ uuid: 's1', leafId: 'leaf-1', areaM2: 16 }], {
			source,
			shading,
			sourceId: 'sun-scene',
			baseGain: 1,
		});
		const ctx: ForwardTransportContext = {
			scene,
			domain: rig.domain,
			plan: rig.plan,
			source,
			aperture: computeOpticalSceneAperture(scene),
			shading,
			coverageRevision: 'cov-1',
			resolveSurfaceAddress: rig.resolveSurfaceAddress,
			spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
		};
		const binding = validateForwardProducerBinding(ctx, 'r0', 0, 2);
		expect(binding.ok).toBe(true);
		const install = scene.install(nextUpdate);
		expect(install.status).toBe('installed');
		expect(() => traceForwardRoot(ctx, 'r0', 0, binding)).toThrow('scene-generation-changed');

		const second = await makeSceneAndNext();
		const secondShading = new Map([[sensorMat.uuid, opaqueShading()]]);
		const secondRig = buildRig(
			second.scene,
			units,
			[{ uuid: 's1', leafId: 'leaf-1', areaM2: 16 }],
			{ source, shading: secondShading, sourceId: 'sun-scene', baseGain: 1 },
		);
		const secondCtx: ForwardTransportContext = {
			scene: second.scene,
			domain: secondRig.domain,
			plan: secondRig.plan,
			source,
			aperture: computeOpticalSceneAperture(second.scene),
			shading: secondShading,
			coverageRevision: 'cov-1',
			resolveSurfaceAddress: secondRig.resolveSurfaceAddress,
			spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
		};
		const own = createOwnershipLedger(secondRig.snapshot, CEILINGS);
		const store = createRawMeasureStore({
			domain: secondRig.domain,
			ownership: own,
			basisLayout: POWER_LAYOUT,
			plans: [secondRig.plan],
		});
		let installedMidRange = false;
		expect(() =>
			executeForwardRange({
				transport: secondCtx,
				ownership: own,
				store,
				snapshot: secondRig.snapshot,
				replicateId: 'r0',
				firstOrdinal: 0,
				count: 4,
				attemptId: 'scene-drift-mid-range',
				memory: budgetForStore(store, secondCtx, 'r0', 4),
				shouldCancel: (i) => {
					if (i === 1 && !installedMidRange) {
						installedMidRange = true;
						const midInstall = second.scene.install(second.nextUpdate);
						expect(midInstall.status).toBe('installed');
					}
					return false;
				},
			}),
		).toThrow('scene-generation-changed');
		expect(installedMidRange).toBe(true);
		expect(own.getStatus().activeReservationCount).toBe(0);
		expect(store.getCommittedCounts().bySource).toEqual([]);
	});

	describe('Ownership boundary controls', () => {
		const makeBase = async (withGlass = false) => {
			const sensorMat = new MeshStandardMaterial({ side: DoubleSide });
			const parts: Part[] = [];
			if (withGlass) {
				parts.push({
					geometry: new BoxGeometry(4, 4, 0.2),
					material: createOpticalSolidMaterial({
						transmittance: [1, 1, 1],
						distance: 1,
						refraction: { kind: 'constant', ior: 1.0 },
						roughness: 0,
					}),
					at: [0, 0, 0.5],
					uuid: 'pane',
				});
			}
			parts.push({ geometry: new PlaneGeometry(4, 4), material: sensorMat, at: [0, 0, -1], uuid: 's1' });
			const { scene } = await buildV1Scene(parts);
			const source = admitForwardSources([
				{
					kind: 'distant',
					sourceId: 'sun-repro',
					cone: { kind: 'cone', direction: [0, 0, 1], angularRadius: 0 },
					irradiance: [10, 10, 10],
					irradiancePower: 10,
					storedGain: 1,
				},
			]).admitted[0]!;
			const shading = new Map([[sensorMat.uuid, opaqueShading()]]);
			const rig = buildRig(scene, radiometricRgbUnits(), [{ uuid: 's1', leafId: 'leaf-1', areaM2: 16 }], {
				source,
				shading,
				sourceId: 'sun-repro',
				baseGain: 1,
			});
			const ctx: ForwardTransportContext = {
				scene,
				domain: rig.domain,
				plan: rig.plan,
				source,
				aperture: computeOpticalSceneAperture(scene),
				shading,
				coverageRevision: 'cov-1',
				resolveSurfaceAddress: rig.resolveSurfaceAddress,
				spectral: { mode: 'rgb-control', powerBasis: 'calibrated-W' },
			};
			return { scene, sensorMat, source, shading, rig, ctx };
		};

		it('ownership 1: validated accessor is a narrow frozen view and shading mutation cannot alter qualified transport', async () => {
			const { sensorMat, source, shading, rig, ctx } = await makeBase();
			const baseline = traceForwardRoot(ctx, 'r0', 0);
			const binding = validateForwardProducerBinding(ctx, 'r0', 0, 2);
			expect(binding.ok).toBe(true);
			const view = validatedForwardTransportContextFor(binding);
			expect(view).not.toBeNull();
			expect(Object.isFrozen(view)).toBe(true);
			expect(view!.source).toBe(source);
			expect(view!.domain).toBe(rig.domain);
			expect(view!.plan).toBe(rig.plan);
			expect('shading' in view!).toBe(false);
			expect('resolveSurfaceAddress' in view!).toBe(false);
			const suspicious = view as unknown as { shading?: Map<string, SurfaceShading> };
			expect(suspicious.shading).toBeUndefined();
			shading.clear();
			shading.set(sensorMat.uuid, opaqueShading({ rho: [0.9, 0.9, 0.9] }));
			const after = traceForwardRoot(ctx, 'r0', 0, binding);
			expect(after).toEqual(baseline);
		});

		it('ownership 2: V1 publication is frozen read-only and refused mid-range mutation retires its reservation', async () => {
			const { scene, rig, ctx } = await makeBase();
			const occurrences = scene.occurrences;
			expect(scene.occurrences).toBe(occurrences);
			expect(Object.isFrozen(occurrences)).toBe(true);
			expect((occurrences as unknown as Map<string, unknown>).set).toBeUndefined();
			expect((scene.index as unknown as { refit?: unknown }).refit).toBeUndefined();
			expect(Object.isFrozen(scene.index)).toBe(true);
			expect(Object.isFrozen(scene.unqualified)).toBe(true);
			const path = [...occurrences.keys()][0]!;
			const occ = occurrences.get(path)!;
			expect(Object.isFrozen(occ)).toBe(true);
			expect(Object.isFrozen(occ.record)).toBe(true);
			expect(Object.isFrozen(occ.materials[0])).toBe(true);
			expect(Object.isFrozen(occ.mesh.ranges[0]!.primitive)).toBe(true);
			expect(Object.isFrozen(occ.inverse)).toBe(true);
			expect(Object.isFrozen(occ.inverse.elements)).toBe(true);
			const baseline = traceForwardRoot(ctx, 'r0', 0);
			const binding = validateForwardProducerBinding(ctx, 'r0', 0, 2);
			expect(binding.ok).toBe(true);
			expect(() => {
				occ.inverse.elements[12] = (occ.inverse.elements[12] ?? 0) + 100;
			}).toThrow(TypeError);
			expect(traceForwardRoot(ctx, 'r0', 0, binding)).toEqual(baseline);
			const own = createOwnershipLedger(rig.snapshot, CEILINGS);
			const store = createRawMeasureStore({
				domain: rig.domain,
				ownership: own,
				basisLayout: POWER_LAYOUT,
				plans: [rig.plan],
			});
			let attempted = false;
			expect(() =>
				executeForwardRange({
					transport: ctx,
					ownership: own,
					store,
					snapshot: rig.snapshot,
					replicateId: 'r0',
					firstOrdinal: 0,
					count: 4,
					attemptId: 'mutation-refused-mid-range',
					memory: budgetFor(4),
					shouldCancel: () => {
						if (!attempted) {
							attempted = true;
							occ.inverse.elements[12] = 5;
						}
						return false;
					},
				}),
			).toThrow(TypeError);
			expect(attempted).toBe(true);
			expect(own.getStatus().activeReservationCount).toBe(0);
			expect(store.getCommittedCounts().bySource).toEqual([]);
		});

		it('ownership 3: raw closure resolvers are refused and admitted declarative resolvers are owned and recipe-bound', async () => {
			const { scene, shading, rig, ctx } = await makeBase(true);
			const sensorPath = [...scene.occurrences.keys()].find((p) => p.includes('s1'))!;
			const mutableSpec = {
				coverageRevision: 'cov-1',
				default: { kind: 'excluded' as const, reason: 'non-sensor-surface' },
				rules: [
					{
						match: { occurrencePath: sensorPath },
						result: {
							kind: 's1-chart' as const,
							chartId: 'leaf-1',
							u: 0.5,
							v: 0.5,
							domainKey: 'world',
						},
					},
				],
			};
			const admitted = admitForwardSurfaceResolver(mutableSpec);
			expect(Object.isFrozen(admitted)).toBe(true);
			const admittedRig = buildRig(scene, radiometricRgbUnits(), [{ uuid: 's1', leafId: 'leaf-1', areaM2: 16 }], {
				source: ctx.source,
				shading,
				sourceId: 'sun-repro',
				baseGain: 1,
				resolveSurfaceAddress: admitted,
			});
			const admittedCtx: ForwardTransportContext = {
				...ctx,
				domain: admittedRig.domain,
				plan: admittedRig.plan,
				resolveSurfaceAddress: admitted,
			};
			const binding = validateForwardProducerBinding(admittedCtx, 'r0', 0, 32);
			expect(binding.ok).toBe(true);
			const baseline: ReturnType<typeof traceForwardRoot>[] = [];
			let baselinePower = 0;
			for (let i = 0; i < 32; i += 1) {
				const traced = traceForwardRoot(admittedCtx, 'r0', i, binding);
				baseline.push(traced);
				baselinePower += traced.sensorPower;
			}
			expect(baselinePower).toBeGreaterThan(0);
			mutableSpec.rules[0]!.result.chartId = 'tampered';
			mutableSpec.default.reason = 'tampered';
			for (let i = 0; i < 32; i += 1) {
				expect(traceForwardRoot(admittedCtx, 'r0', i, binding)).toEqual(baseline[i]);
			}
			const other = admitForwardSurfaceResolver({
				...mutableSpec,
				rules: [
					{
						match: { occurrencePath: sensorPath },
						result: { kind: 's1-chart', chartId: 'leaf-other', u: 0.5, v: 0.5, domainKey: 'world' },
					},
				],
			});
			const recipeInput = {
				source: ctx.source,
				aperture: computeOpticalSceneAperture(scene),
				scene,
				shading,
				spectral: ctx.spectral,
			};
			expect(deriveForwardProducerRecipe({ ...recipeInput, resolveSurfaceAddress: admitted }).physicalRecipeKey).not.toBe(
				deriveForwardProducerRecipe({ ...recipeInput, resolveSurfaceAddress: other }).physicalRecipeKey,
			);
			let toggled = false;
			const rawResolver: ForwardSurfaceResolver = (hit) =>
				toggled ? { kind: 'excluded', reason: 'toggled' } : admitted(hit);
			const rawCtx: ForwardTransportContext = { ...admittedCtx, resolveSurfaceAddress: rawResolver };
			const rawBinding = validateForwardProducerBinding(rawCtx, 'r0', 0, 2);
			expect(rawBinding.ok).toBe(false);
			if (!rawBinding.ok) expect(rawBinding.reason).toBe('unqualified-receiver-resolver');
			expect(() =>
				deriveForwardProducerRecipe({ ...recipeInput, resolveSurfaceAddress: rawResolver }),
			).toThrow('unqualified-receiver-resolver');
			const own = createOwnershipLedger(rig.snapshot, CEILINGS);
			const store = createRawMeasureStore({
				domain: rig.domain,
				ownership: own,
				basisLayout: POWER_LAYOUT,
				plans: [rig.plan],
			});
			const refused = executeForwardRange({
				transport: rawCtx,
				ownership: own,
				store,
				snapshot: rig.snapshot,
				replicateId: 'r0',
				firstOrdinal: 0,
				count: 4,
				attemptId: 'raw-resolver-refused',
				memory: budgetFor(4),
			});
			expect(refused.status).toBe('producer-refused');
			if (refused.status === 'producer-refused') {
				expect(refused.reason).toContain('unqualified-receiver-resolver');
			}
			expect(refused.stats.rootsTraced).toBe(0);
			expect(own.getStatus().activeReservationCount).toBe(0);
			expect(store.getCommittedCounts().bySource).toEqual([]);
		});
	});
});
