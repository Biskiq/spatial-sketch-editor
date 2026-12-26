/** The roots that the GPU adds up by itself, against the same roots traced one by one. */
import { traceForwardRoot, validateForwardProducerBinding } from '$lib/render/g4/forward-transport';
import type { GatherBlock, GatherRequest, GatherSetup } from '$lib/render/g4/gather-block';
import { eachGathered } from '$lib/render/g4/gather-block';
import { matteResponseOf } from '$lib/render/g4/matte-response';
import { createProductionUCollector, type ProductionUCollector } from '$lib/render/g4/production-u-store';
import { mergeResidentFields, residentFieldOf } from '$lib/render/g4/resident-results';
import type { ResidentPhotonBeginInput, ResidentPhotonSourceResult, SolveHelp } from '$lib/render/g4/solve-help';
import { U_BAND_STRIDE } from '$lib/render/g4/u-receiver-table';
import { NODE_BAND, projectSpectralBundle, spectralBundleStride } from '$lib/render/g4/wavelength-lanes';
import { openCausticContinuation, type ForwardTracerSetup } from '$lib/render/g4/ws6-caustic-continuation';
import { createGpuResidentPhotons } from '$lib/render/gpu-photons/resident-photons';
import { drainSteps } from '$lib/render/optics/cooperative';
import type { OpticalScene } from '$lib/render/optics/scene';

/** What a production session asks the resident photons for. */
async function askedOf(scene: OpticalScene, setup: ForwardTracerSetup) {
	let asked: Omit<ResidentPhotonBeginInput, 'scene'> | null = null;
	const helpers: SolveHelp = {
		beginSolve: () => ({
			refused: () => null,
			gather: () => undefined,
			trace: () => undefined,
			residentPhotons(input) {
				asked = input;
				return null;
			},
			gatherers: () => [],
			tracers: () => [],
			smoothers: () => [],
			end: () => undefined,
		}),
	};
	const opened = await openCausticContinuation({
		...setup,
		scene,
		d1: { busy: () => false, closure: () => null, patches: () => null, run: () => Promise.reject(new Error('no-d1')) },
		id: 1,
		stopped: () => false,
		observers: { helpers },
	});
	if (opened.ok) opened.continuation.release('asked');
	if (!asked) throw new Error(`not-asked: ${JSON.stringify(opened).slice(0, 300)}`);
	return asked as Omit<ResidentPhotonBeginInput, 'scene'>;
}

function collectInto(collector: ProductionUCollector, result: ResidentPhotonSourceResult, leafIds: readonly string[]) {
	const { cells, moments, bands } = result.uMoments ?? { cells: [], moments: new Float64Array(), bands: new Float32Array() };
	for (const [k, cell] of cells.entries())
		collector.collectTracedMoments({
			leafId: leafIds[cell]!,
			sourceId: result.sourceId,
			moments: Array.from(moments.subarray(4 * k, 4 * k + 4)) as [number, number, number, number],
			bands: bands.subarray(k * U_BAND_STRIDE, (k + 1) * U_BAND_STRIDE),
		});
	collector.collect({ closedRoot: { deposits: result.undecidedDeposits } });
}

/** All light of the glossy receivers by row: four moments, then the bands. */
function rowsOf(collector: ProductionUCollector, sourceId: string, roots: number) {
	const { store, withheldReason } = drainSteps(
		collector.buildSteps({ totalRootsBySource: { [sourceId]: roots } }),
	);
	const rows = new Map<number, number[]>();
	if (!store?.table) return { rows, withheldReason: withheldReason ?? "no-table" };
	const { momentKeys, moments, spectrum } = store.table;
	const stride = moments.length / Math.max(1, momentKeys.length);
	for (const [i, key] of momentKeys.entries())
		rows.set(key, [
			...moments.subarray(i * stride, (i + 1) * stride),
			...(spectrum?.bands.subarray(i * U_BAND_STRIDE, (i + 1) * U_BAND_STRIDE) ?? []),
		]);
	return { rows, withheldReason };
}

