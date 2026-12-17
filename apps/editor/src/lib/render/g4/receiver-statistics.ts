/**
 * G4 Stage 2c · root-correlation-preserving receiver statistics, ESS and CIs.
 *
 * Statistics are computed from per-root scores, never by summing cell variances.
 * ESS uses Kish's `(Σx)² / Σx²` over all roots including zeros. Repeated
 * occurrences that share a D4 prototype transport key are clustered so they are
 * not counted as independent internal observations. Multi-replicate RQMC draws
 * require explicit root-to-replicate assignment and use replicate-mean variance
 * (df = R - 1), never pooled within-replicate IID variance. ESS and CIs are
 * withheld on partial/collapsed rebins, incomplete or unequal replicates,
 * mixture designs and heterogeneous sampling laws.
 */
import { encodeCanonicalTuple, freezeContract } from './contract';
import type { SamplingLaw } from './sampling-plan';
import {
	evaluateRebinRootCovariance,
	mergeRebinRootScores,
	type RebinResult,
	type RebinRootScore,
} from './receiver-rebin';

export type StatisticsWithholdReason =
	| 'root-scores-unavailable'
	| 'replay-required'
	| 'incomplete-replicates'
	| 'unequal-replicate-counts'
	| 'mixture-sampling-law'
	| 'heterogeneous-sampling-laws'
	| 'non-iid-sampling-law'
	| 'replicate-assignment-required'
	| 'insufficient-samples'
	| 'insufficient-clusters'
	| 'invalid-inputs'
	| 'inconsistent-root-counts';

export type ReplicateDesignInfo = {
	readonly replicateId: string;
	readonly roots: number;
	readonly samplingLaw?: SamplingLaw;
	/** Optional complete root-id list for this replicate. */
	readonly rootIds?: readonly string[];
};

export type StatisticsDesignInput = {
	readonly totalRoots?: number;
	readonly expectedReplicateIds?: readonly string[];
	readonly replicates?: readonly ReplicateDesignInfo[];
	/** Per-root replicate assignment; required for multi-replicate rqmc-prefix. */
	readonly replicateIdByRoot?: Readonly<Record<string, string>>;
	readonly samplingLaw?: SamplingLaw;
};

export type VarianceBasis = 'iid-roots' | 'prototype-clusters' | 'replicate-means';

export type DesignValidation =
	| { readonly ok: true }
	| { readonly ok: false; readonly reason: StatisticsWithholdReason; readonly message: string };

export type ChannelStatistics = {
	readonly channel: number;
	readonly meanPerRoot: number;
	readonly standardError: number;
	readonly ciLower: number;
	readonly ciUpper: number;
	readonly confidenceLevel: number;
	readonly degreesOfFreedom: number;
	readonly ess: number;
	readonly clusters: number;
	readonly roots: number;
	readonly allZero: boolean;
};

export type RootStatisticsResult =
	| {
			readonly ok: true;
			readonly roots: number;
			readonly clusters: number;
			readonly dimension: number;
			readonly channels: readonly ChannelStatistics[];
			readonly ess: readonly number[];
			readonly covariance: readonly (readonly number[])[];
			readonly iidCovariance: readonly (readonly number[])[];
			readonly clustered: boolean;
			readonly varianceBasis: VarianceBasis;
	  }
	| {
			readonly ok: false;
			readonly reason: StatisticsWithholdReason;
			readonly message: string;
	  };

export type CellStatisticsResult =
	| {
			readonly ok: true;
			readonly cellId: string;
			readonly sourceId: string;
			readonly roots: number;
			readonly statistics: RootStatisticsResult & { readonly ok: true };
	  }
	| {
			readonly ok: false;
			readonly cellId?: string;
			readonly sourceId?: string;
			readonly reason: StatisticsWithholdReason;
			readonly message: string;
	  };

export type RebinStatisticsResult =
	| {
			readonly ok: true;
			readonly cells: Readonly<Record<string, Readonly<Record<string, CellStatisticsResult>>>>;
			readonly withheld: readonly {
				readonly cellId: string;
				readonly sourceId: string;
				readonly reason: StatisticsWithholdReason;
				readonly message: string;
			}[];
	  }
	| {
			readonly ok: false;
			readonly reason: StatisticsWithholdReason;
			readonly message: string;
	  };

