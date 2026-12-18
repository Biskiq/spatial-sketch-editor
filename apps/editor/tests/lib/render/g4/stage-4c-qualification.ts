/**
 * G4 Stage 4c · reproducible measured qualification for E9, E11, E12, E14,
 * F3, F4, F8, F13, H2, U1, U3 and U4.
 *
 * Every fixture is the real V1 optical floor/box/slab fixture or the real
 * Stage 3a/3c witness; synthetic data is used only for the spectral receiver
 * field feeding the V1 dispersive slab. Returns a compact deterministic report
 * printed by `apps/editor/tests/e2e/g4-stage-4c/run.ts`.
 */
import { BoxGeometry, Mesh, PlaneGeometry } from 'three';
import { evaluateCraftBsdfSplit } from '@portfolio/project-model/materials';
import { PRODUCTION_DIFFUSE_OPTIONS } from '$lib/render/skylight/bounce-d1';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import { CALIBRATED_RESPONSE, reproduceSrgb8 } from '$lib/render/presentation/reproduction';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { surfaceShading } from '$lib/render/transport/shading';
import {
	basis,
	LAMBDA_MIN_NM,
	LAMBDA_MAX_NM,
	projection,
} from '$lib/render/transport/spectrum';
import { sampler as createStreamSampler, type Sampler } from '$lib/render/transport/random';
import { queryOpticalScene } from '$lib/render/optics/query';
import type { OpticalHit, SurfaceShading } from '$lib/render/optics/types';
import { G4ContractError, G4_IDENTITY_VERSION, G4_RECIPE_VERSION } from '$lib/render/g4/contract';
import {
	createResponseDescriptor,
	type AngularBasis,
	type DiffuseResponseFamily,
	type ResponseDescriptor,
	type ResponseSpanQuery,
} from '$lib/render/g4/response';
import {
	accumulateSeparableMoments,
	evaluateExactKernelRgb,
	evaluateExactResponse,
	evaluateRgbKernel,
	evaluateSeparableResponse,
	relightSpectralLambertMoments,
	resolveDiffuseKernel,
	supportsSeparableMoments,
	supportsWetFilmDescriptor,
	wetFilmCraftBsdf,
	type ResponseIncidentEvent,
	type Rgb,
} from '$lib/render/g4/response-eval';
import {
	createDirectionalBinRepresentation,
	createFieldMatchedRepresentation,
	createLowRankRepresentation,
	estimateRepresentationBytes,
	evaluateBoundedRepresentation,
	representationKernelCallsPerQuery,
	representationPolicyFor,
	validateFieldMatchedRepresentation,
	type FieldMatchedQualification,
} from '$lib/render/g4/response-compression';
import {
	admitWetFilmDescriptor,
	createWetFilmShading,
	diagonalVariance,
	quadraticCovariance,
	spectralFirstDisplayOutput,
	transformCovarianceWithParity,
	withWetFilm,
} from '$lib/render/g4/spectral-integration';
import {
	auditCoupledBundleTransport,
	evaluateCoupledBundleCovariance,
} from '$lib/render/g4/spectral-bundles';
import {
	buildCommonNodeWitness,
	compareEyeSuffixResults,
	createDispersiveEyeQuadrature,
	createUniformEyeQuadrature,
	evaluateRgbBoundaryHandoff,
	joinDispersiveEyeSuffix,
	measureEyeSuffixPrismOrder,
	replayDispersiveEyeSuffix,
} from '$lib/render/g4/spectral-eye-suffix';
import { compositeGaussLegendre, tracePrism } from '$lib/render/g4/spectral-references';
import {
	projectDisplayNonNegative,
} from '$lib/render/g4/spectral-projection';
import {
	traceEyePathSample,
	type EyeTransportContext,
} from '$lib/render/g4/eye-transport';
import { composeCausticSample } from '$lib/render/g4/composition-policy';
import { buildCausticPublication, buildCausticTraceRuntime, projectPublicationDisplayLinear, type CausticPublication } from '$lib/render/g4/publication';
import { createCausticQProvider } from '$lib/render/g4/q-receiver';
import {
	createUReceiverStore,
	queryUReceiver,
	type UReceiverIncidentEvent,
} from '$lib/render/g4/u-receiver';
import { createV1UReceiverHitResolver } from '$lib/render/g4/q-receiver';
import { createReceiverMesh, type ReceiverCell } from '$lib/render/g4/receiver-coverage';
import { clipPolygonByConvex, polygonArea, type Point2 } from '$lib/render/g4/chart-geometry';
import type { V1PatchChartBinding } from '$lib/render/g4/receiver-v1-geometry';
import { buildCausticD1PatchTargets, buildCausticQOnlyRhs } from '$lib/render/g4/caustic-rhs';
import { integrateReconstructedRhsProducts } from '$lib/render/g4/receiver-integration';
import { createTraceHost, type TraceJob, type TraceOutcome } from '$lib/render/transport/host';
import { lambert, sealedRoom, uniformSky } from '../diffuse/fixtures';
import { opticalWorld } from '../diffuse/world';
import { makeRgbField } from './stage-3a-fixtures';
import { makeReceiverLeaf } from './receiver-test-helpers';
import { runStage3aV1PipelineWitness } from './stage-3a-v1-harness';
import {
	CHARLIE_SHADING,
	COUPLED_SHADING,
	IDENTITY,
	LAMBERT_SHADING,
	RGB_MODEL,
	SPECTRAL_MODEL,
	U_IDENTITY,
	makeDescriptor as baseDescriptor,
	makeQProviderFixture,
} from './stage-3b-fixtures';
import {
	STAGE3C_EPOCH,
	buildCabinetWorld,
	cabinetCamera,
	cabinetClosureSource,
	cabinetState,
	loadStage3cWitness,
	traceViewOf,
	witnessBindingIdentity,
	witnessCandidate,
	witnessPublication,
	type Stage3cWitness,
} from './stage-3c-fixtures';

const PI = Math.PI;
const ORIGIN: readonly [number, number, number] = [2, 1.5, 0.5];
const DIRECTION: readonly [number, number, number] = [0, -1, 0];
const FRAME = {
	frameGeneration: 'stage-4c-frame',
	normalModel: 'matched-shading-geometric' as const,
	parity: 1 as const,
};
const MONO_520 = { kind: 'monochromatic' as const, wavelengthNm: 520, modelVersion: 1 as const };
const NO_COMPRESSION = { allowed: false, maxRelativeError: 0 } as const;
const GATE_COMPRESSION = { allowed: true, maxRelativeError: 0.1 } as const;

type SpectralChoice =
	| typeof RGB_MODEL
	| typeof SPECTRAL_MODEL
	| typeof MONO_520;

function makeDir(mu: number, phi: number): readonly [number, number, number] {
	const sinTheta = Math.sqrt(Math.max(0, 1 - mu * mu));
	return [sinTheta * Math.cos(phi), sinTheta * Math.sin(phi), mu];
}

function defaultQuery(family: DiffuseResponseFamily, spectral: SpectralChoice): ResponseSpanQuery {
	if (family === 'lambert-uncoupled')
		return spectral.kind === 'rgb' ? 'incident-rgb' : 'spectral-lambert';
	if (family === 'coupled-dielectric-diffuse') return 'coupled-dielectric-diffuse';
	return 'charlie-sheen-layered';
}

function defaultMoments(
	family: DiffuseResponseFamily,
	spectral: SpectralChoice,
): ResponseDescriptor['requiredMoments'] {
	if (family === 'lambert-uncoupled')
		return spectral.kind === 'rgb'
			? ['incident-rgb', 'incident-power']
			: ['spectral-incident-basis', 'spectral-material-response', 'incident-power'];
	if (family === 'coupled-dielectric-diffuse')
		return ['coupled-dielectric-incident-factor', 'spectral-material-response', 'incident-power'];
	return ['charlie-joint-events', 'spectral-material-response', 'incident-power'];
}

function makeDesc(args: {
	readonly id: string;
	readonly family: DiffuseResponseFamily;
	readonly cls?: 'Q' | 'U';
	readonly spectral?: SpectralChoice;
	readonly shading?: SurfaceShading;
	readonly query?: ResponseSpanQuery;
	readonly requiredMoments?: ResponseDescriptor['requiredMoments'];
	readonly angularBasis?: AngularBasis;
	readonly compression?: { readonly allowed: boolean; readonly maxRelativeError: number };
	readonly materialGeneration?: string;
	readonly frameGeneration?: string;
}): ResponseDescriptor {
	const cls = args.cls ?? (args.family === 'lambert-uncoupled' ? 'Q' : 'U');
	const frameGeneration = args.frameGeneration ?? FRAME.frameGeneration;
	const frame = {
		frameGeneration,
		normalModel: 'matched-shading-geometric' as const,
		parity: 1 as const,
	};
	const spectral = args.spectral ?? RGB_MODEL;
	const shading =
		args.shading ??
		(args.family === 'lambert-uncoupled'
			? LAMBERT_SHADING
			: args.family === 'coupled-dielectric-diffuse'
				? COUPLED_SHADING
				: CHARLIE_SHADING);
	const angularBasis: AngularBasis =
		args.angularBasis ?? {
			kind: 'directional-events',
			frameGeneration,
			eventKey: `stage-4c-${args.id}`,
		};
	const requiredMoments = [...(args.requiredMoments ?? defaultMoments(args.family, spectral))];
	if (angularBasis.kind === 'low-rank-joint' && !requiredMoments.includes('directional-samples'))
		requiredMoments.push('directional-samples');
	if (angularBasis.kind === 'directional-bins' && !requiredMoments.includes('angular-bins'))
		requiredMoments.push('angular-bins');
	return createResponseDescriptor({
		recipeVersion: G4_RECIPE_VERSION,
		identityVersion: G4_IDENTITY_VERSION,
		materialGeneration: args.materialGeneration ?? `stage-4c-${args.id}`,
		side: 'front',
		frame,
		spectral,
		shading,
		query: args.query ?? defaultQuery(args.family, spectral),
		family: args.family,
		class: cls,
		terms: baseDescriptor({ family: args.family, cls, spectral: RGB_MODEL }).terms,
		incidentEligible: true,
		requiredMoments,
		angularBasis,
		compression: args.compression ?? NO_COMPRESSION,
		replayManifestKey: `stage-4c-replay-${args.id}`,
	});
}

function makeUDesc(args: Parameters<typeof makeDesc>[0]): ResponseDescriptor {
	return makeDesc({
		...args,
		cls: 'U',
		materialGeneration: U_IDENTITY.materialGeneration,
		frameGeneration: U_IDENTITY.frameGeneration,
	});
}

function errorCode(error: unknown): string {
	if (error instanceof G4ContractError)
		return String(error.issues[0]?.code ?? 'unknown-contract-issue');
	return error instanceof Error ? error.message : String(error);
}

function tryCode(run: () => unknown): string | null {
	try {
		run();
		return null;
	} catch (error) {
		return errorCode(error);
	}
}

function maxAbsDiff(a: readonly number[], b: readonly number[]): number {
	let max = 0;
	for (let i = 0; i < Math.max(a.length, b.length); i++)
		max = Math.max(max, Math.abs((a[i] ?? 0) - (b[i] ?? 0)));
	return max;
}

function relativeError(a: readonly number[], b: readonly number[]): number {
	const diff = maxAbsDiff(a, b);
	const norm = Math.max(Math.hypot(...b), 1e-12);
	return diff / norm;
}

function nullspaceVectors(matrix: readonly (readonly number[])[]): number[][] {
	const m = matrix.length;
	const n = matrix[0]!.length;
	const a = matrix.map((row) => row.slice());
	const pivots: number[] = [];
	let r = 0;
	for (let c = 0; c < n && r < m; c += 1) {
		let p = r;
		for (let i = r + 1; i < m; i += 1)
			if (Math.abs(a[i]![c]!) > Math.abs(a[p]![c]!)) p = i;
		if (Math.abs(a[p]![c]!) < 1e-12) continue;
		[a[r], a[p]] = [a[p]!, a[r]!];
		const pivot = a[r]![c]!;
		for (let j = c; j < n; j += 1) a[r]![j] = a[r]![j]! / pivot;
		for (let i = 0; i < m; i += 1) {
			if (i === r) continue;
			const factor = a[i]![c]!;
			if (factor === 0) continue;
			for (let j = c; j < n; j += 1) a[i]![j] = a[i]![j]! - factor * a[r]![j]!;
		}
		pivots.push(c);
		r += 1;
	}
	const free: number[] = [];
	for (let c = 0; c < n; c += 1) if (!pivots.includes(c)) free.push(c);
	return free.map((freeColumn) => {
		const v = new Array<number>(n).fill(0);
		v[freeColumn] = 1;
		for (let i = 0; i < pivots.length; i += 1) v[pivots[i]!] = -a[i]![freeColumn]!;
		return v;
	});
}

function meanOf(values: readonly number[]): number {
	return values.reduce((sum, value) => sum + value, 0) / Math.max(values.length, 1);
}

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

function baseCtx(
	world: { readonly scene: Parameters<typeof traceEyePathSample>[0]['ctx']['scene'] },
	shading: SurfaceShading,
	materialId: string,
): EyeTransportContext {
	return {
		scene: world.scene,
		shading: new Map([[materialId, shading]]),
		fog: [],
		medium: null,
	};
}

