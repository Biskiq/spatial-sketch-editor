/**
 * G4 · Authority 1: Accepted domain and half-open support resolution.
 */
import {
	assertValid,
	encodeCanonicalTuple,
	freezeContract,
	isFrozenContract,
	isNonEmptyString,
	resultOf,
	type ValidationIssue,
} from './contract';
import { drainSteps } from '../optics/cooperative';
import {
	chartKeyOfLeaf,
	DOMAIN_STEP_LEAVES,
	validateDomainPartition,
	validateDomainPartitionSteps,
} from './domain-validation';
import { createRecentWeakMap } from './recent-weak-map';
import {
	acceptedSnapshotKey,
	readAcceptedSnapshot,
	type AcceptedSnapshot,
	type ParticipantTransform,
} from './snapshot';
import {
	IMPLICIT_MATERIAL_GROUP,
	readSurfaceAddress,
	resolveHalfOpenScoreTie,
	surfaceAddressKey,
	validateScoreTieIntervals,
	validateSurfaceAddress,
	validateSurfaceFrame,
	type ScoreTieInterval,
	type SurfaceAddress,
	type SurfaceChart,
	type SurfaceFrame,
	type SurfaceSide,
} from './surface-address';
import {
	getSupportIndexBoundPartition,
	isRegisteredSupportIndex,
	type SupportIndex,
	type SupportIndexQuery,
	type SupportIndexResolution,
} from './support-index';

export {
	IMPLICIT_MATERIAL_GROUP,
	readSurfaceAddress,
	resolveHalfOpenScoreTie,
	surfaceAddressKey,
	validateDomainPartition,
	validateScoreTieIntervals,
	validateSurfaceAddress,
	validateSurfaceFrame,
	type ScoreTieInterval,
	type SurfaceAddress,
	type SurfaceChart,
	type SurfaceFrame,
	type SurfaceSide,
};

export type SupportCoverageStatus = 'supported' | 'unavailable' | 'excluded' | 'uncertain';

export type SupportRectBounds = {
	readonly uMin: number;
	readonly uMax: number;
	readonly vMin: number;
	readonly vMax: number;
};

export type LeafChartDomain =
	| { readonly kind: 's1-chart'; readonly chartId: string }
	| {
			readonly kind: 'triangle-barycentric';
			readonly activeRange: number;
			readonly group: number;
			readonly triangle: number;
	  };

export type DomainLeaf = {
	readonly leafId: string;
	readonly domainKey: string;
	readonly occurrencePath: string;
	readonly meshRevision: string;
	readonly side: SurfaceSide;
	readonly component: string;
	readonly chart: LeafChartDomain;
	readonly bounds: SupportRectBounds;
	readonly geometricAreaM2: number;
	readonly coveredAreaM2: number;
	readonly supportErrorM2: number;
	readonly coverageStatus: SupportCoverageStatus;
};

export type DomainPartition = {
	readonly identityVersion: 1;
	readonly partitionGeneration: string;
	readonly snapshotKey: string;
	readonly coverageRevision: string;
	readonly contactRevision: string;
	readonly leaves: readonly DomainLeaf[];
};

export type ResolvedSupport = {
	readonly partitionGeneration: string;
	readonly snapshotKey: string;
	readonly domainKey: string;
	readonly leafId: string;
	readonly coveredAreaM2: number;
	readonly geometricAreaM2: number;
	readonly supportErrorM2: number;
	readonly coverageStatus: 'supported';
	readonly coverageRevision: string;
	readonly contactRevision: string;
};

export type SupportResolutionResult =
	| { readonly ok: true; readonly support: ResolvedSupport }
	| {
			readonly ok: false;
			readonly reason:
				| 'invalid-address'
				| 'unknown-participant'
				| 'mesh-revision-mismatch'
				| 'parity-mismatch'
				| 'coverage-revision-mismatch'
				| 'stale-partition-generation'
				| 'ambiguous-domain'
				| 'outside-domain-support'
				| 'unknown-leaf'
				| 'ineligible-support'
				| 'context-mismatch'
				| 'owner-mismatch'
				| 'invalid-query'
				| 'invalid-surface-address';
			readonly message: string;
			readonly leafId?: string;
			readonly coverageStatus?: SupportCoverageStatus;
			readonly issues?: readonly ValidationIssue[];
	  };