function logGamma(x: number): number {
	const coefficients = [
		76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155,
		0.1208650973866179e-2, -0.5395239384953e-5,
	];
	let y = x;
	const tmp = x + 5.5;
	const base = tmp - (x + 0.5) * Math.log(tmp);
	let series = 1.000000000190015;
	for (let j = 0; j < 6; j++) series += coefficients[j]! / ++y;
	return -base + Math.log((2.5066282746310005 * series) / x);
}

function betaContinuedFraction(a: number, b: number, x: number): number {
	const maxIterations = 200;
	const eps = 3e-14;
	const fpMin = 1e-300;
	const qab = a + b;
	const qap = a + 1;
	const qam = a - 1;
	let c = 1;
	let d = 1 - (qab * x) / qap;
	if (Math.abs(d) < fpMin) d = fpMin;
	d = 1 / d;
	let h = d;
	for (let m = 1; m <= maxIterations; m++) {
		const m2 = 2 * m;
		let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
		d = 1 + aa * d;
		if (Math.abs(d) < fpMin) d = fpMin;
		c = 1 + aa / c;
		if (Math.abs(c) < fpMin) c = fpMin;
		d = 1 / d;
		h *= d * c;
		aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
		d = 1 + aa * d;
		if (Math.abs(d) < fpMin) d = fpMin;
		c = 1 + aa / c;
		if (Math.abs(c) < fpMin) c = fpMin;
		d = 1 / d;
		const delta = d * c;
		h *= delta;
		if (Math.abs(delta - 1) < eps) break;
	}
	return h;
}

export function regularizedIncompleteBeta(a: number, b: number, x: number): number {
	if (!(a > 0) || !(b > 0)) throw new RangeError('Incomplete beta parameters must be positive.');
	if (x <= 0) return 0;
	if (x >= 1) return 1;
	const bt = Math.exp(
		logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x),
	);
	if (x < (a + 1) / (a + b + 2)) return (bt * betaContinuedFraction(a, b, x)) / a;
	return 1 - (bt * betaContinuedFraction(b, a, 1 - x)) / b;
}

/** Student-t CDF for real t and positive degrees of freedom. */
export function studentTCdf(t: number, df: number): number {
	if (!(df > 0) || !Number.isFinite(df))
		throw new RangeError('Degrees of freedom must be positive.');
	if (!Number.isFinite(t)) return t > 0 ? 1 : 0;
	if (t === 0) return 0.5;
	const x = df / (df + t * t);
	const tail = 0.5 * regularizedIncompleteBeta(df / 2, 0.5, x);
	return t > 0 ? 1 - tail : tail;
}

/** Student-t quantile via bisection on the CDF (accurate to ~1e-10). */
export function studentTQuantile(p: number, df: number): number {
	if (!(p > 0 && p < 1)) throw new RangeError('Probability must lie in (0, 1).');
	if (!(df > 0) || !Number.isFinite(df))
		throw new RangeError('Degrees of freedom must be positive.');
	if (p === 0.5) return 0;
	const upper = p > 0.5;
	const target = upper ? p : 1 - p;
	let low = 0;
	let high = 1;
	while (studentTCdf(high, df) < target && high < 1e12) high *= 2;
	for (let i = 0; i < 120; i++) {
		const mid = 0.5 * (low + high);
		if (studentTCdf(mid, df) < target) low = mid;
		else high = mid;
	}
	const value = 0.5 * (low + high);
	return upper ? value : -value;
}

function lawSignature(law: SamplingLaw): string {
	return encodeCanonicalTuple([law]);
}

type ReplicateAssignmentResult =
	| { readonly ok: true; readonly replicateIdByRoot: ReadonlyMap<string, string> }
	| { readonly ok: false; readonly reason: StatisticsWithholdReason; readonly message: string };

