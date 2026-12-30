/** G4 WS9 · the light that receivers gather, sampled on the GPU with the CPU's own draws. */
import {
	GATHER_BATCHES,
	LIT_PHOTONS,
	isSampledWhereSeen,
	openGatherBlocks,
	type GatherBlock,
	type GatherRequest,
	type GatherSamples,
} from '../g4/gather-block';
import { createKeptLit } from '../g4/kept-lit';
import { matteResponseOf } from '../g4/matte-response';
import { U_BAND_STRIDE } from '../g4/u-receiver-table';
import {
	AIMED_DRAWS,
	AIMED_MARGIN,
	FLAT_SOLID_ANGLE,
	gatherSheetsSteps,
	LATTICE,
	MAX_SHEETS,
	newGatherWork,
	sampleDistant,
	skySplit,
	type GatheredSource,
	type GatherSheets,
} from '../g4/receiver-gather';
import type { GatherHelper } from '../g4/gathered-light';
import { CANDIDATES, JOIN_DRAWS, RARE_SHARE, type LitPoints } from '../g4/reflected-gather';
import {
	GATHERED_PLANE,
	type GatheredNotes,
	type GatheredPlanes,
	type PhotonHelp,
} from '../g4/solve-help';
import { DEFAULT_SPECTRAL_BASIS, SPECTRAL_MEASURE_TAG } from '../g4/spectral-contract';
import { SPECTRAL_BUNDLE_LANES, WAVELENGTH_NODES, wavelengthTables } from '../g4/wavelength-lanes';
import { coneSolidAngle } from '../emitters/sampling';
import { airRows } from '../gpu-view/air-pack';
import { MAP_READ, USAGE, type GpuBuffer, type GpuDevice } from '../gpu-view/device';
import { letGo } from '../gpu-view/let-go';
import { packScene, type PackedScene } from '../gpu-view/scene-pack';
import type { OpticalCapacity } from '../optics/capacity';
import {
	createKeptGather,
	describeSkies,
	skyEvidenceWords,
	type GatherGrid,
	type SkyGather,
} from './kept-gather';
import { yieldBehind } from '../optics/yield';
import { addOwnedSteps, ownedCellsOf, ownedSeedSteps, writeOwnedSeeds } from './owned-gather';
import { packPhotonMaterialsSteps, photonRefusal, Rows } from './photon-pack';
import {
	createRecordRunner,
	type RecordSession,
	type RecordStatus,
	type RecordTask,
} from './record-runner';
import {
	GATHER_ASKED,
	GATHER_RECORD,
	GATHER_ROWS,
	GATHER_SAMPLE,
	GATHER_SHEET_TIERS,
	GATHER_UNIFORM_WORDS,
	gatherProgram,
	SAMPLE,
} from './wgsl/gather';

/** Cells in all batches that one reflected block may have. */
const BLOCK_ITEMS = 1024;
/** Cells in one direct reduced block. */
const DIRECT_BLOCK_CELLS = 256;
/** `(cell, batch)` items in one direct reduced block (`256 * 8 = 2048`). */
const DIRECT_BLOCK_ITEMS = DIRECT_BLOCK_CELLS * GATHER_BATCHES;
/** `(cell, batch)` items in one direct reduced GPU batch: 8 blocks, 6.6 MB of records for 16 sheets. */
const DIRECT_BATCH_ITEMS = 16384;
const LIT_FLOATS = LIT_PHOTONS * GATHER_ROWS.lit * 4;
const NONE = 0xffffffff;

type Gather = Parameters<PhotonHelp['gather']>[0];
export type GpuGatherTracer = ReturnType<typeof createGpuGatherTracer>;