export type AcceptedDomain = {
	readonly contract: 'g4-accepted-domain/v1';
	readonly snapshotKey: string;
	readonly partitionGeneration: string;
	getSnapshot(): AcceptedSnapshot;
	listLeaves(): readonly DomainLeaf[];
	listLeafIds(): readonly string[];
	listDomainKeys(): readonly string[];
	resolvePoint(
		address: unknown,
		domainKey?: string,
		expectedPartitionGeneration?: string,
	): SupportResolutionResult;
	resolveLeaf(leafId: string, expectedPartitionGeneration?: string): SupportResolutionResult;
};

type DomainRecord = {
	readonly snapshot: AcceptedSnapshot;
	readonly snapshotKey: string;
	readonly partition: DomainPartition;
	readonly participantsByPath: ReadonlyMap<string, ParticipantTransform>;
	readonly leavesById: ReadonlyMap<string, DomainLeaf>;
	readonly domainKeys: readonly string[];
	/** One frozen result per leaf; the partition never changes. */
	readonly resultsByLeaf: Map<DomainLeaf, SupportResolutionResult>;
};

const REGISTERED_DOMAINS = new WeakMap<AcceptedDomain, DomainRecord>();

export type DomainSupportDiagnostic = {
	readonly reason: string;
	readonly message: string;
};

export type DomainSupportRegistration = {
	readonly indexes: readonly SupportIndex[];
	readonly indexByContext: ReadonlyMap<string, readonly SupportIndex[]>;
	readonly diagnostics: readonly DomainSupportDiagnostic[];
};

/** Keys of the surfaces hit lately: every deposit asks for one, and a room has few surfaces. */
const RECENT_CONTEXT_KEYS: { readonly parts: readonly string[]; readonly key: string }[] = [];
const RECENT_CONTEXT_LIMIT = 8;

function supportContextKey(
	domainKey: string,
	occurrencePath: string,
	meshRevision: string,
	side: string,
	component: string,
	chartId: string,
): string {
	const parts = [domainKey, occurrencePath, meshRevision, side, component, chartId];
	const known = RECENT_CONTEXT_KEYS.find((entry) =>
		entry.parts.every((part, index) => part === parts[index]),
	);
	if (known) return known.key;
	const key = encodeCanonicalTuple(parts);
	if (RECENT_CONTEXT_KEYS.length >= RECENT_CONTEXT_LIMIT) RECENT_CONTEXT_KEYS.shift();
	RECENT_CONTEXT_KEYS.push({ parts, key });
	return key;
}

export type DomainSupportResolution =
	| SupportIndexResolution
	| {
			readonly ok: false;
			readonly reason: 'unregistered-domain' | 'no-support-index';
			readonly message: string;
	  };

const REGISTERED_DOMAIN_SUPPORT = new WeakMap<AcceptedDomain, DomainSupportRegistration>();

export function isRegisteredAcceptedDomain(value: unknown): value is AcceptedDomain {
	return (
		typeof value === 'object' && value !== null && REGISTERED_DOMAINS.has(value as AcceptedDomain)
	);
}

export function getRegisteredDomainSnapshot(domain: AcceptedDomain): AcceptedSnapshot | null {
	return REGISTERED_DOMAINS.get(domain)?.snapshot ?? null;
}

function chartKeyOfAddress(address: SurfaceAddress, domainKey: string): string {
	if (address.chart.kind === 's1-chart')
		return encodeCanonicalTuple([
			domainKey,
			address.occurrencePath,
			address.side,
			address.component,
			's1-chart',
			address.chart.chartId,
		]);
	return encodeCanonicalTuple([
		domainKey,
		address.occurrencePath,
		address.side,
		address.component,
		'triangle-barycentric',
		address.activeRange,
		address.group,
		address.triangle,
	]);
}

function buildResolvedLeafResult(leaf: DomainLeaf, record: DomainRecord): SupportResolutionResult {
	let result = record.resultsByLeaf.get(leaf);
	if (!result) {
		result = describeResolvedLeaf(leaf, record);
		record.resultsByLeaf.set(leaf, result);
	}
	return result;
}