function resolveReplicateAssignment(
	design: StatisticsDesignInput,
	replicates: readonly ReplicateDesignInfo[],
): ReplicateAssignmentResult {
	const replicateIds = new Set(replicates.map((replicate) => replicate.replicateId));
	const assignment = new Map<string, string>();
	const assign = (rootId: string, replicateId: string): ReplicateAssignmentResult | null => {
		if (typeof rootId !== 'string' || rootId.length === 0)
			return {
				ok: false,
				reason: 'invalid-inputs',
				message: 'Per-root replicate assignment requires non-empty root ids.',
			};
		if (!replicateIds.has(replicateId))
			return {
				ok: false,
				reason: 'invalid-inputs',
				message: `Root ${rootId} is assigned to unknown replicate ${replicateId}.`,
			};
		const existing = assignment.get(rootId);
		if (existing !== undefined && existing !== replicateId)
			return {
				ok: false,
				reason: 'invalid-inputs',
				message: `Root ${rootId} is assigned to more than one replicate.`,
			};
		assignment.set(rootId, replicateId);
		return null;
	};
	if (design.replicateIdByRoot !== undefined) {
		if (typeof design.replicateIdByRoot !== 'object' || design.replicateIdByRoot === null)
			return {
				ok: false,
				reason: 'invalid-inputs',
				message: 'replicateIdByRoot must be a root-to-replicate map.',
			};
		for (const [rootId, replicateId] of Object.entries(design.replicateIdByRoot)) {
			if (typeof replicateId !== 'string')
				return {
					ok: false,
					reason: 'invalid-inputs',
					message: `Root ${rootId} has a non-string replicate assignment.`,
				};
			const failure = assign(rootId, replicateId);
			if (failure) return failure;
		}
	}
	for (const replicate of replicates) {
		if (replicate.rootIds === undefined) continue;
		if (
			!Array.isArray(replicate.rootIds) ||
			replicate.rootIds.some((rootId) => typeof rootId !== 'string' || rootId.length === 0)
		)
			return {
				ok: false,
				reason: 'invalid-inputs',
				message: `Replicate ${replicate.replicateId} has invalid rootIds.`,
			};
		if (replicate.rootIds.length !== replicate.roots)
			return {
				ok: false,
				reason: 'inconsistent-root-counts',
				message: `Replicate ${replicate.replicateId} lists ${replicate.rootIds.length} rootIds for ${replicate.roots} roots.`,
			};
		const seen = new Set<string>();
		for (const rootId of replicate.rootIds) {
			if (seen.has(rootId))
				return {
					ok: false,
					reason: 'invalid-inputs',
					message: `Replicate ${replicate.replicateId} lists duplicate root ${rootId}.`,
				};
			seen.add(rootId);
			const failure = assign(rootId, replicate.replicateId);
			if (failure) return failure;
		}
	}
	for (const replicate of replicates) {
		let count = 0;
		for (const replicateId of assignment.values())
			if (replicateId === replicate.replicateId) count += 1;
		if (count !== replicate.roots)
			return {
				ok: false,
				reason: 'inconsistent-root-counts',
				message: `Replicate ${replicate.replicateId} declares ${replicate.roots} roots but has ${count} assigned roots; statistics withheld.`,
			};
	}
	return { ok: true, replicateIdByRoot: assignment };
}

