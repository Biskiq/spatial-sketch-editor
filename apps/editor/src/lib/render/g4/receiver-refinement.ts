/**
 * G4 Stage 2b · deterministic bounded best-first refinement allocation.
 *
 * Priority is estimated integrated error saved per incremental byte and work,
 * including 2:1 closure, near-field exchange risk and spectral/angular
 * variation. Ties break deterministically by cell identity. Allocation keeps
 * an exploration quota, hysteresis and a global stop check and never mutates
 * the receiver mesh.
 */
import { receiverNeighbors } from './receiver-links';
import { compareCodeUnits, freezeContract } from './contract';
import type { ReceiverMesh } from './receiver-coverage';

export type RefinementSplitMode = 'quad' | 'binary-u' | 'binary-v';

export type RefinementAllocationCandidate = {
	readonly cellId: string;
	readonly estimatedErrorSaved: number;
	readonly incrementalBytes: number;
	readonly incrementalWork: number;
	readonly nearFieldRisk?: number;
	readonly spectralAngularVariation?: number;
	readonly explored?: boolean;
	readonly previousPriority?: number;
	readonly mode?: RefinementSplitMode;
};

export type RefinementAllocationOptions = {
	readonly maxDepth?: number;
	readonly maxLiveCells?: number;
	readonly maxBytes?: number;
	readonly maxWork?: number;
	readonly minPriority?: number;
	readonly hysteresis?: number;
	readonly explorationFraction?: number;
	readonly nearFieldWeight?: number;
	readonly spectralAngularWeight?: number;
	readonly workToByteCost?: number;
	readonly defaultClosureBytes?: number;
	readonly defaultClosureWork?: number;
};

export type RefinementAllocationSelected = {
	readonly cellId: string;
	readonly mode: RefinementSplitMode;
	readonly priority: number;
	readonly adjustedScore: number;
	readonly incrementalBytes: number;
	readonly incrementalWork: number;
	readonly closureCellIds: readonly string[];
};

export type RefinementAllocationPlan = {
	readonly selected: readonly RefinementAllocationSelected[];
	readonly closureCellIds: readonly string[];
	readonly rejected: readonly { readonly cellId: string; readonly reason: string }[];
	readonly explorationSelected: readonly string[];
	readonly totalBytes: number;
	readonly totalWork: number;
	readonly projectedLiveCells: number;
	readonly stopReason: 'converged' | 'budget-exhausted' | 'depth-limit' | 'no-candidates';
};

