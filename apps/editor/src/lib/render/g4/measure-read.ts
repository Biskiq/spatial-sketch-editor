/**
 * G4 · Authority 4 scoped raw reads, domain integrals, sampling-law-aware
 * uncertainty and derived count/replay views.
 */
import {
	compareCodeUnits,
	encodeCanonicalTuple,
	freezeContract,
	sealContract,
	issue,
	type ValidationResult,
} from './contract';
import { getRegisteredDomainSnapshot, type AcceptedDomain, type ResolvedSupport } from './domain';
import type { MeanCovarianceResult } from './moments';
import type { OwnershipLedger, ReleaseResult } from './ownership';
import type {
	CommittedIntervalSummary,
	SamplingPlanSpec,
	SerializedReplayMetadata,
} from './sampling-plan';
import { basisLayoutKey, resolveGain, type BasisLayout } from './units';
import {
	projectFunctionalVector,
	validateSourceFilterAndGains,
	type CommittedCountsSnapshot,
	type DomainIntegralRequest,
	type OrderedBlockSummary,
	type OrderedPrefixSummary,
	type RawMeasureReader,
	type RawReadRequest,
	type ReplicateState,
	type ScopedDomainIntegralResult,
	type ScopedRawReadResult,
	type SequenceProvenanceCount,
	type SourceContributionSummary,
	type SourceReplicateCount,
	type StoreSnapshotData,
} from './measure-types';
import { evaluateDesignCovariance, findMissingDesignReplicates } from './measure-uncertainty';
import {
	buildOrderedPrefixSummary,
	iterateReplicateOrderedBlocks,
	orderedReservationKey,
} from './ordered-prefix';

type ReaderContext = {
	readonly data: StoreSnapshotData;
	readonly domain: AcceptedDomain;
	readonly ownership: OwnershipLedger;
	readonly layout: BasisLayout;
	readonly layoutKey: string;
	readonly planSpecsBySource: ReadonlyMap<string, SamplingPlanSpec>;
	readonly allSourceIds: readonly string[];
	readonly checkLiveCurrency: boolean;
	readonly residentHoldingId: string | null;
	readonly isReleased: () => boolean;
	readonly release: () => ReleaseResult;
	readonly orderedPrefix: boolean;
};

type CommittedCountsCache = {
	generation: number;
	snapshot: CommittedCountsSnapshot | null;
};

function collectSourceReplicates(data: StoreSnapshotData, sourceId: string): ReplicateState[] {
	const out: ReplicateState[] = [];
	for (const rep of data.replicates.values()) if (rep.sourceId === sourceId) out.push(rep);
	return out;
}

export function buildCommittedCounts(data: StoreSnapshotData): CommittedCountsSnapshot {
	const bySourceReplicate: SourceReplicateCount[] = [];
	const bySourceMap = new Map<string, { roots: number; misses: number }>();
	const bySequenceProvenance: SequenceProvenanceCount[] = [];
	const committedIntervals: CommittedIntervalSummary[] = [];
	const reps = [...data.replicates.values()].sort((a, b) =>
		compareCodeUnits(
			encodeCanonicalTuple([a.sourceId, a.replicateId]),
			encodeCanonicalTuple([b.sourceId, b.replicateId]),
		),
	);
	for (const rep of reps) {
		bySourceReplicate.push({
			sourceId: rep.sourceId,
			replicateId: rep.replicateId,
			roots: rep.roots,
			misses: rep.misses,
		});
		const src = bySourceMap.get(rep.sourceId) ?? { roots: 0, misses: 0 };
		src.roots += rep.roots;
		src.misses += rep.misses;
		bySourceMap.set(rep.sourceId, src);
		for (const [sequenceId, sc] of [...rep.bySequence.entries()].sort((a, b) =>
			compareCodeUnits(a[0], b[0]),
		)) {
			bySequenceProvenance.push({
				sourceId: rep.sourceId,
				replicateId: rep.replicateId,
				sequenceId,
				roots: sc.roots,
				misses: sc.misses,
			});
		}
		for (const iv of [...rep.intervals].sort((a, b) => a.firstOrdinal - b.firstOrdinal)) {
			committedIntervals.push({
				sourceId: rep.sourceId,
				replicateId: rep.replicateId,
				sequenceId: iv.sequenceId,
				firstOrdinal: iv.firstOrdinal,
				count: iv.count,
			});
		}
	}
	const bySource = [...bySourceMap.entries()]
		.sort((a, b) => compareCodeUnits(a[0], b[0]))
		.map(([sourceId, c]) => ({ sourceId, roots: c.roots, misses: c.misses }));
	return freezeContract({
		generation: data.generation,
		bySourceReplicate,
		bySource,
		bySequenceProvenance,
		committedIntervals,
	});
}

