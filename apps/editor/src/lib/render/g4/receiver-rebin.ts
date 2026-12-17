/**
 * G4 Stage 2b · conservative rebinning of complete receiver histories.
 *
 * Three explicit paths are provided, in decreasing information order:
 *  1. `rebinRawHistoryByEvents` — readdress complete raw root events with
 *     original root identities. Extensive scores, first moments, absolute-mass
 *     bounds and per-root scores are summed exactly; root correlations are
 *     preserved because covariance is computed from merged per-root scores.
 *  2. `rebinExactFineSufficientSums` — aggregate finer retained sufficient
 *     sums to coarser cells without loss of extensive flux or root scores.
 *  3. `rebinMassOnlyFallback` — overlap remap `F'_t = Σ_s (A_ts/A_s) F_s`
 *     for constant-parent support. Both area margins are checked. Collapsed
 *     mass/fraction, first moments, absolute-mass bounds and worst-case
 *     allocation intervals are recorded. New finer cells are never silently
 *     published from inherited history: unless a certified collapsed bound is
 *     supplied, the target is marked `replay-required`.
 */
import { compareCodeUnits, freezeContract } from './contract';
import {
	intersectPolygonsArea,
	polygonArea,
	polygonCentroid,
	polygonContainsPointHalfOpen,
	triangulatePolygon,
	type Point2,
	type Polygon2,
} from './chart-geometry';
import {
	iidMeanCovariance,
	outerProductUpperTriangle,
	type IidMeanCovarianceResult,
} from './moments';

export type RebinSourceTotals = {
	readonly sourceId: string;
	/** Total independent roots N_i for this source, including misses. */
	readonly roots: number;
};

export type RebinRootEvent = {
	readonly eventId: string;
	readonly rootId: string;
	readonly sourceId: string;
	readonly pointChart: Point2;
	/** Extensive conditional score (integrated flux) contributed by this event. */
	readonly scoreBase: readonly number[];
	readonly chartKey?: string;
};

export type RebinRootScore = {
	readonly rootId: string;
	readonly scoreBase: readonly number[];
};

export type RebinCellHistorySource = {
	/** Total source roots N_i; it must equal the declared source total. */
	readonly roots: number;
	/** Extensive flux F_s over all N_i roots for this cell. */
	readonly fluxBase: readonly number[];
	/** Absolute-mass bound Σ|score|; defaults to |fluxBase| when omitted. */
	readonly absFluxBase?: readonly number[];
	/** Optional consistency witness q_s = F_s / (N_i A_s). */
	readonly densityBase?: readonly number[];
	/**
	 * Equivalent inherited root count in [0, roots]. It can be fractional when an
	 * area-weighted merge combines old cells with different inherited fractions.
	 */
	readonly inheritedCount?: number;
	/** Extensive first moments Σ score · chart coordinate. */
	readonly firstMomentUBase?: readonly number[];
	readonly firstMomentVBase?: readonly number[];
	/** Absolute first-moment bounds for signed channels. */
	readonly firstMomentAbsUBase?: readonly number[];
	readonly firstMomentAbsVBase?: readonly number[];
	/** Retained per-root scores, when available. */
	readonly perRootScores?: readonly RebinRootScore[];
};

export type RebinCellRecord = {
	readonly cellId: string;
	readonly areaM2: number;
	readonly connectedComponentId: string;
	readonly polygon?: Polygon2;
	readonly centroidChart?: Point2;
	readonly chartKey?: string;
	readonly chartAreaScaleM2?: number;
	readonly perSource: Readonly<Record<string, RebinCellHistorySource>>;
};

export type RebinTargetCell = {
	readonly cellId: string;
	readonly areaM2: number;
	readonly connectedComponentId: string;
	readonly polygon?: Polygon2;
	readonly centroidChart?: Point2;
	readonly chartKey?: string;
	readonly chartAreaScaleM2?: number;
};

export type RebinFineSufficientSource = {
	readonly fluxBase: readonly number[];
	readonly absFluxBase?: readonly number[];
	readonly firstMomentUBase?: readonly number[];
	readonly firstMomentVBase?: readonly number[];
	readonly firstMomentAbsUBase?: readonly number[];
	readonly firstMomentAbsVBase?: readonly number[];
	readonly perRootScores?: readonly RebinRootScore[];
};

export type RebinFineSufficientCell = {
	readonly cellId: string;
	readonly areaM2: number;
	readonly connectedComponentId: string;
	readonly perSource: Readonly<Record<string, RebinFineSufficientSource>>;
};

export type RebinOverlapEntry = {
	readonly oldCellId: string;
	readonly targetCellId: string;
	readonly overlapAreaM2: number;
};

export type RebinDisposition =
	| 'exact'
	| 'conservative-aggregate'
	| 'certified-collapsed-bound'
	| 'replay-required';

type InternalRebinSourceResult = {
	roots: number;
	fluxBase: number[];
	densityBase: number[];
	absFluxBase: number[];
	firstMomentUBase: number[];
	firstMomentVBase: number[];
	firstMomentAbsUBase: number[];
	firstMomentAbsVBase: number[];
	collapsedFluxBase: number[];
	collapsedMassBase: number[];
	collapsedFractionByChannel: number[];
	collapsedFraction: number;
	worstCaseMassIntervalBase: { lower: number[]; upper: number[] };
	perRootScores: RebinRootScore[];
	rootScoresAvailable: boolean;
	rootCountWithEvents: number;
	inheritedCountFraction: number;
	inheritedCount: number;
	hasPartial: boolean;
	maxCollapsedFraction: number;
	isNewCell: boolean;
};

export type RebinCellSourceResult = {
	readonly roots: number;
	readonly fluxBase: readonly number[];
	readonly densityBase: readonly number[];
	readonly absFluxBase: readonly number[];
	readonly firstMomentUBase: readonly number[];
	readonly firstMomentVBase: readonly number[];
	readonly firstMomentAbsUBase: readonly number[];
	readonly firstMomentAbsVBase: readonly number[];
	readonly collapsedFluxBase: readonly number[];
	readonly collapsedMassBase: readonly number[];
	readonly collapsedFractionByChannel: readonly number[];
	readonly collapsedFraction: number;
	readonly worstCaseMassIntervalBase: {
		readonly lower: readonly number[];
		readonly upper: readonly number[];
	};
	readonly perRootScores: readonly RebinRootScore[];
	readonly rootScoresAvailable: boolean;
	readonly rootCountWithEvents: number;
	readonly inheritedCountFraction: number;
	readonly inheritedCount: number;
	readonly isNewCell: boolean;
	readonly disposition: RebinDisposition;
	readonly requiresReplay: boolean;
};

export type RebinCellResult = {
	readonly cellId: string;
	readonly areaM2: number;
	readonly connectedComponentId: string;
	readonly perSource: Readonly<Record<string, RebinCellSourceResult>>;
};

export type RebinResult = {
	readonly contract: 'g4-rebin-result/v1';
	readonly sourceIds: readonly string[];
	readonly dimension: number;
	readonly exact: boolean;
	readonly requiresReplay: boolean;
	readonly cells: Readonly<Record<string, RebinCellResult>>;
	readonly maxCollapsedFractionBySource: Readonly<Record<string, number>>;
	readonly replayRequiredCellIds: readonly string[];
};