function deterministicHash(value: string): number {
	let hash = 0x811c9dc5;
	for (let i = 0; i < value.length; i++) {
		hash ^= value.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash >>> 0;
}

function childCount(mode: RefinementSplitMode): number {
	return mode === 'quad' ? 4 : 2;
}

type LeafInfo = {
	readonly cellId: string;
	readonly depth: number;
	readonly neighbors: readonly string[];
};

function buildLeafInfo(mesh: ReceiverMesh): Map<string, LeafInfo> {
	const map = new Map<string, LeafInfo>();
	const neighborsOf = receiverNeighbors(mesh);
	for (const cell of mesh.cells) {
		if (!cell.isLeaf) continue;
		map.set(cell.cellId, {
			cellId: cell.cellId,
			depth: cell.depth,
			neighbors: neighborsOf(cell.cellId),
		});
	}
	return map;
}

function computeClosure(
	leaves: ReadonlyMap<string, LeafInfo>,
	plannedSplitModes: ReadonlyMap<string, RefinementSplitMode>,
	startCellId: string,
	mode: RefinementSplitMode,
	maxDepth: number,
):
	| { readonly ok: true; readonly closure: ReadonlyMap<string, RefinementSplitMode> }
	| { readonly ok: false; readonly reason: string } {
	const start = leaves.get(startCellId);
	if (!start) return { ok: false, reason: 'not-a-leaf' };
	if (plannedSplitModes.has(startCellId))
		return { ok: true, closure: new Map([[startCellId, mode]]) };
	const closure = new Map<string, RefinementSplitMode>([[startCellId, mode]]);
	const queue: string[] = [startCellId];
	while (queue.length > 0) {
		const currentId = queue.shift()!;
		const current = leaves.get(currentId);
		if (!current) continue;
		for (const neighborId of current.neighbors) {
			const neighbor = leaves.get(neighborId);
			if (!neighbor) continue;
			if (closure.has(neighborId) || plannedSplitModes.has(neighborId)) continue;
			// After splitting current, its children have depth current.depth + 1.
			// The unplanned neighbour keeps depth neighbor.depth; 2:1 balance needs
			// neighbor.depth >= current.depth.
			if (neighbor.depth >= current.depth) continue;
			if (neighbor.depth + 1 > maxDepth) return { ok: false, reason: 'max-depth' };
			closure.set(neighborId, closure.get(currentId) ?? mode);
			queue.push(neighborId);
		}
	}
	for (const cellId of closure.keys()) {
		const cell = leaves.get(cellId)!;
		if (cell.depth + 1 > maxDepth) return { ok: false, reason: 'max-depth' };
	}
	return { ok: true, closure };
}

export function allocateBoundedRefinement(
	mesh: ReceiverMesh,
	candidatesInput: readonly RefinementAllocationCandidate[],
	options: RefinementAllocationOptions = {},
): RefinementAllocationPlan {
	const maxDepth = options.maxDepth ?? Math.max(mesh.maxDepth + 8, 12);
	const maxLiveCells = options.maxLiveCells ?? Number.MAX_SAFE_INTEGER;
	const maxBytes = options.maxBytes ?? Number.POSITIVE_INFINITY;
	const maxWork = options.maxWork ?? Number.POSITIVE_INFINITY;
	const minPriority = options.minPriority ?? 0;
	const hysteresis = options.hysteresis ?? 0;
	const explorationFraction = options.explorationFraction ?? 0;
	const nearFieldWeight = options.nearFieldWeight ?? 0.25;
	const spectralAngularWeight = options.spectralAngularWeight ?? 0.25;
	const workToByteCost = options.workToByteCost ?? 1;
	const defaultClosureBytes = options.defaultClosureBytes ?? 2048;
	const defaultClosureWork = options.defaultClosureWork ?? 4;
	const leaves = buildLeafInfo(mesh);
	const candidatesById = new Map<string, RefinementAllocationCandidate>();
	const rejected: { cellId: string; reason: string }[] = [];
	const sortedCandidates = [...candidatesInput].sort((a, b) =>
		compareCodeUnits(a.cellId, b.cellId),
	);
	for (const candidate of sortedCandidates) {
		if (candidatesById.has(candidate.cellId)) {
			rejected.push({ cellId: candidate.cellId, reason: 'duplicate-candidate' });
			continue;
		}
		if (leaves.has(candidate.cellId)) candidatesById.set(candidate.cellId, candidate);
		else rejected.push({ cellId: candidate?.cellId ?? '', reason: 'not-a-leaf' });
	}
	interface EvaluatedCandidate {
		readonly candidate: RefinementAllocationCandidate;
		readonly mode: RefinementSplitMode;
		readonly adjustedScore: number;
		readonly priority: number;
		readonly closureIds: readonly string[];
		readonly closureCostBytes: number;
		readonly closureCostWork: number;
		readonly totalCost: number;
		readonly thresholdEligible: boolean;
		readonly hysteresisBlocked: boolean;
	}
	const evaluate = (candidate: RefinementAllocationCandidate): EvaluatedCandidate | null => {
		const cell = leaves.get(candidate.cellId);
		if (!cell) return null;
		const mode = candidate.mode ?? 'quad';
		const closureRes = computeClosure(leaves, new Map(), candidate.cellId, mode, maxDepth);
		if (!closureRes.ok) return null;
		const closureIds = [...closureRes.closure.keys()].sort(compareCodeUnits);
		let bytes = 0;
		let work = 0;
		for (const id of closureIds) {
			if (id === candidate.cellId) {
				bytes += candidate.incrementalBytes;
				work += candidate.incrementalWork;
			} else {
				const estimated = candidatesById.get(id);
				bytes += estimated?.incrementalBytes ?? defaultClosureBytes;
				work += estimated?.incrementalWork ?? defaultClosureWork;
			}
		}
		const adjustedScore =
			Math.max(0, candidate.estimatedErrorSaved) *
			(1 +
				nearFieldWeight * Math.max(0, Math.min(1, candidate.nearFieldRisk ?? 0)) +
				spectralAngularWeight * Math.max(0, Math.min(1, candidate.spectralAngularVariation ?? 0)));
		const unitCost = Math.max(1e-12, bytes + workToByteCost * work);
		const priority = adjustedScore / unitCost;
		const prior = candidate.previousPriority ?? 0;
		const hysteresisBlocked = prior > 0 && priority < prior * (1 + hysteresis);
		const thresholdEligible = priority >= minPriority && priority > 0;
		return {
			candidate,
			mode,
			adjustedScore,
			priority,
			closureIds,
			closureCostBytes: bytes,
			closureCostWork: work,
			totalCost: unitCost,
			thresholdEligible,
			hysteresisBlocked,
		};
	};
	let depthLimitStop = false;
	const rejectedKeys = new Set<string>();
	for (const entry of rejected) rejectedKeys.add(`${entry.cellId}\u0000${entry.reason}`);
	const pushRejection = (cellId: string, reason: string): void => {
		const key = `${cellId}\u0000${reason}`;
		if (rejectedKeys.has(key)) return;
		rejectedKeys.add(key);
		rejected.push({ cellId, reason });
	};
	const evaluated = new Map<string, EvaluatedCandidate>();
	for (const candidate of candidatesById.values()) {
		const result = evaluate(candidate);
		if (!result) {
			// evaluate() returns null only for a max-depth closure failure here.
			depthLimitStop = true;
			pushRejection(candidate.cellId, 'max-depth');
			continue;
		}
		if (!(result.priority > 0)) {
			pushRejection(candidate.cellId, 'below-threshold');
			continue;
		}
		evaluated.set(candidate.cellId, result);
	}
	const plannedSplitModes = new Map<string, RefinementSplitMode>();
	let plannedBytes = 0;
	let plannedWork = 0;
	let liveLeaves = leaves.size;
	const selected: RefinementAllocationSelected[] = [];
	const explorationSelected: string[] = [];
	const selectedIds = new Set<string>();
	const remainingCandidates = () => {
		const out: EvaluatedCandidate[] = [];
		for (const [cellId, entry] of evaluated) {
			if (selectedIds.has(cellId)) continue;
			// Re-evaluate closure against already planned splits.
			const closureRes = computeClosure(leaves, plannedSplitModes, cellId, entry.mode, maxDepth);
			if (!closureRes.ok) {
				if (closureRes.reason === 'max-depth') depthLimitStop = true;
				pushRejection(cellId, closureRes.reason);
				continue;
			}
			const newClosure = [...closureRes.closure.keys()].filter((id) => !plannedSplitModes.has(id));
			if (newClosure.length === 0) continue;
			let bytes = 0;
			let work = 0;
			for (let index = 0; index < newClosure.length; index++) {
				const id = newClosure[index]!;
				if (id === cellId) {
					bytes += entry.candidate.incrementalBytes;
					work += entry.candidate.incrementalWork;
				} else {
					const estimated = candidatesById.get(id);
					bytes += estimated?.incrementalBytes ?? defaultClosureBytes;
					work += estimated?.incrementalWork ?? defaultClosureWork;
				}
			}
			const totalCost = Math.max(1e-12, bytes + workToByteCost * work);
			const priority = entry.adjustedScore / totalCost;
			const prior = entry.candidate.previousPriority ?? 0;
			const hysteresisBlocked = prior > 0 && priority < prior * (1 + hysteresis);
			const thresholdEligible = priority >= minPriority && priority > 0;
			out.push({
				...entry,
				closureIds: newClosure,
				closureCostBytes: bytes,
				closureCostWork: work,
				totalCost,
				priority,
				hysteresisBlocked,
				thresholdEligible,
			});
		}
		return out;
	};
	const trySelect = (
		entry: EvaluatedCandidate,
		exploration: boolean,
	): 'selected' | 'budget' | 'depth' | 'stale' => {
		const cell = leaves.get(entry.candidate.cellId);
		if (!cell) return 'stale';
		if (cell.depth + 1 > maxDepth) return 'depth';
		const closureRes = computeClosure(
			leaves,
			plannedSplitModes,
			entry.candidate.cellId,
			entry.mode,
			maxDepth,
		);
		if (!closureRes.ok) return closureRes.reason === 'max-depth' ? 'depth' : 'stale';
		const newClosure = [...closureRes.closure.keys()]
			.filter((id) => !plannedSplitModes.has(id))
			.sort(compareCodeUnits);
		if (newClosure.length === 0) return 'stale';
		let bytes = 0;
		let work = 0;
		for (const id of newClosure) {
			if (id === entry.candidate.cellId) {
				bytes += entry.candidate.incrementalBytes;
				work += entry.candidate.incrementalWork;
			} else {
				const estimated = candidatesById.get(id);
				bytes += estimated?.incrementalBytes ?? defaultClosureBytes;
				work += estimated?.incrementalWork ?? defaultClosureWork;
			}
		}
		let projectedLive = liveLeaves;
		for (const id of newClosure) {
			const mode = closureRes.closure.get(id) ?? entry.mode;
			projectedLive += childCount(mode) - 1;
		}
		if (
			plannedBytes + bytes > maxBytes ||
			plannedWork + work > maxWork ||
			projectedLive > maxLiveCells
		)
			return 'budget';
		for (const id of newClosure)
			plannedSplitModes.set(id, closureRes.closure.get(id) ?? entry.mode);
		plannedBytes += bytes;
		plannedWork += work;
		liveLeaves = projectedLive;
		selectedIds.add(entry.candidate.cellId);
		if (exploration) explorationSelected.push(entry.candidate.cellId);
		selected.push(
			freezeContract({
				cellId: entry.candidate.cellId,
				mode: entry.mode,
				priority: entry.priority,
				adjustedScore: entry.adjustedScore,
				incrementalBytes: bytes,
				incrementalWork: work,
				closureCellIds: newClosure.filter((id) => id !== entry.candidate.cellId),
			}),
		);
		return 'selected';
	};
	// Exploration quota: deterministic hash order, eligible candidates not yet explored.
	// With no finite maxWork, disable exploration so it cannot drain maxBytes/maxLiveCells.
	const explorationBudget = Number.isFinite(maxWork)
		? Math.max(0, maxWork * explorationFraction)
		: 0;
	let explorationWork = 0;
	if (explorationBudget > 0) {
		const explorationCandidates = [...evaluated.values()]
			.filter((entry) => entry.candidate.explored === false && !entry.hysteresisBlocked)
			.sort(
				(a, b) =>
					deterministicHash(a.candidate.cellId) - deterministicHash(b.candidate.cellId) ||
					compareCodeUnits(a.candidate.cellId, b.candidate.cellId),
			);
		for (const entry of explorationCandidates) {
			if (selectedIds.has(entry.candidate.cellId)) continue;
			const current = remainingCandidates().find(
				(item) => item.candidate.cellId === entry.candidate.cellId,
			);
			if (!current) continue;
			if (explorationWork + current.closureCostWork > explorationBudget) continue;
			const result = trySelect(current, true);
			if (result === 'selected') explorationWork += current.closureCostWork;
			else if (result === 'budget') pushRejection(entry.candidate.cellId, 'budget');
			else if (result === 'depth') {
				depthLimitStop = true;
				pushRejection(entry.candidate.cellId, 'depth-limit');
			}
		}
	}
	let budgetBlocked = false;
	const blockedIds = new Set<string>();
	while (true) {
		const remaining = remainingCandidates()
			.filter(
				(entry) =>
					!blockedIds.has(entry.candidate.cellId) &&
					entry.thresholdEligible &&
					!entry.hysteresisBlocked,
			)
			.sort(
				(a, b) =>
					b.priority - a.priority || compareCodeUnits(a.candidate.cellId, b.candidate.cellId),
			);
		if (remaining.length === 0) break;
		let selectedOne = false;
		for (const next of remaining) {
			const result = trySelect(next, false);
			if (result === 'selected') {
				selectedOne = true;
				break;
			}
			blockedIds.add(next.candidate.cellId);
			if (result === 'budget') {
				budgetBlocked = true;
				pushRejection(next.candidate.cellId, 'budget');
			} else if (result === 'depth') {
				depthLimitStop = true;
				pushRejection(next.candidate.cellId, 'depth-limit');
			} else {
				pushRejection(next.candidate.cellId, 'stale');
			}
		}
		if (!selectedOne) break;
	}
	const allCandidateIds = new Set(candidatesInput.map((candidate) => candidate.cellId));
	for (const cellId of allCandidateIds) {
		if (selectedIds.has(cellId) || plannedSplitModes.has(cellId)) continue;
		if (rejected.some((entry) => entry.cellId === cellId)) continue;
		const evaluatedEntry = evaluated.get(cellId);
		const reason =
			evaluatedEntry?.hysteresisBlocked === true
				? 'hysteresis'
				: evaluatedEntry?.thresholdEligible === false
					? 'below-threshold'
					: 'not-selected';
		pushRejection(cellId, reason);
	}
	const finalRejected = rejected.filter(
		(entry) => !(plannedSplitModes.has(entry.cellId) && !selectedIds.has(entry.cellId)),
	);
	const closureCellIds = [...plannedSplitModes.keys()]
		.filter((id) => !selectedIds.has(id))
		.sort(compareCodeUnits);
	const stopReason: RefinementAllocationPlan['stopReason'] =
		candidatesById.size === 0
			? 'no-candidates'
			: depthLimitStop
				? 'depth-limit'
				: budgetBlocked
					? 'budget-exhausted'
					: 'converged';
	return freezeContract({
		selected,
		closureCellIds,
		rejected: finalRejected,
		explorationSelected,
		totalBytes: plannedBytes,
		totalWork: plannedWork,
		projectedLiveCells: liveLeaves,
		stopReason,
	});
}
