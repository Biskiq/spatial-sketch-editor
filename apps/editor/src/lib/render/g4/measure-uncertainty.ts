/**
 * G4 · Authority 4 sampling-law-aware uncertainty evaluation over committed intervals.
 */
import { encodeCanonicalTuple } from './contract';
import type {
	MissingReplicateEntry,
	MomentAccum,
	ReplicateState,
	StoreSnapshotData,
} from './measure-types';
import {
	iidMeanCovariance,
	replicateMeanCovariance,
	upperTriangleLength,
	type MeanCovarianceResult,
} from './moments';
import type { SamplingLaw, SamplingPlanSpec } from './sampling-plan';

/**
 * Evaluate sampling-design completeness for positive-gain selected sources.
 * Every replicate declared in each source's SamplingPlanSpec must have at
 * least one committed launch before a read can report measured (including
 * measured-zero) status; missing replicates yield pending.
 */
export function findMissingDesignReplicates(
	data: StoreSnapshotData,
	planSpecsBySource: ReadonlyMap<string, SamplingPlanSpec>,
	selectedIds: readonly string[],
	gains: Readonly<Record<string, number>>,
): {
	readonly pendingSourceIds: readonly string[];
	readonly missingReplicates: readonly MissingReplicateEntry[];
} {
	const pendingSourceIds: string[] = [];
	const missingReplicates: MissingReplicateEntry[] = [];
	for (const sourceId of selectedIds) {
		if (gains[sourceId]! === 0) continue;
		const spec = planSpecsBySource.get(sourceId)!;
		let sourceMissing = false;
		for (const repSpec of spec.replicates) {
			const key = encodeCanonicalTuple([sourceId, repSpec.replicateId]);
			const committed = data.replicates.get(key);
			if (!committed || committed.roots === 0) {
				sourceMissing = true;
				missingReplicates.push({ sourceId, replicateId: repSpec.replicateId });
			}
		}
		if (sourceMissing) pendingSourceIds.push(sourceId);
	}
	return { pendingSourceIds, missingReplicates };
}

function classifyReplicateLaw(
	rep: ReplicateState,
):
	| { readonly homogeneous: true; readonly law: SamplingLaw; readonly sig: string }
	| { readonly homogeneous: false } {
	if (rep.intervals.length === 0) return { homogeneous: false };
	const firstLaw = rep.intervals[0]!.samplingLaw;
	const firstSig = encodeCanonicalTuple([firstLaw]);
	for (let i = 1; i < rep.intervals.length; i++) {
		if (encodeCanonicalTuple([rep.intervals[i]!.samplingLaw]) !== firstSig)
			return { homogeneous: false };
	}
	return { homogeneous: true, law: firstLaw, sig: firstSig };
}

function rqmcPrefixGeometrySig(rep: ReplicateState): string {
	const sorted = [...rep.intervals]
		.map((iv) => [iv.firstOrdinal, iv.count])
		.sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);
	return encodeCanonicalTuple(sorted);
}

/**
 * Evaluate sampling-law-aware covariance of the mean bound to actual committed
 * intervals. Unsupported, correlated single-replicate, heterogeneous or
 * unbalanced statistical designs explicitly withhold uncertainty.
 */
export function evaluateDesignCovariance(
	reps: readonly ReplicateState[],
	dimension: number,
	getAccum: (rep: ReplicateState) => MomentAccum | undefined,
): MeanCovarianceResult {
	const activeReps = reps.filter((r) => r.roots > 0);
	if (activeReps.length === 0)
		return {
			ok: false,
			reason: 'insufficient-samples',
			message: 'No committed launches are available for uncertainty estimation.',
		};
	if (activeReps.length === 1) {
		const rep = activeReps[0]!;
		const cls = classifyReplicateLaw(rep);
		if (!cls.homogeneous)
			return {
				ok: false,
				reason: 'heterogeneous-sampling-laws',
				message: 'Committed intervals mix heterogeneous sampling laws; uncertainty withheld.',
			};
		if (cls.law.kind === 'rqmc-prefix')
			return {
				ok: false,
				reason: 'non-iid-sampling-law',
				message:
					'Single-replicate rqmc-prefix draws are correlated; within-replicate IID variance is invalid and uncertainty is withheld.',
			};
		if (cls.law.kind === 'mixture')
			return {
				ok: false,
				reason: 'unsupported-sampling-design',
				message:
					'Mixture sampling law is not eligible for unweighted IID variance; uncertainty withheld.',
			};
		const acc = getAccum(rep);
		const sumF = acc ? acc.sumX : new Array<number>(dimension).fill(0);
		const sumS2 = acc ? acc.sumXX : new Array<number>(upperTriangleLength(dimension)).fill(0);
		const cov = iidMeanCovariance(sumF, sumS2, rep.roots);
		if (!cov.ok) return cov;
		return {
			ok: true,
			estimator: 'within-replicate-iid',
			samplingLawKind: 'iid',
			count: cov.count,
			upperTriangle: cov.upperTriangle,
			fullMatrix: cov.fullMatrix,
		};
	}

	const firstCls = classifyReplicateLaw(activeReps[0]!);
	if (!firstCls.homogeneous)
		return {
			ok: false,
			reason: 'heterogeneous-sampling-laws',
			message: 'Replicate mixes heterogeneous sampling laws; uncertainty withheld.',
		};
	for (let i = 1; i < activeReps.length; i++) {
		const cls = classifyReplicateLaw(activeReps[i]!);
		if (!cls.homogeneous || cls.sig !== firstCls.sig)
			return {
				ok: false,
				reason: 'heterogeneous-sampling-laws',
				message: 'Replicates use heterogeneous sampling laws; uncertainty withheld.',
			};
	}
	if (firstCls.law.kind === 'mixture')
		return {
			ok: false,
			reason: 'unsupported-sampling-design',
			message: 'Mixture sampling design uncertainty is withheld.',
		};
	const expectedRoots = activeReps[0]!.roots;
	if (!activeReps.every((r) => r.roots === expectedRoots))
		return {
			ok: false,
			reason: 'unequal-replicate-counts',
			message:
				'Independent replicates have unequal committed launch counts; balanced replicate covariance withheld.',
		};
	if (firstCls.law.kind === 'rqmc-prefix') {
		const refGeom = rqmcPrefixGeometrySig(activeReps[0]!);
		if (!activeReps.every((r) => rqmcPrefixGeometrySig(r) === refGeom))
			return {
				ok: false,
				reason: 'mismatched-rqmc-prefixes',
				message:
					'RQMC-prefix replicates cover different ordinal intervals; replicate covariance withheld.',
			};
	}
	const replicateMeans = activeReps.map((rep) => {
		const acc = getAccum(rep);
		if (!acc) return new Array<number>(dimension).fill(0);
		return acc.sumX.map((v) => v / rep.roots);
	});
	const cov = replicateMeanCovariance(replicateMeans);
	if (!cov.ok) return cov;
	return {
		ok: true,
		estimator: 'independent-replicates',
		samplingLawKind: firstCls.law.kind,
		count: cov.count,
		upperTriangle: cov.upperTriangle,
		fullMatrix: cov.fullMatrix,
	};
}