function describeResolvedLeaf(leaf: DomainLeaf, record: DomainRecord): SupportResolutionResult {
	if (leaf.coverageStatus !== 'supported' || !(leaf.coveredAreaM2 > 0)) {
		return freezeContract({
			ok: false,
			reason: 'ineligible-support',
			leafId: leaf.leafId,
			coverageStatus: leaf.coverageStatus,
			message: `Leaf ${leaf.leafId} is ${leaf.coverageStatus} (area=${leaf.coveredAreaM2}) and cannot form a density.`,
		});
	}
	return freezeContract({
		ok: true,
		support: {
			partitionGeneration: record.partition.partitionGeneration,
			snapshotKey: record.snapshotKey,
			domainKey: leaf.domainKey,
			leafId: leaf.leafId,
			coveredAreaM2: leaf.coveredAreaM2,
			geometricAreaM2: leaf.geometricAreaM2,
			supportErrorM2: leaf.supportErrorM2,
			coverageStatus: 'supported',
			coverageRevision: record.partition.coverageRevision,
			contactRevision: record.partition.contactRevision,
		},
	});
}

type AcceptedDomainOptions = { readonly supportIndexes?: readonly SupportIndex[] };

export function createAcceptedDomain(
	snapshotInput: AcceptedSnapshot,
	partitionInput: DomainPartition,
	options?: AcceptedDomainOptions,
): AcceptedDomain {
	return drainSteps(acceptedDomainSteps(snapshotInput, partitionInput, options));
}

/**
 * `createAcceptedDomain`, pausing every few leaves: a few thousand leaves take tens of
 * milliseconds. The caller must not change the partition until the last step.
 */
