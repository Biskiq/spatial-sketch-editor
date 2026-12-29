// CP3C.2 reverse integrated direct-gather evidence (C2a/C2b).
// Run from apps/editor:
//   ../../node_modules/.bin/vite-node --config vitest.config.ts ../../broad-research/constructive-optics/g4-transport-experiments/synthesis/c2-reverse.ts
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { FrontSide, Mesh, MeshStandardMaterial, PlaneGeometry } from 'three';
import { drainSteps } from '../../../../apps/editor/src/lib/render/optics/cooperative';
import { createOpticalCapture } from '../../../../apps/editor/src/lib/render/optics/capture';
import { OpticalScene } from '../../../../apps/editor/src/lib/render/optics/scene';
import { createThinPaneMaterial } from '../../../../apps/editor/src/lib/render/resources/thin-pane-material';
import type { Vec3 } from '../../../../apps/editor/src/lib/render/atmosphere/types';
import { admitForwardSources } from '../../../../apps/editor/src/lib/render/g4/forward-source-admission';
import {
	buildProducerSnapshot,
	causticLanesFor,
} from '../../../../apps/editor/src/lib/render/g4/caustic-producer';
import {
	buildV1ReceiverGeometry,
	type V1PatchChartBinding,
} from '../../../../apps/editor/src/lib/render/g4/receiver-v1-geometry';
import {
	leafPatchKeyOf,
	type ReceiverCell,
	type ReceiverMesh,
} from '../../../../apps/editor/src/lib/render/g4/receiver-coverage';
import {
	GATHER_BATCHES,
	openGatherBlocks,
	type GatherCells,
} from '../../../../apps/editor/src/lib/render/g4/gather-block';
import {
	gatherCell,
	gatherSheetsSteps,
	gatherStream,
	newGatherWork,
	prepareGatherCell,
	type DistantSource,
	type GatherSheets,
	type GatheredSource,
} from '../../../../apps/editor/src/lib/render/g4/receiver-gather';

type SkySource = Extract<GatheredSource, { readonly kind: 'sky' }>;
import {
	integrateReversePlanarGather,
	prepareReverseGatherCell,
	receiverSheetFootprintArea,
	type ReverseGatherReceiver,
} from '../../../../apps/editor/src/lib/render/g4/reverse-planar-gather';
import {
	DEFAULT_SPECTRAL_BASIS,
	SPECTRAL_MEASURE_TAG,
} from '../../../../apps/editor/src/lib/render/g4/spectral-contract';
import { projectSpectralBundle } from '../../../../apps/editor/src/lib/render/g4/wavelength-lanes';

const EPOCH = { project: 'rev', source: 1, assets: 0, acceptance: 1 };

function stableMaterial<T extends { readonly uuid: string }>(material: T, uuid: string): T {
	(material as { uuid: string }).uuid = uuid;
	return material;
}

function skySource(): SkySource {
	const columns = 8;
	const rows = 4;
	const rgb = new Array<number>(columns * rows * 3).fill(0);
	for (let row = 0; row < 2; row++) {
		for (let col = 0; col < columns; col++) {
			const value = row === 0 && col === 2 ? 8 : 0.4;
			const at = (row * columns + col) * 3;
			rgb[at] = value;
			rgb[at + 1] = value;
			rgb[at + 2] = value;
		}
	}
	return admitForwardSources([
		{ kind: 'sky', sourceId: 'sky', field: { kind: 'lat-long-grid', columns, rows, rgb } },
	]).admitted[0] as SkySource;
}

