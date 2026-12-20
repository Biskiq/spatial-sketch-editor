/**
 * G4 · Authority 4 unit-verified deposit projection, batch preparation,
 * interval conflict checks and complete numerical state-transition staging.
 */
import {
	encodeCanonicalElement,
	encodeCanonicalStringElement,
	freezeContract,
	issue,
	isFiniteNumber,
	type ValidationResult,
} from './contract';
import {
	admitClosedRootHistory,
	type BoundIncidentDeposit,
	type ClosedRootRecord,
} from './incident-history';
import { payloadPowerUnit } from './incident-quantity';
import {
	addLaunchToAccumChecked,
	makeAccum,
	type MomentAccum,
	type RangeCommitResult,
	type RawMeasureStoreConfig,
	type ReplicateState,
	type SpectralDualMapper,
} from './measure-types';
import { checkedOuterProductUpperTriangle } from './moments';
import type { RangeReservationHandle } from './ownership';
import type { SamplingLaw, SamplingPlan, SamplingPlanSpec } from './sampling-plan';
import {
	resolveUnitConversionFactor,
	type BasisLayout,
	type QualifiedUnitConversion,
	type SourceUnits,
} from './units';

export type PreparedRootItem = {
	readonly root: ClosedRootRecord;
	readonly leafSums: ReadonlyMap<string, readonly number[]>;
	readonly leafOuters: ReadonlyMap<string, readonly number[]>;
	readonly domainSums: ReadonlyMap<string, readonly number[]>;
	readonly domainOuters: ReadonlyMap<string, readonly number[]>;
};

export type PreparedBatch = {
	readonly ordered: readonly PreparedRootItem[];
	readonly digests: readonly string[];
	readonly samplingLaw: SamplingLaw;
};