/** Light of `a` that `b` has elsewhere, as a share of all of it, for the columns from `from`. */
function movedOf(a: ReadonlyMap<number, number[]>, b: ReadonlyMap<number, number[]>, from: number, to: number) {
	let [all, moved, mine, theirs] = [0, 0, 0, 0];
	for (const key of new Set([...a.keys(), ...b.keys()]))
		for (let c = from; c < to; c++) {
			const [x, y] = [a.get(key)?.[c] ?? 0, b.get(key)?.[c] ?? 0];
			all += Math.abs(x);
			moved += Math.abs(x - y);
			mine += x;
			theirs += y;
		}
	return { moved: all > 0 ? moved / all : moved > 0 ? 1 : 0, total: all > 0 ? Math.abs(theirs - mine) / all : 0 };
}

export async function residentCompared(scene: OpticalScene, setup: ForwardTracerSetup, roots: number) {
	const asked = await askedOf(scene, setup);
	const photons = createGpuResidentPhotons({});
	const session = photons.begin({ scene, ...asked });
	if (!(await session.ready)) return { refused: photons.status().refused };
	const { replicates, mesh } = asked;
	const leaves = mesh.cells.filter((cell) => cell.isLeaf).sort((a, b) => (a.cellId < b.cellId ? -1 : 1));
	const leafIds = leaves.map((cell) => cell.cellId);
	const leafAt = new Map(leafIds.map((id, i) => [id, i]));
	const domains = leaves.map((cell) => cell.domainKey);
	const collectorOf = (sourceId: string) =>
		createProductionUCollector({
			...asked,
			spectralMode: 'spectral-first',
			sourceIds: [sourceId],
			basisKey: 'basis',
			snapshotKey: 'snapshot',
			partitionGeneration: mesh.partitionGeneration,
			sourcesKey: sourceId,
			keepSpectrum: true,
		});
	const sources: Record<string, unknown> = {};
	for (const ctx of asked.contexts) {
		const { sourceId, kind } = ctx.source;
		if (!session.accepts(sourceId)) {
			sources[sourceId] = { kind, declined: true };
			continue;
		}
		const trace = (firstOrdinal: number, rootsPerReplicate: number) =>
			session.traceSource({ sourceId, replicates, rootsPerReplicate, firstOrdinal, stopped: () => false });
		const from = performance.now();
		const whole = await trace(0, roots);
		const gpuMs = performance.now() - from;
		const cut = roots / 4;
		const [head, tail] = [await trace(0, cut), await trace(cut, roots - cut)];
		if (!whole || !head || !tail) {
			sources[sourceId] = { kind, refused: photons.status().refused };
			continue;
		}
		const parts = mergeResidentFields(residentFieldOf(head), residentFieldOf(tail), domains);

		const sums = new Float64Array(whole.replicateSums.sums.length);
		const ledger = { launchPower: 0, absorbedPower: 0, escapedPower: 0, interceptedPower: 0, diffuseTerminatedPower: 0, rouletteResidual: 0, omittedMassBound: 0 };
		const own = collectorOf(sourceId);
		const cpuFrom = performance.now();
		for (let r = 0; r < replicates; r++) {
			const binding = validateForwardProducerBinding(ctx, `r${r}`, 0, roots);
			for (let ordinal = 0; ordinal < roots; ordinal++) {
				const root = traceForwardRoot(ctx, `r${r}`, ordinal, binding);
				for (const key of Object.keys(ledger) as (keyof typeof ledger)[]) ledger[key] += root.exclusiveBreakdown[key];
				own.collect(root);
				for (const deposit of root.closedRoot?.deposits ?? []) {
					if (deposit.payload.kind !== 'spectral-bundle') continue;
					const at = (r * leafIds.length + leafAt.get(deposit.leafId)!) * 3;
					const rgb = projectSpectralBundle(deposit.payload);
					for (let c = 0; c < 3; c++) sums[at + c]! += rgb[c]!;
				}
			}
		}
		const cpuMs = performance.now() - cpuFrom;
		const cells = (values: Float64Array) => {
			const rows = new Map<number, number[]>();
			for (let i = 0; i < values.length; i += 3) {
				const row = values.subarray(i, i + 3);
				if (row.some((v) => v !== 0)) rows.set((i / 3) % leafIds.length, Array.from(row, (v, c) => v + (rows.get((i / 3) % leafIds.length)?.[c] ?? 0)));
			}
			return rows;
		};
		const gpuU = collectorOf(sourceId);
		collectInto(gpuU, whole, leafIds);
		const [a, b] = [rowsOf(own, sourceId, replicates * roots), rowsOf(gpuU, sourceId, replicates * roots)];
		sources[sourceId] = {
			kind,
			roots: replicates * roots,
			undecided: whole.undecidedCount,
			light: movedOf(cells(sums), cells(whole.replicateSums.sums), 0, 3),
			glossy: { rows: a.rows.size, withheld: [a.withheldReason, b.withheldReason], power: movedOf(a.rows, b.rows, 3, 4), moments: movedOf(a.rows, b.rows, 0, 3), bands: movedOf(a.rows, b.rows, 4, 4 + U_BAND_STRIDE) },
			ledger: Math.max(...(Object.keys(ledger) as (keyof typeof ledger)[]).map((key) => Math.abs(whole.ledger[key] - ledger[key]) / ledger.launchPower)),
			/** Sums that the source in two prefixes has other than at once: rounding belongs to the root. */
			split: whole.replicateSums.sums.reduce((n, sum, i) => n + Number(Math.abs(sum - parts.replicateSums.sums[i]!) > (whole.undecidedCount ? 1e-9 * Math.abs(sum) : 0)), 0),
			splitCounts: (['queries', 'coincident', 'rouletteKills', 'deposits', 'truncated', 'missed'] as const).filter((key) => whole.ledger[key] !== parts.ledger[key]),
			gpuMs,
			cpuMs,
		};
	}
	session.end();
	return { sources, leaves: leafIds.length, status: photons.status() };
}