async function buildFixture(options: { readonly roughness?: number; readonly blocker?: boolean } = {}) {
	const read = createOpticalCapture();
	const roots: Mesh[] = [];
	const paneMat = stableMaterial(
		createThinPaneMaterial({ colour: '#f0f0f0', roughness: options.roughness ?? 0.04 }).material,
		'rev-pane-mat',
	);
	const pane = new Mesh(new PlaneGeometry(1, 1), paneMat);
	pane.position.set(0, 1.5, 0);
	pane.rotation.set(-Math.PI / 2, 0, 0);
	pane.uuid = 'pane';
	pane.updateMatrixWorld(true);
	const floorMat = stableMaterial(new MeshStandardMaterial({ side: FrontSide }), 'rev-floor-mat');
	const floor = new Mesh(new PlaneGeometry(2, 2), floorMat);
	floor.position.set(0, 0, 0);
	floor.rotation.set(-Math.PI / 2, 0, 0);
	floor.uuid = 'floor';
	floor.updateMatrixWorld(true);
	roots.push(pane, floor);
	if (options.blocker) {
		const blockerMat = stableMaterial(new MeshStandardMaterial({ side: FrontSide }), 'rev-blocker-mat');
		const blocker = new Mesh(new PlaneGeometry(0.2, 0.2), blockerMat);
		blocker.position.set(0, 0.75, 0);
		blocker.rotation.set(-Math.PI / 2, 0, 0);
		blocker.uuid = 'blocker';
		blocker.updateMatrixWorld(true);
		roots.push(blocker);
	}
	const captured = await read(roots, EPOCH, null);
	const scene = new OpticalScene();
	assert.equal(scene.install(captured.update).status, 'installed');
	const paths = [...scene.occurrences.keys()];
	const floorPath = paths.find((path) => path.includes('floor'))!;
	const panePath = paths.find((path) => path.includes('pane') && path !== floorPath)!;
	const sun = admitForwardSources([
		{
			kind: 'distant',
			sourceId: 'sun',
			storedGain: 1,
			irradiance: [90, 80, 60],
			cone: { kind: 'cone', direction: [0.36, 0.8, 0.48], angularRadius: 0.01 },
			calibration: 'exact-normal-irradiance',
		},
	]).admitted[0] as DistantSource;
	return { scene, panePath, floorPath, sun, sky: skySource() };
}

type FloorGeometry = {
	readonly mesh: ReceiverMesh;
	readonly cell: ReceiverCell;
	readonly binding: V1PatchChartBinding;
	readonly receiver: ReverseGatherReceiver;
};

const floorGeometryCache = new WeakMap<
	OpticalScene,
	{ readonly mesh: ReceiverMesh; readonly cells: readonly { cell: ReceiverCell; binding: V1PatchChartBinding }[] }
>();

function floorCells(scene: OpticalScene, floorPath: string) {
	let cached = floorGeometryCache.get(scene);
	if (!cached) {
		const snapshot = buildProducerSnapshot(scene, EPOCH, 'rev-c2', causticLanesFor('rgb-control'));
		const built = buildV1ReceiverGeometry({
			scene,
			partitionGeneration: 'rev-gen',
			coverageRevision: snapshot.coverage.revision,
			contactRevision: snapshot.coverage.contactRevision,
			cellSizeM: 0.5,
		});
		if (!built.ok) throw new Error(built.message);
		const cells: { cell: ReceiverCell; binding: V1PatchChartBinding }[] = [];
		for (const cell of built.mesh.cells) {
			if (!cell.isLeaf || cell.occurrencePath !== floorPath) continue;
			const key = leafPatchKeyOf(built.leafPatchKeys, cell);
			const binding = built.patchBindings.find((entry) => entry.patchKey === key);
			if (binding) cells.push({ cell, binding });
		}
		cached = { mesh: built.mesh, cells };
		floorGeometryCache.set(scene, cached);
	}
	return cached;
}

function floorGeometryNear(scene: OpticalScene, floorPath: string, targetX: number, targetZ: number): FloorGeometry {
	const { mesh, cells } = floorCells(scene, floorPath);
	assert.ok(cells.length > 0, 'no floor receiver cells');
	let best = cells[0]!;
	let bestDistance = Infinity;
	for (const candidate of cells) {
		const { frame } = candidate.binding;
		const [u, v] = candidate.cell.centroidChart;
		const x = frame.origin[0] + u * frame.uAxis[0] + v * frame.vAxis[0];
		const z = frame.origin[2] + u * frame.uAxis[2] + v * frame.vAxis[2];
		const d = (x - targetX) ** 2 + (z - targetZ) ** 2;
		if (d < bestDistance) {
			bestDistance = d;
			best = candidate;
		}
	}
	return {
		mesh,
		cell: best.cell,
		binding: best.binding,
		receiver: prepareReverseGatherCell(mesh, best.cell, best.binding),
	};
}