export function createGpuGatherTracer(options: {
	readonly capacity?: OpticalCapacity;
	readonly device?: () => Promise<GpuDevice | null>;
}) {
	const laws = {
		photons: LIT_PHOTONS,
		candidates: CANDIDATES,
		joinDraws: JOIN_DRAWS,
		rareShare: RARE_SHARE,
		aimedDraws: AIMED_DRAWS,
		aimedMargin: AIMED_MARGIN,
		flatSolidAngle: FLAT_SOLID_ANGLE,
		maxSheets: MAX_SHEETS,
		lattice: LATTICE,
	};
	const runner = createRecordRunner(
		{
			owner: 'gpu-gather',
			code: gatherProgram({ ...laws, trackedSheets: GATHER_SHEET_TIERS[0] }),
			entry: 'gatherCells',
			uniformWords: GATHER_UNIFORM_WORDS,
			asked: GATHER_ASKED,
			record: GATHER_RECORD,
			row: GATHER_SAMPLE,
			key: SAMPLE.key,
			initialUnits: 8192,
		},
		options,
	);
	/** Photons that light reflected blocks, of the last World that asked for them. */
	const keptLit = createKeptLit(options.capacity);
	const directRunners = new Map<string, ReturnType<typeof createRecordRunner>>();
	let read = { mapCount: 0, mappedBytes: 0 };
	const keptSkies = createKeptGather({
		...(options.capacity ? { capacity: options.capacity } : {}),
		read: (...what) => mapped(...what),
	});
	/** The kernel that keeps evidence for `tracked` sheets; larger ones take fewer cells at a time. */
	function directRunner(tracked: number, resident = false) {
		const key = `${tracked}:${resident}`;
		let made = directRunners.get(key);
		if (!made) {
			made = createRecordRunner(
				{
					owner: 'gpu-gather-direct',
					code: gatherProgram({ ...laws, trackedSheets: tracked, resident }),
					entry: 'gatherDirectReduced',
					uniformWords: GATHER_UNIFORM_WORDS,
					asked: GATHER_ASKED,
					record: GATHER_RECORD,
					row: GATHER_SAMPLE,
					key: 0,
					items: DIRECT_BATCH_ITEMS,
					rowsPerItem: 8,
					initialUnits: 8192,
				},
				options,
			);
			directRunners.set(key, made);
		}
		return made;
	}
	const trackedFor = (sheets: number): number =>
		GATHER_SHEET_TIERS.find((tier) => tier >= sheets) ?? GATHER_SHEET_TIERS.at(-1)!;

	function* packBase({ scene, setup }: Gather) {
		const { air, cells, seed, sources, surfaces, receivers, goals } = setup;
		const packed = packScene(scene);
		const refusal = photonRefusal(scene, packed.materials, surfaces);
		if (refusal) return refusal;
		yield;
		// The integral proves its cells by the prefixes of the sources, as the table was frozen by them.
		const sheets = yield* gatherSheetsSteps(scene, sources);
		const materials = yield* packPhotonMaterialsSteps(packed.materials, surfaces);
		if (!materials) return 'too-many-labels' as const;
		yield;
		const blocks = openGatherBlocks(scene, sheets, setup, keptLit.open(scene, sheets, setup));

		const rows = new Rows();
		const { basis: values, dual: dualValues } = wavelengthTables();
		const basis = rows.add(WAVELENGTH_NODES);
		for (let node = 0; node < WAVELENGTH_NODES; node++)
			rows.floats(basis + node, values.subarray(3 * node, 3 * node + 3));
		const dualRow = rows.add(WAVELENGTH_NODES);
		for (let node = 0; node < WAVELENGTH_NODES; node++)
			rows.floats(dualRow + node, dualValues.subarray(3 * node, 3 * node + 3));
		const emitters = air.rectEmitters ?? [];
		const rects = rows.add(3 * emitters.length);
		for (const [i, { center, u, v }] of emitters.entries())
			for (const [k, value] of [center, u, v].entries()) rows.floats(rects + 3 * i + k, value);
		const weather = airRows(air);
		rows.floats(rows.add(weather.length / 4), weather);
		const sheetPaths = [...sheets.byPath.keys()].sort();
		const sheetIndexByPath = new Map(sheetPaths.map((path, index) => [path, index]));
		const groups = packSheets(rows, sheets, packed, sheetIndexByPath);
		const sourceRows = sources.map((source) => packGathered(rows, source, !!air.weather));
		const quanta = sources.map(planeQuantum);
		const planeRow = rows.add(sources.length);
		const planesFrom = [0];
		for (const source of sources)
			planesFrom.push(planesFrom.at(-1)! + cells.count * planeValues(source));
		for (const [i, quantum] of quanta.entries()) {
			rows.words(planeRow + i, [planesFrom[i]!]);
			rows.floats(planeRow + i, [quantum], 1);
		}
		const triangles = cells.starts[cells.count]!;
		const first = rows.add(cells.count + 1 + GATHER_ROWS.triangle * triangles);
		const corners = first + cells.count + 1;
		for (let i = 0; i <= cells.count; i++) {
			if (i % 4096 === 4095) yield;
			if (i < cells.count) rows.floats(first + i, cells.frames.subarray(4 * i, 4 * i + 3));
			rows.words(first + i, [corners + GATHER_ROWS.triangle * cells.starts[i]!], 3);
		}
		for (let k = 0; k < triangles; k++) {
			if (k % 4096 === 4095) yield;
			const at = corners + GATHER_ROWS.triangle * k;
			for (let c = 0; c < 3; c++) {
				const from = 9 * k + 3 * c;
				rows.floats(at + c, cells.corners.subarray(from, from + 3));
			}
			rows.floats(at, [cells.areas[k]!], 3);
		}
		// Pack isotropic separable receiver response tables for single-writer direct reduction.
		const matMetaRowByMat = new Uint32Array(cells.materials.length).fill(NONE);
		const matSeparable = new Uint8Array(cells.materials.length);
		for (let mi = 0; mi < cells.materials.length; mi++) {
			const shading = receivers.get(cells.materials[mi]!);
			const response = shading ? matteResponseOf(shading) : null;
			if (!response) {
				matSeparable[mi] = 1;
				continue;
			}
			if (!response.separable || response.kernel.material.anisotropy > 1e-4) {
				matSeparable[mi] = 0;
				continue;
			}
			matSeparable[mi] = 1;
			const termTableRow = rows.add(WAVELENGTH_NODES);
			const term0 = response.terms[0]!;
			for (let node = 0; node < WAVELENGTH_NODES; node++) {
				rows.floats(termTableRow + node, term0.subarray(3 * node, 3 * node + 3));
			}
			const incTableRow = rows.add(16);
			const incTable = new Float32Array(64);
			for (let k = 0; k < 64; k++) {
				const c = k / 63;
				const s = Math.sqrt(Math.max(0, 1 - c * c));
				incTable[k] = response.kernel.material.incidentFactor([s, 0, c]);
			}
			for (let q = 0; q < 16; q++)
				rows.floats(incTableRow + q, incTable.subarray(4 * q, 4 * q + 4));
			const metaRow = rows.add(1);
			const isLambert = response.descriptor.family === 'lambert-uncoupled' ? 1 : 0;
			const exit0 = response.kernel.material.exitFactor([0, 0, 1]);
			rows.words(metaRow, [termTableRow, incTableRow, isLambert, 0]);
			rows.floats(metaRow, [exit0], 3);
			matMetaRowByMat[mi] = metaRow;
		}
		const cellMetaRow = rows.add(Math.max(1, cells.count));
		const cellCanReduce = new Uint8Array(cells.count);
		const goalRow = goals ? rows.add(cells.count) : 0;
		if (goals)
			for (let i = 0; i < cells.count; i++)
				rows.floats(goalRow + i, goals.subarray(4 * i, 4 * i + 4));
		for (let i = 0; i < cells.count; i++) {
			if (i % 4096 === 4095) yield;
			const mi = cells.material[i]!;
			const metaRow = mi >= 0 ? matMetaRowByMat[mi]! : NONE;
			cellCanReduce[i] = mi < 0 || matSeparable[mi] === 1 ? 1 : 0;
			rows.floats(cellMetaRow + i, [cells.frames[4 * i + 3]!]);
			rows.words(cellMetaRow + i, [metaRow, goalRow ? goalRow + i : 0, 0], 1);
		}
		const table = rows.pack();
		const litFrom = table.length / 4;
		const uniforms = new Uint32Array(GATHER_UNIFORM_WORDS);
		uniforms.set([
			packed.at.entries,
			packed.at.triangles,
			packed.at.normals,
			basis,
			rects,
			emitters.length,
			first,
			groups,
		]);
		uniforms.set([sheets.groups.length, seed], 11);
		const area = sheets.groups.reduce(
			(sum, group) => sum + group.reduce((part, sheet) => part + sheet.area, 0),
			0,
		);
		new Float32Array(uniforms.buffer).set([area], 13);
		uniforms[14] = dualRow;
		uniforms[15] = cellMetaRow;
		return {
			packed,
			sheets,
			materials,
			blocks,
			table,
			litFrom,
			uniforms,
			sourceRows,
			cellCanReduce,
			sheetPaths,
			sheetIndexByPath,
			quanta,
			planesFrom,
			planeRow,
		};
	}

	function* packDirect(
		input: Gather,
		tracked: number,
		keep: ((planes: KeptPlanes) => void) | null,
	): Generator<void, RecordTask<GatherRequest, GatherBlock> | string, undefined> {
		const owned = ownedCellsOf(input.setup);
		// Light that stays is whole after one visit, whose size has to be known to compute the owned cells.
		if (keep && owned.count > 0 && !input.samples) return 'reverse-gather-owned' as const;
		const base = yield* packBase(input);
		if (typeof base === 'string') return base;
		const { cells, sources } = input.setup;
		const {
			packed,
			materials,
			blocks,
			table,
			litFrom,
			uniforms,
			sourceRows,
			cellCanReduce,
			sheetPaths,
			sheetIndexByPath,
		} = base;
		const trackedSheetCount = Math.min(sheetPaths.length, tracked);
		const trackedSheetPaths = sheetPaths.slice(0, trackedSheetCount);
		const litMap = new Map<number, number>();
		const streamOf = ({ source, batch }: GatherRequest) => source * GATHER_BATCHES + (batch ?? 0);
		const batchesOf = ({ batch, batches }: GatherRequest) => (batch === null ? batches : 1);
		const mirrored = sources.some(({ kind }) => kind === 'distant');
		let sink: RecordTask<GatherRequest, GatherBlock>['sink'];
		let skies: SkyGather | null = null;
		let taken: Uint32Array | null = null;
		/** Cells of each source whose blocks went through the GPU, or were taken over. */
		const gathered = new Map<number, number>();
		let placeOf: ReadonlyMap<number, number> = new Map();
		const gatherToken = {};
		let provenanceBySource: ReadonlyMap<
			number,
			(cell: number) => { readonly token: object; readonly slot: number } | null
		> = new Map();
		if (keep) {
			if (!cellCanReduce.every((can) => can === 1)) return 'separate-receivers';
			const noteWords = 4 + 4 * tracked;
			sink = { rows: base.planesFrom.at(-1)! * 8, landed: sources.length * 16 * noteWords * 4 };
			keep({
				cells: cells.count,
				sheetPaths: trackedSheetPaths,
				at: base.quanta.map((quantum, i) => ({
					from: base.planesFrom[i]!,
					count: base.planesFrom[i + 1]! - base.planesFrom[i]!,
					quantum,
				})),
				words: noteWords,
				skies: () =>
					skies?.places.every(({ source }) => gathered.get(source) === cells.count) ? skies : null,
				provenanceOf: (source: number) => ({
					cellOwner:
						provenanceBySource.get(source) ??
						((cell: number) => ({ token: gatherToken, slot: cell })),
				}),
			});
			uniforms.set([base.planeRow, cells.count, noteWords], 16);
			const seeds = owned.count ? yield* ownedSeedSteps(blocks, input.setup, input.samples!) : [];
			const seed = (device: GpuDevice, planes: GpuBuffer, notes: GpuBuffer) =>
				writeOwnedSeeds(device, { planes, notes }, seeds, {
					...base,
					cells: cells.count,
					noteWords,
					sheetPaths: trackedSheetPaths,
				});
			if (seeds.length)
				sink = {
					...sink,
					prepare: async (device, { rows, landed }) => seed(device, rows, landed),
				};
			if (input.samples && sheetPaths.length > 0) {
				const baseSkies = describeSkies({ ...input, ...base, samples: input.samples });
				const coldProv = new Map<
					number,
					(cell: number) => { readonly token: object; readonly slot: number } | null
				>(
					baseSkies.places.map(({ source }) => [
						source,
						(cell: number) => ({ token: gatherToken, slot: cell }),
					]),
				);
				provenanceBySource = coldProv;
				skies = { ...baseSkies, provenanceBySource: coldProv };
				const words = new Uint32Array(table.buffer, table.byteOffset, table.length);
				for (const { source, evidence } of skies.places)
					words[4 * (base.planeRow + source) + 2] = evidence + 1;
				const own = skies;
				const useGrid = ({ min, scale, cells }: GatherGrid) => {
					const floats = new Float32Array(uniforms.buffer);
					floats.set(min, 20);
					floats.set(scale, 24);
					uniforms.set([...cells, own.sheetCount], 28);
				};
				useGrid(own.grid);
				if (own.places.length)
					sink = {
						...sink,
						records: 4 * skyEvidenceWords(cells.count, own.sheetCount) * own.places.length,
						// Which cells were taken over.
						host: 4 * cells.count * own.places.length,
						async prepare(device, { rows, landed, records }) {
							seed(device, rows, landed);
							const steps = keptSkies.repairSteps(device, own);
							let step = steps.next();
							for (; !step.done; step = steps.next()) await yieldBehind();
							const repair = step.value;
							if (!repair) return;
							try {
								taken = await repair.take({
									planes: rows,
									evidence: records!,
									notes: landed,
									noteOf: (source) => 16 * source * noteWords,
									noteWords,
								});
							} finally {
								repair.done();
							}
							if (!taken) return;
							useGrid(repair.grid);
							provenanceBySource = repair.provenanceFor(taken, gatherToken);
							skies = { ...own, grid: repair.grid, provenanceBySource };
							placeOf = new Map(own.places.map(({ source }, i) => [source, i]));
						},
					};
			}
		}
		/** A one for each cell of a sky that was taken over from the World before. */
		const isTaken = ({ source }: GatherRequest, cell: number) => {
			const place = placeOf.get(source);
			return place !== undefined && taken![place * cells.count + cell] === 1;
		};
		return {
			...(sink ? { sink } : {}),
			parts: [packed.geometry, materials.rows, table],
			shared: ['geometry', 'materials', null],
			spare: mirrored ? sources.length * GATHER_BATCHES * LIT_FLOATS * 4 : 0,
			uniforms,
			close: blocks.close,
			accepts: (request) => {
				const batches = batchesOf(request);
				if ((request.to - request.from) * batches > DIRECT_BLOCK_ITEMS) return false;
				if (request.batch !== null && request.visit !== 0) return false;
				if (batches > GATHER_BATCHES) return false;
				// What a sky leaves for the next World names its samples, and is whole after one visit.
				if (
					skies &&
					request.batch === null &&
					(request.visit > 0 || request.samples !== input.samples![request.source])
				)
					return false;
				if (skies && request.batch === null && batches !== GATHER_BATCHES) return false;
				if (
					sink &&
					owned.count > 0 &&
					request.batch === null &&
					(request.visit > 0 ||
						batches !== GATHER_BATCHES ||
						request.samples !== input.samples![request.source])
				)
					return false;
				for (let i = request.from; i < request.to; i++) if (!cellCanReduce[i]) return false;
				return true;
			},
			*ask(request, write) {
				const { from, to, samples, batch, visit } = request;
				const stream = streamOf(request);
				const batches = batchesOf(request);
				const litRow = litFrom + stream * LIT_PHOTONS * GATHER_ROWS.lit;
				if (batch !== null && !litMap.has(stream)) {
					const points = yield* blocks.litSteps(request, newGatherWork());
					if (!litMap.has(stream)) {
						write(stream * LIT_FLOATS * 4, packLit(points, packed, sheetIndexByPath));
						litMap.set(stream, points.points.length);
					}
				}
				const asked = new Uint32Array((to - from) * batches * GATHER_ASKED);
				let at = 0;
				for (let i = from; i < to; i++) {
					if (taken && batch === null && isTaken(request, i)) continue;
					const elsewhere = batch === null && owned.has(request.source, i);
					if (sink && elsewhere) continue;
					for (let b = 0; b < batches; b++, at += GATHER_ASKED) {
						asked.set(
							batch === null
								? [
										i,
										elsewhere ? 0 : samples,
										stream + b,
										visit,
										sourceRows[request.source]!,
										0,
										0,
										cells.names[i]!,
									]
								: [
										i,
										samples,
										stream,
										-1 - visit,
										sourceRows[request.source]!,
										litRow,
										litMap.get(stream)!,
										cells.names[i]!,
									],
							at,
						);
					}
				}
				return asked.subarray(0, at);
			},
			*assemble(request, { records, rows, starts }) {
				const { from, to } = request;
				const batches = batchesOf(request);
				const count = to - from;
				if (sink) {
					if (request.batch === null)
						gathered.set(request.source, (gathered.get(request.source) ?? 0) + count);
					return {
						kept: true,
						sums: new Float64Array(0),
						shown: null,
						flux: new Float64Array(0),
						lit: new Float64Array(0),
						cells: new Uint32Array(0),
						light: new Float64Array(0),
						work: newGatherWork(),
					};
				}
				const isShown = request.batch === null && isSampledWhereSeen(sources[request.source]!);
				const work = newGatherWork();
				const sums = new Float64Array(batches * count * 3);
				const shown = isShown ? new Float64Array(count * 3) : null;
				const flux = new Float64Array(batches * 3);
				const lit = new Float64Array(batches * 2);
				const sheetLit =
					trackedSheetCount > 0 ? new Float64Array(batches * trackedSheetCount * 3) : undefined;
				const rowFloats = new Float32Array(rows.buffer, rows.byteOffset, rows.length);

				// First pass: verify ok flags, count queries, and count cells with U-moments.
				let momCount = 0;
				for (let i = 0; i < count; i++) {
					let anyU = false;
					for (let b = 0; b < batches; b++) {
						const itemIdx = i * batches + b;
						const recAt = itemIdx * GATHER_RECORD;
						if (records[recAt] !== 1) return null;
						work.queries += records[recAt + 1]!;
						if (!isShown && !anyU) {
							const r0 = starts[itemIdx]!;
							const r1 = starts[itemIdx + 1]!;
							if (
								r0 < r1 &&
								rows[r0 * GATHER_SAMPLE + 1] === 0 &&
								rows[r0 * GATHER_SAMPLE + 14] !== 0
							)
								anyU = true;
						}
					}
					if (anyU) momCount++;
				}
				const momCells = !isShown && momCount > 0 ? new Uint32Array(momCount) : null;
				const momValues = !isShown && momCount > 0 ? new Float64Array(momCount * 4) : null;
				const momBands =
					!isShown && momCount > 0 ? new Float32Array(momCount * U_BAND_STRIDE) : null;
				let mIdx = 0;

				for (let i = 0; i < count; i++) {
					const area = cells.frames[4 * (from + i) + 3]!;
					let cellLit = false;
					let m0 = 0,
						m1 = 0,
						m2 = 0,
						m3 = 0;
					let sh0 = 0,
						sh1 = 0,
						sh2 = 0;
					for (let b = 0; b < batches; b++) {
						const itemIdx = i * batches + b;
						const r0 = starts[itemIdx]!;
						const r1 = starts[itemIdx + 1]!;
						if (r0 === r1) continue;
						for (let r = r0; r < r1; r++) {
							const at = r * GATHER_SAMPLE;
							const tag = rows[at + 1]!;
							if (tag === 0) {
								const lMax = rowFloats[at + 2]!;
								const lCnt = rows[at + 3]!;
								if (shown) {
									sh0 += rowFloats[at + 4]!;
									sh1 += rowFloats[at + 5]!;
									sh2 += rowFloats[at + 6]!;
								}
								const sr = rowFloats[at + 7]!;
								const sg = rowFloats[at + 8]!;
								const sb = rowFloats[at + 9]!;
								const dst = (b * count + i) * 3;
								sums[dst] = sr;
								sums[dst + 1] = sg;
								sums[dst + 2] = sb;
								flux[b * 3]! += sr * area;
								flux[b * 3 + 1]! += sg * area;
								flux[b * 3 + 2]! += sb * area;
								lit[b * 2]! += lCnt;
								if (lMax > lit[b * 2 + 1]!) lit[b * 2 + 1] = lMax;
								if (momCells && rows[at + 14] !== 0) {
									if (!cellLit) {
										cellLit = true;
										momCells[mIdx] = from + i;
									}
									m0 += rowFloats[at + 10]!;
									m1 += rowFloats[at + 11]!;
									m2 += rowFloats[at + 12]!;
									m3 += rowFloats[at + 13]!;
								}
							} else if (tag >= 1 && tag <= 3) {
								if (momBands && cellLit) {
									const bOff = mIdx * U_BAND_STRIDE + (tag - 1) * 12;
									for (let k = 0; k < 12; k++) momBands[bOff + k]! += rowFloats[at + 4 + k]!;
								}
							} else if (tag === 4 && sheetLit) {
								const nSheets = rows[at + 2]!;
								for (let k = 0; k < nSheets; k++) {
									const sBase = at + 4 + k * 4;
									const s = rows[sBase]!;
									if (s >= trackedSheetCount) continue;
									const sPos = rows[sBase + 1]!;
									const dstS = (b * trackedSheetCount + s) * 3;
									sheetLit[dstS]! += sPos;
									sheetLit[dstS + 1]! += rowFloats[sBase + 2]!;
									const sMax = rowFloats[sBase + 3]!;
									if (sMax > sheetLit[dstS + 2]!) sheetLit[dstS + 2] = sMax;
								}
							}
						}
					}
					if (shown) {
						shown[3 * i] = sh0;
						shown[3 * i + 1] = sh1;
						shown[3 * i + 2] = sh2;
					}
					if (cellLit && momValues) {
						const m4 = mIdx * 4;
						momValues[m4] = m0;
						momValues[m4 + 1] = m1;
						momValues[m4 + 2] = m2;
						momValues[m4 + 3] = m3;
						mIdx++;
					}
				}
				return yield* addOwnedSteps(blocks, owned, request, {
					sums,
					shown,
					flux,
					lit,
					...(sheetLit ? { sheetPaths: trackedSheetPaths, sheetLit } : {}),
					cells: new Uint32Array(0),
					light: new Float64Array(0),
					...(momCells
						? { moments: { cells: momCells, moments: momValues!, bands: momBands } }
						: {}),
					work,
				});
			},
		};
	}

	function* pack(
		input: Gather,
	): Generator<void, RecordTask<GatherRequest, GatherBlock> | string, undefined> {
		const base = yield* packBase(input);
		if (typeof base === 'string') return base;
		const owned = ownedCellsOf(input.setup);
		const { cells, sources } = input.setup;
		const {
			packed,
			materials,
			blocks,
			table,
			litFrom,
			uniforms,
			sourceRows,
			sheetPaths,
			sheetIndexByPath,
		} = base;
		/** Photons of each source and batch that are on the GPU. */
		const lit = new Map<number, number>();
		const streamOf = ({ source, batch }: GatherRequest) => source * GATHER_BATCHES + (batch ?? 0);
		const batchesOf = ({ batch, batches }: GatherRequest) => (batch === null ? batches : 1);
		const mirrored = sources.some(({ kind }) => kind === 'distant');
		return {
			parts: [packed.geometry, materials.rows, table],
			shared: ['geometry', 'materials', null],
			spare: mirrored ? sources.length * GATHER_BATCHES * LIT_FLOATS * 4 : 0,
			uniforms,
			close: blocks.close,
			// Light that is asked for again would replace photons that others may still read.
			accepts: (request) =>
				(request.to - request.from) * batchesOf(request) <= BLOCK_ITEMS &&
				(request.batch === null || request.visit === 0),
			*ask(request, write) {
				const { from, to, samples, batch, visit } = request;
				const stream = streamOf(request);
				const batches = batchesOf(request);
				const litRow = litFrom + stream * LIT_PHOTONS * GATHER_ROWS.lit;
				if (batch !== null && !lit.has(stream)) {
					const points = yield* blocks.litSteps(request, newGatherWork());
					// Blocks of one batch ask one after another, but two batches may ask at once.
					if (!lit.has(stream)) {
						write(stream * LIT_FLOATS * 4, packLit(points, packed, sheetIndexByPath));
						lit.set(stream, points.points.length);
					}
				}
				const asked = new Uint32Array((to - from) * batches * GATHER_ASKED);
				let at = 0;
				for (let i = from; i < to; i++)
					for (let b = 0; b < batches; b++, at += GATHER_ASKED)
						asked.set(
							batch === null
								? [
										i,
										owned.has(request.source, i) ? 0 : samples,
										stream + b,
										visit,
										sourceRows[request.source]!,
										0,
										0,
										cells.names[i]!,
									]
								: [
										i,
										samples,
										stream,
										-1 - visit,
										sourceRows[request.source]!,
										litRow,
										lit.get(stream)!,
										cells.names[i]!,
									],
							at,
						);
				return asked;
			},
			*assemble(request, { records, rows: samples, starts }) {
				const work = newGatherWork();
				for (let at = 0; at < records.length; at += GATHER_RECORD) {
					if (records[at] !== 1) return null;
					work.queries += records[at + 1]!;
				}
				const floats = new Float32Array(samples.buffer, samples.byteOffset, samples.length);
				const block = yield* blocks.fromSamples(request, {
					work,
					starts,
					direction(k) {
						const at = k * GATHER_SAMPLE;
						return [floats[at]!, floats[at + 1]!, floats[at + 2]!];
					},
					payload(k) {
						const at = k * GATHER_SAMPLE;
						const from = at + SAMPLE.weights;
						return {
							kind: 'spectral-bundle',
							spectralBasisId: DEFAULT_SPECTRAL_BASIS.basisId,
							measureTag: SPECTRAL_MEASURE_TAG,
							laneCount: SPECTRAL_BUNDLE_LANES,
							firstNode: samples[at + SAMPLE.node]!,
							weights: Array.from(floats.subarray(from, from + SPECTRAL_BUNDLE_LANES)),
						};
					},
					sheetPath(k) {
						const idx = samples[k * GATHER_SAMPLE + SAMPLE.sheet]!;
						return idx < sheetPaths.length ? sheetPaths[idx] : undefined;
					},
					draw(k) {
						return samples[k * GATHER_SAMPLE + SAMPLE.draw]!;
					},
				} satisfies GatherSamples);
				return yield* addOwnedSteps(blocks, owned, request, block);
			},
		};
	}

	/** Copies a stretch of a buffer here. */
	async function mapped(device: GpuDevice, from: GpuBuffer, at: number, bytes: number) {
		const { capacity } = options;
		const lease = capacity?.reserve('gpu-gather-read', { gpu: bytes, cpu: bytes }, 'job-scratch');
		if (capacity && !lease) return null;
		const buffers: GpuBuffer[] = [];
		try {
			const back = device.createBuffer({ size: bytes, usage: USAGE.read | USAGE.to });
			buffers.push(back);
			const encoder = device.createCommandEncoder();
			encoder.copyBufferToBuffer(from, at, back, 0, bytes);
			device.queue.submit([encoder.finish()]);
			await back.mapAsync(MAP_READ, 0, bytes);
			const words = new Uint32Array(back.getMappedRange(0, bytes)).slice();
			back.unmap();
			read = { mapCount: read.mapCount + 1, mappedBytes: read.mappedBytes + bytes };
			return words;
		} finally {
			void letGo(device, { buffers, leases: [lease ?? null] });
		}
	}

	function keptPlanes(
		held: NonNullable<ReturnType<RecordSession<GatherRequest, GatherBlock>['kept']>>,
		{ cells, sheetPaths, at, words, skies, provenanceOf }: KeptPlanes,
		sources: number,
	): GatheredPlanes {
		const { device, rows, landed, records } = held;
		const own = skies();
		const offer =
			own && records
				? keptSkies.offer(device, own, {
						planes: rows,
						evidence: records,
						takeEvidence: held.takeRecords,
					})
				: null;
		/** Light that nobody looked over is not known to be whole. */
		let whole = false;
		const notes = async (): ReturnType<GatheredPlanes['notes']> => {
			const all = await mapped(device, landed, 0, sources * 16 * words * 4);
			if (!all) return null;
			const floats = new Float32Array(all.buffer);
			const notesOf = (from: number, quantum: number): GatheredNotes | null => {
				const lit = new Float64Array(GATHER_BATCHES * 2);
				const sheetLit = new Float64Array(GATHER_BATCHES * sheetPaths.length * 3);
				let queries = 0;
				for (let b = 0; b < GATHER_BATCHES; b++) {
					const note = (from + b) * words;
					if (all[note] !== 0) return null;
					queries += all[note + 1]!;
					lit.set([all[note + 2]!, floats[note + 3]!], 2 * b);
					for (let s = 0; s < sheetPaths.length; s++) {
						const o = note + 4 + 4 * s;
						const total = (all[o + 3]! | 0) * 2 ** 32 + all[o + 2]!;
						sheetLit.set(
							[all[o]!, total / quantum, floats[o + 1]!],
							3 * (b * sheetPaths.length + s),
						);
					}
				}
				return { lit, queries, sheetLit };
			};
			const out = [];
			for (let s = 0; s < sources; s++) {
				const direct = notesOf(16 * s, at[s]!.quantum);
				const reflected = notesOf(16 * s + 8, at[s]!.quantum);
				if (!direct || !reflected) return null;
				out.push({ direct, reflected });
			}
			return out;
		};
		return {
			device,
			buffer: rows,
			cells,
			sheetPaths,
			at,
			failed: held.failed,
			letGo() {
				const settled = offer?.settle(whole && !held.failed());
				// What is kept of the planes is copied out of them first.
				if (settled) void settled.finally(held.letGo);
				else held.letGo();
			},
			async notes() {
				whole = false;
				const found = await notes();
				// A fault may have come before the copy or during it: either way nobody knows what was copied.
				whole = found !== null && !held.failed();
				return whole ? found : null;
			},
			async read(source) {
				const { from, count, quantum } = at[source]!;
				const own = count > 0 ? await mapped(device, rows, 8 * from, 8 * count) : NO_WORDS;
				if (!own || held.failed()) return null;
				return Float64Array.from({ length: cells * GATHERED_PLANE.values }, (_, i) =>
					i < count ? ((own[2 * i + 1]! | 0) * 2 ** 32 + own[2 * i]!) / quantum : 0,
				);
			},
			provenanceOf,
		};
	}

	return {
		warm: () => {
			directRunner(GATHER_SHEET_TIERS[0], true).warm();
			directRunner(GATHER_SHEET_TIERS[0]).warm();
			runner.warm();
		},
		release: () => {
			keptSkies.release();
			keptLit.release();
		},
		status: () => {
			const all = [runner, ...directRunners.values()].map((each) => each.status());
			const total = (of: (status: RecordStatus) => number) =>
				all.reduce((sum, status) => sum + of(status), 0);
			return {
				refused: all.find(({ refused }) => refused !== null)?.refused ?? null,
				packMs: total(({ packMs }) => packMs),
				bytes: total(({ bytes }) => bytes),
				submissions: total(({ submissions }) => submissions),
				longestSubmissionMs: Math.max(...all.map((status) => status.longestSubmissionMs)),
				items: total(({ items }) => items),
				blockMs: total(({ blockMs }) => blockMs),
				repair: keptSkies.status(),
				lit: keptLit.stats(),
				mapCount: total(({ mapCount }) => mapCount) + read.mapCount,
				mappedBytes: total(({ mappedBytes }) => mappedBytes) + read.mappedBytes,
			};
		},
		gather(input) {
			const tracked = trackedFor(input.setup.sheetCount);
			// Evidence of a sheet that is not watched needs the thread that asked, and so does its light.
			const keep = input.keep === true && input.setup.sheetCount <= tracked;
			let planes: KeptPlanes | null = null;
			const open = (resident: boolean) =>
				directRunner(tracked, resident).begin<GatherRequest, GatherBlock>({
					most: DIRECT_BLOCK_ITEMS,
					pack: () => packDirect(input, tracked, resident ? (made) => (planes = made) : null),
					onRoom: input.onRoom,
				});
			let ended = false;
			let directSession = open(keep);
			let opening = keep;
			if (keep)
				void directSession.ready.then((stands) => {
					opening = false;
					if (stands || ended) return;
					planes = null;
					directSession = open(false);
				});

			const mirrored = input.setup.sources.some(({ kind }) => kind === 'distant');
			const reflectedSession = mirrored
				? runner.begin({
						most: BLOCK_ITEMS,
						pack: () => pack(input),
						onRoom: input.onRoom,
					})
				: null;
			return {
				helpers() {
					const dHelper = directSession.helper();
					// Whoever could take the blocks meanwhile would make light that does not stay.
					if (!dHelper && opening) return [WAITING];
					const rHelper = reflectedSession?.helper() ?? null;
					if (!dHelper || (mirrored && !rHelper)) return [];
					return [
						{
							// It rounds to 32 bits: light must not depend on what it had time for.
							alone: true,
							get room() {
								return dHelper.room;
							},
							gather(request) {
								return dHelper.take(request).then((block) => {
									if (block !== null || !rHelper) return block;
									return rHelper.take(request);
								});
							},
						},
					];
				},
				kept: () => {
					const held = planes && directSession.kept();
					return held && planes ? keptPlanes(held, planes, input.setup.sources.length) : null;
				},
				end() {
					ended = true;
					directSession.end();
					reflectedSession?.end();
				},
			};
		},
	} satisfies Pick<PhotonHelp, 'gather'> & Record<string, unknown>;
}

