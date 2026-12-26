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
import { sourceValueReader } from './packed-field';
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
	buildDeferredReconstructionFieldCooperative,
	readRawReceiverField,
	readRawReceiverFieldCooperative,
	type DeferredReconstructionResult,
	type NeumannOptions,
	type RawReceiverCellSource,
	type RawReceiverField,
	type RawReceiverFieldCell,
	type RawReceiverFieldSource,
	type ReconstructedReceiverField,
	type ReconstructionMethod,
	type SinkhornOptions,
} from './receiver-reconstruction';
import { drainSteps, runCooperativeSteps, type SliceClock } from '../optics/cooperative';
import {
	isRegisteredReceiverMesh,
	type ReceiverCell,
	type ReceiverMesh,
} from './receiver-coverage';
import type { BandwidthPlan } from './receiver-bandwidth';
import type { ResidentPhotonSourceResult } from './solve-help';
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

export type ReceiverHistoryInput = {
	readonly mesh: ReceiverMesh;
	readonly layout: BasisLayout;
	readonly sourceUnits: SourceUnits;
	readonly sourceBaseGains: Readonly<Record<string, number>>;
	readonly functional?: ScopedFunctional;
	readonly channelSignedness?: readonly boolean[];
	readonly spectralDualMap?: SpectralDualMapper;
	readonly unitConversion?: QualifiedUnitConversion;
	readonly expectedSpectrumKey?: string;
	readonly generation?: number;
};

export type ResolvedReceiverRootCell = {
	readonly cellId: string;
	readonly sourceId: string;
	readonly fluxBase: readonly number[];
	readonly absFluxBase: readonly number[];
	readonly rootScoreBase: readonly number[];
};

export type ResolvedReceiverRootHistory = {
	readonly rootId: string;
	readonly sourceId: string;
	readonly replicateId: string;
	readonly ordinal: number;
	readonly isAllMiss: boolean;
	readonly omittedMassBound: number;
	readonly events: readonly ReceiverHistoryEvent[];
	readonly cells: readonly ResolvedReceiverRootCell[];
};

export type ReceiverRootResolution =
	| { readonly ok: true; readonly history: ResolvedReceiverRootHistory }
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

/** Cells checked between two pauses. */
const SCALING_STEP_CELLS = 256;

/**
 * Verify the factor-of-N raw-field invariant at every cell/source/channel:
 * `fluxBase = roots · coveredArea · densityBase`, and `absFluxBase ≥ |fluxBase|`.
 */
export function verifyRawReceiverFieldScaling(
	field: RawReceiverField,
	options: { readonly relativeTolerance?: number; readonly absoluteTolerance?: number } = {},
): ScalingCheck {
	return drainSteps(verifyRawReceiverFieldScalingSteps(field, options));
}

