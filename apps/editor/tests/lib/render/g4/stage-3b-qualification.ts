/**
 * G4 Stage 3b · reproducible measured qualification report.
 *
 * Deterministic measurements for the accepted Stage 3b formulation: W3 word
 * sweep with connectors and sheet-policy switching, delta-mixture and
 * continuation label probabilities, isolated/unequal-area/feedback/black/
 * sealed-lossless Q fixtures, owner off/double and tagged ownership reference,
 * G3-alone separation, fallback labels and the real V1 primary eye path.
 */
import { Mesh, PlaneGeometry } from 'three';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import { queryOpticalScene } from '$lib/render/optics/query';
import type { OpticalHit, SurfaceShading } from '$lib/render/optics/types';
import { scatterForwardSheet } from '$lib/render/g4/forward-scattering';
import {
	evaluateEyeWalkWord,
	sheetTransmissionAdmittedByExchange,
	sheetTransmissionSetsExchangeGap,
} from '$lib/render/g4/eye-walk';
import {
	eyeSpectralBoundaryLabels,
	traceEyePathSample,
	type EyePathSample,
} from '$lib/render/g4/eye-transport';
import { createCausticQProvider, createV1UReceiverHitResolver, queryCausticQAtHit } from '$lib/render/g4/q-receiver';
import { evaluatePathWordCut, parseUniformPathWord } from '$lib/render/g4/reverse-cut';
import {
	createReceiverMesh,
	type ReceiverMesh,
} from '$lib/render/g4/receiver-coverage';
import type { V1PatchChartBinding } from '$lib/render/g4/receiver-v1-geometry';
import { evaluateExactResponse } from '$lib/render/g4/response-eval';
import {
	createUReceiverStore,
	queryUReceiver,
	type UReceiverIncidentEvent,
	type UReceiverStore,
	type UReceiverStoreEntry,
} from '$lib/render/g4/u-receiver';
import { newStats, tracePathSample, type TraceContext } from '$lib/render/transport/path';
import { createLightSet } from '$lib/render/transport/lights';
import type { Sampler } from '$lib/render/transport/random';
import { lambert, uniformSky } from '../diffuse/fixtures';
import { opticalWorld } from '../diffuse/world';
import { makeReceiverLeaf } from './receiver-test-helpers';
import { runStage3aV1PipelineWitness } from './stage-3a-v1-harness';
import { IDENTITY, makeRgbField } from './stage-3a-fixtures';
import {
	BLACK_SHADING,
	CHARLIE_SHADING,
	COUPLED_SHADING,
	LAMBERT_SHADING,
	U_IDENTITY,
	U_OUTGOING,
	U_POINT,
	U_SUPPORT,
	makeDescriptor,
	makeFabricatedHit,
	makeQProviderFixture,
	makeUStore,
	makeUStoreEntry,
	uQuery,
} from './stage-3b-fixtures';

const PI = Math.PI;
const W3_WORDS = [
	'SQ',
	'SQQ',
	'SQS',
	'SQSQ',
	'SQSQS',
	'SQSQQ',
	'SQSQSQ',
	'SUQ',
	'SQU',
	'SUU',
	'SQTQ',
	'QSQ',
	'S',
	'T',
	'TT',
] as const;
const ORIGIN = [2, 1.5, 0.5] as readonly [number, number, number];
const DIRECTION = [0, -1, 0] as readonly [number, number, number];
const FLOOR_LAMBERT: SurfaceShading = { ...LAMBERT_SHADING, rho: [0.5, 0.5, 0.5] };
const FLOOR_COUPLED: SurfaceShading = { ...COUPLED_SHADING, rho: [0.55, 0.42, 0.3] };
const FLOOR_BLACK: SurfaceShading = { ...LAMBERT_SHADING, rho: [0, 0, 0] };

function constantSampler(value = 0.99): Sampler {
	return {
		next() {
			return value;
		},
		get dimension() {
			return 0;
		},
	};
}

function sequenceSampler(values: readonly number[]): Sampler {
	let index = 0;
	return {
		next() {
			const value = values[Math.min(index, values.length - 1)] ?? 0.5;
			index += 1;
			return value;
		},
		get dimension() {
			return index;
		},
	};
}

function maxAbsDiff(a: readonly number[], b: readonly number[]): number {
	return Math.max(...a.map((value, index) => Math.abs(value - (b[index] ?? 0))));
}

async function buildFloorScene() {
	const floor = new Mesh(new PlaneGeometry(4, 1), lambert(0.5));
	floor.uuid = 'floor-3b-qual';
	floor.position.set(2, 0, 0.5);
	floor.rotation.x = -Math.PI / 2;
	const world = opticalWorld([floor]);
	await world.install();
	const query = queryOpticalScene(world.scene, {
		kind: 'nearest',
		ray: { origin: ORIGIN, direction: DIRECTION, mip: 0 },
	});
	if (query.status !== 'hit') throw new Error(`qualification floor query failed: ${query.status}`);
	return { world, hit: query.hit };
}