function pointGather(
	mesh: ReceiverMesh,
	cell: ReceiverCell,
	binding: V1PatchChartBinding,
	scene: OpticalScene,
	sheets: GatherSheets,
	source: GatheredSource,
	samples: number,
	replicates: number,
	seed: number,
): { readonly mean: readonly [number, number, number]; readonly se: readonly [number, number, number] } {
	const gatherCellShape = prepareGatherCell(mesh, cell, binding);
	const reps: [number, number, number][] = [];
	for (let r = 0; r < replicates; r++) {
		const sum: [number, number, number] = [0, 0, 0];
		gatherCell(
			{ scene },
			sheets,
			source,
			gatherCellShape,
			samples,
			gatherStream(seed, r + 1, 7, 3),
			newGatherWork(),
			(lanes) => {
				const rgb = projectSpectralBundle(
					lanes.payload(DEFAULT_SPECTRAL_BASIS.basisId, SPECTRAL_MEASURE_TAG),
				);
				for (let c = 0; c < 3; c++) sum[c]! += rgb[c]! / samples;
			},
		);
		reps.push(sum);
	}
	const mean: [number, number, number] = [0, 0, 0];
	for (const rep of reps)
		for (let c = 0; c < 3; c++) mean[c]! += rep[c]! / replicates;
	const se: [number, number, number] = [0, 0, 0];
	if (replicates >= 2) {
		for (let c = 0; c < 3; c++) {
			let squares = 0;
			for (const rep of reps) squares += (rep[c]! - mean[c]!) ** 2;
			se[c] = Math.sqrt(squares / (replicates * (replicates - 1)));
		}
	}
	return { mean, se };
}

type Comparison = {
	readonly case: string;
	readonly sourceId: string;
	readonly certified: boolean;
	readonly reason: string | null;
	readonly prefixId: string | null;
	readonly samplesPerReplicate: number;
	readonly replicates: number;
	readonly sourceSamples: number;
	readonly scatterSamples: number;
	readonly footprintOverlaps: number;
	readonly reverseMs: number;
	readonly pointMs: number;
	readonly reverse: { readonly mean: readonly number[]; readonly se: readonly number[] };
	readonly point: { readonly mean: readonly number[]; readonly se: readonly number[] };
	readonly maxDiffJointSE: number;
	readonly relativeDiff: readonly number[];
	readonly matched: boolean;
};

function compareRow(
	name: string,
	scene: OpticalScene,
	floorPath: string,
	sheetPath: string,
	target: readonly [number, number],
	sheets: GatherSheets,
	source: GatheredSource,
	samples: number,
	replicates: number,
	seed: number,
	roughScatterDraws?: number,
): Comparison {
	const geometry = floorGeometryNear(scene, floorPath, target[0], target[1]);
	const start = performance.now();
	const result = integrateReversePlanarGather({
		scene,
		receiver: geometry.receiver,
		sheets,
		sheetPath,
		source,
		replicates,
		samplesPerReplicate: samples,
		seed,
		...(roughScatterDraws ? { roughScatterDraws } : {}),
	});
	const reverseMs = performance.now() - start;
	const pointStart = performance.now();
	const reference = pointGather(
		geometry.mesh,
		geometry.cell,
		geometry.binding,
		scene,
		sheets,
		source,
		samples,
		replicates,
		seed,
	);
	const pointMs = performance.now() - pointStart;
	let maxDiffJointSE = 0;
	let matched = true;
	const relativeDiff: number[] = [];
	for (let c = 0; c < 3; c++) {
		const diff = Math.abs(result.meanRgb[c]! - reference.mean[c]!);
		const joint = Math.hypot(result.standardErrorRgb[c]!, reference.se[c]!);
		const scale = Math.max(Math.abs(reference.mean[c]!), 1e-9);
		maxDiffJointSE = Math.max(maxDiffJointSE, diff / Math.max(joint, 1e-12));
		relativeDiff.push(diff / scale);
		if (diff > 5 * joint + 0.03 * scale) matched = false;
	}
	return {
		case: name,
		sourceId: source.sourceId,
		certified: result.certified,
		reason: result.reason,
		prefixId: result.prefixId,
		samplesPerReplicate: samples,
		replicates,
		sourceSamples: result.sourceSamples,
		scatterSamples: result.scatterSamples,
		footprintOverlaps: result.footprintOverlaps,
		reverseMs,
		pointMs,
		reverse: { mean: [...result.meanRgb], se: [...result.standardErrorRgb] },
		point: { mean: [...reference.mean], se: [...reference.se] },
		maxDiffJointSE,
		relativeDiff,
		matched,
	};
}

