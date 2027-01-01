/**
 * G4 C1d · Incremental planning, display footprint and objective incidence.
 *
 * Uses the single immutable `ResidentPageDirectory` (`g4/resident-pages.ts`) and its memoized
 * `diffPageDirectories` to carry dirty sets from covered fragments through display footprints,
 * and objective incidence without scanning untouched charts.
 */
import { drainSteps } from '../optics/cooperative';
import { encodeCanonicalTuple } from './contract';
import { diffPageDirectories, type ResidentPageDirectory } from './resident-pages';
import type {
	Ws6DisplayFootprint,
	Ws6ValidationRegionSummary,
	Ws6ValidationRegions,
} from './ws6-adaptive-mesh';
import { keptTopologyBytes, type Ws6KeptTopologies } from './ws6-reconstruction';

/** Cells of regions told between two pauses. */
const INCIDENCE_STEP = 16_384;

export type KeptPlanningState = {
	readonly directory: ResidentPageDirectory;
	readonly edgeM: number;
	readonly footprintsByChart: ReadonlyMap<string, readonly Ws6DisplayFootprint[]>;
	readonly chartRevision: ReadonlyMap<string, number>;
	/** Reverse index: leafId -> objective/region IDs containing that leaf. */
	readonly leafToRegions: ReadonlyMap<string, readonly string[]>;
	/** Forward index: regionId -> ordered leafIds. */
	readonly regionToLeaves: ReadonlyMap<string, readonly string[]>;
	/** Last validation regions, votes key, and patch keys for incremental chart-level reuse. */
	readonly validationRegions?: Ws6ValidationRegions | null;
	readonly votesKey?: string;
	readonly leafPatchKeys?: Readonly<Record<string, string>>;
	/** Last region variance summaries indexed by regionId (reused for clean objectives). */
	readonly regionSummariesById?: ReadonlyMap<string, Ws6ValidationRegionSummary> | null;
	readonly regionSummarySignature?: string | null;
	/** Retained operator topologies when mesh directory is unchanged across edits/Undo. */
	readonly topologies?: Ws6KeptTopologies | null;
	readonly bytes: number;
};

function chartRevisionsOf(directory: ResidentPageDirectory): Map<string, number> {
	const out = new Map<string, number>();
	for (const [chartKey, pageIds] of directory.chartToPages) {
		let h = 0x811c9dc5;
		for (let k = 0; k < pageIds.length; k++) {
			const p = pageIds[k]!;
			h = Math.imul(h ^ (directory.pageCoverageRevision[p]! >>> 0), 0x01000193) >>> 0;
			h =
				Math.imul(h ^ (directory.pages[p]!.leafEnd - directory.pages[p]!.leafStart), 0x01000193) >>>
				0;
		}
		out.set(chartKey, h);
	}
	return out;
}

/**
 * Compute fixed display footprints incrementally using `ResidentPageDirectory`.
 * Unchanged charts reuse their immutable footprint arrays in O(1) without visiting their leaves.
 * Output set and per-footprint fields are identical to `fixedWs6DisplayFootprintSteps`.
 */
type KeptFootprints = {
	readonly footprints: readonly Ws6DisplayFootprint[];
	readonly footprintsByChart: Map<string, readonly Ws6DisplayFootprint[]>;
	readonly chartRevision: Map<string, number>;
	readonly reusedCharts: number;
	readonly rebuiltCharts: number;
	readonly visitedLeaves: number;
};

/** Leaves that are put into their footprints between two pauses. */
const FOOTPRINT_STEP = 1024;

export const incrementalDisplayFootprints = (
	...given: Parameters<typeof incrementalDisplayFootprintsSteps>
): KeptFootprints => drainSteps(incrementalDisplayFootprintsSteps(...given));