const NO_WORDS = new Uint32Array(0);

type KeptPlanes = Pick<GatheredPlanes, 'cells' | 'sheetPaths' | 'at' | 'provenanceOf'> & {
	readonly words: number;
	/** What the light of the skies follows from, where all of it is there for the next World. */
	readonly skies: () => SkyGather | null;
};

/** A source without light, such as a moon by day, leaves nothing and has no room of its own. */
const planeValues = (source: GatheredSource): number =>
	brightest(source) === 0
		? 0
		: source.kind === 'distant'
			? GATHERED_PLANE.values
			: GATHERED_PLANE.sky;

/** Its kernels are not ready yet, but it will take every block. */
const WAITING: GatherHelper = { alone: true, room: 0, gather: () => Promise.resolve(null) };

/** Most light that a source gives a surface, of any channel. */
function brightest(source: GatheredSource): number {
	let most = 0;
	if (source.kind === 'distant') most = Math.max(...source.irradiance.map(Math.abs));
	else if (source.field.kind === 'uniform')
		most = Math.PI * Math.max(...source.field.radiance.map(Math.abs));
	else for (const value of source.field.rgb) most = Math.max(most, Math.PI * Math.abs(value));
	return most;
}

/** Steps of the integers for a source: a sample may bring 65,536 times its light before they are full. */
function planeQuantum(source: GatheredSource): number {
	const most = brightest(source);
	return most > 0 ? 2 ** (34 - Math.ceil(Math.log2(most))) : 1;
}

