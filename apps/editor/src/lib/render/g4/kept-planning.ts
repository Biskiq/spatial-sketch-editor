/**
 * G4 C1d · Incremental planning, display footprint, objective incidence, and sealed plan cache.
 *
 * Uses the single immutable `ResidentPageDirectory` (`g4/resident-pages.ts`) and its memoized
 * `diffPageDirectories` to carry dirty sets from covered fragments through display footprints,
 * objective incidence, and sealed production plans without scanning untouched charts.
 */
import { encodeCanonicalTuple } from './contract';
import { diffPageDirectories, type ResidentPageDirectory } from './resident-pages';
import type { Ws6DisplayFootprint, Ws6ValidationRegions } from './ws6-adaptive-mesh';
import type { Ws6ProductionPlan } from './ws6-allocation';
import type { Ws6KeptTopologies } from './ws6-reconstruction';

export type KeptPlanningStats = {
	readonly reusedCharts: number;
	readonly rebuiltCharts: number;
	readonly visitedLeaves: number;
	readonly totalLeaves: number;
	readonly sealedReused: boolean;
};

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
	/** Retained operator topologies when mesh directory is unchanged across edits/Undo. */
	readonly topologies?: Ws6KeptTopologies | null;
	/** Last sealed production plan and its canonical input key. */
	readonly sealedKey: string | null;
	readonly sealedPlan: Ws6ProductionPlan | null;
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
export function incrementalDisplayFootprints(
	directory: ResidentPageDirectory,
	edgeM: number,
	previous: KeptPlanningState | null,
): {
	readonly footprints: readonly Ws6DisplayFootprint[];
	readonly footprintsByChart: Map<string, readonly Ws6DisplayFootprint[]>;
	readonly chartRevision: Map<string, number>;
	readonly reusedCharts: number;
	readonly rebuiltCharts: number;
	readonly visitedLeaves: number;
} {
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
				visitedLeaves++;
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
export function buildObjectiveIncidence(
	regions: readonly { readonly regionId: string; readonly leafIds: readonly string[] }[],
): {
	readonly leafToRegions: ReadonlyMap<string, readonly string[]>;
	readonly regionToLeaves: ReadonlyMap<string, readonly string[]>;
} {
	const leafMap = new Map<string, string[]>();
	const regionToLeaves = new Map<string, readonly string[]>();
	for (const r of regions) {
		regionToLeaves.set(r.regionId, r.leafIds);
		for (const leafId of r.leafIds) {
			let list = leafMap.get(leafId);
			if (!list) leafMap.set(leafId, (list = []));
			list.push(r.regionId);
		}
	}
	return { leafToRegions: leafMap, regionToLeaves };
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
	let fpCount = 0;
	for (const list of state.footprintsByChart.values()) fpCount += list.length;
	let incEntries = 0;
	for (const list of state.regionToLeaves.values()) incEntries += list.length;
	return 128 * fpCount + 64 * state.chartRevision.size + 24 * incEntries + 4096;
}