function deriveReplayFromContext(
	ctx: ReaderContext,
	sourceId: string,
): ValidationResult<SerializedReplayMetadata> {
	if (ctx.isReleased())
		return {
			ok: false,
			issues: [
				issue(
					'$',
					ctx.checkLiveCurrency ? 'store-released' : 'snapshot-released',
					ctx.checkLiveCurrency
						? 'Replay metadata unavailable because RawMeasureStore was released.'
						: 'Replay metadata unavailable because read snapshot was released.',
				),
			],
		};
	const spec = ctx.planSpecsBySource.get(sourceId);
	if (!spec)
		return {
			ok: false,
			issues: [issue('$.sourceId', 'unknown-source', `Source "${sourceId}" is not registered.`)],
		};
	const counts = buildCommittedCounts(ctx.data);
	return {
		ok: true,
		value: freezeContract({
			identityVersion: spec.identityVersion,
			recipeVersion: spec.recipeVersion,
			dimensionMapVersion: spec.dimensionMapVersion,
			branchMapVersion: spec.branchMapVersion,
			snapshotKey: spec.snapshotKey,
			measurementEpoch: spec.measurementEpoch,
			sourceId: spec.sourceId,
			physicalRecipeKey: spec.physicalRecipeKey,
			samplingRecipeKey: spec.samplingRecipeKey,
			proposalEpoch: spec.proposalEpoch,
			proposalKeys: spec.proposalKeys,
			...(spec.proposalOrigin ? { proposalOrigin: spec.proposalOrigin } : {}),
			purpose: spec.purpose,
			designEpoch: spec.designEpoch,
			units: spec.units,
			spectral: spec.units.spectral,
			...(spec.spectralSampling ? { spectralSampling: spec.spectralSampling } : {}),
			replicates: spec.replicates,
			committedIntervals: counts.committedIntervals.filter((iv) => iv.sourceId === sourceId),
		}),
	};
}

function unavailableRead(
	generation: number,
	reason: string,
	allowedFallback: string,
	message: string,
) {
	return freezeContract({
		status: 'unavailable' as const,
		generation,
		reason,
		allowedFallback,
		message,
	});
}

function validateReadPreflight(
	ctx: ReaderContext,
	request: {
		readonly functional: RawReadRequest['functional'];
		readonly sourceFilter: readonly string[] | null;
		readonly gains: Readonly<Record<string, number>>;
		readonly allowProvisional?: boolean;
	},
) {
	const g = ctx.data.generation;
	if (ctx.isReleased())
		return {
			ok: false as const,
			unavailable: unavailableRead(
				g,
				ctx.checkLiveCurrency ? 'store-released' : 'snapshot-released',
				'rebind-to-current-snapshot',
				ctx.checkLiveCurrency
					? 'Live read refused because RawMeasureStore was released.'
					: 'Read snapshot was released and its memory is no longer resident.',
			),
		};
	const domainSnapshot = getRegisteredDomainSnapshot(ctx.domain)!;
	if (ctx.checkLiveCurrency && !ctx.ownership.isCurrentSnapshot(domainSnapshot))
		return {
			ok: false as const,
			unavailable: unavailableRead(
				g,
				'stale-snapshot',
				'rebind-to-current-snapshot',
				'Live read refused because accepted snapshot is no longer current.',
			),
		};
	if (ctx.data.isProvisional && request.allowProvisional !== true)
		return {
			ok: false as const,
			unavailable: unavailableRead(
				g,
				'provisional-not-permitted',
				'explicit-provisional-route-or-retrace',
				'Store contains bounded truncated roots and caller did not permit provisional reads.',
			),
		};
	const funcCheck = projectFunctionalVector(
		new Array<number>(ctx.layout.dimension).fill(0),
		ctx.layout,
		request.functional,
	);
	if (!funcCheck.ok)
		return {
			ok: false as const,
			unavailable: unavailableRead(
				g,
				funcCheck.issues[0]!.code,
				'explicit-transport-or-compatible-basis',
				funcCheck.issues[0]!.message,
			),
		};
	const filterRes = validateSourceFilterAndGains(
		request.sourceFilter,
		request.gains,
		ctx.allSourceIds,
	);
	if (!filterRes.ok)
		return {
			ok: false as const,
			unavailable: unavailableRead(
				g,
				filterRes.issues[0]!.code,
				'fix-request-source-filter',
				filterRes.issues[0]!.message,
			),
		};
	return {
		ok: true as const,
		selectedIds: filterRes.value,
		channelUnits: funcCheck.value.units,
		outDim: funcCheck.value.values.length,
	};
}