/** The groups, and each sheet with its half edges, material and which way each face looks. */
function packSheets(
	rows: Rows,
	{ groups }: GatherSheets,
	packed: PackedScene,
	sheetIndexByPath: ReadonlyMap<string, number>,
): number {
	const at = rows.add(groups.length);
	for (const [g, group] of groups.entries()) {
		const first = rows.add(GATHER_ROWS.sheet * group.length);
		rows.words(at + g, [first, group.length]);
		for (const [i, { path, centre, u, v, normal, area, hits }] of group.entries()) {
			const row = first + GATHER_ROWS.sheet * i;
			const entry = packed.entries.find((candidate) => candidate.path === path)!;
			const sheetOrd = sheetIndexByPath.get(path) ?? NONE;
			rows.floats(row, centre);
			rows.words(row, [packed.paths.indexOf(path)], 3);
			rows.floats(row + 1, [...u, area]);
			rows.floats(row + 2, v);
			rows.words(row + 2, [packed.materials.indexOf(entry.material)], 3);
			rows.floats(row + 3, normal);
			rows.words(row + 3, [sheetOrd], 3);
			rows.floats(
				row + 4,
				hits.map((hit) =>
					Math.sign([0, 1, 2].reduce((s, c) => s + hit.normal[c]! * normal[c]!, 0)),
				),
			);
		}
	}
	return at;
}

