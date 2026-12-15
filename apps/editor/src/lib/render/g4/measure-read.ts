/**
 * G4 · Authority 4 scoped raw reads, domain integrals and derived count/replay views.
 */
import {
	compareCodeUnits,
	encodeCanonicalTuple,
	freezeContract,
	issue,
	type ValidationResult,
} from './contract';
import { getRegisteredDomainSnapshot, type AcceptedDomain, type ResolvedSupport } from './domain';
import { iidMeanCovariance, upperTriangleLength, type IidMeanCovarianceResult } from './moments';
import type { OwnershipLedger } from './ownership';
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

type ReaderContext = {
	readonly data: StoreSnapshotData;
	readonly domain: AcceptedDomain;
	readonly ownership: OwnershipLedger;
	readonly layout: BasisLayout;
	readonly layoutKey: string;
	readonly planSpecsBySource: ReadonlyMap<string, SamplingPlanSpec>;
	readonly allSourceIds: readonly string[];
	readonly checkLiveCurrency: boolean;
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
			purpose: spec.purpose,
			designEpoch: spec.designEpoch,
			units: spec.units,
			spectral: spec.units.spectral,
			replicates: spec.replicates,
			committedIntervals: counts.committedIntervals.filter((iv) => iv.sourceId === sourceId),
		}),
	};
}

function readRawMeasureFromContext(
	ctx: ReaderContext,
	request: RawReadRequest,
): ScopedRawReadResult {
	const domainSnapshot = getRegisteredDomainSnapshot(ctx.domain)!;
	if (ctx.checkLiveCurrency && !ctx.ownership.isCurrentSnapshot(domainSnapshot))
		return freezeContract({
			status: 'unavailable',
			generation: ctx.data.generation,
			reason: 'stale-snapshot',
			allowedFallback: 'rebind-to-current-snapshot',
			message: 'Live read refused because accepted snapshot is no longer current.',
		});
	if (ctx.data.isProvisional && request.allowProvisional !== true)
		return freezeContract({
			status: 'unavailable',
			generation: ctx.data.generation,
			reason: 'provisional-not-permitted',
			allowedFallback: 'explicit-provisional-route-or-retrace',
			message:
				'Store contains bounded truncated roots and caller did not permit provisional reads.',
		});
	const funcCheck = projectFunctionalVector(
		new Array<number>(ctx.layout.dimension).fill(0),
		ctx.layout,
		request.functional,
	);
	if (!funcCheck.ok)
		return freezeContract({
			status: 'unavailable',
			generation: ctx.data.generation,
			reason: funcCheck.issues[0]!.code,
			allowedFallback: 'explicit-transport-or-compatible-basis',
			message: funcCheck.issues[0]!.message,
		});
	const filterRes = validateSourceFilterAndGains(
		request.sourceFilter,
		request.gains,
		ctx.allSourceIds,
	);
	if (!filterRes.ok)
		return freezeContract({
			status: 'unavailable',
			generation: ctx.data.generation,
			reason: filterRes.issues[0]!.code,
			allowedFallback: 'fix-request-source-filter',
			message: filterRes.issues[0]!.message,
		});
	const resolved =
		request.support.kind === 'leaf'
			? ctx.domain.resolveLeaf(request.support.leafId)
			: ctx.domain.resolvePoint(request.support.address, request.support.domainKey);
	if (!resolved.ok)
		return freezeContract({
			status: 'unavailable',
			generation: ctx.data.generation,
			reason: resolved.reason,
			allowedFallback: 'explicit-unindexed-or-withhold',
			message: resolved.message,
		});
	const support = resolved.support;
	const selectedIds = filterRes.value;
	const pendingIds = selectedIds.filter((id) => {
		if (request.gains[id]! === 0) return false;
		return collectSourceReplicates(ctx.data, id).reduce((acc, r) => acc + r.roots, 0) === 0;
	});
	if (pendingIds.length > 0)
		return freezeContract({
			status: 'pending',
			generation: ctx.data.generation,
			leafId: support.leafId,
			pendingSourceIds: pendingIds,
			reason: `Positive-gain source(s) ${pendingIds.join(', ')} have zero committed launches.`,
		});

	const outDim = funcCheck.value.values.length;
	const combinedDensity = new Array<number>(outDim).fill(0);
	const combinedIntegratedFlux = new Array<number>(outDim).fill(0);
	const sourceContributions: SourceContributionSummary[] = [];

	for (const sourceId of selectedIds) {
		const spec = ctx.planSpecsBySource.get(sourceId)!;
		const gain = request.gains[sourceId]!;
		const gainRes = resolveGain(gain, spec.baseGain);
		const factor = gainRes.ok ? gainRes.value.factor : 0;
		const reps = collectSourceReplicates(ctx.data, sourceId);
		const totalRoots = reps.reduce((acc, r) => acc + r.roots, 0);
		const totalMisses = reps.reduce((acc, r) => acc + r.misses, 0);
		const sumF = new Array<number>(ctx.layout.dimension).fill(0);
		const sumS2 = new Array<number>(upperTriangleLength(ctx.layout.dimension)).fill(0);
		for (const rep of reps) {
			const leafAcc = rep.byLeaf.get(support.leafId);
			if (!leafAcc) continue;
			for (let i = 0; i < ctx.layout.dimension; i++) sumF[i] = sumF[i]! + leafAcc.sumX[i]!;
			for (let k = 0; k < sumS2.length; k++) sumS2[k] = sumS2[k]! + leafAcc.sumXX[k]!;
		}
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
		const dVals = rawDensityBase.ok
			? rawDensityBase.value.values
			: new Array<number>(outDim).fill(0);
		const fVals = integratedFluxBase.ok
			? integratedFluxBase.value.values
			: new Array<number>(outDim).fill(0);
		const scaledDensity = dVals.map((v) => v * factor);
		const integratedFluxScaled = fVals.map((v) => v * factor);
		for (let i = 0; i < outDim; i++) {
			combinedDensity[i] = combinedDensity[i]! + scaledDensity[i]!;
			combinedIntegratedFlux[i] = combinedIntegratedFlux[i]! + integratedFluxScaled[i]!;
		}
		const covBase: IidMeanCovarianceResult =
			reps.length === 1
				? iidMeanCovariance(sumF, sumS2, totalRoots)
				: {
						ok: false,
						reason: 'insufficient-samples',
						message: 'Multi-replicate variance requires replicate-level reduction, not pooled IID.',
					};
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
			iidMeanCovarianceBase: covBase,
		});
	}
	return freezeContract({
		status: ctx.data.isProvisional ? 'provisional' : 'measured',
		generation: ctx.data.generation,
		basisKey: ctx.layoutKey,
		support,
		selectedSourceIds: selectedIds,
		channelUnits: funcCheck.value.units,
		sourceContributions,
		combinedDensity,
		combinedIntegratedFlux,
		isSampledZero: combinedDensity.every((v) => v === 0),
		omittedMassBound: ctx.data.omittedMassBound,
	});
}