export function projectDepositToBasis(
	deposit: BoundIncidentDeposit,
	layout: BasisLayout,
	targetSourceUnits: SourceUnits,
	options: {
		readonly spectralDualMap?: SpectralDualMapper;
		readonly unitConversion?: QualifiedUnitConversion;
		readonly expectedSpectrumKey?: string;
	} = {},
): ValidationResult<readonly number[]> {
	const d = layout.dimension;
	const out = new Array<number>(d).fill(0);
	const payload = deposit.payload;
	const incomingUnit = payloadPowerUnit(payload);
	let unitScale = 1;
	if (incomingUnit !== null) {
		const convRes = resolveUnitConversionFactor(
			incomingUnit,
			targetSourceUnits.powerUnit,
			{
				conversion: options.unitConversion,
				expectedSpectrumKey: options.expectedSpectrumKey,
				photometricUnits: targetSourceUnits.kind === 'photometric' ? targetSourceUnits : undefined,
			},
			`$.deposits.${deposit.eventId}`,
		);
		if (!convRes.ok) return convRes;
		unitScale = convRes.value;
	}

	if (payload.kind === 'rgb-control') {
		let rgbIdx = 0;
		for (let i = 0; i < d; i++) {
			const ch = layout.channels[i]!;
			if (ch.kind === 'linear-rgb') {
				const rawVal = payload.linearRgb[rgbIdx++]!;
				const val = ch.unit === targetSourceUnits.powerUnit ? rawVal * unitScale : rawVal;
				if (!Number.isFinite(val))
					return {
						ok: false,
						issues: [
							issue(
								`$.deposits.${deposit.eventId}`,
								'numerical-overflow',
								'Non-finite RGB channel.',
							),
						],
					};
				out[i] = val;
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
				const scaled = payload.power.value * unitScale;
				if (!Number.isFinite(scaled))
					return {
						ok: false,
						issues: [
							issue(
								`$.deposits.${deposit.eventId}`,
								'numerical-overflow',
								'Unit-converted power overflowed.',
							),
						],
					};
				out[i] = scaled;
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

	let totalPower = 0;
	for (const lane of payload.lanes) {
		const scaledWeight = lane.extensiveWeight * unitScale;
		totalPower += scaledWeight;
		if (!Number.isFinite(scaledWeight) || !Number.isFinite(totalPower))
			return {
				ok: false,
				issues: [
					issue(
						`$.deposits.${deposit.eventId}`,
						'numerical-overflow',
						'Spectral power sum overflowed.',
					),
				],
			};
	}
	const dualIndices: number[] = [];
	for (let i = 0; i < d; i++) {
		const ch = layout.channels[i]!;
		if (ch.kind === 'power') {
			out[i] = totalPower;
		} else if (ch.kind === 'spectral-coefficient') {
			let sum = 0;
			for (const lane of payload.lanes) {
				const laneLabel = lane.nodeKey ?? `${lane.wavelengthNm}nm`;
				if (ch.label === laneLabel || ch.id === laneLabel) {
					sum += lane.extensiveWeight * unitScale;
					if (!Number.isFinite(sum))
						return {
							ok: false,
							issues: [
								issue(
									`$.deposits.${deposit.eventId}`,
									'numerical-overflow',
									'Spectral coefficient overflowed.',
								),
							],
						};
				}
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
		if (!options.spectralDualMap)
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
			let w: readonly number[];
			try {
				w = options.spectralDualMap(lane.wavelengthNm);
			} catch (err) {
				return {
					ok: false,
					issues: [
						issue(
							`$.deposits.${deposit.eventId}`,
							'spectral-dual-map-threw',
							`spectralDualMap threw: ${err instanceof Error ? err.message : String(err)}`,
						),
					],
				};
			}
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
				const next = out[idx]! + lane.extensiveWeight * unitScale * w[k]!;
				if (!Number.isFinite(next))
					return {
						ok: false,
						issues: [
							issue(
								`$.deposits.${deposit.eventId}`,
								'numerical-overflow',
								'Signed-dual projection overflowed.',
							),
						],
					};
				out[idx] = next;
			}
		}
	}
	return { ok: true, value: out };
}

export function prepareAndValidateBatch(
	reservation: RangeReservationHandle,
	rawRoots: readonly unknown[],
	plan: SamplingPlan,
	planSpec: SamplingPlanSpec,
	layout: BasisLayout,
	targetSourceUnits: SourceUnits,
	config: RawMeasureStoreConfig,
):
	| { readonly ok: true; readonly batch: PreparedBatch }
	| { readonly ok: false; readonly failure: RangeCommitResult } {
	const planned = plan.isIntervalPlanned(
		reservation.replicateId,
		reservation.firstOrdinal,
		reservation.count,
	);
	if (!planned.ok || planned.value.sequenceId !== reservation.sequenceId)
		return {
			ok: false,
			failure: freezeContract({
				ok: false,
				reason: 'unplanned-reservation-interval',
				message: 'Reserved interval disagrees with sampling plan.',
			}),
		};
	if (!Array.isArray(rawRoots) || rawRoots.length !== reservation.count)
		return {
			ok: false,
			failure: freezeContract({
				ok: false,
				reason: 'range-count-mismatch',
				message: `Expected ${reservation.count} closed roots for reserved range, got ${Array.isArray(rawRoots) ? rawRoots.length : 0}.`,
			}),
		};
	const d = layout.dimension;
	const rangeStart = reservation.firstOrdinal;
	const rangeEnd = reservation.firstOrdinal + reservation.count;
	const seenOrdinals = new Set<number>();
	const seenLaunchKeys = new Set<string>();
	const items: PreparedRootItem[] = [];

	for (let i = 0; i < rawRoots.length; i++) {
		let res: ReturnType<typeof admitClosedRootHistory>;
		try {
			res = admitClosedRootHistory(rawRoots[i], plan, config.domain, {
				allowBoundedTruncation: config.allowBoundedTruncation,
				unitConversion: config.unitConversion,
			});
		} catch (err) {
			return {
				ok: false,
				failure: freezeContract({
					ok: false,
					reason: 'invalid-root-history',
					message: `Root at index ${i} threw: ${err instanceof Error ? err.message : String(err)}`,
				}),
			};
		}
		if (!res.ok)
			return {
				ok: false,
				failure: freezeContract({
					ok: false,
					reason: 'invalid-root-history',
					message: `Root at index ${i} failed closure validation (${res.issues[0]?.code ?? 'unknown'} at ${res.issues[0]?.path ?? '$'}: ${res.issues[0]?.message ?? ''}).`,
					issues: res.issues,
				}),
			};
		const root = res.value;
		if (
			root.draw.sourceId !== reservation.sourceId ||
			root.draw.replicateId !== reservation.replicateId ||
			root.draw.sequenceId !== reservation.sequenceId
		)
			return {
				ok: false,
				failure: freezeContract({
					ok: false,
					reason: 'root-reservation-mismatch',
					message: 'Root draw disagrees with reserved source/replicate/sequence.',
				}),
			};
		if (root.draw.ordinal < rangeStart || root.draw.ordinal >= rangeEnd)
			return {
				ok: false,
				failure: freezeContract({
					ok: false,
					reason: 'root-outside-reserved-range',
					message: `Root ordinal ${root.draw.ordinal} lies outside [${rangeStart}, ${rangeEnd}).`,
				}),
			};
		if (seenLaunchKeys.has(root.launchKey) || seenOrdinals.has(root.draw.ordinal))
			return {
				ok: false,
				failure: freezeContract({
					ok: false,
					reason: 'duplicate-root-in-range',
					message: `Duplicate launch ordinal ${root.draw.ordinal} in reserved range.`,
				}),
			};
		seenLaunchKeys.add(root.launchKey);
		seenOrdinals.add(root.draw.ordinal);
		const leafSums = new Map<string, number[]>();
		const domainSums = new Map<string, number[]>();
		for (const dep of root.deposits) {
			const proj = projectDepositToBasis(dep, layout, targetSourceUnits, {
				spectralDualMap: config.spectralDualMap,
				unitConversion: config.unitConversion,
				expectedSpectrumKey: planSpec.spectrumKey,
			});
			if (!proj.ok)
				return {
					ok: false,
					failure: freezeContract({
						ok: false,
						reason: proj.issues[0]!.code,
						message: proj.issues[0]!.message,
						issues: proj.issues,
					}),
				};
			const vec = leafSums.get(dep.leafId) ?? new Array<number>(d).fill(0);
			const domVec = domainSums.get(dep.domainKey) ?? new Array<number>(d).fill(0);
			for (let c = 0; c < d; c++) {
				const nextLeaf = vec[c]! + proj.value[c]!;
				const nextDom = domVec[c]! + proj.value[c]!;
				if (!Number.isFinite(nextLeaf) || !Number.isFinite(nextDom))
					return {
						ok: false,
						failure: freezeContract({
							ok: false,
							reason: 'numerical-overflow',
							message: `Deposit accumulation overflowed finite range on root ordinal ${root.draw.ordinal}.`,
						}),
					};
				vec[c] = nextLeaf;
				domVec[c] = nextDom;
			}
			leafSums.set(dep.leafId, vec);
			domainSums.set(dep.domainKey, domVec);
		}
		const leafOuters = new Map<string, readonly number[]>();
		for (const [leafId, vec] of leafSums.entries()) {
			const outer = checkedOuterProductUpperTriangle(vec);
			if (!outer.ok)
				return {
					ok: false,
					failure: freezeContract({
						ok: false,
						reason: 'numerical-overflow',
						message: outer.issues[0]!.message,
						issues: outer.issues,
					}),
				};
			leafOuters.set(leafId, outer.value);
		}
		const domainOuters = new Map<string, readonly number[]>();
		for (const [domKey, domVec] of domainSums.entries()) {
			const outer = checkedOuterProductUpperTriangle(domVec);
			if (!outer.ok)
				return {
					ok: false,
					failure: freezeContract({
						ok: false,
						reason: 'numerical-overflow',
						message: outer.issues[0]!.message,
						issues: outer.issues,
					}),
				};
			domainOuters.set(domKey, outer.value);
		}
		items.push({ root, leafSums, leafOuters, domainSums, domainOuters });
	}
	if (seenOrdinals.size !== reservation.count)
		return {
			ok: false,
			failure: freezeContract({
				ok: false,
				reason: 'incomplete-range-coverage',
				message: 'Reserved range did not cover every planned ordinal exactly once.',
			}),
		};
	items.sort((a, b) => a.root.draw.ordinal - b.root.draw.ordinal);
	const encodedPlanKey = encodeCanonicalStringElement(plan.planKey);
	const planKeyHash = hashPlanKeyCached(plan.planKey);
	return {
		ok: true,
		batch: {
			ordered: items,
			digests: items.map((entry) => compactRootDigest(entry.root, encodedPlanKey, planKeyHash)),
			samplingLaw: planned.value.samplingLaw,
		},
	};
}

let cachedPlanKey: string | null = null;
let cachedPlanKeyHash = '';

function hashString128(text: string): string {
	let h1 = 0x811c9dc5;
	let h2 = 0x9e3779b1;
	let h3 = 0x85ebca77;
	let h4 = 0xc2b2ae3d;
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ c, 0x01000193);
		h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
		h3 = Math.imul(h3 ^ (c * 31 + 7), 0xc2b2ae35);
		h4 = Math.imul(h4 ^ (c ^ (i >>> 3)), 0x27d4eb2f);
	}
	return (
		text.length.toString(36) +
		':' +
		(h1 >>> 0).toString(16).padStart(8, '0') +
		(h2 >>> 0).toString(16).padStart(8, '0') +
		(h3 >>> 0).toString(16).padStart(8, '0') +
		(h4 >>> 0).toString(16).padStart(8, '0')
	);
}

function hashPlanKeyCached(planKey: string): string {
	if (cachedPlanKey === planKey) return cachedPlanKeyHash;
	cachedPlanKey = planKey;
	cachedPlanKeyHash = hashString128(planKey);
	return cachedPlanKeyHash;
}

/**
 * Compact 128-bit + length fingerprint of a root's canonicalDigest so
 * `CommittedIntervalRecord.rootDigests` retains O(1) bytes per root without
 * re-hashing the constant 100 KB+ embedded `plan.planKey` on every root.
 */
function compactRootDigest(
	root: ClosedRootRecord,
	encodedPlanKey: string,
	planKeyHash: string,
): string {
	const digest = root.canonicalDigest;
	// Layout from incident-history.ts:
	// `["arr",[["str","g4-closed-root-digest/v1"],<launchKey>,<encodedPlanKey>,<tail>`
	const headerLen = 44 + encodeCanonicalElement(root.launchKey).length + 1;
	const tailStart = headerLen + encodedPlanKey.length;
	if (tailStart < digest.length) {
		return `${planKeyHash}|${hashString128(root.launchKey)}|${hashString128(digest.slice(tailStart))}`;
	}
	return hashString128(digest);
}

export function checkIntervalConflict(
	existingRep: ReplicateState | undefined,
	reservation: RangeReservationHandle,
	digests: readonly string[],
): 'none' | 'idempotent-duplicate' | 'conflicting-duplicate-range' | 'overlapping-committed-range' {
	if (!existingRep) return 'none';
	const rangeStart = reservation.firstOrdinal;
	const rangeEnd = reservation.firstOrdinal + reservation.count;
	for (const iv of existingRep.intervals) {
		const ivEnd = iv.firstOrdinal + iv.count;
		if (iv.firstOrdinal === rangeStart && iv.count === reservation.count) {
			const sameContent =
				iv.sequenceId === reservation.sequenceId &&
				iv.rootDigests.length === digests.length &&
				iv.rootDigests.every((val, idx) => val === digests[idx]);
			return sameContent ? 'idempotent-duplicate' : 'conflicting-duplicate-range';
		}
		if (rangeStart < ivEnd && iv.firstOrdinal < rangeEnd) return 'overlapping-committed-range';
	}
	return 'none';
}

export function stageReplicateTransition(
	existingRep: ReplicateState | undefined,
	reservation: RangeReservationHandle,
	batch: PreparedBatch,
	d: number,
	currentGeneration: number,
	currentProvisional: boolean,
	currentOmittedMassBound: number,
):
	| {
			readonly ok: true;
			readonly apply: (replicates: Map<string, ReplicateState>, repKey: string) => void;
			readonly missCount: number;
			readonly nextGeneration: number;
			readonly nextProvisional: boolean;
			readonly nextOmittedMassBound: number;
	  }
	| { readonly ok: false; readonly failure: RangeCommitResult } {
	const nextGeneration = currentGeneration + 1;
	if (!Number.isSafeInteger(nextGeneration))
		return {
			ok: false,
			failure: freezeContract({
				ok: false,
				reason: 'numerical-overflow',
				message: 'Store generation exceeded safe integer range.',
			}),
		};
	// O(touched) delta staging: only clone entries actually touched by this batch
	// and apply them after ownership commit succeeds. Preserves 100% atomic rollback
	// without O(leaves) Map cloning or O(intervals) array cloning per slice.
	let nextRoots = existingRep?.roots ?? 0;
	let nextMisses = existingRep?.misses ?? 0;
	const touchedLeaves = new Map<string, MomentAccum>();
	const touchedDomains = new Map<string, MomentAccum>();
	const touchedSeqs = new Map<string, { roots: number; misses: number }>();
	const cloneAccum = (acc: MomentAccum): MomentAccum => ({
		sumX: [...acc.sumX],
		sumXX: [...acc.sumXX],
	});
	let missCount = 0;
	let nextProvisional = currentProvisional;
	let nextOmittedMassBound = currentOmittedMassBound;

	for (const { root, leafSums, leafOuters, domainSums, domainOuters } of batch.ordered) {
		nextRoots += 1;
		if (!Number.isSafeInteger(nextRoots))
			return {
				ok: false,
				failure: freezeContract({
					ok: false,
					reason: 'numerical-overflow',
					message: 'Committed root count exceeded safe integer range.',
				}),
			};
		if (root.isAllMiss) {
			nextMisses += 1;
			missCount += 1;
		}
		const seqId = root.draw.sequenceId;
		let seq = touchedSeqs.get(seqId);
		if (!seq) {
			const prior = existingRep?.bySequence.get(seqId);
			seq = prior ? { roots: prior.roots, misses: prior.misses } : { roots: 0, misses: 0 };
			touchedSeqs.set(seqId, seq);
		}
		seq.roots += 1;
		if (!Number.isSafeInteger(seq.roots))
			return {
				ok: false,
				failure: freezeContract({
					ok: false,
					reason: 'numerical-overflow',
					message: 'Sequence root count exceeded safe integer range.',
				}),
			};
		if (root.isAllMiss) seq.misses += 1;

		for (const [leafId, vec] of leafSums.entries()) {
			let leafAcc = touchedLeaves.get(leafId);
			if (!leafAcc) {
				const prior = existingRep?.byLeaf.get(leafId);
				leafAcc = prior ? cloneAccum(prior) : makeAccum(d);
				touchedLeaves.set(leafId, leafAcc);
			}
			if (!addLaunchToAccumChecked(leafAcc, vec, leafOuters.get(leafId)!))
				return {
					ok: false,
					failure: freezeContract({
						ok: false,
						reason: 'numerical-overflow',
						message: `Accumulated leaf moments overflowed finite range on leaf "${leafId}".`,
					}),
				};
		}
		for (const [domKey, domVec] of domainSums.entries()) {
			let domAcc = touchedDomains.get(domKey);
			if (!domAcc) {
				const prior = existingRep?.byDomain.get(domKey);
				domAcc = prior ? cloneAccum(prior) : makeAccum(d);
				touchedDomains.set(domKey, domAcc);
			}
			if (!addLaunchToAccumChecked(domAcc, domVec, domainOuters.get(domKey)!))
				return {
					ok: false,
					failure: freezeContract({
						ok: false,
						reason: 'numerical-overflow',
						message: `Accumulated domain moments overflowed finite range on domain "${domKey}".`,
					}),
				};
		}
		if (root.quality === 'provisional-truncated') {
			nextProvisional = true;
			nextOmittedMassBound += root.omittedMassBound;
			if (!Number.isFinite(nextOmittedMassBound))
				return {
					ok: false,
					failure: freezeContract({
						ok: false,
						reason: 'numerical-overflow',
						message: 'Accumulated omittedMassBound overflowed finite range.',
					}),
				};
		}
	}
	const interval = {
		sequenceId: reservation.sequenceId,
		firstOrdinal: reservation.firstOrdinal,
		count: reservation.count,
		samplingLaw: batch.samplingLaw,
		rootDigests: batch.digests,
	};
	const apply = (replicates: Map<string, ReplicateState>, repKey: string): void => {
		let target = replicates.get(repKey);
		if (!target) {
			target = {
				sourceId: reservation.sourceId,
				replicateId: reservation.replicateId,
				roots: 0,
				misses: 0,
				byDomain: new Map(),
				byLeaf: new Map(),
				bySequence: new Map(),
				intervals: [],
			};
			replicates.set(repKey, target);
		}
		target.roots = nextRoots;
		target.misses = nextMisses;
		for (const [k, v] of touchedSeqs) target.bySequence.set(k, v);
		for (const [k, v] of touchedLeaves) target.byLeaf.set(k, v);
		for (const [k, v] of touchedDomains) target.byDomain.set(k, v);
		target.intervals.push(interval);
	};
	return { ok: true, apply, missCount, nextGeneration, nextProvisional, nextOmittedMassBound };
}