export function* acceptedDomainSteps(
	snapshotInput: AcceptedSnapshot,
	partitionInput: DomainPartition,
	options?: AcceptedDomainOptions,
): Generator<void, AcceptedDomain, void> {
	const snapshot = freezeContract(
		assertValid('AcceptedSnapshot', readAcceptedSnapshot(snapshotInput)),
	);
	const partitionIssues = yield* validateDomainPartitionSteps(partitionInput, snapshot);
	const validated = assertValid(
		'DomainPartition',
		resultOf<DomainPartition>(partitionIssues, partitionInput),
	);
	const leaves: DomainLeaf[] = [];
	for (const leaf of validated.leaves) {
		leaves.push(freezeContract(leaf));
		if (leaves.length % DOMAIN_STEP_LEAVES === 0) yield;
	}
	const partition = freezeContract({ ...validated, leaves });
	yield;
	const snapshotKey = acceptedSnapshotKey(snapshot);
	const participantsByPath = new Map(snapshot.participants.map((p) => [p.path, p]));
	const leavesById = new Map(partition.leaves.map((leaf) => [leaf.leafId, leaf]));
	const leavesByChart = new Map<string, DomainLeaf[]>();
	const domainKeySet = new Set<string>();
	let charted = 0;
	for (const leaf of partition.leaves) {
		if (++charted % DOMAIN_STEP_LEAVES === 0) yield;
		domainKeySet.add(leaf.domainKey);
		const key = chartKeyOfLeaf(leaf);
		const list = leavesByChart.get(key) ?? [];
		list.push(leaf);
		leavesByChart.set(key, list);
	}
	const domainKeys = Object.freeze([...domainKeySet].sort());
	const record: DomainRecord = {
		snapshot,
		snapshotKey,
		partition,
		participantsByPath,
		leavesById,
		domainKeys,
		resultsByLeaf: new Map(),
	};
	const frozenLeaves = freezeContract([...partition.leaves]);
	const frozenLeafIds = freezeContract(partition.leaves.map((leaf) => leaf.leafId));
	const frozenDomainKeys = freezeContract([...domainKeys]);
	// The walk, its admission and the store each resolve the same deposit. A frozen
	// address resolves to the same leaf until another support index is attached.
	const resolvedAddresses = createRecentWeakMap<
		object,
		{
			readonly domainKey: string | undefined;
			readonly support: DomainSupportRegistration | undefined;
			readonly result: SupportResolutionResult;
		}
	>();

	const locate = (rawAddress: unknown, domainKey?: string): SupportResolutionResult => {
		const addrResult = readSurfaceAddress(rawAddress);
		if (!addrResult.ok)
			return freezeContract({
				ok: false,
				reason: 'invalid-address',
				message: 'Surface address failed validation.',
				issues: addrResult.issues,
			});
		const address = addrResult.value;
		const participant = record.participantsByPath.get(address.occurrencePath);
		if (!participant)
			return freezeContract({
				ok: false,
				reason: 'unknown-participant',
				message: `Occurrence ${address.occurrencePath} is not in the accepted snapshot.`,
			});
		if (address.meshRevision !== participant.meshRevision)
			return freezeContract({
				ok: false,
				reason: 'mesh-revision-mismatch',
				message: `Mesh revision ${address.meshRevision} disagrees with accepted ${participant.meshRevision}.`,
			});
		if (address.parity !== participant.parity)
			return freezeContract({
				ok: false,
				reason: 'parity-mismatch',
				message: 'Surface address parity disagrees with accepted participant transform parity.',
			});
		if (address.coverageRevision !== record.partition.coverageRevision)
			return freezeContract({
				ok: false,
				reason: 'coverage-revision-mismatch',
				message: `Coverage revision ${address.coverageRevision} disagrees with partition ${record.partition.coverageRevision}.`,
			});
		let resolvedDomain = domainKey;
		if (resolvedDomain === undefined) {
			if (record.domainKeys.length !== 1)
				return freezeContract({
					ok: false,
					reason: 'ambiguous-domain',
					message: 'Domain key is required when partition spans multiple domains.',
				});
			resolvedDomain = record.domainKeys[0]!;
		} else if (!record.domainKeys.includes(resolvedDomain)) {
			return freezeContract({
				ok: false,
				reason: 'outside-domain-support',
				message: `Domain ${resolvedDomain} does not exist in partition.`,
			});
		}
		const u = address.chart.kind === 's1-chart' ? address.chart.u : address.chart.barycentric[0];
		const v = address.chart.kind === 's1-chart' ? address.chart.v : address.chart.barycentric[1];
		// WS6 support consumer: when the domain has a support index bound to
		// this address's chart/occurrence context, resolution is authoritative
		// from the index. The rectangle scan is only the legacy fallback for
		// domains without a matching attached index.
		const leafAtPoint = (): DomainLeaf | undefined =>
			(leavesByChart.get(chartKeyOfAddress(address, resolvedDomain)) ?? []).find(
				(leaf) =>
					u >= leaf.bounds.uMin &&
					u < leaf.bounds.uMax &&
					v >= leaf.bounds.vMin &&
					v < leaf.bounds.vMax,
			);
		const addressChart = address.chart;
		const supportChartId =
			addressChart.kind === 's1-chart'
				? addressChart.chartId
				: `triangle-barycentric:${address.activeRange}:${address.group}:${address.triangle}`;
		const matching =
			REGISTERED_DOMAIN_SUPPORT.get(handle)?.indexByContext.get(
				supportContextKey(
					resolvedDomain,
					address.occurrencePath,
					address.meshRevision,
					address.side,
					address.component,
					supportChartId,
				),
			) ?? [];
		if (matching.length > 0) {
			let lastFailure: SupportResolutionResult | null = null;
			for (const index of matching) {
				const resolved = index.resolveSurfaceAddress(address, {
					expectedPartitionGeneration: index.partitionGeneration,
				});
				if (resolved.ok) {
					const pieceId = resolved.leaf.pieces.find((piece) =>
						record.leavesById.has(piece.pieceId),
					)?.pieceId;
					const leaf =
						(pieceId ? record.leavesById.get(pieceId) : undefined) ??
						record.leavesById.get(resolved.leaf.cellId);
					if (leaf) return buildResolvedLeafResult(leaf, record);
					lastFailure = freezeContract({
						ok: false,
						reason: 'unknown-leaf' as const,
						leafId: resolved.cellId,
						message: `Support index resolved a leaf that is not present in partition ${record.partition.partitionGeneration}.`,
					});
					continue;
				}
				lastFailure = freezeContract({
					ok: false,
					reason: resolved.reason,
					message: resolved.message,
					...(resolved.issues ? { issues: resolved.issues } : {}),
				});
			}
			// Inside a known leaf's box but off its certified coverage. With exact
			// coverage this is surface the receiver partition removed on purpose
			// (hidden under a resting solid, or past an authored edge), the same
			// exclusion as a gap between leaves. With bounded coverage (alpha cutout)
			// the hit itself is the evidence of support, so the leaf keeps it. A point
			// in no leaf stays failed correspondence.
			if (lastFailure === null || lastFailure.reason === 'outside-domain-support') {
				const leaf = leafAtPoint();
				if (leaf)
					return leaf.supportErrorM2 > 0
						? buildResolvedLeafResult(leaf, record)
						: freezeContract({
								ok: false,
								reason: 'ineligible-support',
								leafId: leaf.leafId,
								coverageStatus: 'excluded',
								message: `Point lies in leaf ${leaf.leafId} outside its certified coverage.`,
							});
			}
			return freezeContract(
				lastFailure ?? {
					ok: false,
					reason: 'outside-domain-support',
					message: 'Point lies outside certified support coverage.',
				},
			);
		}
		const matched = leafAtPoint();
		if (!matched)
			return freezeContract({
				ok: false,
				reason: 'outside-domain-support',
				message: 'Surface point falls outside every half-open leaf in the target domain.',
			});
		return buildResolvedLeafResult(matched, record);
	};

	const handle: AcceptedDomain = Object.freeze({
		contract: 'g4-accepted-domain/v1',
		snapshotKey,
		partitionGeneration: partition.partitionGeneration,
		getSnapshot: () => record.snapshot,
		listLeaves: () => frozenLeaves,
		listLeafIds: () => frozenLeafIds,
		listDomainKeys: () => frozenDomainKeys,
		resolveLeaf(leafId: string, expectedPartitionGeneration?: string): SupportResolutionResult {
			if (
				expectedPartitionGeneration !== undefined &&
				expectedPartitionGeneration !== record.partition.partitionGeneration
			)
				return freezeContract({
					ok: false,
					reason: 'stale-partition-generation',
					message: `Expected partition generation ${expectedPartitionGeneration}, got ${record.partition.partitionGeneration}.`,
				});
			if (!isNonEmptyString(leafId))
				return freezeContract({
					ok: false,
					reason: 'unknown-leaf',
					message: 'Leaf id must be nonempty.',
				});
			const leaf = record.leavesById.get(leafId);
			if (!leaf)
				return freezeContract({
					ok: false,
					reason: 'unknown-leaf',
					leafId,
					message: `Leaf ${leafId} is not present in partition ${record.partition.partitionGeneration}.`,
				});
			return buildResolvedLeafResult(leaf, record);
		},
		resolvePoint(
			rawAddress: unknown,
			domainKey?: string,
			expectedPartitionGeneration?: string,
		): SupportResolutionResult {
			if (
				expectedPartitionGeneration !== undefined &&
				expectedPartitionGeneration !== record.partition.partitionGeneration
			)
				return freezeContract({
					ok: false,
					reason: 'stale-partition-generation',
					message: `Expected partition generation ${expectedPartitionGeneration}, got ${record.partition.partitionGeneration}.`,
				});
			if (!isFrozenContract(rawAddress)) return locate(rawAddress, domainKey);
			const support = REGISTERED_DOMAIN_SUPPORT.get(handle);
			const known = resolvedAddresses.get(rawAddress);
			if (known && known.domainKey === domainKey && known.support === support) return known.result;
			const result = locate(rawAddress, domainKey);
			resolvedAddresses.set(rawAddress, { domainKey, support, result });
			return result;
		},
	});
	REGISTERED_DOMAINS.set(handle, record);
	if (options?.supportIndexes && options.supportIndexes.length > 0)
		yield* domainSupportSteps(handle, options.supportIndexes);
	return handle;
}