function readDomainIntegralFromContext(
	ctx: ReaderContext,
	request: DomainIntegralRequest,
): ScopedDomainIntegralResult {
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
	const domainSnapshot = getRegisteredDomainSnapshot(ctx.domain)!;
	if (ctx.checkLiveCurrency && !ctx.ownership.isCurrentSnapshot(domainSnapshot))
		return freezeContract({
			status: 'unavailable',
			generation: ctx.data.generation,
			reason: 'stale-snapshot',
			allowedFallback: 'rebind-to-current-snapshot',
			message: 'Live read refused because accepted snapshot is no longer current.',
		});
	if (ctx.data.isProvisional && request.allowProvisional !== true)
		return freezeContract({
			status: 'unavailable',
			generation: ctx.data.generation,
			reason: 'provisional-not-permitted',
			allowedFallback: 'explicit-provisional-route-or-retrace',
			message: 'Store contains bounded truncated roots.',
		});
	const funcCheck = projectFunctionalVector(
		new Array<number>(ctx.layout.dimension).fill(0),
		ctx.layout,
		request.functional,
	);
	if (!funcCheck.ok)
		return freezeContract({
			status: 'unavailable',
			generation: ctx.data.generation,
			reason: funcCheck.issues[0]!.code,
			allowedFallback: 'compatible-basis',
			message: funcCheck.issues[0]!.message,
		});
	const filterRes = validateSourceFilterAndGains(
		request.sourceFilter,
		request.gains,
		ctx.allSourceIds,
	);
	if (!filterRes.ok)
		return freezeContract({
			status: 'unavailable',
			generation: ctx.data.generation,
			reason: filterRes.issues[0]!.code,
			allowedFallback: 'fix-source-filter',
			message: filterRes.issues[0]!.message,
		});
	const selectedIds = filterRes.value;
	const pendingIds = selectedIds.filter((id) => {
		if (request.gains[id]! === 0) return false;
		return collectSourceReplicates(ctx.data, id).reduce((acc, r) => acc + r.roots, 0) === 0;
	});
	if (pendingIds.length > 0)
		return freezeContract({
			status: 'pending',
			generation: ctx.data.generation,
			domainKey: targetDomain,
			pendingSourceIds: pendingIds,
			reason: `Positive-gain source(s) ${pendingIds.join(', ')} have zero committed launches.`,
		});
	const supportedLeaves: ResolvedSupport[] = [];
	for (const leafId of ctx.domain.listLeafIds()) {
		const res = ctx.domain.resolveLeaf(leafId);
		if (res.ok && res.support.domainKey === targetDomain) supportedLeaves.push(res.support);
	}
	const outDim = funcCheck.value.values.length;
	const combinedIntegratedFlux = new Array<number>(outDim).fill(0);
	const sourceContributions = selectedIds.map((sourceId) => {
		const spec = ctx.planSpecsBySource.get(sourceId)!;
		const gain = request.gains[sourceId]!;
		const gainRes = resolveGain(gain, spec.baseGain);
		const factor = gainRes.ok ? gainRes.value.factor : 0;
		const reps = collectSourceReplicates(ctx.data, sourceId);
		const totalRoots = reps.reduce((acc, r) => acc + r.roots, 0);
		const totalMisses = reps.reduce((acc, r) => acc + r.misses, 0);
		const sumF = new Array<number>(ctx.layout.dimension).fill(0);
		const sumS2 = new Array<number>(upperTriangleLength(ctx.layout.dimension)).fill(0);
		for (const rep of reps) {
			const domAcc = rep.byDomain.get(targetDomain);
			if (!domAcc) continue;
			for (let i = 0; i < ctx.layout.dimension; i++) sumF[i] = sumF[i]! + domAcc.sumX[i]!;
			for (let k = 0; k < sumS2.length; k++) sumS2[k] = sumS2[k]! + domAcc.sumXX[k]!;
		}
		const baseFluxFull =
			totalRoots > 0
				? sumF.map((v) => v / totalRoots)
				: new Array<number>(ctx.layout.dimension).fill(0);
		const proj = projectFunctionalVector(baseFluxFull, ctx.layout, request.functional);
		const baseVals = proj.ok ? proj.value.values : new Array<number>(outDim).fill(0);
		const scaledVals = baseVals.map((v) => v * factor);
		for (let i = 0; i < outDim; i++)
			combinedIntegratedFlux[i] = combinedIntegratedFlux[i]! + scaledVals[i]!;
		const iidIntegratedCovarianceBase: IidMeanCovarianceResult =
			reps.length === 1
				? iidMeanCovariance(sumF, sumS2, totalRoots)
				: {
						ok: false,
						reason: 'insufficient-samples',
						message: 'Multi-replicate variance requires replicate-level reduction.',
					};
		return {
			sourceId,
			roots: totalRoots,
			misses: totalMisses,
			baseGain: spec.baseGain,
			currentGain: gain,
			gainFactor: factor,
			integratedFluxBase: baseVals,
			integratedFluxScaled: scaledVals,
			iidIntegratedCovarianceBase,
		};
	});
	return freezeContract({
		status: ctx.data.isProvisional ? 'provisional' : 'measured',
		generation: ctx.data.generation,
		basisKey: ctx.layoutKey,
		domainKey: targetDomain,
		leafIds: supportedLeaves.map((s) => s.leafId),
		totalCoveredAreaM2: supportedLeaves.reduce((acc, s) => acc + s.coveredAreaM2, 0),
		selectedSourceIds: selectedIds,
		channelUnits: funcCheck.value.units,
		sourceContributions,
		combinedIntegratedFlux,
		isSampledZero: combinedIntegratedFlux.every((v) => v === 0),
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
	};
	return Object.freeze({
		generation: data.generation,
		getCommittedCounts: () => buildCommittedCounts(ctx.data),
		deriveReplayMetadata: (sourceId: string) => deriveReplayFromContext(ctx, sourceId),
		readRawMeasure: (request: RawReadRequest) => readRawMeasureFromContext(ctx, request),
		readDomainIntegral: (request: DomainIntegralRequest) =>
			readDomainIntegralFromContext(ctx, request),
	});
}