/** Validate replicate completeness, balance, assignments and sampling-law homogeneity. */
export function validateStatisticsDesign(
	design: StatisticsDesignInput | undefined,
	totalRoots?: number,
): DesignValidation {
	if (!design) return { ok: true };
	if (design.samplingLaw?.kind === 'mixture')
		return {
			ok: false,
			reason: 'mixture-sampling-law',
			message: 'Mixture sampling law is not eligible for unweighted IID variance; withheld.',
		};
	const replicates = design.replicates ?? [];
	if (!Array.isArray(replicates))
		return { ok: false, reason: 'invalid-inputs', message: 'Replicates must be an array.' };
	const seenReplicateIds = new Set<string>();
	for (const replicate of replicates) {
		if (typeof replicate.replicateId !== 'string' || replicate.replicateId.length === 0)
			return {
				ok: false,
				reason: 'invalid-inputs',
				message: 'Replicate ids must be non-empty strings.',
			};
		if (seenReplicateIds.has(replicate.replicateId))
			return {
				ok: false,
				reason: 'invalid-inputs',
				message: `Duplicate replicate id ${replicate.replicateId}; statistics withheld.`,
			};
		seenReplicateIds.add(replicate.replicateId);
	}
	if (design.expectedReplicateIds) {
		const expected = new Set<string>();
		for (const replicateId of design.expectedReplicateIds) {
			if (expected.has(replicateId))
				return {
					ok: false,
					reason: 'invalid-inputs',
					message: `Duplicate expected replicate ${replicateId}; statistics withheld.`,
				};
			expected.add(replicateId);
			if (!seenReplicateIds.has(replicateId))
				return {
					ok: false,
					reason: 'incomplete-replicates',
					message: `Expected replicate ${replicateId} is missing; statistics withheld.`,
				};
		}
	}
	for (const replicate of replicates) {
		if (!Number.isInteger(replicate.roots) || replicate.roots <= 0)
			return {
				ok: false,
				reason: 'incomplete-replicates',
				message: `Replicate ${replicate.replicateId} has no committed roots; statistics withheld.`,
			};
	}
	if (replicates.length > 1) {
		const firstRoots = replicates[0]!.roots;
		if (replicates.some((replicate) => replicate.roots !== firstRoots))
			return {
				ok: false,
				reason: 'unequal-replicate-counts',
				message: 'Replicate root counts are unequal; statistics withheld.',
			};
	}
	const declaredTotal = totalRoots ?? design.totalRoots;
	if (declaredTotal !== undefined && replicates.length > 0) {
		if (!Number.isInteger(declaredTotal) || declaredTotal <= 0)
			return {
				ok: false,
				reason: 'invalid-inputs',
				message: 'Total root count must be a positive integer.',
			};
		const rootSum = replicates.reduce((sum, replicate) => sum + replicate.roots, 0);
		if (rootSum !== declaredTotal)
			return {
				ok: false,
				reason: 'inconsistent-root-counts',
				message: `Replicate roots sum to ${rootSum}, not totalRoots ${declaredTotal}; statistics withheld.`,
			};
	}
	const laws = replicates
		.map((replicate) => replicate.samplingLaw)
		.filter((law): law is SamplingLaw => law !== undefined);
	if (design.samplingLaw) laws.push(design.samplingLaw);
	if (laws.some((law) => law.kind === 'mixture'))
		return {
			ok: false,
			reason: 'mixture-sampling-law',
			message: 'Mixture sampling law is not eligible for unweighted IID variance; withheld.',
		};
	let rqmcMultiReplicate = false;
	if (laws.length > 0) {
		const first = lawSignature(laws[0]!);
		if (laws.some((law) => lawSignature(law) !== first))
			return {
				ok: false,
				reason: 'heterogeneous-sampling-laws',
				message: 'Heterogeneous sampling laws are not eligible for pooled variance; withheld.',
			};
		if (laws[0]!.kind === 'rqmc-prefix') {
			if (replicates.length <= 1)
				return {
					ok: false,
					reason: 'non-iid-sampling-law',
					message:
						'Single-replicate rqmc-prefix draws are correlated; within-replicate IID variance is invalid.',
				};
			rqmcMultiReplicate = true;
		}
	}
	const hasAssignmentData =
		design.replicateIdByRoot !== undefined ||
		replicates.some((replicate) => replicate.rootIds !== undefined);
	if (rqmcMultiReplicate && !hasAssignmentData)
		return {
			ok: false,
			reason: 'replicate-assignment-required',
			message:
				'Multi-replicate rqmc-prefix requires a per-root replicate assignment; statistics withheld.',
		};
	if (hasAssignmentData) {
		const assignment = resolveReplicateAssignment(design, replicates);
		if (!assignment.ok) return assignment;
		if (declaredTotal !== undefined && assignment.replicateIdByRoot.size !== declaredTotal)
			return {
				ok: false,
				reason: 'inconsistent-root-counts',
				message: `Per-root replicate assignment covers ${assignment.replicateIdByRoot.size} roots, not totalRoots ${declaredTotal}; statistics withheld.`,
			};
	}
	return { ok: true };
}

function isRqmcMultiReplicateDesign(design: StatisticsDesignInput | undefined): boolean {
	if (!design) return false;
	const replicates = design.replicates ?? [];
	if (replicates.length <= 1) return false;
	return (
		design.samplingLaw?.kind === 'rqmc-prefix' ||
		replicates.some((replicate) => replicate.samplingLaw?.kind === 'rqmc-prefix')
	);
}

type Cluster = {
	readonly key: string;
	readonly total: number[];
	readonly weight: number;
};

type ClusterBuildResult =
	| {
			readonly ok: true;
			readonly clusters: readonly Cluster[];
			readonly clustered: boolean;
			readonly rootIds: readonly string[];
			readonly scoresByRoot: ReadonlyMap<string, readonly number[]>;
	  }
	| { readonly ok: false; readonly reason: StatisticsWithholdReason; readonly message: string };