/** The moments and bands that the samples or sums of a gathered block come to, over all its cells. */
export function gatheredMoments(block: GatherBlock, setup: GatherSetup, _request: GatherRequest): Float64Array {
	const out = new Float64Array(4 + U_BAND_STRIDE);
	const { cells } = setup;
	eachGathered(block, (cell, payload, toward) => {
		const material = cells.material[cell]!;
		const response = material < 0 ? null : matteResponseOf(setup.receivers.get(cells.materials[material]!)!);
		if (!response?.separable) return;
		const n = cells.frames.subarray(4 * cell, 4 * cell + 3);
		const cos = toward[0] * n[0]! + toward[1] * n[1]! + toward[2] * n[2]!;
		if (!(cos > 1e-12)) return;
		const into =
			response.descriptor.family === 'lambert-uncoupled'
				? 1
				: response.kernel.material.incidentFactor([Math.sqrt(Math.max(0, 1 - cos * cos)), 0, cos]) / Math.PI;
		const stride = spectralBundleStride(payload);
		for (const [j, weight] of payload.weights.entries()) {
			const node = payload.firstNode + j * stride;
			out[3]! += weight;
			for (let c = 0; c < 3; c++) {
				const term = weight * into * response.terms[0]![3 * node + c]!;
				out[c]! += term;
				out[4 + 3 * NODE_BAND[node]! + c]! += term;
			}
		}
	});
	const { moments } = block;
	for (let i = 0; moments && i < moments.moments.length; i++) out[i % 4]! += moments.moments[i]!;
	for (let i = 0; moments?.bands && i < moments.bands.length; i++) out[4 + (i % U_BAND_STRIDE)]! += moments.bands[i]!;
	return out;
}