export function* incrementalDisplayFootprintsSteps(
	directory: ResidentPageDirectory,
	edgeM: number,
	previous: KeptPlanningState | null,
): Generator<void, KeptFootprints, void> {
	const chartRevision = chartRevisionsOf(directory);
	const footprintsByChart = new Map<string, readonly Ws6DisplayFootprint[]>();
	if (!(Number.isFinite(edgeM) && edgeM > 0)) {
		return {
			footprints: [],
			footprintsByChart,
			chartRevision,
			reusedCharts: 0,
			rebuiltCharts: 0,
			visitedLeaves: 0,
		};
	}

	const canReuse = previous !== null && previous.edgeM === edgeM;
	const dirtyCharts = new Set<string>();
	if (canReuse) {
		const diff = diffPageDirectories(previous.directory, directory);
		for (let k = 0; k < diff.dirtyPages.length; k++) {
			const pg = directory.pages[diff.dirtyPages[k]!]!;
			dirtyCharts.add(pg.chartKey);
		}
	}

	let reusedCharts = 0;
	let rebuiltCharts = 0;
	let visitedLeaves = 0;
	const allFootprints: Ws6DisplayFootprint[] = [];

	for (const [chartKey, pageIds] of directory.chartToPages) {
		const prevRev = canReuse ? previous.chartRevision.get(chartKey) : undefined;
		const curRev = chartRevision.get(chartKey);
		const prevList = canReuse ? previous.footprintsByChart.get(chartKey) : undefined;
		const prevPages = canReuse ? previous.directory.chartToPages.get(chartKey) : undefined;
		if (
			canReuse &&
			prevList !== undefined &&
			prevPages !== undefined &&
			prevPages.length === pageIds.length &&
			prevRev === curRev &&
			!dirtyCharts.has(chartKey)
		) {
			footprintsByChart.set(chartKey, prevList);
			for (let k = 0; k < prevList.length; k++) allFootprints.push(prevList[k]!);
			reusedCharts++;
			continue;
		}

		rebuiltCharts++;
		const seen = new Map<string, Ws6DisplayFootprint>();
		for (let pk = 0; pk < pageIds.length; pk++) {
			const page = directory.pages[pageIds[pk]!]!;
			for (let lk = page.leafStart; lk < page.leafEnd; lk++) {
				const li = directory.pageLeaves[lk]!;
				if (++visitedLeaves % FOOTPRINT_STEP === 0) yield;
				const u = directory.leafCentroids[2 * li]!;
				const v = directory.leafCentroids[2 * li + 1]!;
				const i = Math.floor(u / edgeM);
				const j = Math.floor(v / edgeM);
				const footprintId = encodeCanonicalTuple([chartKey, edgeM, i, j]);
				if (seen.has(footprintId)) continue;
				const fp: Ws6DisplayFootprint = Object.freeze({
					footprintId,
					chartKey,
					minU: i * edgeM,
					maxU: (i + 1) * edgeM,
					minV: j * edgeM,
					maxV: (j + 1) * edgeM,
				});
				seen.set(footprintId, fp);
			}
		}
		const list = Object.freeze([...seen.values()]);
		footprintsByChart.set(chartKey, list);
		for (let k = 0; k < list.length; k++) allFootprints.push(list[k]!);
	}

	return {
		footprints: Object.freeze(allFootprints),
		footprintsByChart,
		chartRevision,
		reusedCharts,
		rebuiltCharts,
		visitedLeaves,
	};
}

/**
 * Build bidirectional objective <-> support incidence maps from validation region definitions.
 * Enables O(dirty leaves) invalidation of affected objectives on subsequent edits.
 */
export const buildObjectiveIncidence = (regions: Parameters<typeof incidenceSteps>[0]) =>
	drainSteps(incidenceSteps(regions));

function* incidenceSteps(
	regions: readonly { readonly regionId: string; readonly leafIds: readonly string[] }[],
): Generator<
	void,
	{
		readonly leafToRegions: ReadonlyMap<string, readonly string[]>;
		readonly regionToLeaves: ReadonlyMap<string, readonly string[]>;
	},
	void