function packGathered(rows: Rows, source: GatheredSource, clouded: boolean): number {
	const at = rows.add(GATHER_ROWS.source);
	if (source.kind === 'distant') {
		const { angularRadius, direction } = source.cone;
		rows.floats(at, [...direction, angularRadius === 0 ? 0 : coneSolidAngle(angularRadius)]);
		rows.floats(at + 1, [...sampleDistant(source, [0, 0, 0], 0.5, 0.5)!.value, 0]);
		rows.words(at + 2, [source.cloud && clouded ? 1 : 0]);
		return at;
	}
	const { field } = source;
	const split = skySplit(source);
	const {
		columns,
		rows: lines,
		rgb,
	} = field.kind === 'uniform' ? { columns: 1, rows: 1, rgb: field.radiance } : field;
	const count = columns * lines;
	const image = rows.add(count);
	for (let i = 0; i < count; i++)
		rows.floats(image + i, [
			rgb[3 * i]!,
			rgb[3 * i + 1]!,
			rgb[3 * i + 2]!,
			split ? split.dim[i]! : 1,
		]);
	const table = rows.add(Math.ceil(count / 4));
	if (split) rows.floats(table, split.cdf);
	// Hemisphere support flag for exact smooth-sheet culling: +1 = upper sky only (y >= 0),
	// -1 = lower ground only (y <= 0), 0 = both hemispheres.
	let hemi = 0;
	if (field.kind === 'lat-long-grid' && lines % 2 === 0) {
		const horizon = (lines / 2) * columns * 3;
		let hasUpper = false;
		let hasLower = false;
		for (let i = 0; i < horizon; i++)
			if (rgb[i]! > 0) {
				hasUpper = true;
				break;
			}
		for (let i = horizon; i < rgb.length; i++)
			if (rgb[i]! > 0) {
				hasLower = true;
				break;
			}
		if (hasUpper && !hasLower) hemi = 1;
		else if (hasLower && !hasUpper) hemi = -1;
	}
	rows.words(at, [columns, lines, image, table]);
	rows.floats(at + 1, [split?.total ?? 0, hemi, 0, 1]);
	return at;
}