const comparisons: Comparison[] = [];
const footprintChecks: Record<string, { expected: number; areaM2: number; fraction: number; pieces: number }> = {};
const fallbacks: Record<string, { certified: boolean; reason: string | null }> = {};

// 1 · smooth pane: sun + sky, plus exact footprint clipping controls.
const smoothFixture = await buildFixture({ roughness: 0.04 });
try {
	const sheets = drainSteps(
		gatherSheetsSteps(smoothFixture.scene, [
			{ sourceId: smoothFixture.sun.sourceId },
			{ sourceId: smoothFixture.sky.sourceId },
		]),
	);
	const support = sheets.supports!.get(smoothFixture.panePath)!;
	assert.ok(support, 'pane support missing from shared discovery');
	const floorPath = smoothFixture.floorPath;
	const exactReceiver: ReverseGatherReceiver = {
		cellId: 'exact',
		occurrencePath: floorPath,
		normal: [0, 1, 0],
		triangles: [
			[[-2, 0, 2], [2, 0, 2], [2, 0, -2]],
			[[-2, 0, 2], [2, 0, -2], [-2, 0, -2]],
		],
		coveredAreaM2: 16,
	};
	const wallReceiver: ReverseGatherReceiver = {
		cellId: 'wall',
		occurrencePath: floorPath,
		normal: [0, 0, 1],
		triangles: [
			[[-1, 0.5, -0.6], [1, 0.5, -0.6], [1, 1.8, -0.6]],
			[[-1, 0.5, -0.6], [1, 1.8, -0.6], [-1, 1.8, -0.6]],
		],
		coveredAreaM2: 2.6,
	};
	const outsideReceiver: ReverseGatherReceiver = {
		cellId: 'outside',
		occurrencePath: floorPath,
		normal: [0, 1, 0],
		triangles: [
			[[2, 0, 2], [4, 0, 2], [4, 0, -2]],
			[[2, 0, 2], [4, 0, -2], [2, 0, -2]],
		],
		coveredAreaM2: 8,
	};
	footprintChecks.vertical = {
		expected: 1,
		...receiverSheetFootprintArea(exactReceiver, support.sheet, [0, 1, 0]),
	};
	footprintChecks.tiltedParallel = {
		expected: 1,
		...receiverSheetFootprintArea(exactReceiver, support.sheet, [0.36, 0.8, 0.48]),
	};
	footprintChecks.nonParallelWall = {
		expected: 0.75,
		...receiverSheetFootprintArea(wallReceiver, support.sheet, [0, 0.6, 0.8]),
	};
	footprintChecks.outside = {
		expected: 0,
		...receiverSheetFootprintArea(outsideReceiver, support.sheet, [0, 1, 0]),
	};
	for (const [name, check] of Object.entries(footprintChecks))
		assert.ok(
			Math.abs(check.areaM2 - check.expected) < 1e-8,
			`footprint ${name}: ${check.areaM2} vs ${check.expected}`,
		);
	comparisons.push(
		compareRow(
			'smooth-sun',
			smoothFixture.scene,
			floorPath,
			smoothFixture.panePath,
			[-0.75, -0.75],
			sheets,
			smoothFixture.sun,
			32,
			8,
			1234,
		),
	);
	comparisons.push(
		compareRow(
			'smooth-sky',
			smoothFixture.scene,
			floorPath,
			smoothFixture.panePath,
			[0.25, 0.25],
			sheets,
			smoothFixture.sky,
			65536,
			8,
			77,
		),
	);
	// Missing shared prefix (sheets discovered without sources) is refused.
	const unowned = drainSteps(gatherSheetsSteps(smoothFixture.scene));
	const missing = integrateReversePlanarGather({
		scene: smoothFixture.scene,
		receiver: integrateReceiverProbe(smoothFixture.scene, floorPath),
		sheets: unowned,
		sheetPath: smoothFixture.panePath,
		source: smoothFixture.sun,
		replicates: 2,
		samplesPerReplicate: 4,
		seed: 1,
	});
	fallbacks.missingSharedPrefix = { certified: missing.certified, reason: missing.reason };
	assert.equal(missing.reason, 'missing-shared-prefix');
} finally {
	void smoothFixture.scene;
}

