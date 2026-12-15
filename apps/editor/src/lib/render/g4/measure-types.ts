/**
 * G4 · Authority 4 types, accumulation state and linear functional projection.
 */
import {
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isPlainObject,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import type { AcceptedDomain, ResolvedSupport, SurfaceAddress } from './domain';
import type { BoundIncidentDeposit } from './incident-history';
import {
	outerProductUpperTriangle,
	upperTriangleLength,
	type IidMeanCovarianceResult,
} from './moments';
import type { OwnershipLedger, RangeReservationHandle } from './ownership';
import type {
	CommittedIntervalSummary,
	SamplingPlan,
	SerializedReplayMetadata,
} from './sampling-plan';
import type { BasisLayout } from './units';

export type SpectralDualMapper = (wavelengthNm: number) => readonly number[];

export type RawMeasureStoreConfig = {
	readonly domain: AcceptedDomain;
	readonly ownership: OwnershipLedger;
	readonly basisLayout: BasisLayout;
	readonly plans: readonly SamplingPlan[];
	readonly allowBoundedTruncation?: boolean;
	readonly spectralDualMap?: SpectralDualMapper;
};

export type RangeCommitResult =
	| {
			readonly ok: true;
			readonly generation: number;
			readonly committedCount: number;
			readonly missCount: number;
			readonly idempotentDuplicate: boolean;
			readonly quality: 'exact' | 'provisional';
	  }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly message: string;
			readonly issues?: readonly ValidationIssue[];
	  };

export type SourceReplicateCount = {
	readonly sourceId: string;
	readonly replicateId: string;
	readonly roots: number;
	readonly misses: number;
};

export type SourceTotalCount = {
	readonly sourceId: string;
	readonly roots: number;
	readonly misses: number;
};

export type SequenceProvenanceCount = {
	readonly sourceId: string;
	readonly replicateId: string;
	readonly sequenceId: string;
	readonly roots: number;
	readonly misses: number;
};

export type CommittedCountsSnapshot = {
	readonly generation: number;
	readonly bySourceReplicate: readonly SourceReplicateCount[];
	readonly bySource: readonly SourceTotalCount[];
	readonly bySequenceProvenance: readonly SequenceProvenanceCount[];
	readonly committedIntervals: readonly CommittedIntervalSummary[];
};

export type ScopedFunctional =
	| { readonly kind: 'basis-channels' }
	| { readonly kind: 'power' }
	| {
			readonly kind: 'linear-functional';
			readonly weights: readonly number[];
			readonly unit: string;
	  };

export type SupportSelector =
	| { readonly kind: 'address'; readonly address: SurfaceAddress; readonly domainKey?: string }
	| { readonly kind: 'leaf'; readonly leafId: string };

export type RawReadRequest = {
	readonly support: SupportSelector;
	readonly functional: ScopedFunctional;
	readonly sourceFilter: readonly string[] | null;
	readonly gains: Readonly<Record<string, number>>;
	readonly allowProvisional?: boolean;
};

export type DomainIntegralRequest = {
	readonly domainKey?: string;
	readonly functional: ScopedFunctional;
	readonly sourceFilter: readonly string[] | null;
	readonly gains: Readonly<Record<string, number>>;
	readonly allowProvisional?: boolean;
};

export type SourceContributionSummary = {
	readonly sourceId: string;
	readonly roots: number;
	readonly misses: number;
	readonly baseGain: number;
	readonly currentGain: number;
	readonly gainFactor: number;
	readonly rawDensityBase: readonly number[];
	readonly scaledDensity: readonly number[];
	readonly integratedFluxBase: readonly number[];
	readonly integratedFluxScaled: readonly number[];
	readonly iidMeanCovarianceBase: IidMeanCovarianceResult;
};

