/**
 * G4 Stage 2c · Stage 2a → Stage 2b receiver bridge and scaling guards.
 *
 * Resolves Stage 2a closed root histories into the Stage 2b receiver field
 * contracts without copying D1/D2/I2 structures. The unit contract is explicit:
 * `RawReceiverCellSource.fluxBase` is cumulative over all `N` roots
 * (`N · coveredArea · density`), while
 * `ReconstructedReceiverField.sources[id].totalFluxBase` is the per-root mean
 * integrated flux (`Σ area · density`). Every boundary is checked so a field is
 * never double-divided by `roots`.
 */
import { basisLayoutKey, type BasisLayout } from './basis-layout';
import { polygonContainsPointHalfOpen, type Point2 } from './chart-geometry';
import { compareCodeUnits, freezeContract, type ValidationIssue } from './contract';
import { isRegisteredClosedRoot, type ClosedRootRecord } from './incident-history';
import {
	projectFunctionalVector,
	type RawMeasureReader,
	type ScopedFunctional,
} from './measure-types';
import { projectDepositToBasis } from './measure-stage';
import {
	buildDeferredReconstructionField,
	readRawReceiverField,
	type DeferredReconstructionResult,
	type RawReceiverCellSource,
	type RawReceiverField,
	type RawReceiverFieldCell,
	type RawReceiverFieldSource,
	type ReconstructedReceiverField,
	type ReconstructionMethod,
} from './receiver-reconstruction';
import {
	isRegisteredReceiverMesh,
	type ReceiverCell,
	type ReceiverMesh,
} from './receiver-coverage';
import type { BandwidthPlan } from './receiver-bandwidth';
import type { SourceUnits, QualifiedUnitConversion } from './units';
import type { SpectralDualMapper } from './measure-types';

export type ReceiverHistoryRootScore = {
	readonly rootId: string;
	readonly scoreBase: readonly number[];
};

export type ReceiverHistoryEvent = {
	readonly eventId: string;
	readonly rootId: string;
	readonly sourceId: string;
	readonly replicateId: string;
	readonly ordinal: number;
	readonly cellId: string;
	readonly chartKey: string;
	readonly pointChart: Point2;
	readonly pointSource: 'chart' | 'centroid';
	readonly scoreBase: readonly number[];
};

export type ResolvedReceiverHistory = {
	readonly rawField: RawReceiverField;
	readonly events: readonly ReceiverHistoryEvent[];
	readonly rootScoresByCell: Readonly<
		Record<string, Readonly<Record<string, readonly ReceiverHistoryRootScore[]>>>
	>;
	readonly rootsBySource: Readonly<Record<string, number>>;
	readonly missesBySource: Readonly<Record<string, number>>;
	readonly sourceBaseGains: Readonly<Record<string, number>>;
	readonly omittedMassBound: number;
	readonly generation: number;
};

export type ReceiverHistoryResolution =
	| { readonly ok: true; readonly history: ResolvedReceiverHistory }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly message: string;
			readonly issues?: readonly ValidationIssue[];
	  };

export type ScalingCheck = {
	readonly ok: boolean;
	readonly maxRelativeError: number;
	readonly checkedCells: number;
	readonly checkedChannels: number;
	readonly issues: readonly string[];
};

function relativeError(actual: number, expected: number): number {
	const scale = Math.max(1, Math.abs(actual), Math.abs(expected));
	return Math.abs(actual - expected) / scale;
}

function zeroVector(dimension: number): number[] {
	return new Array<number>(dimension).fill(0);
}

/**
 * Verify the factor-of-N raw-field invariant at every cell/source/channel:
 * `fluxBase = roots · coveredArea · densityBase`, and `absFluxBase ≥ |fluxBase|`.
 */