// 2 · rough pane: production rough sheet scattering comparison.
const roughFixture = await buildFixture({ roughness: 0.3 });
try {
	const sheets = drainSteps(gatherSheetsSteps(roughFixture.scene, [{ sourceId: 'sun' }]));
	comparisons.push(
		compareRow(
			'rough-sun',
			roughFixture.scene,
			roughFixture.floorPath,
			roughFixture.panePath,
			[-0.75, -0.75],
			sheets,
			roughFixture.sun,
			64,
			8,
			4321,
			8,
		),
	);
} finally {
	void roughFixture.scene;
}

// 3 · blocker negative control refuses certification.
const blockedFixture = await buildFixture({ blocker: true });
try {
	const sheets = drainSteps(gatherSheetsSteps(blockedFixture.scene, [{ sourceId: 'sun' }]));
	const blocked = integrateReversePlanarGather({
		scene: blockedFixture.scene,
		receiver: integrateReceiverProbe(blockedFixture.scene, blockedFixture.floorPath),
		sheets,
		sheetPath: blockedFixture.panePath,
		source: blockedFixture.sun,
		replicates: 2,
		samplesPerReplicate: 4,
		seed: 1,
	});
	fallbacks.blocker = { certified: blocked.certified, reason: blocked.reason };
	assert.equal(blocked.certified, false);
	assert.equal(blocked.reason, 'scene-has-other-occurrences');
} finally {
	void blockedFixture.scene;
}

function integrateReceiverProbe(scene: OpticalScene, floorPath: string): ReverseGatherReceiver {
	return floorGeometryNear(scene, floorPath, 0, 0).receiver;
}

// 4 · production gather-block wiring: certified upper sky uses the reverse
// integral with zero ray queries and keeps each integrated payload; a blocker
// refuses certification and stays on the point gather route.
function productionCells(receiver: ReverseGatherReceiver): GatherCells {
	const corners: number[] = [];
	const areas: number[] = [];
	let total = 0;
	for (const [a, b, c] of receiver.triangles) {
		const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
		const ac: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
		const cross: Vec3 = [
			ab[1] * ac[2] - ab[2] * ac[1],
			ab[2] * ac[0] - ab[0] * ac[2],
			ab[0] * ac[1] - ab[1] * ac[0],
		];
		total += 0.5 * Math.hypot(cross[0], cross[1], cross[2]);
		areas.push(total);
		corners.push(...a, ...b, ...c);
	}
	return {
		count: 1,
		names: Uint32Array.of(123),
		starts: Uint32Array.of(0, receiver.triangles.length),
		corners: Float64Array.from(corners),
		areas: Float64Array.from(areas),
		frames: Float64Array.of(...receiver.normal, receiver.coveredAreaM2),
		material: Int32Array.of(0),
		materials: ['rev-floor-mat'],
		cellIds: [receiver.cellId],
		occurrencePaths: [receiver.occurrencePath],
	};
}

