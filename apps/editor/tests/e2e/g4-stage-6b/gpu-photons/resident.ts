/** The roots that the GPU adds up by itself, against the same roots traced one by one. */
import { report } from './fallback';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { traceForwardRoot, validateForwardProducerBinding } from '$lib/render/g4/forward-transport';
import type { GatherBlock, GatherRequest, GatherSetup } from '$lib/render/g4/gather-block';
import { eachGathered } from '$lib/render/g4/gather-block';
import { matteResponseOf } from '$lib/render/g4/matte-response';
import { createProductionUCollector, type ProductionUCollector } from '$lib/render/g4/production-u-store';
import { mergeResidentFields, residentFieldOf } from '$lib/render/g4/resident-results';
import { WS6_BASE_ROOTS, ws6ProductionPlanSteps } from '$lib/render/g4/ws6-allocation';
import { GATHERED_PLANE, type ResidentPhotonBeginInput, type ResidentPhotonSourceResult, type SolveHelp } from '$lib/render/g4/solve-help';
import { U_BAND_STRIDE } from '$lib/render/g4/u-receiver-table';
import { NODE_BAND, projectSpectralBundle, spectralBundleStride } from '$lib/render/g4/wavelength-lanes';
import { openCausticContinuation, type ForwardTracerSetup } from '$lib/render/g4/ws6-caustic-continuation';
import { createGpuResidentPhotons } from '$lib/render/gpu-photons/resident-photons';
import { addScoredRoots, noScoredRoots, scoredTable } from '$lib/render/gpu-photons/scored-counts';
import { NOTE_LEAVES, NOTE_MANY_LEAVES, NOTE_NO_LEAF } from '$lib/render/gpu-photons/wgsl/resident-photons';
import { NOTE_LEAF_BITS, NOTE_LEAF_MASK } from '$lib/render/gpu-photons/wgsl/scored-counts';
import { createResidentFieldGpuOps } from '$lib/render/gpu-photons/resident-field-gpu';
import { gatherSheetsSteps, isGatheredSource } from '$lib/render/g4/receiver-gather';
import { reflectsBroadly } from '$lib/render/g4/reflected-gather';
import { packGatherCellsSteps } from '$lib/render/g4/gather-block';
import { reconstructLanesSteps } from '$lib/render/g4/shared-lanes';
import { ws6FieldOperatorSteps } from '$lib/render/g4/caustic-producer';
import { helmert } from '$lib/render/g4/ws6-field-noise';
import { createGpuGatherTracer } from '$lib/render/gpu-photons/gather-tracer';
import { PAGE } from '$lib/render/gpu-photons/wgsl/resident-light';
import { terminalMomentsOf } from '$lib/render/g4/resident-solve';
import { createResidentLightSolver, type LightSlot, type ResidentLight, type ResidentLightSolver, type ResidentSourceLight } from '$lib/render/gpu-photons/resident-light';
import { createGpuNeumannReconstructor, packWs6OperatorForGpu } from '$lib/render/gpu-photons/resident-reconstruct-gpu';
import { i53ToLimbs, residentQuantum } from '$lib/render/g4/resident-pages';
import { createFaults } from '$lib/render/gpu-view/faults';
import { type GpuDevice, openDevice, USAGE } from '$lib/render/gpu-view/device';
import { CELL } from '$lib/render/gpu-view/receiver-pack';
import { drainSteps } from '$lib/render/optics/cooperative';
import { holdDeferredScoring } from '$lib/render/g4/ws6-deferred-scoring';
import type { OpticalScene } from '$lib/render/optics/scene';

