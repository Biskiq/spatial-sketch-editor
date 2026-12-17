/**
 * G4 Stage 2c · W2 refinement replay closure.
 *
 * Refinement epochs consume retained raw events (`rebinRawHistoryByEvents`) or
 * exact fine sufficient sums (`rebinExactFineSufficientSums`). They never
 * sample fresh fine ground truth. When only collapsed/mass-only history exists
 * (`rebinMassOnlyFallback`), affected cells stay withheld (`replay-required`)
 * unless an explicit certified bound is supplied. Fractional `inheritedCount`
 * in `[0, roots]` round-trips into `buildDeferredReconstructionField`.
 */
import { compareCodeUnits, freezeContract } from './contract';
import type { ReceiverHistoryEvent, ResolvedReceiverHistory } from './receiver-bridge';
import {
	verifyRawReceiverFieldScaling,
	verifyReconstructedFieldScaling,
	type ScalingCheck,
} from './receiver-bridge';
import {
	isRegisteredReceiverMesh,
	type ReceiverCell,
	type ReceiverMesh,
} from './receiver-coverage';
import type { BandwidthPlan } from './receiver-bandwidth';
import {
	rebinExactFineSufficientSums,
	rebinMassOnlyFallback,
	rebinRawHistoryByEvents,
	type RebinCellHistorySource,
	type RebinCellRecord,
	type RebinCellSourceResult,
	type RebinFineSufficientCell,
	type RebinResult,
	type RebinRootEvent,
	type RebinTargetCell,
} from './receiver-rebin';
import {
	buildDeferredReconstructionField,
	type RawReceiverCellSource,
	type RawReceiverField,
	type RawReceiverFieldCell,
	type RawReceiverFieldSource,
	type ReconstructedReceiverField,
	type ReconstructionMethod,
} from './receiver-reconstruction';

export type ReceiverReplayInputBase = {
	readonly mesh: ReceiverMesh;
	readonly sourceIds: readonly string[];
	readonly rootsBySource: Readonly<Record<string, number>>;
	readonly sourceBaseGains: Readonly<Record<string, number>>;
	readonly missesBySource?: Readonly<Record<string, number>>;
	readonly dimension: number;
	readonly channelSignedness: readonly boolean[];
	readonly channelUnits: readonly string[];
	readonly basisKey: string;
	readonly generation?: number;
	readonly omittedMassBound?: number;
};

export type ReceiverReplayOutcome =
	| {
			readonly ok: true;
			readonly rawField: RawReceiverField;
			readonly result: RebinResult;
	  }
	| {
			readonly ok: false;
			readonly status?: 'withheld';
			readonly reason: string;
			readonly message: string;
			readonly result?: RebinResult;
	  };

function sourceTotals(input: ReceiverReplayInputBase) {
	return input.sourceIds.map((sourceId) => {
		const roots = input.rootsBySource[sourceId];
		if (!Number.isInteger(roots) || (roots ?? 0) <= 0)
			throw new Error(`Source ${sourceId} needs a positive integer root count.`);
		return { sourceId, roots: roots! };
	});
}

export function receiverTargetsFromMesh(mesh: ReceiverMesh): RebinTargetCell[] {
	return mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => compareCodeUnits(a.cellId, b.cellId))
		.map((cell) => ({
			cellId: cell.cellId,
			areaM2: cell.coveredAreaM2,
			connectedComponentId: cell.connectedComponentId,
			polygon: cell.polygon,
			centroidChart: cell.centroidChart,
			chartKey: cell.chartKey,
			chartAreaScaleM2: cell.chartAreaScaleM2,
		}));
}

