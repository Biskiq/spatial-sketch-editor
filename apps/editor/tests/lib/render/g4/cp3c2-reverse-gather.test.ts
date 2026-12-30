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
	certifyReverseGather,
	openReverseGather,
	receiverSheetFootprintArea,
	reverseGatherReplicates,
	type ReverseGatherReceiver,
} from '$lib/render/g4/reverse-planar-gather';
import { freezeReverseGatherSteps } from '$lib/render/g4/reverse-gather-dispatch';
import { reverseReceiverOf } from '$lib/render/g4/gather-block';
import { planarPrefixId } from '$lib/render/g4/planar-support';
import { holedPane } from '../optics/flat-sheet-cover.fixture';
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
		readonly extra?: 'blocker' | 'aside' | 'above';
		readonly opening?: true;
	} = {},
): Promise<Fixture> {
	const read = createOpticalCapture();
	const roots: Mesh[] = [];
	const paneMat = stableMaterial(
		createThinPaneMaterial({ colour: '#f0f0f0', roughness: options.roughness ?? 0.04 }).material,
		'rev-pane-mat',
	);
	const pane = new Mesh(
		options.opening
			? holedPane(-0.4, 0, -0.4, 0.2)
			: new PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
		paneMat,
	);
	pane.position.set(options.paneX ?? 0, 1.5, 0);
	pane.uuid = 'pane';
	pane.updateMatrixWorld(true);
	const floorMat = stableMaterial(new MeshStandardMaterial({ side: FrontSide }), 'rev-floor-mat');
	const floor = new Mesh(new PlaneGeometry(2, 2), floorMat);
	floor.position.set(0, 0, 0);
	floor.rotation.set(-Math.PI / 2, 0, 0);
	floor.uuid = 'floor';
	floor.updateMatrixWorld(true);
	roots.push(pane, floor);
	const at = { blocker: [0, 0.75, 0], aside: [0.9, 0.75, 0.9], above: [0.9, 3.5, 1.2] } as const;
	if (options.extra) {
		const extra = new Mesh(
			new PlaneGeometry(0.2, 0.2),
			stableMaterial(new MeshStandardMaterial({ side: FrontSide }), 'rev-blocker-mat'),
		);
		const [x, y, z] = at[options.extra];
		extra.position.set(x, y, z);
		extra.rotation.set(-Math.PI / 2, 0, 0);
		extra.uuid = 'blocker';
		extra.updateMatrixWorld(true);
		roots.push(extra);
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

/** Two estimates of one irradiance agree within five joint standard errors. */
function expectMatch(
	reverse: readonly (readonly [number, number, number])[],
	reference: ReturnType<typeof pointGather>,
): void {
	const n = reverse.length;
	for (let c = 0; c < 3; c++) {
		const mean = reverse.reduce((sum, rep) => sum + rep[c]!, 0) / n;
		const se = Math.sqrt(reverse.reduce((sum, rep) => sum + (rep[c]! - mean) ** 2, 0) / (n * (n - 1)));
		expect(mean).toBeGreaterThan(0);
		expect(Math.abs(mean - reference.mean[c]!)).toBeLessThanOrEqual(
			5 * Math.hypot(se, reference.se[c]!),
		);
	}
}

const sheetsOf = (scene: OpticalScene, ...sourceIds: string[]) =>
	drainSteps(gatherSheetsSteps(scene, sourceIds.map((sourceId) => ({ sourceId }))));

const FLOOR = [-1, 0, 1, 1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, -1, 0, -1];
const oneCell = (floorPath: string): GatherCells => ({
	count: 1,
	names: Uint32Array.of(123),
	starts: Uint32Array.of(0, 2),
	corners: Float64Array.from(FLOOR),
	areas: Float64Array.of(2, 4),
	frames: Float64Array.of(0, 1, 0, 4),
	material: Int32Array.of(0),
	materials: ['rev-floor-mat'],
	occurrence: Int32Array.of(0),
	occurrences: [floorPath],
});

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

	it('matches the point gather for a distant source, and names its shared prefix', async () => {
		const { scene, floorPath, panePath, sun } = await buildFixture();
		const sheets = sheetsOf(scene, 'sun');
		const found = certifyReverseGather(openReverseGather({ scene }, sheets), sun, floorReceiver(floorPath));
		if (!found.certified) throw new Error(found.reason);
		expect(found.prefixIds).toEqual([planarPrefixId('sun', panePath)]);
		const options = { replicates: 8, samples: 64, seed: 1234 };
		const reverse = reverseGatherReplicates(found, sun, options);
		expect(reverseGatherReplicates(found, sun, options)).toEqual(reverse);
		expectMatch(reverse, pointGather(scene, sheets, sun, 4096, 8, 1234));
	});

	it('matches the point gather for a sky with a narrow bright cap', async () => {
		const { scene, floorPath, sky } = await buildFixture();
		const sheets = sheetsOf(scene, 'sky');
		const found = certifyReverseGather(openReverseGather({ scene }, sheets), sky, floorReceiver(floorPath));
		if (!found.certified) throw new Error(found.reason);
		expectMatch(
			reverseGatherReplicates(found, sky, { replicates: 16, samples: 4096, seed: 77 }),
			pointGather(scene, sheets, sky, 4096, 16, 77),
		);
	}, 60_000);

	it('leaves the light of a pane with an opening to the photons, on every route', async () => {
		const { scene, floorPath, sun, sky } = await buildFixture({ opening: true });
		const sheets = sheetsOf(scene, 'sun', 'sky');
		// No sheet is found, so nothing is taken from the general sampler either.
		expect(sheets.byPath.size).toBe(0);
		expect(sheets.apertures!.prefixes.size).toBe(0);
		for (const source of [sun, sky])
			expect(certifyReverseGather(openReverseGather({ scene }, sheets), source, floorReceiver(floorPath))).toEqual({
				certified: false,
				reason: 'no-sheet-in-reach',
			});
	});

	it('certifies up to the roughness that the sheet law calls smooth and no further', async () => {
		for (const [roughness, reason] of [
			[0.03, null],
			[0.04, null],
			[0.045, null],
			[0.0451, 'sheet-not-smooth'],
			[0.05, 'sheet-not-smooth'],
			[0.3, 'sheet-not-smooth'],
		] as const) {
			const { scene, floorPath, sun } = await buildFixture({ roughness });
			const found = certifyReverseGather(
				openReverseGather({ scene }, sheetsOf(scene, 'sun')),
				sun,
				floorReceiver(floorPath),
			);
			expect(found.certified ? null : found.reason).toBe(reason);
		}
	});

	it('proves the beam of a disc clear of what stands beside it, and refuses what is in it', async () => {
		for (const [extra, reason] of [
			['aside', null],
			['blocker', 'beam-not-clear'],
			// Between the pane and the sun: no segment to the receiver meets it.
			['above', 'beam-not-clear'],
		] as const) {
			const { scene, floorPath, sun, sky } = await buildFixture({ extra });
			const sheets = sheetsOf(scene, 'sun', 'sky');
			const ctx = openReverseGather({ scene }, sheets);
			const found = certifyReverseGather(ctx, sun, floorReceiver(floorPath));
			expect([extra, found.certified ? null : found.reason]).toEqual([extra, reason]);
			// The sky comes from everywhere, so whatever else stands in the scene may hide some of it.
			expect(certifyReverseGather(ctx, sky, floorReceiver(floorPath))).toMatchObject({
				reason: 'sky-beam-unbounded',
			});
			if (found.certified)
				expectMatch(
					reverseGatherReplicates(found, sun, { replicates: 8, samples: 64, seed: 5 }),
					pointGather(scene, sheets, sun, 4096, 8, 5),
				);
		}
	});

	it('refuses fog, cloud, missing prefixes and cells that no sheet can light', async () => {
		const { scene, floorPath, sun } = await buildFixture();
		const sheets = sheetsOf(scene, 'sun');
		const floor = floorReceiver(floorPath);
		const reasonOf = (...args: Parameters<typeof certifyReverseGather>) => {
			const found = certifyReverseGather(...args);
			return found.certified ? null : found.reason;
		};
		const open = openReverseGather({ scene }, sheets);
		expect(reasonOf({ ...open, fog: [{}] as never }, sun, floor)).toBe('heterogeneous-medium');
		expect(reasonOf({ ...open, weather: {} as never }, { ...sun, cloud: true } as never, floor)).toBe(
			'heterogeneous-medium',
		);
		expect(reasonOf(openReverseGather({ scene }, sheetsOf(scene)), sun, floor)).toBe('missing-shared-prefix');
		expect(reasonOf(open, sun, floorReceiver(floorPath, { cx: 6 }))).toBe('no-sheet-in-reach');
	});

	it('gives every cell one owner before drawing, and keeps the controls free of the integral', async () => {
		const { scene, floorPath, sun, sky } = await buildFixture();
		const sheets = sheetsOf(scene, 'sun', 'sky');
		const cells = oneCell(floorPath);
		const freeze = (mode: 'incumbent' | 'resident-stochastic' | 'resident-integrated', all: boolean, deviceGather = false) =>
			drainSteps(
				freezeReverseGatherSteps({
					mode,
					deviceGather,
					sources: [sun, sky],
					count: 1,
					receiver: (i) => reverseReceiverOf(cells, i),
					open: () => openReverseGather({ scene }, sheets),
					...(all ? { admitted: new Set(['distant', 'sky'] as const) } : {}),
				}),
			);
		for (const mode of ['incumbent', 'resident-stochastic'] as const)
			expect(freeze(mode, true)).toMatchObject({
				rows: [],
				excluded: [{ reason: 'control-mode' }, { reason: 'control-mode' }],
			});
		// Production holds what the paired comparison decided.
		expect(freeze('resident-integrated', false)).toMatchObject({
			rows: [{ source: 0 }],
			excluded: [{ source: 1, reason: 'not-admitted' }],
		});
		// Where the GPU gathers, this thread computes the sun's own cells and leaves it the rest.
		expect(freeze('resident-integrated', true, true)).toMatchObject({
			rows: [{ source: 0 }],
			excluded: [{ source: 1, reason: 'device-gather' }],
		});
		const table = freeze('resident-integrated', true);
		expect(table.rows.map(({ source, cells: own }) => [source, [...own]])).toEqual([
			[0, [0]],
			[1, [0]],
		]);
		const setup: GatherSetup = {
			cells,
			sources: [sun, sky],
			sheetCount: 1,
			air: {},
			seed: 123,
			receivers: new Map(),
			surfaces: new Map(),
		};
		const gather = (reverse: typeof table | null, source: number) => {
			const blocks = openGatherBlocks(scene, sheets, { ...setup, ...(reverse ? { reverse } : {}) });
			const samples = 2048;
			const block = drainSteps(
				blocks.steps({ source, from: 0, to: 1, samples, batches: GATHER_BATCHES, batch: null, visit: 0 }),
			);
			blocks.close();
			const reps = Array.from({ length: GATHER_BATCHES }, (_, b) =>
				[0, 1, 2].map((c) => block.sums[3 * b + c]! / samples),
			) as unknown as [number, number, number][];
			return { reps, queries: block.work.queries, block };
		};
		for (const source of [0, 1]) {
			const owned = gather(table, source);
			const points = gather(null, source);
			expect(owned.queries).toBe(0);
			expect(points.queries).toBeGreaterThan(0);
			const n = GATHER_BATCHES;
			const mean = [0, 1, 2].map((c) => points.reps.reduce((sum, r) => sum + r[c]!, 0) / n);
			const se = [0, 1, 2].map((c) =>
				Math.sqrt(points.reps.reduce((sum, r) => sum + (r[c]! - mean[c]!) ** 2, 0) / (n * (n - 1))),
			);
			expectMatch(owned.reps, { mean, se } as never);
		}
	}, 60_000);

	it('will not compute a cell whose proof is gone', async () => {
		const [clear, blocked] = [await buildFixture(), await buildFixture({ extra: 'blocker' })];
		const cells = oneCell(clear.floorPath);
		const table = {
			contract: 'g4-reverse-gather-dispatch/v1' as const,
			rows: [{ source: 0, cells: Uint32Array.of(0) }],
			excluded: [],
		};
		const blocks = openGatherBlocks(blocked.scene, sheetsOf(blocked.scene, 'sun'), {
			cells,
			sources: [blocked.sun],
			sheetCount: 1,
			air: {},
			seed: 1,
			receivers: new Map(),
			surfaces: new Map(),
			reverse: table,
		});
		expect(() =>
			drainSteps(blocks.steps({ source: 0, from: 0, to: 1, samples: 4, batches: 1, batch: null, visit: 0 })),
		).toThrow('reverse-gather-dispatch-mismatch');
	});
});