export function verifyRawReceiverFieldScaling(
	field: RawReceiverField,
	options: { readonly relativeTolerance?: number; readonly absoluteTolerance?: number } = {},
): ScalingCheck {
	const relTol = options.relativeTolerance ?? 1e-9;
	const absTol = options.absoluteTolerance ?? 1e-12;
	const issues: string[] = [];
	let maxRelativeError = 0;
	let checkedCells = 0;
	let checkedChannels = 0;
	const dimension = field.dimension;
	if (!Number.isInteger(dimension) || dimension <= 0)
		issues.push(`invalid-dimension:${String(dimension)}`);
	for (const [cellId, cell] of Object.entries(field.cells)) {
		checkedCells += 1;
		if (!(cell.coveredAreaM2 > 0) || !Number.isFinite(cell.coveredAreaM2))
			issues.push(`invalid-covered-area:${cellId}`);
		for (const [sourceId, entry] of Object.entries(cell.perSource)) {
			const source = field.sources[sourceId];
			if (!source) {
				issues.push(`unknown-source:${cellId}:${sourceId}`);
				continue;
			}
			if (entry.roots !== source.roots) issues.push(`roots-mismatch:${cellId}:${sourceId}`);
			if (!Number.isInteger(source.roots) || source.roots <= 0) {
				issues.push(`invalid-roots:${cellId}:${sourceId}`);
				continue;
			}
			if (entry.fluxBase.length !== dimension || entry.densityBase.length !== dimension) {
				issues.push(`dimension-mismatch:${cellId}:${sourceId}`);
				continue;
			}
			for (let channel = 0; channel < dimension; channel++) {
				checkedChannels += 1;
				const flux = entry.fluxBase[channel]!;
				const density = entry.densityBase[channel]!;
				const expected = source.roots * cell.coveredAreaM2 * density;
				if (!Number.isFinite(flux) || !Number.isFinite(density) || !Number.isFinite(expected)) {
					issues.push(`nonfinite:${cellId}:${sourceId}:${channel}`);
					continue;
				}
				const err = relativeError(flux, expected);
				maxRelativeError = Math.max(maxRelativeError, err);
				const tolerance = Math.max(
					absTol,
					relTol * Math.max(1, Math.abs(flux), Math.abs(expected)),
				);
				if (Math.abs(flux - expected) > tolerance)
					issues.push(`flux-roots-area-mismatch:${cellId}:${sourceId}:${channel}`);
				const absFlux = entry.absFluxBase?.[channel];
				if (absFlux !== undefined) {
					if (!Number.isFinite(absFlux)) {
						issues.push(`nonfinite-abs:${cellId}:${sourceId}:${channel}`);
						continue;
					}
					if (absFlux + tolerance < Math.abs(flux))
						issues.push(`abs-flux-below-absolute:${cellId}:${sourceId}:${channel}`);
				}
			}
		}
	}
	return freezeContract({
		ok: issues.length === 0,
		maxRelativeError,
		checkedCells,
		checkedChannels,
		issues,
	});
}

/**
 * Verify the reconstructed-field scaling invariant:
 * `totalFluxBase = Σ area · raw densityBase` (per-root mean, not scaled by N),
 * `Σ raw fluxBase = roots · totalFluxBase`, and
 * `totalFluxReconstructed = Σ area · valuesBase`.
 */