const COVARIANCE_NOT_REQUESTED: MeanCovarianceResult = freezeContract({
	ok: false,
	reason: 'not-requested',
	message: 'The caller asked for no covariance.',
});

function readRawMeasureFromContext(
	ctx: ReaderContext,
	request: RawReadRequest,
): ScopedRawReadResult {
	const pre = validateReadPreflight(ctx, request);
	if (!pre.ok) return pre.unavailable;
	const { selectedIds, channelUnits, outDim } = pre;
	const resolved =
		request.support.kind === 'leaf'
			? ctx.domain.resolveLeaf(request.support.leafId, request.support.expectedPartitionGeneration)
			: ctx.domain.resolvePoint(
					request.support.address,
					request.support.domainKey,
					request.support.expectedPartitionGeneration,
				);
	if (!resolved.ok)
		return freezeContract({
			status: 'unavailable',
			generation: ctx.data.generation,
			reason: resolved.reason,
			allowedFallback: 'explicit-unindexed-or-withhold',
			message: resolved.message,
		});
	const support = resolved.support;
	const { pendingSourceIds, missingReplicates } = findMissingDesignReplicates(
		ctx.data,
		ctx.planSpecsBySource,
		selectedIds,
		request.gains,
	);
	if (pendingSourceIds.length > 0)
		return freezeContract({
			status: 'pending',
			generation: ctx.data.generation,
			leafId: support.leafId,
			pendingSourceIds,
			missingReplicates,
			reason: `Positive-gain source(s) ${pendingSourceIds.join(', ')} are missing committed launches for required design replicate(s).`,
		});

	const combinedDensity = new Array<number>(outDim).fill(0);
	const combinedIntegratedFlux = new Array<number>(outDim).fill(0);
	const sourceContributions: SourceContributionSummary[] = [];

	for (const sourceId of selectedIds) {
		const spec = ctx.planSpecsBySource.get(sourceId)!;
		const gain = request.gains[sourceId]!;
		const gainRes = resolveGain(gain, spec.baseGain);
		if (!gainRes.ok)
			return freezeContract({
				status: 'unavailable',
				generation: ctx.data.generation,
				reason: gainRes.issues[0]!.code,
				allowedFallback: 'fix-request-gains',
				message: gainRes.issues[0]!.message,
			});
		const factor = gainRes.value.factor;
		const reps = collectSourceReplicates(ctx.data, sourceId);
		const totalRoots = reps.reduce((acc, r) => acc + r.roots, 0);
		const totalMisses = reps.reduce((acc, r) => acc + r.misses, 0);
		const sumF = new Array<number>(ctx.layout.dimension).fill(0);
		for (const rep of reps) {
			const leafAcc = rep.byLeaf.get(support.leafId);
			if (!leafAcc) continue;
			for (let i = 0; i < ctx.layout.dimension; i++) sumF[i] = sumF[i]! + leafAcc.sumX[i]!;
		}
		if (!sumF.every(Number.isFinite))
			return freezeContract({
				status: 'unavailable',
				generation: ctx.data.generation,
				reason: 'numerical-overflow',
				allowedFallback: 'withhold-overflowed-read',
				message: 'Combined replicate sum overflowed finite range.',
			});
		const baseDensityFull =
			totalRoots > 0
				? sumF.map((v) => v / (support.coveredAreaM2 * totalRoots))
				: new Array<number>(ctx.layout.dimension).fill(0);
		const baseFluxFull =
			totalRoots > 0
				? sumF.map((v) => v / totalRoots)
				: new Array<number>(ctx.layout.dimension).fill(0);
		const rawDensityBase = projectFunctionalVector(baseDensityFull, ctx.layout, request.functional);
		const integratedFluxBase = projectFunctionalVector(
			baseFluxFull,
			ctx.layout,
			request.functional,
		);
		if (!rawDensityBase.ok || !integratedFluxBase.ok)
			return freezeContract({
				status: 'unavailable',
				generation: ctx.data.generation,
				reason: 'numerical-overflow',
				allowedFallback: 'withhold-overflowed-read',
				message: 'Functional projection overflowed finite range.',
			});
		const dVals = rawDensityBase.value.values;
		const fVals = integratedFluxBase.value.values;
		const scaledDensity = dVals.map((v) => v * factor);
		const integratedFluxScaled = fVals.map((v) => v * factor);
		for (let i = 0; i < outDim; i++) {
			combinedDensity[i] = combinedDensity[i]! + scaledDensity[i]!;
			combinedIntegratedFlux[i] = combinedIntegratedFlux[i]! + integratedFluxScaled[i]!;
		}
		if (
			!scaledDensity.every(Number.isFinite) ||
			!integratedFluxScaled.every(Number.isFinite) ||
			!combinedDensity.every(Number.isFinite) ||
			!combinedIntegratedFlux.every(Number.isFinite)
		)
			return freezeContract({
				status: 'unavailable',
				generation: ctx.data.generation,
				reason: 'numerical-overflow',
				allowedFallback: 'withhold-overflowed-read',
				message: 'Gain-recombined read overflowed finite range.',
			});
		const integratedFluxCovarianceBase =
			request.covariance === false
				? COVARIANCE_NOT_REQUESTED
				: evaluateDesignCovariance(reps, ctx.layout.dimension, (rep) =>
						rep.byLeaf.get(support.leafId),
					);
		sourceContributions.push({
			sourceId,
			roots: totalRoots,
			misses: totalMisses,
			baseGain: spec.baseGain,
			currentGain: gain,
			gainFactor: factor,
			rawDensityBase: dVals,
			scaledDensity,
			integratedFluxBase: fVals,
			integratedFluxScaled,
			integratedFluxCovarianceBase,
		});
	}
	return sealContract({
		status: ctx.data.isProvisional ? 'provisional' : 'measured',
		generation: ctx.data.generation,
		basisKey: ctx.layoutKey,
		support,
		selectedSourceIds: selectedIds,
		channelUnits,
		sourceContributions,
		combinedDensity,
		combinedIntegratedFlux,
		isSampledZero:
			!ctx.data.isProvisional &&
			combinedDensity.every((v) => v === 0) &&
			selectedIds.some((id) => request.gains[id]! > 0),
		omittedMassBound: ctx.data.omittedMassBound,
	});
}