function floorMeshAndBinding(instancePath: string, materialId: string) {
	const meshResult = createReceiverMesh({
		partitionGeneration: 'part-3b-qual',
		coverageRevision: 'cov-3b-qual',
		contactRevision: 'contact-3b-qual',
		cells: [
			{
				leaf: makeReceiverLeaf({
					leafId: 'cell-a',
					bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
					chartId: 'chart-1',
					occurrencePath: instancePath,
					domainKey: 'v1-domain:/floor',
					component: 'comp-1',
				}),
				chartAreaScaleM2: 1,
			},
			{
				leaf: makeReceiverLeaf({
					leafId: 'cell-b',
					bounds: { uMin: 1, uMax: 4, vMin: 0, vMax: 1 },
					chartId: 'chart-1',
					occurrencePath: instancePath,
					domainKey: 'v1-domain:/floor',
					component: 'comp-1',
				}),
				chartAreaScaleM2: 1,
			},
		],
	});
	if (!meshResult.ok) throw new Error(`${meshResult.reason}: ${meshResult.message}`);
	const mesh = meshResult.mesh;
	const cellA = mesh.cells.find((cell) => cell.cellId === 'cell-a')!;
	const binding: V1PatchChartBinding = {
		patchKey: 'p-single',
		path: instancePath,
		range: 0,
		side: 0,
		parity: 1,
		material: materialId,
		chartId: 'chart-1',
		chartKey: cellA.chartKey,
		component: cellA.component,
		barrierGroup: cellA.barrierGroup,
		chartAreaScaleM2: 1,
		area: 4,
		triangles: [0, 0, 0, 4, 0, 0, 0, 0, 1, 4, 0, 0, 4, 0, 1, 0, 0, 1],
		frame: {
			origin: [0, 0, 0],
			uAxis: [1, 0, 0],
			vAxis: [0, 0, 1],
			normal: [0, 1, 0],
			parity: 1,
		},
	};
	return { mesh, binding };
}

function floorQProvider(
	mesh: ReceiverMesh,
	binding: V1PatchChartBinding,
	options: {
		readonly fieldValues?: Readonly<Record<string, readonly number[]>>;
		readonly bounce?: readonly [number, number, number];
		readonly off?: boolean;
		readonly responseByCell?: Readonly<Record<string, readonly number[]>>;
	} = {},
) {
	const fieldValues = {
		'cell-a': [1, 2, 3],
		'cell-b': [3, 6, 9],
		...(options.fieldValues ?? {}),
	};
	const fixture = makeQProviderFixture({
		fieldValues,
		bounce: options.bounce ?? [0.2, 0.3, 0.4],
		...(options.responseByCell ? { responseByCell: options.responseByCell } : {}),
	});
	const field = makeRgbField(mesh, fieldValues);
	const readback = options.off
		? {
				...fixture.readback,
				causticStatus: 'off' as const,
				withholdReason: null,
				caustic: { ...fixture.readback.caustic, patches: null },
			}
		: fixture.readback;
	return createCausticQProvider({
		readback,
		field,
		mesh,
		bindings: [binding],
		reflectance: new Map([[binding.material, { rho: [0.5, 0.5, 0.5] as const }]]),
		expected: IDENTITY,
		...(options.responseByCell ? { responseByCell: options.responseByCell } : {}),
	});
}

function floorUStore(
	mesh: ReceiverMesh,
	binding: V1PatchChartBinding,
	hit: OpticalHit,
	family: 'lambert-uncoupled' | 'coupled-dielectric-diffuse',
	options: { readonly doubled?: boolean } = {},
) {
	const resolver = createV1UReceiverHitResolver({ mesh, bindings: [binding] });
	const point = resolver.resolve(hit);
	if (!point || point.kind !== 's1-chart') throw new Error('qualification floor hit unresolved');
	const multiplier = options.doubled ? 2 : 1;
	const event: UReceiverIncidentEvent = {
		eventId: `ev-${family}`,
		sourceId: 'source-u',
		family,
		side: 'front',
		direction: [0, 0, 1],
		power: multiplier,
		kind: 'rgb',
		linearRgb:
			family === 'lambert-uncoupled'
				? [0.4 * multiplier, 0.5 * multiplier, 0.6 * multiplier]
				: [0.3 * multiplier, 0.4 * multiplier, 0.5 * multiplier],
	};
	const descriptor = makeDescriptor({ family });
	const entry: UReceiverStoreEntry = {
		leafId: point.leafId,
		side: 'front',
		support: {
			kind: 's1-chart',
			chartKey: point.chartKey,
			chartId: point.chartId,
			chartAreaScaleM2: 1,
			polygon: [
				[1, 0],
				[4, 0],
				[4, 1],
				[1, 1],
			],
		},
		coverage: 'supported',
		response: descriptor,
		events: [event],
	};
	const store = createUReceiverStore({
		contract: 'g4-u-receiver-store/v1',
		identity: U_IDENTITY,
		entries: [entry],
	});
	return { resolver, point, entry, store };
}

function floorContext(
	world: Awaited<ReturnType<typeof buildFloorScene>>['world'],
	shading: SurfaceShading,
	materialId: string,
) {
	return {
		scene: world.scene,
		shading: new Map([[materialId, shading]]),
		fog: [],
		medium: null,
	};
}

function externalTagsConsistent(sample: EyePathSample): boolean {
	const retainedQ = [0, 0, 0];
	const explicitU = [0, 0, 0];
	for (const contribution of sample.contributions) {
		if (contribution.tag.kind !== 'eye-path-contribution') return false;
		if (contribution.tag.measure !== 'radiance') return false;
		const target = contribution.tag.owner === 'retained-Q' ? retainedQ : explicitU;
		for (let channel = 0; channel < 3; channel++)
			target[channel]! += contribution.tag.rgb[channel]!;
	}
	return (
		maxAbsDiff(retainedQ, sample.ownership.retainedQ) < 1e-12 &&
		maxAbsDiff(explicitU, sample.ownership.explicitU) < 1e-12 &&
		maxAbsDiff(sample.radiance, [
			retainedQ[0]! + explicitU[0]!,
			retainedQ[1]! + explicitU[1]!,
			retainedQ[2]! + explicitU[2]!,
		]) < 1e-12
	);
}