/**
 * Attach WS6 support indexes to a registered accepted domain. Indexes bound to
 * a different partition generation are refused as diagnostics, never attached.
 */
export function attachDomainSupportIndexes(
	domain: AcceptedDomain,
	indexes: readonly SupportIndex[],
): DomainSupportRegistration | null {
	return drainSteps(domainSupportSteps(domain, indexes));
}

function* domainSupportSteps(
	domain: AcceptedDomain,
	indexes: readonly SupportIndex[],
): Generator<void, DomainSupportRegistration | null, void> {
	if (!isRegisteredAcceptedDomain(domain)) return null;
	const existing = REGISTERED_DOMAIN_SUPPORT.get(domain);
	const attached = [...(existing?.indexes ?? [])];
	const diagnostics: DomainSupportDiagnostic[] = [...(existing?.diagnostics ?? [])];
	for (const index of indexes) {
		if (!isRegisteredSupportIndex(index)) {
			diagnostics.push(
				Object.freeze({
					reason: 'unregistered-support-index',
					message: 'Support index was not created by createSupportIndex.',
				}),
			);
			continue;
		}
		const boundPartition = getSupportIndexBoundPartition(index) ?? index.partitionGeneration;
		if (boundPartition !== domain.partitionGeneration) {
			diagnostics.push(
				Object.freeze({
					reason: 'stale-partition-generation',
					message: `Support index partition ${boundPartition} disagrees with domain ${domain.partitionGeneration}.`,
				}),
			);
			continue;
		}
		if (!attached.includes(index)) attached.push(index);
	}
	const indexByContext = new Map<string, SupportIndex[]>();
	let keyed = 0;
	for (const index of attached) {
		for (const leaf of index.listLeaves()) {
			if (++keyed % DOMAIN_STEP_LEAVES === 0) yield;
			const key = supportContextKey(
				leaf.domainKey,
				leaf.occurrencePath,
				leaf.meshRevision,
				leaf.side,
				leaf.component,
				leaf.chartId,
			);
			let list = indexByContext.get(key);
			if (!list) {
				list = [];
				indexByContext.set(key, list);
			}
			if (!list.includes(index)) list.push(index);
		}
	}
	const frozenIndexByContext = new Map<string, readonly SupportIndex[]>();
	for (const [key, list] of indexByContext) frozenIndexByContext.set(key, Object.freeze(list));
	const registration: DomainSupportRegistration = Object.freeze({
		indexes: Object.freeze(attached),
		indexByContext: frozenIndexByContext,
		diagnostics: Object.freeze(diagnostics),
	});
	REGISTERED_DOMAIN_SUPPORT.set(domain, registration);
	return registration;
}