type DomainSupportTotals = { readonly leafIds: readonly string[]; readonly coveredAreaM2: number };

/** Supported leaves of every domain key, read in one pass: an accepted partition never changes. */
const DOMAIN_SUPPORT = new WeakMap<AcceptedDomain, ReadonlyMap<string, DomainSupportTotals>>();

function supportOfDomain(domain: AcceptedDomain, domainKey: string): DomainSupportTotals {
	let byKey = DOMAIN_SUPPORT.get(domain);
	if (!byKey) {
		const building = new Map<string, { leafIds: string[]; coveredAreaM2: number }>();
		for (const leafId of domain.listLeafIds()) {
			const resolved = domain.resolveLeaf(leafId);
			if (!resolved.ok) continue;
			const { domainKey: key, coveredAreaM2 } = resolved.support;
			let totals = building.get(key);
			if (!totals) building.set(key, (totals = { leafIds: [], coveredAreaM2: 0 }));
			totals.leafIds.push(resolved.support.leafId);
			totals.coveredAreaM2 += coveredAreaM2;
		}
		byKey = building;
		DOMAIN_SUPPORT.set(domain, byKey);
	}
	return byKey.get(domainKey) ?? { leafIds: [], coveredAreaM2: 0 };
}

function readDomainIntegralFromContext(
	ctx: ReaderContext,
	request: DomainIntegralRequest,
): ScopedDomainIntegralResult {
	const pre = validateReadPreflight(ctx, request);
	if (!pre.ok) return pre.unavailable;
	const { selectedIds, channelUnits, outDim } = pre;
	const domainKeys = ctx.domain.listDomainKeys();
	const targetDomain = request.domainKey ?? (domainKeys.length === 1 ? domainKeys[0] : undefined);
	if (!targetDomain || !domainKeys.includes(targetDomain))
		return freezeContract({
			status: 'unavailable',
			generation: ctx.data.generation,
			reason: 'unknown-domain',
			allowedFallback: 'specify-domain-key',
			message: 'Target domain key is missing or ambiguous.',
		});
	const anyLeaf = ctx.domain.listLeafIds()[0];
	const current =
		anyLeaf === undefined
			? null
			: ctx.domain.resolveLeaf(anyLeaf, request.expectedPartitionGeneration);
	if (current && !current.ok && current.reason === 'stale-partition-generation')
		return freezeContract({
			status: 'unavailable',
			generation: ctx.data.generation,
			reason: current.reason,
			allowedFallback: 'rebind-to-current-snapshot',
			message: current.message,
		});
	const support = supportOfDomain(ctx.domain, targetDomain);
	const { pendingSourceIds, missingReplicates } = findMissingDesignReplicates(
		ctx.data,
		ctx.planSpecsBySource,
		selectedIds,
		request.gains,
	);
	if (pendingSourceIds.length > 0)
		return freezeContract({
			status: 'pending',
			generation: ctx.data.generation,
			domainKey: targetDomain,
			pendingSourceIds,
			missingReplicates,
			reason: `Positive-gain source(s) ${pendingSourceIds.join(', ')} are missing committed launches for required design replicate(s).`,
		});
	const combinedIntegratedFlux = new Array<number>(outDim).fill(0);
	const sourceContributions: {
		readonly sourceId: string;
		readonly roots: number;
		readonly misses: number;
		readonly baseGain: number;
		readonly currentGain: number;
		readonly gainFactor: number;
		readonly integratedFluxBase: readonly number[];
		readonly integratedFluxScaled: readonly number[];
		readonly integratedCovarianceBase: MeanCovarianceResult;
	}[] = [];

	for (const sourceId of selectedIds) {
		const spec = ctx.planSpecsBySource.get(sourceId)!;
		const gain = request.gains[sourceId]!;
		const gainRes = resolveGain(gain, spec.baseGain);
		if (!gainRes.ok)
			return freezeContract({
				status: 'unavailable',
				generation: ctx.data.generation,
				reason: gainRes.issues[0]!.code,
				allowedFallback: 'fix-request-gains',
				message: gainRes.issues[0]!.message,
			});
		const factor = gainRes.value.factor;
		const reps = collectSourceReplicates(ctx.data, sourceId);
		const totalRoots = reps.reduce((acc, r) => acc + r.roots, 0);
		const totalMisses = reps.reduce((acc, r) => acc + r.misses, 0);
		const sumF = new Array<number>(ctx.layout.dimension).fill(0);
		for (const rep of reps) {
			const domAcc = rep.byDomain.get(targetDomain!);
			if (!domAcc) continue;
			for (let i = 0; i < ctx.layout.dimension; i++) sumF[i] = sumF[i]! + domAcc.sumX[i]!;
		}
		if (!sumF.every(Number.isFinite))
			return freezeContract({
				status: 'unavailable',
				generation: ctx.data.generation,
				reason: 'numerical-overflow',
				allowedFallback: 'withhold-overflowed-read',
				message: 'Combined domain sum overflowed finite range.',
			});
		const baseFluxFull =
			totalRoots > 0
				? sumF.map((v) => v / totalRoots)
				: new Array<number>(ctx.layout.dimension).fill(0);
		const proj = projectFunctionalVector(baseFluxFull, ctx.layout, request.functional);
		if (!proj.ok)
			return freezeContract({
				status: 'unavailable',
				generation: ctx.data.generation,
				reason: 'numerical-overflow',
				allowedFallback: 'withhold-overflowed-read',
				message: 'Domain functional projection overflowed finite range.',
			});
		const baseVals = proj.value.values;
		const scaledVals = baseVals.map((v) => v * factor);
		for (let i = 0; i < outDim; i++)
			combinedIntegratedFlux[i] = combinedIntegratedFlux[i]! + scaledVals[i]!;
		if (!scaledVals.every(Number.isFinite) || !combinedIntegratedFlux.every(Number.isFinite))
			return freezeContract({
				status: 'unavailable',
				generation: ctx.data.generation,
				reason: 'numerical-overflow',
				allowedFallback: 'withhold-overflowed-read',
				message: 'Gain-recombined domain integral overflowed finite range.',
			});
		const integratedCovarianceBase = evaluateDesignCovariance(reps, ctx.layout.dimension, (rep) =>
			rep.byDomain.get(targetDomain!),
		);
		sourceContributions.push({
			sourceId,
			roots: totalRoots,
			misses: totalMisses,
			baseGain: spec.baseGain,
			currentGain: gain,
			gainFactor: factor,
			integratedFluxBase: baseVals,
			integratedFluxScaled: scaledVals,
			integratedCovarianceBase,
		});
	}
	return sealContract({
		status: ctx.data.isProvisional ? 'provisional' : 'measured',
		generation: ctx.data.generation,
		basisKey: ctx.layoutKey,
		domainKey: targetDomain!,
		leafIds: support.leafIds,
		totalCoveredAreaM2: support.coveredAreaM2,
		selectedSourceIds: selectedIds,
		channelUnits,
		sourceContributions,
		combinedIntegratedFlux,
		isSampledZero:
			!ctx.data.isProvisional &&
			combinedIntegratedFlux.every((v) => v === 0) &&
			selectedIds.some((id) => request.gains[id]! > 0),
		omittedMassBound: ctx.data.omittedMassBound,
	});
}

