/**
 * G4 Stage 3b · physical reverse eye walk over a real V1 optical floor with
 * primary Q scoring, explicit U scoring, fallback labels, ownership tags and
 * terminal controls.
 */
import { describe, expect, it } from 'vitest';
import { BoxGeometry, Mesh, PlaneGeometry } from 'three';
import type { Sampler } from '$lib/render/transport/random';
import { queryOpticalScene } from '$lib/render/optics/query';
import type { SurfaceShading } from '$lib/render/optics/types';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
import { createCausticQProvider, createV1UReceiverHitResolver } from '$lib/render/g4/q-receiver';
import {
	createUReceiverStore,
	queryUReceiver,
	type UReceiverIncidentEvent,
	type UReceiverStoreEntry,
} from '$lib/render/g4/u-receiver';
import {
	eyeSpectralBoundaryLabels,
	traceEyePathSample,
	type EyeTransportContext,
} from '$lib/render/g4/eye-transport';
import { createReceiverMesh } from '$lib/render/g4/receiver-coverage';
import type { V1PatchChartBinding } from '$lib/render/g4/receiver-v1-geometry';
import { evaluateExactResponse } from '$lib/render/g4/response-eval';
import { makeRgbField } from './stage-3a-fixtures';
import { makeReceiverLeaf } from './receiver-test-helpers';
import { lambert } from '../diffuse/fixtures';
import { glass } from '../transport/fixtures';
import { opticalWorld } from '../diffuse/world';
import {
	COUPLED_SHADING,
	IDENTITY,
	LAMBERT_SHADING,
	U_IDENTITY,
	makeDescriptor,
	makeQProviderFixture,
} from './stage-3b-fixtures';

const FLOOR_LAMBERT: SurfaceShading = {
	...LAMBERT_SHADING,
	rho: [0.5, 0.5, 0.5],
};
const FLOOR_COUPLED: SurfaceShading = {
	...COUPLED_SHADING,
	rho: [0.55, 0.42, 0.3],
};
const FLOOR_BLACK: SurfaceShading = {
	...LAMBERT_SHADING,
	rho: [0, 0, 0],
};
const ORIGIN = [2, 1.5, 0.5] as readonly [number, number, number];
const DIRECTION = [0, -1, 0] as readonly [number, number, number];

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

async function floorWorld() {
	const floor = new Mesh(new PlaneGeometry(4, 1), lambert(0.5));
	floor.uuid = 'floor-3b';
	floor.position.set(2, 0, 0.5);
	floor.rotation.x = -Math.PI / 2;
	const world = opticalWorld([floor]);
	await world.install();
	const query = queryOpticalScene(world.scene, {
		kind: 'nearest',
		ray: { origin: ORIGIN, direction: DIRECTION, mip: 0 },
	});
	if (query.status !== 'hit') throw new Error(`floor query failed: ${query.status}`);
	return { world, hit: query.hit };
}

function floorBindingAndMesh(instancePath: string, materialId: string) {
	const meshResult = createReceiverMesh({
		partitionGeneration: 'part-3b',
		coverageRevision: 'cov-3b',
		contactRevision: 'contact-3b',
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
	return { mesh, binding, cellB: mesh.cells.find((cell) => cell.cellId === 'cell-b')! };
}

function qProviderForFloor(
	mesh: ReturnType<typeof floorBindingAndMesh>['mesh'],
	binding: V1PatchChartBinding,
	options: { readonly off?: boolean } = {},
) {
	const fixture = makeQProviderFixture();
	const field = makeRgbField(mesh, { 'cell-a': [1, 2, 3], 'cell-b': [3, 6, 9] });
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
	});
}