function buildRawFieldFromResult(
	input: ReceiverReplayInputBase,
	result: RebinResult,
): RawReceiverField {
	const leaves = input.mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	const sources: Record<string, RawReceiverFieldSource> = {};
	for (const sourceId of [...input.sourceIds].sort(compareCodeUnits)) {
		const roots = input.rootsBySource[sourceId] ?? 0;
		sources[sourceId] = freezeContract({
			sourceId,
			baseGain: input.sourceBaseGains[sourceId] ?? 0,
			roots,
			misses: input.missesBySource?.[sourceId] ?? 0,
		});
	}
	const cells: Record<string, RawReceiverFieldCell> = {};
	for (const cell of leaves) {
		const rebinned = result.cells[cell.cellId];
		if (!rebinned) throw new Error(`Rebin result is missing receiver cell ${cell.cellId}.`);
		const perSource: Record<string, RawReceiverCellSource> = {};
		for (const sourceId of input.sourceIds) {
			const entry = rebinned.perSource[sourceId];
			if (!entry)
				throw new Error(`Rebin result is missing source ${sourceId} in cell ${cell.cellId}.`);
			perSource[sourceId] = freezeContract({
				sourceId,
				roots: entry.roots,
				fluxBase: [...entry.fluxBase],
				densityBase: [...entry.densityBase],
				absFluxBase: [...entry.absFluxBase],
				inheritedCount: entry.inheritedCount,
				collapsedFraction: entry.collapsedFraction,
			});
		}
		cells[cell.cellId] = freezeContract({
			cellId: cell.cellId,
			supportLeafId: cell.measureLeafId,
			coveredAreaM2: cell.coveredAreaM2,
			perSource,
		});
	}
	return freezeContract({
		contract: 'g4-raw-receiver-field/v1' as const,
		generation: input.generation ?? 0,
		status: 'measured' as const,
		basisKey: input.basisKey,
		dimension: input.dimension,
		channelSignedness: [...input.channelSignedness],
		channelUnits: [...input.channelUnits],
		sources,
		cells,
		omittedMassBound: input.omittedMassBound ?? 0,
	});
}

/** Replay retained raw events onto a refined mesh (exact root identities). */
export function replayRefinementByEvents(
	input: ReceiverReplayInputBase & {
		readonly events: readonly ReceiverHistoryEvent[];
		readonly requireChartPoints?: boolean;
	},
): ReceiverReplayOutcome {
	if (!isRegisteredReceiverMesh(input.mesh))
		return {
			ok: false,
			reason: 'unregistered-receiver-mesh',
			message: 'Replay requires a registered ReceiverMesh.',
		};
	let sources: ReturnType<typeof sourceTotals>;
	try {
		sources = sourceTotals(input);
	} catch (error) {
		return {
			ok: false,
			reason: 'invalid-source-roots',
			message: error instanceof Error ? error.message : 'Invalid source roots.',
		};
	}
	const sourceIdSet = new Set(input.sourceIds);
	for (const event of input.events) {
		if (!sourceIdSet.has(event.sourceId))
			return {
				ok: false,
				reason: 'unknown-event-source',
				message: `Retained event ${event.eventId} belongs to undeclared source ${event.sourceId}.`,
			};
		if (input.requireChartPoints && event.pointSource !== 'chart')
			return {
				ok: false,
				status: 'withheld',
				reason: 'event-point-missing',
				message: `Retained event ${event.eventId} has no chart point; exact replay is withheld.`,
			};
	}
	const events: RebinRootEvent[] = input.events.map((event) => ({
		eventId: event.eventId,
		rootId: event.rootId,
		sourceId: event.sourceId,
		pointChart: event.pointChart,
		scoreBase: event.scoreBase,
		chartKey: event.chartKey,
	}));
	const outcome = rebinRawHistoryByEvents({
		sources,
		targets: receiverTargetsFromMesh(input.mesh),
		events,
		dimension: input.dimension,
		channelSignedness: input.channelSignedness,
	});
	if (!outcome.ok) return outcome;
	if (outcome.result.requiresReplay)
		return {
			ok: false,
			status: 'withheld',
			reason: 'replay-required',
			message: `Exact event replay still requires replay for cells: ${outcome.result.replayRequiredCellIds.join(', ')}.`,
			result: outcome.result,
		};
	const rawField = buildRawFieldFromResult(input, outcome.result);
	const scaling = verifyRawReceiverFieldScaling(rawField);
	if (!scaling.ok)
		return {
			ok: false,
			status: 'withheld',
			reason: 'raw-field-scaling-mismatch',
			message: `Replayed raw field violates the factor-of-N invariant: ${scaling.issues[0] ?? 'unknown'}.`,
			result: outcome.result,
		};
	return { ok: true, rawField, result: outcome.result };
}