/** The same check, paused between groups of cells. */
export function* verifyRawReceiverFieldScalingSteps(
	field: RawReceiverField,
	options: { readonly relativeTolerance?: number; readonly absoluteTolerance?: number } = {},
): Generator<void, ScalingCheck, void> {
	const relTol = options.relativeTolerance ?? 1e-9;
	const absTol = options.absoluteTolerance ?? 1e-12;
	const issues: string[] = [];
	let maxRelativeError = 0;
	let checkedCells = 0;
	let checkedChannels = 0;
	const dimension = field.dimension;
	if (!Number.isInteger(dimension) || dimension <= 0)
		issues.push(`invalid-dimension:${String(dimension)}`);
	const cellIds = Object.keys(field.cells);
	yield;
	for (const cellId of cellIds) {
		const cell = field.cells[cellId]!;
		checkedCells += 1;
		if (checkedCells % SCALING_STEP_CELLS === 0) yield;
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

export type ScalingCheckOptions = {
	readonly relativeTolerance?: number;
	readonly absoluteTolerance?: number;
	/** Light the receivers gathered on a cell of `field`; the raw field holds only photons. */
	readonly gatheredDensity?: (sourceId: string, row: number, channel: number) => number;
	/** Optional GPU-resident per-source photon results (verified directly without placeholder raw cells). */
	readonly resident?: ReadonlyMap<
		string,
		Pick<ResidentPhotonSourceResult, 'meanExtensive' | 'totalRoots' | 'replicateSums'>
	>;
	/** Covered area per leaf cell (required when `resident` is supplied). */
	readonly leafAreasM2?: ReadonlyMap<string, number>;
};

/**
 * Verify the reconstructed-field scaling invariant:
 * `totalFluxBase = Σ area · raw densityBase` (per-root mean, not scaled by N),
 * `Σ raw fluxBase = roots · totalFluxBase`, and
 * `totalFluxReconstructed = Σ area · valuesBase`.
 */
export function verifyReconstructedFieldScaling(
	rawField: RawReceiverField,
	field: ReconstructedReceiverField,
	options: ScalingCheckOptions = {},
): ScalingCheck {
	return drainSteps(verifyReconstructedFieldScalingSteps(rawField, field, options));
}

/** The same check, paused between groups of cells. */
export function* verifyReconstructedFieldScalingSteps(
	rawField: RawReceiverField,
	field: ReconstructedReceiverField,
	options: ScalingCheckOptions = {},
): Generator<void, ScalingCheck, void> {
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
		const resEntry = options.resident?.get(sourceId);
		const rawSource = rawField.sources[sourceId];
		if (!resEntry && !rawSource) {
			issues.push(`unknown-raw-source:${sourceId}`);
			continue;
		}
		const expectedRoots = resEntry ? resEntry.totalRoots : rawSource!.roots;
		if (source.roots !== expectedRoots) issues.push(`roots-mismatch:${sourceId}`);
		const rawMean = zeroVector(dimension);
		const rawCumulative = zeroVector(dimension);
		const reconstructedMean = zeroVector(dimension);
		const valueAt = sourceValueReader(field, sourceId);
		const repCount = resEntry ? resEntry.replicateSums.roots.length : 0;
		const cellCount = field.cellIds.length;
		const stride = cellCount * dimension;
		for (let row = 0; row < cellCount; row++) {
			const cellId = field.cellIds[row]!;
			const rawCell = resEntry ? null : rawField.cells[cellId];
			const area = resEntry
				? (options.leafAreasM2?.get(cellId) ?? rawField.cells[cellId]?.coveredAreaM2)
				: rawCell?.coveredAreaM2;
			if (area === undefined || (!resEntry && !rawCell)) {
				issues.push(`missing-cell:${cellId}`);
				continue;
			}
			checkedCells += 1;
			if (checkedCells % SCALING_STEP_CELLS === 0) yield;
			const rawEntry = resEntry ? null : rawCell!.perSource[sourceId];
			if ((!resEntry && !rawEntry) || valueAt(row, 0) === undefined) {
				issues.push(`missing-cell-source:${cellId}:${sourceId}`);
				continue;
			}
			for (let channel = 0; channel < dimension; channel++) {
				checkedChannels += 1;
				const gathered = area * (options.gatheredDensity?.(sourceId, row, channel) ?? 0);
				if (resEntry) {
					const meanExt = resEntry.meanExtensive[row * dimension + channel] ?? 0;
					let cumExt = 0;
					for (let r = 0; r < repCount; r++) {
						cumExt += resEntry.replicateSums.sums[r * stride + row * dimension + channel] ?? 0;
					}
					rawMean[channel] = rawMean[channel]! + meanExt + gathered;
					rawCumulative[channel] = rawCumulative[channel]! + cumExt + expectedRoots * gathered;
				} else {
					rawMean[channel] = rawMean[channel]! + area * rawEntry!.densityBase[channel]! + gathered;
					rawCumulative[channel] =
						rawCumulative[channel]! + rawEntry!.fluxBase[channel]! + expectedRoots * gathered;
				}
				reconstructedMean[channel] = reconstructedMean[channel]! + area * valueAt(row, channel)!;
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
			const expectedCumulative = expectedRoots * rawMean[channel]!;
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
	if (point) {
		const containing = candidates.filter(
			(candidate) =>
				candidate.chartKey === cell.chartKey &&
				polygonContainsPointHalfOpen(candidate.polygon, point),
		);
		return containing.length === 1 ? containing[0]! : null;
	}
	return candidates.length === 1 ? candidates[0]! : null;
}

type ResolutionEnvironment = {
	readonly mesh: ReceiverMesh;
	readonly layout: BasisLayout;
	readonly sourceUnits: SourceUnits;
	readonly sourceBaseGains: Readonly<Record<string, number>>;
	readonly functional: ScopedFunctional;
	readonly dimension: number;
	readonly channelUnits: readonly string[];
	readonly channelSignedness: readonly boolean[];
	readonly leaves: readonly ReceiverCell[];
	readonly cellsByMeasureLeaf: ReadonlyMap<string, readonly ReceiverCell[]>;
	readonly spectralDualMap?: SpectralDualMapper;
	readonly unitConversion?: QualifiedUnitConversion;
	readonly expectedSpectrumKey?: string;
};

type ResolutionFailure = {
	readonly ok: false;
	readonly reason: string;
	readonly message: string;
	readonly issues?: readonly ValidationIssue[];
};

function prepareResolutionEnvironment(
	input: ReceiverHistoryInput,
): { readonly ok: true; readonly env: ResolutionEnvironment } | ResolutionFailure {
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
			: functional.kind === 'basis-channels'
				? layout.channels.map((channel) => channel.signed === true)
				: new Array<boolean>(dimension).fill(false);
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
	return {
		ok: true,
		env: {
			mesh,
			layout,
			sourceUnits: input.sourceUnits,
			sourceBaseGains: input.sourceBaseGains,
			functional,
			dimension,
			channelUnits,
			channelSignedness,
			leaves,
			cellsByMeasureLeaf,
			...(input.spectralDualMap ? { spectralDualMap: input.spectralDualMap } : {}),
			...(input.unitConversion ? { unitConversion: input.unitConversion } : {}),
			...(input.expectedSpectrumKey ? { expectedSpectrumKey: input.expectedSpectrumKey } : {}),
		},
	};
}

type ResolvedRootCore =
	| {
			readonly ok: true;
			readonly rootId: string;
			readonly sourceId: string;
			readonly replicateId: string;
			readonly ordinal: number;
			readonly isAllMiss: boolean;
			readonly omittedMassBound: number;
			readonly events: readonly ReceiverHistoryEvent[];
			readonly cellEntries: ReadonlyMap<
				string,
				{ readonly flux: number[]; readonly abs: number[]; readonly rootScore: number[] }
			>;
	  }
	| ResolutionFailure;

function resolveRootCore(env: ResolutionEnvironment, root: ClosedRootRecord): ResolvedRootCore {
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
	const gain = env.sourceBaseGains[sourceId];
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
	const events: ReceiverHistoryEvent[] = [];
	const seenEventIds = new Set<string>();
	const cellEntries = new Map<string, { flux: number[]; abs: number[]; rootScore: number[] }>();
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
		const projected = projectDepositToBasis(deposit, env.layout, env.sourceUnits, {
			...(env.spectralDualMap ? { spectralDualMap: env.spectralDualMap } : {}),
			...(env.unitConversion ? { unitConversion: env.unitConversion } : {}),
			...(env.expectedSpectrumKey ? { expectedSpectrumKey: env.expectedSpectrumKey } : {}),
		});
		if (!projected.ok)
			return {
				ok: false,
				reason: 'deposit-projection-failed',
				message: `Deposit ${deposit.eventId} could not be projected to the basis.`,
				issues: projected.issues,
			};
		const functionalProjection = projectFunctionalVector(
			projected.value,
			env.layout,
			env.functional,
		);
		if (!functionalProjection.ok)
			return {
				ok: false,
				reason: 'functional-projection-failed',
				message: `Deposit ${deposit.eventId} could not be projected to the functional.`,
				issues: functionalProjection.issues,
			};
		const scoreBase = functionalProjection.value.values;
		if (scoreBase.length !== env.dimension || !scoreBase.every((value) => Number.isFinite(value)))
			return {
				ok: false,
				reason: 'nonfinite-deposit-score',
				message: `Deposit ${deposit.eventId} produced a non-finite score.`,
			};
		const candidates = env.cellsByMeasureLeaf.get(deposit.leafId);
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
		let entry = cellEntries.get(cell.cellId);
		if (!entry) {
			entry = {
				flux: zeroVector(env.dimension),
				abs: zeroVector(env.dimension),
				rootScore: zeroVector(env.dimension),
			};
			cellEntries.set(cell.cellId, entry);
		}
		for (let channel = 0; channel < env.dimension; channel++) {
			const value = scoreBase[channel]!;
			entry.flux[channel] = entry.flux[channel]! + value;
			entry.abs[channel] = entry.abs[channel]! + Math.abs(value);
			entry.rootScore[channel] = entry.rootScore[channel]! + value;
		}
	}
	return {
		ok: true,
		rootId,
		sourceId,
		replicateId,
		ordinal,
		isAllMiss: root.isAllMiss,
		omittedMassBound: root.omittedMassBound,
		events,
		cellEntries,
	};
}

/**
 * Resolve one Stage 2a closed root into sparse receiver events and touched-cell
 * flux/root-score entries without rebuilding the full-mesh raw field.
 */
export function resolveReceiverRootFragment(
	input: ReceiverHistoryInput & { readonly root: ClosedRootRecord },
): ReceiverRootResolution {
	const prepared = prepareResolutionEnvironment(input);
	if (!prepared.ok) return prepared;
	const core = resolveRootCore(prepared.env, input.root);
	if (!core.ok) return core;
	const cells = [...core.cellEntries.entries()]
		.sort(([a], [b]) => compareCodeUnits(a, b))
		.map(([cellId, entry]) =>
			freezeContract({
				cellId,
				sourceId: core.sourceId,
				fluxBase: [...entry.flux],
				absFluxBase: [...entry.abs],
				rootScoreBase: [...entry.rootScore],
			}),
		);
	return {
		ok: true,
		history: freezeContract({
			rootId: core.rootId,
			sourceId: core.sourceId,
			replicateId: core.replicateId,
			ordinal: core.ordinal,
			isAllMiss: core.isAllMiss,
			omittedMassBound: core.omittedMassBound,
			events: Object.freeze(core.events),
			cells: Object.freeze(cells),
		}),
	};
}

/**
 * Resolve Stage 2a closed root histories into a Stage 2b raw receiver field,
 * retained raw events and per-root cell scores. No D1/D2/I2 structure is copied.
 */
export function resolveReceiverHistoryFromClosedRoots(
	input: ReceiverHistoryInput & { readonly closedRoots: readonly ClosedRootRecord[] },
): ReceiverHistoryResolution {
	const prepared = prepareResolutionEnvironment(input);
	if (!prepared.ok) return prepared;
	const env = prepared.env;
	const { dimension } = env;
	const cellFlux = new Map<string, Map<string, number[]>>();
	const cellAbsFlux = new Map<string, Map<string, number[]>>();
	const rootScores = new Map<string, Map<string, Map<string, number[]>>>();
	const events: ReceiverHistoryEvent[] = [];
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
		const rootId = `${root.draw.sourceId}|${root.draw.replicateId}|${root.draw.ordinal}`;
		if (seenRootIds.has(rootId))
			return {
				ok: false,
				reason: 'duplicate-root',
				message: `Duplicate closed root ${rootId}.`,
			};
		seenRootIds.add(rootId);
		const core = resolveRootCore(env, root);
		if (!core.ok) return core;
		omittedMassBound += core.omittedMassBound;
		rootsBySource[core.sourceId] = (rootsBySource[core.sourceId] ?? 0) + 1;
		if (core.isAllMiss) missesBySource[core.sourceId] = (missesBySource[core.sourceId] ?? 0) + 1;
		events.push(...core.events);
		for (const [cellId, entry] of core.cellEntries) {
			const accum = ensureCellSource(cellId, core.sourceId);
			for (let channel = 0; channel < dimension; channel++) {
				accum.flux[channel] = accum.flux[channel]! + entry.flux[channel]!;
				accum.abs[channel] = accum.abs[channel]! + entry.abs[channel]!;
			}
			let cellRoots = rootScores.get(cellId);
			if (!cellRoots) {
				cellRoots = new Map();
				rootScores.set(cellId, cellRoots);
			}
			let sourceRoots = cellRoots.get(core.sourceId);
			if (!sourceRoots) {
				sourceRoots = new Map();
				cellRoots.set(core.sourceId, sourceRoots);
			}
			sourceRoots.set(core.rootId, [...entry.rootScore]);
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
	for (const cell of env.leaves) {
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
		basisKey: basisLayoutKey(env.layout),
		dimension,
		channelSignedness: env.channelSignedness,
		channelUnits: env.channelUnits,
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

/** WS5/C20 cooperative version of `resolveRawReceiverFieldFromReader`. */
export async function resolveRawReceiverFieldFromReaderCooperative(
	input: Parameters<typeof resolveRawReceiverFieldFromReader>[0],
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<
	| { readonly ok: true; readonly field: RawReceiverField; readonly scaling: ScalingCheck }
	| {
			readonly ok: false;
			readonly status: 'pending' | 'unavailable' | 'unsupported' | 'withheld' | 'cancelled';
			readonly reason: string;
			readonly message: string;
	  }
> {
	const read = await readRawReceiverFieldCooperative(input, clock, shouldStop);
	if (!read.ok) return read;
	const checked = await runCooperativeSteps(
		verifyRawReceiverFieldScalingSteps(read.field),
		clock,
		shouldStop,
	);
	if (!checked)
		return {
			ok: false,
			status: 'cancelled',
			reason: 'cancelled',
			message: 'Cooperative raw receiver field read cancelled.',
		};
	const scaling = checked.value;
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
	readonly neumann?: NeumannOptions;
	readonly sinkhorn?: SinkhornOptions;
	readonly diffusivityByCell?: Readonly<Record<string, number>>;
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

/**
 * WS5/C20 cooperative deferred reconstruction with both scaling invariants verified.
 */
export async function reconstructReceiverFieldFromRawCooperative(
	input: Parameters<typeof reconstructReceiverFieldFromRaw>[0],
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<DeferredReconstructionResult & { readonly scaling?: ScalingCheck }> {
	if (clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
		return {
			ok: false,
			status: 'withheld',
			reason: 'cancelled',
			message: 'Cooperative reconstruction cancelled.',
		};
	const rawScaling = verifyRawReceiverFieldScaling(input.rawField);
	if (!rawScaling.ok)
		return {
			ok: false,
			status: 'withheld',
			reason: 'raw-field-scaling-mismatch',
			message: `Raw receiver field violates the factor-of-N invariant: ${rawScaling.issues[0] ?? 'unknown'}.`,
		};
	const result = await buildDeferredReconstructionFieldCooperative(input, clock, shouldStop);
	if (!result.ok) return result;
	if (clock.shouldYield() && !(await clock.checkpoint(shouldStop)))
		return {
			ok: false,
			status: 'withheld',
			reason: 'cancelled',
			message: 'Cooperative reconstruction cancelled.',
		};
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