export type ScopedRawReadResult =
	| {
			readonly status: 'pending';
			readonly generation: number;
			readonly leafId: string;
			readonly pendingSourceIds: readonly string[];
			readonly reason: string;
	  }
	| {
			readonly status: 'unavailable';
			readonly generation: number;
			readonly reason: string;
			readonly allowedFallback: string;
			readonly message: string;
	  }
	| {
			readonly status: 'measured' | 'provisional';
			readonly generation: number;
			readonly basisKey: string;
			readonly support: ResolvedSupport;
			readonly selectedSourceIds: readonly string[];
			readonly channelUnits: readonly string[];
			readonly sourceContributions: readonly SourceContributionSummary[];
			readonly combinedDensity: readonly number[];
			readonly combinedIntegratedFlux: readonly number[];
			readonly isSampledZero: boolean;
			readonly omittedMassBound: number;
	  };

export type ScopedDomainIntegralResult =
	| {
			readonly status: 'pending';
			readonly generation: number;
			readonly domainKey: string;
			readonly pendingSourceIds: readonly string[];
			readonly reason: string;
	  }
	| {
			readonly status: 'unavailable';
			readonly generation: number;
			readonly reason: string;
			readonly allowedFallback: string;
			readonly message: string;
	  }
	| {
			readonly status: 'measured' | 'provisional';
			readonly generation: number;
			readonly basisKey: string;
			readonly domainKey: string;
			readonly leafIds: readonly string[];
			readonly totalCoveredAreaM2: number;
			readonly selectedSourceIds: readonly string[];
			readonly channelUnits: readonly string[];
			readonly sourceContributions: readonly {
				readonly sourceId: string;
				readonly roots: number;
				readonly misses: number;
				readonly baseGain: number;
				readonly currentGain: number;
				readonly gainFactor: number;
				readonly integratedFluxBase: readonly number[];
				readonly integratedFluxScaled: readonly number[];
				readonly iidIntegratedCovarianceBase: IidMeanCovarianceResult;
			}[];
			readonly combinedIntegratedFlux: readonly number[];
			readonly isSampledZero: boolean;
			readonly omittedMassBound: number;
	  };

/** Separate scoped certification record; a measured read never mints this type. */
export type CertifiedClaim = {
	readonly contract: 'g4-certified-claim/v1';
	readonly modelKey: string;
	readonly errorMeasure: string;
	readonly controlReference: string;
	readonly confidenceLevel: number;
	readonly domainKey: string;
};

export type RawMeasureReader = {
	readonly generation: number;
	getCommittedCounts(): CommittedCountsSnapshot;
	deriveReplayMetadata(sourceId: string): ValidationResult<SerializedReplayMetadata>;
	readRawMeasure(request: RawReadRequest): ScopedRawReadResult;
	readDomainIntegral(request: DomainIntegralRequest): ScopedDomainIntegralResult;
};

export type RawMeasureStore = {
	readonly contract: 'g4-raw-measure-store/v1';
	getGeneration(): number;
	commitRange(reservation: RangeReservationHandle, rawRoots: readonly unknown[]): RangeCommitResult;
	getCommittedCounts(): CommittedCountsSnapshot;
	deriveReplayMetadata(sourceId: string): ValidationResult<SerializedReplayMetadata>;
	readRawMeasure(request: RawReadRequest): ScopedRawReadResult;
	readDomainIntegral(request: DomainIntegralRequest): ScopedDomainIntegralResult;
	createReadSnapshot(): RawMeasureReader;
};

export type MomentAccum = {
	sumX: number[];
	sumXX: number[];
};

export type ReplicateState = {
	readonly sourceId: string;
	readonly replicateId: string;
	roots: number;
	misses: number;
	readonly byDomain: Map<string, MomentAccum>;
	readonly byLeaf: Map<string, MomentAccum>;
	readonly bySequence: Map<string, { roots: number; misses: number }>;
	readonly intervals: {
		readonly sequenceId: string;
		readonly firstOrdinal: number;
		readonly count: number;
		readonly rootDigests: readonly string[];
	}[];
};

export type StoreSnapshotData = {
	readonly generation: number;
	readonly isProvisional: boolean;
	readonly omittedMassBound: number;
	readonly replicates: Map<string, ReplicateState>;
};

export function makeAccum(d: number): MomentAccum {
	return {
		sumX: new Array<number>(d).fill(0),
		sumXX: new Array<number>(upperTriangleLength(d)).fill(0),
	};
}