function buildClusters(
	totalRoots: number,
	perRootScores: readonly RebinRootScore[],
	dimension: number,
	prototypeKeyByRoot: Readonly<Record<string, string>> | undefined,
	rootIds: readonly string[] | undefined,
): ClusterBuildResult {
	const byRoot = new Map<string, number[]>();
	for (const entry of perRootScores) {
		const current = byRoot.get(entry.rootId) ?? new Array<number>(dimension).fill(0);
		for (let channel = 0; channel < dimension; channel++)
			current[channel] = current[channel]! + entry.scoreBase[channel]!;
		byRoot.set(entry.rootId, current);
	}
	let allRootIds: string[];
	if (rootIds !== undefined) {
		if (!Array.isArray(rootIds))
			return { ok: false, reason: 'invalid-inputs', message: 'rootIds must be an array.' };
		const seenIds = new Set<string>();
		for (const rootId of rootIds) {
			if (typeof rootId !== 'string' || rootId.length === 0)
				return {
					ok: false,
					reason: 'invalid-inputs',
					message: 'Root ids must be non-empty strings.',
				};
			if (seenIds.has(rootId))
				return {
					ok: false,
					reason: 'invalid-inputs',
					message: `Duplicate root id ${rootId}; statistics withheld.`,
				};
			seenIds.add(rootId);
		}
		if (rootIds.length !== totalRoots)
			return {
				ok: false,
				reason: 'inconsistent-root-counts',
				message: `rootIds lists ${rootIds.length} roots, not totalRoots ${totalRoots}; statistics withheld.`,
			};
		for (const rootId of byRoot.keys())
			if (!seenIds.has(rootId))
				return {
					ok: false,
					reason: 'invalid-inputs',
					message: `Measured root ${rootId} is not present in rootIds; statistics withheld.`,
				};
		allRootIds = [...rootIds];
	} else {
		allRootIds = [...byRoot.keys()];
		if (allRootIds.length > totalRoots)
			return {
				ok: false,
				reason: 'inconsistent-root-counts',
				message: `Per-root scores contain ${allRootIds.length} roots, more than totalRoots ${totalRoots}; statistics withheld.`,
			};
		const zeroRoots = totalRoots - allRootIds.length;
		if (prototypeKeyByRoot !== undefined && zeroRoots > 0)
			return {
				ok: false,
				reason: 'invalid-inputs',
				message:
					'Prototype clustering requires explicit rootIds covering measured-zero roots; statistics withheld.',
			};
		for (let index = 0; index < zeroRoots; index++) allRootIds.push(`zero:${index}`);
	}
	if (allRootIds.length !== totalRoots)
		return {
			ok: false,
			reason: 'inconsistent-root-counts',
			message: `Root list has ${allRootIds.length} roots, not totalRoots ${totalRoots}; statistics withheld.`,
		};
	if (prototypeKeyByRoot !== undefined) {
		for (const rootId of allRootIds) {
			const prototype = prototypeKeyByRoot[rootId];
			if (typeof prototype !== 'string' || prototype.length === 0)
				return {
					ok: false,
					reason: 'invalid-inputs',
					message: `Missing prototype key for root ${rootId}; statistics withheld.`,
				};
		}
	}
	const scoresByRoot = new Map<string, readonly number[]>();
	for (const rootId of allRootIds)
		scoresByRoot.set(rootId, byRoot.get(rootId) ?? new Array<number>(dimension).fill(0));
	const byCluster = new Map<string, number[]>();
	let clustered = false;
	const seenPrototype = new Set<string>();
	for (const rootId of allRootIds) {
		const score = scoresByRoot.get(rootId)!;
		const prototype = prototypeKeyByRoot?.[rootId];
		const key = prototype ?? `root:${rootId}`;
		if (prototype !== undefined) {
			if (seenPrototype.has(prototype)) clustered = true;
			seenPrototype.add(prototype);
		}
		const current = byCluster.get(key) ?? new Array<number>(dimension).fill(0);
		for (let channel = 0; channel < dimension; channel++)
			current[channel] = current[channel]! + score[channel]!;
		byCluster.set(key, current);
	}
	const clusters: Cluster[] = [...byCluster.entries()]
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([key, total]) => ({
			key,
			total,
			weight: total.reduce((sum, value) => sum + Math.abs(value), 0),
		}));
	return { ok: true, clusters, clustered, rootIds: allRootIds, scoresByRoot };
}

/**
 * Evaluate per-root mean, covariance, ESS and Student-t CIs for one cell/source.
 * `perRootScores` may omit measured-zero roots; `totalRoots` includes them.
 */