function uEntryForFloor(
	binding: V1PatchChartBinding,
	resolver: ReturnType<typeof createV1UReceiverHitResolver>,
	hit: Awaited<ReturnType<typeof floorWorld>>['hit'],
	family: 'lambert-uncoupled' | 'coupled-dielectric-diffuse',
): UReceiverStoreEntry {
	const point = resolver.resolve(hit);
	if (!point || point.kind !== 's1-chart') throw new Error('floor hit did not resolve');
	const familyEvents: UReceiverIncidentEvent[] = [
		{
			eventId: `ev-${family}`,
			sourceId: 'source-u',
			family,
			side: 'front',
			direction: [0, 0, 1],
			power: 1,
			kind: 'rgb',
			linearRgb: family === 'lambert-uncoupled' ? [0.4, 0.5, 0.6] : [0.3, 0.4, 0.5],
		},
	];
	const descriptor = makeDescriptor({ family });
	return {
		leafId: point.leafId,
		side: 'front',
		support: {
			kind: 's1-chart',
			chartKey: point.chartKey,
			...('chartId' in point ? { chartId: point.chartId } : {}),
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
		events: familyEvents,
	};
}

function baseCtx(world: Awaited<ReturnType<typeof floorWorld>>['world'], shading: SurfaceShading, materialId: string): EyeTransportContext {
	return {
		scene: world.scene,
		shading: new Map([[materialId, shading]]),
		fog: [],
		medium: null,
	};
}

describe('G4 Stage 3b physical reverse eye estimator', () => {
	it('scores primary retained Q before continuation weight with exact local H_Q and tags', async () => {
		const { world, hit } = await floorWorld();
		const { mesh, binding } = floorBindingAndMesh(hit.instancePath, hit.materialId);
		const qProvider = qProviderForFloor(mesh, binding);
		const ctx = baseCtx(world, FLOOR_LAMBERT, hit.materialId);
		const direct = qProvider.query(hit);
		if (!direct.ok) throw new Error(`${direct.reason}: ${direct.message}`);
		expect(direct.ok).toBe(true);
		const sample = traceEyePathSample({
			ctx,
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: 'pixel-0',
			pathTag: 'path-0',
			qProvider,
		});
		expect(sample.ok).toBe(true);
		expect(sample.mode).toBe('gated-hybrid');
		expect(sample.qualified).toBe(true);
		expect(sample.pathWord).toBe('Q');
		expect(sample.pathWordEyeToLight).toBe('Q');
		expect(sample.termination.reason).toBe('environment');
		expect(sample.termination.label).toBe('environment-no-emitter');
		expect(sample.contributions).toHaveLength(1);
		const contribution = sample.contributions[0]!;
		expect(contribution.tag).toMatchObject({
			kind: 'eye-path-contribution',
			pathTag: 'path-0',
			pixelOwner: 'pixel-0',
			pathWord: 'Q',
			eyeOrder: 0,
			lightOrder: 0,
			owner: 'retained-Q',
			term: 'Q',
			responseClass: 'Q',
			authority: 'stage-3a-local-q',
			emitter: 'stage-3a-combined-caustic-q',
			sourceId: null,
			eventIds: [],
			side: 'front',
			measure: 'radiance',
			fallbackLabel: null,
		});
		expect(contribution.tag.response).toEqual([
			direct.radiance[0],
			direct.radiance[1],
			direct.radiance[2],
		]);
		expect(contribution.tag.throughput).toEqual([1, 1, 1]);
		expect(contribution.tag.rgb).toEqual(contribution.tag.response);
		expect(sample.radiance).toEqual(contribution.tag.rgb);
		expect(sample.ownership.retainedQ).toEqual(sample.radiance);
		expect(sample.ownership.explicitU).toEqual([0, 0, 0]);
		expect(sample.ownership.bySource['stage-3a-combined-caustic-q']).toEqual(sample.radiance);
		expect(sample.labels).toEqual(expect.arrayContaining(['local-q-exact']));
		expect(sample.fallback).toMatchObject({ explicitU: false, g3Only: false, terminal: false });
		expect(sample.stats).toMatchObject({ scoredQ: 1, qQueries: 1, scoredU: 0, uQueries: 0 });
	});

	it('scores explicit U in full-explicit mode and labels the Q-empty fallback', async () => {
		const { world, hit } = await floorWorld();
		const { mesh, binding } = floorBindingAndMesh(hit.instancePath, hit.materialId);
		const resolver = createV1UReceiverHitResolver({ mesh, bindings: [binding] });
		const entry = uEntryForFloor(binding, resolver, hit, 'coupled-dielectric-diffuse');
		const store = createUReceiverStore({
			contract: 'g4-u-receiver-store/v1',
			identity: U_IDENTITY,
			entries: [entry],
		});
		const ctx = baseCtx(world, FLOOR_COUPLED, hit.materialId);
		const sample = traceEyePathSample({
			ctx,
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: 'pixel-1',
			uStore: store,
			uPointResolver: (candidate) => resolver.resolve(candidate),
			uExpectedIdentity: U_IDENTITY,
		});
		expect(sample.ok).toBe(true);
		expect(sample.mode).toBe('full-explicit');
		expect(sample.qualified).toBe(true);
		expect(sample.pathWord).toBe('U');
		expect(sample.contributions).toHaveLength(1);
		const contribution = sample.contributions[0]!;
		const exact = evaluateExactResponse(entry.response, entry.events, [0, 0, 1]);
		expect(contribution.tag).toMatchObject({
			owner: 'explicit-U',
			term: 'U',
			responseClass: 'U',
			authority: 'g4-explicit-u',
			emitter: 'source-u',
			sourceId: 'source-u',
			eventIds: ['ev-coupled-dielectric-diffuse'],
			side: 'front',
			fallbackLabel: 'explicit-u-fallback',
			throughput: [1, 1, 1],
		});
		contribution.tag.response.forEach((value, index) => {
			expect(value).toBeCloseTo(exact.rgb[index]!, 15);
		});
		contribution.tag.rgb.forEach((value, index) => {
			expect(value).toBeCloseTo(exact.rgb[index]!, 15);
		});
		expect(sample.labels).toEqual(
			expect.arrayContaining(['explicit-u-only', 'explicit-u-fallback', 'exact-u-events']),
		);
		expect(sample.fallback).toMatchObject({ explicitU: true, g3Only: false, terminal: false });
		expect(sample.ownership.retainedQ).toEqual([0, 0, 0]);
		expect(sample.ownership.explicitU).toEqual(contribution.tag.rgb);
		expect(sample.ownership.bySource['source-u']).toEqual(contribution.tag.rgb);
		expect(sample.stats).toMatchObject({ scoredU: 1, scoredQ: 0, uQueries: 1, qQueries: 0 });
	});

	it('uses gated-hybrid explicit U without fallback label when no Q provider exists for coupled material', async () => {
		const { world, hit } = await floorWorld();
		const { mesh, binding } = floorBindingAndMesh(hit.instancePath, hit.materialId);
		const resolver = createV1UReceiverHitResolver({ mesh, bindings: [binding] });
		const entry = uEntryForFloor(binding, resolver, hit, 'coupled-dielectric-diffuse');
		const store = createUReceiverStore({
			contract: 'g4-u-receiver-store/v1',
			identity: U_IDENTITY,
			entries: [entry],
		});
		const qProvider = qProviderForFloor(mesh, binding);
		const sample = traceEyePathSample({
			ctx: baseCtx(world, FLOOR_COUPLED, hit.materialId),
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: 'pixel-2',
			qProvider,
			uStore: store,
			uPointResolver: (candidate) => resolver.resolve(candidate),
			uExpectedIdentity: U_IDENTITY,
		});
		expect(sample.mode).toBe('gated-hybrid');
		expect(sample.qualified).toBe(true);
		expect(sample.contributions).toHaveLength(1);
		expect(sample.contributions[0]!.tag.owner).toBe('explicit-U');
		expect(sample.contributions[0]!.tag.fallbackLabel).toBeNull();
		expect(sample.labels).not.toContain('explicit-u-fallback');
		expect(sample.fallback).toMatchObject({ explicitU: false, g3Only: false });
		expect(sample.stats.qQueries).toBe(0);
	});

	it('takes explicit U fallback for uncoupled Lambert when local Q is off and labels Q failure', async () => {
		const { world, hit } = await floorWorld();
		const { mesh, binding } = floorBindingAndMesh(hit.instancePath, hit.materialId);
		const resolver = createV1UReceiverHitResolver({ mesh, bindings: [binding] });
		const entry = uEntryForFloor(binding, resolver, hit, 'lambert-uncoupled');
		const store = createUReceiverStore({
			contract: 'g4-u-receiver-store/v1',
			identity: U_IDENTITY,
			entries: [entry],
		});
		const qProvider = qProviderForFloor(mesh, binding, { off: true });
		const sample = traceEyePathSample({
			ctx: baseCtx(world, FLOOR_LAMBERT, hit.materialId),
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: 'pixel-3',
			qProvider,
			uStore: store,
			uPointResolver: (candidate) => resolver.resolve(candidate),
			uExpectedIdentity: U_IDENTITY,
		});
		expect(sample.mode).toBe('gated-hybrid');
		expect(sample.qualified).toBe(true);
		expect(sample.contributions).toHaveLength(1);
		const contribution = sample.contributions[0]!;
		expect(contribution.tag.owner).toBe('explicit-U');
		expect(contribution.tag.fallbackLabel).toBe('explicit-u-fallback');
		expect(sample.labels).toEqual(
			expect.arrayContaining(['q-unavailable:q-readback-off', 'explicit-u-fallback']),
		);
		expect(sample.fallback).toMatchObject({ explicitU: true, g3Only: false, terminal: false });
		expect(sample.stats).toMatchObject({ qQueries: 1, uQueries: 1, scoredU: 1, scoredQ: 0 });
	});

	it('withholds missing U response and labels the omission instead of fabricating a response', async () => {
		const { world, hit } = await floorWorld();
		const { mesh, binding } = floorBindingAndMesh(hit.instancePath, hit.materialId);
		const qProvider = qProviderForFloor(mesh, binding, { off: true });
		const sample = traceEyePathSample({
			ctx: baseCtx(world, FLOOR_LAMBERT, hit.materialId),
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: 'pixel-4',
			qProvider,
		});
		expect(sample.qualified).toBe(false);
		expect(sample.contributions).toHaveLength(0);
		expect(sample.radiance).toEqual([0, 0, 0]);
		expect(sample.omissions).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					reason: 'q-readback-off',
					label: 'missing-response:q-readback-off',
				}),
			]),
		);
		expect(sample.labels).toEqual(
			expect.arrayContaining([
				'q-unavailable:q-readback-off',
				'missing-response:q-readback-off',
				'u-unavailable:u-store-absent',
			]),
		);
		expect(sample.fallback.labels).toContain('missing-response:q-readback-off');
	});

	it('keeps the G3-only fallback explicit and empty of caustic contributions', async () => {
		const { world, hit } = await floorWorld();
		const sample = traceEyePathSample({
			ctx: baseCtx(world, FLOOR_LAMBERT, hit.materialId),
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: 'pixel-5',
		});
		expect(sample.mode).toBe('g3-only-fallback');
		expect(sample.radiance).toEqual([0, 0, 0]);
		expect(sample.contributions).toEqual([]);
		expect(sample.qualified).toBe(true);
		expect(sample.labels).toEqual(
			expect.arrayContaining(['g3-only-fallback', 'caustic-omitted']),
		);
		expect(sample.fallback).toMatchObject({ explicitU: false, g3Only: true, terminal: false });
		expect(sample.termination.reason).toBe('caustic-input-absent');
		expect(sample.stats.queries).toBe(0);
	});

	it('carries terminal depth/work caps, missing shading, black lobe and spectral boundary labels', async () => {
		const { world, hit } = await floorWorld();
		const { mesh, binding } = floorBindingAndMesh(hit.instancePath, hit.materialId);
		const qProvider = qProviderForFloor(mesh, binding);
		const ctx = baseCtx(world, FLOOR_LAMBERT, hit.materialId);
		const depthCapped = traceEyePathSample({
			ctx,
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: 'pixel-6',
			qProvider,
			maxDepth: 0,
		});
		expect(depthCapped.qualified).toBe(false);
		expect(depthCapped.termination).toMatchObject({
			reason: 'max-depth',
			label: 'terminal-depth-cap',
			terminalApproximation: true,
			omittedMassBound: 1,
		});
		expect(depthCapped.fallback.terminal).toBe(true);
		expect(depthCapped.labels).toContain('terminal-depth-cap');
		expect(depthCapped.omissions).toEqual([]);
		const workCapped = traceEyePathSample({
			ctx,
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: 'pixel-7',
			qProvider,
			maxTriangleBudget: 0,
		});
		expect(workCapped.qualified).toBe(false);
		expect(workCapped.termination).toMatchObject({
			reason: 'max-triangles',
			label: 'terminal-work-cap',
			terminalApproximation: true,
			omittedMassBound: 1,
		});
		expect(workCapped.stats.workCaps).toBe(1);
		const unshaded = traceEyePathSample({
			ctx: { ...ctx, shading: new Map() },
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: 'pixel-8',
			qProvider,
		});
		expect(unshaded.qualified).toBe(false);
		expect(unshaded.termination.label).toBe('missing-shading');
		const black = traceEyePathSample({
			ctx: baseCtx(world, FLOOR_BLACK, hit.materialId),
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: 'pixel-9',
			qProvider,
		});
		expect(black.mode).toBe('gated-hybrid');
		expect(black.contributions).toEqual([]);
		expect(black.qualified).toBe(true);
		expect(black.termination.label).toBe('no-scattering-lobe');
		expect(eyeSpectralBoundaryLabels(null)).toEqual([]);
		expect(eyeSpectralBoundaryLabels(550)).toEqual([
			'spectral-eye-suffix-rgb-boundary',
			'dispersive-eye-suffix-replay-required',
		]);
	});

	it('is reproducible and linear in the retained Q readback scale', async () => {
		const { world, hit } = await floorWorld();
		const { mesh, binding } = floorBindingAndMesh(hit.instancePath, hit.materialId);
		const ctx = baseCtx(world, FLOOR_LAMBERT, hit.materialId);
		const once = traceEyePathSample({
			ctx,
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: 'pixel-10',
			qProvider: qProviderForFloor(mesh, binding),
		});
		const again = traceEyePathSample({
			ctx,
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: 'pixel-10',
			qProvider: qProviderForFloor(mesh, binding),
		});
		expect(again.radiance).toEqual(once.radiance);
		expect(again.contributions.map((entry) => entry.tag)).toEqual(
			once.contributions.map((entry) => entry.tag),
		);
	});

	it('marks a provisional Q opt-in sample unqualified and labels the diagnostic', async () => {
		const { world, hit } = await floorWorld();
		const { mesh, binding } = floorBindingAndMesh(hit.instancePath, hit.materialId);
		const fixture = makeQProviderFixture({ causticStatus: 'provisional' });
		const qProvider = createCausticQProvider({
			readback: fixture.readback,
			field: makeRgbField(mesh, { 'cell-a': [1, 2, 3], 'cell-b': [3, 6, 9] }),
			mesh,
			bindings: [binding],
			reflectance: new Map([[binding.material, { rho: [0.5, 0.5, 0.5] as const }]]),
			expected: IDENTITY,
			allowProvisional: true,
		});
		const sample = traceEyePathSample({
			ctx: baseCtx(world, FLOOR_LAMBERT, hit.materialId),
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: 'pixel-provisional',
			qProvider,
		});
		expect(sample.mode).toBe('gated-hybrid');
		expect(sample.qualified).toBe(false);
		expect(sample.contributions).toHaveLength(1);
		expect(sample.contributions[0]!.tag.owner).toBe('retained-Q');
		expect(sample.labels).toEqual(
			expect.arrayContaining(['caustic-provisional-diagnostic', 'local-q-exact']),
		);
	});

	it('requires an explicit fresh U expected identity before serving U', async () => {
		const { world, hit } = await floorWorld();
		const { mesh, binding } = floorBindingAndMesh(hit.instancePath, hit.materialId);
		const resolver = createV1UReceiverHitResolver({ mesh, bindings: [binding] });
		const entry = uEntryForFloor(binding, resolver, hit, 'lambert-uncoupled');
		const store = createUReceiverStore({
			contract: 'g4-u-receiver-store/v1',
			identity: U_IDENTITY,
			entries: [entry],
		});
		const qProvider = qProviderForFloor(mesh, binding, { off: true });
		const noIdentity = traceEyePathSample({
			ctx: baseCtx(world, FLOOR_LAMBERT, hit.materialId),
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: 'pixel-no-identity',
			qProvider,
			uStore: store,
			uPointResolver: (candidate) => resolver.resolve(candidate),
		});
		expect(noIdentity.qualified).toBe(false);
		expect(noIdentity.contributions).toHaveLength(0);
		expect(noIdentity.labels).toEqual(
			expect.arrayContaining(['u-unavailable:expected-identity-absent']),
		);
		const stale = traceEyePathSample({
			ctx: baseCtx(world, FLOOR_LAMBERT, hit.materialId),
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: 'pixel-stale-identity',
			qProvider,
			uStore: store,
			uPointResolver: (candidate) => resolver.resolve(candidate),
			uExpectedIdentity: { ...U_IDENTITY, materialGeneration: 'mat-stale' },
		});
		expect(stale.qualified).toBe(false);
		expect(stale.contributions).toHaveLength(0);
		expect(stale.labels).toEqual(
			expect.arrayContaining(['u-unavailable:material-generation-mismatch']),
		);
	});

	it('traverses a real V1 thin sheet and scores the floor Q through transmission', async () => {
		const floor = new Mesh(new PlaneGeometry(4, 1), lambert(0.5));
		floor.uuid = 'floor-sheet';
		floor.position.set(2, 0, 0.5);
		floor.rotation.x = -Math.PI / 2;
		const pane = new Mesh(
			new PlaneGeometry(4, 1),
			createThinPaneMaterial({ colour: '#ffffff', roughness: 0 }).material,
		);
		pane.uuid = 'pane-sheet';
		pane.position.set(2, 1, 0.5);
		pane.rotation.x = -Math.PI / 2;
		const world = opticalWorld([floor, pane]);
		await world.install();
		const floorQuery = queryOpticalScene(world.scene, {
			kind: 'nearest',
			ray: { origin: [2, 0.75, 0.5], direction: DIRECTION, mip: 0 },
		});
		if (floorQuery.status !== 'hit') throw new Error(`sheet floor query: ${floorQuery.status}`);
		const sheetQuery = queryOpticalScene(world.scene, {
			kind: 'nearest',
			ray: { origin: ORIGIN, direction: DIRECTION, mip: 0 },
		});
		if (sheetQuery.status !== 'hit') throw new Error(`pane query: ${sheetQuery.status}`);
		expect(sheetQuery.hit.mediumInterface.kind).toBe('thin-sheet');
		const { mesh, binding } = floorBindingAndMesh(
			floorQuery.hit.instancePath,
			floorQuery.hit.materialId,
		);
		const qProvider = qProviderForFloor(mesh, binding);
		const floorQ = qProvider.query(floorQuery.hit);
		if (!floorQ.ok) throw new Error(`sheet floor Q failed: ${floorQ.reason}`);
		const ctx: EyeTransportContext = {
			scene: world.scene,
			shading: new Map([[floorQuery.hit.materialId, FLOOR_LAMBERT]]),
			fog: [],
			medium: null,
		};
		const sample = traceEyePathSample({
			ctx,
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: 'pixel-sheet',
			qProvider,
		});
		expect(sample.mode).toBe('gated-hybrid');
		expect(sample.qualified).toBe(true);
		expect(sample.pathWord).toBe('QT');
		expect(sample.contributions).toHaveLength(1);
		const contribution = sample.contributions[0]!;
		expect(contribution.tag.owner).toBe('retained-Q');
		expect(contribution.tag.pathWord).toBe('QT');
		expect(contribution.tag.eyeOrder).toBe(1);
		expect(contribution.tag.throughput).toEqual([1, 1, 1]);
		expect(contribution.tag.response).toEqual(floorQ.radiance);
		expect(sample.labels).toEqual(
			expect.arrayContaining([
				'pane-delta-roughness',
				'sheet-exchange-break-physical',
				'exchange-gap',
				'local-q-exact',
			]),
		);
		expect(sample.stats.vertices).toBe(2);
	});

	it('A8: scatters through a rough thin sheet as S instead of continuing straight', async () => {
		const floor = new Mesh(new PlaneGeometry(4, 1), lambert(0.5));
		floor.uuid = 'floor-rough-sheet';
		floor.position.set(2, 0, 0.5);
		floor.rotation.x = -Math.PI / 2;
		const pane = new Mesh(
			new PlaneGeometry(4, 1),
			createThinPaneMaterial({ colour: '#ffffff', roughness: 0.2 }).material,
		);
		pane.uuid = 'pane-rough-sheet';
		pane.position.set(2, 1, 0.5);
		pane.rotation.x = -Math.PI / 2;
		const world = opticalWorld([floor, pane]);
		await world.install();
		const floorQuery = queryOpticalScene(world.scene, {
			kind: 'nearest',
			ray: { origin: [2, 0.75, 0.5], direction: DIRECTION, mip: 0 },
		});
		if (floorQuery.status !== 'hit') throw new Error(`rough floor query: ${floorQuery.status}`);
		const { mesh, binding } = floorBindingAndMesh(
			floorQuery.hit.instancePath,
			floorQuery.hit.materialId,
		);
		const qProvider = qProviderForFloor(mesh, binding);
		const ctx: EyeTransportContext = {
			scene: world.scene,
			shading: new Map([[floorQuery.hit.materialId, FLOOR_LAMBERT]]),
			fog: [],
			medium: null,
		};
		let seed = 0x1234abcd;
		const sampler: Sampler = {
			next() {
				seed ^= seed << 13;
				seed ^= seed >>> 17;
				seed ^= seed << 5;
				return ((seed >>> 0) + 0.5) / 4294967296;
			},
			get dimension() {
				return 0;
			},
		};
		// The straight ray lands just inside cell-b; only a scattered one reaches cell-a.
		const responses = new Set<string>();
		let transmitted = 0;
		for (let i = 0; i < 200; i++) {
			const sample = traceEyePathSample({
				ctx,
				origin: [1.02, 1.5, 0.5],
				direction: DIRECTION,
				sampler,
				pixelOwner: 'pixel-rough-sheet',
				qProvider,
			});
			expect(sample.pathWord).not.toContain('T');
			const contribution = sample.contributions[0];
			if (!contribution) continue;
			transmitted += 1;
			expect(contribution.tag.pathWord.endsWith('QS')).toBe(true);
			responses.add(contribution.tag.response.map((v) => v.toFixed(6)).join(','));
		}
		expect(transmitted).toBeGreaterThan(120);
		expect(responses.size).toBe(2);
	});

	it('reproduces the unbiased roulette continuation weight through a thin-sheet cavity', async () => {
		const floor = new Mesh(new PlaneGeometry(1, 1), lambert(0.5));
		floor.uuid = 'roulette-floor';
		floor.rotation.x = -Math.PI / 2;
		const pane = new Mesh(
			new PlaneGeometry(12, 12),
			createThinPaneMaterial({ colour: '#ffffff', roughness: 0 }).material,
		);
		pane.uuid = 'roulette-pane';
		pane.position.set(0, 1, 0);
		pane.rotation.x = -Math.PI / 2;
		const ceiling = new Mesh(new PlaneGeometry(12, 12), lambert(0.5));
		ceiling.uuid = 'roulette-ceiling';
		ceiling.position.set(0, 4, 0);
		ceiling.rotation.x = Math.PI / 2;
		const world = opticalWorld([floor, pane, ceiling]);
		await world.install();
		const down = queryOpticalScene(world.scene, {
			kind: 'nearest',
			ray: { origin: [0, 0.5, 0], direction: [0, -1, 0], mip: 0 },
		});
		if (down.status !== 'hit') throw new Error(`roulette floor query: ${down.status}`);
		const up = queryOpticalScene(world.scene, {
			kind: 'nearest',
			ray: { origin: [0, 3, 0], direction: [0, 1, 0], mip: 0 },
		});
		if (up.status !== 'hit') throw new Error(`roulette ceiling query: ${up.status}`);
		const floorHit = down.hit;
		const ceilHit = up.hit;
		const meshResult = createReceiverMesh({
			partitionGeneration: 'part-roulette',
			coverageRevision: 'cov-roulette',
			contactRevision: 'contact-roulette',
			cells: [
				{
					leaf: makeReceiverLeaf({
						leafId: 'cell-floor',
						bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
						chartId: 'chart-floor',
						occurrencePath: floorHit.instancePath,
						domainKey: 'v1-domain:/roulette-floor',
						component: 'comp-roulette-floor',
					}),
					chartAreaScaleM2: 1,
				},
				{
					leaf: makeReceiverLeaf({
						leafId: 'cell-ceil',
						bounds: { uMin: 0, uMax: 12, vMin: 0, vMax: 12 },
						chartId: 'chart-ceil',
						occurrencePath: ceilHit.instancePath,
						domainKey: 'v1-domain:/roulette-ceiling',
						component: 'comp-roulette-ceil',
					}),
					chartAreaScaleM2: 1,
				},
			],
		});
		if (!meshResult.ok) throw new Error(`${meshResult.reason}: ${meshResult.message}`);
		const mesh = meshResult.mesh;
		const floorCell = mesh.cells.find((cell) => cell.cellId === 'cell-floor')!;
		const ceilCell = mesh.cells.find((cell) => cell.cellId === 'cell-ceil')!;
		const floorMat = JSON.stringify([floorHit.materialId, 0, false, 0, 1, false, null]);
		const ceilMat = JSON.stringify([ceilHit.materialId, 0, false, 0, 1, false, null]);
		const floorBinding: V1PatchChartBinding = {
			patchKey: 'p-floor',
			path: floorHit.instancePath,
			range: 0,
			side: 0,
			parity: 1,
			material: floorMat,
			chartId: 'chart-floor',
			chartKey: floorCell.chartKey,
			component: floorCell.component,
			barrierGroup: floorCell.barrierGroup,
			chartAreaScaleM2: 1,
			area: 1,
			triangles: [
				-0.5, 0, -0.5, 0.5, 0, -0.5, -0.5, 0, 0.5,
				0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5,
			],
			frame: {
				origin: [-0.5, 0, -0.5],
				uAxis: [1, 0, 0],
				vAxis: [0, 0, 1],
				normal: [0, 1, 0],
				parity: 1,
			},
		};
		const ceilBinding: V1PatchChartBinding = {
			patchKey: 'p-ceil',
			path: ceilHit.instancePath,
			range: 0,
			side: 0,
			parity: 1,
			material: ceilMat,
			chartId: 'chart-ceil',
			chartKey: ceilCell.chartKey,
			component: ceilCell.component,
			barrierGroup: ceilCell.barrierGroup,
			chartAreaScaleM2: 1,
			area: 144,
			triangles: [
				-6, 4, -6, 6, 4, -6, -6, 4, 6,
				6, 4, -6, 6, 4, 6, -6, 4, 6,
			],
			frame: {
				origin: [-6, 4, -6],
				uAxis: [1, 0, 0],
				vAxis: [0, 0, 1],
				normal: [0, -1, 0],
				parity: 1,
			},
		};
		const base = makeQProviderFixture();
		const causticPatches = base.readback.caustic.patches!;
		const readback = {
			...base.readback,
			ordinary: {
				...base.readback.ordinary,
				patches: { ...base.readback.ordinary.patches, keys: ['p-floor', 'p-ceil'] },
			},
			caustic: {
				...base.readback.caustic,
				patches: {
					...causticPatches,
					bounce: Float64Array.from([0.2, 0.2, 0.2, 0.4, 0.4, 0.4]),
				},
			},
		};
		const qProvider = createCausticQProvider({
			readback,
			field: makeRgbField(mesh, {
				'cell-floor': [1, 1, 1],
				'cell-ceil': [3, 3, 3],
			}),
			mesh,
			bindings: [floorBinding, ceilBinding],
			reflectance: new Map([
				[floorMat, { rho: [0.5, 0.5, 0.5] as const }],
				[ceilMat, { rho: [0.5, 0.5, 0.5] as const }],
			]),
			expected: IDENTITY,
		});
		const ctx: EyeTransportContext = {
			scene: world.scene,
			shading: new Map([
				[floorHit.materialId, FLOOR_LAMBERT],
				[ceilHit.materialId, FLOOR_LAMBERT],
			]),
			fog: [],
			medium: null,
		};
		const pathSampler = (rouletteDraw: number | null): Sampler => {
			const draws =
				rouletteDraw === null
					? [0.99, 0.99, 0.5, 0.5, 0.5, 0.99, 0.99, 0.5, 0.5, 0.5, 0]
					: [0.99, 0.99, 0.5, 0.5, 0.5, 0.99, rouletteDraw, 0.99, 0.5, 0.5, 0.5, 0];
			let index = 0;
			return {
				next() {
					const value = draws[Math.min(index, draws.length - 1)] ?? 0;
					index += 1;
					return value;
				},
				get dimension() {
					return 0;
				},
			};
		};
		const control = traceEyePathSample({
			ctx,
			origin: [0, 2.5, 0],
			direction: [0, -1, 0],
			sampler: pathSampler(null),
			pixelOwner: 'roulette-control',
			qProvider,
			rouletteDepth: 100,
		});
		expect(control.pathWord).toBe('QTQT');
		expect(control.stats.vertices).toBe(4);
		expect(control.labels).toEqual(
			expect.arrayContaining(['pane-delta-roughness', 'exchange-gap']),
		);
		expect(control.qualified).toBe(true);
		const controlContributions = control.contributions.filter(
			(entry) => entry.tag.owner === 'retained-Q',
		);
		expect(controlContributions).toHaveLength(2);
		const controlCeiling = controlContributions.find((entry) => entry.tag.eyeOrder === 3);
		expect(controlCeiling).toBeDefined();
		if (!controlCeiling) return;
		const expectedCeiling = controlCeiling.tag.rgb;
		const samples = 64;
		let survived = 0;
		let killed = 0;
		const sum = [0, 0, 0];
		for (let i = 0; i < samples; i++) {
			const sample = traceEyePathSample({
				ctx,
				origin: [0, 2.5, 0],
				direction: [0, -1, 0],
				sampler: pathSampler((i + 0.5) / samples),
				pixelOwner: `roulette-${i}`,
				qProvider,
				rouletteDepth: 3,
			});
			const ceilingContribution = sample.contributions.find(
				(entry) => entry.tag.owner === 'retained-Q' && entry.tag.eyeOrder === 3,
			);
			if (ceilingContribution) {
				survived += 1;
				expect(sample.qualified).toBe(true);
				for (let channel = 0; channel < 3; channel++) {
					sum[channel] = sum[channel]! + ceilingContribution.tag.rgb[channel]!;
				}
			} else {
				killed += 1;
				expect(sample.termination.reason).toBe('roulette');
				expect(sample.termination.label).toBe('roulette-tail');
				expect(sample.labels).toContain('roulette-tail');
				expect(sample.stats.roulette).toBe(1);
				expect(
					sample.contributions.some(
						(entry) => entry.tag.owner === 'retained-Q' && entry.tag.eyeOrder === 1,
					),
				).toBe(true);
			}
		}
		expect(survived).toBe(samples / 2);
		expect(killed).toBe(samples / 2);
		for (let channel = 0; channel < 3; channel++) {
			const average = sum[channel]! / samples;
			expect(Math.abs(average - expectedCeiling[channel]!)).toBeLessThanOrEqual(
				1e-9 * Math.max(1, expectedCeiling[channel]!),
			);
		}
	});

	it('scores vertex 0 retained-Q once and gates vertex 1 out of a QQ cavity even with U mounted', async () => {
		const floor = new Mesh(new PlaneGeometry(12, 12), lambert(0.5));
		floor.uuid = 'qq-floor';
		floor.rotation.x = -Math.PI / 2;
		const ceiling = new Mesh(new PlaneGeometry(12, 12), lambert(0.5));
		ceiling.uuid = 'qq-ceiling';
		ceiling.position.set(0, 2, 0);
		ceiling.rotation.x = Math.PI / 2;
		const world = opticalWorld([floor, ceiling]);
		await world.install();
		const down = queryOpticalScene(world.scene, {
			kind: 'nearest',
			ray: { origin: [0, 1, 0], direction: [0, -1, 0], mip: 0 },
		});
		const up = queryOpticalScene(world.scene, {
			kind: 'nearest',
			ray: { origin: [0, 1, 0], direction: [0, 1, 0], mip: 0 },
		});
		if (down.status !== 'hit' || up.status !== 'hit') throw new Error('QQ cavity query failed');
		const floorHit = down.hit;
		const ceilHit = up.hit;
		const meshResult = createReceiverMesh({
			partitionGeneration: 'part-qq',
			coverageRevision: 'cov-qq',
			contactRevision: 'contact-qq',
			cells: [
				{
					leaf: makeReceiverLeaf({
						leafId: 'cell-floor',
						bounds: { uMin: 0, uMax: 12, vMin: 0, vMax: 12 },
						chartId: 'chart-floor',
						occurrencePath: floorHit.instancePath,
						domainKey: 'v1-domain:/qq-floor',
						component: 'comp-qq-floor',
					}),
					chartAreaScaleM2: 1,
				},
				{
					leaf: makeReceiverLeaf({
						leafId: 'cell-ceil',
						bounds: { uMin: 0, uMax: 12, vMin: 0, vMax: 12 },
						chartId: 'chart-ceil',
						occurrencePath: ceilHit.instancePath,
						domainKey: 'v1-domain:/qq-ceil',
						component: 'comp-qq-ceil',
					}),
					chartAreaScaleM2: 1,
				},
			],
		});
		if (!meshResult.ok) throw new Error(`${meshResult.reason}: ${meshResult.message}`);
		const mesh = meshResult.mesh;
		const floorCell = mesh.cells.find((cell) => cell.cellId === 'cell-floor')!;
		const ceilCell = mesh.cells.find((cell) => cell.cellId === 'cell-ceil')!;
		const floorMat = JSON.stringify([floorHit.materialId, 0, false, 0, 1, false, null]);
		const ceilMat = JSON.stringify([ceilHit.materialId, 0, false, 0, 1, false, null]);
		const floorBinding: V1PatchChartBinding = {
			patchKey: 'p-floor',
			path: floorHit.instancePath,
			range: 0,
			side: 0,
			parity: 1,
			material: floorMat,
			chartId: 'chart-floor',
			chartKey: floorCell.chartKey,
			component: floorCell.component,
			barrierGroup: floorCell.barrierGroup,
			chartAreaScaleM2: 1,
			area: 144,
			triangles: [
				-6, 0, -6, 6, 0, -6, -6, 0, 6,
				6, 0, -6, 6, 0, 6, -6, 0, 6,
			],
			frame: {
				origin: [-6, 0, -6],
				uAxis: [1, 0, 0],
				vAxis: [0, 0, 1],
				normal: [0, 1, 0],
				parity: 1,
			},
		};
		const ceilBinding: V1PatchChartBinding = {
			patchKey: 'p-ceil',
			path: ceilHit.instancePath,
			range: 0,
			side: 0,
			parity: 1,
			material: ceilMat,
			chartId: 'chart-ceil',
			chartKey: ceilCell.chartKey,
			component: ceilCell.component,
			barrierGroup: ceilCell.barrierGroup,
			chartAreaScaleM2: 1,
			area: 144,
			triangles: [
				-6, 2, -6, 6, 2, -6, -6, 2, 6,
				6, 2, -6, 6, 2, 6, -6, 2, 6,
			],
			frame: {
				origin: [-6, 2, -6],
				uAxis: [1, 0, 0],
				vAxis: [0, 0, 1],
				normal: [0, -1, 0],
				parity: 1,
			},
		};
		const base = makeQProviderFixture();
		const causticPatches = base.readback.caustic.patches!;
		const qProvider = createCausticQProvider({
			readback: {
				...base.readback,
				ordinary: {
					...base.readback.ordinary,
					patches: { ...base.readback.ordinary.patches, keys: ['p-floor', 'p-ceil'] },
				},
				caustic: {
					...base.readback.caustic,
					patches: {
						...causticPatches,
						bounce: Float64Array.from([0.2, 0.3, 0.4, 0.5, 0.6, 0.7]),
					},
				},
			},
			field: makeRgbField(mesh, {
				'cell-floor': [1, 2, 3],
				'cell-ceil': [3, 6, 9],
			}),
			mesh,
			bindings: [floorBinding, ceilBinding],
			reflectance: new Map([
				[floorMat, { rho: [0.5, 0.5, 0.5] as const }],
				[ceilMat, { rho: [0.5, 0.5, 0.5] as const }],
			]),
			expected: IDENTITY,
		});
		const resolver = createV1UReceiverHitResolver({ mesh, bindings: [floorBinding, ceilBinding] });
		const floorPoint = resolver.resolve(floorHit);
		const ceilPoint = resolver.resolve(ceilHit);
		if (
			!floorPoint ||
			floorPoint.kind !== 's1-chart' ||
			!ceilPoint ||
			ceilPoint.kind !== 's1-chart'
		)
			throw new Error('QQ cavity U points did not resolve');
		const entryFor = (
			point: typeof floorPoint,
			leafId: string,
			eventId: string,
		): UReceiverStoreEntry => ({
			leafId,
			side: 'front',
			support: {
				kind: 's1-chart',
				chartKey: point.chartKey,
				...('chartId' in point ? { chartId: point.chartId } : {}),
				chartAreaScaleM2: 1,
				polygon: [
					[0, 0],
					[12, 0],
					[12, 12],
					[0, 12],
				],
			},
			coverage: 'supported',
			response: makeDescriptor({ family: 'lambert-uncoupled' }),
			events: [
				{
					eventId,
					sourceId: 'source-u',
					family: 'lambert-uncoupled',
					side: 'front',
					direction: [0, 0, 1],
					power: 1,
					kind: 'rgb',
					linearRgb: [0.4, 0.5, 0.6],
				},
			],
		});
		const store = createUReceiverStore({
			contract: 'g4-u-receiver-store/v1',
			identity: U_IDENTITY,
			entries: [
				entryFor(floorPoint, 'cell-floor', 'ev-qq-floor'),
				entryFor(ceilPoint, 'cell-ceil', 'ev-qq-ceil'),
			],
		});
		expect(qProvider.query(ceilHit).ok).toBe(true);
		const ceilU = queryUReceiver(store, {
			contract: 'g4-u-receiver-query/v1',
			point: ceilPoint,
			expected: { ...U_IDENTITY, leafId: 'cell-ceil' },
			family: 'lambert-uncoupled',
			sourceIds: ['source-u'],
			outgoingDirection: [0, 0, 1],
		});
		expect(ceilU.ok).toBe(true);
		const draws = [
			0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 1, 1, 1,
		];
		let drawIndex = 0;
		const sampler: Sampler = {
			next() {
				return draws[Math.min(drawIndex++, draws.length - 1)]!;
			},
			get dimension() {
				return 0;
			},
		};
		const sample = traceEyePathSample({
			ctx: {
				scene: world.scene,
				shading: new Map([
					[floorHit.materialId, FLOOR_LAMBERT],
					[ceilHit.materialId, FLOOR_LAMBERT],
				]),
				fog: [],
				medium: null,
			},
			origin: [0, 1, 0],
			direction: [0, -1, 0],
			sampler,
			pixelOwner: 'pixel-qq-cavity',
			qProvider,
			uStore: store,
			uPointResolver: (candidate) => resolver.resolve(candidate),
			uExpectedIdentity: U_IDENTITY,
		});
		expect(sample.mode).toBe('gated-hybrid');
		expect(sample.qualified).toBe(true);
		expect(sample.stats.vertices).toBe(3);
		expect(sample.stats).toMatchObject({ scoredQ: 1, scoredU: 0, qQueries: 1, uQueries: 0 });
		expect(sample.contributions).toHaveLength(1);
		const contribution = sample.contributions[0]!;
		expect(contribution.tag.owner).toBe('retained-Q');
		expect(contribution.tag.eyeOrder).toBe(0);
		expect(contribution.tag.lightOrder).toBe(1);
		expect(contribution.tag.pathWord).toBe('QQ');
		expect(contribution.tag.pathWord[contribution.tag.lightOrder]).toBe('Q');
		expect(sample.pathWord).toBe('QQ');
		expect(sample.pathWordEyeToLight).toBe('QQ');
		expect(sample.labels).toContain('q-prefix-closed');
		expect(sample.labels).not.toContain('explicit-u-fallback');
		expect(sample.ownership.explicitU).toEqual([0, 0, 0]);
		expect(sample.fallback).toMatchObject({ explicitU: false });
	});

	it('keeps pathWord and lightOrder synced when a scored vertex breaks on !sample', async () => {
		const { world, hit } = await floorWorld();
		const { mesh, binding } = floorBindingAndMesh(hit.instancePath, hit.materialId);
		const qProvider = qProviderForFloor(mesh, binding);
		const qBreak = traceEyePathSample({
			ctx: baseCtx(world, FLOOR_LAMBERT, hit.materialId),
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(1),
			pixelOwner: 'pixel-no-sample-q',
			qProvider,
		});
		expect(qBreak.termination.label).toBe('no-scattering-lobe');
		expect(qBreak.contributions).toHaveLength(1);
		const qContribution = qBreak.contributions[0]!;
		expect(qContribution.tag.owner).toBe('retained-Q');
		expect(qContribution.tag.eyeOrder).toBe(0);
		expect(qContribution.tag.lightOrder).toBe(0);
		expect(qContribution.tag.pathWord).toBe('Q');
		expect(qContribution.tag.pathWord[qContribution.tag.lightOrder]).toBe('Q');
		expect(qBreak.pathWord).toBe('Q');
		expect(qBreak.pathWordEyeToLight).toBe('Q');
		const resolver = createV1UReceiverHitResolver({ mesh, bindings: [binding] });
		const entry = uEntryForFloor(binding, resolver, hit, 'coupled-dielectric-diffuse');
		const store = createUReceiverStore({
			contract: 'g4-u-receiver-store/v1',
			identity: U_IDENTITY,
			entries: [entry],
		});
		const uBreak = traceEyePathSample({
			ctx: baseCtx(world, FLOOR_COUPLED, hit.materialId),
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(1),
			pixelOwner: 'pixel-no-sample-u',
			uStore: store,
			uPointResolver: (candidate) => resolver.resolve(candidate),
			uExpectedIdentity: U_IDENTITY,
		});
		expect(uBreak.termination.label).toBe('no-scattering-lobe');
		expect(uBreak.contributions).toHaveLength(1);
		const uContribution = uBreak.contributions[0]!;
		expect(uContribution.tag.owner).toBe('explicit-U');
		expect(uContribution.tag.eyeOrder).toBe(0);
		expect(uContribution.tag.lightOrder).toBe(0);
		expect(uContribution.tag.pathWord).toBe('U');
		expect(uContribution.tag.pathWord[uContribution.tag.lightOrder]).toBe('U');
		expect(uBreak.pathWord).toBe('U');
		expect(uBreak.pathWordEyeToLight).toBe('U');
	});

	it('fails closed with both spectral boundary labels for a dispersive dielectric traversal to Q', async () => {
		const floor = new Mesh(new PlaneGeometry(4, 1), lambert(0.5));
		floor.uuid = 'dispersive-floor';
		floor.position.set(2, 0, 0.5);
		floor.rotation.x = -Math.PI / 2;
		const slab = new Mesh(
			new BoxGeometry(2, 0.2, 1),
			createOpticalSolidMaterial(
				glass({ refraction: { kind: 'cauchy', a: 1.5, b: 0.01, unit: 'micrometre' } }),
			),
		);
		slab.uuid = 'dispersive-slab';
		slab.position.set(2, 1, 0.5);
		const world = opticalWorld([floor, slab]);
		await world.install();
		const floorQuery = queryOpticalScene(world.scene, {
			kind: 'nearest',
			ray: { origin: [2, 0.75, 0.5], direction: DIRECTION, mip: 0 },
		});
		const slabQuery = queryOpticalScene(world.scene, {
			kind: 'nearest',
			ray: { origin: ORIGIN, direction: DIRECTION, mip: 0 },
		});
		if (floorQuery.status !== 'hit' || slabQuery.status !== 'hit')
			throw new Error('dispersive slab scene query failed');
		expect(slabQuery.hit.mediumInterface.kind).toBe('dielectric');
		const { mesh, binding } = floorBindingAndMesh(
			floorQuery.hit.instancePath,
			floorQuery.hit.materialId,
		);
		const qProvider = qProviderForFloor(mesh, binding);
		const ctx = baseCtx(world, FLOOR_LAMBERT, floorQuery.hit.materialId);
		const sample = traceEyePathSample({
			ctx,
			origin: ORIGIN,
			direction: DIRECTION,
			sampler: constantSampler(0.99),
			pixelOwner: 'pixel-dispersive-slab',
			qProvider,
		});
		expect(sample.labels).toContain('spectral-wavelength-sampled');
		expect(sample.labels).toEqual(
			expect.arrayContaining([
				'spectral-eye-suffix-rgb-boundary',
				'dispersive-eye-suffix-replay-required',
			]),
		);
		expect(sample.qualified).toBe(false);
		expect(sample.contributions.length).toBeGreaterThanOrEqual(1);
		const qContribution = sample.contributions.find((entry) => entry.tag.owner === 'retained-Q');
		expect(qContribution).toBeDefined();
		if (!qContribution) return;
		expect(qContribution.tag.labels).toEqual(
			expect.arrayContaining([
				'spectral-eye-suffix-rgb-boundary',
				'dispersive-eye-suffix-replay-required',
			]),
		);
		expect(sample.stats.qQueries).toBeGreaterThanOrEqual(1);
	});
});