export function createMeasureReader(
	data: StoreSnapshotData,
	domain: AcceptedDomain,
	ownership: OwnershipLedger,
	layout: BasisLayout,
	planSpecsBySource: ReadonlyMap<string, SamplingPlanSpec>,
	allSourceIds: readonly string[],
	checkLiveCurrency: boolean,
	lifecycle: {
		readonly residentHoldingId: string | null;
		readonly isReleased: () => boolean;
		readonly release: () => ReleaseResult;
	},
	options: {
		readonly orderedPrefix?: boolean;
		readonly countsCache?: CommittedCountsCache;
	} = {},
): RawMeasureReader {
	const ctx: ReaderContext = {
		data,
		domain,
		ownership,
		layout,
		layoutKey: basisLayoutKey(layout),
		planSpecsBySource,
		allSourceIds,
		checkLiveCurrency,
		residentHoldingId: lifecycle.residentHoldingId,
		isReleased: lifecycle.isReleased,
		release: lifecycle.release,
		orderedPrefix: options.orderedPrefix === true,
	};
	const countsCache: CommittedCountsCache = options.countsCache ?? {
		generation: Number.NaN,
		snapshot: null,
	};
	const getCommittedCounts = (): CommittedCountsSnapshot => {
		if (ctx.isReleased()) return buildCommittedCounts(ctx.data);
		if (countsCache.generation === ctx.data.generation && countsCache.snapshot !== null)
			return countsCache.snapshot;
		const built = buildCommittedCounts(ctx.data);
		countsCache.generation = ctx.data.generation;
		countsCache.snapshot = built;
		return built;
	};
	const getOrderedPrefixSummary = (
		sourceId: string,
		replicateId: string,
	): OrderedPrefixSummary | null => {
		if (!ctx.orderedPrefix) return null;
		const spec = ctx.planSpecsBySource.get(sourceId);
		const rep = ctx.data.replicates.get(orderedReservationKey(sourceId, replicateId));
		return buildOrderedPrefixSummary({
			orderedPrefix: true,
			spec,
			rep,
			isProvisional: ctx.data.isProvisional,
			sourceId,
			replicateId,
		});
	};
	const iterateOrderedBlocks = (
		sourceId: string,
		replicateId: string,
	): Iterable<OrderedBlockSummary> => {
		if (!ctx.orderedPrefix) return [][Symbol.iterator]();
		const rep = ctx.data.replicates.get(orderedReservationKey(sourceId, replicateId));
		return iterateReplicateOrderedBlocks(rep);
	};
	return Object.freeze({
		generation: data.generation,
		residentHoldingId: lifecycle.residentHoldingId,
		isReleased: lifecycle.isReleased,
		release: lifecycle.release,
		getCommittedCounts,
		deriveReplayMetadata: (sourceId: string) => deriveReplayFromContext(ctx, sourceId),
		readRawMeasure: (request: RawReadRequest) => readRawMeasureFromContext(ctx, request),
		readDomainIntegral: (request: DomainIntegralRequest) =>
			readDomainIntegralFromContext(ctx, request),
		readUnlitSupport: (leafId: string, expectedPartitionGeneration?: string) => {
			if (ctx.isReleased()) return null;
			for (const rep of ctx.data.replicates.values()) if (rep.byLeaf.has(leafId)) return null;
			const resolved = ctx.domain.resolveLeaf(leafId, expectedPartitionGeneration);
			return resolved.ok ? { coveredAreaM2: resolved.support.coveredAreaM2 } : null;
		},
		...(ctx.orderedPrefix
			? {
					getOrderedPrefixSummary,
					iterateOrderedBlocks,
				}
			: {}),
	});
}