export function evaluateRootStatistics(input: {
	readonly totalRoots: number;
	readonly perRootScores: readonly RebinRootScore[];
	readonly dimension: number;
	readonly rootScoresAvailable?: boolean;
	readonly prototypeKeyByRoot?: Readonly<Record<string, string>>;
	readonly rootIds?: readonly string[];
	readonly confidenceLevel?: number;
	readonly design?: StatisticsDesignInput;
}): RootStatisticsResult {
	if (input.rootScoresAvailable === false)
		return {
			ok: false,
			reason: 'root-scores-unavailable',
			message: 'Per-root scores are unavailable (partial or collapsed rebin); statistics withheld.',
		};
	const { totalRoots, dimension } = input;
	if (!Number.isInteger(totalRoots) || totalRoots < 2)
		return {
			ok: false,
			reason: 'insufficient-samples',
			message: 'At least two independent roots are required for uncertainty.',
		};
	if (!Number.isInteger(dimension) || dimension <= 0)
		return {
			ok: false,
			reason: 'invalid-inputs',
			message: 'Dimension must be a positive integer.',
		};
	const confidenceLevel = input.confidenceLevel ?? 0.95;
	if (!(confidenceLevel > 0 && confidenceLevel < 1))
		return {
			ok: false,
			reason: 'invalid-inputs',
			message: 'Confidence level must lie in (0, 1).',
		};
	const design = validateStatisticsDesign(input.design, totalRoots);
	if (!design.ok) return design;
	const iid = evaluateRebinRootCovariance(totalRoots, input.perRootScores, dimension);
	if (!iid.ok)
		return {
			ok: false,
			reason: iid.reason === 'insufficient-samples' ? 'insufficient-samples' : 'invalid-inputs',
			message: iid.message,
		};
	const clusterBuild = buildClusters(
		totalRoots,
		input.perRootScores,
		dimension,
		input.prototypeKeyByRoot,
		input.rootIds,
	);
	if (!clusterBuild.ok) return clusterBuild;
	const { clusters, clustered, rootIds: universeRootIds, scoresByRoot } = clusterBuild;
	const replicateDesign = isRqmcMultiReplicateDesign(input.design);
	let mean: number[];
	let covariance: number[][];
	let degreesOfFreedom: number;
	let independentClusters: number;
	let varianceBasis: VarianceBasis;
	let replicateMeans: number[][] | null = null;
	if (replicateDesign) {
		if (clustered)
			return {
				ok: false,
				reason: 'invalid-inputs',
				message:
					'Prototype clustering is not supported with multi-replicate rqmc-prefix; statistics withheld.',
			};
		const replicateInfo = input.design?.replicates ?? [];
		const assignment = resolveReplicateAssignment(input.design!, replicateInfo);
		if (!assignment.ok) return assignment;
		const assignmentMap = assignment.replicateIdByRoot;
		if (assignmentMap.size !== totalRoots)
			return {
				ok: false,
				reason: 'inconsistent-root-counts',
				message: `Per-root replicate assignment covers ${assignmentMap.size} roots, not totalRoots ${totalRoots}; statistics withheld.`,
			};
		for (const rootId of universeRootIds)
			if (!assignmentMap.has(rootId))
				return {
					ok: false,
					reason: 'invalid-inputs',
					message: `Root ${rootId} is missing from the replicate assignment; statistics withheld.`,
				};
		for (const rootId of assignmentMap.keys())
			if (!scoresByRoot.has(rootId))
				return {
					ok: false,
					reason: 'invalid-inputs',
					message: `Assigned root ${rootId} is not in the root universe; statistics withheld.`,
				};
		const replicateTotals = new Map<string, number[]>(
			replicateInfo.map((replicate) => [
				replicate.replicateId,
				new Array<number>(dimension).fill(0),
			]),
		);
		for (const rootId of universeRootIds) {
			const replicateId = assignmentMap.get(rootId)!;
			const total = replicateTotals.get(replicateId);
			if (!total)
				return {
					ok: false,
					reason: 'invalid-inputs',
					message: `Root ${rootId} is assigned to unknown replicate ${replicateId}.`,
				};
			const score = scoresByRoot.get(rootId)!;
			for (let channel = 0; channel < dimension; channel++)
				total[channel] = total[channel]! + score[channel]!;
		}
		replicateMeans = replicateInfo.map((replicate) => {
			const total = replicateTotals.get(replicate.replicateId)!;
			return total.map((value) => value / replicate.roots);
		});
		const replicateCount = replicateMeans.length;
		if (replicateCount < 2)
			return {
				ok: false,
				reason: 'insufficient-samples',
				message: 'At least two independent replicate means are required for uncertainty.',
			};
		mean = new Array<number>(dimension).fill(0);
		for (const replicateMean of replicateMeans)
			for (let channel = 0; channel < dimension; channel++)
				mean[channel] = mean[channel]! + replicateMean[channel]! / replicateCount;
		covariance = Array.from({ length: dimension }, () => new Array<number>(dimension).fill(0));
		const factor = 1 / ((replicateCount - 1) * replicateCount);
		for (const replicateMean of replicateMeans) {
			for (let a = 0; a < dimension; a++) {
				const da = replicateMean[a]! - mean[a]!;
				for (let b = 0; b < dimension; b++) {
					const db = replicateMean[b]! - mean[b]!;
					covariance[a]![b] = covariance[a]![b]! + factor * da * db;
				}
			}
		}
		degreesOfFreedom = replicateCount - 1;
		independentClusters = replicateCount;
		varianceBasis = 'replicate-means';
	} else {
		independentClusters = clusters.length;
		if (independentClusters < 2)
			return {
				ok: false,
				reason: 'insufficient-clusters',
				message: 'Fewer than two independent prototype clusters; statistics withheld.',
			};
		mean = new Array<number>(dimension).fill(0);
		for (const cluster of clusters)
			for (let channel = 0; channel < dimension; channel++)
				mean[channel] = mean[channel]! + cluster.total[channel]! / totalRoots;
		if (!clustered) {
			covariance = iid.fullMatrix.map((row) => [...row]);
			varianceBasis = 'iid-roots';
		} else {
			const clusterMean = new Array<number>(dimension).fill(0);
			for (const cluster of clusters)
				for (let channel = 0; channel < dimension; channel++)
					clusterMean[channel] =
						clusterMean[channel]! + cluster.total[channel]! / independentClusters;
			covariance = Array.from({ length: dimension }, () => new Array<number>(dimension).fill(0));
			const factor = independentClusters / (independentClusters - 1) / (totalRoots * totalRoots);
			for (const cluster of clusters) {
				for (let a = 0; a < dimension; a++) {
					const da = cluster.total[a]! - clusterMean[a]!;
					for (let b = 0; b < dimension; b++) {
						const db = cluster.total[b]! - clusterMean[b]!;
						covariance[a]![b] = covariance[a]![b]! + factor * da * db;
					}
				}
			}
			varianceBasis = 'prototype-clusters';
		}
		degreesOfFreedom = independentClusters - 1;
	}
	const quantile = studentTQuantile(0.5 + confidenceLevel / 2, degreesOfFreedom);
	const ess: number[] = [];
	const channels: ChannelStatistics[] = [];
	for (let channel = 0; channel < dimension; channel++) {
		let sumWeight = 0;
		let sumSquares = 0;
		if (replicateMeans) {
			for (const replicateMean of replicateMeans) {
				const weight = Math.abs(replicateMean[channel]!);
				sumWeight += weight;
				sumSquares += weight * weight;
			}
		} else {
			for (const cluster of clusters) {
				const weight = Math.abs(cluster.total[channel]!);
				sumWeight += weight;
				sumSquares += weight * weight;
			}
		}
		const channelEss = sumSquares > 0 ? (sumWeight * sumWeight) / sumSquares : 0;
		ess.push(channelEss);
		const variance = Math.max(0, covariance[channel]![channel]!);
		const standardError = Math.sqrt(variance);
		channels.push(
			freezeContract({
				channel,
				meanPerRoot: mean[channel]!,
				standardError,
				ciLower: mean[channel]! - quantile * standardError,
				ciUpper: mean[channel]! + quantile * standardError,
				confidenceLevel,
				degreesOfFreedom,
				ess: channelEss,
				clusters: independentClusters,
				roots: totalRoots,
				allZero: sumSquares === 0,
			}),
		);
	}
	return freezeContract({
		ok: true as const,
		roots: totalRoots,
		clusters: independentClusters,
		dimension,
		channels,
		ess,
		covariance,
		iidCovariance: iid.fullMatrix.map((row) => [...row]),
		clustered,
		varianceBasis,
	});
}

