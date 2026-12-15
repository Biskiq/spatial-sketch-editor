/**
 * D4 heavy qualification: exact vs boundary-response shared assemblies on the
 * prescribed 1/4/16/48 bay series and witnesses. Writes the numerical evidence
 * and the measured adoption decision; it does not enable automatic promotion.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BoxGeometry, Mesh, MeshLambertMaterial, type BufferGeometry } from 'three';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import { DEFAULT_OPTIONS, type DiffuseOptions, type Rgb } from '$lib/render/diffuse/types';
import { PRODUCTION_DIFFUSE_OPTIONS } from '$lib/render/skylight/bounce-d1';
import { boundaryBins, planAssemblies, bindAssemblyPlan } from '$lib/render/diffuse/assemblies';
import { buildPatchSet } from '$lib/render/diffuse/exchange';
import { buildBoundaryFactor, buildLocalBoundaryResponse, quantizeHalf } from '$lib/render/diffuse/assembly-boundary';
import { cutBoundaryColumns } from '$lib/render/diffuse/assembly-cut';
import { buildOpticalMeshBVH, createOpticalBvhComputeData, measureOpticalBvhLayout } from '$lib/render/bvh-adapter';
import type { BayWorldOptions } from '../../../e2e/d4-qualification/fixtures';
import { d4World } from '../../../e2e/d4-qualification/fixtures';
import {
	baseOptions,
	bayMean,
	bayPaths,
	boundPlan,
	install,
	planStats,
	positions4,
	relativePatchDifference,
	relativeReceiverDifference,
	runInstalled,
} from '../../../e2e/d4-qualification/harness';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE_DIR = join(HERE, '../../../e2e/d4-qualification/evidence');
const QUALIFICATION_FILE = join(EVIDENCE_DIR, 'd4-qualification.json');
const PRODUCTION_FILE = join(EVIDENCE_DIR, 'd4-production.json');
const RECEIVERS: { position: [number, number, number]; normal: [number, number, number] }[] = [
	{ position: [1.65, 0.01, 3.1], normal: [0, 1, 0] },
	{ position: [3.3, 1.2, 1.5], normal: [-1, 0, 0] },
];

function arrayOf(values: ArrayLike<number>) {
	return Array.from(values);
}

function receiverSnapshot(result: DiffuseResult, receivers: number) {
	return {
		direct: arrayOf(result.receivers.direct),
		sky: arrayOf(result.receivers.sky),
		bounceOne: arrayOf(result.receivers.bounceOne),
		remaining: arrayOf(result.receivers.remaining),
		uncertain: arrayOf(result.receivers.uncertain),
		total: Array.from({ length: receivers * 3 }, (_, i) =>
			result.receivers.direct[i]! + result.receivers.sky[i]! + result.receivers.bounceOne[i]! + result.receivers.remaining[i]!,
		),
	};
}

async function freshRun(
	spec: BayWorldOptions,
	options: Partial<DiffuseOptions>,
	receivers: readonly { position: [number, number, number]; normal: [number, number, number] }[] = [],
	gatherRays = 0,
) {
	const world = d4World(spec);
	const installed = await world.install();
	const changes = world.take();
	const engine = new DiffuseEngine(options);
	const start = performance.now();
	const result = (await engine.update(world.scene, {
		reflectance: world.reflectance(),
		sources: world.sources,
		receivers: [...receivers],
		changes,
		gatherRays,
	})) as DiffuseResult;
	const wallMs = performance.now() - start;
	return { result, world, wallMs, installed };
}

async function measuredArm(
	spec: BayWorldOptions,
	options: Partial<DiffuseOptions>,
	receivers: readonly { position: [number, number, number]; normal: [number, number, number] }[] = [],
	repeats = 2,
	gatherRays = 0,
) {
	const runs: { wallMs: number; result: DiffuseResult; world: ReturnType<typeof d4World> }[] = [];
	for (let i = 0; i < repeats; i++) runs.push(await freshRun(spec, options, receivers, gatherRays));
	const best = [...runs].sort((a, b) => a.wallMs - b.wallMs)[0]!;
	return { result: best.result, world: best.world, wallMs: best.wallMs, runMs: runs.map((run) => run.wallMs) };
}

function armSummary(run: Awaited<ReturnType<typeof freshRun>>) {
	const result = run.result;
	const assembly = result.work.assembly ?? null;
	return {
		wallMs: Math.round(run.wallMs * 100) / 100,
		patches: result.work.patches,
		operatorNonzeros: result.operator.nonzeros,
		operatorBytes: result.operator.bytes,
		retainedBytes: result.work.retainedBytes,
		memory: result.work.memory,
		labels: result.labels,
		status: result.status,
		assembly,
	};
}

const bayColors: Rgb[] = Array.from({ length: 48 }, (_, i) => {
	const h = (i * 0.61803398875) % 1;
	return [
		0.25 + 0.65 * Math.abs(Math.sin(h * 6.283)),
		0.25 + 0.65 * Math.abs(Math.sin(h * 6.283 + 2.1)),
		0.25 + 0.65 * Math.abs(Math.sin(h * 6.283 + 4.2)),
	];
});

const series48: BayWorldOptions['bays'] = Array.from({ length: 48 }, (_, i) => ({
	position: [0.65 + (i % 8) * 0.67, 1.4, 0.65 + Math.floor(i / 8) * 0.9],
}));

const series16: BayWorldOptions['bays'] = Array.from({ length: 16 }, (_, i) => ({
	position: [0.9 + (i % 4) * 1.4, 1.4, 0.65 + Math.floor(i / 4) * 1.1],
}));

type SeriesLayout = {
	count: number;
	spec: BayWorldOptions;
	surrounding: string;
	receivers: typeof RECEIVERS;
};

const SERIES: SeriesLayout[] = [
	{
		count: 1,
		spec: {
			room: [3, 3, 3],
			bays: [{ position: [1.5, 1.4, 1.5] }],
			lightPosition: [1.5, 2.3, 1.5],
		},
		surrounding: '3 m cube, one centred bay',
		receivers: [{ position: [1.5, 0.01, 2.55], normal: [0, 1, 0] }],
	},
	{
		count: 4,
		spec: {
			room: [4, 3, 4],
			bays: positions4.map((position) => ({ position })),
			coloredWall: { x: 1.75, color: [0.9, 0.05, 0.05], z: 1.6, width: 2 },
		},
		surrounding: '4 x 3 x 4 room with a red wall between the bays',
		receivers: RECEIVERS,
	},
	{
		count: 16,
		spec: {
			room: [6, 3, 5],
			roomColor: 0.4,
			bays: series16,
			lightPosition: [3, 2.6, 2.4],
			lightIntensity: [100, 95, 88],
		},
		surrounding: '6 x 3 x 5 hall, taller key light, neutral warm walls',
		receivers: [{ position: [3, 0.01, 4.3], normal: [0, 1, 0] }],
	},
	{
		count: 48,
		spec: {
			room: [6, 3, 6],
			roomColor: 0.55,
			bays: series48,
			lightPosition: [2, 2.5, 2],
		},
		surrounding: '6 x 3 x 6 hall, 8 x 6 bay field, offset key light',
		receivers: [{ position: [3, 0.01, 5.4], normal: [0, 1, 0] }],
	},
];

const WITNESSES: { name: string; spec: BayWorldOptions; promoted: number; groups?: number }[] = [
	{ name: 'basic', spec: { bays: positions4.map((position) => ({ position })) }, promoted: 4 },
	{
		name: 'colours',
		spec: {
			bays: positions4.map((position, i) => ({
				position,
				color: [[0.8, 0.2, 0.1], [0.1, 0.8, 0.2], [0.2, 0.1, 0.8], [0.7, 0.7, 0.2]][i] as Rgb,
			})),
		},
		promoted: 4,
	},
	{
		name: 'rotation',
		spec: { bays: positions4.map((position, i) => ({ position, rotationY: [0, 0.4, -0.7, 1.1][i]! })) },
		promoted: 4,
	},
	{
		name: 'shelf',
		spec: {
			bays: positions4.map((position) => ({ position })),
			shelf: { center: [0.65, 1.4, 0.8], size: [0.5, 0.3, 0.5] },
		},
		promoted: 3,
	},
	{
		name: 'shaft',
		spec: {
			bays: positions4.map((position) => ({ position })),
			extraBoxes: [{ id: 'shaft', center: [0.76, 1.4, 1.18], size: [0.06, 1.8, 0.06], color: 0.25 }],
		},
		promoted: 3,
	},
	{
		name: 'source',
		spec: {
			bays: positions4.map((position) => ({ position })),
			extraLights: [{ position: [1.1, 1.61, 1.1], intensity: [40, 40, 40] }],
		},
		promoted: 3,
	},
	{
		name: 'modified',
		spec: {
			bays: positions4.map((position, i) => ({
				position,
				...(i === 0 ? { size: [0.7, 0.4, 0.3] as [number, number, number] } : {}),
			})),
		},
		promoted: 4,
		groups: 2,
	},
	{
		name: 'wall',
		spec: {
			bays: positions4.map((position) => ({ position })),
			coloredWall: { x: 1.75, color: [0.9, 0.05, 0.05], z: 1.6, width: 2 },
		},
		promoted: 4,
	},
];

function geometryWithTree(shared: BufferGeometry | null) {
	if (shared) return shared;
	const geometry = new BoxGeometry(0.6, 0.4, 0.3);
	geometry.boundsTree = buildOpticalMeshBVH(geometry, { targetLeafSize: 1 });
	return geometry;
}

async function packedLayout(sharedGeometry: boolean) {
	const shared = sharedGeometry
		? (() => {
				const g = new BoxGeometry(0.6, 0.4, 0.3);
				g.boundsTree = buildOpticalMeshBVH(g, { targetLeafSize: 1 });
				return g;
			})()
		: null;
	const meshes = positions4.map((position, i) => {
		const geometry = geometryWithTree(shared);
		const material = new MeshLambertMaterial();
		material.color.setRGB(0.8, 0.1 + i * 0.2, 0.2);
		const mesh = new Mesh(geometry, material);
		mesh.position.set(...position);
		mesh.updateMatrixWorld(true);
		return mesh;
	});
	const data = await createOpticalBvhComputeData(meshes, { autogenerateBvh: false });
	await data.update();
	const layout = measureOpticalBvhLayout(data);
	const info = data.getAllObjectInfo().map((entry) => ({
		objectIndex: entry.objectIndex,
		indexOffset: entry.indexOffset,
		attributesOffset: entry.attributesOffset,
		primitiveOffset: entry.primitiveOffset,
		primitiveCount: entry.primitiveCount,
	}));
	data.dispose();
	return {
		layout,
		info,
		meshCount: meshes.length,
		objectCount: info.length,
		uniqueIndexBlocks: new Set(info.map((entry) => entry.indexOffset)).size,
		uniqueAttributeBlocks: new Set(info.map((entry) => entry.attributesOffset)).size,
	};
}

describe('D4 qualification and production evidence', () => {
	it('runs the bay series, witnesses, controls and production traces', async () => {
		mkdirSync(EVIDENCE_DIR, { recursive: true });
		const base = baseOptions({});
		const options = (extra: Partial<DiffuseOptions> = {}) => ({ ...DEFAULT_OPTIONS, ...base, ...extra });

		// --- Basis, conservation, D2 cut and FP16 parity ---
		const bins = boundaryBins({ min: [-0.3, -0.2, -0.15], max: [0.3, 0.2, 0.15] });
		expect(bins).toHaveLength(96);
		const basicSpec = { bays: positions4.map((position) => ({ position })) };
		const basisWorld = d4World(basicSpec);
		await basisWorld.install();
		const plan = planAssemblies(basisWorld.scene, {
			mode: 'boundary',
			minInstances: options().assemblyMinInstances,
			cageMargin: options().assemblyCageMargin,
			hasInternalSource: () => false,
		});
		const { set } = buildPatchSet(basisWorld.scene, options().patch, null, basisWorld.take(), plan.localFrames);
		const bound = bindAssemblyPlan(plan, set, basisWorld.scene);
		const group = bound.groups[0]!;
		const builtResponse = buildLocalBoundaryResponse({
			scene: basisWorld.scene,
			set,
			group,
			occurrence: basisWorld.scene.occurrences.get(group.eligible[0]!)!,
			margin: options().assemblyCageMargin,
			options: options(),
			key: 'd4-evidence-response',
		});
		expect(builtResponse.ok).toBe(true);
		if (!builtResponse.ok) throw new Error(builtResponse.reason);
		const response = builtResponse.response;
		const rhoLocal = Float64Array.from({ length: response.localPatches * 3 }, () => 0.72);
		const factored = buildBoundaryFactor(response, rhoLocal);
		expect(factored.ok).toBe(true);
		if (!factored.ok) throw new Error(factored.reason);
		const factor = factored.factor;
		const cutTable = [4, 8, 16, 32, 48, 64].map((budget) => {
			const cut = cutBoundaryColumns({ response, factor, budget, tolerance: options().assemblyResidualTolerance });
			return {
				budget,
				accepted: cut.accepted,
				reason: cut.reason,
				entriesFlat: cut.entriesFlat,
				entriesCut: cut.entriesCut,
				entriesAdjFlat: cut.entriesAdjFlat,
				entriesAdjCut: cut.entriesAdjCut,
				throughEntries: cut.throughEntries,
				throughShare: cut.throughShare,
				throughFlux: arrayOf(cut.throughFlux),
				rowError: arrayOf(cut.rowError),
				rowBound: arrayOf(cut.rowBound),
				columnError: arrayOf(cut.columnError),
				columnBound: arrayOf(cut.columnBound),
				maxBound: Math.max(...cut.rowBound, ...cut.columnBound),
				bytes: cut.bytes,
				constructionMs: Math.round(cut.constructionMs * 100) / 100,
			};
		});
		expect(cutTable.find((row) => row.budget === 16)!.accepted).toBe(false);
		expect(cutTable.find((row) => row.budget === 16)!.reason).toBe('D2-bound-exceeds-tolerance');
		expect(cutTable.find((row) => row.budget === 64)!.accepted).toBe(true);
		const basis = {
			bins: {
				count: bins.length,
				faces: new Set(bins.map((bin) => bin.face)).size,
				cellsPerFace: new Set(bins.map((bin) => bin.cell)).size,
				quadrants: new Set(bins.map((bin) => bin.quadrant)).size,
				omega: bins[0]!.omega,
				areaSum: bins.reduce((sum, bin) => sum + bin.area, 0),
			},
			response: {
				bins: response.bins.length,
				localPatches: response.localPatches,
				rays: response.rays,
				conservationMismatch: response.conservationMismatch,
				conservationMean: response.conservationMean,
				conservationRms: response.conservationRms,
				bytes: response.bytes,
				qinMax: Math.max(...arrayOf(response.Qin)),
				qoutMax: Math.max(...arrayOf(response.Qout)),
				tMax: Math.max(...arrayOf(response.T)),
				allNonNegative: [...arrayOf(response.FII), ...arrayOf(response.Qout), ...arrayOf(response.Qin), ...arrayOf(response.T)].every(
					(value) => value >= 0 && Number.isFinite(value),
				),
			},
			factorBytes: factor.bytes,
			cut: cutTable,
			fp16Quantization: [0, 0.5, 1, -2.25, 100, 1e-5].map((value) => ({ input: value, half: quantizeHalf(value) })),
		};

		const fp32Run = await freshRun(basicSpec, options({ assemblies: 'boundary', assemblyFp16: 'off' }));
		const fp16AcceptedRun = await freshRun(
			basicSpec,
			options({ assemblies: 'boundary', assemblyFp16: 'auto', assemblyFp16Tolerance: 0.01 }),
		);
		const fp16RejectedRun = await freshRun(
			basicSpec,
			options({ assemblies: 'boundary', assemblyFp16: 'auto', assemblyFp16Tolerance: 0 }),
		);
		const fp32 = fp32Run.result.work.assembly!;
		const fp16Accepted = fp16AcceptedRun.result.work.assembly!;
		const fp16Rejected = fp16RejectedRun.result.work.assembly!;
		expect('fp16' in fp16Accepted && fp16Accepted.fp16).toBe('accepted');
		expect('fp16' in fp16Rejected && fp16Rejected.fp16).toBe('rejected');
		const fp16 = {
			fp32: { heldOutResidual: fp32.heldOutResidual, wallMs: fp32Run.wallMs, assemblyMs: fp32.milliseconds },
			accepted: {
				arm: fp16Accepted,
				wallMs: fp16AcceptedRun.wallMs,
				l2VsFp32: relativePatchDifference(fp16AcceptedRun.result, fp32Run.result),
			},
			rejected: {
				arm: fp16Rejected,
				wallMs: fp16RejectedRun.wallMs,
				l2VsFp32: relativePatchDifference(fp16RejectedRun.result, fp32Run.result),
			},
		};

		// --- 1/4/16/48 bay series ---
		const seriesEvidence: unknown[] = [];
		for (const layout of SERIES) {
			const repeats = layout.count >= 48 ? 2 : 2;
			const off = await measuredArm(layout.spec, options({ assemblies: 'off' }), layout.receivers, repeats, 128);
			const exact = await measuredArm(layout.spec, options({ assemblies: 'exact' }), layout.receivers, 1, 128);
			const boundary = await measuredArm(layout.spec, options({ assemblies: 'boundary' }), layout.receivers, repeats, 128);
			const selfOnly = await measuredArm(
				layout.spec,
				options({ assemblies: 'boundary', assemblySelfOnly: true }),
				layout.receivers,
				repeats,
				128,
			);
			const b = boundary.result.work.assembly!;
			const e = exact.result.work.assembly!;
			expect(b.arm).toBe('boundary');
			expect('accepted' in b && b.accepted).toBe(true);
			expect('fallbackReason' in b && b.fallbackReason).toBeNull();
			expect(e.arm).toBe('exact');
			expect('accepted' in e && e.accepted).toBe(true);
			expect(b.promoted).toBe(layout.count);
			expect(e.promoted).toBe(layout.count);
			expect(boundary.result.patches.keys).toEqual(exact.result.patches.keys);
			const l2BoundaryExact = relativePatchDifference(boundary.result, exact.result);
			expect(l2BoundaryExact).toBeLessThan(0.1);
			const l2OffVsBoundary = relativePatchDifference(off.result, boundary.result);
			const totalBoundaryExact = relativeReceiverDifference(
				boundary.result,
				exact.result,
				layout.receivers.length,
			);
			const totalOffBoundary = relativeReceiverDifference(off.result, boundary.result, layout.receivers.length);
			const totalSelfExact = relativeReceiverDifference(
				selfOnly.result,
				exact.result,
				layout.receivers.length,
			);
			expect(totalBoundaryExact).toBeLessThan(0.15);
			expect(totalOffBoundary).toBeLessThan(0.15);
			expect(totalSelfExact).toBeGreaterThan(0.01);
			const selfRemaining = arrayOf(selfOnly.result.receivers.remaining);
			expect(selfRemaining.every((value) => Math.abs(value) < 1e-10)).toBe(true);
			const boundaryRemaining = arrayOf(boundary.result.receivers.remaining);
			const exactRemaining = arrayOf(exact.result.receivers.remaining);
			expect(boundaryRemaining.some((value) => value > 0)).toBe(true);
			expect(exactRemaining.some((value) => value > 0)).toBe(true);
			const selfArm = selfOnly.result.work.assembly!;
			const offSummary = armSummary(off);
			const exactSummary = armSummary(exact);
			const boundarySummary = armSummary(boundary);
			const selfSummary = armSummary(selfOnly);
			seriesEvidence.push({
				count: layout.count,
				surrounding: layout.surrounding,
				specSummary: {
					room: layout.spec.room,
					positions: layout.spec.bays.map((bay) => bay.position),
					lightPosition: layout.spec.lightPosition ?? [1.1, 2.25, 1.2],
					coloredWall: layout.spec.coloredWall ?? null,
					receivers: layout.receivers,
				},
				accuracy: {
					boundaryVsExactL2: l2BoundaryExact,
					offVsBoundaryL2: l2OffVsBoundary,
					boundaryVsExactReceiver: totalBoundaryExact,
					offVsBoundaryReceiver: totalOffBoundary,
					selfOnlyVsExactReceiver: totalSelfExact,
					boundaryHeldOutResidual: 'heldOutResidual' in b ? b.heldOutResidual : null,
					exactHeldOutResidual: 'heldOutResidual' in e ? e.heldOutResidual : null,
					boundaryRemainingSum: boundaryRemaining.reduce((sum, value) => sum + value, 0),
					exactRemainingSum: exactRemaining.reduce((sum, value) => sum + value, 0),
					selfOnlyRemainingSum: selfRemaining.reduce((sum, value) => sum + Math.abs(value), 0),
				},
				receiverBoundary: receiverSnapshot(boundary.result, layout.receivers.length),
				receiverExact: receiverSnapshot(exact.result, layout.receivers.length),
				receiverOff: receiverSnapshot(off.result, layout.receivers.length),
				receiverSelfOnly: receiverSnapshot(selfOnly.result, layout.receivers.length),
				arms: {
					off: { ...offSummary, runMs: off.runMs },
					exact: { ...exactSummary, runMs: [exact.wallMs] },
					boundary: { ...boundarySummary, runMs: boundary.runMs },
					selfOnly: { ...selfSummary, runMs: selfOnly.runMs, selfOnly: 'selfOnly' in selfArm ? selfArm.selfOnly : null },
				},
				cost: {
					offMs: off.wallMs,
					exactMs: exact.wallMs,
					boundaryMs: boundary.wallMs,
					selfOnlyMs: selfOnly.wallMs,
					boundaryOverOff: boundary.wallMs / Math.max(off.wallMs, 1e-9),
					boundaryOverExact: boundary.wallMs / Math.max(exact.wallMs, 1e-9),
					assemblyCacheBytes: boundary.result.work.memory.assembly,
					bytesPerPromotedOccurrence:
						layout.count > 0 ? boundary.result.work.memory.assembly / layout.count : null,
				},
			});
		}

		const costs = seriesEvidence.map((entry) => (entry as { count: number; cost: { offMs: number; exactMs: number; boundaryMs: number; selfOnlyMs: number; assemblyCacheBytes: number; bytesPerPromotedOccurrence: number } }).cost);
		const counts = SERIES.map((layout) => layout.count);
		const fasterThanOff = counts.filter((count, i) => costs[i]!.boundaryMs < costs[i]!.offMs);
		const fasterThanExact = counts.filter((count, i) => costs[i]!.boundaryMs < costs[i]!.exactMs);
		const crossover = {
			series: SERIES.map((layout, i) => ({
				count: layout.count,
				offMs: costs[i]!.offMs,
				exactMs: costs[i]!.exactMs,
				boundaryMs: costs[i]!.boundaryMs,
				selfOnlyMs: costs[i]!.selfOnlyMs,
				boundaryFasterThanOff: costs[i]!.boundaryMs < costs[i]!.offMs,
				boundaryFasterThanExact: costs[i]!.boundaryMs < costs[i]!.exactMs,
				assemblyCacheBytes: costs[i]!.assemblyCacheBytes,
				bytesPerPromotedOccurrence: costs[i]!.bytesPerPromotedOccurrence,
				responseReuse: (seriesEvidence[i] as { arms: { boundary: { assembly: Record<string, unknown> } } }).arms.boundary.assembly,
			})),
			firstInstanceCountFasterThanOff: fasterThanOff[0] ?? null,
			firstInstanceCountFasterThanExact: fasterThanExact[0] ?? null,
			negativeCrossover: fasterThanOff.length === 0,
			reason:
				fasterThanOff.length === 0
					? 'Boundary response plus global-closure coupling was slower than the conventional off operator at every measured count; shared response bytes amortize with count but wall time does not recover setup cost.'
					: 'Measured crossover exists versus the off arm.',
		};
		expect(crossover.negativeCrossover).toBe(true);
		expect(crossover.firstInstanceCountFasterThanOff).toBeNull();

		// --- Witnesses ---
		const witnessEvidence: unknown[] = [];
		for (const witness of WITNESSES) {
			const boundary = await freshRun(witness.spec, options({ assemblies: 'boundary' }));
			const exact = await freshRun(witness.spec, options({ assemblies: 'exact' }));
			const b = boundary.result.work.assembly!;
			const e = exact.result.work.assembly!;
			expect('accepted' in b && b.accepted).toBe(true);
			expect('accepted' in e && e.accepted).toBe(true);
			expect(b.promoted).toBe(witness.promoted);
			expect(e.promoted).toBe(witness.promoted);
			expect(boundary.result.patches.keys).toEqual(exact.result.patches.keys);
			const l2 = relativePatchDifference(boundary.result, exact.result);
			expect(l2).toBeLessThan(0.1);
			const extraLights = witness.spec.extraLights ?? [];
			const bound = boundPlan(boundary.world, options({ assemblies: 'boundary' }), {
				hasInternalSource: (box) =>
					extraLights.some((light) =>
						light.position.every((value, axis) => value >= box.min[axis]! && value <= box.max[axis]!),
					),
			});
			const plan = planStats(bound);
			const paths = bayPaths(boundary.world);
			const meanIllumination = paths.map((path) => bayMean(boundary.result, path));
			expect(boundary.result.labels).not.toContain('assembly-fallback');
			witnessEvidence.push({
				name: witness.name,
				promoted: b.promoted,
				groups: b.groups,
				excluded: plan.excluded,
				localPatchesUnique: 'localPatchesUnique' in b ? b.localPatchesUnique : null,
				boundary: {
					stats: b,
					wallMs: boundary.wallMs,
					spots: 'conservationMean' in b ? { mean: b.conservationMean, rms: b.conservationRms, max: b.conservationMismatch } : null,
				},
				exact: { stats: e, wallMs: exact.wallMs },
				boundaryVsExactL2: l2,
				labels: boundary.result.labels,
				exactLabels: exact.result.labels,
				meanBayIllumination: meanIllumination,
			});
		}

		// --- Mutual exterior receiver and coloured-return negative control ---
		const wallSpec: BayWorldOptions = {
			bays: positions4.map((position) => ({ position })),
			coloredWall: { x: 1.75, color: [0.9, 0.05, 0.05], z: 1.6, width: 2 },
		};
		const greySpec: BayWorldOptions = {
			bays: positions4.map((position) => ({ position })),
			coloredWall: { x: 1.75, color: [0.5, 0.5, 0.5], z: 1.6, width: 2 },
		};
		const wallBoundary = await freshRun(wallSpec, options({ assemblies: 'boundary' }), RECEIVERS, 128);
		const wallExact = await freshRun(wallSpec, options({ assemblies: 'exact' }), RECEIVERS, 128);
		const wallOff = await freshRun(wallSpec, options({ assemblies: 'off' }), RECEIVERS, 128);
		const wallSelf = await freshRun(
			wallSpec,
			options({ assemblies: 'boundary', assemblySelfOnly: true }),
			RECEIVERS,
			128,
		);
		const greyBoundary = await freshRun(greySpec, options({ assemblies: 'boundary' }), RECEIVERS, 128);
		const greyExact = await freshRun(greySpec, options({ assemblies: 'exact' }), RECEIVERS, 128);
		const wallRemainingRed = wallBoundary.result.receivers.remaining.reduce(
			(sum, value, index) => (index % 3 === 0 ? sum + value : sum),
			0,
		);
		const wallRemainingGreen = wallBoundary.result.receivers.remaining.reduce(
			(sum, value, index) => (index % 3 === 1 ? sum + value : sum),
			0,
		);
		const greyRemainingRed = greyBoundary.result.receivers.remaining.reduce(
			(sum, value, index) => (index % 3 === 0 ? sum + value : sum),
			0,
		);
		const selfRemainingRed = wallSelf.result.receivers.remaining.reduce(
			(sum, value, index) => (index % 3 === 0 ? sum + Math.abs(value) : sum),
			0,
		);
		expect(wallRemainingRed).toBeGreaterThan(0);
		expect(selfRemainingRed).toBeLessThan(1e-10);
		expect(wallRemainingRed).toBeGreaterThan(greyRemainingRed);
		expect(relativeReceiverDifference(wallBoundary.result, wallExact.result, RECEIVERS.length)).toBeLessThan(0.12);
		expect(relativeReceiverDifference(wallBoundary.result, wallOff.result, RECEIVERS.length)).toBeLessThan(0.12);
		expect(
			relativeReceiverDifference(wallSelf.result, wallExact.result, RECEIVERS.length),
		).toBeGreaterThan(0.02);
		const receiverEvidence = {
			wall: {
				receivers: RECEIVERS,
				boundary: receiverSnapshot(wallBoundary.result, RECEIVERS.length),
				exact: receiverSnapshot(wallExact.result, RECEIVERS.length),
				off: receiverSnapshot(wallOff.result, RECEIVERS.length),
				selfOnly: receiverSnapshot(wallSelf.result, RECEIVERS.length),
				diffs: {
					boundaryVsExact: relativeReceiverDifference(wallBoundary.result, wallExact.result, RECEIVERS.length),
					boundaryVsOff: relativeReceiverDifference(wallBoundary.result, wallOff.result, RECEIVERS.length),
					selfOnlyVsExact: relativeReceiverDifference(wallSelf.result, wallExact.result, RECEIVERS.length),
				},
				colouredReturn: {
					boundaryRemainingRed: wallRemainingRed,
					boundaryRemainingGreen: wallRemainingGreen,
					exactRemainingRed: wallExact.result.receivers.remaining.reduce(
						(sum, value, index) => (index % 3 === 0 ? sum + value : sum),
						0,
					),
					greyWallBoundaryRemainingRed: greyRemainingRed,
					redReturnDelta: wallRemainingRed - greyRemainingRed,
					selfOnlyRemainingRed: selfRemainingRed,
					greyVsExact: relativeReceiverDifference(greyBoundary.result, greyExact.result, RECEIVERS.length),
				},
			},
		};
		expect(receiverEvidence.wall.colouredReturn.redReturnDelta).toBeGreaterThan(0);

		// --- Production traces: cache reuse, override/Undo, fallback repair, movement, shelf ---
		const world = d4World(basicSpec);
		await world.install();
		const engine = new DiffuseEngine(options({ assemblies: 'boundary' }));
		const request = () => ({
			reflectance: world.reflectance(),
			sources: world.sources,
			receivers: RECEIVERS,
			changes: world.take(),
			gatherRays: 128,
		});
		const runTrace = async (stage: string, cold?: DiffuseResult) => {
			const start = performance.now();
			const result = (await engine.update(world.scene, request())) as DiffuseResult;
			const wallMs = performance.now() - start;
			const stats = result.work.assembly!;
			const entry = {
				stage,
				wallMs: Math.round(wallMs * 100) / 100,
				labels: result.labels,
				assembly: stats,
				memory: result.work.memory,
				retainedBytes: result.work.retainedBytes,
				...(cold ? { l2VsCold: relativePatchDifference(result, cold) } : {}),
			};
			return { result, entry };
		};
		const coldRun = await runTrace('cold');
		const cold = coldRun.result;
		const originalColor = world.bays[0]!.material.color.clone();
		world.bays[0]!.material.color.setRGB(0.9, 0.05, 0.05);
		await world.install();
		const overrideRun = await runTrace('override', cold);
		const bOverride = overrideRun.result.work.assembly!;
		expect(bOverride.responseHits).toBe(1);
		expect(bOverride.factorMisses).toBeGreaterThan(0);
		expect(overrideRun.entry.l2VsCold!).toBeGreaterThan(0.001);
		world.bays[0]!.material.color.copy(originalColor);
		await world.install();
		const undoRun = await runTrace('undo', cold);
		const bUndo = undoRun.result.work.assembly!;
		expect(bUndo.responseHits).toBe(1);
		expect(bUndo.factorHits).toBeGreaterThanOrEqual(3);
		expect(undoRun.entry.l2VsCold).toBe(0);
		expect(undoRun.result.work.memory.assembly).toBe(overrideRun.result.work.memory.assembly);
		const plateauRun1 = await runTrace('plateau-1', cold);
		const plateauRun2 = await runTrace('plateau-2', cold);
		expect(plateauRun2.result.work.memory.assembly).toBe(plateauRun1.result.work.memory.assembly);
		expect(plateauRun2.result.work.retainedBytes).toBe(plateauRun1.result.work.retainedBytes);
		expect(relativePatchDifference(plateauRun2.result, undoRun.result)).toBe(0);
		const trace = [coldRun.entry, overrideRun.entry, undoRun.entry, plateauRun1.entry, plateauRun2.entry];
		const offEngine = new DiffuseEngine(options({ assemblies: 'off' }));
		const runOffTrace = async (stage: string) => {
			const start = performance.now();
			const result = (await offEngine.update(world.scene, request())) as DiffuseResult;
			return {
				stage,
				wallMs: Math.round((performance.now() - start) * 100) / 100,
				labels: result.labels,
				retainedBytes: result.work.retainedBytes,
				memory: result.work.memory,
			};
		};
		const offTrace = [await runOffTrace('cold')];
		world.bays[0]!.material.color.setRGB(0.9, 0.05, 0.05);
		await world.install();
		offTrace.push(await runOffTrace('override'));
		world.bays[0]!.material.color.copy(originalColor);
		await world.install();
		offTrace.push(await runOffTrace('undo'));
		offTrace.push(await runOffTrace('plateau-1'));
		offTrace.push(await runOffTrace('plateau-2'));
		expect(offTrace[2]!.wallMs).toBeGreaterThan(0);

		const failingRun = await freshRun(
			basicSpec,
			options({ assemblies: 'boundary', assemblyResidualTolerance: 0 }),
		);
		const failStats = failingRun.result.work.assembly!;
		expect('accepted' in failStats && failStats.accepted).toBe(false);
		expect(failingRun.result.labels).toContain('assembly-fallback');
		const repairedRun = await freshRun(basicSpec, options({ assemblies: 'boundary' }));
		expect(repairedRun.result.labels).not.toContain('assembly-fallback');
		expect(relativePatchDifference(repairedRun.result, cold)).toBeLessThan(1e-12);
		const fallback = {
			failed: { assembly: failStats, labels: failingRun.result.labels, wallMs: failingRun.wallMs, status: failingRun.result.status, quality: failingRun.result.quality },
			repaired: {
				assembly: repairedRun.result.work.assembly,
				labels: repairedRun.result.labels,
				wallMs: repairedRun.wallMs,
				l2VsCold: relativePatchDifference(repairedRun.result, cold),
			},
		};

		// Move one repeated bay next to the coloured wall.
		const wallWorld = d4World(wallSpec);
		const wallInstall = await wallWorld.install();
		const moveEngine = new DiffuseEngine(options({ assemblies: 'boundary' }));
		const moveRequest = () => ({
			reflectance: wallWorld.reflectance(),
			sources: wallWorld.sources,
			receivers: RECEIVERS,
			changes: wallWorld.take(),
			gatherRays: 128,
		});
		const beforeMove = (await moveEngine.update(wallWorld.scene, moveRequest())) as DiffuseResult;
		wallWorld.bays[0]!.mesh.position.set(1.1, 1.4, 1.35);
		const movedInstall = await wallWorld.install();
		const afterMove = (await moveEngine.update(wallWorld.scene, moveRequest())) as DiffuseResult;
		const afterMoveExact = await runInstalled(wallWorld, options({ assemblies: 'exact' }), {
			receivers: RECEIVERS,
			gatherRays: 128,
		});
		const beforeStats = beforeMove.work.assembly!;
		const afterStats = afterMove.work.assembly!;
		expect('accepted' in afterStats && afterStats.accepted).toBe(true);
		expect(afterStats.responseHits).toBe(1);
		expect(movedInstall.work.meshInstalls).toBe(0);
		expect(movedInstall.work.meshUploadBytes).toBe(0);
		expect(movedInstall.work.blasBuilds).toBe(0);
		expect(movedInstall.work.geometryBytes).toBe(wallInstall.work.geometryBytes);
		expect(relativePatchDifference(afterMove, afterMoveExact)).toBeLessThan(0.1);
		const movement = {
			initialInstall: wallInstall.work,
			beforeMove: { assembly: beforeStats, receiver: receiverSnapshot(beforeMove, RECEIVERS.length) },
			movedInstall: movedInstall.work,
			afterMove: {
				assembly: afterStats,
				labels: afterMove.labels,
				receiver: receiverSnapshot(afterMove, RECEIVERS.length),
				l2VsExact: relativePatchDifference(afterMove, afterMoveExact),
				receiverVsExact: relativeReceiverDifference(afterMove, afterMoveExact, RECEIVERS.length),
			},
		};

		const shelfSpec: BayWorldOptions = {
			bays: positions4.map((position) => ({ position })),
			shelf: { center: [0.65, 1.4, 0.8], size: [0.5, 0.3, 0.5] },
		};
		const shelfWorld = d4World(shelfSpec);
		const shelfInstall = await shelfWorld.install();
		const shelfBoundary = await runInstalled(shelfWorld, options({ assemblies: 'boundary' }));
		const shelfExact = await runInstalled(shelfWorld, options({ assemblies: 'exact' }));
		const shelfStats = shelfBoundary.work.assembly!;
		const shelfExactStats = shelfExact.work.assembly!;
		expect(shelfStats.promoted).toBe(3);
		expect(relativePatchDifference(shelfBoundary, shelfExact)).toBeLessThan(0.1);
		const shelfIntersection = {
			install: shelfInstall.work,
			boundary: {
				assembly: shelfStats,
				excluded: planStats(
					boundPlan(shelfWorld, options({ assemblies: 'boundary' })),
				).excluded,
				meanBayIllumination: bayPaths(shelfWorld).map((path) => bayMean(shelfBoundary, path)),
				l2VsExact: relativePatchDifference(shelfBoundary, shelfExact),
			},
			exact: { assembly: shelfExactStats, totalPatchKeys: shelfExact.patches.keys.length },
		};

		// --- Geometry baseline: compute packer and capture installs ---
		const sharedLayout = await packedLayout(true);
		const distinctLayout = await packedLayout(false);
		expect(sharedLayout.uniqueIndexBlocks).toBe(1);
		expect(sharedLayout.uniqueAttributeBlocks).toBe(1);
		expect(distinctLayout.uniqueIndexBlocks).toBe(4);
		expect(distinctLayout.uniqueAttributeBlocks).toBe(4);
		expect(sharedLayout.layout.geometryBytes).toBeLessThan(distinctLayout.layout.geometryBytes);
		expect(sharedLayout.layout.nodesBytes).toBeLessThan(distinctLayout.layout.nodesBytes);
		const room6: [number, number, number] = [6, 3, 6];
		const oneWorld = d4World({ room: room6, bays: [{ position: [0.65, 1.4, 0.65], color: bayColors[0]! }] });
		const manyWorld = d4World({
			room: room6,
			bays: series48.map((bay, i) => ({ ...bay, color: bayColors[i]! })),
		});
		const oneInstall = await oneWorld.install();
		const manyInstall = await manyWorld.install();
		expect(manyInstall.work.geometryBytes).toBe(oneInstall.work.geometryBytes);
		expect(manyInstall.work.meshUploadBytes).toBe(oneInstall.work.meshUploadBytes);
		expect(manyInstall.work.meshInstalls).toBe(oneInstall.work.meshInstalls);
		manyWorld.bays[0]!.mesh.position.set(0.7, 1.4, 0.7);
		const manyMoved = await manyWorld.install();
		expect(manyMoved.work.meshInstalls).toBe(0);
		expect(manyMoved.work.meshUploadBytes).toBe(0);
		expect(manyMoved.work.geometryBytes).toBe(manyInstall.work.geometryBytes);
		const basicInstall = await install(basicSpec);
		const geometry = {
			packer: {
				shared: sharedLayout,
				distinct: distinctLayout,
			},
			capture: {
				oneBay: oneInstall.work,
				fortyEightBaysDistinctFinish: manyInstall.work,
				fortyEightBaysMoved: manyMoved.work,
				basicFourBays: basicInstall.installWork,
			},
			shelfInstall: shelfInstall.work,
			wallInstall: wallInstall.work,
		};
		// More distinct finishes than the bounded factor caches hold (36 > 32):
		// exact elimination must keep using entries built in the same solve after
		// cache eviction, and boundary must still accept all 36 occurrences.
		const mixed36Positions: [number, number, number][] = Array.from({ length: 36 }, (_, i) => [
			0.65 + (i % 6) * 0.9,
			1.4,
			0.65 + Math.floor(i / 6) * 0.9,
		]);
		const mixed36Colors: Rgb[] = Array.from({ length: 36 }, (_, i) => [
			0.2 + 0.02 * i,
			0.6 - 0.01 * (i % 12),
			0.3 + 0.015 * ((i * 5) % 20),
		]);
		const mixedSpec: BayWorldOptions = {
			room: room6,
			bays: mixed36Positions.map((position, i) => ({ position, color: mixed36Colors[i]! })),
		};
		const mixedBoundary = await freshRun(mixedSpec, baseOptions({ assemblies: 'boundary' }));
		const mixedExact = await freshRun(mixedSpec, baseOptions({ assemblies: 'exact' }));
		const mb = mixedBoundary.result.work.assembly!;
		const me = mixedExact.result.work.assembly!;
		expect(mb.arm).toBe('boundary');
		expect('accepted' in mb && mb.accepted).toBe(true);
		expect('promoted' in mb && mb.promoted).toBe(36);
		expect('responseMisses' in mb && mb.responseMisses).toBe(1);
		expect('factorMisses' in mb && mb.factorMisses).toBe(36);
		expect(me.arm).toBe('exact');
		expect('accepted' in me && me.accepted).toBe(true);
		expect('factorsFactored' in me && me.factorsFactored).toBe(36);
		expect('promoted' in me && me.promoted).toBe(36);
		expect(relativePatchDifference(mixedBoundary.result, mixedExact.result)).toBeLessThan(0.1);
		const mixedFinishes = {
			count: 36,
			boundary: {
				accepted: 'accepted' in mb && mb.accepted,
				promoted: 'promoted' in mb && mb.promoted,
				responseMisses: 'responseMisses' in mb && mb.responseMisses,
				factorMisses: 'factorMisses' in mb && mb.factorMisses,
				heldOutResidual: 'heldOutResidual' in mb ? mb.heldOutResidual : null,
				labels: mixedBoundary.result.labels,
			},
			exact: {
				accepted: 'accepted' in me && me.accepted,
				factorsFactored: 'factorsFactored' in me && me.factorsFactored,
				factorHits: 'factorHits' in me && me.factorHits,
				heldOutResidual: 'heldOutResidual' in me ? me.heldOutResidual : null,
			},
			l2: relativePatchDifference(mixedBoundary.result, mixedExact.result),
		};
		const qualification = {
			capability: 'D4 — Shared Assembly Response with Global Closure',
			config: { ...options(), baseOptions: base },
			basis,
			fp16,
			series: seriesEvidence,
			crossover,
			witnesses: witnessEvidence,
			receivers: receiverEvidence,
			geometry,
			mixedFinishes,
			production: {
				overrideUndo: trace,
				overrideUndoOff: offTrace,
				fallback,
				movement,
				shelfIntersection,
				adoption: {
					autoPromoted: false,
					productionAssemblies: DEFAULT_OPTIONS.assemblies,
					productionOptionsHasAssemblies: 'assemblies' in PRODUCTION_DIFFUSE_OPTIONS,
					explicitArms: ['exact', 'boundary'],
					negativeCrossover: crossover.negativeCrossover,
					firstInstanceCountFasterThanOff: crossover.firstInstanceCountFasterThanOff,
					firstInstanceCountFasterThanExact: crossover.firstInstanceCountFasterThanExact,
					warmPlateauBoundaryMs: plateauRun2.entry.wallMs,
					warmPlateauOffMs: offTrace[4]!.wallMs,
					warmBoundaryFasterThanOff: plateauRun2.entry.wallMs < offTrace[4]!.wallMs,
					note: 'Keep production default off; exact and boundary remain explicit qualified arms. Shared geometry already deduplicates BLAS/uploads independently of D4. Warm override/Undo plateau timings are recorded beside the cold series.',
				},
			},
		};
		writeFileSync(QUALIFICATION_FILE, JSON.stringify(qualification, null, 2) + '\n');
		writeFileSync(PRODUCTION_FILE, JSON.stringify({ production: qualification.production, geometry, receivers: receiverEvidence }, null, 2) + '\n');
	}, 600000);
});