export function verifyReconstructedFieldScaling(
	rawField: RawReceiverField,
	field: ReconstructedReceiverField,
	options: { readonly relativeTolerance?: number; readonly absoluteTolerance?: number } = {},
): ScalingCheck {
	const relTol = options.relativeTolerance ?? 1e-8;
	const absTol = options.absoluteTolerance ?? 1e-10;
	const issues: string[] = [];
	let maxRelativeError = 0;
	let checkedCells = 0;
	let checkedChannels = 0;
	const dimension = field.dimension;
	if (rawField.dimension !== dimension)
		issues.push(`dimension-mismatch:${rawField.dimension}:${dimension}`);
	for (const sourceId of Object.keys(field.sources).sort(compareCodeUnits)) {
		const source = field.sources[sourceId];
		const rawSource = rawField.sources[sourceId];
		if (!rawSource) {
			issues.push(`unknown-raw-source:${sourceId}`);
			continue;
		}
		if (source.roots !== rawSource.roots) issues.push(`roots-mismatch:${sourceId}`);
		const rawMean = zeroVector(dimension);
		const rawCumulative = zeroVector(dimension);
		const reconstructedMean = zeroVector(dimension);
		for (const cellId of field.cellIds) {
			const cell = field.cells[cellId];
			const rawCell = rawField.cells[cellId];
			if (!cell || !rawCell) {
				issues.push(`missing-cell:${cellId}`);
				continue;
			}
			checkedCells += 1;
			const rawEntry = rawCell.perSource[sourceId];
			const reconstructedEntry = cell.perSource[sourceId];
			if (!rawEntry || !reconstructedEntry) {
				issues.push(`missing-cell-source:${cellId}:${sourceId}`);
				continue;
			}
			for (let channel = 0; channel < dimension; channel++) {
				checkedChannels += 1;
				rawMean[channel] = rawMean[channel]! + cell.coveredAreaM2 * rawEntry.densityBase[channel]!;
				rawCumulative[channel] = rawCumulative[channel]! + rawEntry.fluxBase[channel]!;
				reconstructedMean[channel] =
					reconstructedMean[channel]! +
					cell.coveredAreaM2 * reconstructedEntry.valuesBase[channel]!;
			}
		}
		for (let channel = 0; channel < dimension; channel++) {
			const declaredBase = source.totalFluxBase[channel]!;
			const declaredReconstructed = source.totalFluxReconstructed[channel]!;
			const errBase = relativeError(declaredBase, rawMean[channel]!);
			maxRelativeError = Math.max(maxRelativeError, errBase);
			const tolBase = Math.max(
				absTol,
				relTol * Math.max(1, Math.abs(declaredBase), Math.abs(rawMean[channel]!)),
			);
			if (Math.abs(declaredBase - rawMean[channel]!) > tolBase)
				issues.push(`total-flux-base-mismatch:${sourceId}:${channel}`);
			const expectedCumulative = rawSource.roots * rawMean[channel]!;
			const errCumulative = relativeError(rawCumulative[channel]!, expectedCumulative);
			maxRelativeError = Math.max(maxRelativeError, errCumulative);
			const tolCumulative = Math.max(
				absTol,
				relTol * Math.max(1, Math.abs(rawCumulative[channel]!), Math.abs(expectedCumulative)),
			);
			if (Math.abs(rawCumulative[channel]! - expectedCumulative) > tolCumulative)
				issues.push(`cumulative-roots-mismatch:${sourceId}:${channel}`);
			const errReconstructed = relativeError(declaredReconstructed, reconstructedMean[channel]!);
			maxRelativeError = Math.max(maxRelativeError, errReconstructed);
			const tolReconstructed = Math.max(
				absTol,
				relTol *
					Math.max(1, Math.abs(declaredReconstructed), Math.abs(reconstructedMean[channel]!)),
			);
			if (Math.abs(declaredReconstructed - reconstructedMean[channel]!) > tolReconstructed)
				issues.push(`total-flux-reconstructed-mismatch:${sourceId}:${channel}`);
		}
	}
	return freezeContract({
		ok: issues.length === 0,
		maxRelativeError,
		checkedCells,
		checkedChannels,
		issues,
	});
}

function resolveDepositCell(
	cell: ReceiverCell,
	candidates: readonly ReceiverCell[],
	point: Point2 | null,
): ReceiverCell | null {
	if (candidates.length === 1) return candidates[0]!;
	if (point) {
		const containing = candidates.filter(
			(candidate) =>
				candidate.chartKey === cell.chartKey &&
				polygonContainsPointHalfOpen(candidate.polygon, point),
		);
		if (containing.length === 1) return containing[0]!;
	}
	return null;
}