const production: Record<string, unknown> = {};
{
	const clean = await buildFixture({ roughness: 0.04 });
	try {
		const sheets = drainSteps(gatherSheetsSteps(clean.scene, [{ sourceId: 'sky' }]));
		const geometry = floorGeometryNear(clean.scene, clean.floorPath, 0, 0);
		const cells = productionCells(geometry.receiver);
		const blocks = openGatherBlocks(clean.scene, sheets, {
			cells,
			sources: [clean.sky],
			sheetCount: 1,
			air: {},
			seed: 123,
			receivers: new Map(),
			surfaces: new Map(),
		});
		const samples = 2048;
		const block = drainSteps(
			blocks.steps({ source: 0, from: 0, to: 1, samples, batches: GATHER_BATCHES, batch: null, visit: 0 }),
		);
		blocks.close();
		const mean: [number, number, number] = [0, 0, 0];
		for (let b = 0; b < GATHER_BATCHES; b++)
			for (let c = 0; c < 3; c++) mean[c]! += block.sums[(b * 1 + 0) * 3 + c]! / (samples * GATHER_BATCHES);
		const reference = pointGather(
			geometry.mesh,
			geometry.cell,
			geometry.binding,
			clean.scene,
			sheets,
			clean.sky,
			samples,
			GATHER_BATCHES,
			123,
		);
		let matched = true;
		for (let c = 0; c < 3; c++) {
			const scale = Math.max(Math.abs(reference.mean[c]!), 1e-9);
			if (Math.abs(mean[c]! - reference.mean[c]!) > 4 * reference.se[c]! + 0.06 * scale) matched = false;
		}
		assert.equal(block.work.queries, 0, 'certified reverse gather still cast rays');
		assert.ok(block.cells.length > 0, 'reverse gather kept no payload');
		assert.ok(matched, 'production reverse sky did not match point reference');
		production.certifiedSky = {
			queries: block.work.queries,
			keptPayloads: block.cells.length,
			samplesPerBatch: samples,
			batches: GATHER_BATCHES,
			mean: mean.map((v) => Number(v.toFixed(6))),
			pointMean: reference.mean.map((v) => Number(v.toFixed(6))),
			matched,
		};
	} finally {
		void clean.scene;
	}
	const blocked = await buildFixture({ roughness: 0.04, blocker: true });
	try {
		const sheets = drainSteps(gatherSheetsSteps(blocked.scene, [{ sourceId: 'sky' }]));
		const geometry = floorGeometryNear(blocked.scene, blocked.floorPath, 0, 0);
		const blocks = openGatherBlocks(blocked.scene, sheets, {
			cells: productionCells(geometry.receiver),
			sources: [blocked.sky],
			sheetCount: 1,
			air: {},
			seed: 123,
			receivers: new Map(),
			surfaces: new Map(),
		});
		const block = drainSteps(
			blocks.steps({ source: 0, from: 0, to: 1, samples: 16, batches: GATHER_BATCHES, batch: null, visit: 0 }),
		);
		blocks.close();
		assert.ok(block.work.queries > 0, 'blocked scene did not fall back to point queries');
		production.blockedFallback = { queries: block.work.queries };
	} finally {
		void blocked.scene;
	}
}

const result = {
	contract: 'g4-cp3c2-reverse-gather-evidence/v1',
	commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
	comparisons,
	footprintChecks,
	fallbacks,
	production,
	limitations: [
		'Certified path requires a flat receiver cell, one flat thin sheet and no other scene occurrence, fog, rect emitter or distant cloud shadow; other cases return certified=false for the general gather route.',
		'Source direction, rough-sheet scatter and hero wavelength remain sampled; receiver area is integrated exactly in the receiver plane.',
		'Production gather-block wiring integrates certified upper-sky direct gathers over a flat upward receiver and preserves each integrated spectral payload; distant sources stay on the point route where eye-path shown radiance is a separate term, and blocked, foggy, rough-sky, tilted or multi-occurrence scenes remain on the general route.',
		'Reflected gather and general residuals are untouched.',
	],
};
writeFileSync(
	new URL('./c2-reverse-result.json', import.meta.url),
	`${JSON.stringify(result, null, 2)}\n`,
);
console.log(
	JSON.stringify(
		{
			comparisons: comparisons.map((row) => ({
				case: row.case,
				certified: row.certified,
				prefixId: row.prefixId,
				samples: row.samplesPerReplicate,
				scatterSamples: row.scatterSamples,
				footprintOverlaps: row.footprintOverlaps,
				reverseMs: Number(row.reverseMs.toFixed(2)),
				pointMs: Number(row.pointMs.toFixed(2)),
				reverseMean: row.reverse.mean.map((v) => Number(v.toFixed(6))),
				pointMean: row.point.mean.map((v) => Number(v.toFixed(6))),
				maxDiffJointSE: Number(row.maxDiffJointSE.toFixed(2)),
				relativeDiff: row.relativeDiff.map((v) => Number(v.toFixed(4))),
				matched: row.matched,
			})),
			footprintChecks,
			fallbacks,
			production,
		},
		null,
		2,
	),
);