export function addLaunchToAccum(acc: MomentAccum, vec: readonly number[]): void {
	const d = vec.length;
	for (let i = 0; i < d; i++) acc.sumX[i] = acc.sumX[i]! + vec[i]!;
	const outer = outerProductUpperTriangle(vec);
	for (let k = 0; k < outer.length; k++) acc.sumXX[k] = acc.sumXX[k]! + outer[k]!;
}

export function cloneStoreState(
	generation: number,
	isProvisional: boolean,
	omittedMassBound: number,
	replicates: ReadonlyMap<string, ReplicateState>,
): StoreSnapshotData {
	const copied = new Map<string, ReplicateState>();
	for (const [key, rep] of replicates.entries()) {
		const byDomain = new Map<string, MomentAccum>();
		for (const [domKey, acc] of rep.byDomain.entries())
			byDomain.set(domKey, { sumX: [...acc.sumX], sumXX: [...acc.sumXX] });
		const byLeaf = new Map<string, MomentAccum>();
		for (const [leafId, acc] of rep.byLeaf.entries())
			byLeaf.set(leafId, { sumX: [...acc.sumX], sumXX: [...acc.sumXX] });
		const bySequence = new Map<string, { roots: number; misses: number }>();
		for (const [seq, counts] of rep.bySequence.entries())
			bySequence.set(seq, { roots: counts.roots, misses: counts.misses });
		copied.set(key, {
			sourceId: rep.sourceId,
			replicateId: rep.replicateId,
			roots: rep.roots,
			misses: rep.misses,
			byDomain,
			byLeaf,
			bySequence,
			intervals: rep.intervals.map((iv) => ({ ...iv, rootDigests: [...iv.rootDigests] })),
		});
	}
	return { generation, isProvisional, omittedMassBound, replicates: copied };
}

export function projectDepositToBasis(
	deposit: BoundIncidentDeposit,
	layout: BasisLayout,
	spectralDualMap?: SpectralDualMapper,
): ValidationResult<readonly number[]> {
	const d = layout.dimension;
	const out = new Array<number>(d).fill(0);
	const payload = deposit.payload;
	if (payload.kind === 'rgb-control') {
		let rgbIdx = 0;
		for (let i = 0; i < d; i++) {
			const ch = layout.channels[i]!;
			if (ch.kind === 'linear-rgb') {
				out[i] = payload.linearRgb[rgbIdx++]!;
			} else if (ch.kind === 'power') {
				if (!payload.power)
					return {
						ok: false,
						issues: [
							issue(
								`$.deposits.${deposit.eventId}`,
								'missing-power-channel',
								'Basis requires power channel, but RGB deposit carries no calibrated/relative power.',
							),
						],
					};
				out[i] = payload.power.value;
			} else {
				return {
					ok: false,
					issues: [
						issue(
							`$.deposits.${deposit.eventId}`,
							'unsupported-channel-for-rgb',
							`RGB deposit cannot populate ${ch.kind} channel ${ch.id}.`,
						),
					],
				};
			}
		}
		return { ok: true, value: out };
	}
	const totalPower = payload.lanes.reduce((acc, lane) => acc + lane.extensiveWeight, 0);
	const dualIndices: number[] = [];
	for (let i = 0; i < d; i++) {
		const ch = layout.channels[i]!;
		if (ch.kind === 'power') {
			out[i] = totalPower;
		} else if (ch.kind === 'spectral-coefficient') {
			let sum = 0;
			for (const lane of payload.lanes) {
				const laneLabel = lane.nodeKey ?? `${lane.wavelengthNm}nm`;
				if (ch.label === laneLabel || ch.id === laneLabel) sum += lane.extensiveWeight;
			}
			out[i] = sum;
		} else if (ch.kind === 'signed-dual') {
			dualIndices.push(i);
		} else {
			return {
				ok: false,
				issues: [
					issue(
						`$.deposits.${deposit.eventId}`,
						'unsupported-channel-for-spectral',
						`Spectral deposit cannot directly populate ${ch.kind} channel ${ch.id}.`,
					),
				],
			};
		}
	}
	if (dualIndices.length > 0) {
		if (!spectralDualMap)
			return {
				ok: false,
				issues: [
					issue(
						`$.deposits.${deposit.eventId}`,
						'missing-spectral-dual-map',
						'Signed-dual channels require an explicit linear spectralDualMap.',
					),
				],
			};
		for (const lane of payload.lanes) {
			const w = spectralDualMap(lane.wavelengthNm);
			if (!Array.isArray(w) || w.length !== dualIndices.length || !w.every(isFiniteNumber))
				return {
					ok: false,
					issues: [
						issue(
							`$.deposits.${deposit.eventId}`,
							'invalid-spectral-dual-weights',
							'Invalid dual weights.',
						),
					],
				};
			for (let k = 0; k < dualIndices.length; k++) {
				const idx = dualIndices[k]!;
				out[idx] = out[idx]! + lane.extensiveWeight * w[k]!;
			}
		}
	}
	return { ok: true, value: out };
}