/**
 * Resolve Stage 2a closed root histories into a Stage 2b raw receiver field,
 * retained raw events and per-root cell scores. No D1/D2/I2 structure is copied.
 */
export function resolveReceiverHistoryFromClosedRoots(input: {
	readonly mesh: ReceiverMesh;
	readonly closedRoots: readonly ClosedRootRecord[];
	readonly layout: BasisLayout;
	readonly sourceUnits: SourceUnits;
	readonly sourceBaseGains: Readonly<Record<string, number>>;
	readonly functional?: ScopedFunctional;
	readonly channelSignedness?: readonly boolean[];
	readonly spectralDualMap?: SpectralDualMapper;
	readonly unitConversion?: QualifiedUnitConversion;
	readonly expectedSpectrumKey?: string;
	readonly generation?: number;
}): ReceiverHistoryResolution {
	const { mesh, layout } = input;
	if (!isRegisteredReceiverMesh(mesh))
		return {
			ok: false,
			reason: 'unregistered-receiver-mesh',
			message: 'Receiver history resolution requires a registered ReceiverMesh.',
		};
	if (!layout || !Number.isInteger(layout.dimension) || layout.dimension <= 0)
		return {
			ok: false,
			reason: 'invalid-basis-layout',
			message: 'Receiver history resolution requires a valid BasisLayout.',
		};
	const functional: ScopedFunctional = input.functional ?? { kind: 'basis-channels' };
	const unitsProbe = projectFunctionalVector(zeroVector(layout.dimension), layout, functional);
	if (!unitsProbe.ok)
		return {
			ok: false,
			reason: 'invalid-functional',
			message: 'Functional projection is invalid for this basis layout.',
			issues: unitsProbe.issues,
		};
	const dimension = unitsProbe.value.values.length;
	const channelUnits = unitsProbe.value.units;
	const channelSignedness =
		input.channelSignedness !== undefined
			? [...input.channelSignedness]
			: layout.channels.map((channel) => channel.signed === true);
	if (
		channelSignedness.length !== dimension ||
		!channelSignedness.every((value) => typeof value === 'boolean')
	)
		return {
			ok: false,
			reason: 'invalid-channel-signedness',
			message: 'channelSignedness must match the projected dimension.',
		};
	const leaves = mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	if (leaves.length === 0)
		return {
			ok: false,
			reason: 'empty-mesh',
			message: 'Receiver mesh has no leaf cells.',
		};
	const cellsByMeasureLeaf = new Map<string, ReceiverCell[]>();
	for (const cell of leaves) {
		const list = cellsByMeasureLeaf.get(cell.measureLeafId) ?? [];
		list.push(cell);
		cellsByMeasureLeaf.set(cell.measureLeafId, list);
	}
	const cellFlux = new Map<string, Map<string, number[]>>();
	const cellAbsFlux = new Map<string, Map<string, number[]>>();
	const rootScores = new Map<string, Map<string, Map<string, number[]>>>();
	const events: ReceiverHistoryEvent[] = [];
	const seenEventIds = new Set<string>();
	const seenRootIds = new Set<string>();
	const rootsBySource: Record<string, number> = {};
	const missesBySource: Record<string, number> = {};
	let omittedMassBound = 0;
	const ensureCellSource = (
		cellId: string,
		sourceId: string,
	): { flux: number[]; abs: number[] } => {
		let bySource = cellFlux.get(cellId);
		if (!bySource) {
			bySource = new Map();
			cellFlux.set(cellId, bySource);
		}
		let flux = bySource.get(sourceId);
		if (!flux) {
			flux = zeroVector(dimension);
			bySource.set(sourceId, flux);
		}
		let absBySource = cellAbsFlux.get(cellId);
		if (!absBySource) {
			absBySource = new Map();
			cellAbsFlux.set(cellId, absBySource);
		}
		let abs = absBySource.get(sourceId);
		if (!abs) {
			abs = zeroVector(dimension);
			absBySource.set(sourceId, abs);
		}
		return { flux, abs };
	};
	for (const root of input.closedRoots) {
		if (!isRegisteredClosedRoot(root))
			return {
				ok: false,
				reason: 'unregistered-closed-root',
				message: 'Closed root history must be admitted by Stage 2a.',
			};
		const sourceId = root.draw.sourceId;
		const replicateId = root.draw.replicateId;
		const ordinal = root.draw.ordinal;
		const rootId = `${sourceId}|${replicateId}|${ordinal}`;
		if (seenRootIds.has(rootId))
			return {
				ok: false,
				reason: 'duplicate-root',
				message: `Duplicate closed root ${rootId}.`,
			};
		seenRootIds.add(rootId);
		const gain = input.sourceBaseGains[sourceId];
		if (!(gain !== undefined && Number.isFinite(gain) && gain >= 0))
			return {
				ok: false,
				reason: 'missing-source-gain',
				message: `Source ${sourceId} requires a finite nonnegative base gain.`,
			};
		if (!Number.isFinite(root.omittedMassBound) || root.omittedMassBound < 0)
			return {
				ok: false,
				reason: 'invalid-omitted-mass-bound',
				message: `Closed root ${rootId} has an invalid omitted mass bound.`,
			};
		omittedMassBound += root.omittedMassBound;
		rootsBySource[sourceId] = (rootsBySource[sourceId] ?? 0) + 1;
		if (root.isAllMiss) missesBySource[sourceId] = (missesBySource[sourceId] ?? 0) + 1;
		for (const deposit of root.deposits) {
			if (
				deposit.sourceId !== sourceId ||
				deposit.replicateId !== replicateId ||
				deposit.ordinal !== ordinal
			)
				return {
					ok: false,
					reason: 'deposit-root-mismatch',
					message: `Deposit ${deposit.eventId} does not match closed root ${rootId}.`,
				};
			const projected = projectDepositToBasis(deposit, layout, input.sourceUnits, {
				...(input.spectralDualMap ? { spectralDualMap: input.spectralDualMap } : {}),
				...(input.unitConversion ? { unitConversion: input.unitConversion } : {}),
				...(input.expectedSpectrumKey ? { expectedSpectrumKey: input.expectedSpectrumKey } : {}),
			});
			if (!projected.ok)
				return {
					ok: false,
					reason: 'deposit-projection-failed',
					message: `Deposit ${deposit.eventId} could not be projected to the basis.`,
					issues: projected.issues,
				};
			const functionalProjection = projectFunctionalVector(projected.value, layout, functional);
			if (!functionalProjection.ok)
				return {
					ok: false,
					reason: 'functional-projection-failed',
					message: `Deposit ${deposit.eventId} could not be projected to the functional.`,
					issues: functionalProjection.issues,
				};
			const scoreBase = functionalProjection.value.values;
			if (scoreBase.length !== dimension || !scoreBase.every((value) => Number.isFinite(value)))
				return {
					ok: false,
					reason: 'nonfinite-deposit-score',
					message: `Deposit ${deposit.eventId} produced a non-finite score.`,
				};
			const candidates = cellsByMeasureLeaf.get(deposit.leafId);
			if (!candidates || candidates.length === 0)
				return {
					ok: false,
					reason: 'unknown-deposit-leaf',
					message: `Deposit ${deposit.eventId} targets leaf ${deposit.leafId} outside the receiver mesh.`,
				};
			const chartPoint: Point2 | null =
				deposit.address.chart.kind === 's1-chart'
					? [deposit.address.chart.u, deposit.address.chart.v]
					: null;
			const cell = resolveDepositCell(candidates[0]!, candidates, chartPoint);
			if (!cell)
				return {
					ok: false,
					reason: 'ambiguous-or-outside-deposit-cell',
					message: `Deposit ${deposit.eventId} cannot be assigned to one receiver cell.`,
				};
			const eventId = `${rootId}#${deposit.eventId}`;
			if (seenEventIds.has(eventId))
				return {
					ok: false,
					reason: 'duplicate-event-id',
					message: `Duplicate deposit event id ${eventId}.`,
				};
			seenEventIds.add(eventId);
			const pointChart: Point2 = chartPoint ?? cell.centroidChart;
			const pointSource: 'chart' | 'centroid' = chartPoint ? 'chart' : 'centroid';
			events.push(
				freezeContract({
					eventId,
					rootId,
					sourceId,
					replicateId,
					ordinal,
					cellId: cell.cellId,
					chartKey: cell.chartKey,
					pointChart,
					pointSource,
					scoreBase: [...scoreBase],
				}),
			);
			const accum = ensureCellSource(cell.cellId, sourceId);
			for (let channel = 0; channel < dimension; channel++) {
				const value = scoreBase[channel]!;
				accum.flux[channel] = accum.flux[channel]! + value;
				accum.abs[channel] = accum.abs[channel]! + Math.abs(value);
			}
			let cellRoots = rootScores.get(cell.cellId);
			if (!cellRoots) {
				cellRoots = new Map();
				rootScores.set(cell.cellId, cellRoots);
			}
			let sourceRoots = cellRoots.get(sourceId);
			if (!sourceRoots) {
				sourceRoots = new Map();
				cellRoots.set(sourceId, sourceRoots);
			}
			let rootScore = sourceRoots.get(rootId);
			if (!rootScore) {
				rootScore = zeroVector(dimension);
				sourceRoots.set(rootId, rootScore);
			}
			for (let channel = 0; channel < dimension; channel++)
				rootScore[channel] = rootScore[channel]! + scoreBase[channel]!;
		}
	}
	const sourceIds = Object.keys(rootsBySource).sort(compareCodeUnits);
	if (sourceIds.length === 0)
		return {
			ok: false,
			reason: 'no-roots',
			message: 'Closed root history contains no roots.',
		};
	const sources: Record<string, RawReceiverFieldSource> = {};
	for (const sourceId of sourceIds) {
		sources[sourceId] = freezeContract({
			sourceId,
			baseGain: input.sourceBaseGains[sourceId]!,
			roots: rootsBySource[sourceId]!,
			misses: missesBySource[sourceId] ?? 0,
		});
	}
	const cells: Record<string, RawReceiverFieldCell> = {};
	for (const cell of leaves) {
		const perSource: Record<string, RawReceiverCellSource> = {};
		for (const sourceId of sourceIds) {
			const roots = rootsBySource[sourceId]!;
			const flux = cellFlux.get(cell.cellId)?.get(sourceId) ?? zeroVector(dimension);
			const abs = cellAbsFlux.get(cell.cellId)?.get(sourceId) ?? zeroVector(dimension);
			const density = flux.map((value) => value / (roots * Math.max(cell.coveredAreaM2, 1e-30)));
			perSource[sourceId] = freezeContract({
				sourceId,
				roots,
				fluxBase: [...flux],
				densityBase: density,
				absFluxBase: [...abs],
				inheritedCount: 0,
				collapsedFraction: 0,
			});
		}
		cells[cell.cellId] = freezeContract({
			cellId: cell.cellId,
			supportLeafId: cell.measureLeafId,
			coveredAreaM2: cell.coveredAreaM2,
			perSource,
		});
	}
	const rawField: RawReceiverField = freezeContract({
		contract: 'g4-raw-receiver-field/v1' as const,
		generation: input.generation ?? 0,
		status: 'measured' as const,
		basisKey: basisLayoutKey(layout),
		dimension,
		channelSignedness,
		channelUnits,
		sources,
		cells,
		omittedMassBound,
	});
	const frozenRootScores: Record<string, Record<string, readonly ReceiverHistoryRootScore[]>> = {};
	for (const cellId of Object.keys(rootScores).sort(compareCodeUnits)) {
		const bySource = rootScores.get(cellId)!;
		const sourceOut: Record<string, readonly ReceiverHistoryRootScore[]> = {};
		for (const sourceId of [...bySource.keys()].sort(compareCodeUnits)) {
			const byRoot = bySource.get(sourceId)!;
			sourceOut[sourceId] = Object.freeze(
				[...byRoot.keys()]
					.sort(compareCodeUnits)
					.map((rootId) => freezeContract({ rootId, scoreBase: [...byRoot.get(rootId)!] })),
			);
		}
		frozenRootScores[cellId] = freezeContract(sourceOut);
	}
	const history: ResolvedReceiverHistory = freezeContract({
		rawField,
		events: Object.freeze(events),
		rootScoresByCell: freezeContract(frozenRootScores),
		rootsBySource: freezeContract({ ...rootsBySource }),
		missesBySource: freezeContract({ ...missesBySource }),
		sourceBaseGains: freezeContract({ ...input.sourceBaseGains }),
		omittedMassBound,
		generation: input.generation ?? 0,
	});
	return { ok: true, history };
}

