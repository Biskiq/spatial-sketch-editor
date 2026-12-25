/** G4 WS9 · the light that receivers gather, sampled on the GPU with the CPU's own draws. */
import {
	GATHER_BATCHES,
	LIT_PHOTONS,
	openGatherBlocks,
	type GatherBlock,
	type GatherRequest,
	type GatherSamples,
} from '../g4/gather-block';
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
import { CANDIDATES, JOIN_DRAWS, RARE_SHARE, type LitPoints } from '../g4/reflected-gather';
import type { PhotonHelp } from '../g4/solve-help';
import { DEFAULT_SPECTRAL_BASIS, SPECTRAL_MEASURE_TAG } from '../g4/spectral-contract';
import { SPECTRAL_BUNDLE_LANES, WAVELENGTH_NODES, wavelengthTables } from '../g4/wavelength-lanes';
import { coneSolidAngle } from '../emitters/sampling';
import type { GpuDevice } from '../gpu-view/device';
import { packScene, type PackedScene } from '../gpu-view/scene-pack';
import type { OpticalCapacity } from '../optics/capacity';
import { packPhotonMaterialsSteps, photonRefusal, Rows } from './photon-pack';
import { createRecordRunner, type RecordTask } from './record-runner';
import {
	GATHER_ASKED,
	GATHER_RECORD,
	GATHER_ROWS,
	GATHER_SAMPLE,
	GATHER_UNIFORM_WORDS,
	gatherProgram,
	SAMPLE,
} from './wgsl/gather';

/** Cells in all batches that one block may have. */
const BLOCK_ITEMS = 512;
const LIT_FLOATS = LIT_PHOTONS * GATHER_ROWS.lit * 4;

type Gather = Parameters<PhotonHelp['gather']>[0];
export type GpuGatherTracer = ReturnType<typeof createGpuGatherTracer>;

export function createGpuGatherTracer(options: {
	readonly capacity?: OpticalCapacity;
	readonly device?: () => Promise<GpuDevice | null>;
}) {
	const runner = createRecordRunner(
		{
			owner: 'gpu-gather',
			code: gatherProgram({
				photons: LIT_PHOTONS,
				candidates: CANDIDATES,
				joinDraws: JOIN_DRAWS,
				rareShare: RARE_SHARE,
				aimedDraws: AIMED_DRAWS,
				aimedMargin: AIMED_MARGIN,
				flatSolidAngle: FLAT_SOLID_ANGLE,
				maxSheets: MAX_SHEETS,
				lattice: LATTICE,
			}),
			entry: 'gatherCells',
			uniformWords: GATHER_UNIFORM_WORDS,
			asked: GATHER_ASKED,
			record: GATHER_RECORD,
			row: GATHER_SAMPLE,
			key: SAMPLE.key,
		},
		options,
	);

	function* pack({
		scene,
		setup,
	}: Gather): Generator<void, RecordTask<GatherRequest, GatherBlock> | string, undefined> {
		const { air, cells, seed, sources, surfaces } = setup;
		if (air.fog?.length) return 'fog';
		if (air.weather) return 'weather';
		const packed = packScene(scene);
		const refusal = photonRefusal(scene, packed.materials, surfaces);
		if (refusal) return refusal;
		yield;
		const sheets = yield* gatherSheetsSteps(scene);
		const materials = yield* packPhotonMaterialsSteps(packed.materials, surfaces);
		if (!materials) return 'too-many-labels';
		yield;
		const blocks = openGatherBlocks(scene, sheets, setup);

		const rows = new Rows();
		const { basis: values } = wavelengthTables();
		const basis = rows.add(WAVELENGTH_NODES);
		for (let node = 0; node < WAVELENGTH_NODES; node++)
			rows.floats(basis + node, values.subarray(3 * node, 3 * node + 3));
		const emitters = air.rectEmitters ?? [];
		const rects = rows.add(3 * emitters.length);
		for (const [i, { center, u, v }] of emitters.entries())
			for (const [k, value] of [center, u, v].entries()) rows.floats(rects + 3 * i + k, value);
		const groups = packSheets(rows, sheets, packed);
		const sourceRows = sources.map((source) => packGathered(rows, source));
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
		/** Photons of each source and batch that are on the GPU. */
		const lit = new Map<number, number>();
		const streamOf = ({ source, batch }: GatherRequest) => source * GATHER_BATCHES + (batch ?? 0);
		const batchesOf = ({ batch, batches }: GatherRequest) => (batch === null ? batches : 1);
		const mirrored = sources.some(({ kind }) => kind === 'distant');
		return {
			parts: [packed.geometry, materials.rows, table],
			spare: mirrored ? sources.length * GATHER_BATCHES * LIT_FLOATS * 4 : 0,
			uniforms,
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
						write(stream * LIT_FLOATS * 4, packLit(points, packed));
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
										samples,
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
				return yield* blocks.fromSamples(request, {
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
				} satisfies GatherSamples);
			},
		};
	}

	return {
		warm: runner.warm,
		status: runner.status,
		gather(input) {
			const session = runner.begin({
				most: BLOCK_ITEMS,
				pack: () => pack(input),
				onRoom: input.onRoom,
			});
			return {
				helpers() {
					const helper = session.helper();
					return helper
						? [
								{
									// It rounds to 32 bits: light must not depend on what it had time for.
									alone: true,
									get room() {
										return helper.room;
									},
									gather: (request) => helper.take(request),
								},
							]
						: [];
				},
				end: session.end,
			};
		},
	} satisfies Pick<PhotonHelp, 'gather'> & Record<string, unknown>;
}