/** Replay retained exact fine sufficient sums onto a refined mesh. */
export function replayRefinementByFineSums(
	input: ReceiverReplayInputBase & {
		readonly fineCells: readonly RebinFineSufficientCell[];
		readonly targetOfFineCell: Readonly<Record<string, string>>;
	},
): ReceiverReplayOutcome {
	if (!isRegisteredReceiverMesh(input.mesh))
		return {
			ok: false,
			reason: 'unregistered-receiver-mesh',
			message: 'Replay requires a registered ReceiverMesh.',
		};
	let sources: ReturnType<typeof sourceTotals>;
	try {
		sources = sourceTotals(input);
	} catch (error) {
		return {
			ok: false,
			reason: 'invalid-source-roots',
			message: error instanceof Error ? error.message : 'Invalid source roots.',
		};
	}
	const outcome = rebinExactFineSufficientSums({
		sources,
		targets: receiverTargetsFromMesh(input.mesh),
		fineCells: input.fineCells,
		targetOfFineCell: input.targetOfFineCell,
		channelSignedness: input.channelSignedness,
	});
	if (!outcome.ok) return outcome;
	if (outcome.result.requiresReplay)
		return {
			ok: false,
			status: 'withheld',
			reason: 'replay-required',
			message: `Fine sufficient replay still requires replay for cells: ${outcome.result.replayRequiredCellIds.join(', ')}.`,
			result: outcome.result,
		};
	const rawField = buildRawFieldFromResult(input, outcome.result);
	const scaling = verifyRawReceiverFieldScaling(rawField);
	if (!scaling.ok)
		return {
			ok: false,
			status: 'withheld',
			reason: 'raw-field-scaling-mismatch',
			message: `Replayed raw field violates the factor-of-N invariant: ${scaling.issues[0] ?? 'unknown'}.`,
			result: outcome.result,
		};
	return { ok: true, rawField, result: outcome.result };
}

/** Area-overlap mass-only fallback; withheld unless certified bounds are supplied. */
export function replayRefinementMassOnly(
	input: ReceiverReplayInputBase & {
		readonly oldCells: readonly RebinCellRecord[];
		readonly overlapAreas?: readonly {
			readonly oldCellId: string;
			readonly targetCellId: string;
			readonly overlapAreaM2: number;
		}[];
		readonly certifiedMaxCollapsedFraction?: Readonly<Record<string, number>>;
	},
): ReceiverReplayOutcome {
	if (!isRegisteredReceiverMesh(input.mesh))
		return {
			ok: false,
			reason: 'unregistered-receiver-mesh',
			message: 'Replay requires a registered ReceiverMesh.',
		};
	let sources: ReturnType<typeof sourceTotals>;
	try {
		sources = sourceTotals(input);
	} catch (error) {
		return {
			ok: false,
			reason: 'invalid-source-roots',
			message: error instanceof Error ? error.message : 'Invalid source roots.',
		};
	}
	const outcome = rebinMassOnlyFallback({
		sources,
		oldCells: input.oldCells,
		targets: receiverTargetsFromMesh(input.mesh),
		...(input.overlapAreas ? { overlapAreas: input.overlapAreas } : {}),
		channelSignedness: input.channelSignedness,
		...(input.certifiedMaxCollapsedFraction
			? { certifiedMaxCollapsedFraction: input.certifiedMaxCollapsedFraction }
			: {}),
	});
	if (!outcome.ok) return outcome;
	const rawField = buildRawFieldFromResult(input, outcome.result);
	if (outcome.result.requiresReplay)
		return {
			ok: false,
			status: 'withheld',
			reason: 'replay-required',
			message: `Collapsed mass-only history requires replay for cells: ${outcome.result.replayRequiredCellIds.join(', ')}.`,
			result: outcome.result,
		};
	const scaling = verifyRawReceiverFieldScaling(rawField);
	if (!scaling.ok)
		return {
			ok: false,
			status: 'withheld',
			reason: 'raw-field-scaling-mismatch',
			message: `Fallback raw field violates the factor-of-N invariant: ${scaling.issues[0] ?? 'unknown'}.`,
			result: outcome.result,
		};
	return { ok: true, rawField, result: outcome.result };
}