> {
	const leafMap = new Map<string, string[]>();
	const regionToLeaves = new Map<string, readonly string[]>();
	let told = 0;
	for (const r of regions) {
		regionToLeaves.set(r.regionId, r.leafIds);
		if ((told += r.leafIds.length) > INCIDENCE_STEP) {
			told = 0;
			yield;
		}
		for (const leafId of r.leafIds) {
			let list = leafMap.get(leafId);
			if (!list) leafMap.set(leafId, (list = []));
			list.push(r.regionId);
		}
	}
	return { leafToRegions: leafMap, regionToLeaves };
}

/**
 * Incrementally update bidirectional objective <-> support incidence using `dirtyObjectivesOf`.
 * Reuses the previous incidence maps in O(1) when validation regions are unchanged, and otherwise
 * updates only the regions touched by dirty leaves or changed region memberships.
 */
export const incrementalObjectiveIncidence = (
	...given: Parameters<typeof incrementalObjectiveIncidenceSteps>
) => drainSteps(incrementalObjectiveIncidenceSteps(...given));

/** The same in small steps. */
export function* incrementalObjectiveIncidenceSteps(
	regions: Ws6ValidationRegions,
	directory: ResidentPageDirectory,
	previous: KeptPlanningState | null,
): Generator<
	void,
	{
		readonly leafToRegions: ReadonlyMap<string, readonly string[]>;
		readonly regionToLeaves: ReadonlyMap<string, readonly string[]>;
		readonly dirtyObjectives: ReadonlySet<string>;
		readonly reusedRegions: number;
		readonly rebuiltRegions: number;
	},
	void
> {
	if (previous && previous.validationRegions === regions) {
		return {
			leafToRegions: previous.leafToRegions,
			regionToLeaves: previous.regionToLeaves,
			dirtyObjectives: new Set<string>(),
			reusedRegions: regions.regions.length,
			rebuiltRegions: 0,
		};
	}
	if (!previous || previous.regionToLeaves.size === 0) {
		const built = yield* incidenceSteps(regions.regions);
		return {
			...built,
			dirtyObjectives: new Set(regions.regions.map((r) => r.regionId)),
			reusedRegions: 0,
			rebuiltRegions: regions.regions.length,
		};
	}
	const dirtyObjectives = new Set(dirtyObjectivesOf(previous, directory));
	const nextRegionToLeaves = new Map<string, readonly string[]>();
	const currentIds = new Set<string>();
	let reusedRegions = 0;
	let rebuiltRegions = 0;
	for (const r of regions.regions) {
		currentIds.add(r.regionId);
		const prevLeaves = previous.regionToLeaves.get(r.regionId);
		if (!dirtyObjectives.has(r.regionId) && prevLeaves === r.leafIds) {
			nextRegionToLeaves.set(r.regionId, prevLeaves);
			reusedRegions++;
		} else {
			dirtyObjectives.add(r.regionId);
			nextRegionToLeaves.set(r.regionId, r.leafIds);
			rebuiltRegions++;
		}
	}
	for (const prevId of previous.regionToLeaves.keys()) {
		if (!currentIds.has(prevId)) dirtyObjectives.add(prevId);
	}
	// Clone only leaf lists touched by removed or rebuilt regions; keep clean leaf lists by reference.
	const leafMap = new Map<string, readonly string[]>(previous.leafToRegions);
	const touchedLeaves = new Set<string>();
	for (const regId of dirtyObjectives) {
		const oldLeaves = previous.regionToLeaves.get(regId);
		if (oldLeaves) for (const leafId of oldLeaves) touchedLeaves.add(leafId);
		const newLeaves = nextRegionToLeaves.get(regId);
		if (newLeaves) for (const leafId of newLeaves) touchedLeaves.add(leafId);
	}
	const rebuiltLists = new Map<string, string[]>();
	for (const leafId of touchedLeaves) {
		const prevList = previous.leafToRegions.get(leafId);
		const kept = prevList ? prevList.filter((regId) => !dirtyObjectives.has(regId)) : [];
		rebuiltLists.set(leafId, kept);
	}
	for (const regId of dirtyObjectives) {
		const newLeaves = nextRegionToLeaves.get(regId);
		if (!newLeaves) continue;
		for (const leafId of newLeaves) {
			let list = rebuiltLists.get(leafId);
			if (!list) rebuiltLists.set(leafId, (list = []));
			list.push(regId);
		}
	}
	for (const [leafId, list] of rebuiltLists) {
		if (list.length === 0) leafMap.delete(leafId);
		else leafMap.set(leafId, list);
	}
	return {
		leafToRegions: leafMap,
		regionToLeaves: nextRegionToLeaves,
		dirtyObjectives,
		reusedRegions,
		rebuiltRegions,
	};
}