/** The groups, and each sheet with its half edges, material and which way each face looks. */
function packSheets(rows: Rows, { groups }: GatherSheets, packed: PackedScene): number {
	const at = rows.add(groups.length);
	for (const [g, group] of groups.entries()) {
		const first = rows.add(GATHER_ROWS.sheet * group.length);
		rows.words(at + g, [first, group.length]);
		for (const [i, { path, centre, u, v, normal, area, hits }] of group.entries()) {
			const row = first + GATHER_ROWS.sheet * i;
			const entry = packed.entries.find((candidate) => candidate.path === path)!;
			rows.floats(row, centre);
			rows.words(row, [packed.paths.indexOf(path)], 3);
			rows.floats(row + 1, [...u, area]);
			rows.floats(row + 2, v);
			rows.words(row + 2, [packed.materials.indexOf(entry.material)], 3);
			rows.floats(row + 3, normal);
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

function packGathered(rows: Rows, source: GatheredSource): number {
	const at = rows.add(GATHER_ROWS.source);
	if (source.kind === 'distant') {
		const { angularRadius, direction } = source.cone;
		rows.floats(at, [...direction, angularRadius === 0 ? 0 : coneSolidAngle(angularRadius)]);
		rows.floats(at + 1, [...sampleDistant(source, [0, 0, 0], 0.5, 0.5)!.value, 0]);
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
	rows.words(at, [columns, lines, image, table]);
	rows.floats(at + 1, [split?.total ?? 0, 0, 0, 1]);
	return at;
}

function packLit({ points }: LitPoints, packed: PackedScene): Float32Array {
	const rows = new Float32Array(points.length * GATHER_ROWS.lit * 4);
	const words = new Uint32Array(rows.buffer);
	const materials = new Map(
		packed.materials.flatMap(({ id, drawableId }, i) =>
			drawableId ? [[id, i] as const, [drawableId, i] as const] : [[id, i] as const],
		),
	);
	const paths = new Map(packed.paths.map((path, i) => [path, i]));
	for (const [i, { hit, direction, light, density }] of points.entries()) {
		const at = i * GATHER_ROWS.lit * 4;
		const { firstNode, weights, laneCount } = light.payload(
			DEFAULT_SPECTRAL_BASIS.basisId,
			SPECTRAL_MEASURE_TAG,
		);
		const norm = light.mean * laneCount > 0 ? (light.mean * laneCount) / sum(weights) : 0;
		rows.set(hit.position, at);
		words[at + 3] = paths.get(hit.instancePath)!;
		rows.set(hit.normal, at + 4);
		words[at + 7] = materials.get(hit.materialId)!;
		rows.set(hit.shading.normal, at + 8);
		words[at + 11] = firstNode;
		rows.set([...direction, density], at + 12);
		rows.set(
			weights.map((weight) => weight * norm),
			at + 16,
		);
	}
	return rows;
}
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