/** What a production session asks the resident photons for. */
export async function askedOf(scene: OpticalScene, setup: ForwardTracerSetup) {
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


const joined = (a: Float64Array, b: Float64Array) => {
	const all = new Float64Array(a.length + b.length);
	all.set(a);
	all.set(b, a.length);
	return all;
};

type Scored = NonNullable<ResidentPhotonSourceResult['scored']>;
/** A cell and the channels that a root brought to it, as its note has them. */
const litWord = (cell: number, mask: number) => (cell | (mask << NOTE_LEAF_BITS)) >>> 0;
const rootText = (words: Iterable<number>) => [...words].sort((a, b) => a - b).join();

/** What each root of a replicate lit, as far as the trace tells: from its notes, and from those that the CPU handed on. */
function rootsTold({ notes, stride, loose }: Scored, replicates: number) {
	const told = Array.from({ length: replicates }, () => [] as string[]);
	let unnamed = 0;
	for (let i = 0; notes && i < replicates * stride; i++) {
		const words = notes.subarray(8 * i + 4, 8 * i + 8);
		if (words[0] === NOTE_MANY_LEAVES) unnamed++;
		else {
			const lit = words.filter((word) => word !== NOTE_NO_LEAF && word >>> NOTE_LEAF_BITS);
			if (lit.length) told[Math.floor(i / stride)]!.push(rootText(lit));
		}
	}
	let handed = 0;
	for (let at = 0; at < loose.length; ) {
		const [replicate, count] = [loose[at]!, loose[at + 1]!];
		const lit = loose.subarray(at + 2, (at += 2 + count)).filter((word) => word >>> NOTE_LEAF_BITS);
		handed++;
		// A root may reach one cell more than once.
		const masks = new Map<number, number>();
		for (const word of lit) masks.set(word & NOTE_LEAF_MASK, (masks.get(word & NOTE_LEAF_MASK) ?? 0) | (word >>> NOTE_LEAF_BITS));
		if (lit.length) told[replicate]!.push(rootText([...masks].map(([cell, mask]) => litWord(cell, mask))));
	}
	return { told, unnamed, handed };
}

/** Roots of one list that the other has no like of, both ways. */
function rootsApart(a: readonly string[], b: readonly string[]): number {
	const left = new Map<string, number>();
	for (const text of a) left.set(text, (left.get(text) ?? 0) + 1);
	for (const text of b) left.set(text, (left.get(text) ?? 0) - 1);
	return [...left.values()].reduce((sum, count) => sum + Math.abs(count), 0);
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
	// Goals to count roots by: every cell and every domain, in each channel.
	const goals = [...leafIds.keys()]
		.map((leaf) => [leaf])
		.concat([...new Set(domains)].map((domain) => [...leafIds.keys()].filter((leaf) => domains[leaf] === domain)))
		.flatMap((cells) => [0, 1, 2].map((channel) => ({ cells, channel })));
	const table = scoredTable(goals.map((goal, objective) => ({ ...goal, objective })), leafIds, goals.map((_, i) => `goal-${i}`));
	const goalsOf = new Map<number, number[]>();
	for (const [goal, { cells, channel }] of goals.entries())
		for (const leaf of cells) {
			const at = 3 * leaf + channel;
			goalsOf.set(at, [...(goalsOf.get(at) ?? []), goal]);
		}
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
			session.traceSource({ sourceId, replicates, rootsPerReplicate, firstOrdinal, scored: table, stopped: () => false });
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
		const counted = new Uint32Array(replicates * goals.length);
		/** What every root lit, by the CPU alone: `[replicate][ordinal]`. */
		const litBy = Array.from({ length: replicates }, () => [] as string[]);
		const many = new Set<number>();
		const cpuFrom = performance.now();
		for (let r = 0; r < replicates; r++) {
			const binding = validateForwardProducerBinding(ctx, `r${r}`, 0, roots);
			for (let ordinal = 0; ordinal < roots; ordinal++) {
				const root = traceForwardRoot(ctx, `r${r}`, ordinal, binding);
				for (const key of Object.keys(ledger) as (keyof typeof ledger)[]) ledger[key] += root.exclusiveBreakdown[key];
				own.collect(root);
				const lit = new Set<number>();
				const masks = new Map<number, number>();
				for (const deposit of root.closedRoot?.deposits ?? []) {
					if (deposit.payload.kind !== 'spectral-bundle') continue;
					for (const [c, value] of projectSpectralBundle(deposit.payload).entries())
						if (value !== 0) {
							const leaf = leafAt.get(deposit.leafId)!;
							for (const goal of goalsOf.get(3 * leaf + c) ?? []) lit.add(goal);
							masks.set(leaf, (masks.get(leaf) ?? 0) | (1 << c));
						}
				}
				litBy[r]!.push(rootText([...masks].map(([cell, mask]) => litWord(cell, mask))));
				if (masks.size > NOTE_LEAVES) many.add(ordinal);
				for (const goal of lit) counted[r * goals.length + goal]! += 1;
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
		/** Counts that differ, as a share of all counts, and how many are above the CPU's. */
		const countedAs = (result: ResidentPhotonSourceResult) => {
			const theirs = noScoredRoots(table, replicates);
			if (!result.scored || !addScoredRoots(theirs, result.scored, table, replicates)) return { apart: 1, above: -1 };
			let [all, apart, above] = [0, 0, 0];
			for (const [i, count] of counted.entries()) {
				const own = theirs[(i % goals.length) * replicates + Math.floor(i / goals.length)]!;
				all += count;
				apart += Math.abs(own - count);
				above += Number(own > count);
			}
			return { apart: all > 0 ? apart / all : 0, above };
		};
		// The same roots with no goals known: they are counted from their notes afterwards.
		const noted = await session.traceSource({ sourceId, replicates, rootsPerReplicate: roots, stopped: () => false });
		// As a solve has them: the first roots before the goals are known, and the rest after.
		const early = await session.traceSource({ sourceId, replicates, rootsPerReplicate: cut, firstOrdinal: 0, stopped: () => false });
		const inTwo = noScoredRoots(table, replicates);
		const added = [early, tail].every((part) => part?.scored && addScoredRoots(inTwo, part.scored, table, replicates));
		const atOnce = noScoredRoots(table, replicates);
		addScoredRoots(atOnce, whole.scored!, table, replicates);
		/** Roots kept until the goals are named: in two looks, and in a whole look of a base. */
		const later = holdDeferredScoring({ replicates, capacity: null });
		const rest = await session.traceSource({ sourceId, replicates, rootsPerReplicate: roots - cut, firstOrdinal: cut, stopped: () => false });
		later.keep(sourceId, { firstOrdinal: 0, count: cut }, early?.scored);
		later.keep(sourceId, { firstOrdinal: cut, count: roots - cut }, rest?.scored);
		const loss = later.lossOf(sourceId);
		const then = drainSteps(later.countSteps(sourceId, table, roots));
		const base = await session.traceSource({ sourceId, replicates, rootsPerReplicate: 4096, firstOrdinal: 0, stopped: () => false });
		const whole4096 = holdDeferredScoring({ replicates, capacity: null });
		whole4096.keep(sourceId, { firstOrdinal: 0, count: 4096 }, base?.scored);
		const keptForLater = {
			loss,
			baseLoss: whole4096.lossOf(sourceId),
			apart: then ? then.reduce((n, count, i) => n + Number(count !== atOnce[i]), 0) : -1,
			loose: base?.scored?.of?.loose.length ?? -1,
			undecided: base?.undecidedCount ?? -1,
			asked: base?.scored?.of?.asked?.roots.reduce((n, count) => n + count, 0) ?? -1,
		};
		const told = noted?.scored && rootsTold(noted.scored, replicates);
		/** Roots that light more cells than a note names, each alone: by the kernel, and by what is handed on without it. */
		const single = { roots: 0, overflowing: 0, undecided: 0, kernelApart: 0, replayApart: 0, replayed: 0, of: many.size };
		for (const ordinal of [...many].slice(0, 32)) {
			const [known, late] = [await trace(ordinal, 1), await session.traceSource({ sourceId, replicates, rootsPerReplicate: 1, firstOrdinal: ordinal, stopped: () => false })];
			if (!known?.scored || !late?.scored) throw new Error(`single root: ${photons.status().refused}`);
			single.undecided += known.undecidedCount;
			const kernel = noScoredRoots(table, replicates);
			addScoredRoots(kernel, known.scored, table, replicates);
			const handed = rootsTold(late.scored, replicates);
			single.replayed += handed.handed;
			for (let r = 0; r < replicates; r++) {
				const masks = Array.from(leafIds, (_, leaf) => [0, 1, 2].reduce((mask, c) => mask | (kernel[(3 * leaf + c) * replicates + r]! << c), 0));
				const seen = rootText(masks.flatMap((mask, cell) => (mask ? [litWord(cell, mask)] : [])));
				single.roots++;
				single.overflowing += Number(litBy[r]![ordinal]!.split(',').length > NOTE_LEAVES);
				single.kernelApart += Number(seen !== litBy[r]![ordinal]);
				single.replayApart += Number((handed.told[r]![0] ?? '') !== seen);
			}
		}
		const gpuU = collectorOf(sourceId);
		collectInto(gpuU, whole, leafIds);
		const [a, b] = [rowsOf(own, sourceId, replicates * roots), rowsOf(gpuU, sourceId, replicates * roots)];
		sources[sourceId] = {
			kind,
			roots: replicates * roots,
			undecided: whole.undecidedCount,
			scored: countedAs(whole),
			scoredOfNotes: noted && countedAs(noted),
			/** Goals and replicates whose count depends on when the goals were known. */
			scoredInTwo: added ? inTwo.reduce((n, count, i) => n + Number(count !== atOnce[i]), 0) : -1,
			keptForLater,
			byRoot: told && {
				lit: litBy.reduce((n, roots) => n + roots.filter(Boolean).length, 0),
				apart: litBy.reduce((n, roots, r) => n + rootsApart(roots.filter(Boolean), told.told[r]!), 0),
				unnamed: told.unnamed,
				handed: told.handed,
			},
			single,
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

/** One domain of many cells, each of them dim beside the most that the source could bring to one. */
export async function domainOfDimCells() {
	const [cells, watts, replicates] = [100, 10, 8];
	const device = (await openDevice())!;
	const ops = await createResidentFieldGpuOps(device);
	// The sun of the counterexample: irradiance 1000 into an aperture of radius 10.
	const quantum = residentQuantum(1000 * Math.PI * 100 * 4 * 64 * 1024);
	const words = new Uint32Array(replicates * cells * 6);
	for (let i = 0; i < words.length / 2; i++) words.set(i53ToLimbs(watts * quantum), 2 * i);
	const [leaves, domains] = [words, new Uint32Array(cells)].map((data) => {
		const buffer = device.createBuffer({ size: data.byteLength, usage: USAGE.storage | USAGE.to });
		device.queue.writeBuffer(buffer, 0, data);
		return buffer;
	});
	const totals = await ops.reduceDomains({ accumLeaf: leaves!, leafDomain: domains!, leafCount: cells, replicates, domainCount: 1, quantum, rootsPerReplicate: 1 });
	return { expected: cells * watts, totals: Array.from(totals!) };
}

/** Everything of a source that its roots decide, as text: two of the same roots have to agree in every bit. */
const textOf = (result: ResidentPhotonSourceResult) => {
	// What roots are counted by depends on how they were traced; the counts have their own check.
	const { elapsedMs: _, scored: __, ...kept } = result;
	return Object.fromEntries(
		Object.entries(kept).map(([part, value]) => [
			part,
			JSON.stringify(value, (_, v) =>
				v instanceof Map ? [...v].sort(([a], [b]) => (a < b ? -1 : 1)) : ArrayBuffer.isView(v) ? Array.from(v as Float64Array, String) : v,
			),
		]),
	);
};

/** The plan of a solve, aims and all, with as many roots as are traced here. */
function withRoots(setup: ForwardTracerSetup, perReplicate: number, before?: ForwardTracerSetup): ForwardTracerSetup {
	const aimsOf = ({ sourceId, aims }: ForwardTracerSetup['plan']['sources'][number]) => {
		const kept = before?.plan.sources.find((source) => source.sourceId === sourceId)?.aims;
		const boxes = (of: typeof aims) => (of?.aimed ?? []).map(([path]) => path).sort().join();
		return kept && boxes(kept) === boxes(aims) ? { aims: kept } : {};
	};
	const exponent = Math.max(0, Math.ceil(Math.log2((perReplicate * setup.plan.replicateCount) / WS6_BASE_ROOTS)));
	const { contract: _, planKey: __, milestones: ___, deterministicZeroSources: ____, terminalTargets: _____, sources, ...rest } = setup.plan;
	const made = drainSteps(
		ws6ProductionPlanSteps({
			...rest,
			sources: sources.map((source) => ({ ...source, ...aimsOf(source), exponent, targetRoots: WS6_BASE_ROOTS * 2 ** exponent, capRoots: Math.max(source.capRoots, WS6_BASE_ROOTS * 2 ** exponent) })),
		}),
	);
	if (!made.ok) throw new Error(made.message);
	const budget = { ...setup.job.budget!, rootsPerReplicate: (WS6_BASE_ROOTS * 2 ** exponent) / setup.plan.replicateCount };
	return { ...setup, plan: made.plan, job: { ...setup.job, budget } };
}

/**
 * One edit after another, at the roots that a solve traces: by photons that saw the World before, and by
 * photons that saw nothing.
 */
export async function residentRepaired(
	states: readonly { name: string; scene: OpticalScene; setup: ForwardTracerSetup }[],
	roots: number,
	/** Sources in reverse order every other edit, new aims for one, and all that may go evicted before every Undo. */
	shaken = false,
) {
	// More is repaired here than pays, to see that it is right.
	const capacity = createOpticalCapacity({ gpu: 2 ** 31, cpu: 2 ** 31 });
	const photons = createGpuResidentPhotons({ repairShare: 0.5, capacity });
	/** Takes all the room that there is, as a cache that saves more than any other would, and gives it back. */
	const squeeze = () => {
		const taken = [];
		for (let gpu = 2 ** 31; gpu >= 4096; gpu /= 2) {
			const lease = capacity.reserve('g4-test-squeeze', { gpu, cpu: 0 }, 'reproducible-cache', 1e12);
			if (lease) taken.push(lease);
		}
		for (const lease of taken) lease.release();
	};
	const result = [];
	let last: ForwardTracerSetup | undefined;
	let leftBefore: ReadonlyMap<string, number> = new Map();
	const buffers = new Map<string, unknown>();
	for (const [place, { name: edit, scene, setup }] of states.entries()) {
		if (shaken && edit.endsWith('undone')) squeeze();
		if (shaken && place === 2) last = undefined;
		// Paths are compared at one aim, as the solve of an edit keeps it while it serves (`choosePathBudget`).
		const planned: ForwardTracerSetup = withRoots(setup, roots, last);
		last = planned;
		const asked = await askedOf(scene, planned);
		const cellIds = asked.mesh.cells.filter((cell) => cell.isLeaf).map((cell) => cell.cellId).sort((a, b) => (a < b ? -1 : 1));
		const goals = cellIds.flatMap((_, leaf) => [0, 1, 2].map((channel) => ({ cells: [leaf], channel })));
		const table = scoredTable(goals.map((goal, objective) => ({ ...goal, objective })), cellIds, goals.map((_, i) => `goal-${i}`));
		// Whoever repairs knows the goals at every other edit, and whoever traces anew at the others.
		const trace = async (own: typeof photons) => {
			const scored = (place % 2 === 1) === (own === photons) ? { scored: table } : {};
			const session = own.begin({ scene, ...asked });
			if (!(await session.ready)) throw new Error(own.status().refused ?? 'not-ready');
			const traced: { sourceId: string; ms: number; found: ResidentPhotonSourceResult | null; hit: boolean }[] = [];
			const contexts = shaken && place % 2 && own === photons ? [...asked.contexts].reverse() : asked.contexts;
			for (const { source: { sourceId } } of contexts) {
				if (!session.accepts(sourceId)) continue;
				const [hits, from] = [own.status().repairHits, performance.now()];
				const light = await session.traceLight!({ sourceId, replicates: asked.replicates, rootsPerReplicate: roots, ...scored, stopped: () => false });
				const found = light && (await light.mirror());
				if (light && own === photons) {
					const { base, replaced } = light.kept;
					for (const [part, buffer] of [['leaf', base.leafRows.data], ['moment', base.momentRows.data]] as const) {
						const key = `${sourceId}:${part}`;
						// The buffer itself, not one like it.
						if (replaced && own.status().repairHits > hits) (buffers.get(key) === buffer ? backing.same++ : backing.other++);
						buffers.set(key, buffer);
					}
					light.kept.letGo();
				} else light?.kept.letGo();
				traced.push({ sourceId, ms: performance.now() - from, found, hit: own.status().repairHits > hits });
			}
			session.end();
			return traced.sort((a, b) => (a.sourceId < b.sourceId ? -1 : 1));
		};
		const before = photons.status();
		const backing = { same: 0, other: 0 };
		const mine = await trace(photons);
		const after = photons.status();
		const fresh = createGpuResidentPhotons({});
		const theirs = await trace(fresh);
		const apart: string[] = [];
		for (const [i, { sourceId, found }] of mine.entries()) {
			const other = theirs[i]!.found;
			if (!found || !other) {
				apart.push(`${sourceId}: refused ${after.refused ?? fresh.status().refused}`);
				continue;
			}
			const [a, b] = [textOf(found), textOf(other)];
			for (const part of Object.keys(a))
				if (a[part] !== b[part]) {
					const at = [...a[part]!].findIndex((c, k) => c !== b[part]![k]);
					apart.push(`${sourceId}: ${part} ${a[part]!.slice(Math.max(0, at - 60), at + 40)} for ${b[part]!.slice(at, at + 40)}`);
				}
		}
		/** Roots that lit a cell in a channel, by the one and by the other. */
		const support = { early: place % 2 === 1 ? 'repaired' : 'anew', roots: 0, apart: 0, unnamed: 0, handed: 0 };
		for (const [i, { sourceId, found, hit }] of mine.entries()) {
			if (!hit) continue;
			const both = [found, theirs[i]!.found].map((of) => {
				const counts = noScoredRoots(table, asked.replicates);
				if (!of?.scored || !addScoredRoots(counts, of.scored, table, asked.replicates)) apart.push(`${sourceId}: no support`);
				if (of?.scored?.key === null) {
					const { unnamed, handed } = rootsTold(of.scored, asked.replicates);
					support.unnamed += unnamed;
					support.handed += handed;
				}
				return counts;
			});
			support.roots += both[1]!.reduce((sum, count) => sum + count, 0);
			support.apart += both[1]!.reduce((sum, count, k) => sum + Math.abs(count - both[0]![k]!), 0);
		}
		const left = new Map(mine.map(({ sourceId, found }) => [sourceId, found?.undecidedCount ?? 0]));
		const msOf = (all: typeof mine, hit: boolean) => Math.round(all.reduce((sum, { ms }, i) => sum + (mine[i]!.hit === hit ? ms : 0), 0));
		result.push({
			edit,
			evictions: capacity.stats().evictions,
			sources: mine.length,
			repaired: after.repairHits - before.repairHits,
			undone: after.undoHits - before.undoHits,
			reused: after.repairRootsReused - before.repairRootsReused,
			retraced: after.repairRootsRetraced - before.repairRootsRetraced,
			declined: after.repairDeclined,
			/** Pages whose light stayed on the GPU where it was, and those that the edit replaced. */
			pages: { kept: after.pagesKept - before.pagesKept, replaced: after.pagesReplaced - before.pagesReplaced, wholeRepacks: after.wholeRepacks - before.wholeRepacks },
			bytes: { kept: after.keptLightBytes - before.keptLightBytes, new: after.newLightBytes - before.newLightBytes },
			/** Buffers of the light before that the light after reads as well. */
			backing,
			support,
			undecided: theirs.reduce((sum, { found }) => sum + (found?.undecidedCount ?? 0), 0),
			/** Repaired sources that leave more roots to the CPU than before the edit. */
			leftMore: mine.filter(({ sourceId, hit }) => hit && left.get(sourceId)! > (leftBefore.get(sourceId) ?? 0)).length,
			/** Of the repaired sources alone. */
			ms: msOf(mine, true),
			freshMs: msOf(theirs, true),
			apart,
		});
		fresh.release();
		leftBefore = left;
	}
	photons.release();
	return result;
}

/**
 * A repair whose session ends at every moment in turn that it waits for the GPU. It may use nothing that
 * went with the session: the page that runs the work of a worker ends the whole device over that.
 */
export async function residentGivenUp(
	[before, after]: readonly { name: string; scene: OpticalScene; setup: ForwardTracerSetup }[],
	roots: number,
) {
	const real = (await openDevice())!;
	const dead = new WeakSet<object>();
	const used: string[] = [];
	let tick = () => {};
	const told = <T>(answer: Promise<T>) => answer.finally(() => tick());
	const check = (what: string, ...buffers: unknown[]) => {
		for (const buffer of buffers) if (dead.has(buffer as object)) used.push(what);
	};
	const device = {
		limits: real.limits,
		lost: real.lost,
		queue: {
			writeBuffer: (...args: Parameters<GpuDevice['queue']['writeBuffer']>) => (check('write', args[0]), real.queue.writeBuffer(...args)),
			submit: (commands: unknown[]) => real.queue.submit(commands),
			onSubmittedWorkDone: () => told(real.queue.onSubmittedWorkDone()),
		},
		createBuffer(from: Parameters<GpuDevice['createBuffer']>[0]) {
			const buffer = real.createBuffer(from);
			const [destroy, mapAsync] = [buffer.destroy.bind(buffer), buffer.mapAsync.bind(buffer)];
			return Object.assign(buffer, {
				destroy: () => (dead.add(buffer), destroy()),
				mapAsync: (...args: Parameters<typeof mapAsync>) => (check('map', buffer), told(mapAsync(...args))),
			});
		},
		createBindGroup(from: { entries: readonly { binding: number; resource: { buffer?: unknown } }[] }) {
			for (const { binding, resource } of from.entries) check(`binding ${binding} of ${from.entries.length}`, resource.buffer);
			return real.createBindGroup(from);
		},
		createCommandEncoder() {
			const encoder = real.createCommandEncoder();
			return {
				beginComputePass: () => encoder.beginComputePass(),
				clearBuffer: (...args: Parameters<typeof encoder.clearBuffer>) => (check('clear', args[0]), encoder.clearBuffer(...args)),
				copyBufferToBuffer: (...args: Parameters<typeof encoder.copyBufferToBuffer>) => (check('copy', args[0], args[2]), encoder.copyBufferToBuffer(...args)),
				finish: () => encoder.finish(),
			};
		},
		createShaderModule: (from: { code: string }) => real.createShaderModule(from),
		createBindGroupLayout: (from: object) => real.createBindGroupLayout(from),
		createPipelineLayout: (from: object) => real.createPipelineLayout(from),
		createComputePipelineAsync: (from: object) => real.createComputePipelineAsync(from),
		pushErrorScope: (filter: 'out-of-memory' | 'validation') => real.pushErrorScope(filter),
		popErrorScope: () => told(real.popErrorScope()),
		addEventListener: (...args: Parameters<GpuDevice['addEventListener']>) => real.addEventListener(...args),
		destroy: () => real.destroy(),
	} as GpuDevice;
	const capacity = createOpticalCapacity({ gpu: 2 ** 31, cpu: 2 ** 31 });
	const [first, last] = [before!, after!].map(({ scene, setup }) => ({ scene, setup: withRoots(setup, roots) }));
	const asked = { before: await askedOf(first!.scene, first!.setup), after: await askedOf(last!.scene, last!.setup) };
	/** Ends at the `n`th answer of the GPU; whether it came to light before that. */
	const trace = async (photons: ReturnType<typeof createGpuResidentPhotons>, which: 'before' | 'after', n: number) => {
		const session = photons.begin({ scene: (which === 'before' ? first : last)!.scene, ...asked[which] });
		if (!(await session.ready)) throw new Error(photons.status().refused ?? 'not-ready');
		const sourceId = asked[which].contexts.map(({ source }) => source.sourceId).find((id) => session.accepts(id))!;
		let [answers, ended] = [0, false];
		tick = () => {
			if (++answers !== n) return;
			ended = true;
			session.end();
		};
		const light = await session.traceLight!({ sourceId, replicates: asked[which].replicates, rootsPerReplicate: roots, stopped: () => ended });
		tick = () => {};
		light?.kept.letGo();
		session.end();
		return !ended;
	};
	let [ends, repaired] = [0, 0];
	const apart: string[] = [];
	for (let n = 1, whole = false; !whole; n++) {
		if (n > 400) throw new Error('A repair that never ends.');
		// One of its own, as light that it remembers leaves nothing to repair.
		const photons = createGpuResidentPhotons({ repairShare: 1, capacity, device: async () => device });
		await trace(photons, 'before', 0);
		used.length = 0;
		whole = await trace(photons, 'after', n);
		if (!whole) ends++;
		repaired += photons.status().repairHits;
		photons.release();
		for (const what of new Set(used)) apart.push(`${n}: ${what}`);
	}
	await real.queue.onSubmittedWorkDone();
	// The last table of each kind waits for another World for as long as there is a device.
	real.destroy();
	await real.lost;
	await new Promise((done) => setTimeout(done, 50));
	const left = capacity.stats().used;
	return { ends, repaired, left, apart };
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

/**
 * The light of a solve that never leaves the GPU, against the same integers brought here, added in
 * doubles and reconstructed by the CPU: every page, the sums of slots and the noise of the field.
 */
/** Numbers of two solves of one light that are not the same to the last bit. */
async function unlikeLight(a: ResidentLight, b: ResidentLight): Promise<number> {
	const differ = (one: Float32Array | null, other: Float32Array | null) => {
		if (!one || !other || one.length !== other.length) return Infinity;
		const [mine, theirs] = [one, other].map((all) => new Uint32Array(all.buffer, all.byteOffset, all.length));
		return mine!.reduce((sum, word, i) => sum + (word === theirs![i] ? 0 : 1), 0);
	};
	const told = (light: ResidentLight) =>
		JSON.stringify([light.noise, [...light.pages].map(([id, { checks }]) => [id, checks]), [...light.tallies].map(([id, all]) => [id, ...Object.values(all).map((own) => own && Array.from(own))])]);
	let sum = told(a) === told(b) ? 0 : 1;
	for (const id of a.pages.keys()) sum += differ(await a.read(id), await b.read(id));
	return sum + differ(await a.readIrradiance(), await b.readIrradiance()) + differ(await a.readShown(), await b.readShown());
}

/** Lights of one World after the other, all by one solver, against one that saw none of the others. */
export async function residentLitEdited(states: readonly { name: string; scene: OpticalScene; setup: ForwardTracerSetup }[], roots: number) {
	const device = (await openDevice())!;
	const ops = await createResidentFieldGpuOps(device);
	const chain = { device, solver: await createResidentLightSolver(device, ops, await createGpuNeumannReconstructor(device)), held: [] as ResidentLight[] };
	const out = [];
	for (const { name, scene, setup } of states) out.push({ edit: name, ...(await residentLit(scene, setup, roots, chain)) });
	for (const light of chain.held) light.letGo();
	return out;
}

export async function residentLit(scene: OpticalScene, setup: ForwardTracerSetup, roots: number, chain?: { device: GpuDevice; solver: ResidentLightSolver; held: ResidentLight[] }) {
	const asked = await askedOf(scene, setup);
	const device = chain?.device ?? (await openDevice())!;
	const photons = createGpuResidentPhotons({ device: async () => device });
	const session = photons.begin({ scene, ...asked });
	if (!(await session.ready)) return { refused: photons.status().refused };
	const { replicates, mesh, bindings, leafPatchKeys, contexts, shadingByMaterialId } = asked;
	const leaves = mesh.cells.filter((cell) => cell.isLeaf).sort((a, b) => (a.cellId < b.cellId ? -1 : 1));
	const n = leaves.length;
	const areas = Float64Array.from(leaves, (leaf) => leaf.coveredAreaM2);
	const { fog, weather, rectEmitters, shading } = contexts[0]!;
	const sheets = drainSteps(gatherSheetsSteps(scene));
	/** Nothing is gathered where there is no sheet to gather through. */
	const gathered = sheets.groups.length ? contexts.map(({ source }) => source).filter(isGatheredSource) : [];
	const own: GatherSetup = {
		cells: drainSteps(packGatherCellsSteps(mesh, leaves, bindings, leafPatchKeys)),
		sources: gathered,
		sheetCount: sheets.byPath.size,
		air: { fog, weather, rectEmitters } as GatherSetup['air'],
		seed: 12345,
		receivers: shadingByMaterialId,
		surfaces: shading,
	};
	const samples = { direct: 4, reflected: 2 };
	const requests: GatherRequest[] = [];
	const broad = [...shading.values()].some(reflectsBroadly);
	for (const [source, { kind }] of gathered.entries())
		for (const batch of kind === 'distant' && broad ? [null, 0, 1, 2, 3, 4, 5, 6, 7] : [null])
			for (let from = 0, size = batch === null ? 256 : 1024; from < n; from += size)
				requests.push({ source, from, to: Math.min(n, from + size), samples: batch === null ? samples.direct : samples.reflected, batches: 8, batch, visit: 0 });
	const tracer = createGpuGatherTracer({ device: async () => device });
	const gather = async (keep: boolean) => {
		let tell = () => {};
		const held = tracer.gather({ scene, setup: own, keep, onRoom: () => tell() });
		for (let i = 0; i < 1200 && !(held.helpers()[0]?.room! > 0) && !tracer.status().refused; i++) await new Promise((resolve) => setTimeout(resolve, 20));
		const [helper] = held.helpers();
		if (!helper) throw new Error(`no-gatherer: ${tracer.status().refused}`);
		const from = performance.now();
		const blocks: Promise<GatherBlock | null>[] = [];
		for (const request of requests) {
			while (helper.room <= 0) await new Promise<void>((resolve) => (tell = resolve));
			blocks.push(helper.gather(request));
		}
		return { held, blocks: await Promise.all(blocks), ms: performance.now() - from };
	};
	const [rows, kept] = gathered.length ? [await gather(false), await gather(true)] : [null, null];
	const planes = kept?.held.kept?.();
	const notes = await planes?.notes();
	if (gathered.length && (!planes || !notes)) return { refused: `planes: ${tracer.status().refused}` };

	/** Worst of `b` against `a`, over the size of the largest of `a`. */
	const off = (a: ArrayLike<number>, b: ArrayLike<number>) => {
		let [most, worst] = [0, a.length === b.length ? 0 : Number.POSITIVE_INFINITY];
		for (let i = 0; i < a.length; i++) {
			most = Math.max(most, Math.abs(a[i]!));
			worst = Math.max(worst, Math.abs(a[i]! - b[i]!));
		}
		return most > 0 ? worst / most : worst;
	};
	const worst: Record<string, number> = {};
	const note = (part: string, value: number) => void (worst[part] = Math.max(worst[part] ?? 0, value));
	const plane = new Map<number, Float64Array>();
	for (const s of gathered.keys()) {
		if (!planes || !notes || !rows) break;
		const here = (await planes.read(s))!;
		plane.set(s, here);
		const sums = new Float64Array(n * 48);
		const lit = new Float64Array(32);
		const moments = new Float64Array(n * 40);
		const shown = new Float64Array(n * 3);
		const sheetLit = new Float64Array(2 * 8 * planes.sheetPaths.length * 3);
		for (const [i, request] of requests.entries()) {
			if (request.source !== s) continue;
			const block = rows.blocks[i]!;
			const mirrored = request.batch !== null;
			const count = request.to - request.from;
			for (let k = 0; k < block.sums.length; k++) {
				const b = (request.batch ?? Math.floor(k / (3 * count))) + (mirrored ? 8 : 0);
				sums[(b * n + request.from) * 3 + (k % (3 * count))]! += block.sums[k]!;
			}
			for (let b = 0; b < block.lit.length / 2; b++) {
				const at = 2 * ((request.batch ?? b) + (mirrored ? 8 : 0));
				lit[at]! += block.lit[2 * b]!;
				lit[at + 1] = Math.max(lit[at + 1]!, block.lit[2 * b + 1]!);
				for (let p = 0; block.sheetLit && p < planes.sheetPaths.length; p++) {
					const [to, from] = [3 * ((at / 2) * planes.sheetPaths.length + p), 3 * (b * planes.sheetPaths.length + p)];
					sheetLit[to]! += block.sheetLit[from]!;
					sheetLit[to + 1]! += block.sheetLit[from + 1]!;
					sheetLit[to + 2] = Math.max(sheetLit[to + 2]!, block.sheetLit[from + 2]!);
				}
			}
			if (block.shown) for (let k = 0; k < block.shown.length; k++) shown[3 * request.from + k]! += block.shown[k]!;
			for (const [k, cell] of (block.moments?.cells ?? []).entries()) {
				for (let m = 0; m < 4; m++) moments[40 * cell + m]! += block.moments!.moments[4 * k + m]!;
				for (let m = 0; m < 36; m++) moments[40 * cell + 4 + m]! += block.moments!.bands![36 * k + m]!;
			}
		}
		note('gathered', off(sums, joined(here.subarray(0, 24 * n), here.subarray(GATHERED_PLANE.reflected * n, GATHERED_PLANE.shown * n))));
		note('gathered moments', off(moments, here.subarray(GATHERED_PLANE.moments * n, GATHERED_PLANE.reflected * n)));
		note('gathered shown', off(shown, here.subarray(GATHERED_PLANE.shown * n)));
		note('gathered counts', off(lit.filter((_, i) => i % 2 === 0), [...notes[s]!.direct.lit, ...notes[s]!.reflected.lit].filter((_, i) => i % 2 === 0)));
		note('gathered brightest', off(lit, [...notes[s]!.direct.lit, ...notes[s]!.reflected.lit]));
		note('gathered sheets', off(sheetLit, [...notes[s]!.direct.sheetLit, ...notes[s]!.reflected.sheetLit]));
	}

	const ops = await createResidentFieldGpuOps(device);
	const anew = async () => createResidentLightSolver(device, ops, await createGpuNeumannReconstructor(device));
	const solver = chain?.solver ?? (await anew());
	const sourceIds = contexts.map(({ source }) => source.sourceId).filter((id) => session.accepts(id));
	const created = drainSteps(
		ws6FieldOperatorSteps({
			mesh,
			committedBySource: Object.fromEntries(sourceIds.map((id) => [id, new Array<number>(replicates).fill(roots)])),
			sourceIds,
		}),
	);
	if (!created.ok) return { refused: created.reason };
	const operator = packWs6OperatorForGpu(created.operators.base);
	const all = Uint32Array.from({ length: n }, (_, i) => i);
	const slots: LightSlot[] = [
		...[0, 1, 2].map((channel) => ({ cells: all, channel })),
		...[0, 1, 2].map((channel) => ({ cells: all.filter((i) => i % 7 === 0), channel, objective: channel })),
		// Peaks: a cell each, by its area. So many that GROUPS=80 takes their sums in several rows.
		...Array.from({ length: Math.min(n, 1500) }, (_, i) => ({ cells: [i], channel: i % 3, objective: 3 + (i % 2), perArea: 1 / areas[i]! })),
	];
	const lights: ResidentSourceLight[] = [];
	/** Density lanes of each source as the CPU adds them, and the light of each replicate. */
	const lanes: Float64Array[][] = [];
	const spread = new Float64Array(8 * n * 3);
	const sumsOf: { photons: Float64Array; gathered: Float64Array | null; planar: Float64Array }[] = [];
	for (const [k, sourceId] of sourceIds.entries()) {
		const cut = roots / 4;
		const parts = [];
		const field = Array.from({ length: 6 }, () => new Float64Array(n));
		const moment = Array.from({ length: 40 }, () => new Float64Array(n));
		const perReplicate = { photons: new Float64Array(8 * n * 3), gathered: null as Float64Array | null, planar: new Float64Array(8 * n * 3) };
		for (const [firstOrdinal, rootsPerReplicate] of [[0, cut], [cut, roots - cut]] as const) {
			const light = (await session.traceLight!({ sourceId, replicates, rootsPerReplicate, firstOrdinal, stopped: () => false }))!;
			parts.push(light);
			const mirror = (await light.mirror())!;
			for (let i = 0; i < 8 * n * 3; i++) perReplicate.photons[i]! += mirror.replicateSums.sums[i]! / roots;
			const { cells, moments, bands } = mirror.uMoments ?? { cells: [], moments: [], bands: [] };
			for (const [row, cell] of cells.entries())
				for (let m = 0; m < 40; m++)
					moment[m]![cell]! += (m < 4 ? moments[4 * row + m]! : bands[36 * row + m - 4]!) / (areas[cell]! * 8 * roots);
		}
		const s = gathered.findIndex((source) => source.sourceId === sourceId);
		let parted = null;
		if (s >= 0 && planes?.at[s]!.count) {
			const seen = gathered[s]!.kind === 'distant';
			const { from, quantum } = planes.at[s]!;
			const part = (at: number, count: number, reps: number) => ({ buffer: planes.buffer, at: from + at * n, quantum, counts: new Array<number>(reps).fill(count), power: false });
			parted = {
				direct: part(0, samples.direct, 8),
				reflected: seen ? part(GATHERED_PLANE.reflected, samples.reflected, 8) : null,
				moments: part(GATHERED_PLANE.moments, 8 * (seen ? samples.reflected : samples.direct), 1),
				shown: seen ? part(GATHERED_PLANE.shown, 8 * samples.direct, 1) : null,
				seen,
			};
			const here = plane.get(s)!;
			perReplicate.gathered = new Float64Array(8 * n * 3);
			for (let i = 0; i < 8 * n * 3; i++) {
				const [direct, more] = [here[i]! / samples.direct, here[GATHERED_PLANE.reflected * n + i]! / samples.reflected];
				const cell = Math.floor((i % (3 * n)) / 3);
				perReplicate.gathered[i] = (direct + more) * areas[cell]!;
				if (seen) field[3 + (i % 3)]![cell]! += direct / 8;
			}
			for (let i = 0; i < 40 * n; i++) moment[i % 40]![Math.floor(i / 40)]! += here[GATHERED_PLANE.moments * n + i]! / (8 * (seen ? samples.reflected : samples.direct));
		}
		// Planar light and moments of the CPU, of which these Worlds have none, stood in for by numbers.
		const quanta = [2 ** 30, 2 ** 31, 2 ** 29];
		const words = new Uint32Array(8 * n * 6);
		for (let i = k; i < 8 * n * 3; i += 11) {
			const value = ((i * 2654435761) % 1000) / 1e4;
			words.set(i53ToLimbs(Math.round(value * quanta[i % 3]!)), 2 * i);
			perReplicate.planar[i] = Math.round(value * quanta[i % 3]!) / quanta[i % 3]! / 16;
		}
		const extra = { cells: Uint32Array.of(3, 1, n - 1), values: Float64Array.from({ length: 120 }, (_, i) => (i % 40 === 3 ? 2 : Math.sin(i))) };
		for (const [row, cell] of extra.cells.entries()) for (let m = 0; m < 40; m++) moment[m]![cell]! += extra.values[40 * row + m]!;
		for (const light of [perReplicate.photons, perReplicate.gathered, perReplicate.planar])
			for (let i = 0; light && i < light.length; i++) {
				const cell = Math.floor((i % (3 * n)) / 3);
				field[i % 3]![cell]! += light[i]! / (8 * areas[cell]!);
				spread[i]! += light[i]!;
			}
		lights.push({
			sourceId,
			photons: parts,
			gathered: parted,
			planar: { words, quanta, draws: 16 },
			extraMoments: extra,
			fieldOperator: operator,
			momentOperator: operator,
		});
		sumsOf.push(perReplicate);
		lanes.push([...field, ...moment]);
	}
	const started = performance.now();
	const names = leaves.map(({ cellId }) => cellId);
	const solve = async (by: ResidentLightSolver, sources: readonly ResidentSourceLight[]) => {
		const light = await by.solve({ names, areasM2: areas, replicates, signed: [true, true, true], sources, slots, whole: true, noise: true, stopped: () => false });
		if (!light || 'refused' in light) throw new Error(light?.refused ?? 'stopped');
		return light;
	};
	const solved = await solve(solver, lights);
	const gpuMs = performance.now() - started;
	const end = () => {
		for (const { photons: parts } of lights) for (const { kept } of parts) kept.letGo();
		planes?.letGo();
		rows?.held.end();
		kept?.held.end();
		session.end();
		photons.release();
	};
	if (chain) {
		const fresh = await solve(await anew(), lights);
		const differ = await unlikeLight(solved, fresh);
		chain.held.push(solved);
		const work = { mine: solved.work, fresh: fresh.work, bytes: solved.bytes, freshBytes: fresh.bytes };
		fresh.letGo();
		end();
		return { differ, cells: n, sources: sourceIds.length, parts: operator.compCount, ms: gpuMs, ...work };
	}
	/** What a solver that knows the light before makes of an edit, against one that knows none. */
	const edits: { edit: string; differ: number; work: ResidentLight['work']; ms: number; left?: number; evictions?: number; stayingBytes?: number; leftAtLast?: number }[] = [];
	const other = (source: ResidentSourceLight, cell: number, planarTo: number, extraTo: number): ResidentSourceLight => {
		const words = source.planar!.words.slice();
		words.set(i53ToLimbs(planarTo), 6 * cell);
		const values = source.extraMoments!.values.slice();
		values[3] = extraTo;
		return { ...source, planar: { ...source.planar!, words }, extraMoments: { ...source.extraMoments!, values } };
	};
	for (const [edit, sources] of [
		['nothing changed', lights],
		['light on a cell', lights.map((own, k) => (k ? own : other(own, 5, 123456789, 2.5)))],
		['undone', lights],
		['a cell so bright that others count as dark', lights.map((own, k) => (k ? own : other(own, 5, 123456789, 1e12)))],
		['and none as bright any more', lights],
		['other weights', lights.map((own) => ({ ...own, planar: { ...own.planar!, draws: 32 } }))],
	] as const) {
		const from = performance.now();
		const mine = await solve(solver, sources);
		const ms = performance.now() - from;
		const theirs = await solve(await anew(), sources);
		edits.push({ edit, differ: await unlikeLight(mine, theirs), work: mine.work, ms });
		mine.letGo();
		theirs.letGo();
	}
	// Lights that nobody holds any more stay as long as nothing else has need of their room.
	const capacity = createOpticalCapacity({ gpu: 2 ** 31, cpu: 2 ** 31 });
	const staying = await createResidentLightSolver(device, await createResidentFieldGpuOps(device, capacity), await createGpuNeumannReconstructor(device), capacity);
	const settledBytes = async () => {
		await device.queue.onSubmittedWorkDone();
		await capacity.settled();
		await new Promise((done) => setTimeout(done, 50));
		return capacity.held().gpu;
	};
	(await solve(staying, lights)).letGo();
	const stayingBytes = await settledBytes();
	for (const edit of ['let go of by everybody', 'evicted']) {
		if (edit === 'evicted') {
			const room = capacity.reserve('somebody-else', { gpu: 2 ** 31 - 1024, cpu: 0 }, 'job-scratch', 0, true);
			room?.release();
		}
		const left = await settledBytes();
		const { evictions } = capacity.stats();
		const from = performance.now();
		const mine = await solve(staying, lights);
		const ms = performance.now() - from;
		edits.push({ edit, differ: await unlikeLight(mine, solved), work: mine.work, ms, left, evictions, stayingBytes });
		mine.letGo();
	}
	staying.clear();
	edits.at(-1)!.leftAtLast = await settledBytes();
	// The device reports an error once the solver has kept a light, or while it solves the next one.
	const faults: { when: string; sound: ResidentLight['work']; refused: string | null; bytes: number; kept: number; differ: number }[] = [];
	const watched = (failed: () => boolean) =>
		staying.solve({ names, areasM2: areas, replicates, signed: [true, true, true], sources: lights, slots, whole: true, noise: true, stopped: () => false, failed });
	for (const when of ['after it was solved', 'while it was solved'] as const) {
		const watch = createFaults();
		const tell = ({ error }: { error: { message: string } }) => watch.note(error.message);
		device.addEventListener('uncapturederror', tell);
		const since = watch.since();
		let fail = false;
		const failed = () => {
			if (fail) report(device);
			fail = false;
			return since() !== null;
		};
		for (let i = 0; i < 2; i++) {
			const light = await watched(failed);
			if (!light || 'refused' in light) throw new Error(light?.refused ?? 'stopped');
			light.letGo();
			if (i === 1) faults.push({ when, sound: light.work, refused: null, bytes: -1, kept: -1, differ: -1 });
		}
		const own = faults.at(-1)!;
		if (when === 'after it was solved') {
			report(device);
			staying.dropFailed();
		} else {
			const pending = watched(failed);
			fail = true;
			const found = await pending;
			own.refused = found && 'refused' in found ? found.refused : 'solved';
			staying.dropFailed();
		}
		own.bytes = await settledBytes();
		const next = await solve(staying, lights);
		Object.assign(own, { kept: next.work.kept, differ: await unlikeLight(next, solved) });
		next.letGo();
		staying.clear();
		await settledBytes();
	}
	const cpuFrom = performance.now();
	const reconstruct = (densities: readonly Float64Array[]) => {
		const out: Float64Array[] = [];
		drainSteps(
			reconstructLanesSteps({
				count: densities.length,
				operatorOf: () => created.operators.base,
				laneOf: (k) => ({ laneId: `${k}`, extensiveSums: densities[k]!.map((v, i) => v * areas[i]!), committedRoots: 1, nonnegative: false }),
				helpers: () => [],
				finish: (k, lane) => void (out[k] = lane.ok ? Float64Array.from(lane.values) : new Float64Array(0)),
			}),
		);
		return out;
	};
	const total = new Float64Array(3 * n);
	for (const [k, sourceId] of sourceIds.entries()) {
		const page = (await solved.read(sourceId))!;
		const mine = reconstruct(lanes[k]!);
		const peak = mine[9]!.reduce((a, b) => Math.max(a, b), 0);
		for (const [lane, values] of mine.entries()) {
			const there = Float64Array.from({ length: n }, (_, i) => page[PAGE.stride * i + lane]!);
			const part = lane < 3 ? 'irradiance' : lane < 6 ? 'seen' : lane === 9 ? 'power' : lane < 9 ? 'moments' : 'bands';
			note(part, off(lane < 6 ? values : values.map((v, i) => (mine[9]![i]! > 1e-9 * peak ? v : 0)), there));
			if (lane < 3) for (let i = 0; i < n; i++) total[3 * i + lane]! += values[i]!;
		}
		const from = gathered.findIndex((source) => source.sourceId === sourceId);
		if (from >= 0 && gathered[from]!.kind === 'distant')
			note('shown', off(plane.get(from)!.subarray(GATHERED_PLANE.shown * n).map((v) => v / (8 * samples.direct)), Float64Array.from({ length: 3 * n }, (_, i) => page[PAGE.stride * Math.floor(i / 3) + PAGE.shown + (i % 3)]!)));
		const tallied = solved.tallies.get(sourceId)!;
		const variance = new Float64Array(slots.length - 3);
		for (const kind of ['photons', 'gathered', 'planar'] as const) {
			const light = sumsOf[k]![kind];
			if (!light) continue;
			const own = slots.flatMap(({ cells, channel }) => Array.from({ length: 8 }, (_, r) => Array.from(cells).reduce((sum, cell) => sum + light[(r * n + cell) * 3 + channel]!, 0)));
			note(`${kind} by slot`, off(own, tallied[kind]!));
			const moments = terminalMomentsOf(slots, Float64Array.from(own), 8)!;
			for (const [i, value] of moments.variance.entries()) variance[i]! += value;
			if (kind === 'gathered') note('largest gathered', off(Float64Array.from(moments.scale), tallied.gatheredScale));
		}
		note('variance by slot', off(variance, tallied.variance.subarray(3)));
	}
	const contrasts = reconstruct(
		Array.from({ length: 21 }, (_, k) =>
			Float64Array.from({ length: n }, (_, i) => {
				let sum = 0;
				for (let r = 0; r < 8; r++) sum += helmert(Math.floor(k / 3), r) * spread[(r * n + i) * 3 + (k % 3)]!;
				return sum / areas[i]!;
			}),
		),
	);
	const squares = contrasts.reduce((sum, lane) => sum + lane.reduce((s, v, i) => s + areas[i]! * v * v, 0), 0);
	const signal = total.reduce((sum, v, k) => sum + areas[Math.floor(k / 3)]! * v * v, 0);
	const noise = Math.sqrt(squares / 56 / signal);
	note('noise', Math.abs(solved.noise! - noise) / noise);
	const cpuMs = performance.now() - cpuFrom;
	const mapped = solver.status();
	// The same pages under other gains, against sums of the pages themselves.
	const gains = Object.fromEntries(sourceIds.map((id, k) => [id, k === 0 ? 0 : 0.25 + 0.5 * k]));
	const regained = (await solved.regained(gains))!;
	for (const [name, own, lane] of [
		['irradiance under other gains', await regained.readIrradiance(), PAGE.field],
		['shown under other gains', await regained.readShown(), PAGE.shown],
	] as const) {
		const wanted = new Float64Array(3 * n);
		for (const id of sourceIds) {
			const page = (await solved.read(id))!;
			for (let k = 0; k < wanted.length; k++) wanted[k]! += gains[id]! * page[PAGE.stride * Math.floor(k / 3) + lane + (k % 3)]!;
		}
		note(name, off(wanted, Float64Array.from(own!)));
	}
	const few = [0, n >> 1, n - 1];
	const cellsOf = (await solved.readCells(few))!;
	for (const id of sourceIds) {
		const page = (await solved.read(id))!;
		note('cells alone', off(Float64Array.from(few.flatMap((row) => [...page.subarray(PAGE.stride * row, PAGE.stride * (row + 1))])), Float64Array.from(cellsOf.get(id)!)));
	}
	// The cells of a view lie before something else, and have room for bands only if there are any.
	for (const banded of [false, true]) {
		const words = 4 * n + (banded ? U_BAND_STRIDE * n : 0);
		const behind = 512;
		const target = device.createBuffer({ size: 4 * (words + behind), usage: USAGE.storage | USAGE.from | USAGE.to });
		device.queue.writeBuffer(target, 0, new Float32Array(words + behind).fill(7));
		await solved.show({
			target,
			cellsAt: 0,
			bandsAt: n,
			cells: Uint32Array.from({ length: 4 * n }, (_, i) => [i >> 2, 0, banded ? CELL.bands + (i >> 2) : CELL.known, 0][i & 3]!),
			matte: new Float32Array(4 * n),
			bandWorth: new Float32Array(U_BAND_STRIDE / 3).fill(1),
			gains: {},
			gone: () => false,
		});
		const back = device.createBuffer({ size: 4 * (words + behind), usage: USAGE.read | USAGE.to });
		const encoder = device.createCommandEncoder();
		encoder.copyBufferToBuffer(target, 0, back, 0, 4 * (words + behind));
		device.queue.submit([encoder.finish()]);
		await back.mapAsync(1, 0, 4 * (words + behind));
		const shown = new Float32Array(back.getMappedRange(0, 4 * (words + behind))).slice();
		for (const buffer of [target, back]) buffer.destroy();
		note(banded ? 'words written behind the bands' : 'words written behind the cells', shown.subarray(words).filter((v) => v !== 7).length);
		const [mine, wanted] = [new Float64Array(3 * n), new Float64Array(3 * n)];
		for (const id of sourceIds) {
			const page = (await solved.read(id))!;
			for (let k = 0; k < 3 * n; k++) wanted[k]! += page[PAGE.stride * Math.floor(k / 3) + PAGE.moments + (k % 3)]!;
		}
		for (let k = 0; k < 3 * n; k++) mine[k] = shown[4 * Math.floor(k / 3) + (k % 3)]!;
		note('cells of a view', off(wanted, mine));
	}
	regained.letGo();
	solved.letGo();
	end();
	return { worst, edits, faults, work: solved.work, parts: operator.compCount, noise, cells: n, sources: sourceIds.length, gathered: gathered.length, gpuMs, cpuMs, rowsMs: rows?.ms, keptMs: kept?.ms, mapped, checks: [...solved.pages.values()].flatMap(({ checks }) => checks).filter(({ ok }) => !ok).length };
}