/**
 * Merge disjoint cells into one region using per-root scores so root
 * correlations are preserved (same rootId sums across cells).
 */
export function evaluateMergedCellStatistics(input: {
	readonly cells: readonly {
		readonly cellId: string;
		readonly totalRoots: number;
		readonly perRootScores: readonly RebinRootScore[];
		readonly rootScoresAvailable?: boolean;
	}[];
	readonly dimension: number;
	readonly prototypeKeyByRoot?: Readonly<Record<string, string>>;
	readonly rootIds?: readonly string[];
	readonly confidenceLevel?: number;
	readonly design?: StatisticsDesignInput;
}):
	| {
			readonly ok: true;
			readonly roots: number;
			readonly statistics: RootStatisticsResult & { readonly ok: true };
	  }
	| {
			readonly ok: false;
			readonly reason: StatisticsWithholdReason;
			readonly message: string;
	  } {
	if (input.cells.length === 0)
		return { ok: false, reason: 'invalid-inputs', message: 'Merged statistics require cells.' };
	for (const cell of input.cells) {
		if (cell.rootScoresAvailable === false)
			return {
				ok: false,
				reason: 'root-scores-unavailable',
				message: `Cell ${cell.cellId} has no exact per-root scores; merged statistics withheld.`,
			};
	}
	const roots = input.cells[0]!.totalRoots;
	if (input.cells.some((cell) => cell.totalRoots !== roots))
		return {
			ok: false,
			reason: 'inconsistent-root-counts',
			message: 'Merged cells declare different root counts; statistics withheld.',
		};
	const merged = mergeRebinRootScores(input.cells.map((cell) => cell.perRootScores));
	const statistics = evaluateRootStatistics({
		totalRoots: roots,
		perRootScores: merged,
		dimension: input.dimension,
		...(input.prototypeKeyByRoot ? { prototypeKeyByRoot: input.prototypeKeyByRoot } : {}),
		...(input.rootIds ? { rootIds: input.rootIds } : {}),
		...(input.confidenceLevel !== undefined ? { confidenceLevel: input.confidenceLevel } : {}),
		...(input.design ? { design: input.design } : {}),
	});
	if (!statistics.ok) return statistics;
	return { ok: true, roots, statistics };
}