function providerQuery(
	fixture: ReturnType<typeof makeQProviderFixture>,
	hit: OpticalHit,
	options: { readonly responseByCell?: Readonly<Record<string, readonly number[]>> } = {},
) {
	return queryCausticQAtHit(
		{
			readback: fixture.readback,
			field: fixture.field,
			mesh: fixture.fixture.mesh,
			bindings: [fixture.fixture.binding],
			reflectance: fixture.reflectance,
			expected: fixture.expected,
			...(options.responseByCell ? { responseByCell: options.responseByCell } : {}),
		},
		hit,
	);
}

export async function runStage3bQualification() {
	const fixture = makeQProviderFixture();
	const hitA = makeFabricatedHit([0.5, 0, 0.5], '/floor');
	const hitB = makeFabricatedHit([2.5, 0, 0.5], '/floor');

	const wordResults = [];
	let allW3MatchStage1 = true;
	let connectorChecks = 0;
	let connectorsPreserved = true;
	for (const word of W3_WORDS) {
		for (const breaksExchange of [true, false]) {
			const eye = evaluateEyeWalkWord(word, { sheetBreaksExchange: breaksExchange });
			const stage1 = evaluatePathWordCut(parseUniformPathWord(word, breaksExchange));
			const match = JSON.stringify(eye.scoredLightIndices) === JSON.stringify(stage1.reverseScoredLightIndices);
			if (!match) allW3MatchStage1 = false;
			wordResults.push({
				word,
				breaksExchange,
				q: eye.scoredLightIndices.q,
				u: eye.scoredLightIndices.u,
				stage1Match: match,
			});
		}
		const base = evaluateEyeWalkWord(word);
		for (let position = 0; position <= word.length; position++) {
			const connected = `${word.slice(0, position)}C${word.slice(position)}`;
			const result = evaluateEyeWalkWord(connected);
			const mapIndex = (index: number) => (index < position ? index : index + 1);
			connectorChecks += 1;
			if (
				JSON.stringify(result.scoredLightIndices) !==
					JSON.stringify({
						q: base.scoredLightIndices.q.map(mapIndex),
						u: base.scoredLightIndices.u.map(mapIndex),
					}) ||
				JSON.stringify(result.state) !== JSON.stringify(base.state)
			)
				connectorsPreserved = false;
		}
	}

	const sheetPolicies = [];
	for (const policy of ['stage3a-d1-reject-all', 'unit-sheet-admitted'] as const) {
		for (const physicalBreak of [false, true]) {
			const admitted = sheetTransmissionAdmittedByExchange(policy, physicalBreak);
			const gap = sheetTransmissionSetsExchangeGap(policy, physicalBreak);
			sheetPolicies.push({
				policy,
				physicalBreak,
				admitted,
				gap,
				coupled: admitted === !gap,
				sqtqUnit: evaluateEyeWalkWord('SQTQ', {
					exchangePolicy: policy,
					unitTransmission: !physicalBreak,
				}).scoredLightIndices.q,
			});
		}
	}

	const sheetHit = makeFabricatedHit([0, 0, 0], '/sheet', {
		normal: [0, 0, 1],
		mediumInterface: {
			kind: 'thin-sheet',
			transmission: [0.8, 0.7, 0.6],
			sheetColour: [0.5, 0.5, 0.5],
			roughness: 0,
		},
	});
	// Independent closed form: IOR 1.5 normal-incidence interface F = 1/25,
	// two-interface incoherent R_sheet = 2F/(1+F) = 1/13, T_sheet = 12/13.
	// A neutral 0.5 linear filter makes reflected probability 1/7.
	const interfaceF = ((1.5 - 1) / (1.5 + 1)) ** 2;
	const sheetReflectCoefficient = (2 * interfaceF) / (1 + interfaceF);
	const sheetTransmitCoefficient = (1 - interfaceF) / (1 + interfaceF);
	const neutralFilter = 0.5;
	const expectedReflect =
		sheetReflectCoefficient / (sheetReflectCoefficient + neutralFilter * sheetTransmitCoefficient);
	const expectedTransmit = 1 - expectedReflect;
	let sheetReflectCount = 0;
	let sheetTransmitCount = 0;
	let sheetWeightsFinite = true;
	let sheetBreakFlag = true;
	const sheetSamples = 1000;
	for (let i = 0; i < sheetSamples; i++) {
		const scatter = scatterForwardSheet(sheetHit, [0, 0, -1], null, (i + 0.5) / sheetSamples);
		if (scatter.outcome === 'reflect') {
			sheetReflectCount += 1;
			if (!scatter.weight.every(Number.isFinite)) sheetWeightsFinite = false;
		} else if (scatter.outcome === 'transmit') {
			sheetTransmitCount += 1;
			if (!scatter.weight.every(Number.isFinite)) sheetWeightsFinite = false;
			if (scatter.breaksExchange !== true) sheetBreakFlag = false;
		}
	}
	const unitSheetHit = makeFabricatedHit([0, 0, 0], '/unit-sheet', {
		normal: [0, 0, 1],
		mediumInterface: { kind: 'thin-sheet', transmission: [1, 1, 1], roughness: 0 },
	});
	const unitSheet = scatterForwardSheet(unitSheetHit, [0, 0, -1], null, 0.5);

	const { world, hit } = await buildFloorScene();
	const { mesh, binding } = floorMeshAndBinding(hit.instancePath, hit.materialId);
	const floorLightsCtx = floorContext(world, FLOOR_LAMBERT, hit.materialId);
	const qProvider = floorQProvider(mesh, binding);
	const qDirect = qProvider.query(hit);
	if (!qDirect.ok) throw new Error(`floor Q direct failed: ${qDirect.reason}`);
	const qBaseSample = traceEyePathSample({
		ctx: floorLightsCtx,
		origin: ORIGIN,
		direction: DIRECTION,
		sampler: constantSampler(),
		pixelOwner: 'qual-q',
		qProvider,
	});
	const qOffSample = traceEyePathSample({
		ctx: floorLightsCtx,
		origin: ORIGIN,
		direction: DIRECTION,
		sampler: constantSampler(),
		pixelOwner: 'qual-q-off',
		qProvider: floorQProvider(mesh, binding, { off: true }),
	});
	const uCoupled = floorUStore(mesh, binding, hit, 'coupled-dielectric-diffuse');
	const uCoupledSample = traceEyePathSample({
		ctx: floorContext(world, FLOOR_COUPLED, hit.materialId),
		origin: ORIGIN,
		direction: DIRECTION,
		sampler: constantSampler(),
		pixelOwner: 'qual-u',
		uStore: uCoupled.store,
		uPointResolver: (candidate) => uCoupled.resolver.resolve(candidate),
		uExpectedIdentity: U_IDENTITY,
	});
	const uLambert = floorUStore(mesh, binding, hit, 'lambert-uncoupled');
	const uLambertExact = evaluateExactResponse(uLambert.entry.response, uLambert.entry.events, [0, 0, 1]);
	const lambertFallbackSample = traceEyePathSample({
		ctx: floorLightsCtx,
		origin: ORIGIN,
		direction: DIRECTION,
		sampler: constantSampler(),
		pixelOwner: 'qual-q-off-u',
		qProvider: floorQProvider(mesh, binding, { off: true }),
		uStore: uLambert.store,
		uPointResolver: (candidate) => uLambert.resolver.resolve(candidate),
		uExpectedIdentity: U_IDENTITY,
	});
	const coupledNoU = traceEyePathSample({
		ctx: floorContext(world, FLOOR_COUPLED, hit.materialId),
		origin: ORIGIN,
		direction: DIRECTION,
		sampler: constantSampler(),
		pixelOwner: 'qual-u-off',
		qProvider,
	});
	const depthCap = traceEyePathSample({
		ctx: floorLightsCtx,
		origin: ORIGIN,
		direction: DIRECTION,
		sampler: constantSampler(),
		pixelOwner: 'qual-depth-cap',
		qProvider,
		maxDepth: 0,
	});
	const workCap = traceEyePathSample({
		ctx: floorLightsCtx,
		origin: ORIGIN,
		direction: DIRECTION,
		sampler: constantSampler(),
		pixelOwner: 'qual-work-cap',
		qProvider,
		maxTriangleBudget: 0,
	});

	const qDouble = floorQProvider(mesh, binding, {
		fieldValues: { 'cell-a': [2, 4, 6], 'cell-b': [6, 12, 18] },
		bounce: [0.4, 0.6, 0.8],
	});
	const qDoubleHit = qDouble.query(hit);
	if (!qDoubleHit.ok) throw new Error(`doubled Q failed: ${qDoubleHit.reason}`);

	const uBaseStore = makeUStore({ entries: [makeUStoreEntry()] });
	const uBaseQuery = queryUReceiver(uBaseStore, uQuery({ sourceIds: ['source-a'] }));
	if (!uBaseQuery.ok) throw new Error(`U base query failed: ${uBaseQuery.reason}`);
	const doubledEvent: UReceiverIncidentEvent = {
		eventId: 'ev-a',
		sourceId: 'source-a',
		family: 'lambert-uncoupled',
		side: 'front',
		direction: [0.2, 0, Math.sqrt(1 - 0.2 * 0.2)],
		power: 2,
		kind: 'rgb',
		linearRgb: [0.8, 1, 1.2],
	};
	const uDoubleStore = makeUStore({ entries: [makeUStoreEntry({ events: [doubledEvent] })] });
	const uDoubleQuery = queryUReceiver(uDoubleStore, uQuery({ sourceIds: ['source-a'] }));
	if (!uDoubleQuery.ok) throw new Error(`U doubled query failed: ${uDoubleQuery.reason}`);

	const continuationSamples = 64;
	let specularLabels = 0;
	let diffuseLabels = 0;
	let scoredUAll = true;
	let maxOwnershipDrift = 0;
	let referenceU: readonly number[] | null = null;
	for (let i = 0; i < continuationSamples; i++) {
		const sample = traceEyePathSample({
			ctx: floorContext(world, FLOOR_COUPLED, hit.materialId),
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: sequenceSampler([0.0, 0.5, 0.5, (i + 0.5) / continuationSamples]),
			pixelOwner: `qual-label-${i}`,
			qProvider,
			uStore: uCoupled.store,
			uPointResolver: (candidate) => uCoupled.resolver.resolve(candidate),
			uExpectedIdentity: U_IDENTITY,
		});
		if (sample.stats.scoredU !== 1 || sample.contributions.length !== 1) scoredUAll = false;
		if (sample.labels.includes('specular-continuation')) specularLabels += 1;
		if (sample.labels.includes('diffuse-continuation')) diffuseLabels += 1;
		if (referenceU === null) referenceU = sample.radiance;
		else maxOwnershipDrift = Math.max(maxOwnershipDrift, maxAbsDiff(referenceU, sample.radiance));
	}

	const isolated = providerQuery(fixture, hitA);
	const unequalResponse = {
		'cell-a': [0.1, 0.2, 0.3] as const,
		'cell-b': [0.9, 0.8, 0.7] as const,
	};
	const unequalFixture = makeQProviderFixture({
		fieldValues: { 'cell-a': [1, 2, 3], 'cell-b': [3, 6, 9] },
		bounce: [0.1, 0.2, 0.3],
		responseByCell: unequalResponse,
	});
	const unequalA = providerQuery(unequalFixture, hitA, { responseByCell: unequalResponse });
	const unequalB = providerQuery(unequalFixture, hitB, { responseByCell: unequalResponse });

	const feedbackSeries = [0.5, 0.85].map((rho) => {
		const bounceScalar = (rho * rho) / (1 - rho);
		const seriesFixture = makeQProviderFixture({
			fieldValues: { 'cell-a': [1, 1, 1], 'cell-b': [1, 1, 1] },
			bounce: [bounceScalar, bounceScalar, bounceScalar],
			responseByCell: { 'cell-a': [rho, rho, rho], 'cell-b': [rho, rho, rho] },
			rho: [rho, rho, rho],
		});
		const result = providerQuery(seriesFixture, hitA, {
			responseByCell: { 'cell-a': [rho, rho, rho], 'cell-b': [rho, rho, rho] },
		});
		const analytic = rho / (1 - rho) / PI;
		return {
			rho,
			analytic,
			measured: result.ok ? result.radiance[0]! : Number.NaN,
			relativeError: result.ok ? Math.abs(result.radiance[0]! / analytic - 1) : Number.NaN,
		};
	});
	const sealedLosslessFixture = makeQProviderFixture({
		causticStatus: 'withheld',
		withholdReason: 'sealed-lossless-no-absorption',
	});
	const sealedLosslessProvider = createCausticQProvider({
		readback: sealedLosslessFixture.readback,
		field: sealedLosslessFixture.field,
		mesh: sealedLosslessFixture.fixture.mesh,
		bindings: [sealedLosslessFixture.fixture.binding],
		reflectance: sealedLosslessFixture.reflectance,
		expected: sealedLosslessFixture.expected,
	});
	const sealedLosslessResult = sealedLosslessProvider.query(hitA);
	const blackFixture = makeQProviderFixture({
		fieldValues: { 'cell-a': [1, 1, 1], 'cell-b': [1, 1, 1] },
		bounce: [0, 0, 0],
		responseByCell: { 'cell-a': [0, 0, 0], 'cell-b': [0, 0, 0] },
		rho: [0, 0, 0],
	});
	const blackProviderResult = providerQuery(blackFixture, hitA, {
		responseByCell: { 'cell-a': [0, 0, 0], 'cell-b': [0, 0, 0] },
	});
	const blackEyeSample = traceEyePathSample({
		ctx: floorContext(world, FLOOR_BLACK, hit.materialId),
		origin: ORIGIN,
		direction: DIRECTION,
		sampler: constantSampler(),
		pixelOwner: 'qual-black',
		qProvider,
	});
	const g3OnlyEye = traceEyePathSample({
		ctx: floorLightsCtx,
		origin: ORIGIN,
		direction: DIRECTION,
		sampler: constantSampler(),
		pixelOwner: 'qual-g3-alone',
	});
	const g3Sources = {
		sky: uniformSky(1) as unknown as DiffuseSources['sky'],
		lights: [],
		key: 'sky',
	} as DiffuseSources;
	const g3Ctx: TraceContext = {
		scene: world.scene,
		lights: createLightSet(g3Sources, 1),
		shading: new Map([[hit.materialId, FLOOR_LAMBERT]]),
		closure: null,
		fog: [],
		medium: null,
		stats: newStats(),
	};
	const g3Sample = tracePathSample(
		g3Ctx,
		{ origin: ORIGIN, direction: DIRECTION, stack: [], stratum: 0, rotation: 0 },
		constantSampler(0.5),
	);

	const qQ = qBaseSample.contributions.filter((entry) => entry.tag.term === 'Q');
	const uU = uCoupledSample.contributions.filter((entry) => entry.tag.term === 'U');
	const fullTaggedReference = [0, 1, 2].map(
		(channel) => qBaseSample.radiance[channel]! + uCoupledSample.radiance[channel]!,
	);
	const uCoupledExact = evaluateExactResponse(uCoupled.entry.response, uCoupled.entry.events, [0, 0, 1]);
	const exclusiveReplacement = [0, 1, 2].map(
		(channel) => (qDirect.radiance[channel] ?? 0) + (uCoupledExact.rgb[channel] ?? 0),
	);
	const ownerSwitch = {
		qBase: [...qBaseSample.radiance],
		qDoubled: qDoubleHit.ok ? [...qDoubleHit.radiance] : null,
		qDoubleRatio: qDoubleHit.ok ? qDoubleHit.radiance[0]! / qDirect.radiance[0]! : null,
		qOffToU: {
			radiance: [...lambertFallbackSample.radiance],
			owner: lambertFallbackSample.contributions[0]?.tag.owner ?? null,
			exactResidual:
				lambertFallbackSample.contributions.length === 1
					? maxAbsDiff(lambertFallbackSample.contributions[0]!.tag.response, uLambertExact.rgb)
					: Number.POSITIVE_INFINITY,
			labels: lambertFallbackSample.fallback.labels,
		},
		uBase: [...uCoupledSample.radiance],
		uDoubled: uDoubleQuery.ok ? [...uDoubleQuery.rgb] : null,
		uDoubleRatio: uDoubleQuery.ok ? uDoubleQuery.rgb[0]! / uBaseQuery.rgb[0]! : null,
		uOffToQ: {
			radiance: [...coupledNoU.radiance],
			qualified: coupledNoU.qualified,
			omissions: coupledNoU.omissions.map((entry) => entry.reason),
			owner: coupledNoU.contributions[0]?.tag.owner ?? null,
		},
	};

	const realStage3a = await runStage3aV1PipelineWitness();
	const realProvider = createCausticQProvider({
		readback: realStage3a.witness.readback,
		field: realStage3a.witness.field,
		mesh: realStage3a.witness.mesh,
		bindings: realStage3a.witness.bindings,
		reflectance: realStage3a.witness.reflectance,
		expected: realStage3a.witness.identity,
	});
	let realCandidate:
		| {
				readonly origin: readonly [number, number, number];
				readonly hit: OpticalHit;
				readonly result: ReturnType<typeof realProvider.query>;
		  }
		| undefined;
	const realRejections: string[] = [];
	const floorCandidatePoints: [number, number][] = [];
	for (const binding of realStage3a.witness.bindings) {
		const tris = binding.triangles;
		for (let offset = 0; offset + 8 < tris.length; offset += 9) {
			const cx = (tris[offset]! + tris[offset + 3]! + tris[offset + 6]!) / 3;
			const cz = (tris[offset + 2]! + tris[offset + 5]! + tris[offset + 8]!) / 3;
			if (Math.abs(cx) < 0.6 && Math.abs(cz) < 0.6) continue;
			floorCandidatePoints.push([cx, cz]);
			break;
		}
	}
	for (const [x, z] of floorCandidatePoints) {
		const origin = [x, 1.5, z] as const;
		const query = queryOpticalScene(realStage3a.witness.world.scene, {
			kind: 'nearest',
			ray: { origin, direction: DIRECTION, mip: 0 },
		});
		if (query.status !== 'hit') {
			realRejections.push(`${x},${z}:${query.status}`);
			continue;
		}
		const result = realProvider.query(query.hit);
		if (!result.ok) {
			realRejections.push(`${x},${z}:${result.status}:${result.reason}`);
			continue;
		}
		realCandidate = { origin, hit: query.hit, result };
		break;
	}
	if (!realCandidate)
		throw new Error(
			`real Stage 3a pipeline witness found no covered floor hit (${realRejections.join('; ')})`,
		);
	if (!realCandidate.result.ok) throw new Error('real Stage 3a Q query was not usable');
	const realQ = realCandidate.result;
	const realEye = traceEyePathSample({
		ctx: {
			scene: realStage3a.witness.world.scene,
			shading: new Map([
				[realCandidate.hit.materialId, { ...FLOOR_LAMBERT, rho: [0.5, 0.5, 0.5] }],
			]),
			fog: [],
			medium: null,
		},
		origin: realCandidate.origin,
		direction: DIRECTION,
		sampler: constantSampler(),
		pixelOwner: 'qual-real-3a',
		qProvider: realProvider,
	});
	const realEyeError = maxAbsDiff(realEye.radiance, realQ.radiance);
	const realEyeOwner = realEye.contributions[0]?.tag.owner ?? null;
	const realEyeTags = externalTagsConsistent(realEye);

	const report = {
		stage: '3b' as const,
		contracts: {
			eyeEstimator:
				'separate sampler, throughput, termination, eligibility; no ordinary closure, emission, environment, fog source, diffuse NEE or specular NEE',
			qAuthority: 'Stage 3a local H_Q = (rho_cell E_field + bounce_patch) / pi; no second solver',
			uAuthority: 'Stage 4a exact per-source response over retained directional events',
			ordinaryG3: 'unchanged; G3-alone sample is independent of the caustic eye walk',
			newSolver: false,
		},
		w3: {
			wordSweep: {
				allMatchStage1: allW3MatchStage1,
				results: wordResults,
				connectors: { checks: connectorChecks, allPreserved: connectorsPreserved },
				sheetPolicies,
			},
			deltaMixtureLabels: {
				samples: sheetSamples,
				reflectCount: sheetReflectCount,
				transmitCount: sheetTransmitCount,
				reflectProbability: sheetReflectCount / sheetSamples,
				transmitProbability: sheetTransmitCount / sheetSamples,
				expectedReflect: expectedReflect,
				expectedTransmit: expectedTransmit,
				maxProbabilityError: Math.max(
					Math.abs(sheetReflectCount / sheetSamples - expectedReflect),
					Math.abs(sheetTransmitCount / sheetSamples - expectedTransmit),
				),
				probabilitySumError: Math.abs(
					sheetReflectCount / sheetSamples + sheetTransmitCount / sheetSamples - 1,
				),
				weightsFinite: sheetWeightsFinite,
				nonUnitSheetBreaksExchange: sheetBreakFlag,
				unitSheet: {
					outcome: unitSheet.outcome,
					breaksExchange: unitSheet.outcome === 'transmit' ? unitSheet.breaksExchange : null,
				},
			},
			continuationLabelSweep: {
				samples: continuationSamples,
				specularLabels,
				diffuseLabels,
				specularProbability: specularLabels / continuationSamples,
				diffuseProbability: diffuseLabels / continuationSamples,
				probabilitySumError: Math.abs(
					(specularLabels + diffuseLabels) / continuationSamples - 1,
				),
				allSamplesScoredUOnce: scoredUAll,
				maxOwnershipDrift,
			},
			isolatedPatch: {
				ok: isolated.ok,
				radiance: isolated.ok ? [...isolated.radiance] : null,
				localExitance: isolated.ok ? [...isolated.localExitance] : null,
				bounceExitance: isolated.ok ? [...isolated.bounceExitance] : null,
				expected: isolated.ok
					? [
							(0.5 * 1 + 0.2) / PI,
							(0.5 * 2 + 0.3) / PI,
							(0.5 * 3 + 0.4) / PI,
						]
					: null,
				error:
					isolated.ok
						? maxAbsDiff(isolated.radiance, [
								(0.5 * 1 + 0.2) / PI,
								(0.5 * 2 + 0.3) / PI,
								(0.5 * 3 + 0.4) / PI,
							])
						: null,
				labels: isolated.ok ? isolated.labels : [],
			},
			unequalAreaHeterogeneous: {
				cellA: unequalA.ok
					? {
							radiance: [...unequalA.radiance],
							localExitance: [...unequalA.localExitance],
							area: 1,
						}
					: null,
				cellB: unequalB.ok
					? {
							radiance: [...unequalB.radiance],
							localExitance: [...unequalB.localExitance],
							area: 3,
						}
					: null,
				productBeforeAverage: (() => {
					if (!unequalA.ok || !unequalB.ok) return null;
					const exact =
						(1 * unequalA.localExitance[0]! + 3 * unequalB.localExitance[0]!) / 4;
					// Naive mean(rho) * mean(E): ((1*0.1 + 3*0.9)/4) * ((1*1 + 3*3)/4) = 1.75.
					const naive = ((1 * 0.1 + 3 * 0.9) / 4) * ((1 * 1 + 3 * 3) / 4);
					return { exactAreaWeighted: exact, naiveUniform: naive, difference: exact - naive };
				})(),
				error:
					unequalA.ok && unequalB.ok
						? Math.max(
								maxAbsDiff(unequalA.radiance, [
									(0.1 * 1 + 0.1) / PI,
									(0.2 * 2 + 0.2) / PI,
									(0.3 * 3 + 0.3) / PI,
								]),
								maxAbsDiff(unequalB.radiance, [
									(0.9 * 3 + 0.1) / PI,
									(0.8 * 6 + 0.2) / PI,
									(0.7 * 9 + 0.3) / PI,
								]),
							)
						: null,
			},
			feedbackSeries,
			black: {
				providerOk: blackProviderResult.ok,
				providerRadiance: blackProviderResult.ok ? [...blackProviderResult.radiance] : null,
				providerLabels: blackProviderResult.ok ? blackProviderResult.labels : [],
				eyeContributions: blackEyeSample.contributions.length,
				eyeLabels: blackEyeSample.labels,
			},
			sealedLossless: {
				providerAvailable: sealedLosslessProvider.isAvailable(),
				status: sealedLosslessResult.ok ? 'ok' : sealedLosslessResult.status,
				reason: sealedLosslessResult.ok ? null : sealedLosslessResult.reason,
			},
			owners: {
				qContributionCount: qQ.length,
				uContributionCount: uU.length,
				qSample: {
					radiance: [...qBaseSample.radiance],
					owner: qBaseSample.contributions[0]?.tag.owner ?? null,
					term: qBaseSample.contributions[0]?.tag.term ?? null,
					externalTagsConsistent: externalTagsConsistent(qBaseSample),
				},
				uSample: {
					radiance: [...uCoupledSample.radiance],
					owner: uCoupledSample.contributions[0]?.tag.owner ?? null,
					term: uCoupledSample.contributions[0]?.tag.term ?? null,
					externalTagsConsistent: externalTagsConsistent(uCoupledSample),
					fallbackLabels: uCoupledSample.fallback.labels,
				},
				offDouble: ownerSwitch,
				fullTaggedReference,
				exclusiveReplacement,
				fullReferenceResidual: maxAbsDiff(fullTaggedReference, exclusiveReplacement),
				g3Alone: {
					eyeWithoutInputs: {
						radiance: [...g3OnlyEye.radiance],
						mode: g3OnlyEye.mode,
						labels: g3OnlyEye.labels,
					},
					g3Ordinary: {
						radiance: [...g3Sample.radiance],
						qualified: g3Sample.qualified,
					},
				},
			},
			spectralBoundary: {
				nullLabels: [...eyeSpectralBoundaryLabels(null)],
				activeLabels: [...eyeSpectralBoundaryLabels(550)],
			},
		},
		vignettes: {
			qPrimary: {
				mode: qBaseSample.mode,
				pathWord: qBaseSample.pathWord,
				owner: qBaseSample.contributions[0]?.tag.owner ?? null,
				fallback: qBaseSample.fallback,
				qualified: qBaseSample.qualified,
				labels: qBaseSample.labels,
				stats: qBaseSample.stats,
			},
			uExplicit: {
				mode: uCoupledSample.mode,
				pathWord: uCoupledSample.pathWord,
				owner: uCoupledSample.contributions[0]?.tag.owner ?? null,
				fallback: uCoupledSample.fallback,
				qualified: uCoupledSample.qualified,
				labels: uCoupledSample.labels,
				stats: uCoupledSample.stats,
			},
			explicitFallback: {
				labels: lambertFallbackSample.labels,
				fallback: lambertFallbackSample.fallback,
				qualified: lambertFallbackSample.qualified,
				omissions: lambertFallbackSample.omissions.length,
			},
			missingResponse: {
				omissionReasons: qOffSample.omissions.map((entry) => entry.reason),
				qualified: qOffSample.qualified,
				labels: qOffSample.labels,
			},
			depthCap: {
				reason: depthCap.termination.reason,
				label: depthCap.termination.label,
				omittedMassBound: depthCap.termination.omittedMassBound,
				terminal: depthCap.fallback.terminal,
			},
			workCap: {
				reason: workCap.termination.reason,
				label: workCap.termination.label,
				omittedMassBound: workCap.termination.omittedMassBound,
				terminal: workCap.fallback.terminal,
			},
		},
		realStage3aReadback: {
			pipeline: {
				domain: realStage3a.witness.readback.domain,
				qualified: realStage3a.witness.readback.qualified,
				causticStatus: realStage3a.witness.readback.causticStatus,
				meshCells: realStage3a.witness.mesh.cells.length,
				bindings: realStage3a.witness.bindings.length,
				fieldCells: realStage3a.witness.field.cellIds.length,
				fieldStatus: realStage3a.witness.field.status,
			},
			hit: {
				point: [...realCandidate.hit.position],
				path: realCandidate.hit.instancePath,
				patchKey: realQ.patchKey,
				cellId: realQ.cellId,
				chartKey: realQ.chartKey,
			},
			q: {
				radiance: [...realQ.radiance],
				labels: [...realQ.labels],
				qualified: realQ.qualified,
			},
			eye: {
				mode: realEye.mode,
				pathWord: realEye.pathWord,
				qualified: realEye.qualified,
				radiance: [...realEye.radiance],
				owner: realEyeOwner,
				contributionCount: realEye.contributions.length,
				labels: realEye.labels,
				radianceAbsoluteError: realEyeError,
				externalTagsConsistent: realEyeTags,
			},
		},
		custody: {
			fixtures: 'deterministic synthetic Q/U fixtures; real V1 optical floor (4 m x 1 m); real Stage 2c worker -> Stage 3a Q-only RHS -> D1 -> world readback/field pipeline',
			memoryHighWater:
				'No new capacity ledger, resident cache, solver or worker protocol was added; eye snapshots are per-sample stack/contribution arrays only.',
			uncertainty: 'Deterministic single-run qualification witnesses, not independent acceptance custody.',
		},
	};
	const gates = {
		wordSweepMatchesStage1: allW3MatchStage1,
		connectorsPreserved: connectorsPreserved,
		sheetPoliciesCoupled: sheetPolicies.every((entry) => entry.coupled),
		deltaMixtureProbability: report.w3.deltaMixtureLabels.maxProbabilityError < 0.01,
		deltaMixtureNormalized: report.w3.deltaMixtureLabels.probabilitySumError < 1e-12,
		deltaMixtureFinite: sheetWeightsFinite,
		nonUnitSheetBreak: sheetBreakFlag,
		unitSheetAdmitted: unitSheet.outcome === 'transmit' && unitSheet.breaksExchange === false,
		continuationLabelsNormalized: report.w3.continuationLabelSweep.probabilitySumError < 1e-12,
		continuationScoresUAll: scoredUAll,
		continuationOwnershipConstant: maxOwnershipDrift < 1e-12,
		isolatedPatchExact: isolated.ok && (report.w3.isolatedPatch.error ?? 1) < 1e-12,
		unequalAreaExact: (report.w3.unequalAreaHeterogeneous.error ?? 1) < 1e-12,
		feedbackSeriesExact: feedbackSeries.every((entry) => entry.relativeError < 1e-12),
		blackSampledZero:
			blackProviderResult.ok && blackProviderResult.labels.includes('sampled-zero'),
		blackEyeNoScattering: blackEyeSample.contributions.length === 0,
		sealedLosslessWithheld:
			!sealedLosslessProvider.isAvailable() &&
			sealedLosslessResult.ok === false &&
			sealedLosslessResult.reason === 'q-readback-withheld',
		qOwnerExclusive: qQ.length === 1 && qBaseSample.contributions[0]?.tag.owner === 'retained-Q',
		uOwnerExclusive: uU.length === 1 && uCoupledSample.contributions[0]?.tag.owner === 'explicit-U',
		taggedOwnershipConsistent:
			externalTagsConsistent(qBaseSample) && externalTagsConsistent(uCoupledSample),
		qDoubleLinear:
			ownerSwitch.qDoubleRatio !== null && Math.abs(ownerSwitch.qDoubleRatio - 2) < 1e-12,
		uDoubleLinear:
			ownerSwitch.uDoubleRatio !== null && Math.abs(ownerSwitch.uDoubleRatio - 2) < 1e-12,
		qOffFallsBackToExactU:
			ownerSwitch.qOffToU.owner === 'explicit-U' &&
			(ownerSwitch.qOffToU.exactResidual ?? 1) < 1e-12,
		uOffWithholdsCoupled:
			ownerSwitch.uOffToQ.qualified === false &&
			ownerSwitch.uOffToQ.omissions.includes('u-response-unavailable'),
		fullTaggedReferenceMatches: maxAbsDiff(fullTaggedReference, exclusiveReplacement) < 1e-12,
		g3AloneIndependent:
			g3OnlyEye.radiance.every((value) => value === 0) &&
			g3OnlyEye.labels.includes('g3-only-fallback') &&
			g3Sample.qualified &&
			g3Sample.radiance.some((value) => value > 0),
		qPrimaryQualified:
			qBaseSample.qualified &&
			qBaseSample.pathWord === 'Q' &&
			qBaseSample.fallback.explicitU === false,
		uExplicitQualified:
			uCoupledSample.qualified &&
			uCoupledSample.mode === 'full-explicit' &&
			uCoupledSample.fallback.explicitU === true,
		fallbackLabelled:
			lambertFallbackSample.qualified &&
			lambertFallbackSample.labels.includes('explicit-u-fallback'),
		missingResponseLabelled:
			qOffSample.qualified === false &&
			qOffSample.omissions.some((entry) => entry.label.startsWith('missing-response:')),
		capsLabelled:
			depthCap.termination.label === 'terminal-depth-cap' &&
			depthCap.fallback.terminal &&
			workCap.termination.label === 'terminal-work-cap' &&
			workCap.fallback.terminal,
		realStage3aReadbackConsumed:
			realProvider.isAvailable() &&
			realStage3a.witness.readback.domain === 'world' &&
			realStage3a.witness.readback.qualified &&
			realQ.qualified &&
			realQ.labels.includes('stage-3a-caustic-bounce'),
		realStage3aEyeConsumesReadback:
			realEye.qualified &&
			realEye.mode === 'gated-hybrid' &&
			realEyeOwner === 'retained-Q' &&
			realEye.contributions.length === 1 &&
			realEyeError < 1e-12 &&
			realEyeTags &&
			realEye.labels.includes('local-q-exact') &&
			realQ.labels.every((label) => realEye.labels.includes(label)),
		spectralBoundaryLabels:
			eyeSpectralBoundaryLabels(null).length === 0 &&
			eyeSpectralBoundaryLabels(550).includes('spectral-eye-suffix-rgb-boundary') &&
			eyeSpectralBoundaryLabels(550).includes('dispersive-eye-suffix-replay-required'),
	};
	return { ...report, gates };
}

export type Stage3bQualificationReport = Awaited<ReturnType<typeof runStage3bQualification>>;