async function floorWorld(shading: SurfaceShading) {
	const floor = new Mesh(new PlaneGeometry(4, 1), lambert(0.5));
	floor.uuid = 'stage-4c-floor';
	floor.position.set(2, 0, 0.5);
	floor.rotation.x = -Math.PI / 2;
	const world = opticalWorld([floor]);
	await world.install();
	const query = queryOpticalScene(world.scene, {
		kind: 'nearest',
		ray: { origin: ORIGIN, direction: DIRECTION, mip: 0 },
	});
	if (query.status !== 'hit') throw new Error(`floor query failed: ${query.status}`);
	const hit = query.hit;
	const materialId = hit.materialId;
	const meshResult = createReceiverMesh({
		partitionGeneration: 'part-4c',
		coverageRevision: 'cov-4c',
		contactRevision: 'contact-4c',
		cells: [
			{
				leaf: makeReceiverLeaf({
					leafId: 'cell-a',
					bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
					chartId: 'chart-1',
					occurrencePath: hit.instancePath,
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
					occurrencePath: hit.instancePath,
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
		path: hit.instancePath,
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
	return { world, hit, materialId, mesh, binding, ctx: baseCtx(world, shading, materialId) };
}

function qProviderForFloor(
	mesh: Awaited<ReturnType<typeof floorWorld>>['mesh'],
	binding: V1PatchChartBinding,
	rho: readonly [number, number, number] = [0.5, 0.5, 0.5],
	options: { readonly zero?: boolean } = {},
) {
	const zero = options.zero === true;
	const fixture = makeQProviderFixture({
		rho,
		...(zero ? { fieldValues: { 'cell-a': [0, 0, 0], 'cell-b': [0, 0, 0] }, bounce: [0, 0, 0] as [number, number, number] } : {}),
	});
	const field = makeRgbField(
		mesh,
		zero
			? { 'cell-a': [0, 0, 0], 'cell-b': [0, 0, 0] }
			: { 'cell-a': [1, 2, 3], 'cell-b': [3, 6, 9] },
	);
	const reflectanceValue: {
		wet?: import('@portfolio/project-model/materials').Wettable;
		wetRho?: [number, number, number];
		rho: [number, number, number];
		labels?: readonly string[];
	} = { rho: [rho[0], rho[1], rho[2]] as [number, number, number] };
	const reflectance = new Map<string, typeof reflectanceValue>([[
		binding.material,
		reflectanceValue,
	]]);
	return createCausticQProvider({
		readback: fixture.readback,
		field,
		mesh,
		bindings: [binding],
		reflectance,
		expected: IDENTITY,
	});
}

function withDerivedRho(shading: SurfaceShading, rho: readonly [number, number, number]): SurfaceShading {
	return { ...shading, rho: [rho[0], rho[1], rho[2]] };
}

function makeUStoreForFloor(args: {
	readonly mesh: unknown;
	readonly binding: V1PatchChartBinding;
	readonly descriptor: ResponseDescriptor;
	readonly events: readonly UReceiverIncidentEvent[];
	readonly family: DiffuseResponseFamily;
	readonly resolver: ReturnType<typeof createV1UReceiverHitResolver>;
	readonly hit: OpticalHit;
}) {
	const point = args.resolver.resolve(args.hit);
	if (!point || point.kind !== 's1-chart') throw new Error('floor hit did not resolve to chart point');
	const entry = {
		leafId: point.leafId,
		side: 'front' as const,
		support: {
			kind: 's1-chart' as const,
			chartKey: point.chartKey,
			...(point.chartId ? { chartId: point.chartId } : {}),
			chartAreaScaleM2: 1,
			polygon: [
				[1, 0],
				[4, 0],
				[4, 1],
				[1, 1],
			] as readonly (readonly [number, number])[],
		},
		coverage: 'supported' as const,
		response: args.descriptor,
		events: args.events,
	};
	const store = createUReceiverStore({
		contract: 'g4-u-receiver-store/v1',
		identity: U_IDENTITY,
		entries: [entry],
	});
	return { store, point, entry };
}

function makeWitnessPatchSet(witness: Stage3cWitness) {
	const bindingByKey = new Map(witness.bindings.map((binding) => [binding.patchKey, binding]));
	const keys = witness.readback.ordinary.patches.keys;
	const area = witness.readback.ordinary.patches.area;
	const patches = keys.map((key, index) => {
		const binding = bindingByKey.get(key);
		if (!binding) throw new Error(`witness patch ${key} has no V1 binding`);
		return {
			key,
			domain: '',
			path: binding.path,
			range: binding.range,
			side: binding.side,
			material: binding.material,
			area: area[index]!,
			centroid: [0, 0, 0] as [number, number, number],
			normal: [
				binding.frame.normal[0]!,
				binding.frame.normal[1]!,
				binding.frame.normal[2]!,
			] as [number, number, number],
			triangles: Float64Array.from(binding.triangles),
			normals: new Float64Array(0),
			faces: new Int32Array(0),
			cdf: new Float64Array(0),
			covered: false,
		};
	});
	return {
		patches,
		occurrences: new Map(),
		index: new Map(patches.map((patch, index) => [patch.key, index])),
		contacts: new Map(),
		h: 1,
	};
}

function witnessBindingMaterialId(binding: V1PatchChartBinding): string {
	const parsed = JSON.parse(binding.material) as unknown;
	if (!Array.isArray(parsed) || typeof parsed[0] !== 'string')
		throw new Error('binding has no drawable material id');
	return parsed[0];
}

function witnessCellHitAtChartPoint(
	binding: V1PatchChartBinding,
	point: readonly [number, number],
): OpticalHit {
	const [u, v] = point;
	const { origin, uAxis, vAxis, normal } = binding.frame;
	const position: [number, number, number] = [
		origin[0] + uAxis[0] * u + vAxis[0] * v + normal[0] * 1e-4,
		origin[1] + uAxis[1] * u + vAxis[1] * v + normal[1] * 1e-4,
		origin[2] + uAxis[2] * u + vAxis[2] * v + normal[2] * 1e-4,
	];
	return {
		instancePath: binding.path,
		materialId: witnessBindingMaterialId(binding),
		side: binding.side === 0 ? 'front' : 'back',
		position,
		normal,
	} as unknown as OpticalHit;
}

function pointInsideFootprintCell(
	cell: ReceiverCell,
	pieces: readonly {
		readonly chartKey: string;
		readonly polygon: readonly (readonly [number, number])[];
		readonly ownership: {
			readonly occurrencePath: string;
			readonly side: string;
			readonly component: string;
			readonly barrierGroup: string;
		};
	}[],
): Point2 {
	let best: { readonly area: number; readonly point: Point2 } | null = null;
	for (const piece of pieces) {
		if (piece.chartKey !== cell.chartKey) continue;
		if (
			piece.ownership.occurrencePath !== cell.occurrencePath ||
			piece.ownership.side !== cell.side ||
			piece.ownership.component !== cell.component ||
			piece.ownership.barrierGroup !== cell.barrierGroup
		)
			continue;
		const clipped = clipPolygonByConvex(cell.polygon, piece.polygon as Point2[]);
		const area = polygonArea(clipped);
		if (area > (best?.area ?? 0)) {
			let u = 0;
			let v = 0;
			for (const vertex of clipped) {
				u += vertex[0];
				v += vertex[1];
			}
			const count = Math.max(1, clipped.length);
			best = { area, point: [u / count, v / count] };
		}
	}
	return best?.point ?? cell.centroidChart;
}

function witnessHitForBinding(binding: V1PatchChartBinding): OpticalHit {
	const tri = binding.triangles;
	const a: [number, number, number] = [tri[0]!, tri[1]!, tri[2]!];
	const b: [number, number, number] = [tri[3]!, tri[4]!, tri[5]!];
	const c: [number, number, number] = [tri[6]!, tri[7]!, tri[8]!];
	const u = (a[0] + b[0] + c[0]) / 3;
	const v = (a[2] + b[2] + c[2]) / 3;
	const origin = binding.frame.origin;
	const uAxis = binding.frame.uAxis;
	const vAxis = binding.frame.vAxis;
	const normal = binding.frame.normal;
	const position: [number, number, number] = [
		origin[0] + uAxis[0] * u + vAxis[0] * v + normal[0] * 1e-4,
		origin[1] + uAxis[1] * u + vAxis[1] * v + normal[1] * 1e-4,
		origin[2] + uAxis[2] * u + vAxis[2] * v + normal[2] * 1e-4,
	];
	return {
		instancePath: binding.path,
		materialId: witnessBindingMaterialId(binding),
		side: binding.side === 0 ? 'front' : 'back',
		position,
		normal,
	} as unknown as OpticalHit;
}

type GuardEntry = {
	readonly name: string;
	readonly expected: string;
	readonly code: string | null;
	readonly rejected: boolean;
};

function guard(name: string, expected: string, run: () => unknown): GuardEntry {
	const code = tryCode(run);
	return { name, expected, code, rejected: code === expected };
}

function flagGuard(name: string, expected: string, predicate: () => boolean): GuardEntry {
	return { name, expected, code: predicate() ? expected : 'not-flagged', rejected: predicate() };
}

function rgbEvents(): readonly ResponseIncidentEvent[] {
	return [
		{ kind: 'rgb', direction: makeDir(0.86, 0.2), linearRgb: [0.8, 0.3, 0.1], power: 1 },
		{ kind: 'rgb', direction: makeDir(0.55, 1.9), linearRgb: [0.1, 0.7, 0.4], power: 0.7 },
		{ kind: 'rgb', direction: makeDir(0.32, 3.4), linearRgb: [0.2, 0.2, 0.9], power: 0.4 },
	];
}

function lineEvents(lines: readonly number[], power = 0.6): readonly ResponseIncidentEvent[] {
	return lines.map((wavelengthNm, index) => ({
		kind: 'spectral' as const,
		direction: makeDir(0.8 - 0.12 * index, 0.3 + 0.5 * index),
		wavelengthNm,
		measure: power * (0.5 + 0.1 * index),
		power: power,
	}));
}

function monoEvents(wavelengthNm = 520): readonly ResponseIncidentEvent[] {
	return [0, 1, 2, 3].map((index) => ({
		kind: 'spectral' as const,
		direction: makeDir(0.82 - 0.14 * index, 0.4 + 0.6 * index),
		wavelengthNm,
		measure: 0.35 + 0.08 * index,
		power: 0.3,
	}));
}

const VIEWS: readonly (readonly [number, number, number])[] = [
	makeDir(0.9, 0.3),
	makeDir(0.75, 1.2),
	makeDir(0.6, 2.4),
	makeDir(0.45, 3.8),
	makeDir(0.7, 5.1),
	makeDir(0.3, 0.9),
	makeDir(0.85, 4.4),
	makeDir(0.5, 2.9),
];

export type Stage4cReport = {
	readonly stage: 'g4-stage-4c';
	readonly e9: Record<string, unknown>;
	readonly e11: Record<string, unknown>;
	readonly e12: Record<string, unknown>;
	readonly e14: Record<string, unknown>;
	readonly wetFilm: Record<string, unknown>;
	readonly f8: Record<string, unknown>;
	readonly f13: Record<string, unknown>;
	readonly h2: Record<string, unknown>;
	readonly u1: Record<string, unknown>;
	readonly u3: Record<string, unknown>;
	readonly u4: Record<string, unknown>;
	readonly guards: readonly GuardEntry[];
	readonly obligations: Record<string, string>;
	readonly limitations: readonly string[];
	readonly downstreamHandoff: readonly string[];
};

export async function runStage4cQualification(): Promise<Stage4cReport> {
	// ------------------------------------------------------------- fixtures
	const witness = await loadStage3cWitness();
	const floor = await floorWorld(LAMBERT_SHADING);
	const qProvider = qProviderForFloor(floor.mesh, floor.binding, [0.5, 0.5, 0.5]);
	const resolver = createV1UReceiverHitResolver({ mesh: floor.mesh, bindings: [floor.binding] });

	// ------------------------------------------------------------- E14 real V1 dispersive slab
	const floorMesh = new Mesh(new PlaneGeometry(4, 1), lambert(0.5));
	floorMesh.uuid = 'stage-4c-dispersive-floor';
	floorMesh.position.set(2, 0, 0.5);
	floorMesh.rotation.x = -Math.PI / 2;
	const slab = new Mesh(
		new BoxGeometry(2, 0.2, 1),
		createOpticalSolidMaterial({
			transmittance: [1, 1, 1] as [number, number, number],
			distance: 1,
			refraction: { kind: 'cauchy', a: 1.5, b: 0.01 },
			roughness: 0,
		}),
	);
	slab.uuid = 'stage-4c-dispersive-slab';
	slab.position.set(2, 1, 0.5);
	const dispersiveWorld = opticalWorld([floorMesh, slab]);
	await dispersiveWorld.install();
	const dispFloorQuery = queryOpticalScene(dispersiveWorld.scene, {
		kind: 'nearest',
		ray: { origin: [2, 0.75, 0.5], direction: DIRECTION, mip: 0 },
	});
	const dispSlabQuery = queryOpticalScene(dispersiveWorld.scene, {
		kind: 'nearest',
		ray: { origin: ORIGIN, direction: DIRECTION, mip: 0 },
	});
	if (dispFloorQuery.status !== 'hit' || dispSlabQuery.status !== 'hit')
		throw new Error('dispersive slab scene query failed');
	const dispFloorHit = dispFloorQuery.hit;
	const dispMeshResult = createReceiverMesh({
		partitionGeneration: 'part-4c-disp',
		coverageRevision: 'cov-4c-disp',
		contactRevision: 'contact-4c-disp',
		cells: [
			{
				leaf: makeReceiverLeaf({
					leafId: 'cell-a',
					bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
					chartId: 'chart-1',
					occurrencePath: dispFloorHit.instancePath,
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
					occurrencePath: dispFloorHit.instancePath,
					domainKey: 'v1-domain:/floor',
					component: 'comp-1',
				}),
				chartAreaScaleM2: 1,
			},
		],
	});
	if (!dispMeshResult.ok) throw new Error('dispersive receiver mesh failed');
	const dispMesh = dispMeshResult.mesh;
	const dispCellA = dispMesh.cells.find((cell) => cell.cellId === 'cell-a')!;
	const dispBinding: V1PatchChartBinding = {
		patchKey: 'p-single',
		path: dispFloorHit.instancePath,
		range: 0,
		side: 0,
		parity: 1,
		material: dispFloorHit.materialId,
		chartId: 'chart-1',
		chartKey: dispCellA.chartKey,
		component: dispCellA.component,
		barrierGroup: dispCellA.barrierGroup,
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
	const dispQProvider = qProviderForFloor(dispMesh, dispBinding, [0.5, 0.5, 0.5]);
	const dispCtx = baseCtx(dispersiveWorld, LAMBERT_SHADING, dispFloorHit.materialId);
	const eyeIncoming = (wavelengthNm: number): number =>
		0.15 +
		0.9 * Math.exp(-0.5 * ((wavelengthNm - 472) / 32) ** 2) +
		0.75 * Math.exp(-0.5 * ((wavelengthNm - 612) / 38) ** 2);
	const eyeSuffix = (wavelengthNm: number): number =>
		Math.exp(-0.5 * ((wavelengthNm - 545) / 14) ** 2);
	const quadrature32 = createUniformEyeQuadrature(32, 'stage-4c-eye-32');
	const quadrature64 = createUniformEyeQuadrature(64, 'stage-4c-eye-64');
	const quadrature128 = createUniformEyeQuadrature(128, 'stage-4c-eye-128');
	const witness64 = buildCommonNodeWitness(quadrature64, eyeIncoming, eyeSuffix);
	const eyeJoin = joinDispersiveEyeSuffix({
		quadrature: quadrature64,
		incoming: witness64.incoming,
		suffix: witness64.suffix,
	});
	const eyeBoundary = evaluateRgbBoundaryHandoff({
		quadrature: quadrature64,
		incoming: witness64.incoming,
		suffix: witness64.suffix,
	});
	const eyeComparison = compareEyeSuffixResults(eyeJoin, eyeBoundary);
	const prismOrder = measureEyeSuffixPrismOrder(quadrature64, witness64.suffix);
	const eyeReference = [0, 1, 2].map((channel) =>
		compositeGaussLegendre(
			(wavelengthNm) =>
				eyeIncoming(wavelengthNm) *
				eyeSuffix(wavelengthNm) *
				projection(wavelengthNm)[channel]!,
			{ maxPanelNm: 1 },
		),
	);
	const quadratureConvergence = [32, 64, 128].map((nodeCount) => {
		const quadrature = createUniformEyeQuadrature(nodeCount, `stage-4c-eye-${nodeCount}`);
		const nodeWitness = buildCommonNodeWitness(quadrature, eyeIncoming, eyeSuffix);
		const joined = joinDispersiveEyeSuffix({
			quadrature,
			incoming: nodeWitness.incoming,
			suffix: nodeWitness.suffix,
		});
		return {
			nodeCount,
			rgb: joined.rgb,
			relativeError: relativeError(joined.rgb, eyeReference),
			dualProjectionCount: joined.dualProjectionCount,
		};
	});
	const realPrismSweep = [420, 480, 540, 600, 680].map((wavelengthNm) => ({
		wavelengthNm,
		prism: tracePrism(wavelengthNm),
	}));
	const boundaryEyeSample = traceEyePathSample({
		ctx: dispCtx,
		origin: ORIGIN,
		direction: DIRECTION,
		sampler: constantSampler(0.99),
		pixelOwner: 'stage-4c-dispersive-boundary',
		qProvider: dispQProvider,
	});
	const invalidReplaySample = traceEyePathSample({
		ctx: dispCtx,
		origin: ORIGIN,
		direction: DIRECTION,
		sampler: constantSampler(0.99),
		pixelOwner: 'stage-4c-dispersive-invalid',
		qProvider: dispQProvider,
		dispersiveReplay: {
			quadrature: quadrature64,
			incoming: witness64.incoming,
			suffix: {
				...witness64.suffix,
				nodes: witness64.suffix.nodes.slice(0, 4),
			},
		},
	});
	const replayedEyeSample = traceEyePathSample({
		ctx: dispCtx,
		origin: ORIGIN,
		direction: DIRECTION,
		sampler: constantSampler(0.5),
		pixelOwner: 'stage-4c-dispersive-replay',
		qProvider: dispQProvider,
		dispersiveReplay: {
			quadrature: quadrature64,
			incoming: witness64.incoming,
			suffix: witness64.suffix,
		},
	});
	const zeroDispQProvider = qProviderForFloor(dispMesh, dispBinding, [0, 0, 0], { zero: true });
	const zeroRadianceReplaySample = traceEyePathSample({
		ctx: dispCtx,
		origin: ORIGIN,
		direction: DIRECTION,
		sampler: constantSampler(0.5),
		pixelOwner: 'stage-4c-dispersive-zero-receiver',
		qProvider: zeroDispQProvider,
		dispersiveReplay: {
			quadrature: quadrature64,
			incoming: witness64.incoming,
			suffix: witness64.suffix,
		},
	});
	const dispResolver = createV1UReceiverHitResolver({ mesh: dispMesh, bindings: [dispBinding] });
	const replayUDesc = makeUDesc({ id: 'e14-replay-u', family: 'lambert-uncoupled' });
	const multiContributionUStore = makeUStoreForFloor({
		mesh: dispMesh,
		binding: dispBinding,
		descriptor: replayUDesc,
		events: [
			{
				eventId: 'e14-multi-a',
				sourceId: 'source-multi-a',
				family: 'lambert-uncoupled',
				side: 'front',
				direction: [0.2, 0, Math.sqrt(1 - 0.04)],
				power: 1,
				kind: 'rgb',
				linearRgb: [0.4, 0.5, 0.6],
			},
			{
				eventId: 'e14-multi-b',
				sourceId: 'source-multi-b',
				family: 'lambert-uncoupled',
				side: 'front',
				direction: [0.2, 0, Math.sqrt(1 - 0.04)],
				power: 1,
				kind: 'rgb',
				linearRgb: [0.4, 0.5, 0.6],
			},
		],
		family: 'lambert-uncoupled',
		resolver: dispResolver,
		hit: dispFloorHit,
	});
	const multiContributionReplaySample = traceEyePathSample({
		ctx: dispCtx,
		origin: ORIGIN,
		direction: DIRECTION,
		sampler: constantSampler(0.5),
		pixelOwner: 'stage-4c-dispersive-replay-multi-u',
		uStore: multiContributionUStore.store,
		uPointResolver: (candidate) => dispResolver.resolve(candidate),
		uExpectedIdentity: U_IDENTITY,
		dispersiveReplay: {
			quadrature: quadrature64,
			incoming: witness64.incoming,
			suffix: witness64.suffix,
		},
	});
	const replayStratifiedSampler = (uniform: number): Sampler => {
		let first = true;
		return {
			next() {
				if (first) {
					first = false;
					return uniform;
				}
				return 0.9;
			},
			get dimension() {
				return 0;
			},
		};
	};
	const replayStratifiedSamples = 4096;
	const replayStratifiedSum: [number, number, number] = [0, 0, 0];
	let replayStratifiedAllQualified = true;
	let replayStratifiedZeroContributions = 0;
	for (let draw = 0; draw < replayStratifiedSamples; draw += 1) {
		const stratum = draw % quadrature64.nodes.length;
		const jitter = createStreamSampler(0x4c, 0, draw).next();
		const uniform = (stratum + jitter) / quadrature64.nodes.length;
		const sample = traceEyePathSample({
			ctx: dispCtx,
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: replayStratifiedSampler(uniform),
			pixelOwner: `stage-4c-stratified-replay-${draw}`,
			qProvider: dispQProvider,
			dispersiveReplay: {
				quadrature: quadrature64,
				incoming: witness64.incoming,
				suffix: witness64.suffix,
			},
		});
		if (!sample.qualified) replayStratifiedAllQualified = false;
		if (sample.contributions.length === 0) replayStratifiedZeroContributions += 1;
		replayStratifiedSum[0] += sample.radiance[0];
		replayStratifiedSum[1] += sample.radiance[1];
		replayStratifiedSum[2] += sample.radiance[2];
	}
	const replayStratifiedMean: Rgb = [
		replayStratifiedSum[0] / replayStratifiedSamples,
		replayStratifiedSum[1] / replayStratifiedSamples,
		replayStratifiedSum[2] / replayStratifiedSamples,
	];
	const replayStratifiedErrorToJoin = relativeError(replayStratifiedMean, eyeJoin.rgb);
	const replayStratifiedErrorToBoundary = relativeError(replayStratifiedMean, eyeBoundary.rgb);
	const replayMcSamples = 4096;
	const replayMcSum: [number, number, number] = [0, 0, 0];
	const replayMcSumSq: [number, number, number] = [0, 0, 0];
	let replayMcAllQualified = true;
	let replayMcZeroContributions = 0;
	for (let draw = 0; draw < replayMcSamples; draw += 1) {
		const uniform = createStreamSampler(0x4d, 0, draw).next();
		const sample = traceEyePathSample({
			ctx: dispCtx,
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: replayStratifiedSampler(uniform),
			pixelOwner: `stage-4c-mc-replay-${draw}`,
			qProvider: dispQProvider,
			dispersiveReplay: {
				quadrature: quadrature64,
				incoming: witness64.incoming,
				suffix: witness64.suffix,
			},
		});
		if (!sample.qualified) replayMcAllQualified = false;
		if (sample.contributions.length === 0) replayMcZeroContributions += 1;
		for (let channel = 0; channel < 3; channel += 1) {
			replayMcSum[channel] += sample.radiance[channel];
			replayMcSumSq[channel] += sample.radiance[channel] * sample.radiance[channel];
		}
	}
	const replayMcMean: Rgb = [
		replayMcSum[0] / replayMcSamples,
		replayMcSum[1] / replayMcSamples,
		replayMcSum[2] / replayMcSamples,
	];
	const replayMcVariance: [number, number, number] = [0, 0, 0];
	const replayMcStandardError: [number, number, number] = [0, 0, 0];
	for (let channel = 0; channel < 3; channel += 1) {
		const variance = Math.max(
			0,
			(replayMcSumSq[channel] - (replayMcSum[channel] * replayMcSum[channel]) / replayMcSamples) /
				(replayMcSamples - 1),
		);
		replayMcVariance[channel] = variance;
		replayMcStandardError[channel] = Math.sqrt(variance / replayMcSamples);
	}
	const replayMcZScore = Math.max(
		...[0, 1, 2].map(
			(channel) =>
				Math.abs(replayMcMean[channel] - eyeJoin.rgb[channel]) /
				Math.max(replayMcStandardError[channel], 1e-12),
		),
	);
	const replayMcRelativeStandardError =
		Math.max(...replayMcStandardError) / Math.max(Math.hypot(...eyeJoin.rgb), 1e-12);
	const replayMcErrorToJoin = relativeError(replayMcMean, eyeJoin.rgb);
	const replayMcErrorToBoundary = relativeError(replayMcMean, eyeBoundary.rgb);
	const escapingReplaySample = traceEyePathSample({
		ctx: dispCtx,
		origin: [2.95, 1.5, 0.5],
		direction: [0.9 / Math.hypot(0.9, -0.05, 0.1), -0.05 / Math.hypot(0.9, -0.05, 0.1), 0.1 / Math.hypot(0.9, -0.05, 0.1)],
		sampler: constantSampler(0.5),
		pixelOwner: 'stage-4c-dispersive-escape',
		qProvider: dispQProvider,
		dispersiveReplay: {
			quadrature: quadrature64,
			incoming: witness64.incoming,
			suffix: witness64.suffix,
		},
	});
	const prismSweepMonotonic = realPrismSweep.every((entry, index) => {
		const deviation = entry.prism.deviationRad;
		if (deviation === null || deviation === undefined || !Number.isFinite(deviation)) return false;
		if (index === 0) return true;
		const previous = realPrismSweep[index - 1]!.prism.deviationRad;
		return previous !== null && Number.isFinite(previous) && deviation < previous;
	});
	// Joint common-node probes are positive scalars times projection(λ), so the
	// joint hue order is the exact spectral order by construction (0 inversions);
	// measureEyeSuffixPrismOrder reports the RGB-boundary control inversions
	// against that joint reference.
	const jointHueOrderInversions = 0;
	const boundaryHueOrderInversions = prismOrder.circularOrderInversions;
	const e14 = {
		fixture: 'real V1 cauchy glass slab over lambert floor',
		slabMediumInterface: dispSlabQuery.hit.mediumInterface.kind,
		quadratureId: quadrature64.quadratureId,
		domain: quadrature64.domain,
		nodeCount: quadrature64.nodes.length,
		join: {
			rgb: eyeJoin.rgb,
			dualProjectionCount: eyeJoin.dualProjectionCount,
			projectedBeforeSuffix: eyeJoin.projectedBeforeSuffix,
			clamped: eyeJoin.clamped,
		},
		boundaryControl: {
			rgb: eyeBoundary.rgb,
			dualProjectionCount: eyeBoundary.dualProjectionCount,
			projectedBeforeSuffix: eyeBoundary.projectedBeforeSuffix,
		},
		comparison: eyeComparison,
		independentReferenceRgb: eyeReference,
		quadratureConvergence,
		jointHueOrderInversions,
		boundaryHueOrderInversions,
		prismOrder,
		prismSweep: realPrismSweep.map((entry) => ({
			wavelengthNm: entry.wavelengthNm,
			deviationRad: entry.prism.deviationRad,
		})),
		prismSweepMonotonic,
		replayStratifiedQuadratureParity: {
			samples: replayStratifiedSamples,
			strata: quadrature64.nodes.length,
			method:
				'stratified quadrature parity: 64x64 deterministic uniform strata over a deterministic fixture with beta[0] = 1 average identical copies of eyeJoin.rgb; not independent Monte Carlo sampling',
			qualified: replayStratifiedAllQualified,
			zeroContributionDraws: replayStratifiedZeroContributions,
			meanRgb: replayStratifiedMean,
			joinRgb: eyeJoin.rgb,
			boundaryRgb: eyeBoundary.rgb,
			relativeErrorToJoin: replayStratifiedErrorToJoin,
			relativeErrorToBoundary: replayStratifiedErrorToBoundary,
			differsFromBoundary: maxAbsDiff(replayStratifiedMean, eyeBoundary.rgb) > 1e-6,
		},
		replayMonteCarlo: {
			samples: replayMcSamples,
			method:
				'unstratified pseudo-random draws (seed 0x4d) with per-channel standard error and z-score against the common-node join',
			qualified: replayMcAllQualified,
			zeroContributionDraws: replayMcZeroContributions,
			meanRgb: replayMcMean,
			joinRgb: eyeJoin.rgb,
			boundaryRgb: eyeBoundary.rgb,
			relativeErrorToJoin: replayMcErrorToJoin,
			relativeErrorToBoundary: replayMcErrorToBoundary,
			differsFromBoundary: maxAbsDiff(replayMcMean, eyeBoundary.rgb) > 1e-6,
			standardError: replayMcStandardError,
			variance: replayMcVariance,
			relativeStandardError: replayMcRelativeStandardError,
			zScore: replayMcZScore,
		},
		eyeTransport: {
			absentReplay: {
				labels: boundaryEyeSample.labels,
				qualified: boundaryEyeSample.qualified,
				hasBoundaryFailClosed:
					boundaryEyeSample.labels.includes('spectral-eye-suffix-rgb-boundary') &&
					boundaryEyeSample.labels.includes('dispersive-eye-suffix-replay-required'),
				contributionCount: boundaryEyeSample.contributions.length,
			},
			invalidReplay: {
				labels: invalidReplaySample.labels,
				qualified: invalidReplaySample.qualified,
				hasInvalidLabel: invalidReplaySample.labels.includes('dispersive-eye-suffix-replay-invalid'),
				hasBoundaryFailClosed:
					invalidReplaySample.labels.includes('spectral-eye-suffix-rgb-boundary') &&
					invalidReplaySample.labels.includes('dispersive-eye-suffix-replay-required'),
			},
			validReplay: {
				labels: replayedEyeSample.labels,
				qualified: replayedEyeSample.qualified,
				radiance: replayedEyeSample.radiance,
				hasReplayLabels:
					replayedEyeSample.labels.includes('dispersive-eye-suffix-replayed') &&
					replayedEyeSample.labels.includes('single-dual-projection') &&
					replayedEyeSample.labels.includes('wavelength-continuous-suffix'),
				hasBoundaryFailClosed:
					replayedEyeSample.labels.includes('spectral-eye-suffix-rgb-boundary') ||
					replayedEyeSample.labels.includes('dispersive-eye-suffix-replay-required'),
				contributionLabels:
					replayedEyeSample.contributions[0]?.tag.labels ?? [],
				contributionCount: replayedEyeSample.contributions.length,
			},
			escapingReplay: {
				labels: escapingReplaySample.labels,
				qualified: escapingReplaySample.qualified,
				contributionCount: escapingReplaySample.contributions.length,
				hasReplayLabels:
					escapingReplaySample.labels.includes('dispersive-eye-suffix-replayed') ||
					escapingReplaySample.labels.includes('single-dual-projection') ||
					escapingReplaySample.labels.includes('wavelength-continuous-suffix'),
			},
			zeroRadianceReceiver: {
				labels: zeroRadianceReplaySample.labels,
				qualified: zeroRadianceReplaySample.qualified,
				radiance: zeroRadianceReplaySample.radiance,
				contributionCount: zeroRadianceReplaySample.contributions.length,
				contributionRgb: zeroRadianceReplaySample.contributions[0]?.tag.rgb ?? null,
				contributionLabels: zeroRadianceReplaySample.contributions[0]?.tag.labels ?? [],
				hasReplayLabels: [
					...zeroRadianceReplaySample.labels,
					...(zeroRadianceReplaySample.contributions[0]?.tag.labels ?? []),
				].some(
					(label) =>
						label === 'dispersive-eye-suffix-replayed' ||
						label === 'single-dual-projection' ||
						label === 'wavelength-continuous-suffix',
				),
			},
			multiContributionReplay: {
				labels: multiContributionReplaySample.labels,
				qualified: multiContributionReplaySample.qualified,
				radiance: multiContributionReplaySample.radiance,
				contributionCount: multiContributionReplaySample.contributions.length,
				contributionRgbs: multiContributionReplaySample.contributions.map(
					(contribution) => contribution.tag.rgb,
				),
				reuseLabel: multiContributionReplaySample.labels.includes(
					'dispersive-eye-suffix-replay-reuse',
				),
				singleReplayParity: maxAbsDiff(
					multiContributionReplaySample.radiance,
					replayedEyeSample.radiance,
				),
				notMultiplied:
					maxAbsDiff(multiContributionReplaySample.radiance, replayedEyeSample.radiance) <= 1e-12 &&
					maxAbsDiff(multiContributionReplaySample.radiance, [
						replayedEyeSample.radiance[0] * 2,
						replayedEyeSample.radiance[1] * 2,
						replayedEyeSample.radiance[2] * 2,
					]) > 1e-6,
			},
		},
		note: 'V1 cauchy slab eye path uses the Stage 4b common-node replay estimator directly in spectral space at band.lambda (single dual projection, no RGB upsample round-trip); replay labels attach only to a scored nonzero contribution, zero-radiance receivers score [0,0,0] without replay labels, and a reused replay payload fails closed without duplicating energy; RGB-boundary control projects twice and loses dispersion order.',
	};

	// ------------------------------------------------------------- wet-film admission
	const dryCoupled = makeDesc({ id: 'wet-dry', family: 'coupled-dielectric-diffuse' });
	const WET_BASE: SurfaceShading = {
		rho: COUPLED_SHADING.rho,
		f0: COUPLED_SHADING.f0,
		roughness: COUPLED_SHADING.roughness,
		metalness: 0,
		emission: COUPLED_SHADING.emission,
		labels: COUPLED_SHADING.labels,
	};
	const wetPorousShading = withWetFilm(WET_BASE, { porous: true });
	const wetNonporousShading = withWetFilm(WET_BASE, { porous: false });
	const porousDesc = makeDesc({ id: 'wet-porous', family: 'coupled-dielectric-diffuse', shading: wetPorousShading });
	const nonporousDesc = makeDesc({
		id: 'wet-nonporous',
		family: 'coupled-dielectric-diffuse',
		shading: wetNonporousShading,
	});
	const wetWi = makeDir(0.55, 0.2);
	const wetWo = makeDir(0.35, 0.9);
	const dryExactRgb = evaluateExactResponse(dryCoupled, rgbEvents(), wetWo);
	const dryDirectRgb = evaluateExactKernelRgb(dryCoupled, wetWi, wetWo);
	const porousKernel = resolveDiffuseKernel(porousDesc);
	const nonporousKernel = resolveDiffuseKernel(nonporousDesc);
	const porousKernelRgb = evaluateRgbKernel(porousKernel, wetWi, wetWo);
	const nonporousKernelRgb = evaluateRgbKernel(nonporousKernel, wetWi, wetWo);
	const singleWetEvent: ResponseIncidentEvent[] = [
		{ kind: 'rgb', direction: wetWi, linearRgb: [0.8, 0.6, 0.4], power: 1 },
	];
	const porousKernelSingle = evaluateRgbKernel(porousKernel, wetWi, wetWo);
	const nonporousKernelSingle = evaluateRgbKernel(nonporousKernel, wetWi, wetWo);
	const porousExactSingle = evaluateExactResponse(porousDesc, singleWetEvent, wetWo).rgb;
	const nonporousExactSingle = evaluateExactResponse(nonporousDesc, singleWetEvent, wetWo).rgb;
	const porousC2Direct = evaluateCraftBsdfSplit(
		wetFilmCraftBsdf(wetPorousShading)!,
		wetWi,
		wetWo,
	).diffuse;
	const nonporousC2Direct = evaluateCraftBsdfSplit(
		wetFilmCraftBsdf(wetNonporousShading)!,
		wetWi,
		wetWo,
	).diffuse;
	const lineEventsThree = lineEvents([450, 520, 620], 0.5);
	const porousSpectralDesc = makeDesc({
		id: 'wet-porous-spectral',
		family: 'coupled-dielectric-diffuse',
		spectral: SPECTRAL_MODEL,
		shading: wetPorousShading,
	});
	const nonporousSpectralDesc = makeDesc({
		id: 'wet-nonporous-spectral',
		family: 'coupled-dielectric-diffuse',
		spectral: SPECTRAL_MODEL,
		shading: wetNonporousShading,
	});
	const porousSpectralExact = evaluateExactResponse(porousSpectralDesc, lineEventsThree, wetWo).rgb;
	const nonporousSpectralExact = evaluateExactResponse(
		nonporousSpectralDesc,
		lineEventsThree,
		wetWo,
	).rgb;
	const porousMoments = accumulateSeparableMoments(porousSpectralDesc, lineEventsThree);
	const porousMomentEval = evaluateSeparableResponse(porousSpectralDesc, porousMoments, wetWo);
	const nonporousMoments = accumulateSeparableMoments(nonporousSpectralDesc, lineEventsThree);
	const nonporousMomentEval = evaluateSeparableResponse(nonporousSpectralDesc, nonporousMoments, wetWo);
	const admitDry = admitWetFilmDescriptor(dryCoupled);
	const admitPorous = admitWetFilmDescriptor(porousDesc);
	const admitNonporous = admitWetFilmDescriptor(nonporousDesc);
	const surfaceBase = surfaceShading(lambert(0.5), [0.5, 0.5, 0.5]);
	const drySurfaceKeys = Object.keys(surfaceBase).sort();
	const wetUserDataMaterial = Object.assign(lambert(0.5), {
		userData: { wetFilm: createWetFilmShading({ porous: true }) },
	});
	const wetSurface = surfaceShading(wetUserDataMaterial, [0.5, 0.5, 0.5]);
	const dryMaterialForCompare = lambert(0.5);
	const drySurfaceCompare = surfaceShading(dryMaterialForCompare, [0.5, 0.5, 0.5]);
	const wetFilm = {
		fixture: 'real V1/C2 coupled dielectric shading (COUPLED_SHADING)',
		c2Model: createWetFilmShading({ porous: true }),
		admission: { dry: admitDry, porous: admitPorous, nonporous: admitNonporous },
		supportsWet: {
			dryDescriptor: supportsWetFilmDescriptor(dryCoupled),
			porous: supportsWetFilmDescriptor(porousDesc),
			nonporous: supportsWetFilmDescriptor(nonporousDesc),
		},
		drySurfaceKeys,
		drySurfaceHasNoWetFilm: !('wetFilm' in surfaceBase),
		drySurfaceBitIdentical: maxAbsDiff(
			drySurfaceCompare.rho,
			surfaceBase.rho,
		),
		wetSurfacePropagated: wetSurface.wetFilm,
		dryExactRgb,
		dryDirectRgb,
		dryDirectDelta: maxAbsDiff(dryExactRgb.rgb, dryDirectRgb),
		wetExact: {
			porousKernelSingle,
			porousC2Direct,
			porousKernelVsExact: maxAbsDiff(porousKernelSingle, porousC2Direct),
			nonporousKernelSingle,
			nonporousC2Direct,
			nonporousKernelVsExact: maxAbsDiff(nonporousKernelSingle, nonporousC2Direct),
			porousExactSingle,
			nonporousExactSingle,
			porousVsDryRelativeGap: relativeError(porousKernelSingle, dryDirectRgb),
			nonporousVsDryRelativeGap: relativeError(nonporousKernelSingle, dryDirectRgb),
			porousVsNonporousRelativeGap: relativeError(porousKernelSingle, nonporousKernelSingle),
		},
		wetSpectral: {
			porousExact: porousSpectralExact,
			nonporousExact: nonporousSpectralExact,
			porousMomentVsExact: maxAbsDiff(porousMomentEval.rgb, porousSpectralExact),
			nonporousMomentVsExact: maxAbsDiff(nonporousMomentEval.rgb, nonporousSpectralExact),
			porousVsNonporousGap: relativeError(porousSpectralExact, nonporousSpectralExact),
		},
		note: 'Dry shading has no wetFilm key and stays on the existing G3 path; wet porous/nonporous descriptors resolve exact C2 wetBsdf responses and separable moments.',
	};

	// ------------------------------------------------------------- F8 / F13 field-matched representations + U adoption
	const charlieRgbDesc = makeDesc({
		id: 'charlie-rgb-lowrank',
		family: 'charlie-sheen-layered',
		spectral: RGB_MODEL,
		angularBasis: { kind: 'low-rank-joint', rank: 24, key: 'stage-4c-charlie-rgb' },
		compression: GATE_COMPRESSION,
	});
	const charlieMonoDesc = makeDesc({
		id: 'charlie-mono-bins',
		family: 'charlie-sheen-layered',
		spectral: MONO_520,
		angularBasis: {
			kind: 'directional-bins',
			frameGeneration: FRAME.frameGeneration,
			azimuthBins: 40,
			polarBins: 20,
			key: 'stage-4c-charlie-mono',
		},
		compression: GATE_COMPRESSION,
	});
	const charlieRgbEvents = rgbEvents();
	const charlieMonoEvents = monoEvents(520);
	const rgbMatched = createFieldMatchedRepresentation(charlieRgbDesc, charlieRgbEvents);
	const monoMatched = createFieldMatchedRepresentation(charlieMonoDesc, charlieMonoEvents);
	const rgbQualification: FieldMatchedQualification = validateFieldMatchedRepresentation(
		charlieRgbDesc,
		rgbMatched.representation,
		charlieRgbEvents,
		VIEWS,
	);
	const monoQualification: FieldMatchedQualification = validateFieldMatchedRepresentation(
		charlieMonoDesc,
		monoMatched.representation,
		charlieMonoEvents,
		VIEWS,
	);
	const wrongFamilyDesc = makeDesc({
		id: 'charlie-rgb-wrong-basis',
		family: 'charlie-sheen-layered',
		spectral: RGB_MODEL,
		angularBasis: {
			kind: 'directional-bins',
			frameGeneration: FRAME.frameGeneration,
			azimuthBins: 40,
			polarBins: 20,
			key: 'stage-4c-wrong',
		},
		compression: GATE_COMPRESSION,
	});
	const tightGateDesc = makeDesc({
		id: 'charlie-rgb-tight',
		family: 'charlie-sheen-layered',
		spectral: RGB_MODEL,
		angularBasis: { kind: 'low-rank-joint', rank: 24, key: 'stage-4c-tight' },
		compression: { allowed: true, maxRelativeError: 1e-9 },
	});
	const tightMatched = createFieldMatchedRepresentation(tightGateDesc, charlieRgbEvents);
	const f8 = {
		fixture:
			'Stage 4a Charlie sheen layered descriptor with RGB and monochromatic (520 nm) fields; real V1 floor U adoption is qualified in F13/U4',
		policy: {
			rgb: representationPolicyFor(charlieRgbDesc),
			mono: representationPolicyFor(charlieMonoDesc),
		},
		rgbRepresentationKind: rgbMatched.representation.kind,
		monoRepresentationKind: monoMatched.representation.kind,
		rgbMetrics: {
			normalizedRms: rgbQualification.metrics.normalizedRms,
			p95Relative: rgbQualification.metrics.p95Relative,
			sentinelRelative: rgbQualification.metrics.sentinelRelative,
			maxRelativeError: rgbQualification.metrics.maxRelativeError,
			boundHolds: rgbQualification.metrics.boundHolds,
			passed: rgbQualification.passed,
		},
		monoMetrics: {
			normalizedRms: monoQualification.metrics.normalizedRms,
			p95Relative: monoQualification.metrics.p95Relative,
			sentinelRelative: monoQualification.metrics.sentinelRelative,
			maxRelativeError: monoQualification.metrics.maxRelativeError,
			boundHolds: monoQualification.metrics.boundHolds,
			passed: monoQualification.passed,
		},
		guards: {
			wrongBasis: tryCode(() => createFieldMatchedRepresentation(wrongFamilyDesc, charlieRgbEvents)),
			wrongFieldFamily: tryCode(() =>
				createFieldMatchedRepresentation(charlieRgbDesc, charlieRgbEvents, {
					fieldFamily: 'spectral-line',
				}),
			),
			errorGate: tryCode(() =>
				validateFieldMatchedRepresentation(
					tightGateDesc,
					tightMatched.representation,
					charlieRgbEvents,
					VIEWS,
				),
			),
		},
		note: 'RGB fields select lowrank-24; monochromatic/narrowband fields select bins-40x20; mismatched bases and exceeded error bounds fail closed.',
	};

	// ------------------------------------------------------------- U adoption per material family
	const coupledDryDesc = makeUDesc({
		id: 'adopt-coupled-dry',
		family: 'coupled-dielectric-diffuse',
		shading: { ...COUPLED_SHADING, clearcoat: 0.5, clearcoatRoughness: 0.15, anisotropy: 0.3 },
	});
	const charlieDesc = makeUDesc({
		id: 'adopt-charlie',
		family: 'charlie-sheen-layered',
		shading: CHARLIE_SHADING,
	});
	const lambertSpectralDesc = makeDesc({
		id: 'adopt-lambert-spectral',
		family: 'lambert-uncoupled',
		spectral: SPECTRAL_MODEL,
	});
	const coupledSpectralDesc = makeDesc({
		id: 'adopt-coupled-spectral',
		family: 'coupled-dielectric-diffuse',
		spectral: SPECTRAL_MODEL,
		shading: COUPLED_SHADING,
	});
	const lambertUDesc = makeUDesc({ id: 'adopt-lambert-u', family: 'lambert-uncoupled' });
	const lambertStore = makeUStoreForFloor({
		mesh: floor.mesh,
		binding: floor.binding,
		descriptor: lambertUDesc,
		events: [
			{
				eventId: 'adopt-ev-lambert',
				sourceId: 'source-adopt',
				family: 'lambert-uncoupled',
				side: 'front',
				direction: [0.2, 0, Math.sqrt(1 - 0.04)],
				power: 1,
				kind: 'rgb',
				linearRgb: [0.4, 0.5, 0.6],
			},
		],
		family: 'lambert-uncoupled',
		resolver,
		hit: floor.hit,
	});
	const lambertQuery = queryUReceiver(lambertStore.store, {
		contract: 'g4-u-receiver-query/v1',
		point: lambertStore.point,
		expected: { ...U_IDENTITY, leafId: lambertStore.point.leafId },
		family: 'lambert-uncoupled',
		sourceIds: ['source-adopt'],
		outgoingDirection: [0, 0, 1],
	});
	const lambertSpectralEvents = lineEvents([450, 520, 620], 0.6);
	const lambertMoments = accumulateSeparableMoments(lambertSpectralDesc, lambertSpectralEvents);
	const lambertRelit = relightSpectralLambertMoments(lambertMoments, [0.18, 0.76, 0.42]);
	const lambertRelitReference = evaluateExactResponse(
		makeDesc({
			id: 'adopt-lambert-relit',
			family: 'lambert-uncoupled',
			spectral: SPECTRAL_MODEL,
			shading: { ...LAMBERT_SHADING, rho: [0.18, 0.76, 0.42] },
		}),
		lambertSpectralEvents,
		[0, 0, 1],
	);
	const lambertGainFactor: readonly [number, number, number] = [1.75, 1.75, 1.75];
	const coupledNormal = evaluateExactResponse(coupledDryDesc, singleWetEvent, [0, 0, 1]).rgb;
	const coupledGrazing = evaluateExactResponse(
		coupledDryDesc,
		[{ kind: 'rgb', direction: wetWi, linearRgb: [0.8, 0.6, 0.4], power: 1 }],
		makeDir(0.17, 0.9),
	).rgb;
	const coupledFrameRotation = (() => {
		const phi = 0.73;
		const rot = (v: readonly [number, number, number]): readonly [number, number, number] => [
			v[0] * Math.cos(phi) - v[1] * Math.sin(phi),
			v[0] * Math.sin(phi) + v[1] * Math.cos(phi),
			v[2],
		];
		const rotatedWi = rot(wetWi);
		const rotatedWo = rot(wetWo);
		const original = evaluateExactResponse(
			coupledDryDesc,
			[{ kind: 'rgb', direction: wetWi, linearRgb: [0.8, 0.6, 0.4], power: 1 }],
			wetWo,
		).rgb;
		const rotated = evaluateExactResponse(
			coupledDryDesc,
			[{ kind: 'rgb', direction: rotatedWi, linearRgb: [0.8, 0.6, 0.4], power: 1 }],
			rotatedWo,
		).rgb;
		return { original, rotated, maxDelta: maxAbsDiff(original, rotated) };
	})();
	const coupledWetResponse = {
		porous: evaluateExactResponse(porousDesc, singleWetEvent, wetWo).rgb,
		nonporous: evaluateExactResponse(nonporousDesc, singleWetEvent, wetWo).rgb,
		dry: evaluateExactResponse(coupledDryDesc, singleWetEvent, wetWo).rgb,
	};
	const charlieOpposite = (() => {
		const wi = makeDir(0.75, 0);
		const woOpposite = makeDir(0.75, PI);
		const woSame = makeDir(0.75, 0);
		const opp = evaluateExactResponse(
			charlieDesc,
			[{ kind: 'rgb', direction: wi, linearRgb: [0.8, 0.6, 0.4], power: 1 }],
			woOpposite,
		).rgb;
		const same = evaluateExactResponse(
			charlieDesc,
			[{ kind: 'rgb', direction: wi, linearRgb: [0.8, 0.6, 0.4], power: 1 }],
			woSame,
		).rgb;
		return { oppositeAzimuth: opp, sameAzimuth: same, relativeGap: relativeError(opp, same) };
	})();
	const coupledSpectralRelightError = (() => {
		const moments = accumulateSeparableMoments(coupledSpectralDesc, lambertSpectralEvents);
		const evalResult = evaluateSeparableResponse(coupledSpectralDesc, moments, wetWo);
		const exact = evaluateExactResponse(coupledSpectralDesc, lambertSpectralEvents, wetWo);
		return { maxAbs: maxAbsDiff(evalResult.rgb, exact.rgb), rgb: evalResult.rgb };
	})();
	const f13 = {
		fixture: 'real V1 floor U-store queries with Stage 3b/4a descriptors (real V1 receiver mesh/binding/field)',
		lambert: {
			uQueryOk: lambertQuery.ok,
			uQueryRgb: lambertQuery.ok ? lambertQuery.rgb : null,
			momentRelightVsExact: maxAbsDiff(lambertRelit.rgb, lambertRelitReference.rgb),
			relitRgb: lambertRelit.rgb,
			gainFactor: lambertGainFactor,
			gainScaledRgb: [
				lambertRelit.rgb[0] * lambertGainFactor[0],
				lambertRelit.rgb[1] * lambertGainFactor[1],
				lambertRelit.rgb[2] * lambertGainFactor[2],
			],
		},
		coupled: {
			normalViewFlux: coupledNormal,
			grazingViewFlux: coupledGrazing,
			equalFluxNormalVsGrazingRatio: Math.max(...coupledNormal) / Math.max(...coupledGrazing),
			frameRotationDelta: coupledFrameRotation.maxDelta,
			coatedExact: evaluateExactResponse(coupledDryDesc, rgbEvents(), wetWo).rgb,
			wetResponse: coupledWetResponse,
			spectralMomentVsExact: coupledSpectralRelightError,
			coatedClearcoatPresent: (COUPLED_SHADING.clearcoat ?? 0) > 0,
		},
		charlie: {
			oppositeAzimuth: charlieOpposite,
			separableSupported: supportsSeparableMoments(charlieDesc),
			nonSeparableError: tryCode(() => accumulateSeparableMoments(charlieDesc, rgbEvents())),
			coatHandling:
				'Charlie family keeps its sheen and base terms; dry coat is a coupled-family layer and is rejected by responseFamilyCompatibilityIssues for Charlie only if sheen missing, so cross-family coat use stays on the coupled family.',
			rgbChoice: rgbMatched.policy,
			spectralLineChoice: monoMatched.policy,
		},
		note: 'Lambert relights spectral moments in the same basis with gain; coupled covers coated, anisotropic frame rotation, equal-flux normal/grazing and wet/dry; Charlie rejects separable moments and selects field-family representation.',
	};

	// ------------------------------------------------------------- E11 local vs propagated caustic colour
	const patchSet = makeWitnessPatchSet(witness);
	const rhsNeutral = buildCausticQOnlyRhs({
		mesh: witness.mesh,
		field: witness.field,
		set: patchSet as never,
		bindings: witness.bindings,
		reflectance: witness.reflectance,
		identity: witness.identity,
		expected: witness.identity,
	});
	const witnessQProvider = createCausticQProvider({
		readback: witness.readback,
		field: witness.field,
		mesh: witness.mesh,
		bindings: witness.bindings,
		reflectance: witness.reflectance,
		expected: witness.identity,
	});
	const witnessBinding = witness.bindings[0]!;
	const witnessHit = witnessHitForBinding(witnessBinding);
	const localQ = witnessQProvider.query(witnessHit);
	const localDescriptor = makeDesc({
		id: 'e11-local-lambert',
		family: 'lambert-uncoupled',
		cls: 'Q',
	});
	const localExact = evaluateExactResponse(localDescriptor, rgbEvents(), [0, 0, 1]);
	const witnessMaterial = witnessBindingMaterialId(witnessBinding);
	const witnessRho = witness.reflectance.get(witnessMaterial)?.rho ?? ([0.5, 0.5, 0.5] as Rgb);
	const localMaterial = makeDesc({
		id: 'e11-local-material',
		family: 'lambert-uncoupled',
		cls: 'Q',
		shading: withDerivedRho(LAMBERT_SHADING, witnessRho),
	});
	const localMaterialResponse = evaluateExactResponse(
		localMaterial,
		[{ kind: 'rgb', direction: [0, 0, 1], linearRgb: [1, 1, 1], power: 1 }],
		[0, 0, 1],
	);
	const coloredRho: readonly [number, number, number] = [0.82, 0.31, 0.12];
	const coloredResponseByCell: Record<string, readonly number[]> = {};
	for (const cell of witness.mesh.cells.filter((entry) => entry.isLeaf))
		coloredResponseByCell[cell.cellId] = coloredRho;
	const rhsColoured = buildCausticQOnlyRhs({
		mesh: witness.mesh,
		field: witness.field,
		set: patchSet as never,
		bindings: witness.bindings,
		reflectance: witness.reflectance,
		responseByCell: coloredResponseByCell,
		identity: witness.identity,
		expected: witness.identity,
	});
	const patchTargets = buildCausticD1PatchTargets({
		set: patchSet as never,
		bindings: witness.bindings,
	});
	const witnessLeaves = witness.mesh.cells.filter((entry) => entry.isLeaf);
	const witnessLeafById = new Map(witnessLeaves.map((cell) => [cell.cellId, cell]));
	const witnessBindingByPatch = new Map(witness.bindings.map((binding) => [binding.patchKey, binding]));
	const footprintPiecesById = patchTargets.ok
		? new Map(patchTargets.footprints.map((footprint) => [footprint.footprintId, footprint.pieces]))
		: new Map();
	const integratedColoured = patchTargets.ok
		? integrateReconstructedRhsProducts({
				mesh: witness.mesh,
				field: witness.field,
				footprints: patchTargets.footprints,
				responseByCell: coloredResponseByCell,
				options: {
					requireFullCellCoverage: true,
					allowUncoveredArea: witnessLeaves.some(
						(cell) => cell.coverageMethod === 'bounded-quadrature',
					),
				},
			})
		: null;
	const measureLocalVsRhs = (provider: ReturnType<typeof createCausticQProvider>) => {
		const patchMeans = new Map<string, [number, number, number]>();
		let failures = 0;
		if (integratedColoured?.ok) {
			for (const footprint of integratedColoured.result.footprints) {
				const binding = witnessBindingByPatch.get(footprint.footprintId);
				const acc: [number, number, number] = [0, 0, 0];
				for (const contribution of footprint.contributions) {
					const cell = witnessLeafById.get(contribution.cellId);
					if (!binding || !cell) {
						failures += 1;
						continue;
					}
					const pieces = footprintPiecesById.get(footprint.footprintId) ?? [];
					const query = provider.query(
						witnessCellHitAtChartPoint(binding, pointInsideFootprintCell(cell, pieces)),
					);
					if (
						!query.ok ||
						query.cellId !== contribution.cellId ||
						query.patchKey !== footprint.footprintId
					) {
						failures += 1;
						continue;
					}
					for (let channel = 0; channel < 3; channel += 1)
						acc[channel]! += contribution.weight * query.localExitance[channel]!;
				}
				patchMeans.set(footprint.footprintId, acc);
			}
		}
		return { ok: integratedColoured?.ok === true && failures === 0, failures, patchMeans };
	};
	const localNeutralMeasure = measureLocalVsRhs(witnessQProvider);
	const colouredQProvider = createCausticQProvider({
		readback: witness.readback,
		field: witness.field,
		mesh: witness.mesh,
		bindings: witness.bindings,
		reflectance: witness.reflectance,
		responseByCell: coloredResponseByCell,
		expected: witness.identity,
	});
	const localColouredMeasure = measureLocalVsRhs(colouredQProvider);
	const compareLocalMeasureToRhs = (
		measure: ReturnType<typeof measureLocalVsRhs>,
		rhs: ReturnType<typeof buildCausticQOnlyRhs>,
	) => {
		if (!measure.ok || !rhs.ok) return { ok: false, maxAbsDiff: null as number | null, patchCount: 0 };
		let max = 0;
		for (let index = 0; index < rhs.patchKeys.length; index += 1) {
			const mean = measure.patchMeans.get(rhs.patchKeys[index]!);
			if (!mean) return { ok: false, maxAbsDiff: null as number | null, patchCount: rhs.patchKeys.length };
			for (let channel = 0; channel < 3; channel += 1)
				max = Math.max(max, Math.abs(mean[channel]! - rhs.rhs[index * 3 + channel]!));
		}
		return { ok: true, maxAbsDiff: max, patchCount: rhs.patchKeys.length };
	};
	const localNeutralVsRhs = compareLocalMeasureToRhs(localNeutralMeasure, rhsNeutral);
	const localColouredVsRhs = compareLocalMeasureToRhs(localColouredMeasure, rhsColoured);
	const metamerRho: readonly [number, number, number] = [0.6, 0.45, 0.3];
	const metamerLines = [430, 460, 490, 530, 570, 630];
	const metamerMatrix: number[][] = [
		metamerLines.map(() => 1),
		...([0, 1, 2] as const).map((channel) =>
			metamerLines.map((wavelengthNm) => projection(wavelengthNm)[channel]!),
		),
	];
	const metamerNull = nullspaceVectors(metamerMatrix);
	const metamerCombo = metamerNull.map((v, index) =>
		v.map((value) => value * (index === 0 ? 1 : 0.73)),
	);
	const metamerBaseline = 0.25;
	const metamerWeightsA = metamerLines.map(
		(_, index) => metamerBaseline + Math.max(0, metamerCombo.reduce((sum, v) => sum + v[index]!, 0)),
	);
	const metamerWeightsB = metamerLines.map(
		(_, index) => metamerBaseline + Math.max(0, -metamerCombo.reduce((sum, v) => sum + v[index]!, 0)),
	);
	const metamerDirection = makeDir(0.86, 0.2);
	const metamerEventsA: ResponseIncidentEvent[] = metamerLines.map((wavelengthNm, index) => ({
		kind: 'spectral' as const,
		direction: metamerDirection,
		wavelengthNm,
		measure: metamerWeightsA[index]!,
		power: metamerWeightsA[index]!,
	}));
	const metamerEventsB: ResponseIncidentEvent[] = metamerLines.map((wavelengthNm, index) => ({
		kind: 'spectral' as const,
		direction: metamerDirection,
		wavelengthNm,
		measure: metamerWeightsB[index]!,
		power: metamerWeightsB[index]!,
	}));
	const incidentStats = (events: readonly ResponseIncidentEvent[]) => {
		let power = 0;
		const rgb: [number, number, number] = [0, 0, 0];
		for (const event of events) {
			if (event.kind !== 'spectral') continue;
			power += event.power;
			const w = projection(event.wavelengthNm);
			rgb[0] += event.measure * w[0];
			rgb[1] += event.measure * w[1];
			rgb[2] += event.measure * w[2];
		}
		return { power, rgb };
	};
	const metamerIncidentA = incidentStats(metamerEventsA);
	const metamerIncidentB = incidentStats(metamerEventsB);
	const metamerPowerGap = Math.abs(metamerIncidentA.power - metamerIncidentB.power);
	const metamerIncidentRgbGap = maxAbsDiff(metamerIncidentA.rgb, metamerIncidentB.rgb);
	const metamerDescA = makeDesc({
		id: 'e11-metamer-a',
		family: 'lambert-uncoupled',
		spectral: SPECTRAL_MODEL,
		shading: withDerivedRho(LAMBERT_SHADING, metamerRho),
	});
	const metamerDescB = makeDesc({
		id: 'e11-metamer-b',
		family: 'lambert-uncoupled',
		spectral: SPECTRAL_MODEL,
		shading: withDerivedRho(LAMBERT_SHADING, metamerRho),
	});
	const metamerResponseA = evaluateExactResponse(metamerDescA, metamerEventsA, [0, 0, 1]).rgb;
	const metamerResponseB = evaluateExactResponse(metamerDescB, metamerEventsB, [0, 0, 1]).rgb;
	const metamerLocalGap = maxAbsDiff(metamerResponseA, metamerResponseB);
	const metamerPropagatedA = evaluateSeparableResponse(
		metamerDescA,
		accumulateSeparableMoments(metamerDescA, metamerEventsA),
		[0, 0, 1],
	).rgb;
	const metamerPropagatedB = evaluateSeparableResponse(
		metamerDescB,
		accumulateSeparableMoments(metamerDescB, metamerEventsB),
		[0, 0, 1],
	).rgb;
	const metamerPropagatedGap = maxAbsDiff(metamerPropagatedA, metamerPropagatedB);
	const metamerLocalVsPropagatedA = maxAbsDiff(metamerResponseA, metamerPropagatedA);
	const metamerLocalVsPropagatedB = maxAbsDiff(metamerResponseB, metamerPropagatedB);
	const metamerRgbDesc = makeDesc({
		id: 'e11-metamer-rgb',
		family: 'lambert-uncoupled',
		spectral: RGB_MODEL,
		shading: withDerivedRho(LAMBERT_SHADING, metamerRho),
	});
	const metamerPostProjectionA = evaluateExactResponse(
		metamerRgbDesc,
		[
			{
				kind: 'rgb',
				direction: metamerDirection,
				linearRgb: metamerIncidentA.rgb,
				power: metamerIncidentA.power,
			},
		],
		[0, 0, 1],
	).rgb;
	const metamerPostProjectionB = evaluateExactResponse(
		metamerRgbDesc,
		[
			{
				kind: 'rgb',
				direction: metamerDirection,
				linearRgb: metamerIncidentB.rgb,
				power: metamerIncidentB.power,
			},
		],
		[0, 0, 1],
	).rgb;
	const metamerPostProjectionGap = maxAbsDiff(metamerPostProjectionA, metamerPostProjectionB);
	const narrowbandDesc = makeUDesc({
		id: 'e11-narrowband',
		family: 'lambert-uncoupled',
		spectral: MONO_520,
		shading: withDerivedRho(LAMBERT_SHADING, witnessRho),
	});
	const narrowbandEvents: ResponseIncidentEvent[] = [
		{ kind: 'spectral', direction: [0, 0, 1], wavelengthNm: 520, measure: 1, power: 1 },
	];
	const narrowbandResponse = evaluateExactResponse(narrowbandDesc, narrowbandEvents, [0, 0, 1]);
	const narrowbandSigned = narrowbandResponse.rgb.some((value) => value < 0);
	const signedResponseByCell: Record<string, readonly number[]> = {};
	for (const cell of witness.mesh.cells.filter((entry) => entry.isLeaf))
		signedResponseByCell[cell.cellId] = narrowbandResponse.rgb;
	const rhsSigned = buildCausticQOnlyRhs({
		mesh: witness.mesh,
		field: witness.field,
		set: patchSet as never,
		bindings: witness.bindings,
		reflectance: witness.reflectance,
		responseByCell: signedResponseByCell,
		identity: witness.identity,
		expected: witness.identity,
	});
	const e11 = {
		fixture: 'real Stage 3a V1 witness readback/field/mesh/bindings (22 cells)',
		neutral: {
			rhsOk: rhsNeutral.ok,
			rhsStatus: rhsNeutral.ok ? rhsNeutral.status : null,
			rhsReason: rhsNeutral.ok ? null : rhsNeutral.reason,
			localQOk: localQ.ok,
			localQRgb: localQ.ok ? localQ.radiance : null,
			localDescriptorKey: localExact.rgb,
			responsePolicyConsistent:
				rhsNeutral.ok &&
				localQ.ok &&
				maxAbsDiff(localMaterialResponse.rgb, [witnessRho[0] / PI, witnessRho[1] / PI, witnessRho[2] / PI]) <
					1e-12 &&
				localNeutralVsRhs.ok &&
				localNeutralVsRhs.maxAbsDiff !== null &&
				localNeutralVsRhs.maxAbsDiff <= 1e-12,
			localExitanceVsRhs: {
				ok: localNeutralVsRhs.ok,
				patchCount: localNeutralVsRhs.patchCount,
				maxAbsDiff: localNeutralVsRhs.maxAbsDiff,
				populationFailures: localNeutralMeasure.failures,
			},
			rhsIncidentSample: rhsNeutral.ok ? Array.from(rhsNeutral.incident.slice(0, 6)) : null,
			rhsReflectedSample: rhsNeutral.ok ? Array.from(rhsNeutral.rhs.slice(0, 6)) : null,
		},
		coloured: {
			rhsOk: rhsColoured.ok,
			rhsReason: rhsColoured.ok ? null : rhsColoured.reason,
			colouredRho: coloredRho,
			responseByCellMatchesPolicy:
				rhsColoured.ok &&
				Object.values(coloredResponseByCell).every(
					(value) => maxAbsDiff(value, coloredRho) === 0,
				) &&
				localColouredVsRhs.ok &&
				localColouredVsRhs.maxAbsDiff !== null &&
				localColouredVsRhs.maxAbsDiff <= 1e-12,
			localExitanceVsRhs: {
				ok: localColouredVsRhs.ok,
				patchCount: localColouredVsRhs.patchCount,
				maxAbsDiff: localColouredVsRhs.maxAbsDiff,
				populationFailures: localColouredMeasure.failures,
			},
			localColouredExact: evaluateExactResponse(
				makeDesc({
					id: 'e11-coloured-local',
					family: 'lambert-uncoupled',
					cls: 'Q',
					shading: withDerivedRho(LAMBERT_SHADING, coloredRho),
				}),
				[{ kind: 'rgb', direction: [0, 0, 1], linearRgb: [1, 1, 1], power: 1 }],
				[0, 0, 1],
			).rgb,
		},
		metamer: {
			lines: metamerLines,
			weightsA: metamerWeightsA,
			weightsB: metamerWeightsB,
			powerGap: metamerPowerGap,
			incidentRgbA: metamerIncidentA.rgb,
			incidentRgbB: metamerIncidentB.rgb,
			incidentRgbGap: metamerIncidentRgbGap,
			responseA: metamerResponseA,
			responseB: metamerResponseB,
			maxAbsGap: metamerLocalGap,
			spectralFirstA: metamerPropagatedA,
			spectralFirstB: metamerPropagatedB,
			localVsSpectralFirstA: metamerLocalVsPropagatedA,
			localVsSpectralFirstB: metamerLocalVsPropagatedB,
			spectralFirstGap: metamerPropagatedGap,
			postProjectionA: metamerPostProjectionA,
			postProjectionB: metamerPostProjectionB,
			postProjectionGap: metamerPostProjectionGap,
		},
		narrowband: {
			localRgb: narrowbandResponse.rgb,
			signedLobesPresent: narrowbandSigned,
			propagatedRhsAccepted: rhsSigned.ok,
			propagatedRhsReason: rhsSigned.ok ? null : rhsSigned.reason,
			displayProjection: projectDisplayNonNegative(
				{ dual: narrowbandResponse.rgb },
				'rec709-display',
			),
			note: 'Stage 3a resolveCellResponse rejects signed narrowband responseByCell fail-closed; local signed response keeps E2 display projection separate.',
		},
		note: 'Local first-arrival L_Q/U uses the same response policy (family, spectral model, material albedo) as the propagated Q-only RHS on the real V1 witness.',
	};

	// ------------------------------------------------------------- E12 spectral-first vs post-projection + clamped control
	const narrowbandRgb: Rgb = [narrowbandResponse.rgb[0], narrowbandResponse.rgb[1], narrowbandResponse.rgb[2]];
	const narrowbandStore = makeUStoreForFloor({
		mesh: floor.mesh,
		binding: floor.binding,
		descriptor: narrowbandDesc,
		events: [
			{
				eventId: 'e12-ev-narrowband',
				sourceId: 'source-e12',
				family: 'lambert-uncoupled',
				side: 'front',
				direction: [0, 0, 1],
				power: 1,
				kind: 'spectral',
				wavelengthNm: 520,
				measure: 1,
			},
		],
		family: 'lambert-uncoupled',
		resolver,
		hit: floor.hit,
	});
	const narrowbandEyeSample = traceEyePathSample({
		ctx: floor.ctx,
		origin: ORIGIN,
		direction: DIRECTION,
		sampler: constantSampler(0.99),
		pixelOwner: 'stage-4c-e12-narrowband',
		uStore: narrowbandStore.store,
		uPointResolver: (candidate) => resolver.resolve(candidate),
		uExpectedIdentity: U_IDENTITY,
	});
	const spectralFirstComposition = composeCausticSample({
		ordinary: [0, 0, 0],
		eye: narrowbandEyeSample,
		d1: 'available',
		spectralFirst: true,
	});
	const clampedCombined: Rgb = [
		Math.max(0, spectralFirstComposition.channels.combined[0]),
		Math.max(0, spectralFirstComposition.channels.combined[1]),
		Math.max(0, spectralFirstComposition.channels.combined[2]),
	];
	const spectralLineReference = evaluateExactResponse(lambertSpectralDesc, lineEvents([520], 1), [0, 0, 1]).rgb;
	const spectralRgb = evaluateExactResponse(
		makeDesc({
			id: 'e12-lambert-spectral',
			family: 'lambert-uncoupled',
			spectral: SPECTRAL_MODEL,
		}),
		lineEvents([450, 520, 620], 0.5),
		[0, 0, 1],
	).rgb;
	const incidentProjected = lineEvents([450, 520, 620], 0.5)
		.filter((event): event is Extract<ResponseIncidentEvent, { kind: 'spectral' }> => event.kind === 'spectral')
		.reduce<[number, number, number]>(
			(acc, event) => {
				const w = projection(event.wavelengthNm);
				acc[0] += event.measure * w[0];
				acc[1] += event.measure * w[1];
				acc[2] += event.measure * w[2];
				return acc;
			},
			[0, 0, 0],
		);
	const postProjectionRgb = evaluateExactResponse(
		makeDesc({ id: 'e12-lambert-rgb', family: 'lambert-uncoupled', spectral: RGB_MODEL }),
		[{ kind: 'rgb', direction: makeDir(0.86, 0.2), linearRgb: incidentProjected, power: 1 }],
		[0, 0, 1],
	).rgb;
	const spectralDisplayOutput = spectralFirstDisplayOutput(spectralFirstComposition.channels.combined);
	const publication = (() => {
		try {
			return witnessPublication(witness, { candidate: { spectralFirst: true } });
		} catch {
			return null;
		}
	})();
	const publicationCheck = (() => {
		const plain = witnessPublication(witness);
		const spectral = witnessPublication(witness, { candidate: { spectralFirst: true } });
		return {
			plainHasSpectralFlag: 'spectralFirst' in plain,
			spectralFlag: spectral.spectralFirst === true,
			spectralLabels: spectral.labels.filter((label) => label.includes('spectral') || label.includes('display')),
			versionChanged: plain.version !== spectral.version,
		};
	})();
	const signedPublicationCell: Record<string, readonly number[]> = {};
	for (const cell of witness.mesh.cells.filter((entry) => entry.isLeaf))
		signedPublicationCell[cell.cellId] = narrowbandResponse.rgb;
	const publicationSigned = (() => {
		try {
			return buildCausticPublication(
				witnessCandidate(witness, { spectralFirst: true }),
				{
					...witnessBindingIdentity(witness, { responseByCell: signedPublicationCell }),
					surface: 'stage',
					viewKey: 'stage-4c-signed',
					width: 64,
					height: 48,
				},
			);
		} catch (error) {
			return { ok: false as const, error: errorCode(error) };
		}
	})();
	const signedRuntime = publicationSigned.ok
		? buildCausticTraceRuntime(publicationSigned.publication.trace)
		: null;
	const signedRuntimeQuery = signedRuntime ? signedRuntime.provider.query(witnessHit) : null;
	const plainSignedPublication = (() => {
		try {
			return buildCausticPublication(witnessCandidate(witness), {
				...witnessBindingIdentity(witness, { responseByCell: signedPublicationCell }),
				surface: 'stage',
				viewKey: 'stage-4c-signed-plain',
				width: 64,
				height: 48,
			});
		} catch (error) {
			return { ok: false as const, status: 'invalid' as const, reason: errorCode(error), labels: [] as readonly string[] };
		}
	})();
	const directUnsignedProvider = createCausticQProvider({
		readback: witness.readback,
		field: witness.field,
		mesh: witness.mesh,
		bindings: witness.bindings,
		reflectance: witness.reflectance,
		responseByCell: signedPublicationCell,
		expected: witness.identity,
		allowSignedResponse: false,
	});
	const directUnsignedQuery = directUnsignedProvider.query(witnessHit);
	const signedRoundTrip = {
		spectralFirstPublicationOk: publicationSigned.ok === true,
		spectralFirstQueryOk: signedRuntimeQuery?.ok === true,
		spectralFirstRadiance: signedRuntimeQuery?.ok ? signedRuntimeQuery.radiance : null,
		spectralFirstLabels: signedRuntimeQuery?.ok ? signedRuntimeQuery.labels : [],
		spectralFirstSignedLobePreserved:
			signedRuntimeQuery?.ok === true &&
			signedRuntimeQuery.labels.includes('signed-negative-lobe-preserved') &&
			signedRuntimeQuery.radiance.some((value) => value < 0),
		nonSpectralFirstPublicationOk: plainSignedPublication.ok === true,
		nonSpectralFirstPublicationReason: plainSignedPublication.ok ? null : plainSignedPublication.reason,
		nonSpectralFirstDirectQueryReason: directUnsignedQuery.ok ? null : directUnsignedQuery.reason,
		nonSpectralFirstQueryReason: directUnsignedQuery.ok ? null : directUnsignedQuery.reason,
		nonSpectralFirstRejectedFailClosed:
			plainSignedPublication.ok === false &&
			plainSignedPublication.reason === 'invalid-cell-response' &&
			directUnsignedQuery.ok === false &&
			directUnsignedQuery.reason === 'invalid-cell-response',
	};
	const e12 = {
		narrowbandLocalRgb: narrowbandRgb,
		eyeLabels: narrowbandEyeSample.labels,
		eyeQualified: narrowbandEyeSample.qualified,
		compositionChannels: spectralFirstComposition.channels,
		compositionLabels: spectralFirstComposition.coverage.labels,
		compositionQualified: spectralFirstComposition.qualified,
		signedNegativeLobePreserved:
			spectralFirstComposition.channels.retainedQ.some((value) => value < 0) ||
			spectralFirstComposition.channels.explicitU.some((value) => value < 0) ||
			spectralFirstComposition.channels.combined.some((value) => value < 0),
		clampedControl: {
			rgb: clampedCombined,
			lostNegativeLobeMagnitude: Math.max(
				maxAbsDiff(spectralFirstComposition.channels.combined, clampedCombined),
				maxAbsDiff(spectralFirstComposition.channels.explicitU, [
					Math.max(0, spectralFirstComposition.channels.explicitU[0]),
					Math.max(0, spectralFirstComposition.channels.explicitU[1]),
					Math.max(0, spectralFirstComposition.channels.explicitU[2]),
				]),
			),
			deltaVsLinear: maxAbsDiff(spectralFirstComposition.channels.combined, clampedCombined),
		},
		displayProjection: {
			status: spectralFirstComposition.display?.projection.status ?? null,
			displayRgb: spectralFirstComposition.display?.displayRgb ?? null,
			outputLabels: spectralDisplayOutput.labels,
			outputDisplayRgb: spectralDisplayOutput.displayRgb,
			yPreservedResidualValue:
				spectralDisplayOutput.projection.status === 'feasible'
					? spectralDisplayOutput.projection.yPreservedResidual
					: null,
		},
		spectralFirstVsPostProjection: {
			spectralFirst: spectralRgb,
			postProjection: postProjectionRgb,
			relativeGap: relativeError(spectralRgb, postProjectionRgb),
			spectralLineReference,
		},
		ownerVisibleSrgb: {
			linear: spectralFirstComposition.channels.combined,
			gradedLinear: spectralDisplayOutput.linearChannels,
			gradedSrgb8: spectralDisplayOutput.displayRgb
				? reproduceSrgb8(
						spectralDisplayOutput.displayRgb as [number, number, number],
						CALIBRATED_RESPONSE,
					)
				: null,
			clampedSrgb8: reproduceSrgb8(
				[clampedCombined[0], clampedCombined[1], clampedCombined[2]],
				CALIBRATED_RESPONSE,
			),
			calibratedResponseIdentity: CALIBRATED_RESPONSE.kind,
		},
		publication: {
			projectionLabels: projectPublicationDisplayLinear(spectralFirstComposition.channels.combined).labels,
			...publicationCheck,
			signedPublicationOk: publicationSigned.ok === true,
			plainPublicationOk: publication !== null,
			signedRoundTrip,
		},
		note: 'Signed linear spectral channels stay unclamped through composition/publication; E2 display projection is labeled and applied only at display output; clamped control shows the lost negative lobe.',
	};

	// ------------------------------------------------------------- H2 covariance + gain transforms
	const bundleLanes = [
		{ id: 'lane-440', wavelengthNm: 440, marginalWeight: 0.18 },
		{ id: 'lane-480', wavelengthNm: 480, marginalWeight: 0.18 },
		{ id: 'lane-520', wavelengthNm: 520, marginalWeight: 0.16 },
		{ id: 'lane-560', wavelengthNm: 560, marginalWeight: 0.16 },
		{ id: 'lane-600', wavelengthNm: 600, marginalWeight: 0.16 },
		{ id: 'lane-650', wavelengthNm: 650, marginalWeight: 0.16 },
	] as const;
	const bundleAudit = auditCoupledBundleTransport({
		lanes: bundleLanes,
		incidenceRad: (41.15 * Math.PI) / 180,
		propagationDistanceM: 1,
		dispersion: { A: 1.5046, B: 4200 },
		splitAngleToleranceRad: 1e-4,
		prefixVisibilityProbability: 0.6,
		replicateCount: 2048,
		seed: 12345,
		laneNoiseFraction: 0.1,
	});
	const covariance = bundleAudit.covariance;
	const laneCount = bundleLanes.length;
	const upperOfCovariance: number[] = [];
	for (let i = 0; i < laneCount; i += 1)
		for (let j = i; j < laneCount; j += 1) upperOfCovariance.push(covariance.coupledCovariance[i]![j]!);
	const gainMatrix: number[][] = Array.from({ length: laneCount }, (_, row) => {
		const weights = projection(bundleLanes[row]!.wavelengthNm);
		return [weights[0] * 0.9, weights[1] * 0.9 + 0.05, weights[2] * 0.9, 0, 0, 0.02];
	});
	const transformed = transformCovarianceWithParity(upperOfCovariance, laneCount, gainMatrix);
	const coupledGainVariance = transformed.ok
		? [0, 1, 2].map((channel) => quadraticCovariance(covariance.coupledCovariance, gainMatrix[channel]!))
		: null;
	const transformedDiagonalVariance = transformed.ok
		? [0, 1, 2].map((channel) => transformed.fullMatrix[channel]![channel]!)
		: null;
	const gainVarianceDiagonalParity =
		coupledGainVariance && transformedDiagonalVariance
			? Math.max(
					...coupledGainVariance.map((value, channel) =>
						Math.abs(value - transformedDiagonalVariance[channel]!),
					),
				)
			: null;
	const naiveGainVariance = transformed.ok
		? [0, 1, 2].map((channel) => diagonalVariance(covariance.coupledCovariance, gainMatrix[channel]!))
		: null;
	const transformedAtOne = transformed.ok ? transformed.fullMatrix : null;
	const covarianceUpperRoundTrip = (() => {
		if (!transformedAtOne) return null;
		const upper: number[] = [];
		for (let i = 0; i < laneCount; i += 1)
			for (let j = i; j < laneCount; j += 1) upper.push(transformedAtOne[i]![j]!);
		const identity = Array.from({ length: laneCount }, (_, i) =>
			Array.from({ length: laneCount }, (_, j) => (i === j ? 1 : 0)),
		);
		const again = transformCovarianceWithParity(upper, laneCount, identity);
		return again.ok ? again.maxParityError : null;
	})();
	const h2 = {
		fixture: 'Stage 4b coupled prism bundle lanes (6 wavelengths, 2048 replicates, seed 12345)',
		replicates: covariance.replicateCount,
		prefixVisibilityProbability: covariance.prefixVisibilityProbability,
		laneCount,
		coupledBundleVariance: covariance.coupledBundleVariance,
		naiveDiagonalVariance: covariance.naiveDiagonalVariance,
		naiveUnderestimateFraction: covariance.naiveUnderestimateFraction,
		maxOffDiagonalCorrelation: covariance.maxOffDiagonalCorrelation,
		coupledToNaiveRatio: covariance.coupledBundleVariance / covariance.naiveDiagonalVariance,
		gainTransform: {
			ok: transformed.ok,
			maxParityError: transformed.ok ? transformed.maxParityError : null,
			parityWithinTolerance: transformed.ok ? transformed.parityWithinTolerance : false,
			coupledGainVariance,
			transformedDiagonalVariance,
			gainVarianceDiagonalParity,
			naiveGainVariance,
			gainVarianceRatio: coupledGainVariance && naiveGainVariance
				? coupledGainVariance[0]! / naiveGainVariance[0]!
				: null,
			roundTripParityError: covarianceUpperRoundTrip,
		},
		note: 'Full coupled covariance is propagated with exact G Σ Gᵀ parity ≤1e-12; coupled gain variance reads the transformed diagonal (no double G) and exceeds the naive diagonal approximation.',
	};

	// ------------------------------------------------------------- U3 fallback controls (real V1 fixtures)
	const u3LambertStore = makeUStoreForFloor({
		mesh: floor.mesh,
		binding: floor.binding,
		descriptor: lambertUDesc,
		events: [
			{
				eventId: 'u3-lambert-ev',
				sourceId: 'source-u3',
				family: 'lambert-uncoupled',
				side: 'front',
				direction: [0.2, 0, Math.sqrt(1 - 0.04)],
				power: 1,
				kind: 'rgb',
				linearRgb: [0.4, 0.5, 0.6],
			},
		],
		family: 'lambert-uncoupled',
		resolver,
		hit: floor.hit,
	});
	const explicitUOnlySample = traceEyePathSample({
		ctx: floor.ctx,
		origin: ORIGIN,
		direction: DIRECTION,
		sampler: constantSampler(0.99),
		pixelOwner: 'stage-4c-u3-explicit-u',
		uStore: u3LambertStore.store,
		uPointResolver: (candidate) => resolver.resolve(candidate),
		uExpectedIdentity: U_IDENTITY,
	});
	const gatedHybridSample = traceEyePathSample({
		ctx: floor.ctx,
		origin: ORIGIN,
		direction: DIRECTION,
		sampler: constantSampler(0.99),
		pixelOwner: 'stage-4c-u3-hybrid',
		qProvider,
		uStore: u3LambertStore.store,
		uPointResolver: (candidate) => resolver.resolve(candidate),
		uExpectedIdentity: U_IDENTITY,
	});
	const traceTerminalSample = () =>
		traceEyePathSample({
			ctx: dispCtx,
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: 'stage-4c-u3-terminal',
			qProvider: dispQProvider,
			maxDepth: 1,
		});
	const terminalSample = traceTerminalSample();
	const traceReplaySample = () =>
		traceEyePathSample({
			ctx: dispCtx,
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.5),
			pixelOwner: 'stage-4c-u3-replay',
			qProvider: dispQProvider,
			dispersiveReplay: {
				quadrature: quadrature64,
				incoming: witness64.incoming,
				suffix: witness64.suffix,
			},
		});
	const medianMs = (run: () => unknown, warmup = 2, repeats = 7): number => {
		for (let i = 0; i < warmup; i += 1) run();
		const samples: number[] = [];
		for (let i = 0; i < repeats; i += 1) {
			const start = performance.now();
			run();
			samples.push(performance.now() - start);
		}
		samples.sort((a, b) => a - b);
		return samples[Math.floor(samples.length / 2)]!;
	};
	const payloadBytes = (value: unknown): number =>
		new TextEncoder().encode(JSON.stringify(value)).byteLength;
	const fullReplayTraceMs = medianMs(traceReplaySample);
	const terminalTraceMs = medianMs(traceTerminalSample);
	const u3 = {
		explicitU: {
			mode: explicitUOnlySample.mode,
			labels: explicitUOnlySample.labels,
			qualified: explicitUOnlySample.qualified,
			hasExplicitFallback:
				explicitUOnlySample.labels.includes('explicit-u-fallback') ||
				explicitUOnlySample.labels.includes('explicit-u-only'),
			contributionCount: explicitUOnlySample.contributions.length,
			radiance: explicitUOnlySample.radiance,
			payloadBytes: payloadBytes(explicitUOnlySample),
		},
		gatedHybrid: {
			mode: gatedHybridSample.mode,
			labels: gatedHybridSample.labels,
			qualified: gatedHybridSample.qualified,
			retainedQ: gatedHybridSample.ownership.retainedQ,
			explicitU: gatedHybridSample.ownership.explicitU,
			radiance: gatedHybridSample.radiance,
			contributionCount: gatedHybridSample.contributions.length,
			payloadBytes: payloadBytes(gatedHybridSample),
		},
		dispersiveReplay: {
			replayedLabels: replayedEyeSample.labels,
			replayedQualified: replayedEyeSample.qualified,
			radiance: replayedEyeSample.radiance,
			ownership: replayedEyeSample.ownership,
			stats: replayedEyeSample.stats,
			boundaryLabels: boundaryEyeSample.labels,
			boundaryQualified: boundaryEyeSample.qualified,
			boundaryRadiance: boundaryEyeSample.radiance,
			boundaryFailureRejected:
				!boundaryEyeSample.qualified &&
				boundaryEyeSample.labels.includes('dispersive-eye-suffix-replay-required'),
		},
		terminal: {
			termination: terminalSample.termination,
			labels: terminalSample.labels,
			qualified: terminalSample.qualified,
			terminalFallback: terminalSample.fallback.terminal,
			omittedMassBound: terminalSample.termination.omittedMassBound,
			radiance: terminalSample.radiance,
			ownership: terminalSample.ownership,
			stats: terminalSample.stats,
		},
		timing: {
			fullReplayMedianMs: fullReplayTraceMs,
			terminalMedianMs: terminalTraceMs,
			method: 'median of 7 warmed in-process traceEyePathSample calls on the real V1 fixture (CPU wall time, not GPU or production frame timing)',
		},
		memory: {
			fullReplayPayloadBytes: payloadBytes(replayedEyeSample),
			terminalPayloadBytes: payloadBytes(terminalSample),
			uStorePayloadBytes: payloadBytes(u3LambertStore.store),
			method: 'UTF-8 JSON payload bytes of the returned sample record and real V1 U store (deterministic payload accounting, not peak hardware memory)',
		},
		note: 'Explicit U fallback, gated hybrid, dispersive replay vs RGB-boundary fail-closed fallback and terminal-depth cap are exercised on real V1 fixtures with radiance, timing and payload accounting.',
	};

	// ------------------------------------------------------------- U4 attribution + owner-visible linear vs graded
	const makeUFSample = (descriptor: ResponseDescriptor, shading: SurfaceShading, events: readonly UReceiverIncidentEvent[]) => {
		const fixture = makeUStoreForFloor({
			mesh: floor.mesh,
			binding: floor.binding,
			descriptor,
			events,
			family: descriptor.family,
			resolver,
			hit: floor.hit,
		});
		const ctx = baseCtx(floor.world, shading, floor.materialId);
		return traceEyePathSample({
			ctx,
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: `stage-4c-u4-${descriptor.materialGeneration}`,
			uStore: fixture.store,
			uPointResolver: (candidate) => resolver.resolve(candidate),
			uExpectedIdentity: U_IDENTITY,
		});
	};
	const rgbUEvent = (family: DiffuseResponseFamily): readonly UReceiverIncidentEvent[] => [
		{
			eventId: `u4-${family}`,
			sourceId: `source-${family}`,
			family,
			side: 'front',
			direction: [0.2, 0, Math.sqrt(1 - 0.04)],
			power: 1,
			kind: 'rgb',
			linearRgb: [0.4, 0.5, 0.6],
		},
	];
	const spectralUEvent = (family: DiffuseResponseFamily): readonly UReceiverIncidentEvent[] =>
		[
			{ wavelengthNm: 450, mu: 0.86, phi: 0.2 },
			{ wavelengthNm: 520, mu: 0.72, phi: 1.1 },
			{ wavelengthNm: 620, mu: 0.58, phi: 2.3 },
		].map(({ wavelengthNm, mu, phi }) => ({
			eventId: `u4-${family}-${wavelengthNm}`,
			sourceId: `source-${family}-spectral`,
			family,
			side: 'front',
			direction: makeDir(mu, phi),
			power: 100,
			kind: 'spectral',
			wavelengthNm,
			measure: 100,
		}));
	const u4LambertSpectralDesc = makeUDesc({
		id: 'u4-lambert-spectral',
		family: 'lambert-uncoupled',
		spectral: SPECTRAL_MODEL,
	});
	const u4CoupledSpectralDesc = makeUDesc({
		id: 'u4-coupled-spectral',
		family: 'coupled-dielectric-diffuse',
		spectral: SPECTRAL_MODEL,
	});
	const u4WetPorousDesc = makeUDesc({
		id: 'u4-coupled-wet-porous',
		family: 'coupled-dielectric-diffuse',
		shading: wetPorousShading,
	});
	const u4WetNonporousDesc = makeUDesc({
		id: 'u4-coupled-wet-nonporous',
		family: 'coupled-dielectric-diffuse',
		shading: wetNonporousShading,
	});
	const u4CharlieSpectralDesc = makeUDesc({
		id: 'u4-charlie-spectral',
		family: 'charlie-sheen-layered',
		spectral: SPECTRAL_MODEL,
	});
	const u4Samples = {
		lambert: makeUFSample(lambertUDesc, LAMBERT_SHADING, rgbUEvent('lambert-uncoupled')),
		lambertSpectral: makeUFSample(
			u4LambertSpectralDesc,
			LAMBERT_SHADING,
			spectralUEvent('lambert-uncoupled'),
		),
		coupledDry: makeUFSample(coupledDryDesc, COUPLED_SHADING, rgbUEvent('coupled-dielectric-diffuse')),
		coupledSpectral: makeUFSample(
			u4CoupledSpectralDesc,
			COUPLED_SHADING,
			spectralUEvent('coupled-dielectric-diffuse'),
		),
		coupledWetPorous: makeUFSample(
			u4WetPorousDesc,
			wetPorousShading,
			rgbUEvent('coupled-dielectric-diffuse'),
		),
		coupledWetNonporous: makeUFSample(
			u4WetNonporousDesc,
			wetNonporousShading,
			rgbUEvent('coupled-dielectric-diffuse'),
		),
		charlie: makeUFSample(charlieDesc, CHARLIE_SHADING, rgbUEvent('charlie-sheen-layered')),
		charlieSpectral: makeUFSample(
			u4CharlieSpectralDesc,
			CHARLIE_SHADING,
			spectralUEvent('charlie-sheen-layered'),
		),
		dispersive: replayedEyeSample,
	};
	const u4Shadings: Record<keyof typeof u4Samples, SurfaceShading> = {
		lambert: lambertUDesc.shading,
		lambertSpectral: u4LambertSpectralDesc.shading,
		coupledDry: coupledDryDesc.shading,
		coupledSpectral: u4CoupledSpectralDesc.shading,
		coupledWetPorous: wetPorousShading,
		coupledWetNonporous: wetNonporousShading,
		charlie: charlieDesc.shading,
		charlieSpectral: u4CharlieSpectralDesc.shading,
		dispersive: LAMBERT_SHADING,
	};
	const shadingSummary = (shading: SurfaceShading) => ({
		rho: [shading.rho[0], shading.rho[1], shading.rho[2]],
		roughness: shading.roughness,
		metalness: shading.metalness,
		clearcoat: shading.clearcoat ?? 0,
		clearcoatRoughness: shading.clearcoatRoughness ?? 0,
		anisotropy: shading.anisotropy ?? 0,
		sheen: shading.sheen ? [shading.sheen[0], shading.sheen[1], shading.sheen[2]] : [0, 0, 0],
		sheenRoughness: shading.sheenRoughness ?? 1,
		wetFilm: shading.wetFilm
			? {
					coverage: shading.wetFilm.coverage,
					porous: shading.wetFilm.porous,
					filmRoughness: shading.wetFilm.filmRoughness,
					filmEta: shading.wetFilm.filmEta,
				}
			: null,
	});
	const u4 = Object.fromEntries(
		Object.entries(u4Samples).map(([name, sample]) => {
			const composition = composeCausticSample({
				ordinary: [0.2, 0.18, 0.15],
				eye: sample,
				d1: 'available',
				spectralFirst: true,
			});
			const linear = composition.channels.combined;
			const display = spectralFirstDisplayOutput(linear);
			const shown = display.displayRgb ?? [Math.max(0, linear[0]), Math.max(0, linear[1]), Math.max(0, linear[2])];
			return [
				name,
				{
					eyeQualified: sample.qualified,
					eyeLabels: sample.labels,
					material: shadingSummary(u4Shadings[name as keyof typeof u4Samples]),
					terms: {
						ordinary: composition.channels.ordinary,
						retainedQ: composition.channels.retainedQ,
						explicitU: composition.channels.explicitU,
						combined: composition.channels.combined,
					},
					additiveOk: composition.additive.ok,
					maxAdditiveError: composition.additive.maxError,
					linear: display.linearChannels,
					graded: shown,
					gradedSrgb8: reproduceSrgb8(
						[shown[0], shown[1], shown[2]],
						CALIBRATED_RESPONSE,
					),
					displayProjectionStatus: display.projection.status,
					displayLabels: display.labels,
					qualified: composition.qualified,
					coverageLabels: composition.coverage.labels,
				},
			];
		}),
	);
	const u4Report = {
		fixture:
			'real V1 floor eye samples per material family (RGB and crossed 450/520/620 nm spectral fields) + real V1 dispersive slab eye sample (deterministic ordinary control term [0.2, 0.18, 0.15])',
		samples: u4,
		note: 'Per-term attribution (ordinary/retainedQ/explicitU/combined) stays separate from grading; crossed spectral fields cover Lambert, coupled dielectric diffuse and Charlie; the ordinary term is a fixed control contribution, descriptor shading parameters are carried for the U4 CPU-raytraced panel shading, and linear vs graded sRGB8 values are matched by software-rendered contact-sheet evidence in docs/qa/g4-stage-4c.',
	};

	// ------------------------------------------------------------- U1 factorial
	const angExactDesc = makeDesc({
		id: 'u1-charlie-exact',
		family: 'charlie-sheen-layered',
		spectral: RGB_MODEL,
	});
	const angLowRankDesc = makeDesc({
		id: 'u1-charlie-lowrank',
		family: 'charlie-sheen-layered',
		spectral: RGB_MODEL,
		angularBasis: { kind: 'low-rank-joint', rank: 24, key: 'u1-lowrank-24' },
		compression: GATE_COMPRESSION,
	});
	const angBinsDesc = makeDesc({
		id: 'u1-charlie-bins',
		family: 'charlie-sheen-layered',
		spectral: RGB_MODEL,
		angularBasis: {
			kind: 'directional-bins',
			frameGeneration: FRAME.frameGeneration,
			azimuthBins: 40,
			polarBins: 20,
			key: 'u1-bins-40x20',
		},
		compression: GATE_COMPRESSION,
	});
	const representativeEvents = rgbEvents();
	const u1ExactRgb = evaluateExactResponse(angExactDesc, representativeEvents, VIEWS[0]!).rgb;
	const u1LowRankApprox = (() => {
		const rep = createLowRankRepresentation(angLowRankDesc, representativeEvents, { rank: 24 });
		const rgb = evaluateBoundedRepresentation(angLowRankDesc, rep, VIEWS[0]!).rgb;
		const bytes = estimateRepresentationBytes(rep).totalBytes;
		const kernelCalls = representationKernelCallsPerQuery(rep);
		return { rgb, error: relativeError(rgb, u1ExactRgb), bytes, kernelCalls, kind: rep.kind };
	})();
	const u1BinsApprox = (() => {
		const rep = createDirectionalBinRepresentation(angBinsDesc, representativeEvents, {
			azimuthBins: 40,
			polarBins: 20,
		});
		const rgb = evaluateBoundedRepresentation(angBinsDesc, rep, VIEWS[0]!).rgb;
		const bytes = estimateRepresentationBytes(rep).totalBytes;
		const kernelCalls = representationKernelCallsPerQuery(rep);
		return { rgb, error: relativeError(rgb, u1ExactRgb), bytes, kernelCalls, kind: rep.kind };
	})();
	const spectralEventsU1 = lineEvents([520], 100);
	const u1SpectralReference = evaluateExactResponse(
		makeDesc({ id: 'u1-spectral-exact', family: 'lambert-uncoupled', spectral: SPECTRAL_MODEL }),
		spectralEventsU1,
		VIEWS[0]!,
	).rgb;
	const u1ProjectedIncident = spectralEventsU1
		.filter((event): event is Extract<ResponseIncidentEvent, { kind: 'spectral' }> => event.kind === 'spectral')
		.reduce<[number, number, number]>(
			(acc, event) => {
				const w = projection(event.wavelengthNm);
				acc[0] += event.measure * w[0];
				acc[1] += event.measure * w[1];
				acc[2] += event.measure * w[2];
				return acc;
			},
			[0, 0, 0],
		);
	const u1RgbCollapsedDesc = makeDesc({ id: 'u1-rgb-collapsed', family: 'lambert-uncoupled', spectral: RGB_MODEL });
	const u1ProjectedPositive: Rgb = [
		Math.max(0, u1ProjectedIncident[0]),
		Math.max(0, u1ProjectedIncident[1]),
		Math.max(0, u1ProjectedIncident[2]),
	];
	const u1ProjectedNegative: Rgb = [
		Math.max(0, -u1ProjectedIncident[0]),
		Math.max(0, -u1ProjectedIncident[1]),
		Math.max(0, -u1ProjectedIncident[2]),
	];
	const u1PostProjectionPositive = evaluateExactResponse(
		u1RgbCollapsedDesc,
		[
			{
				kind: 'rgb',
				direction: spectralEventsU1[0]!.direction,
				linearRgb: u1ProjectedPositive,
				power: 1,
			},
		],
		VIEWS[0]!,
	).rgb;
	const u1PostProjectionNegative = evaluateExactResponse(
		u1RgbCollapsedDesc,
		[
			{
				kind: 'rgb',
				direction: spectralEventsU1[0]!.direction,
				linearRgb: u1ProjectedNegative,
				power: 1,
			},
		],
		VIEWS[0]!,
	).rgb;
	const u1PostProjection: Rgb = [
		u1PostProjectionPositive[0] - u1PostProjectionNegative[0],
		u1PostProjectionPositive[1] - u1PostProjectionNegative[1],
		u1PostProjectionPositive[2] - u1PostProjectionNegative[2],
	];
	const u1Display = projectDisplayNonNegative({ dual: u1SpectralReference }, 'rec709-display');
	const u1SuffixBoundaryError = eyeComparison.relativeError;
	const u1Gains = [
		{ name: '1x', vector: [1, 1, 1] as Rgb, spectralFactor: 1 },
		{ name: '2x', vector: [2, 2, 2] as Rgb, spectralFactor: 2 },
		{ name: 'spectral-gain', vector: [0.92, 1, 1.08] as Rgb, spectralFactor: 1 },
	];
	// Real V1 dispersive-slab common-node outputs: one final dual projection vs
	// the RGB-boundary control that projects twice.
	const u1SuffixArms = [
		{
			name: 'physical-dispersive-replay',
			qualified: replayedEyeSample.qualified,
			rgb: eyeJoin.rgb,
			dualProjectionCount: eyeJoin.dualProjectionCount,
			error: 0,
		},
		{
			name: 'rgb-boundary-control',
			qualified: boundaryEyeSample.qualified,
			rgb: eyeBoundary.rgb,
			dualProjectionCount: eyeBoundary.dualProjectionCount,
			error: u1SuffixBoundaryError,
		},
	];
	const u1SpectralArms = [
		{
			name: 'spectral-first',
			rgb: u1SpectralReference,
			work: spectralEventsU1.length,
			qualified: true,
		},
		{
			name: 'rgb-collapsed',
			rgb: u1PostProjection,
			work: 1,
			qualified: true,
		},
		{
			name: 'bounded-display-projection',
			rgb: u1Display.status === 'feasible' ? u1Display.projectedRgb : null,
			work: spectralEventsU1.length + 1,
			qualified: u1Display.status === 'feasible',
		},
	] as const;
	const u1ReferenceOrdinary: Rgb = [
		u4Report.samples.lambert.terms.ordinary[0],
		u4Report.samples.lambert.terms.ordinary[1],
		u4Report.samples.lambert.terms.ordinary[2],
	];
	const u1ReferenceActive: Rgb = [
		u1ExactRgb[0] + u1SpectralReference[0] + eyeJoin.rgb[0],
		u1ExactRgb[1] + u1SpectralReference[1] + eyeJoin.rgb[1],
		u1ExactRgb[2] + u1SpectralReference[2] + eyeJoin.rgb[2],
	];
	const u1ReferenceCombinedFor = (gainVector: Rgb): Rgb => [
		u1ReferenceOrdinary[0] + gainVector[0] * u1ReferenceActive[0],
		u1ReferenceOrdinary[1] + gainVector[1] * u1ReferenceActive[1],
		u1ReferenceOrdinary[2] + gainVector[2] * u1ReferenceActive[2],
	];
	const u1ReferenceCombined = u1ReferenceCombinedFor([1, 1, 1]);
	const u1CovarianceFull = covariance.coupledCovariance;
	const u1ChannelCovariance = ([0, 1, 2] as const).map((channelA) =>
		([0, 1, 2] as const).map((channelB) => {
			let sum = 0;
			for (let a = 0; a < laneCount; a += 1)
				for (let b = 0; b < laneCount; b += 1)
					sum +=
						gainMatrix[channelA]![a]! *
						u1CovarianceFull[a]![b]! *
						gainMatrix[channelB]![b]!;
			return sum;
		}),
	);
	const u1Cells: Record<string, unknown>[] = [];
	for (const angularArm of [
		{ name: 'exact', rgb: u1ExactRgb, error: 0, bytes: 0, kernelCalls: representativeEvents.length },
		{
			name: 'lowrank-24',
			rgb: u1LowRankApprox.rgb,
			error: u1LowRankApprox.error,
			bytes: u1LowRankApprox.bytes,
			kernelCalls: u1LowRankApprox.kernelCalls,
		},
		{
			name: 'bins-40x20',
			rgb: u1BinsApprox.rgb,
			error: u1BinsApprox.error,
			bytes: u1BinsApprox.bytes,
			kernelCalls: u1BinsApprox.kernelCalls,
		},
	]) {
		for (const spectralArm of u1SpectralArms) {
			const spectralRgb = spectralArm.rgb;
			const spectralError = spectralRgb === null ? null : relativeError(spectralRgb, u1SpectralReference);
			for (const suffixArm of u1SuffixArms) {
				for (const gain of u1Gains) {
					const retainedQ: Rgb = [
						angularArm.rgb[0] * gain.vector[0],
						angularArm.rgb[1] * gain.vector[1],
						angularArm.rgb[2] * gain.vector[2],
					];
					const explicitU: Rgb = [
						suffixArm.rgb[0] * gain.vector[0],
						suffixArm.rgb[1] * gain.vector[1],
						suffixArm.rgb[2] * gain.vector[2],
					];
					const spectralTerm: Rgb | null = spectralRgb
						? [
								spectralRgb[0] * gain.vector[0],
								spectralRgb[1] * gain.vector[1],
								spectralRgb[2] * gain.vector[2],
							]
						: null;
					const combined: Rgb | null = spectralTerm
						? [
								u1ReferenceOrdinary[0] + retainedQ[0] + spectralTerm[0] + explicitU[0],
								u1ReferenceOrdinary[1] + retainedQ[1] + spectralTerm[1] + explicitU[1],
								u1ReferenceOrdinary[2] + retainedQ[2] + spectralTerm[2] + explicitU[2],
							]
						: null;
					const referenceCombinedForGain = u1ReferenceCombinedFor(gain.vector);
					const physicalError = combined === null ? null : relativeError(combined, referenceCombinedForGain);
					const activeCell: Rgb = [
						retainedQ[0] + spectralTerm![0] + explicitU[0],
						retainedQ[1] + spectralTerm![1] + explicitU[1],
						retainedQ[2] + spectralTerm![2] + explicitU[2],
					];
					const channelGain: Rgb = [
						gain.vector[0] * (Math.abs(u1ReferenceActive[0]) > 1e-12 ? activeCell[0] / u1ReferenceActive[0] : 1),
						gain.vector[1] * (Math.abs(u1ReferenceActive[1]) > 1e-12 ? activeCell[1] / u1ReferenceActive[1] : 1),
						gain.vector[2] * (Math.abs(u1ReferenceActive[2]) > 1e-12 ? activeCell[2] / u1ReferenceActive[2] : 1),
					];
					const covarianceMatrix =
						combined === null
							? null
							: ([0, 1, 2] as const).map((channelA) =>
									([0, 1, 2] as const).map(
										(channelB) =>
											channelGain[channelA]! *
											u1ChannelCovariance[channelA]![channelB]! *
											channelGain[channelB]!,
									),
								);
					const covarianceVector = covarianceMatrix
						? ([0, 1, 2] as const).map((channel) => covarianceMatrix[channel]![channel]!)
						: null;
					const covarianceTotal = covarianceVector
						? covarianceVector[0]! + covarianceVector[1]! + covarianceVector[2]!
						: null;
					const gainError = relativeError(gain.vector, [1, 1, 1]);
					u1Cells.push({
						angular: angularArm.name,
						spectral: spectralArm.name,
						suffix: suffixArm.name,
						gain: gain.name,
						physicalError: physicalError !== null && Number.isFinite(physicalError) ? physicalError : null,
						failClosed:
							physicalError === null ||
							!Number.isFinite(physicalError) ||
							(!spectralArm.qualified) ||
							(!suffixArm.qualified && suffixArm.name !== 'rgb-boundary-control'),
						cost: {
							bytes: angularArm.bytes,
							evalWork: angularArm.kernelCalls + spectralArm.work + suffixArm.dualProjectionCount,
							angularKernelCalls: angularArm.kernelCalls,
							spectralEvaluations: spectralArm.work,
							dualProjectionCount: suffixArm.dualProjectionCount,
						},
						covariance: {
							matrix: covarianceMatrix,
							vector: covarianceVector,
							total: covarianceTotal,
							channelGain,
							basis: 'coupled-bundle lane covariance G Sigma G^T restricted to RGB channels then per-channel cell gain D C D',
						},
						attribution: {
							ordinary: u1ReferenceOrdinary,
							retainedQ,
							explicitU,
							spectral: spectralTerm,
							combined,
							angularError: angularArm.error,
							spectralError,
							suffixError: suffixArm.error,
							gainError,
						},
					});
				}
			}
		}
	}
	const u1ReferenceCovarianceCell = u1Cells.find(
		(cell) =>
			cell.angular === 'exact' &&
			cell.spectral === 'spectral-first' &&
			cell.suffix === 'physical-dispersive-replay' &&
			cell.gain === '1x',
	);
	const u1ReferenceCovarianceVector = (
		u1ReferenceCovarianceCell?.covariance as { vector?: number[] | null } | undefined
	)?.vector;
	const covarianceH2Parity =
		coupledGainVariance && u1ReferenceCovarianceVector
			? Math.max(
					...coupledGainVariance.map((value, channel) =>
						Math.abs(value - u1ReferenceCovarianceVector[channel]!),
					),
				)
			: null;
	const u1 = {
		fixture:
			'Charlie sheen RGB field events (angular arms) + narrowband signed 520 nm Lambert spectral field (spectral arms) + real V1 dispersive slab common-node eye suffix replay vs RGB-boundary control (suffix arms) + Stage 4b coupled prism covariance (gain arms); each cell composes its four factor arms on matched fixtures',
		factors: {
			angular: ['exact', 'lowrank-24', 'bins-40x20'],
			spectral: ['spectral-first', 'rgb-collapsed', 'bounded-display-projection'],
			suffix: ['physical-dispersive-replay', 'rgb-boundary-control'],
			gain: ['1x', '2x', 'spectral-gain'],
		},
		cellCount: u1Cells.length,
		cells: u1Cells,
		angularCosts: {
			lowrank24: { bytes: u1LowRankApprox.bytes, kernelCalls: u1LowRankApprox.kernelCalls },
			bins40x20: { bytes: u1BinsApprox.bytes, kernelCalls: u1BinsApprox.kernelCalls },
		},
		reference: {
			exactRgb: u1ExactRgb,
			spectralFirstRgb: u1SpectralReference,
			suffixEyeJoinRgb: eyeJoin.rgb,
			suffixBoundaryRgb: eyeBoundary.rgb,
			combined: u1ReferenceCombined,
			displayProjectionStatus: u1Display.status,
			covarianceH2Parity,
		},
		note: 'Every one of the 54 angular x spectral x suffix x gain cells is evaluated on the matched real fixtures and compared with its gain-transformed independent exact reference; covariance applies G Sigma G^T then per-channel cell gain D C D; no winner chosen (U1 remains an owner decision).',
	};

	// ------------------------------------------------------------- E9 incumbent regression
	const prodOptionsKeys = Object.keys(PRODUCTION_DIFFUSE_OPTIONS).sort();
	const engineRequest = () => {
		const room = new Mesh(new BoxGeometry(2, 1.5, 2), lambert(0.5));
		room.position.set(1, 0.75, 1);
		const panel = new Mesh(new BoxGeometry(0.5, 0.5, 0.5), lambert(0.7));
		panel.position.set(1, 0.5, 1);
		return { room, panel };
	};
	const d1WorldRoots = engineRequest();
	const d1World = opticalWorld([d1WorldRoots.room, d1WorldRoots.panel]);
	await d1World.install();
	const d1Sources = {
		sky: uniformSky(1),
		lights: [{ kind: 'point' as const, key: 'p', position: [1, 1.2, 1] as [number, number, number], intensity: [25, 25, 25] as [number, number, number] }],
		key: 'stage-4c-d1',
	} as unknown as DiffuseSources;
	const d1Options = {
		...PRODUCTION_DIFFUSE_OPTIONS,
		patch: 0.5,
		rays: 16,
		maxRays: 16,
		tolerance: 1e-4,
		maxSweeps: 64,
		solver: 'cg' as const,
	};
	const runOrdinaryD1 = async (options: Record<string, unknown>) => {
		const engine = new DiffuseEngine(options as never);
		const result = await engine.update(d1World.scene, {
			reflectance: d1World.reflectance(),
			sources: d1Sources,
			receivers: [{ position: [1, 0.5, 1], normal: [0, 1, 0] }],
			changes: d1World.take(),
			gatherRays: 64,
		});
		if (result === 'cancelled') throw new Error('D1 cancelled');
		return result;
	};
	const d1A = await runOrdinaryD1(d1Options);
	const d1B = await runOrdinaryD1(d1Options);
	const d1Off = await runOrdinaryD1({ ...d1Options, assemblies: 'off' });
	const d1Delta = (a: typeof d1A, b: typeof d1A) => {
		let max = 0;
		for (let i = 0; i < Math.max(a.patches.b.length, b.patches.b.length); i += 1)
			max = Math.max(max, Math.abs((a.patches.b[i] ?? 0) - (b.patches.b[i] ?? 0)));
		for (let i = 0; i < Math.max(a.patches.h0.length, b.patches.h0.length); i += 1)
			max = Math.max(max, Math.abs((a.patches.h0[i] ?? 0) - (b.patches.h0[i] ?? 0)));
		for (let i = 0; i < Math.max(a.patches.rho.length, b.patches.rho.length); i += 1)
			max = Math.max(max, Math.abs((a.patches.rho[i] ?? 0) - (b.patches.rho[i] ?? 0)));
		return max;
	};
	const d1Ordinary = {
		productionOptionsKeys: prodOptionsKeys,
		productionOptionsHasAssemblies: 'assemblies' in PRODUCTION_DIFFUSE_OPTIONS,
		quality: d1A.quality,
		status: d1A.status,
		patchCount: d1A.patches.keys.length,
		repeatDelta: d1Delta(d1A, d1B),
		assembliesOffDelta: d1Delta(d1A, d1Off),
		causticAbsent: d1A.caustic === undefined && d1Off.caustic === undefined,
	};

	const witnessForG3 = await loadStage3cWitness();
	const cabinet = await buildCabinetWorld(witnessForG3, cabinetState());
	const trace = witnessPublication(witnessForG3).trace;
	const g3Host = createTraceHost(cabinet.scene, cabinetClosureSource(cabinet.shading));
	const g3Sources = {
		fog: [],
		skyIrradiance: [0, 0, 0],
		sky: uniformSky(2),
		lights: [],
		key: 'sky',
	} as unknown as DiffuseSources;
	const g3View = traceViewOf(cabinetCamera('primary'), 'stage-4c-g3', 36, 27);
	const epoch = STAGE3C_EPOCH;
	const runG3 = async (job: TraceJob) => {
		const outcome = await g3Host.run(1, epoch, job, () => {});
		if (outcome.status !== 'pass') throw new Error(`G3 pass failed: ${outcome.status}`);
		return outcome as Extract<TraceOutcome, { status: 'pass' }>;
	};
	const g3Absent = await runG3({ view: g3View, sources: g3Sources, shading: cabinet.shading, passes: [2] });
	const g3AbsentRepeat = await runG3({
		view: g3View,
		sources: g3Sources,
		shading: cabinet.shading,
		passes: [2],
	});
	const g3OffTrace = {
		...trace,
		qualified: false,
		labels: [...trace.labels, 'g3-only-fallback', 'no-g4'],
		readback: {
			...trace.readback,
			qualified: false,
			causticStatus: 'off' as const,
			withholdReason: null,
			caustic: { ...trace.readback.caustic, patches: null },
		},
	};
	const g3Off = await runG3({
		view: g3View,
		sources: g3Sources,
		shading: cabinet.shading,
		passes: [2],
		caustic: g3OffTrace,
	});
	const g3Delta = (a: typeof g3Absent, b: typeof g3Absent) => {
		let max = 0;
		for (let i = 0; i < a.pass.radiance.length; i += 1)
			max = Math.max(max, Math.abs(a.pass.radiance[i]! - b.pass.radiance[i]!));
		return max;
	};
	const e9 = {
		fixture: 'real V1 sealed room + Stage 3c Cabinet witness',
		d1: d1Ordinary,
		g3: {
			ownedPixels: g3Absent.pass.owned,
			repeatDelta: g3Delta(g3Absent, g3AbsentRepeat),
			causticOffDelta: g3Delta(g3Absent, g3Off),
			causticAbsent: g3Absent.pass.g4 === undefined,
			causticOffG4Present: g3Off.pass.g4 !== undefined,
			labels: [...g3Off.pass.labels].sort(),
		},
		bitIdentical:
			d1Ordinary.repeatDelta === 0 &&
			d1Ordinary.assembliesOffDelta === 0 &&
			d1Ordinary.causticAbsent &&
			g3Delta(g3Absent, g3AbsentRepeat) === 0 &&
			g3Delta(g3Absent, g3Off) === 0 &&
			g3Absent.pass.g4 === undefined,
		note: 'Ordinary D1 RGB with PRODUCTION_DIFFUSE_OPTIONS and assemblies off, and ordinary G3 with caustic absent/off, are bit-identical with zero delta on real fixtures.',
	};

	// ------------------------------------------------------------- guards
	const guards: GuardEntry[] = [
		guard('wet-partial-coverage', 'partial-wet-coverage-requires-bridge', () =>
			makeDesc({
				id: 'guard-wet-partial',
				family: 'coupled-dielectric-diffuse',
				shading: { ...COUPLED_SHADING, wetFilm: createWetFilmShading({ porous: true, coverage: 0.5 }) },
			}),
		),
		guard('wet-invalid-porosity', 'invalid-porous-flag', () =>
			makeDesc({
				id: 'guard-wet-porous',
				family: 'coupled-dielectric-diffuse',
				shading: {
					...COUPLED_SHADING,
					wetFilm: { ...createWetFilmShading({ porous: true }), porous: 'yes' as unknown as boolean },
				},
			}),
		),
		guard('wet-invalid-model', 'unsupported-wet-film-model', () =>
			makeDesc({
				id: 'guard-wet-model',
				family: 'coupled-dielectric-diffuse',
				shading: {
					...COUPLED_SHADING,
					wetFilm: { ...createWetFilmShading({ porous: true }), filmEta: 1.4 },
				},
			}),
		),
		guard('wet-wrong-family', 'wet-film-requires-coupled-family', () =>
			makeDesc({
				id: 'guard-wet-family',
				family: 'lambert-uncoupled',
				shading: { ...LAMBERT_SHADING, wetFilm: createWetFilmShading({ porous: true }) },
			}),
		),
		guard('wet-with-dry-coat', 'wet-film-dry-layers-unsupported', () =>
			makeDesc({
				id: 'guard-wet-coat',
				family: 'coupled-dielectric-diffuse',
				shading: {
					...COUPLED_SHADING,
					wetFilm: createWetFilmShading({ porous: true }),
				},
			}),
		),
		guard('wet-porous-with-anisotropy', 'wet-film-dry-layers-unsupported', () =>
			makeDesc({
				id: 'guard-wet-aniso',
				family: 'coupled-dielectric-diffuse',
				shading: withWetFilm(
					{ ...COUPLED_SHADING, clearcoat: 0, clearcoatRoughness: 0, anisotropy: 0.4 },
					{ porous: true },
				),
			}),
		),
		guard('field-representation-mismatch', 'field-representation-mismatch', () =>
			createFieldMatchedRepresentation(wrongFamilyDesc, charlieRgbEvents),
		),
		guard('field-family-mismatch', 'field-family-mismatch', () =>
			createFieldMatchedRepresentation(charlieRgbDesc, charlieRgbEvents, { fieldFamily: 'spectral-line' }),
		),
		guard('representation-error-bound-exceeded', 'representation-error-bound-exceeded', () =>
			validateFieldMatchedRepresentation(
				tightGateDesc,
				tightMatched.representation,
				charlieRgbEvents,
				VIEWS,
			),
		),
		guard('charlie-non-separable', 'non-separable-response', () =>
			accumulateSeparableMoments(charlieDesc, rgbEvents()),
		),
		flagGuard('dry-descriptor-never-wet', 'dry-descriptor-not-wet', () => admitDry.admitted === false && admitDry.dryDescriptor),
		flagGuard('dry-surface-no-wet-film', 'no-wetFilm-key', () => !('wetFilm' in surfaceBase)),
		flagGuard('dispersive-boundary-fail-closed', 'spectral-eye-suffix-rgb-boundary', () =>
			!boundaryEyeSample.qualified &&
			boundaryEyeSample.labels.includes('spectral-eye-suffix-rgb-boundary') &&
			boundaryEyeSample.labels.includes('dispersive-eye-suffix-replay-required'),
		),
		flagGuard('dispersive-invalid-replay-fallback', 'dispersive-eye-suffix-replay-invalid', () =>
			invalidReplaySample.labels.includes('dispersive-eye-suffix-replay-invalid') &&
			!invalidReplaySample.qualified,
		),
		flagGuard('dispersive-replay-qualified', 'dispersive-eye-suffix-replayed', () =>
			replayedEyeSample.qualified &&
			replayedEyeSample.labels.includes('dispersive-eye-suffix-replayed') &&
			replayedEyeSample.labels.includes('single-dual-projection') &&
			replayedEyeSample.labels.includes('wavelength-continuous-suffix') &&
			!replayedEyeSample.labels.includes('spectral-eye-suffix-rgb-boundary'),
		),
		flagGuard('dispersive-escaping-no-replay-labels', 'no-replay-labels-without-contribution', () =>
			escapingReplaySample.contributions.length === 0 &&
			!escapingReplaySample.labels.includes('dispersive-eye-suffix-replayed') &&
			!escapingReplaySample.labels.includes('single-dual-projection') &&
			!escapingReplaySample.labels.includes('wavelength-continuous-suffix'),
		),
		flagGuard(
			'dispersive-stratified-quadrature-parity',
			'stratified-quadrature-parity-matches-join',
			() =>
				replayStratifiedAllQualified &&
				replayStratifiedZeroContributions === 0 &&
				replayStratifiedErrorToJoin < 1e-12 &&
				replayStratifiedErrorToBoundary > 0.05 &&
				maxAbsDiff(replayStratifiedMean, eyeBoundary.rgb) > 1e-6,
		),
		flagGuard('dispersive-mc-replay-converges', 'mc-replay-converges-to-join', () =>
			replayMcAllQualified &&
			replayMcZeroContributions === 0 &&
			replayMcErrorToJoin < 0.1 &&
			replayMcErrorToJoin < 3 * replayMcRelativeStandardError &&
			replayMcErrorToBoundary > 0.05 &&
			maxAbsDiff(replayMcMean, eyeBoundary.rgb) > 1e-6 &&
			Number.isFinite(replayMcZScore) &&
			Math.abs(replayMcZScore) <= 4 &&
			Number.isFinite(replayMcRelativeStandardError) &&
			replayMcRelativeStandardError > 0,
		),
		flagGuard('dispersive-zero-receiver-no-replay-energy', 'zero-radiance-scores-zero-without-replay-labels', () => {
			const contribution = zeroRadianceReplaySample.contributions[0];
			const labels = [
				...zeroRadianceReplaySample.labels,
				...(contribution?.tag.labels ?? []),
			];
			const hasReplayLabels = labels.some(
				(label) =>
					label === 'dispersive-eye-suffix-replayed' ||
					label === 'single-dual-projection' ||
					label === 'wavelength-continuous-suffix',
			);
			return (
				zeroRadianceReplaySample.radiance.every((value) => value === 0) &&
				contribution !== undefined &&
				contribution.tag.rgb.every((value) => value === 0) &&
				!hasReplayLabels &&
				zeroRadianceReplaySample.labels.includes('sampled-zero')
			);
		}),
		flagGuard('dispersive-replay-no-duplication', 'replay-consumed-once-fail-closed-on-reuse', () =>
			multiContributionReplaySample.contributions.length === 2 &&
			!multiContributionReplaySample.qualified &&
			multiContributionReplaySample.labels.includes('dispersive-eye-suffix-replay-reuse') &&
			maxAbsDiff(multiContributionReplaySample.radiance, replayedEyeSample.radiance) <= 1e-12 &&
			maxAbsDiff(multiContributionReplaySample.radiance, [
				replayedEyeSample.radiance[0] * 2,
				replayedEyeSample.radiance[1] * 2,
				replayedEyeSample.radiance[2] * 2,
			]) > 1e-6,
		),
		flagGuard('e14-prism-sweep-monotonic', 'prism-sweep-monotonic', () => prismSweepMonotonic),
		flagGuard('signed-linear-not-clamped', 'signed-negative-lobe-preserved', () =>
			spectralFirstComposition.coverage.labels.includes('signed-negative-lobe-preserved') &&
			spectralFirstComposition.channels.combined.some((value) => value < 0),
		),
		flagGuard('signed-runtime-roundtrip', 'signed-publication-runtime-roundtrip', () =>
			signedRoundTrip.spectralFirstPublicationOk &&
			signedRoundTrip.spectralFirstQueryOk &&
			signedRoundTrip.spectralFirstSignedLobePreserved &&
			signedRoundTrip.nonSpectralFirstRejectedFailClosed,
		),
		flagGuard('display-projection-labeled', 'display-projection-e2', () =>
			spectralFirstComposition.coverage.labels.includes('display-projection-e2') &&
			(spectralFirstComposition.display?.projection.status !== 'feasible' ||
				Math.abs(spectralFirstComposition.display?.projection.yPreservedResidual ?? 1) <= 1e-12),
		),
		flagGuard('covariance-gain-parity', 'gain-parity-within-1e-12', () =>
			transformed.ok && transformed.parityWithinTolerance,
		),
		flagGuard('h2-gain-variance-transformed-diagonal', 'gain-variance-matches-GΣGt', () =>
			transformed.ok &&
			gainVarianceDiagonalParity !== null &&
			gainVarianceDiagonalParity <= 1e-12 &&
			[0, 1, 2].every((channel) => transformed.fullMatrix[channel]![channel]! > 0),
		),
		flagGuard('coupled-variance-exceeds-naive', 'naive-underestimates-coupled', () =>
			covariance.coupledBundleVariance > covariance.naiveDiagonalVariance &&
			covariance.naiveUnderestimateFraction > 0,
		),
		flagGuard('e14-convergence-decreasing', 'quadrature-error-decreasing', () =>
			quadratureConvergence[0]!.relativeError > quadratureConvergence[1]!.relativeError &&
			quadratureConvergence[1]!.relativeError > quadratureConvergence[2]!.relativeError,
		),
		flagGuard('e14-prism-order-preserved', 'prism-order-preserved', () =>
			jointHueOrderInversions === 0 &&
			boundaryHueOrderInversions > 1000 &&
			eyeComparison.relativeError > 0.05 &&
			eyeJoin.dualProjectionCount === 1 &&
			eyeBoundary.dualProjectionCount === 2,
		),
		flagGuard('e9-g3-owned-pixels', 'owned-pixels-nonzero', () => e9.g3.ownedPixels > 0),
		flagGuard('e9-bit-identical', 'zero-delta', () => e9.bitIdentical === true && e9.g3.ownedPixels > 0),
		flagGuard('f8-rgb-lowrank', 'low-rank-joint', () => rgbMatched.representation.kind === 'low-rank-joint' && rgbQualification.passed),
		flagGuard('f8-mono-bins', 'directional-bins', () => monoMatched.representation.kind === 'directional-bins' && monoQualification.passed),
		flagGuard('u3-terminal-fallback', 'terminal-depth-cap', () =>
			terminalSample.fallback.terminal && !terminalSample.qualified && terminalSample.labels.includes('terminal-depth-cap'),
		),
		flagGuard('u1-cell-count', '54', () => u1Cells.length === 54),
		flagGuard('u1-cells-evaluated', 'matched-fixture-cells-evaluated', () => {
			const keys = new Set(
				u1Cells.map(
					(cell) =>
						`${String(cell.angular)}|${String(cell.spectral)}|${String(cell.suffix)}|${String(cell.gain)}`,
				),
			);
			const referenceCells = u1Gains.map((gain) =>
				u1Cells.find(
					(cell) =>
						cell.angular === 'exact' &&
						cell.spectral === 'spectral-first' &&
						cell.suffix === 'physical-dispersive-replay' &&
						cell.gain === gain.name,
				),
			);
			const referenceErrors = referenceCells.map((cell) => cell?.physicalError as number | null | undefined);
			return (
				keys.size === 54 &&
				u1Cells.every(
					(cell) =>
						cell.failClosed === false &&
						typeof cell.physicalError === 'number' &&
						Number.isFinite(cell.physicalError) &&
						(cell.covariance as { total: number | null }).total !== null,
				) &&
				referenceErrors.every((error) => typeof error === 'number' && error < 1e-12)
			);
		}),
		flagGuard('u1-covariance-matches-h2-gain', 'cell-covariance-matches-coupled-GΣGt', () => {
			const reference = u1Cells.find(
				(cell) =>
					cell.angular === 'exact' &&
					cell.spectral === 'spectral-first' &&
					cell.suffix === 'physical-dispersive-replay' &&
					cell.gain === '1x',
			);
			const vector = (reference?.covariance as { vector: number[] | null } | undefined)?.vector;
			return (
				vector !== null &&
				vector !== undefined &&
				coupledGainVariance !== null &&
				vector.every((value, channel) => Math.abs(value - coupledGainVariance[channel]!) <= 1e-12)
			);
		}),
	];

	const obligations: Record<string, string> = {
		E9: `Ordinary D1 RGB with PRODUCTION_DIFFUSE_OPTIONS and assemblies off: repeat delta ${d1Ordinary.repeatDelta}, assemblies-off delta ${d1Ordinary.assembliesOffDelta}, caustic absent ${d1Ordinary.causticAbsent}, patches ${d1Ordinary.patchCount}; ordinary G3 Cabinet passes owned pixels ${e9.g3.ownedPixels}, repeat delta ${e9.g3.repeatDelta}, caustic-off delta ${e9.g3.causticOffDelta} (0 delta, bit-identical).`,
		E11: `Real Stage 3a V1 witness: neutral Q-only RHS ${rhsNeutral.ok ? 'qualified' : 'withheld'} with local Q query ${localQ.ok ? 'measured' : 'withheld'}; area-weighted local Q exitance vs RHS maxAbsDiff neutral ${localNeutralVsRhs.maxAbsDiff?.toExponential(2) ?? 'n/a'} and coloured ${localColouredVsRhs.maxAbsDiff?.toExponential(2) ?? 'n/a'} (material rho ${witnessRho.map((v) => v.toFixed(3)).join('/')}, coloured ${coloredRho.join('/')}); incident metamers have power gap ${metamerPowerGap.toExponential(2)} and incident RGB gap ${metamerIncidentRgbGap.toExponential(2)} but reflected local gap ${metamerLocalGap.toExponential(2)} = spectral-first gap ${metamerPropagatedGap.toExponential(2)} (local-vs-propagated ${metamerLocalVsPropagatedA.toExponential(2)}/${metamerLocalVsPropagatedB.toExponential(2)}), post-projection RGB gap ${metamerPostProjectionGap.toExponential(2)}; narrowband signed response [${narrowbandResponse.rgb.map((v) => v.toExponential(2)).join(', ')}] rejected fail-closed by propagated RHS (${rhsSigned.ok ? 'accepted' : (rhsSigned.reason ?? 'withheld')}).`,
		E12: `Signed narrowband linear composition preserved negative lobes (${spectralFirstComposition.coverage.labels.includes('signed-negative-lobe-preserved')}); clamped control lost ${maxAbsDiff(spectralFirstComposition.channels.combined, clampedCombined).toExponential(2)} light; E2 display projection status ${spectralFirstComposition.display?.projection.status ?? 'n/a'} with Rec.709 Y residual ${spectralDisplayOutput.projection.status === 'feasible' ? spectralDisplayOutput.projection.yPreservedResidual.toExponential(2) : 'withheld'}; spectral-first vs post-projection RGB gap ${relativeError(spectralRgb, postProjectionRgb).toFixed(4)}; publication spectralFirst=${publicationCheck.spectralFlag} versionChanged=${publicationCheck.versionChanged}; signed runtime round-trip query=${signedRoundTrip.spectralFirstQueryOk} signed lobe=${signedRoundTrip.spectralFirstSignedLobePreserved}; non-spectral-first eager publication ok=${signedRoundTrip.nonSpectralFirstPublicationOk} reason=${signedRoundTrip.nonSpectralFirstPublicationReason ?? 'n/a'}; direct provider allowSignedResponse=false reason=${signedRoundTrip.nonSpectralFirstDirectQueryReason ?? 'n/a'}; rejected fail-closed=${signedRoundTrip.nonSpectralFirstRejectedFailClosed}.`,
		E14: `Real V1 cauchy slab eye path: absent replay failed closed (${boundaryEyeSample.labels.includes('dispersive-eye-suffix-replay-required')}), invalid replay label ${invalidReplaySample.labels.includes('dispersive-eye-suffix-replay-invalid')}, valid replay qualified=${replayedEyeSample.qualified} with labels ${replayedEyeSample.labels.filter((l) => l.includes('dispersive') || l.includes('single-dual') || l.includes('wavelength-continuous')).join(', ')}; replay stratified quadrature parity ${replayStratifiedSamples} draws (${quadrature64.nodes.length} strata, deterministic fixture) error-to-join ${replayStratifiedErrorToJoin.toExponential(2)} vs boundary ${replayStratifiedErrorToBoundary.toExponential(2)}; unstratified MC ${replayMcSamples} draws error-to-join ${replayMcErrorToJoin.toExponential(2)}, per-channel SE ${replayMcStandardError.map((v) => v.toExponential(2)).join('/')}, z-score ${replayMcZScore.toFixed(2)} vs boundary error ${replayMcErrorToBoundary.toExponential(2)}; zero-radiance receiver radiance [${zeroRadianceReplaySample.radiance.join(', ')}] replay labels=${zeroRadianceReplaySample.labels.some((l) => l === 'dispersive-eye-suffix-replayed' || l === 'single-dual-projection' || l === 'wavelength-continuous-suffix')}; multi-contribution replay radiance [${multiContributionReplaySample.radiance.map((v) => v.toFixed(4)).join(', ')}] reuse fail-closed=${!multiContributionReplaySample.qualified}; escaping ray replay labels=${escapingReplaySample.labels.some((l) => l === 'dispersive-eye-suffix-replayed' || l === 'single-dual-projection')}; common-node join 1 dual projection; convergence ${quadratureConvergence.map((e) => e.relativeError.toExponential(2)).join(' -> ')} (32/64/128); boundary relative error ${eyeComparison.relativeError.toFixed(4)}; prism sweep monotonic ${prismSweepMonotonic}; joint hue-order inversions ${jointHueOrderInversions} vs RGB-boundary ${boundaryHueOrderInversions}/${prismOrder.circularOrderPairs}.`,
		F3: `Wet-film admission on real V1/C2 coupled shading: dry admitted=${admitDry.admitted}, porous=${admitPorous.admitted}, nonporous=${admitNonporous.admitted}; dry surface has no wetFilm key; wet kernel-vs-exact errors porous ${wetFilm.wetExact.porousKernelVsExact.toExponential(2)} / nonporous ${wetFilm.wetExact.nonporousKernelVsExact.toExponential(2)}; spectral wet moments gap ${wetFilm.wetSpectral.porousMomentVsExact.toExponential(2)}/${wetFilm.wetSpectral.nonporousMomentVsExact.toExponential(2)}; porous-vs-dry gap ${wetFilm.wetExact.porousVsDryRelativeGap.toFixed(4)}.`,
		F4: `State-gated eye suffix/terminal controls on real V1 fixtures: explicit U mode ${explicitUOnlySample.mode} qualified=${explicitUOnlySample.qualified}; gated hybrid ${gatedHybridSample.mode} qualified=${gatedHybridSample.qualified}; dispersive replay qualified=${replayedEyeSample.qualified} vs boundary fail-closed ${boundaryEyeSample.qualified}; terminal cap labels ${terminalSample.labels.filter((l) => l.startsWith('terminal') || l === 'roulette-tail').join(', ')} omittedMassBound ${terminalSample.termination.omittedMassBound.toExponential(2)}.`,
		F8: `Field-family representation policy: RGB '${rgbMatched.policy.kind}' passed=${rgbQualification.passed} normalizedRms ${rgbQualification.metrics.normalizedRms.toExponential(2)}; monochromatic '${monoMatched.policy.kind}' passed=${monoQualification.passed} normalizedRms ${monoQualification.metrics.normalizedRms.toExponential(2)}; wrong basis/family and tight-gate error bounds fail closed.`,
		F13: `U adoption: Lambert moment relight vs exact ${maxAbsDiff(lambertRelit.rgb, lambertRelitReference.rgb).toExponential(2)} + gain; coupled coated normal/grazing ratio ${(Math.max(...coupledNormal) / Math.max(...coupledGrazing)).toFixed(2)}, frame-rotation delta ${coupledFrameRotation.maxDelta.toExponential(2)}, wet/dry porous ${relativeError(coupledWetResponse.porous, coupledWetResponse.dry).toFixed(3)} / nonporous ${relativeError(coupledWetResponse.nonporous, coupledWetResponse.dry).toFixed(3)}; Charlie opposite-azimuth gap ${charlieOpposite.relativeGap.toFixed(3)} and non-separable fail-closed (${tryCode(() => accumulateSeparableMoments(charlieDesc, rgbEvents()))}).`,
		H2: `Coupled bundle (6 lanes, 2048 replicas): coupled variance ${covariance.coupledBundleVariance.toExponential(3)} vs naive diagonal ${covariance.naiveDiagonalVariance.toExponential(3)} (underestimate ${(100 * covariance.naiveUnderestimateFraction).toFixed(1)}%), max off-diagonal correlation ${covariance.maxOffDiagonalCorrelation.toFixed(3)}; exact gain transform G Σ Gᵀ parity error ${transformed.ok ? transformed.maxParityError.toExponential(2) : 'failed'} (≤1e-12: ${transformed.ok ? transformed.parityWithinTolerance : false}); coupled gain variance [${coupledGainVariance?.map((v) => v.toExponential(3)).join(', ') ?? 'n/a'}] matches transformed diagonal within ${gainVarianceDiagonalParity?.toExponential(2) ?? 'n/a'} vs naive [${naiveGainVariance?.map((v) => v.toExponential(3)).join(', ') ?? 'n/a'}].`,
		U1: `U1 factorial: ${u1Cells.length} matched-fixture cells across angular(exact/lowrank-24/bins-40x20) x spectral(spectral-first/rgb-collapsed/bounded-display-projection) x suffix(replay/boundary-control) x gain(1x/2x/spectral-gain); exact x spectral-first x physical replay physical errors ${u1Gains.map((gain) => `${gain.name}=${(u1Cells.find((cell) => cell.angular === 'exact' && cell.spectral === 'spectral-first' && cell.suffix === 'physical-dispersive-replay' && cell.gain === gain.name)?.physicalError as number).toExponential(2)}`).join('/')} vs gain-transformed exact reference; costs lowrank24 ${u1LowRankApprox.bytes}B/${u1LowRankApprox.kernelCalls} calls vs bins40x20 ${u1BinsApprox.bytes}B/${u1BinsApprox.kernelCalls} calls; coupled covariance uses G Sigma G^T RGB channels then per-channel cell gain D C D; attribution recorded per cell.`,
		U3: `U3 fallback: explicit U ${explicitUOnlySample.labels.includes('explicit-u-fallback') || explicitUOnlySample.labels.includes('explicit-u-only')}, gated hybrid Q scored ${gatedHybridSample.stats.scoredQ}, dispersive replay qualified=${replayedEyeSample.qualified} vs RGB-boundary fail-closed=${!boundaryEyeSample.qualified}, terminal fallback=${terminalSample.fallback.terminal} omitted mass bound ${terminalSample.termination.omittedMassBound.toExponential(2)}.`,
		U4: `U4 owner-visible: deterministic linear vs graded sRGB8 recorded for ${Object.keys(u4).join(', ')} with per-term ordinary/retainedQ/explicitU/combined attribution; no screenshot or production UI claim.`,
	};

	return {
		stage: 'g4-stage-4c',
		e9,
		e11,
		e12,
		e14,
		wetFilm,
		f8,
		f13,
		h2,
		u1,
		u3,
		u4: u4Report,
		guards,
		obligations,
		limitations: [
			'Stage 4c stays pure integration and qualification: production D1 RGB remains the single production solver, no worker/options auto-activation, Grand Hall acceptance, UI chrome or saved schema is added.',
			'U1 records measured evidence on matched real fixtures plus software-rendered contact-sheet evidence (CPU-raytraced 2D optical frames through real G3/G4 evaluators) in docs/qa/g4-stage-4c but leaves the visible colour policy decision (U1) to the owner; implementation is complete and owner acceptance is pending, with no numerical winner chosen by the harness.',
			'Dispersive eye-suffix replay is opt-in and requires valid common-node quadrature/spectral receiver data; its V1 slab fixture uses deterministic spectral field/suffix functions as receiver data.',
			'Signed spectral narrowband responseByCell is rejected fail-closed by the Stage 3a Q-only RHS (nonnegative physical irradiance); the owner-visible signed path is demonstrated through local Q/U + composition + labeled E2 display projection and through spectralFirst publication runtime round-trip with signed responseByCell (non-spectralFirst remains fail-closed).',
			'U4 owner-visible controls are deterministic numeric linear/graded sRGB8 values paired with CPU-raytraced 2D optical contact-sheet panels in docs/qa/g4-stage-4c; the 8 BSDF spheres evaluate exact G4 kernels and wetFilmCraftBsdf on identical [0, 0, 0] sphere geometry, and the dispersive sphere traces Cauchy Snell refraction/Fresnel across 400–700 nm (while its matched numeric row comes from the harness spectral-eye-suffix replay), all with one shared exposure EV, E2 display projection and spatial-v1 shoulder/sRGB grading — no WebGL, GPU rendering or inspection-prop tinting. These are deterministic CPU qualification renders, not hardware-GPU/WebGPU qualification or Grand Hall acceptance images.',
			'Wet-film admission covers the C2 coupled dielectric diffuse family at full coverage only; partial coverage remains on the Stage 4b bridge and dry coat/sheen/anisotropy combinations fail closed.',
			'Charlie non-separable fail-closed and lowrank-24 vs bins-40x20 selection are qualified on the RGB/monochromatic fixtures; narrowband spectral-first Charlie remains bounded-field evidence rather than a production default.',
		],
		downstreamHandoff: [
			'Stage 5c (U2): adaptive sampling x reconstruction x propagation wiring and full mode matrix stay out of Stage 4c; use the U1 factorial cells and H2 covariance/gain transform evidence as inputs.',
			'Stage 6a/6b: production worker/options auto-activation, Grand Hall acceptance, owner-visible UI chrome and saved schema changes remain downstream; present the U4 numeric linear/graded controls and docs/qa/g4-stage-4c contact sheets as owner-visible reference pending owner acceptance.',
		],
	};
}