export function projectFunctionalVector(
	vec: readonly number[],
	layout: BasisLayout,
	functional: ScopedFunctional,
): ValidationResult<{ readonly values: readonly number[]; readonly units: readonly string[] }> {
	if (functional.kind === 'basis-channels')
		return { ok: true, value: { values: [...vec], units: layout.channels.map((c) => c.unit) } };
	if (functional.kind === 'power') {
		const idx = layout.channels.findIndex((c) => c.kind === 'power');
		if (idx < 0)
			return {
				ok: false,
				issues: [
					issue(
						'$.functional',
						'missing-power-channel',
						'No power channel is present in this basis; watts are never inferred by summing RGB.',
					),
				],
			};
		return { ok: true, value: { values: [vec[idx]!], units: [layout.channels[idx]!.unit] } };
	}
	if (functional.kind === 'linear-functional') {
		if (
			!Array.isArray(functional.weights) ||
			functional.weights.length !== layout.dimension ||
			!functional.weights.every(isFiniteNumber) ||
			!isNonEmptyString(functional.unit)
		)
			return {
				ok: false,
				issues: [
					issue(
						'$.functional',
						'invalid-linear-functional',
						'Linear functional requires matching finite weights and unit.',
					),
				],
			};
		let dot = 0;
		for (let i = 0; i < layout.dimension; i++) dot += functional.weights[i]! * vec[i]!;
		return { ok: true, value: { values: [dot], units: [functional.unit] } };
	}
	return {
		ok: false,
		issues: [issue('$.functional', 'unknown-functional', 'Unknown read functional.')],
	};
}

export function validateSourceFilterAndGains(
	sourceFilter: readonly string[] | null,
	gains: Readonly<Record<string, number>>,
	allSourceIds: readonly string[],
): ValidationResult<readonly string[]> {
	let selected: readonly string[];
	if (sourceFilter === null) {
		selected = allSourceIds;
	} else {
		if (!Array.isArray(sourceFilter) || sourceFilter.length === 0)
			return {
				ok: false,
				issues: [
					issue(
						'$.sourceFilter',
						'empty-source-filter',
						'Explicit sourceFilter must be nonempty (use null for all sources).',
					),
				],
			};
		const seen = new Set<string>();
		for (const id of sourceFilter) {
			if (!isNonEmptyString(id))
				return {
					ok: false,
					issues: [
						issue(
							'$.sourceFilter',
							'invalid-source-id',
							'Source filter ids must be nonempty strings.',
						),
					],
				};
			if (seen.has(id))
				return {
					ok: false,
					issues: [
						issue('$.sourceFilter', 'duplicate-source-filter', `Duplicate source id "${id}".`),
					],
				};
			if (!allSourceIds.includes(id))
				return {
					ok: false,
					issues: [issue('$.sourceFilter', 'unknown-source', `Source "${id}" is not registered.`)],
				};
			seen.add(id);
		}
		selected = [...sourceFilter];
	}
	if (!isPlainObject(gains))
		return { ok: false, issues: [issue('$.gains', 'missing-gains', 'Gains map is required.')] };
	for (const id of selected) {
		if (!isNonNegativeFinite(gains[id]))
			return {
				ok: false,
				issues: [
					issue(
						`$.gains.${id}`,
						'invalid-gain',
						`Gain for "${id}" must be finite and nonnegative.`,
					),
				],
			};
	}
	return { ok: true, value: selected };
}
