/**
 * G4 · Authority 4 unit-verified deposit projection, batch preparation,
 * interval conflict checks and complete numerical state-transition staging.
 */
import {
	encodeCanonicalElement,
	encodeCanonicalStringElement,
	encodeCanonicalTuple,
	freezeContract,
	issue,
	isFiniteNumber,
	type ValidationResult,
} from './contract';
import { launchIdentityKey } from './random-coordinates';
import {
	admitClosedRootHistory,
	type BoundIncidentDeposit,
	type ClosedRootRecord,
} from './incident-history';
import { payloadPowerUnit } from './incident-quantity';
import { projection } from '../transport/spectrum';
import { projectSpectralBundle, spectralBundleLanes } from './wavelength-lanes';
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

	const lanes = payload.kind === 'spectral-bundle' ? spectralBundleLanes(payload) : payload.lanes;
	let totalPower = 0;
	for (const lane of lanes) {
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
			for (const lane of lanes) {
				const laneLabel =
					('nodeKey' in lane ? lane.nodeKey : undefined) ?? `${lane.wavelengthNm}nm`;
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
		if (
			payload.kind === 'spectral-bundle' &&
			options.spectralDualMap === projection &&
			dualIndices.length === 3
		) {
			const dual = projectSpectralBundle(payload);
			for (let k = 0; k < 3; k++) out[dualIndices[k]!] = dual[k]! * unitScale;
			if (dual.every((value) => Number.isFinite(value * unitScale)))
				return { ok: true, value: out };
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
		}
		for (const lane of lanes) {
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

export function admitRootForReservation(input: {
	readonly rawRoot: unknown;
	readonly index: number;
	readonly reservation: RangeReservationHandle;
	readonly plan: SamplingPlan;
	readonly planSpec: SamplingPlanSpec;
	readonly config: RawMeasureStoreConfig;
	readonly requireOrderedLaunchIdentity?: boolean;
}):
	| { readonly ok: true; readonly root: ClosedRootRecord }
	| { readonly ok: false; readonly failure: RangeCommitResult } {
	const { rawRoot, index, reservation, plan, planSpec, config } = input;
	const rangeStart = reservation.firstOrdinal;
	const rangeEnd = reservation.firstOrdinal + reservation.count;
	let res: ReturnType<typeof admitClosedRootHistory>;
	try {
		res = admitClosedRootHistory(rawRoot, plan, config.domain, {
			allowBoundedTruncation: config.allowBoundedTruncation,
			unitConversion: config.unitConversion,
		});
	} catch (err) {
		return {
			ok: false,
			failure: freezeContract({
				ok: false,
				reason: 'invalid-root-history',
				message: `Root at index ${index} threw: ${err instanceof Error ? err.message : String(err)}`,
			}),
		};
	}
	if (!res.ok)
		return {
			ok: false,
			failure: freezeContract({
				ok: false,
				reason: 'invalid-root-history',
				message: `Root at index ${index} failed closure validation (${res.issues[0]?.code ?? 'unknown'} at ${res.issues[0]?.path ?? '$'}: ${res.issues[0]?.message ?? ''}).`,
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
	if (input.requireOrderedLaunchIdentity) {
		const expectedKey = launchIdentityKey({
			measurementEpoch: planSpec.measurementEpoch,
			sourceId: reservation.sourceId,
			replicateId: reservation.replicateId,
			ordinal: root.draw.ordinal,
		});
		if (
			root.launchKey !== expectedKey ||
			root.draw.launchKey !== expectedKey ||
			root.draw.identity.measurementEpoch !== planSpec.measurementEpoch ||
			root.draw.identity.sourceId !== reservation.sourceId ||
			root.draw.identity.replicateId !== reservation.replicateId ||
			root.draw.identity.ordinal !== root.draw.ordinal ||
			root.planKey !== plan.planKey ||
			root.draw.snapshotKey !== planSpec.snapshotKey
		)
			return {
				ok: false,
				failure: freezeContract({
					ok: false,
					reason: 'launch-identity-mismatch',
					message: `Root at index ${index} does not satisfy exact launchIdentityKey equality for (measurementEpoch, source, replicate, ordinal).`,
				}),
			};
	}
	return { ok: true, root };
}

export function projectRootToPreparedItem(
	root: ClosedRootRecord,
	planSpec: SamplingPlanSpec,
	layout: BasisLayout,
	targetSourceUnits: SourceUnits,
	config: RawMeasureStoreConfig,
):
	| { readonly ok: true; readonly item: PreparedRootItem }
	| { readonly ok: false; readonly failure: RangeCommitResult } {
	const d = layout.dimension;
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
	return { ok: true, item: { root, leafSums, leafOuters, domainSums, domainOuters } };
}

export function prepareAndValidateBatch(
	reservation: RangeReservationHandle,
	rawRoots: readonly unknown[],
	plan: SamplingPlan,
	planSpec: SamplingPlanSpec,
	layout: BasisLayout,
	targetSourceUnits: SourceUnits,
	config: RawMeasureStoreConfig,
	options?: { readonly requireOrderedLaunchIdentity?: boolean },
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
	const seenOrdinals = new Set<number>();
	const seenLaunchKeys = new Set<string>();
	const items: PreparedRootItem[] = [];

	for (let i = 0; i < rawRoots.length; i++) {
		let rawRoot: unknown;
		try {
			rawRoot = rawRoots[i];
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
		const admitted = admitRootForReservation({
			rawRoot,
			index: i,
			reservation,
			plan,
			planSpec,
			config,
			requireOrderedLaunchIdentity: options?.requireOrderedLaunchIdentity === true,
		});
		if (!admitted.ok) return { ok: false, failure: admitted.failure };
		const root = admitted.root;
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
		const projected = projectRootToPreparedItem(root, planSpec, layout, targetSourceUnits, config);
		if (!projected.ok) return { ok: false, failure: projected.failure };
		items.push(projected.item);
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
	const planContext = createPlanKeyDigestContext(plan.planKey);
	return {
		ok: true,
		batch: {
			ordered: items,
			digests: items.map((entry) => compactRootDigest(entry.root, planContext)),
			samplingLaw: planned.value.samplingLaw,
		},
	};
}

/** Initial 128-bit chain state for one ordered 256-root block. */
export function createOrderedDigestChain(
	sequenceId: string,
	firstOrdinal: number,
	count: number,
): string {
	return hashString128(
		encodeCanonicalTuple(['g4-ordered-block/v1', sequenceId, firstOrdinal, count]),
	);
}

export function extendOrderedDigestChain(chain: string, digest: string): string {
	return hashString128(`${chain}|${digest}`);
}

/**
 * O(1)-per-block summary from ordered prepared roots: chained root digest,
 * miss/provisional counts and omitted-mass bound. Roots must already be sorted
 * by ordinal; the chain preserves that exact order.
 */
export function summarizeOrderedPreparedBlock(
	items: readonly PreparedRootItem[],
	digests: readonly string[],
	sequenceId: string,
	firstOrdinal: number,
	count: number,
): {
	readonly digestChain: string;
	readonly missCount: number;
	readonly provisionalCount: number;
	readonly omittedMassBound: number;
} {
	let chain = createOrderedDigestChain(sequenceId, firstOrdinal, count);
	let missCount = 0;
	let provisionalCount = 0;
	let omittedMassBound = 0;
	for (let i = 0; i < items.length; i++) {
		const root = items[i]!.root;
		chain = extendOrderedDigestChain(chain, digests[i]!);
		if (root.isAllMiss) missCount += 1;
		if (root.quality === 'provisional-truncated') {
			provisionalCount += 1;
			omittedMassBound += root.omittedMassBound;
		}
	}
	return freezeContract({ digestChain: chain, missCount, provisionalCount, omittedMassBound });
}

/** Verify ordered batch roots are strictly consecutive from the reserved range start. */
export function orderedItemsCoverReservation(
	items: readonly PreparedRootItem[],
	reservation: RangeReservationHandle,
): boolean {
	if (items.length !== reservation.count) return false;
	for (let i = 0; i < items.length; i++) {
		if (items[i]!.root.draw.ordinal !== reservation.firstOrdinal + i) return false;
	}
	return true;
}

/**
 * Exact canonical prefix of `ClosedRootRecord.canonicalDigest`
 * (`joinCanonicalTuple` over `g4-closed-root-digest/v1`, `launchKey`, plan key,
 * proposal id, deposits, sinks; see `incident-history.ts`). Includes the comma
 * that follows the version element; the launch-key element comes next.
 */
export const CLOSED_ROOT_DIGEST_PREFIX = `["arr",[${encodeCanonicalElement('g4-closed-root-digest/v1')},`;

const ROTL = (x: number, r: number): number => (x << r) | (x >>> (32 - r));

function fmix32(h: number): number {
	h ^= h >>> 16;
	h = Math.imul(h, 0x85ebca6b);
	h ^= h >>> 13;
	h = Math.imul(h, 0xc2b2ae35);
	h ^= h >>> 16;
	return h >>> 0;
}

/**
 * 128-bit non-cryptographic fingerprint: four Murmur3-style lanes (distinct
 * seeds and block constants) over UTF-16 code units, then the Murmur3_x86_128
 * finalization (length fold-in, cross-lane adds, `fmix32` per lane) so every
 * input bit avalanches into every output bit. Rendered as `<length>:<32 hex>`.
 *
 * Collision assumption for `CommittedIntervalRecord.rootDigests`: digests are
 * compared only pairwise, position by position, between two commits of the
 * *same* (source, replicate, sequence, ordinal range), never searched across a
 * population. A false `idempotent-duplicate` therefore needs a collision for one
 * specific pair of distinct payloads. Inputs are honest, non-adversarial
 * canonical encodings, so we assume lane outputs behave as independent uniform
 * 32-bit values (<= 2^-128 per compared pair; the length prefix and the
 * per-segment structure below only reduce it further). This is not collision
 * resistant against an adversary and must not be used for authentication.
 */
export function hashString128(text: string): string {
	const hasher = new String128Hasher();
	hasher.update(text);
	return hasher.digest();
}

/** Incremental `hashString128`: any split of a text gives that text's hash. */
export class String128Hasher {
	private h1 = 0x811c9dc5 | 0;
	private h2 = 0x9e3779b1 | 0;
	private h3 = 0x85ebca77 | 0;
	private h4 = 0xc2b2ae3d | 0;
	private length = 0;

	update(text: string): void {
		let { h1, h2, h3, h4 } = this;
		for (let i = 0; i < text.length; i++) {
			const c = text.charCodeAt(i);
			h1 ^= Math.imul(ROTL(Math.imul(c, 0x239b961b), 15), 0xab0e9789);
			h1 = (Math.imul(ROTL(h1, 19), 5) + 0x561ccd1b) | 0;
			h2 ^= Math.imul(ROTL(Math.imul(c, 0xab0e9789), 16), 0x38b34ae5);
			h2 = (Math.imul(ROTL(h2, 17), 5) + 0x0bcaa747) | 0;
			h3 ^= Math.imul(ROTL(Math.imul(c, 0x38b34ae5), 17), 0xa1e38b93);
			h3 = (Math.imul(ROTL(h3, 15), 5) + 0x96cd1c35) | 0;
			h4 ^= Math.imul(ROTL(Math.imul(c, 0xa1e38b93), 18), 0x239b961b);
			h4 = (Math.imul(ROTL(h4, 13), 5) + 0x32ac3b17) | 0;
		}
		this.h1 = h1;
		this.h2 = h2;
		this.h3 = h3;
		this.h4 = h4;
		this.length += text.length;
	}

	digest(): string {
		let { h1, h2, h3, h4 } = this;
		const n = this.length | 0;
		h1 ^= n;
		h2 ^= n;
		h3 ^= n;
		h4 ^= n;
		h1 = (h1 + h2 + h3 + h4) | 0;
		h2 = (h2 + h1) | 0;
		h3 = (h3 + h1) | 0;
		h4 = (h4 + h1) | 0;
		h1 = fmix32(h1);
		h2 = fmix32(h2);
		h3 = fmix32(h3);
		h4 = fmix32(h4);
		h1 = (h1 + h2 + h3 + h4) | 0;
		h2 = (h2 + h1) | 0;
		h3 = (h3 + h1) | 0;
		h4 = (h4 + h1) | 0;
		return (
			this.length.toString(36) +
			':' +
			(h1 >>> 0).toString(16).padStart(8, '0') +
			(h2 >>> 0).toString(16).padStart(8, '0') +
			(h3 >>> 0).toString(16).padStart(8, '0') +
			(h4 >>> 0).toString(16).padStart(8, '0')
		);
	}
}

/** Characters hashed between two pauses. */
const DIGEST_STEP = 32_768;

/** The 128-bit digest of a long text, in small steps. */
export function* digest128Steps(text: string): Generator<void, string, void> {
	const hasher = new String128Hasher();
	for (let at = 0; at < text.length; at += DIGEST_STEP) {
		yield;
		hasher.update(text.slice(at, at + DIGEST_STEP));
	}
	return hasher.digest();
}

/** Rows encoded between two pauses. */
const ROW_STEP = 256;

/**
 * The 128-bit digest of `encodeCanonicalTuple([...head, ...tables])`, in small steps. The text
 * of a large table is never held: every cell and face of a scene is megabytes.
 */
export function* digestCanonicalTablesSteps(
	head: readonly unknown[],
	tables: readonly { readonly count: number; readonly row: (index: number) => unknown }[],
): Generator<void, string, void> {
	const hasher = new String128Hasher();
	hasher.update('["arr",[');
	hasher.update(head.map(encodeCanonicalElement).join(','));
	for (const [t, { count, row }] of tables.entries()) {
		hasher.update(head.length + t > 0 ? ',["arr",[' : '["arr",[');
		for (let i = 0; i < count; i++) {
			if (i % ROW_STEP === 0) yield;
			hasher.update((i > 0 ? ',' : '') + encodeCanonicalElement(row(i)));
		}
		hasher.update(']]');
	}
	hasher.update(']]');
	return hasher.digest();
}

/** Plan-key encoding and fingerprint, computed once per distinct plan key. */
export type PlanKeyDigestContext = {
	readonly planKey: string;
	readonly encoded: string;
	readonly hash: string;
};

/** Sources take turns, each with its own plan, so one entry would be rebuilt at every turn. */
const PLAN_CONTEXTS: PlanKeyDigestContext[] = [];
const PLAN_CONTEXT_LIMIT = 8;

const knownPlanContext = (planKey: string): PlanKeyDigestContext | undefined =>
	PLAN_CONTEXTS.find((known) => known.planKey === planKey);

function keepPlanContext(context: PlanKeyDigestContext): PlanKeyDigestContext {
	if (PLAN_CONTEXTS.length >= PLAN_CONTEXT_LIMIT) PLAN_CONTEXTS.shift();
	PLAN_CONTEXTS.push(context);
	return context;
}

export function createPlanKeyDigestContext(planKey: string): PlanKeyDigestContext {
	const known = knownPlanContext(planKey);
	if (known) return known;
	const encoded = encodeCanonicalStringElement(planKey);
	return keepPlanContext({ planKey, encoded, hash: hashString128(encoded) });
}

/** `createPlanKeyDigestContext` in small steps, before the first range needs it. */
export function* primePlanKeyDigestSteps(planKey: string): Generator<void, void, void> {
	if (knownPlanContext(planKey)) return;
	const encoded = encodeCanonicalStringElement(planKey);
	keepPlanContext({ planKey, encoded, hash: yield* digest128Steps(encoded) });
}

const BOUNDARY_SAMPLE = 64;

/** Index one past the closing `"]` of a `["str","…"]` element starting at `start`, or -1. */
function scanStringElementEnd(digest: string, start: number): number {
	const head = '["str","';
	if (!digest.startsWith(head, start)) return -1;
	for (let i = start + head.length; i < digest.length; i++) {
		const ch = digest.charCodeAt(i);
		if (ch === 0x5c /* \ */) {
			i += 1;
		} else if (ch === 0x22 /* " */) {
			return digest.charCodeAt(i + 1) === 0x5d /* ] */ ? i + 2 : -1;
		}
	}
	return -1;
}

function segmentedDigest(launchElement: string, planHash: string, tail: string): string {
	return `${planHash}|${hashString128(launchElement)}|${hashString128(tail)}`;
}

/**
 * Compact 128-bit-per-segment fingerprint of a root's `canonicalDigest`, so
 * `CommittedIntervalRecord.rootDigests` retains O(1) bytes per root without
 * re-hashing the constant 100 KB+ embedded plan key on every root.
 *
 * The digest is the segment triple `<plan>|<launchKey>|<tail>` where each part is
 * `hashString128` of the canonical launch-key element, the canonical plan-key
 * element and everything after the plan-key element's trailing comma (proposal,
 * deposits, sinks). Two derivations produce the identical result:
 *
 * - fast path: the plan-key hash is cached and the segment boundaries are
 *   *validated*, not assumed: exact prefix, exact launch-key element, comma, the
 *   plan-key element's first and last {@link BOUNDARY_SAMPLE} characters at the
 *   expected offsets, `root.planKey === ctx.planKey` (the full plan key is bound
 *   by the reservation/plan admission), and a following comma;
 * - fallback: when any check fails the digest is segmented by an escape-aware
 *   scan (O(plan key), no cache). A digest that is not a closed-root tuple at
 *   all is hashed whole under a `raw:` tag, which cannot collide with a triple.
 */
export function compactRootDigest(
	root: Pick<ClosedRootRecord, 'canonicalDigest' | 'launchKey' | 'planKey'>,
	plan: PlanKeyDigestContext,
): string {
	const digest = root.canonicalDigest;
	const launchElement = encodeCanonicalElement(root.launchKey);
	const planStart = CLOSED_ROOT_DIGEST_PREFIX.length + launchElement.length + 1;
	const tailStart = planStart + plan.encoded.length + 1;
	const enc = plan.encoded;
	const sample = Math.min(BOUNDARY_SAMPLE, enc.length);
	if (
		root.planKey === plan.planKey &&
		tailStart <= digest.length &&
		digest.startsWith(CLOSED_ROOT_DIGEST_PREFIX) &&
		digest.startsWith(launchElement, CLOSED_ROOT_DIGEST_PREFIX.length) &&
		digest.charCodeAt(planStart - 1) === 0x2c &&
		digest.startsWith(enc.slice(0, sample), planStart) &&
		digest.startsWith(enc.slice(enc.length - sample), tailStart - 1 - sample) &&
		digest.charCodeAt(tailStart - 1) === 0x2c
	) {
		return segmentedDigest(launchElement, plan.hash, digest.slice(tailStart));
	}
	return compactRootDigestFromText(digest);
}

/** Cache-free segmentation of a canonical digest string (the fallback and test oracle). */
export function compactRootDigestFromText(digest: string): string {
	const launchStart = CLOSED_ROOT_DIGEST_PREFIX.length;
	if (digest.startsWith(CLOSED_ROOT_DIGEST_PREFIX)) {
		const launchEnd = scanStringElementEnd(digest, launchStart);
		if (launchEnd > 0 && digest.charCodeAt(launchEnd) === 0x2c) {
			const planEnd = scanStringElementEnd(digest, launchEnd + 1);
			if (planEnd > 0 && digest.charCodeAt(planEnd) === 0x2c) {
				return segmentedDigest(
					digest.slice(launchStart, launchEnd),
					hashString128(digest.slice(launchEnd + 1, planEnd)),
					digest.slice(planEnd + 1),
				);
			}
		}
	}
	return `raw:${hashString128(digest)}`;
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