/**
 * Return the exact set of objective/region IDs affected by dirty leaves in `diff`.
 */
export function dirtyObjectivesOf(
	previous: KeptPlanningState,
	now: ResidentPageDirectory,
): ReadonlySet<string> {
	const diff = diffPageDirectories(previous.directory, now);
	const dirty = new Set<string>();
	// Leaves that disappeared or changed in `before`:
	for (let old = 0; old < diff.leafNow.length; old++) {
		if (diff.leafNow[old] !== 0xffffffff) continue;
		const id = previous.directory.leafIds[old]!;
		const regs = previous.leafToRegions.get(id);
		if (regs) for (const r of regs) dirty.add(r);
	}
	// Leaves that are new or changed in `now`:
	for (let k = 0; k < diff.dirtyLeaves.length; k++) {
		const id = now.leafIds[diff.dirtyLeaves[k]!]!;
		const regs = previous.leafToRegions.get(id);
		if (regs) for (const r of regs) dirty.add(r);
	}
	return dirty;
}

export function keptPlanningBytes(state: KeptPlanningState | null): number {
	if (!state) return 0;
	// Directories own their numeric tables. Packed links belong to the receiver mesh
	// and are deliberately excluded. Topologies can retain the same directory (or
	// share backing buffers with it), so charge each backing buffer once.
	const buffers = new Set<ArrayBufferLike>();
	let directoryBytes = 0;
	const countView = (view: ArrayBufferView | null) => {
		if (view && !buffers.has(view.buffer)) {
			buffers.add(view.buffer);
			directoryBytes += view.buffer.byteLength;
		}
	};
	const countDirectory = (directory: ResidentPageDirectory) => {
		for (const value of Object.values(directory)) {
			if (ArrayBuffer.isView(value)) countView(value);
		}
		for (const pages of directory.chartToPages.values()) countView(pages);
	};
	countDirectory(state.directory);
	if (state.topologies?.open) countDirectory(state.topologies.open.directory);
	if (state.topologies?.closed) countDirectory(state.topologies.closed.directory);
	let fpCount = 0;
	for (const list of state.footprintsByChart.values()) fpCount += list.length;
	let incEntries = 0;
	for (const list of state.regionToLeaves.values()) incEntries += list.length;
	const topoBytes = state.topologies ? keptTopologyBytes(state.topologies) : 0;
	const validationBytes = state.validationRegions
		? 96 * state.validationRegions.regions.length + 16 * state.validationRegions.leafById.size
		: 0;
	const summaryBytes = state.regionSummariesById ? 160 * state.regionSummariesById.size : 0;
	const patchBytes = state.leafPatchKeys ? 48 * Object.keys(state.leafPatchKeys).length : 0;
	return (
		128 * fpCount +
		64 * state.chartRevision.size +
		24 * incEntries +
		topoBytes +
		directoryBytes +
		validationBytes +
		summaryBytes +
		patchBytes +
		4096
	);
}