function packLit(
	{ points }: LitPoints,
	packed: PackedScene,
	sheetIndexByPath: ReadonlyMap<string, number>,
): Float32Array {
	const rows = new Float32Array(points.length * GATHER_ROWS.lit * 4);
	const words = new Uint32Array(rows.buffer);
	const materials = new Map(
		packed.materials.flatMap(({ id, drawableId }, i) =>
			drawableId ? [[id, i] as const, [drawableId, i] as const] : [[id, i] as const],
		),
	);
	const paths = new Map(packed.paths.map((path, i) => [path, i]));
	for (const [i, { hit, direction, sheetPath, light, density }] of points.entries()) {
		const at = i * GATHER_ROWS.lit * 4;
		const { firstNode, weights, laneCount } = light.payload(
			DEFAULT_SPECTRAL_BASIS.basisId,
			SPECTRAL_MEASURE_TAG,
		);
		const norm = light.mean * laneCount > 0 ? (light.mean * laneCount) / sum(weights) : 0;
		const sheetOrd = sheetIndexByPath.get(sheetPath) ?? 0xffff;
		rows.set(hit.position, at);
		words[at + 3] = paths.get(hit.instancePath)!;
		rows.set(hit.normal, at + 4);
		words[at + 7] = materials.get(hit.materialId)!;
		rows.set(hit.shading.normal, at + 8);
		words[at + 11] = ((sheetOrd & 0xffff) << 16) | (firstNode & 0xffff);
		rows.set([...direction, density], at + 12);
		rows.set(
			weights.map((weight) => weight * norm),
			at + 16,
		);
	}
	return rows;
}
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
