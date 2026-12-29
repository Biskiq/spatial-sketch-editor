import { FrontSide, Mesh, MeshStandardMaterial, PlaneGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { OpticalScene } from '$lib/render/optics/scene';
import { drainSteps } from '$lib/render/optics/cooperative';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { admitForwardSources } from '$lib/render/g4/forward-source-admission';
import {
	GATHER_BATCHES,
	openGatherBlocks,
	type GatherCells,
	type GatherSetup,
} from '$lib/render/g4/gather-block';
import {
	gatherCell,
	gatherSheetsSteps,
	gatherStream,
	newGatherWork,
	type DistantSource,
	type GatherSheets,
	type GatheredSource,
} from '$lib/render/g4/receiver-gather';

type SkySource = Extract<GatheredSource, { readonly kind: 'sky' }>;
import {
	integrateReversePlanarGather,
	receiverSheetFootprintArea,
	type ReverseGatherReceiver,
} from '$lib/render/g4/reverse-planar-gather';
import { planarPrefixId } from '$lib/render/g4/planar-support';
import { DEFAULT_SPECTRAL_BASIS, SPECTRAL_MEASURE_TAG } from '$lib/render/g4/spectral-contract';
import { projectSpectralBundle } from '$lib/render/g4/wavelength-lanes';

const EPOCH = { project: 'rev', source: 1, assets: 0, acceptance: 1 };

type Fixture = {
	readonly scene: OpticalScene;
	readonly panePath: string;
	readonly floorPath: string;
	readonly sun: DistantSource;
	readonly sky: SkySource;
};

function stableMaterial<T extends { readonly uuid: string }>(material: T, uuid: string): T {
	(material as { uuid: string }).uuid = uuid;
	return material;
}

function skySource(): SkySource {
	const columns = 8;
	const rows = 4;
	const rgb = new Array<number>(columns * rows * 3).fill(0);
	// Rows 0..1 are the upper sky (y > 0); rows 2..3 are dark ground.
	for (let row = 0; row < 2; row++) {
		for (let col = 0; col < columns; col++) {
			const value = row === 0 && col === 2 ? 8 : 0.4;
			const at = (row * columns + col) * 3;
			rgb[at] = value;
			rgb[at + 1] = value;
			rgb[at + 2] = value;
		}
	}
	const admitted = admitForwardSources([
		{
			kind: 'sky',
			sourceId: 'sky',
			field: { kind: 'lat-long-grid', columns, rows, rgb },
		},
	]).admitted[0];
	return admitted as SkySource;
}

async function buildFixture(
	options: {
		readonly roughness?: number;
		readonly paneX?: number;
		readonly extra?: 'blocker' | 'sheet';
	} = {},
): Promise<Fixture> {
	const read = createOpticalCapture();
	const roots: Mesh[] = [];
	const paneMat = stableMaterial(
		createThinPaneMaterial({ colour: '#f0f0f0', roughness: options.roughness ?? 0.04 }).material,
		'rev-pane-mat',
	);
	const pane = new Mesh(new PlaneGeometry(1, 1), paneMat);
	pane.position.set(options.paneX ?? 0, 1.5, 0);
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
	if (options.extra === 'blocker') {
		const blockerMat = stableMaterial(new MeshStandardMaterial({ side: FrontSide }), 'rev-blocker-mat');
		const blocker = new Mesh(new PlaneGeometry(0.2, 0.2), blockerMat);
		blocker.position.set(0, 0.75, 0);
		blocker.rotation.set(-Math.PI / 2, 0, 0);
		blocker.uuid = 'blocker';
		blocker.updateMatrixWorld(true);
		roots.push(blocker);
	}
	if (options.extra === 'sheet') {
		const secondMat = stableMaterial(
			createThinPaneMaterial({ colour: '#f0f0f0', roughness: 0.04 }).material,
			'rev-pane-2-mat',
		);
		const second = new Mesh(new PlaneGeometry(1, 1), secondMat);
		second.position.set(1.4, 1.5, 0);
		second.rotation.set(-Math.PI / 2, 0, 0);
		second.uuid = 'pane-2';
		second.updateMatrixWorld(true);
		roots.push(second);
	}
	const captured = await read(roots, EPOCH, null);
	const scene = new OpticalScene();
	expect(scene.install(captured.update).status).toBe('installed');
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

function floorReceiver(
	occurrencePath: string,
	options: { readonly cx?: number; readonly cz?: number; readonly width?: number; readonly depth?: number } = {},
): ReverseGatherReceiver {
	const [cx, cz, width, depth] = [
		options.cx ?? 0,
		options.cz ?? 0,
		options.width ?? 2,
		options.depth ?? 2,
	];
	const [x0, x1, z0, z1] = [cx - width / 2, cx + width / 2, cz - depth / 2, cz + depth / 2];
	const a: Vec3 = [x0, 0, z1];
	const b: Vec3 = [x1, 0, z1];
	const c: Vec3 = [x1, 0, z0];
	const d: Vec3 = [x0, 0, z0];
	return {
		cellId: 'floor-cell',
		occurrencePath,
		normal: [0, 1, 0],
		triangles: [
			[a, b, c],
			[a, c, d],
		],
		coveredAreaM2: width * depth,
	};
}

function wallReceiver(occurrencePath: string): ReverseGatherReceiver {
	const [x0, x1, y0, y1, z] = [-1, 1, 0.5, 1.8, -0.6];
	const a: Vec3 = [x0, y0, z];
	const b: Vec3 = [x1, y0, z];
	const c: Vec3 = [x1, y1, z];
	const d: Vec3 = [x0, y1, z];
	return {
		cellId: 'wall-cell',
		occurrencePath,
		normal: [0, 0, 1],
		triangles: [
			[a, b, c],
			[a, c, d],
		],
		coveredAreaM2: (x1 - x0) * (y1 - y0),
	};
}

function pointGather(
	scene: OpticalScene,
	sheets: GatherSheets,
	source: GatheredSource,
	samples: number,
	replicates: number,
	seed: number,
): { readonly mean: readonly [number, number, number]; readonly se: readonly [number, number, number] } {
	const cell = {
		normal: [0, 1, 0] as [number, number, number],
		corners: [
			[-1, 0, 1],
			[1, 0, 1],
			[1, 0, -1],
			[-1, 0, 1],
			[1, 0, -1],
			[-1, 0, -1],
		] as [number, number, number][],
		cumulativeArea: Float64Array.of(2, 4),
	};
	const reps: [number, number, number][] = [];
	for (let r = 0; r < replicates; r++) {
		const sum: [number, number, number] = [0, 0, 0];
		gatherCell(
			{ scene },
			sheets,
			source,
			cell,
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

function expectMatch(
	actual: { readonly meanRgb: readonly [number, number, number]; readonly standardErrorRgb: readonly [number, number, number] },
	reference: { readonly mean: readonly [number, number, number]; readonly se: readonly [number, number, number] },
	relativeTolerance: number,
): void {
	for (let c = 0; c < 3; c++) {
		const joint = Math.hypot(actual.standardErrorRgb[c]!, reference.se[c]!);
		const scale = Math.max(Math.abs(reference.mean[c]!), 1e-9);
		expect(Math.abs(actual.meanRgb[c]! - reference.mean[c]!)).toBeLessThanOrEqual(
			5 * joint + relativeTolerance * scale,
		);
	}
}

describe('CP3C.2 reverse integrated direct gather', () => {
	it('clips the exact receiver footprint against the shared sheet support', async () => {
		const fixture = await buildFixture();
		try {
			const sheets = drainSteps(gatherSheetsSteps(fixture.scene, [{ sourceId: 'sun' }]));
			const support = sheets.supports!.get(fixture.panePath)!;
			expect(support).toBeDefined();
			// A pane 1 m above a 2 m floor: the vertical footprint is the 1 m pane.
			const vertical = receiverSheetFootprintArea(
				floorReceiver(fixture.floorPath),
				support.sheet,
				[0, 1, 0],
			);
			expect(vertical.areaM2).toBeCloseTo(1, 10);
			expect(vertical.fraction).toBeCloseTo(0.25, 10);
			expect(vertical.pieces).toBeGreaterThan(0);
			// Parallel planes under an oblique distant direction: pure translation, unit area Jacobian.
			const sunny = receiverSheetFootprintArea(
				floorReceiver(fixture.floorPath, { width: 4, depth: 4 }),
				support.sheet,
				[0.36, 0.8, 0.48],
			);
			expect(sunny.areaM2).toBeCloseTo(1, 9);
			expect(sunny.fraction).toBeCloseTo(1 / 16, 9);
			// Non-parallel receiver: area Jacobian |n_sheet·d| / |n_receiver·d| = 0.6 / 0.8.
			const wall = receiverSheetFootprintArea(wallReceiver(fixture.floorPath), support.sheet, [0, 0.6, 0.8]);
			expect(wall.areaM2).toBeCloseTo(0.75, 9);
			// A thin sliver crossing one pane edge keeps only the overlapping part.
			const clipped = receiverSheetFootprintArea(
				floorReceiver(fixture.floorPath, { cx: 0.9 }),
				support.sheet,
				[0, 1, 0],
			);
			expect(clipped.areaM2).toBeCloseTo(0.6, 9);
			expect(clipped.fraction).toBeCloseTo(0.15, 9);
			// Receiver entirely outside the mapped support has zero footprint.
			const outside = receiverSheetFootprintArea(
				floorReceiver(fixture.floorPath, { cx: 3 }),
				support.sheet,
				[0, 1, 0],
			);
			expect(outside.areaM2).toBe(0);
			expect(outside.fraction).toBe(0);
		} finally {
			void fixture.scene;
		}
	});

	it('matches the production point gather for a distant source through a smooth sheet', async () => {
		const fixture = await buildFixture({ roughness: 0.04 });
		try {
			const sheets = drainSteps(gatherSheetsSteps(fixture.scene, [{ sourceId: 'sun' }]));
			const result = integrateReversePlanarGather({
				scene: fixture.scene,
				receiver: floorReceiver(fixture.floorPath),
				sheets,
				sheetPath: fixture.panePath,
				source: fixture.sun,
				replicates: 8,
				samplesPerReplicate: 32,
				seed: 1234,
			});
			expect(result.certified).toBe(true);
			expect(result.reason).toBeNull();
			expect(result.prefixId).toBe(planarPrefixId('sun', fixture.panePath));
			expect(result.footprintOverlaps).toBeGreaterThan(0);
			expect(result.meanRgb[0]).toBeGreaterThan(0);
			const reference = pointGather(fixture.scene, sheets, fixture.sun, 32, 8, 1234);
			expectMatch(result, reference, 0.01);
			// Repeated calls are deterministic.
			const again = integrateReversePlanarGather({
				scene: fixture.scene,
				receiver: floorReceiver(fixture.floorPath),
				sheets,
				sheetPath: fixture.panePath,
				source: fixture.sun,
				replicates: 8,
				samplesPerReplicate: 32,
				seed: 1234,
			});
			expect(again.replicateRgb).toEqual(result.replicateRgb);
		} finally {
			void fixture.scene;
		}
	});

	it('matches the point gather for a rough sheet via production sheet scattering', async () => {
		const fixture = await buildFixture({ roughness: 0.3 });
		try {
			const sheets = drainSteps(gatherSheetsSteps(fixture.scene, [{ sourceId: 'sun' }]));
			const result = integrateReversePlanarGather({
				scene: fixture.scene,
				receiver: floorReceiver(fixture.floorPath),
				sheets,
				sheetPath: fixture.panePath,
				source: fixture.sun,
				replicates: 8,
				samplesPerReplicate: 64,
				roughScatterDraws: 8,
				seed: 4321,
			});
			expect(result.certified).toBe(true);
			expect(result.scatterSamples).toBe(8 * 64 * 8);
			expect(result.meanRgb[0]).toBeGreaterThan(0);
			const reference = pointGather(fixture.scene, sheets, fixture.sun, 64, 8, 4321);
			expectMatch(result, reference, 0.02);
		} finally {
			void fixture.scene;
		}
	}, 120_000);

	it('splits sky emission into halo and even parts and matches the point gather', async () => {
		const fixture = await buildFixture({ roughness: 0.04 });
		try {
			const sheets = drainSteps(
				gatherSheetsSteps(fixture.scene, [{ sourceId: 'sky' }]),
			);
			const result = integrateReversePlanarGather({
				scene: fixture.scene,
				receiver: floorReceiver(fixture.floorPath),
				sheets,
				sheetPath: fixture.panePath,
				source: fixture.sky,
				replicates: 8,
				samplesPerReplicate: 2048,
				seed: 77,
			});
			expect(result.certified).toBe(true);
			expect(result.prefixId).toBe(planarPrefixId('sky', fixture.panePath));
			expect(result.meanRgb[0]).toBeGreaterThan(0);
			const reference = pointGather(fixture.scene, sheets, fixture.sky, 2048, 8, 77);
			expectMatch(result, reference, 0.03);
		} finally {
			void fixture.scene;
		}
	}, 120_000);

	it('falls back on blockers, extra sheets, missing shared prefixes and unowned sources', async () => {
		const blocked = await buildFixture({ extra: 'blocker' });
		try {
			const sheets = drainSteps(gatherSheetsSteps(blocked.scene, [{ sourceId: 'sun' }]));
			const result = integrateReversePlanarGather({
				scene: blocked.scene,
				receiver: floorReceiver(blocked.floorPath),
				sheets,
				sheetPath: blocked.panePath,
				source: blocked.sun,
				replicates: 2,
				samplesPerReplicate: 4,
				seed: 1,
			});
			expect(result).toMatchObject({
				certified: false,
				reason: 'scene-has-other-occurrences',
				fallbackDraws: 1,
			});
			expect(result.meanRgb).toEqual([0, 0, 0]);
		} finally {
			void blocked.scene;
		}
		const twoSheets = await buildFixture({ extra: 'sheet' });
		try {
			const sheets = drainSteps(gatherSheetsSteps(twoSheets.scene, [{ sourceId: 'sun' }]));
			// Each shared source -> sheet prefix appears once; the reverse kernel does
			// not claim either sheet while a second occurrence could occlude it.
			const owned = [...sheets.apertures!.prefixes.values()]
				.filter((prefix) => prefix.sourceId === 'sun' && prefix.sheetPath)
				.map((prefix) => prefix.sheetPath);
			expect(new Set(owned).size).toBe(owned.length);
			expect(owned.length).toBe(2);
			const result = integrateReversePlanarGather({
				scene: twoSheets.scene,
				receiver: floorReceiver(twoSheets.floorPath),
				sheets,
				sheetPath: twoSheets.panePath,
				source: twoSheets.sun,
				replicates: 2,
				samplesPerReplicate: 4,
				seed: 1,
			});
			expect(result.reason).toBe('scene-has-other-occurrences');
		} finally {
			void twoSheets.scene;
		}
		const clean = await buildFixture();
		try {
			// Sheets without source prefixes are not owned by the source.
			const unowned = drainSteps(gatherSheetsSteps(clean.scene));
			const result = integrateReversePlanarGather({
				scene: clean.scene,
				receiver: floorReceiver(clean.floorPath),
				sheets: unowned,
				sheetPath: clean.panePath,
				source: clean.sun,
				replicates: 2,
				samplesPerReplicate: 4,
				seed: 1,
			});
			expect(result).toMatchObject({ certified: false, reason: 'missing-shared-prefix' });
		} finally {
			void clean.scene;
		}
	});

	it('production gather-block uses the certified reverse integral for upper sky and falls back on a blocker', async () => {
		const fixture = await buildFixture({ roughness: 0.04 });
		try {
			const sheets = drainSteps(gatherSheetsSteps(fixture.scene, [{ sourceId: 'sky' }]));
			const cells: GatherCells = {
				count: 1,
				names: Uint32Array.of(123),
				starts: Uint32Array.of(0, 2),
				corners: Float64Array.from([
					-1, 0, 1, 1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, -1, 0, -1,
				]),
				areas: Float64Array.of(2, 4),
				frames: Float64Array.of(0, 1, 0, 4),
				material: Int32Array.of(0),
				materials: ['rev-floor-mat'],
				cellIds: ['floor-cell'],
				occurrencePaths: [fixture.floorPath],
			};
			const setup: GatherSetup = {
				cells,
				sources: [fixture.sky],
				sheetCount: 1,
				air: {},
				seed: 123,
				receivers: new Map(),
				surfaces: new Map(),
			};
			const blocks = openGatherBlocks(fixture.scene, sheets, setup);
			const samples = 2048;
			const block = drainSteps(
				blocks.steps({ source: 0, from: 0, to: 1, samples, batches: GATHER_BATCHES, batch: null, visit: 0 }),
			);
			blocks.close();
			expect(block.work.queries).toBe(0);
			expect(block.cells.length).toBeGreaterThan(0);
			const mean: [number, number, number] = [0, 0, 0];
			for (let b = 0; b < GATHER_BATCHES; b++)
				for (let c = 0; c < 3; c++) mean[c]! += block.sums[(b * 1 + 0) * 3 + c]! / (samples * GATHER_BATCHES);
			const reference = pointGather(fixture.scene, sheets, fixture.sky, samples, GATHER_BATCHES, 123);
			expect(mean[0]).toBeGreaterThan(0);
			for (let c = 0; c < 3; c++) {
				const scale = Math.max(Math.abs(reference.mean[c]!), 1e-9);
				expect(Math.abs(mean[c]! - reference.mean[c]!)).toBeLessThanOrEqual(
					4 * reference.se[c]! + 0.06 * scale,
				);
			}
		} finally {
			void fixture.scene;
		}
		const blocked = await buildFixture({ roughness: 0.04, extra: 'blocker' });
		try {
			const sheets = drainSteps(gatherSheetsSteps(blocked.scene, [{ sourceId: 'sky' }]));
			const cells: GatherCells = {
				count: 1,
				names: Uint32Array.of(123),
				starts: Uint32Array.of(0, 2),
				corners: Float64Array.from([
					-1, 0, 1, 1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, -1, 0, -1,
				]),
				areas: Float64Array.of(2, 4),
				frames: Float64Array.of(0, 1, 0, 4),
				material: Int32Array.of(0),
				materials: ['rev-floor-mat'],
				cellIds: ['floor-cell'],
				occurrencePaths: [blocked.floorPath],
			};
			const blocks = openGatherBlocks(blocked.scene, sheets, {
				cells,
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
			expect(block.work.queries).toBeGreaterThan(0);
		} finally {
			void blocked.scene;
		}
	});

	it('integrates a footprint outside the sheet to zero without falling back', async () => {
		const fixture = await buildFixture();
		try {
			const sheets = drainSteps(gatherSheetsSteps(fixture.scene, [{ sourceId: 'sun' }]));
			const result = integrateReversePlanarGather({
				scene: fixture.scene,
				receiver: floorReceiver(fixture.floorPath, { cx: 3 }),
				sheets,
				sheetPath: fixture.panePath,
				source: fixture.sun,
				replicates: 2,
				samplesPerReplicate: 4,
				seed: 1,
			});
			expect(result.certified).toBe(true);
			expect(result.footprintOverlaps).toBe(0);
			expect(result.meanRgb).toMatchObject([0, 0, 0]);
		} finally {
			void fixture.scene;
		}
	});
});