/** Evaluate statistics for every cell/source of a rebin result, withholding invalid entries. */
export function evaluateRebinStatistics(input: {
	readonly result: RebinResult;
	readonly prototypeKeyByRoot?: Readonly<Record<string, string>>;
	readonly confidenceLevel?: number;
	readonly design?: StatisticsDesignInput;
}): RebinStatisticsResult {
	const design = validateStatisticsDesign(input.design);
	if (!design.ok) return design;
	const cells: Record<string, Record<string, CellStatisticsResult>> = {};
	const withheld: {
		readonly cellId: string;
		readonly sourceId: string;
		readonly reason: StatisticsWithholdReason;
		readonly message: string;
	}[] = [];
	for (const cellId of Object.keys(input.result.cells).sort()) {
		const cell = input.result.cells[cellId]!;
		const perSource: Record<string, CellStatisticsResult> = {};
		for (const sourceId of input.result.sourceIds) {
			const entry = cell.perSource[sourceId];
			if (!entry) {
				const failure: CellStatisticsResult = {
					ok: false,
					cellId,
					sourceId,
					reason: 'invalid-inputs',
					message: `Rebin result is missing source ${sourceId}.`,
				};
				perSource[sourceId] = failure;
				withheld.push({
					cellId,
					sourceId,
					reason: 'invalid-inputs',
					message: failure.message,
				});
				continue;
			}
			if (entry.requiresReplay || entry.disposition === 'replay-required') {
				const failure: CellStatisticsResult = {
					ok: false,
					cellId,
					sourceId,
					reason: 'replay-required',
					message: `Cell ${cellId} source ${sourceId} requires replay; statistics withheld.`,
				};
				perSource[sourceId] = failure;
				withheld.push({
					cellId,
					sourceId,
					reason: 'replay-required',
					message: failure.message,
				});
				continue;
			}
			const statistics = evaluateRootStatistics({
				totalRoots: entry.roots,
				perRootScores: entry.perRootScores,
				dimension: input.result.dimension,
				rootScoresAvailable: entry.rootScoresAvailable,
				...(input.prototypeKeyByRoot ? { prototypeKeyByRoot: input.prototypeKeyByRoot } : {}),
				...(input.confidenceLevel !== undefined ? { confidenceLevel: input.confidenceLevel } : {}),
				...(input.design ? { design: input.design } : {}),
			});
			if (!statistics.ok) {
				const failure: CellStatisticsResult = {
					ok: false,
					cellId,
					sourceId,
					reason: statistics.reason,
					message: statistics.message,
				};
				perSource[sourceId] = failure;
				withheld.push({
					cellId,
					sourceId,
					reason: statistics.reason,
					message: statistics.message,
				});
				continue;
			}
			perSource[sourceId] = {
				ok: true,
				cellId,
				sourceId,
				roots: entry.roots,
				statistics,
			};
		}
		cells[cellId] = perSource;
	}
	return freezeContract({ ok: true as const, cells, withheld });
}