export function getRegisteredDomainSupportIndexes(
	domain: AcceptedDomain,
): readonly SupportIndex[] | null {
	if (!isRegisteredAcceptedDomain(domain)) return null;
	return REGISTERED_DOMAIN_SUPPORT.get(domain)?.indexes ?? null;
}

export function getRegisteredDomainSupportDiagnostics(
	domain: AcceptedDomain,
): readonly DomainSupportDiagnostic[] {
	if (!isRegisteredAcceptedDomain(domain)) return Object.freeze([]);
	return REGISTERED_DOMAIN_SUPPORT.get(domain)?.diagnostics ?? Object.freeze([]);
}

/** Resolve a chart point through the domain's registered WS6 support index(es). */
export function resolveDomainSupportPoint(
	domain: AcceptedDomain,
	query: SupportIndexQuery,
): DomainSupportResolution {
	if (!isRegisteredAcceptedDomain(domain))
		return Object.freeze({
			ok: false as const,
			reason: 'unregistered-domain' as const,
			message: 'Support resolution requires a registered AcceptedDomain.',
		});
	const indexes = REGISTERED_DOMAIN_SUPPORT.get(domain)?.indexes ?? [];
	if (indexes.length === 0)
		return Object.freeze({
			ok: false as const,
			reason: 'no-support-index' as const,
			message: 'Domain has no registered WS6 support index.',
		});
	if (
		query.expectedPartitionGeneration !== undefined &&
		query.expectedPartitionGeneration !== domain.partitionGeneration
	)
		return freezeContract({
			ok: false as const,
			reason: 'stale-partition-generation' as const,
			message: `Expected partition generation ${query.expectedPartitionGeneration}, got ${domain.partitionGeneration}.`,
		});
	const matching = indexes.filter((index) => {
		const leaves = index.listLeaves();
		const leaf = leaves[0];
		if (!leaf) return false;
		if (query.domainKey !== undefined && leaf.domainKey !== query.domainKey) return false;
		if (query.occurrencePath !== undefined && leaf.occurrencePath !== query.occurrencePath)
			return false;
		if (query.meshRevision !== undefined && leaf.meshRevision !== query.meshRevision) return false;
		if (query.side !== undefined && leaf.side !== query.side) return false;
		if (query.component !== undefined && leaf.component !== query.component) return false;
		return true;
	});
	if (matching.length === 0)
		return freezeContract({
			ok: false as const,
			reason: 'context-mismatch' as const,
			message: 'No registered support index matches the query context.',
		});
	let lastFailure: SupportIndexResolution | null = null;
	for (const index of matching) {
		const resolved = index.resolvePoint({
			...query,
			expectedPartitionGeneration: index.partitionGeneration,
		});
		if (resolved.ok) return resolved;
		lastFailure = resolved;
	}
	return freezeContract(
		lastFailure ?? {
			ok: false as const,
			reason: 'outside-domain-support' as const,
			message: 'Point lies outside certified support coverage.',
		},
	);
}