export type RebinOutcome =
	| { readonly ok: true; readonly result: RebinResult }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly message: string;
	  };

const AREA_REL_TOL = 1e-9;
const AREA_ABS_TOL = 1e-11;

function areaTolerance(area: number): number {
	return Math.max(AREA_ABS_TOL, AREA_REL_TOL * Math.max(1, area));
}

function fail(reason: string, message: string): RebinOutcome {
	return { ok: false, reason, message };
}

function isVector(value: unknown): value is readonly number[] {
	return (
		Array.isArray(value) &&
		value.length > 0 &&
		value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
	);
}

function isPositiveFinite(value: number): boolean {
	return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function validateSources(
	sources: readonly RebinSourceTotals[],
): { readonly map: Map<string, RebinSourceTotals>; readonly sortedIds: string[] } | RebinOutcome {
	if (!Array.isArray(sources) || sources.length === 0)
		return fail('empty-sources', 'Rebinning requires at least one declared source.');
	const map = new Map<string, RebinSourceTotals>();
	for (const source of sources) {
		if (typeof source.sourceId !== 'string' || source.sourceId.length === 0)
			return fail('invalid-source', 'Source id must be nonempty.');
		if (map.has(source.sourceId))
			return fail('duplicate-source', `Duplicate source ${source.sourceId}.`);
		if (!Number.isInteger(source.roots) || source.roots <= 0)
			return fail(
				'zero-root-source',
				`Source ${source.sourceId} must have a positive integer root count; zero roots is pending, not zero density.`,
			);
		map.set(source.sourceId, source);
	}
	return { map, sortedIds: [...map.keys()].sort(compareCodeUnits) };
}

function inferDimension(candidates: readonly (readonly number[] | undefined)[]): {
	readonly dimension: number;
	readonly error?: RebinOutcome;
} {
	let dimension: number | null = null;
	for (const vector of candidates) {
		if (vector === undefined) continue;
		if (!isVector(vector))
			return {
				dimension: 0,
				error: fail('invalid-vector', 'Scores must be nonempty finite vectors.'),
			};
		if (dimension === null) dimension = vector.length;
		else if (dimension !== vector.length)
			return {
				dimension: 0,
				error: fail('dimension-mismatch', 'All score vectors must share one channel dimension.'),
			};
	}
	if (dimension === null) dimension = 1;
	return { dimension };
}

function validateSignedness(
	signedness: readonly boolean[] | undefined,
	dimension: number,
): readonly boolean[] {
	if (signedness === undefined) return new Array<boolean>(dimension).fill(false);
	return [...signedness];
}

function zeroVector(dimension: number): number[] {
	return new Array<number>(dimension).fill(0);
}

function vectorAbs(vector: readonly number[]): number[] {
	return vector.map((value) => Math.abs(value));
}

function sortedRootScores(map: ReadonlyMap<string, number[]>): RebinRootScore[] {
	return [...map.entries()]
		.sort((a, b) => compareCodeUnits(a[0], b[0]))
		.map(([rootId, values]) => freezeContract({ rootId, scoreBase: Object.freeze([...values]) }));
}

function validateTargets(
	targets: readonly RebinTargetCell[],
): { readonly map: Map<string, RebinTargetCell> } | RebinOutcome {
	if (!Array.isArray(targets) || targets.length === 0)
		return fail('empty-targets', 'Rebinning requires at least one target cell.');
	const map = new Map<string, RebinTargetCell>();
	for (const target of targets) {
		if (typeof target.cellId !== 'string' || target.cellId.length === 0)
			return fail('invalid-target', 'Target cell id must be nonempty.');
		if (map.has(target.cellId))
			return fail('duplicate-target', `Duplicate target cell ${target.cellId}.`);
		if (!isPositiveFinite(target.areaM2))
			return fail(
				'invalid-target-area',
				`Target cell ${target.cellId} needs positive finite area.`,
			);
		if (target.chartAreaScaleM2 !== undefined && !isPositiveFinite(target.chartAreaScaleM2))
			return fail(
				'invalid-chart-scale',
				`Target cell ${target.cellId} needs a positive chart area scale.`,
			);
		if (typeof target.connectedComponentId !== 'string' || target.connectedComponentId.length === 0)
			return fail(
				'invalid-component',
				`Target cell ${target.cellId} needs a connected component id.`,
			);
		if (target.centroidChart) {
			if (!Number.isFinite(target.centroidChart[0]) || !Number.isFinite(target.centroidChart[1]))
				return fail('invalid-centroid', `Target cell ${target.cellId} centroid must be finite.`);
		}
		map.set(target.cellId, target);
	}
	return { map };
}

function maxAbsCoordinate(polygon: Polygon2 | undefined, fallbackPoint: Point2): Point2 {
	if (!polygon || polygon.length === 0)
		return [Math.abs(fallbackPoint[0]), Math.abs(fallbackPoint[1])];
	let maxU = 0;
	let maxV = 0;
	for (const point of polygon) {
		maxU = Math.max(maxU, Math.abs(point[0]));
		maxV = Math.max(maxV, Math.abs(point[1]));
	}
	return [maxU, maxV];
}

function finalizeResult(input: {
	readonly sourceIds: readonly string[];
	readonly dimension: number;
	readonly targetCells: readonly RebinTargetCell[];
	readonly byTarget: ReadonlyMap<string, ReadonlyMap<string, InternalRebinSourceResult>>;
	readonly certifiedMaxCollapsedFraction?: Readonly<Record<string, number>>;
	readonly exact: boolean;
}): RebinOutcome {
	const cells: Record<string, RebinCellResult> = {};
	const maxCollapsedFractionBySource: Record<string, number> = {};
	for (const sourceId of input.sourceIds) maxCollapsedFractionBySource[sourceId] = 0;
	const replayRequiredCellIds: string[] = [];
	const sortedTargets = [...input.targetCells].sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	for (const target of sortedTargets) {
		const sourcesMap = input.byTarget.get(target.cellId)!;
		const perSource: Record<string, RebinCellSourceResult> = {};
		for (const sourceId of input.sourceIds) {
			const entry = sourcesMap.get(sourceId)!;
			const certifiedBound = input.certifiedMaxCollapsedFraction?.[sourceId];
			let disposition: RebinDisposition;
			let requiresReplay = false;
			if (input.exact || !entry.hasPartial) {
				disposition = input.exact ? 'exact' : 'conservative-aggregate';
			} else if (
				certifiedBound !== undefined &&
				Number.isFinite(certifiedBound) &&
				certifiedBound >= 0 &&
				entry.maxCollapsedFraction <= certifiedBound + 1e-12
			) {
				disposition = 'certified-collapsed-bound';
			} else {
				disposition = 'replay-required';
				requiresReplay = true;
			}
			if (requiresReplay && !replayRequiredCellIds.includes(target.cellId))
				replayRequiredCellIds.push(target.cellId);
			maxCollapsedFractionBySource[sourceId] = Math.max(
				maxCollapsedFractionBySource[sourceId]!,
				entry.maxCollapsedFraction,
			);
			perSource[sourceId] = freezeContract({
				roots: entry.roots,
				fluxBase: Object.freeze([...entry.fluxBase]),
				densityBase: Object.freeze([...entry.densityBase]),
				absFluxBase: Object.freeze([...entry.absFluxBase]),
				firstMomentUBase: Object.freeze([...entry.firstMomentUBase]),
				firstMomentVBase: Object.freeze([...entry.firstMomentVBase]),
				firstMomentAbsUBase: Object.freeze([...entry.firstMomentAbsUBase]),
				firstMomentAbsVBase: Object.freeze([...entry.firstMomentAbsVBase]),
				collapsedFluxBase: Object.freeze([...entry.collapsedFluxBase]),
				collapsedMassBase: Object.freeze([...entry.collapsedMassBase]),
				collapsedFractionByChannel: Object.freeze([...entry.collapsedFractionByChannel]),
				collapsedFraction: entry.maxCollapsedFraction,
				worstCaseMassIntervalBase: freezeContract({
					lower: Object.freeze([...entry.worstCaseMassIntervalBase.lower]),
					upper: Object.freeze([...entry.worstCaseMassIntervalBase.upper]),
				}),
				perRootScores: Object.freeze([...entry.perRootScores]),
				rootScoresAvailable: entry.rootScoresAvailable,
				rootCountWithEvents: entry.perRootScores.length,
				inheritedCountFraction: entry.inheritedCountFraction,
				inheritedCount: entry.inheritedCount,
				isNewCell: entry.isNewCell,
				disposition,
				requiresReplay,
			});
		}
		cells[target.cellId] = freezeContract({
			cellId: target.cellId,
			areaM2: target.areaM2,
			connectedComponentId: target.connectedComponentId,
			perSource: freezeContract(perSource),
		});
	}
	const requiresReplay = replayRequiredCellIds.length > 0;
	return {
		ok: true,
		result: freezeContract({
			contract: 'g4-rebin-result/v1' as const,
			sourceIds: Object.freeze([...input.sourceIds]),
			dimension: input.dimension,
			exact: input.exact,
			requiresReplay,
			cells,
			maxCollapsedFractionBySource: freezeContract(maxCollapsedFractionBySource),
			replayRequiredCellIds: Object.freeze(replayRequiredCellIds.sort(compareCodeUnits)),
		}),
	};
}

function baseTargetEntry(roots: number, dimension: number): InternalRebinSourceResult {
	return {
		roots,
		fluxBase: zeroVector(dimension),
		densityBase: zeroVector(dimension),
		absFluxBase: zeroVector(dimension),
		firstMomentUBase: zeroVector(dimension),
		firstMomentVBase: zeroVector(dimension),
		firstMomentAbsUBase: zeroVector(dimension),
		firstMomentAbsVBase: zeroVector(dimension),
		collapsedFluxBase: zeroVector(dimension),
		collapsedMassBase: zeroVector(dimension),
		collapsedFractionByChannel: zeroVector(dimension),
		collapsedFraction: 0,
		worstCaseMassIntervalBase: { lower: zeroVector(dimension), upper: zeroVector(dimension) },
		perRootScores: [],
		rootScoresAvailable: true,
		rootCountWithEvents: 0,
		inheritedCountFraction: 0,
		inheritedCount: 0,
		hasPartial: false,
		maxCollapsedFraction: 0,
		isNewCell: false,
	};
}

export function rebinRawHistoryByEvents(input: {
	readonly sources: readonly RebinSourceTotals[];
	readonly targets: readonly RebinTargetCell[];
	readonly events: readonly RebinRootEvent[];
	readonly dimension?: number;
	readonly channelSignedness?: readonly boolean[];
}): RebinOutcome {
	const sourceRes = validateSources(input.sources);
	if (!('map' in sourceRes)) return sourceRes;
	const sourceById = sourceRes.map;
	const targetRes = validateTargets(input.targets);
	if (!('map' in targetRes)) return targetRes;
	const targetById = targetRes.map;
	for (const target of targetById.values()) {
		if (!target.polygon || polygonArea(target.polygon) <= 0)
			return fail(
				'invalid-target-polygon',
				`Exact event rebin target ${target.cellId} requires a positive simple polygon.`,
			);
		try {
			triangulatePolygon(target.polygon);
		} catch {
			return fail(
				'invalid-target-polygon',
				`Exact event rebin target ${target.cellId} requires a positive simple polygon.`,
			);
		}
		const scale = target.chartAreaScaleM2 ?? 1;
		if (!isPositiveFinite(scale))
			return fail('invalid-chart-scale', `Target ${target.cellId} has invalid chart scale.`);
		const polygonWorldArea = polygonArea(target.polygon) * scale;
		if (Math.abs(polygonWorldArea - target.areaM2) > areaTolerance(target.areaM2))
			return fail(
				'target-area-polygon-mismatch',
				`Target ${target.cellId} declared area ${target.areaM2} disagrees with polygon world area ${polygonWorldArea}.`,
			);
	}
	const exactTargetsSorted = [...targetById.values()].sort((a, b) =>
		compareCodeUnits(a.cellId, b.cellId),
	);
	const boundsOf = (polygon: Polygon2) => {
		let uMin = Number.POSITIVE_INFINITY;
		let uMax = Number.NEGATIVE_INFINITY;
		let vMin = Number.POSITIVE_INFINITY;
		let vMax = Number.NEGATIVE_INFINITY;
		for (const point of polygon) {
			uMin = Math.min(uMin, point[0]);
			uMax = Math.max(uMax, point[0]);
			vMin = Math.min(vMin, point[1]);
			vMax = Math.max(vMax, point[1]);
		}
		return { uMin, uMax, vMin, vMax };
	};
	const exactBounds = exactTargetsSorted.map((target) => boundsOf(target.polygon!));
	for (let i = 0; i < exactTargetsSorted.length; i++) {
		const a = exactTargetsSorted[i]!;
		const boundsA = exactBounds[i]!;
		for (let j = i + 1; j < exactTargetsSorted.length; j++) {
			const b = exactTargetsSorted[j]!;
			if (a.connectedComponentId !== b.connectedComponentId) continue;
			if (a.chartKey !== b.chartKey) continue;
			const scaleA = a.chartAreaScaleM2 ?? 1;
			const scaleB = b.chartAreaScaleM2 ?? 1;
			if (Math.abs(scaleA - scaleB) > 1e-9 * Math.max(1, scaleA, scaleB))
				return fail(
					'chart-scale-mismatch',
					`Target cells ${a.cellId} and ${b.cellId} disagree on chart area scale.`,
				);
			const boundsB = exactBounds[j]!;
			if (
				Math.min(boundsA.uMax, boundsB.uMax) <= Math.max(boundsA.uMin, boundsB.uMin) ||
				Math.min(boundsA.vMax, boundsB.vMax) <= Math.max(boundsA.vMin, boundsB.vMin)
			)
				continue;
			const overlapWorld = intersectPolygonsArea(a.polygon!, b.polygon!) * scaleA;
			if (overlapWorld > areaTolerance(Math.min(a.areaM2, b.areaM2)))
				return fail(
					'ambiguous-target-cell',
					`Target cells ${a.cellId} and ${b.cellId} overlap by ${overlapWorld} m²; exact event targets must be disjoint.`,
				);
		}
	}
	const events = input.events;
	if (!Array.isArray(events)) return fail('invalid-events', 'Events must be an array.');
	const dimensionRes = inferDimension([
		...(input.dimension !== undefined
			? [new Array<number>(Math.max(0, input.dimension)).fill(0)]
			: []),
		...events.map((event) => event.scoreBase),
	]);
	if (dimensionRes.error) return dimensionRes.error;
	const dimension = input.dimension ?? dimensionRes.dimension;
	if (!Number.isInteger(dimension) || dimension <= 0)
		return fail('invalid-dimension', 'Dimension must be a positive integer.');
	for (const event of events) {
		if (!isVector(event.scoreBase) || event.scoreBase.length !== dimension)
			return fail('dimension-mismatch', `Event ${event.eventId} score dimension mismatch.`);
	}
	if (input.channelSignedness !== undefined) {
		if (
			input.channelSignedness.length !== dimension ||
			input.channelSignedness.some((value) => typeof value !== 'boolean')
		)
			return fail('invalid-signedness', 'channelSignedness must match the channel dimension.');
	}
	const seenEventKeys = new Set<string>();
	const targetMap = new Map<
		string,
		Map<
			string,
			{
				flux: number[];
				absFlux: number[];
				momentU: number[];
				momentV: number[];
				absMomentU: number[];
				absMomentV: number[];
				perRoot: Map<string, number[]>;
			}
		>
	>();
	for (const target of targetById.values()) {
		const sourceMap = new Map<
			string,
			{
				flux: number[];
				absFlux: number[];
				momentU: number[];
				momentV: number[];
				absMomentU: number[];
				absMomentV: number[];
				perRoot: Map<string, number[]>;
			}
		>();
		for (const sourceId of sourceRes.sortedIds) {
			sourceMap.set(sourceId, {
				flux: zeroVector(dimension),
				absFlux: zeroVector(dimension),
				momentU: zeroVector(dimension),
				momentV: zeroVector(dimension),
				absMomentU: zeroVector(dimension),
				absMomentV: zeroVector(dimension),
				perRoot: new Map<string, number[]>(),
			});
		}
		targetMap.set(target.cellId, sourceMap);
	}
	const targetsSorted = [...targetById.values()].sort((a, b) =>
		compareCodeUnits(a.cellId, b.cellId),
	);
	for (const event of events) {
		if (!sourceById.has(event.sourceId))
			return fail(
				'unknown-event-source',
				`Event ${event.eventId} names unknown source ${event.sourceId}.`,
			);
		if (typeof event.rootId !== 'string' || event.rootId.length === 0)
			return fail('invalid-root-id', `Event ${event.eventId} needs a nonempty root id.`);
		if (
			!Array.isArray(event.pointChart) ||
			!Number.isFinite(event.pointChart[0]) ||
			!Number.isFinite(event.pointChart[1])
		)
			return fail('invalid-event-point', `Event ${event.eventId} point must be finite.`);
		const eventKey = `${event.sourceId}\u0000${event.eventId}`;
		if (seenEventKeys.has(eventKey))
			return fail(
				'duplicate-event',
				`Duplicate event ${event.eventId} for source ${event.sourceId}.`,
			);
		seenEventKeys.add(eventKey);
		const candidates = targetsSorted.filter((target) => {
			if (target.chartKey !== undefined && event.chartKey !== undefined)
				return target.chartKey === event.chartKey;
			if (target.chartKey !== undefined && event.chartKey === undefined) return false;
			return true;
		});
		if (candidates.length === 0)
			return fail(
				'event-outside-target-coverage',
				`Event ${event.eventId} has no target cell in its chart.`,
			);
		const containing = candidates.filter((target) =>
			polygonContainsPointHalfOpen(target.polygon!, event.pointChart),
		);
		if (containing.length === 0)
			return fail(
				'event-outside-target-coverage',
				`Event ${event.eventId} lies outside the target receiver coverage; refusing to drop flux.`,
			);
		if (containing.length > 1)
			return fail(
				'ambiguous-target-cell',
				`Event ${event.eventId} lies in multiple overlapping target cells: ${containing
					.map((cell) => cell.cellId)
					.join(', ')}.`,
			);
		const target = containing[0]!;
		const accum = targetMap.get(target.cellId)!.get(event.sourceId)!;
		const rootAccum = accum.perRoot.get(event.rootId) ?? zeroVector(dimension);
		for (let channel = 0; channel < dimension; channel++) {
			const score = event.scoreBase[channel]!;
			accum.flux[channel] = accum.flux[channel]! + score;
			accum.absFlux[channel] = accum.absFlux[channel]! + Math.abs(score);
			accum.momentU[channel] = accum.momentU[channel]! + score * event.pointChart[0];
			accum.momentV[channel] = accum.momentV[channel]! + score * event.pointChart[1];
			accum.absMomentU[channel] =
				accum.absMomentU[channel]! + Math.abs(score * event.pointChart[0]);
			accum.absMomentV[channel] =
				accum.absMomentV[channel]! + Math.abs(score * event.pointChart[1]);
			rootAccum[channel] = rootAccum[channel]! + score;
		}
		accum.perRoot.set(event.rootId, rootAccum);
	}
	const byTarget = new Map<string, Map<string, InternalRebinSourceResult>>();
	for (const target of targetsSorted) {
		const sourceEntries = new Map<string, InternalRebinSourceResult>();
		for (const sourceId of sourceRes.sortedIds) {
			const source = sourceById.get(sourceId)!;
			const accum = targetMap.get(target.cellId)!.get(sourceId)!;
			const entry = baseTargetEntry(source.roots, dimension);
			entry.fluxBase = accum.flux;
			entry.absFluxBase = accum.absFlux;
			entry.densityBase = accum.flux.map((value) => value / (source.roots * target.areaM2));
			entry.firstMomentUBase = accum.momentU;
			entry.firstMomentVBase = accum.momentV;
			entry.firstMomentAbsUBase = accum.absMomentU;
			entry.firstMomentAbsVBase = accum.absMomentV;
			entry.worstCaseMassIntervalBase = {
				lower: [...accum.flux],
				upper: [...accum.flux],
			};
			entry.perRootScores = sortedRootScores(accum.perRoot);
			entry.rootScoresAvailable = true;
			entry.rootCountWithEvents = entry.perRootScores.length;
			entry.isNewCell = false;
			sourceEntries.set(sourceId, entry);
		}
		byTarget.set(target.cellId, sourceEntries);
	}
	return finalizeResult({
		sourceIds: sourceRes.sortedIds,
		dimension,
		targetCells: targetsSorted,
		byTarget,
		exact: true,
	});
}

export function rebinMassOnlyFallback(input: {
	readonly sources: readonly RebinSourceTotals[];
	readonly oldCells: readonly RebinCellRecord[];
	readonly targets: readonly RebinTargetCell[];
	readonly overlapAreas?: readonly RebinOverlapEntry[];
	readonly channelSignedness?: readonly boolean[];
	readonly certifiedMaxCollapsedFraction?: Readonly<Record<string, number>>;
}): RebinOutcome {
	const sourceRes = validateSources(input.sources);
	if (!('map' in sourceRes)) return sourceRes;
	const sourceById = sourceRes.map;
	const targetRes = validateTargets(input.targets);
	if (!('map' in targetRes)) return targetRes;
	const targetById = targetRes.map;
	if (!Array.isArray(input.oldCells) || input.oldCells.length === 0)
		return fail('empty-old-cells', 'Fallback rebin requires old source cells.');
	const oldById = new Map<string, RebinCellRecord>();
	const vectorCandidates: (readonly number[] | undefined)[] = [];
	for (const cell of input.oldCells) {
		if (typeof cell.cellId !== 'string' || cell.cellId.length === 0)
			return fail('invalid-old-cell', 'Old cell id must be nonempty.');
		if (oldById.has(cell.cellId))
			return fail('duplicate-old-cell', `Duplicate old cell ${cell.cellId}.`);
		if (!isPositiveFinite(cell.areaM2))
			return fail('invalid-old-area', `Old cell ${cell.cellId} needs positive finite area.`);
		if (typeof cell.connectedComponentId !== 'string' || cell.connectedComponentId.length === 0)
			return fail('invalid-component', `Old cell ${cell.cellId} needs a component id.`);
		if (cell.centroidChart) {
			if (!Number.isFinite(cell.centroidChart[0]) || !Number.isFinite(cell.centroidChart[1]))
				return fail('invalid-centroid', `Old cell ${cell.cellId} centroid must be finite.`);
		}
		for (const sourceId of sourceRes.sortedIds) {
			const entry = cell.perSource[sourceId];
			if (!entry)
				return fail(
					'missing-cell-source',
					`Old cell ${cell.cellId} is missing source ${sourceId}.`,
				);
			if (entry.roots !== sourceById.get(sourceId)!.roots)
				return fail(
					'source-roots-mismatch',
					`Old cell ${cell.cellId} roots disagree with source ${sourceId} total.`,
				);
			if (entry.inheritedCount !== undefined) {
				if (
					!Number.isFinite(entry.inheritedCount) ||
					entry.inheritedCount < 0 ||
					entry.inheritedCount > entry.roots
				)
					return fail(
						'invalid-inherited-count',
						`Old cell ${cell.cellId} inheritedCount must lie in [0, roots].`,
					);
			}
			vectorCandidates.push(entry.fluxBase, entry.absFluxBase);
			if (entry.densityBase) vectorCandidates.push(entry.densityBase);
			if (entry.firstMomentUBase) vectorCandidates.push(entry.firstMomentUBase);
			if (entry.firstMomentVBase) vectorCandidates.push(entry.firstMomentVBase);
			if (entry.firstMomentAbsUBase) vectorCandidates.push(entry.firstMomentAbsUBase);
			if (entry.firstMomentAbsVBase) vectorCandidates.push(entry.firstMomentAbsVBase);
		}
		oldById.set(cell.cellId, cell);
	}
	for (const target of targetById.values()) {
		if (typeof target.connectedComponentId !== 'string' || target.connectedComponentId.length === 0)
			return fail('invalid-component', `Target cell ${target.cellId} needs a component id.`);
	}
	const dimensionRes = inferDimension(vectorCandidates);
	if (dimensionRes.error) return dimensionRes.error;
	const dimension = input.channelSignedness?.length ?? dimensionRes.dimension;
	if (!Number.isInteger(dimension) || dimension <= 0)
		return fail('invalid-dimension', 'Dimension must be a positive integer.');
	if (input.channelSignedness !== undefined) {
		if (
			input.channelSignedness.length !== dimension ||
			input.channelSignedness.some((value) => typeof value !== 'boolean')
		)
			return fail('invalid-signedness', 'channelSignedness must match the channel dimension.');
	}
	const signedness = validateSignedness(input.channelSignedness, dimension);
	for (const cell of oldById.values()) {
		for (const sourceId of sourceRes.sortedIds) {
			const entry = cell.perSource[sourceId]!;
			const fields = [
				entry.fluxBase,
				entry.absFluxBase,
				entry.densityBase,
				entry.firstMomentUBase,
				entry.firstMomentVBase,
				entry.firstMomentAbsUBase,
				entry.firstMomentAbsVBase,
			];
			for (const field of fields) {
				if (field !== undefined && (!isVector(field) || field.length !== dimension))
					return fail(
						'dimension-mismatch',
						`Old cell ${cell.cellId} source ${sourceId} has a mismatched vector dimension.`,
					);
			}
			if (entry.densityBase !== undefined) {
				const denominator = entry.roots * cell.areaM2;
				for (let channel = 0; channel < dimension; channel++) {
					const expected = entry.fluxBase[channel]! / denominator;
					const actual = entry.densityBase[channel]!;
					const tolerance = Math.max(1e-12, 1e-9 * Math.max(Math.abs(expected), Math.abs(actual)));
					if (Math.abs(actual - expected) > tolerance)
						return fail(
							'density-flux-mismatch',
							`Old cell ${cell.cellId} source ${sourceId} densityBase disagrees with fluxBase/(roots*areaM2).`,
						);
				}
			}
		}
	}
	const overlaps: RebinOverlapEntry[] = [];
	if (input.overlapAreas) {
		const seenPairs = new Set<string>();
		for (const entry of input.overlapAreas) {
			if (!Number.isFinite(entry.overlapAreaM2) || entry.overlapAreaM2 < 0)
				return fail('invalid-overlap-area', 'Overlap areas must be finite and nonnegative.');
			const oldCell = oldById.get(entry.oldCellId);
			const target = targetById.get(entry.targetCellId);
			if (!oldCell || !target)
				return fail('unknown-overlap-cell', 'Overlap entry references an unknown cell.');
			const pairKey = `${entry.oldCellId}\u0000${entry.targetCellId}`;
			if (seenPairs.has(pairKey))
				return fail('duplicate-overlap-entry', 'Duplicate old/target overlap entry.');
			seenPairs.add(pairKey);
			if (oldCell.connectedComponentId !== target.connectedComponentId)
				return fail(
					'forbidden-component-transfer',
					`Overlap ${entry.oldCellId}→${entry.targetCellId} crosses connected components.`,
				);
			if (
				oldCell.chartKey !== undefined &&
				target.chartKey !== undefined &&
				oldCell.chartKey !== target.chartKey
			)
				return fail(
					'forbidden-chart-transfer',
					`Overlap ${entry.oldCellId}→${entry.targetCellId} crosses charts.`,
				);
			if (
				entry.overlapAreaM2 >
				Math.min(oldCell.areaM2, target.areaM2) +
					areaTolerance(Math.min(oldCell.areaM2, target.areaM2))
			)
				return fail(
					'overlap-exceeds-cell-area',
					'Overlap area exceeds a source or target cell area.',
				);
			if (entry.overlapAreaM2 > 0)
				overlaps.push({
					oldCellId: entry.oldCellId,
					targetCellId: entry.targetCellId,
					overlapAreaM2: entry.overlapAreaM2,
				});
		}
	} else {
		const oldsSorted = [...oldById.values()].sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
		for (const oldCell of oldsSorted) {
			if (!oldCell.polygon || polygonArea(oldCell.polygon) <= 0)
				return fail(
					'missing-old-polygon',
					`Geometric fallback rebin requires a polygon for old cell ${oldCell.cellId}.`,
				);
		}
		for (const target of targetById.values()) {
			if (!target.polygon || polygonArea(target.polygon) <= 0)
				return fail(
					'missing-target-polygon',
					`Geometric fallback rebin requires a polygon for target cell ${target.cellId}.`,
				);
		}
		for (const oldCell of oldsSorted) {
			for (const target of [...targetById.values()].sort((a, b) =>
				compareCodeUnits(a.cellId, b.cellId),
			)) {
				if (oldCell.connectedComponentId !== target.connectedComponentId) continue;
				if (
					oldCell.chartKey !== undefined &&
					target.chartKey !== undefined &&
					oldCell.chartKey !== target.chartKey
				)
					continue;
				const scaleOld = oldCell.chartAreaScaleM2 ?? target.chartAreaScaleM2 ?? 1;
				const scaleTarget = target.chartAreaScaleM2 ?? oldCell.chartAreaScaleM2 ?? 1;
				if (!isPositiveFinite(scaleOld) || !isPositiveFinite(scaleTarget))
					return fail('invalid-chart-scale', 'Chart area scales must be positive and finite.');
				if (Math.abs(scaleOld - scaleTarget) > 1e-9 * Math.max(1, scaleOld, scaleTarget))
					return fail(
						'chart-scale-mismatch',
						`Overlapping cells ${oldCell.cellId}/${target.cellId} disagree on chart area scale.`,
					);
				if (
					Math.abs(polygonArea(oldCell.polygon!) * scaleOld - oldCell.areaM2) >
						areaTolerance(oldCell.areaM2) ||
					Math.abs(polygonArea(target.polygon!) * scaleOld - target.areaM2) >
						areaTolerance(target.areaM2)
				)
					return fail(
						'coverage-masked-cell-requires-explicit-overlap',
						'Geometric fallback rebin requires cell areas equal to their chart polygon areas; supply explicit overlapAreas for masked coverage.',
					);
				const chartOverlap = intersectPolygonsArea(oldCell.polygon!, target.polygon!);
				const worldOverlap = chartOverlap * scaleOld;
				if (worldOverlap > areaTolerance(Math.min(oldCell.areaM2, target.areaM2))) {
					if (
						worldOverlap >
						Math.min(oldCell.areaM2, target.areaM2) +
							areaTolerance(Math.min(oldCell.areaM2, target.areaM2))
					)
						return fail('overlap-exceeds-cell-area', 'Geometric overlap exceeds a cell area.');
					overlaps.push({
						oldCellId: oldCell.cellId,
						targetCellId: target.cellId,
						overlapAreaM2: worldOverlap,
					});
				}
			}
		}
	}
	overlaps.sort(
		(a, b) =>
			compareCodeUnits(a.targetCellId, b.targetCellId) ||
			compareCodeUnits(a.oldCellId, b.oldCellId),
	);
	const targetSums = new Map<string, number>();
	const oldSums = new Map<string, number>();
	for (const overlap of overlaps) {
		targetSums.set(
			overlap.targetCellId,
			(targetSums.get(overlap.targetCellId) ?? 0) + overlap.overlapAreaM2,
		);
		oldSums.set(overlap.oldCellId, (oldSums.get(overlap.oldCellId) ?? 0) + overlap.overlapAreaM2);
	}
	for (const target of targetById.values()) {
		const sum = targetSums.get(target.cellId) ?? 0;
		const error = Math.abs(sum - target.areaM2);
		if (error > areaTolerance(target.areaM2))
			return fail(
				'target-area-margin',
				`Target ${target.cellId} overlap sum ${sum} differs from covered area ${target.areaM2} by ${error}.`,
			);
	}
	for (const oldCell of oldById.values()) {
		const sum = oldSums.get(oldCell.cellId) ?? 0;
		const error = Math.abs(sum - oldCell.areaM2);
		if (error > areaTolerance(oldCell.areaM2))
			return fail(
				'source-area-margin',
				`Old cell ${oldCell.cellId} overlap sum ${sum} differs from covered area ${oldCell.areaM2} by ${error}.`,
			);
	}
	const overlapsByTarget = new Map<string, RebinOverlapEntry[]>();
	for (const overlap of overlaps) {
		const list = overlapsByTarget.get(overlap.targetCellId) ?? [];
		list.push(overlap);
		overlapsByTarget.set(overlap.targetCellId, list);
	}
	const sortedTargets = [...targetById.values()].sort((a, b) =>
		compareCodeUnits(a.cellId, b.cellId),
	);
	const byTarget = new Map<string, Map<string, InternalRebinSourceResult>>();
	const oldIds = new Set(oldById.keys());
	for (const target of sortedTargets) {
		const sourceEntries = new Map<string, InternalRebinSourceResult>();
		const targetOverlaps = overlapsByTarget.get(target.cellId) ?? [];
		for (const sourceId of sourceRes.sortedIds) {
			const source = sourceById.get(sourceId)!;
			const entry = baseTargetEntry(source.roots, dimension);
			entry.isNewCell = !oldIds.has(target.cellId);
			const totalAbsAssigned = zeroVector(dimension);
			const perRootMap = new Map<string, number[]>();
			let rootScoresAvailable = true;
			let hasPartial = false;
			let inheritedFraction = 0;
			for (const overlap of targetOverlaps) {
				const oldCell = oldById.get(overlap.oldCellId)!;
				const oldSource = oldCell.perSource[sourceId]!;
				const share = overlap.overlapAreaM2 / oldCell.areaM2;
				const partial = overlap.overlapAreaM2 < oldCell.areaM2 - areaTolerance(oldCell.areaM2);
				if (partial) hasPartial = true;
				const centroid =
					oldCell.centroidChart ?? (oldCell.polygon ? polygonCentroid(oldCell.polygon) : null);
				if (!centroid && (!oldSource.firstMomentUBase || !oldSource.firstMomentVBase))
					return fail(
						'missing-old-centroid',
						`Old cell ${oldCell.cellId} needs a centroid, polygon, or first moments.`,
					);
				const centroidPt = centroid ?? ([0, 0] as const);
				const [maxU, maxV] = maxAbsCoordinate(oldCell.polygon, centroidPt);
				const oldFlux = oldSource.fluxBase;
				const absBound =
					oldSource.absFluxBase && oldSource.absFluxBase.length === dimension
						? oldSource.absFluxBase
						: vectorAbs(oldFlux);
				for (let channel = 0; channel < dimension; channel++) {
					const contribution = share * oldFlux[channel]!;
					entry.fluxBase[channel] = entry.fluxBase[channel]! + contribution;
					entry.absFluxBase[channel] = entry.absFluxBase[channel]! + share * absBound[channel]!;
					totalAbsAssigned[channel] = totalAbsAssigned[channel]! + share * absBound[channel]!;
					if (partial) {
						entry.collapsedFluxBase[channel] = entry.collapsedFluxBase[channel]! + contribution;
						entry.collapsedMassBase[channel] =
							entry.collapsedMassBase[channel]! + share * absBound[channel]!;
					}
					const momentU =
						oldSource.firstMomentUBase?.[channel] ?? oldFlux[channel]! * centroidPt[0];
					const momentV =
						oldSource.firstMomentVBase?.[channel] ?? oldFlux[channel]! * centroidPt[1];
					entry.firstMomentUBase[channel] = entry.firstMomentUBase[channel]! + share * momentU;
					entry.firstMomentVBase[channel] = entry.firstMomentVBase[channel]! + share * momentV;
					const absMomentU = oldSource.firstMomentAbsUBase?.[channel] ?? absBound[channel]! * maxU;
					const absMomentV = oldSource.firstMomentAbsVBase?.[channel] ?? absBound[channel]! * maxV;
					entry.firstMomentAbsUBase[channel] =
						entry.firstMomentAbsUBase[channel]! + (partial ? absMomentU : share * absMomentU);
					entry.firstMomentAbsVBase[channel] =
						entry.firstMomentAbsVBase[channel]! + (partial ? absMomentV : share * absMomentV);
					if (partial) {
						if (signedness[channel]) {
							entry.worstCaseMassIntervalBase.lower[channel] =
								entry.worstCaseMassIntervalBase.lower[channel]! - absBound[channel]!;
							entry.worstCaseMassIntervalBase.upper[channel] =
								entry.worstCaseMassIntervalBase.upper[channel]! + absBound[channel]!;
						} else {
							entry.worstCaseMassIntervalBase.lower[channel] =
								entry.worstCaseMassIntervalBase.lower[channel]! + Math.min(0, oldFlux[channel]!);
							entry.worstCaseMassIntervalBase.upper[channel] =
								entry.worstCaseMassIntervalBase.upper[channel]! + Math.max(0, oldFlux[channel]!);
						}
					} else {
						entry.worstCaseMassIntervalBase.lower[channel] =
							entry.worstCaseMassIntervalBase.lower[channel]! + contribution;
						entry.worstCaseMassIntervalBase.upper[channel] =
							entry.worstCaseMassIntervalBase.upper[channel]! + contribution;
					}
				}
				if (oldSource.perRootScores) {
					for (const rootScore of oldSource.perRootScores) {
						if (
							typeof rootScore.rootId !== 'string' ||
							rootScore.rootId.length === 0 ||
							!isVector(rootScore.scoreBase) ||
							rootScore.scoreBase.length !== dimension
						)
							return fail(
								'invalid-root-score',
								'Per-root scores must be finite vectors with nonempty root ids.',
							);
						const current = perRootMap.get(rootScore.rootId) ?? zeroVector(dimension);
						for (let channel = 0; channel < dimension; channel++) {
							current[channel] = current[channel]! + share * rootScore.scoreBase[channel]!;
						}
						perRootMap.set(rootScore.rootId, current);
					}
				} else rootScoresAvailable = false;
				inheritedFraction +=
					(overlap.overlapAreaM2 / target.areaM2) *
					((oldSource.inheritedCount ?? 0) / source.roots);
			}
			entry.densityBase = entry.fluxBase.map((value) => value / (source.roots * target.areaM2));
			entry.collapsedFractionByChannel = entry.collapsedMassBase.map((mass, channel) => {
				const total = totalAbsAssigned[channel]!;
				return total > 0 ? Math.min(1, mass / total) : 0;
			});
			entry.maxCollapsedFraction = entry.collapsedFractionByChannel.reduce(
				(max, value) => Math.max(max, value),
				0,
			);
			entry.collapsedFraction = entry.maxCollapsedFraction;
			entry.perRootScores = sortedRootScores(perRootMap);
			// Area-scaled parent root scores are not exact child per-root scores;
			// never advertise exact root covariance support on a partial transfer.
			entry.rootScoresAvailable = rootScoresAvailable && !hasPartial;
			entry.rootCountWithEvents = entry.perRootScores.length;
			entry.inheritedCountFraction = inheritedFraction;
			entry.inheritedCount = inheritedFraction * source.roots;
			entry.hasPartial = hasPartial;
			sourceEntries.set(sourceId, entry);
		}
		byTarget.set(target.cellId, sourceEntries);
	}
	return finalizeResult({
		sourceIds: sourceRes.sortedIds,
		dimension,
		targetCells: sortedTargets,
		byTarget,
		certifiedMaxCollapsedFraction: input.certifiedMaxCollapsedFraction,
		exact: false,
	});
}

export function rebinExactFineSufficientSums(input: {
	readonly sources: readonly RebinSourceTotals[];
	readonly targets: readonly RebinTargetCell[];
	readonly fineCells: readonly RebinFineSufficientCell[];
	readonly targetOfFineCell: Readonly<Record<string, string>>;
	readonly channelSignedness?: readonly boolean[];
}): RebinOutcome {
	const sourceRes = validateSources(input.sources);
	if (!('map' in sourceRes)) return sourceRes;
	const sourceById = sourceRes.map;
	const targetRes = validateTargets(input.targets);
	if (!('map' in targetRes)) return targetRes;
	const targetById = targetRes.map;
	if (!Array.isArray(input.fineCells) || input.fineCells.length === 0)
		return fail('empty-fine-cells', 'Exact fine sufficient sums require fine cells.');
	const fineById = new Map<string, RebinFineSufficientCell>();
	const vectorCandidates: (readonly number[] | undefined)[] = [];
	for (const cell of input.fineCells) {
		if (typeof cell.cellId !== 'string' || cell.cellId.length === 0)
			return fail('invalid-fine-cell', 'Fine cell id must be nonempty.');
		if (fineById.has(cell.cellId))
			return fail('duplicate-fine-cell', `Duplicate fine cell ${cell.cellId}.`);
		if (!isPositiveFinite(cell.areaM2))
			return fail('invalid-fine-area', `Fine cell ${cell.cellId} needs positive finite area.`);
		for (const sourceId of sourceRes.sortedIds) {
			const entry = cell.perSource[sourceId];
			if (!entry)
				return fail(
					'missing-cell-source',
					`Fine cell ${cell.cellId} is missing source ${sourceId}.`,
				);
			if (!entry.firstMomentUBase || !entry.firstMomentVBase)
				return fail(
					'missing-fine-first-moment',
					`Fine cell ${cell.cellId} source ${sourceId} needs firstMomentUBase and firstMomentVBase.`,
				);
			vectorCandidates.push(
				entry.fluxBase,
				entry.absFluxBase,
				entry.firstMomentUBase,
				entry.firstMomentVBase,
				entry.firstMomentAbsUBase,
				entry.firstMomentAbsVBase,
			);
		}
		fineById.set(cell.cellId, cell);
	}
	const dimensionRes = inferDimension(vectorCandidates);
	if (dimensionRes.error) return dimensionRes.error;
	const dimension = input.channelSignedness?.length ?? dimensionRes.dimension;
	if (!Number.isInteger(dimension) || dimension <= 0)
		return fail('invalid-dimension', 'Dimension must be a positive integer.');
	if (input.channelSignedness !== undefined) {
		if (
			input.channelSignedness.length !== dimension ||
			input.channelSignedness.some((value) => typeof value !== 'boolean')
		)
			return fail('invalid-signedness', 'channelSignedness must match the channel dimension.');
	}
	const mapping = input.targetOfFineCell;
	const fineByTarget = new Map<string, string[]>();
	for (const cell of fineById.values()) {
		const targetId = mapping[cell.cellId];
		if (typeof targetId !== 'string' || !targetById.has(targetId))
			return fail(
				'unknown-fine-target',
				`Fine cell ${cell.cellId} maps to unknown target ${String(targetId)}.`,
			);
		const target = targetById.get(targetId)!;
		if (cell.connectedComponentId !== target.connectedComponentId)
			return fail(
				'forbidden-component-transfer',
				`Fine cell ${cell.cellId} maps across connected components.`,
			);
		for (const sourceId of sourceRes.sortedIds) {
			const entry = cell.perSource[sourceId]!;
			const fields = [
				entry.fluxBase,
				entry.absFluxBase,
				entry.firstMomentUBase,
				entry.firstMomentVBase,
				entry.firstMomentAbsUBase,
				entry.firstMomentAbsVBase,
			];
			for (const field of fields) {
				if (field !== undefined && (!isVector(field) || field.length !== dimension))
					return fail(
						'dimension-mismatch',
						`Fine cell ${cell.cellId} source ${sourceId} has a mismatched vector dimension.`,
					);
			}
		}
		const list = fineByTarget.get(targetId) ?? [];
		list.push(cell.cellId);
		fineByTarget.set(targetId, list);
	}
	const targetAreas = new Map<string, number>();
	for (const cell of fineById.values()) {
		const targetId = mapping[cell.cellId]!;
		targetAreas.set(targetId, (targetAreas.get(targetId) ?? 0) + cell.areaM2);
	}
	for (const target of targetById.values()) {
		const area = targetAreas.get(target.cellId) ?? 0;
		if (Math.abs(area - target.areaM2) > areaTolerance(target.areaM2))
			return fail(
				'target-area-margin',
				`Fine cells mapped to ${target.cellId} sum to ${area}, differing from target area ${target.areaM2}.`,
			);
	}
	const sortedTargets = [...targetById.values()].sort((a, b) =>
		compareCodeUnits(a.cellId, b.cellId),
	);
	const byTarget = new Map<string, Map<string, InternalRebinSourceResult>>();
	for (const target of sortedTargets) {
		const fineIds = (fineByTarget.get(target.cellId) ?? []).sort(compareCodeUnits);
		const sourceEntries = new Map<string, InternalRebinSourceResult>();
		for (const sourceId of sourceRes.sortedIds) {
			const source = sourceById.get(sourceId)!;
			const entry = baseTargetEntry(source.roots, dimension);
			const perRootMap = new Map<string, number[]>();
			let rootScoresAvailable = true;
			const [maxU, maxV] = maxAbsCoordinate(target.polygon, target.centroidChart ?? [0, 0]);
			for (const fineId of fineIds) {
				const fine = fineById.get(fineId)!;
				const fineSource = fine.perSource[sourceId]!;
				for (let channel = 0; channel < dimension; channel++) {
					const flux = fineSource.fluxBase[channel]!;
					entry.fluxBase[channel] = entry.fluxBase[channel]! + flux;
					entry.absFluxBase[channel] =
						entry.absFluxBase[channel]! + (fineSource.absFluxBase?.[channel] ?? Math.abs(flux));
					entry.firstMomentUBase[channel] =
						entry.firstMomentUBase[channel]! + fineSource.firstMomentUBase![channel]!;
					entry.firstMomentVBase[channel] =
						entry.firstMomentVBase[channel]! + fineSource.firstMomentVBase![channel]!;
					entry.firstMomentAbsUBase[channel] =
						entry.firstMomentAbsUBase[channel]! +
						(fineSource.firstMomentAbsUBase?.[channel] ?? Math.abs(flux) * maxU);
					entry.firstMomentAbsVBase[channel] =
						entry.firstMomentAbsVBase[channel]! +
						(fineSource.firstMomentAbsVBase?.[channel] ?? Math.abs(flux) * maxV);
				}
				if (fineSource.perRootScores) {
					for (const rootScore of fineSource.perRootScores) {
						if (
							typeof rootScore.rootId !== 'string' ||
							rootScore.rootId.length === 0 ||
							!isVector(rootScore.scoreBase) ||
							rootScore.scoreBase.length !== dimension
						)
							return fail(
								'invalid-root-score',
								'Per-root scores must be finite vectors with nonempty root ids.',
							);
						const current = perRootMap.get(rootScore.rootId) ?? zeroVector(dimension);
						for (let channel = 0; channel < dimension; channel++)
							current[channel] = current[channel]! + rootScore.scoreBase[channel]!;
						perRootMap.set(rootScore.rootId, current);
					}
				} else rootScoresAvailable = false;
			}
			entry.densityBase = entry.fluxBase.map((value) => value / (source.roots * target.areaM2));
			entry.perRootScores = sortedRootScores(perRootMap);
			entry.rootScoresAvailable = rootScoresAvailable;
			entry.rootCountWithEvents = entry.perRootScores.length;
			entry.worstCaseMassIntervalBase = {
				lower: [...entry.fluxBase],
				upper: [...entry.fluxBase],
			};
			entry.hasPartial = false;
			sourceEntries.set(sourceId, entry);
		}
		byTarget.set(target.cellId, sourceEntries);
	}
	return finalizeResult({
		sourceIds: sourceRes.sortedIds,
		dimension,
		targetCells: sortedTargets,
		byTarget,
		exact: true,
	});
}

export function mergeRebinRootScores(
	histories: readonly (readonly RebinRootScore[])[],
): readonly RebinRootScore[] {
	const map = new Map<string, number[]>();
	let dimension = 0;
	for (const history of histories) {
		for (const entry of history) {
			if (
				!isVector(entry.scoreBase) ||
				typeof entry.rootId !== 'string' ||
				entry.rootId.length === 0
			)
				throw new Error('Per-root scores must be finite vectors with nonempty root ids.');
			if (dimension === 0) dimension = entry.scoreBase.length;
			else if (dimension !== entry.scoreBase.length)
				throw new Error('Per-root score dimension mismatch.');
			const current = map.get(entry.rootId) ?? zeroVector(dimension);
			for (let channel = 0; channel < dimension; channel++)
				current[channel] = current[channel]! + entry.scoreBase[channel]!;
			map.set(entry.rootId, current);
		}
	}
	return Object.freeze(sortedRootScores(map));
}

export function evaluateRebinRootCovariance(
	totalRoots: number,
	perRootScores: readonly RebinRootScore[],
	dimension: number,
): IidMeanCovarianceResult {
	if (!Number.isInteger(totalRoots) || totalRoots < 0)
		return {
			ok: false,
			reason: 'invalid-inputs',
			message: 'Total root count must be a nonnegative safe integer.',
		};
	if (!Number.isInteger(dimension) || dimension <= 0)
		return {
			ok: false,
			reason: 'invalid-inputs',
			message: 'Dimension must be a positive safe integer.',
		};
	const grouped = new Map<string, number[]>();
	for (const entry of perRootScores) {
		if (
			typeof entry.rootId !== 'string' ||
			entry.rootId.length === 0 ||
			!isVector(entry.scoreBase) ||
			entry.scoreBase.length !== dimension
		)
			return {
				ok: false,
				reason: 'invalid-inputs',
				message: 'Per-root scores must be finite vectors matching the dimension.',
			};
		const current = grouped.get(entry.rootId) ?? zeroVector(dimension);
		for (let channel = 0; channel < dimension; channel++)
			current[channel] = current[channel]! + entry.scoreBase[channel]!;
		grouped.set(entry.rootId, current);
	}
	if (grouped.size > totalRoots)
		return {
			ok: false,
			reason: 'invalid-inputs',
			message: 'Distinct root ids exceed the declared total root count.',
		};
	const sumX = zeroVector(dimension);
	const sumXX = zeroVector((dimension * (dimension + 1)) / 2);
	for (const values of grouped.values()) {
		for (let channel = 0; channel < dimension; channel++)
			sumX[channel] = sumX[channel]! + values[channel]!;
		const outer = outerProductUpperTriangle(values);
		for (let slot = 0; slot < outer.length; slot++) sumXX[slot] = sumXX[slot]! + outer[slot]!;
	}
	return iidMeanCovariance(sumX, sumXX, totalRoots);
}