/** Build old-cell history records for a mass-only fallback from resolved history. */
export function rebinCellRecordsFromHistory(
	history: ResolvedReceiverHistory,
	mesh: ReceiverMesh,
): RebinCellRecord[] {
	const raw = history.rawField;
	const eventsByCellSource = new Map<string, Map<string, ReceiverHistoryEvent[]>>();
	for (const event of history.events) {
		let bySource = eventsByCellSource.get(event.cellId);
		if (!bySource) {
			bySource = new Map();
			eventsByCellSource.set(event.cellId, bySource);
		}
		const list = bySource.get(event.sourceId) ?? [];
		list.push(event);
		bySource.set(event.sourceId, list);
	}
	const leaves = mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	return leaves.map((cell) => {
		const rawCell = raw.cells[cell.cellId];
		if (!rawCell) throw new Error(`History raw field is missing cell ${cell.cellId}.`);
		const perSource: Record<string, RebinCellHistorySource> = {};
		for (const sourceId of Object.keys(rawCell.perSource).sort(compareCodeUnits)) {
			const entry = rawCell.perSource[sourceId]!;
			const dimension = raw.dimension;
			const momentU = new Array<number>(dimension).fill(0);
			const momentV = new Array<number>(dimension).fill(0);
			const momentAbsU = new Array<number>(dimension).fill(0);
			const momentAbsV = new Array<number>(dimension).fill(0);
			for (const event of eventsByCellSource.get(cell.cellId)?.get(sourceId) ?? []) {
				for (let channel = 0; channel < dimension; channel++) {
					const value = event.scoreBase[channel]!;
					momentU[channel] = momentU[channel]! + value * event.pointChart[0];
					momentV[channel] = momentV[channel]! + value * event.pointChart[1];
					momentAbsU[channel] = momentAbsU[channel]! + Math.abs(value * event.pointChart[0]);
					momentAbsV[channel] = momentAbsV[channel]! + Math.abs(value * event.pointChart[1]);
				}
			}
			const rootScores = (history.rootScoresByCell[cell.cellId]?.[sourceId] ?? []).map((entry) => ({
				rootId: entry.rootId,
				scoreBase: [...entry.scoreBase],
			}));
			perSource[sourceId] = freezeContract({
				roots: entry.roots,
				fluxBase: [...entry.fluxBase],
				absFluxBase: entry.absFluxBase ? [...entry.absFluxBase] : undefined,
				firstMomentUBase: momentU,
				firstMomentVBase: momentV,
				firstMomentAbsUBase: momentAbsU,
				firstMomentAbsVBase: momentAbsV,
				inheritedCount: entry.inheritedCount ?? 0,
				perRootScores: rootScores,
			});
		}
		return freezeContract({
			cellId: cell.cellId,
			areaM2: cell.coveredAreaM2,
			connectedComponentId: cell.connectedComponentId,
			polygon: cell.polygon,
			centroidChart: cell.centroidChart,
			chartKey: cell.chartKey,
			chartAreaScaleM2: cell.chartAreaScaleM2,
			perSource,
		});
	});
}

export type ReplayedReconstructionOutcome =
	| {
			readonly ok: true;
			readonly field: ReconstructedReceiverField;
			readonly scaling: ScalingCheck;
	  }
	| {
			readonly ok: false;
			readonly status: 'unavailable' | 'withheld';
			readonly reason: string;
			readonly message: string;
	  };

/** Reconstruct a replayed raw field; collapsed history requires explicit certified bounds. */
export function reconstructReplayedField(input: {
	readonly mesh: ReceiverMesh;
	readonly rawField: RawReceiverField;
	readonly gains: Readonly<Record<string, number>>;
	readonly sourceFilter?: readonly string[] | null;
	readonly method: ReconstructionMethod;
	readonly bandwidthPlan?: BandwidthPlan;
	readonly allowProvisional?: boolean;
	readonly certifiedMaxCollapsedFraction?: number;
	readonly certifiedMaxInheritedCountFraction?: number;
}): ReplayedReconstructionOutcome {
	const result = buildDeferredReconstructionField(input);
	if (!result.ok) {
		if (result.reason === 'collapsed-history-requires-replay')
			return {
				ok: false,
				status: 'withheld',
				reason: 'replay-required',
				message: result.message,
			};
		return result;
	}
	const scaling = verifyReconstructedFieldScaling(input.rawField, result.field);
	if (!scaling.ok)
		return {
			ok: false,
			status: 'withheld',
			reason: 'reconstructed-field-scaling-mismatch',
			message: `Replayed reconstructed field violates the per-root mean invariant: ${scaling.issues[0] ?? 'unknown'}.`,
		};
	return { ok: true, field: result.field, scaling };
}

/** Convert a rebin cell result into the raw-field source shape (test/inspection helper). */
export function rawSourceFromRebinEntry(
	sourceId: string,
	entry: RebinCellSourceResult,
): RawReceiverCellSource {
	return freezeContract({
		sourceId,
		roots: entry.roots,
		fluxBase: [...entry.fluxBase],
		densityBase: [...entry.densityBase],
		absFluxBase: [...entry.absFluxBase],
		inheritedCount: entry.inheritedCount,
		collapsedFraction: entry.collapsedFraction,
	});
}

export function leafCellById(mesh: ReceiverMesh): Map<string, ReceiverCell> {
	const map = new Map<string, ReceiverCell>();
	for (const cell of mesh.cells) if (cell.isLeaf) map.set(cell.cellId, cell);
	return map;
}