/** Read a Stage 2b raw receiver field from a Stage 2a reader and verify scaling. */
export function resolveRawReceiverFieldFromReader(input: {
	readonly reader: RawMeasureReader;
	readonly mesh: ReceiverMesh;
	readonly functional: ScopedFunctional;
	readonly sourceFilter: readonly string[] | null;
	readonly gains: Readonly<Record<string, number>>;
	readonly channelSignedness?: readonly boolean[];
	readonly allowProvisional?: boolean;
	readonly expectedPartitionGeneration?: string;
}):
	| { readonly ok: true; readonly field: RawReceiverField; readonly scaling: ScalingCheck }
	| {
			readonly ok: false;
			readonly status: 'pending' | 'unavailable' | 'unsupported' | 'withheld';
			readonly reason: string;
			readonly message: string;
	  } {
	const read = readRawReceiverField(input);
	if (!read.ok) return read;
	const scaling = verifyRawReceiverFieldScaling(read.field);
	if (!scaling.ok)
		return {
			ok: false,
			status: 'withheld',
			reason: 'raw-field-scaling-mismatch',
			message: `Raw receiver field violates the factor-of-N invariant: ${scaling.issues[0] ?? 'unknown'}.`,
		};
	return { ok: true, field: read.field, scaling };
}

/** Build a deferred reconstructed field and verify both scaling invariants. */
export function reconstructReceiverFieldFromRaw(input: {
	readonly mesh: ReceiverMesh;
	readonly rawField: RawReceiverField;
	readonly gains: Readonly<Record<string, number>>;
	readonly sourceFilter?: readonly string[] | null;
	readonly method: ReconstructionMethod;
	readonly bandwidthPlan?: BandwidthPlan;
	readonly allowProvisional?: boolean;
	readonly certifiedMaxCollapsedFraction?: number;
	readonly certifiedMaxInheritedCountFraction?: number;
}): DeferredReconstructionResult & { readonly scaling?: ScalingCheck } {
	const rawScaling = verifyRawReceiverFieldScaling(input.rawField);
	if (!rawScaling.ok)
		return {
			ok: false,
			status: 'withheld',
			reason: 'raw-field-scaling-mismatch',
			message: `Raw receiver field violates the factor-of-N invariant: ${rawScaling.issues[0] ?? 'unknown'}.`,
		};
	const result = buildDeferredReconstructionField(input);
	if (!result.ok) return result;
	const scaling = verifyReconstructedFieldScaling(input.rawField, result.field);
	if (!scaling.ok)
		return {
			ok: false,
			status: 'withheld',
			reason: 'reconstructed-field-scaling-mismatch',
			message: `Reconstructed field violates the per-root mean invariant: ${scaling.issues[0] ?? 'unknown'}.`,
		};
	return { ok: true, field: result.field, scaling };
}
