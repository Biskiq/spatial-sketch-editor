/**
 * G4 · Authority 3b: Closed incident history admission and dual energy ledgers.
 *
 * Enforces executable closure of one root launch against the trusted
 * SamplingPlan and AcceptedDomain. Prefix eligibility (`hasSpecular && !hasDiffuse`)
 * is checked unconditionally on EVERY incident observation BEFORE inspecting
 * any scalar or spectral magnitude. Spectral lanes and physical units are bound
 * to the closed history tree and sampling plan at admission.
 */
import type { Vec3 } from '../atmosphere/types';
import {
	G4_IDENTITY_VERSION,
	encodeCanonicalTuple,
	freezeContract,
	sealContract,
	isFrozenContract,
	issue,
	isNonEmptyString,
	isNonNegativeInteger,
	isOwnedPlainObject,
	isPlainObject,
	isUnitVec3,
	type G4IdentityVersion,
	type PlainObjectTest,
	type ValidationIssue,
	type ValidationResult,
} from './contract';
import {
	isRegisteredAcceptedDomain,
	type AcceptedDomain,
	type ResolvedSupport,
	type SurfaceAddress,
} from './domain';
import {
	validateHistoryNodes,
	type DescendantOutcome,
	type DescendantStatus,
	type HistoryNode,
	type MediumStackEntry,
} from './incident-ancestry';
import {
	validatePayloadAgainstPlan,
	validateSinkPayload,
	type IncidentPayload,
	type SinkPayload,
	type SpectralContributionPayload,
} from './incident-quantity';
import { sideCosine } from './surface-address';
import { prefixAllowsIncidentDeposit, type PrefixFlags } from './path';
import {
	PLAN_KEY_STEP,
	getRegisteredPlanSpec,
	type ResolvedDraw,
	type SamplingPlan,
	type SamplingPlanSpec,
} from './sampling-plan';
import { createRecentWeakMap } from './recent-weak-map';
import type { QualifiedUnitConversion } from './units';
import { ValueHasher } from './value-hasher';

export type { DescendantOutcome, DescendantStatus, HistoryNode, MediumStackEntry };

export type RootSinkEvent = {
	readonly eventId: string;
	readonly historyId: string;
	readonly payload: SinkPayload;
	readonly address?: SurfaceAddress;
	readonly domainKey?: string;
	readonly incomingDirection?: Vec3;
};

export type RootHistoryStatus = 'complete' | 'incomplete' | 'cancelled';

export type RootHistoryInput = {
	readonly identityVersion: G4IdentityVersion;
	readonly measurementEpoch: string;
	readonly snapshotKey: string;
	readonly sourceId: string;
	readonly replicateId: string;
	readonly ordinal: number;
	readonly sequenceId: string;
	readonly designEpoch: string;
	readonly randomizationId: string;
	readonly proposalEpoch: string;
	readonly proposalId: string;
	readonly status: RootHistoryStatus;
	readonly descendants: readonly HistoryNode[];
	readonly sink: readonly RootSinkEvent[];
};

export type BoundIncidentDeposit = {
	readonly eventId: string;
	readonly historyId: string;
	readonly sourceId: string;
	readonly replicateId: string;
	readonly ordinal: number;
	readonly leafId: string;
	readonly domainKey: string;
	readonly support: ResolvedSupport;
	readonly address: SurfaceAddress;
	readonly incomingDirection: Vec3;
	readonly payload: IncidentPayload;
};

export type ClosedRootRecord = {
	readonly contract: 'g4-closed-root/v1';
	readonly launchKey: string;
	readonly planKey: string;
	readonly domainSnapshotKey: string;
	readonly draw: ResolvedDraw;
	readonly proposalId: string;
	readonly quality: 'exact' | 'provisional-truncated';
	readonly omittedMassBound: number;
	readonly isAllMiss: boolean;
	readonly deposits: readonly BoundIncidentDeposit[];
	readonly sinkCount: number;
	readonly descendantCount: number;
	readonly canonicalDigest: string;
};

const ROOT_DIGEST_VERSION = 'g4-closed-root-digest/v3';

/** Fingerprint states after the plan-constant head; one or two proposals per live plan. */
const DIGEST_HEADS: {
	readonly planKey: string;
	readonly proposalId: string;
	readonly state: ValueHasher;
}[] = [];
const DIGEST_HEAD_LIMIT = 16;

const knownDigestHead = (planKey: string, proposalId: string): ValueHasher | undefined =>
	DIGEST_HEADS.find((known) => known.planKey === planKey && known.proposalId === proposalId)?.state;

/**
 * Digest a plan's constant head in small steps, before its first root needs it. The plan key
 * and proposal embed whole scene recipes (tens of KiB), so their state is computed once.
 */
export function* primeClosedRootDigestSteps(
	planKey: string,
	proposalId: string,
): Generator<void, ValueHasher, void> {
	// Compared by value, not joined into a lookup key: every root of a plan passes
	// the same strings, so the comparison is one pointer check.
	const known = knownDigestHead(planKey, proposalId);
	if (known) return known;
	const state = new ValueHasher();
	state.text(ROOT_DIGEST_VERSION);
	for (const text of [planKey, proposalId]) {
		state.beginText(text.length);
		for (let at = 0; at < text.length; at += PLAN_KEY_STEP) {
			yield;
			state.textPart(text.slice(at, at + PLAN_KEY_STEP));
		}
	}
	if (DIGEST_HEADS.length >= DIGEST_HEAD_LIMIT) DIGEST_HEADS.shift();
	DIGEST_HEADS.push({ planKey, proposalId, state });
	return state;
}

/** 128-bit digest of everything a closed root delivers; the only per-root replay identity. */
function closedRootDigest(
	planKey: string,
	proposalId: string,
	launchKey: string,
	deposits: readonly BoundIncidentDeposit[],
	sinks: readonly RootSinkEvent[],
): string {
	const steps = primeClosedRootDigestSteps(planKey, proposalId);
	let head = steps.next();
	while (!head.done) head = steps.next();
	const state = head.value.fork();
	state.text(launchKey);
	state.beginList(sinks.length);
	for (const sink of sinks) {
		state.text(sink.eventId);
		state.text(sink.historyId);
		state.value(sink.payload);
	}
	// Each deposit names its sink event, whose payload is already in.
	state.beginList(deposits.length);
	for (const deposit of deposits) {
		state.text(deposit.eventId);
		state.text(deposit.leafId);
		state.text(deposit.domainKey);
		state.value(deposit.incomingDirection);
	}
	return `v3:${state.digest()}`;
}

/**
 * Every admitted root, split by its digest: one table for all of them would regrow in a
 * single step long enough to stall the worker.
 */
const REGISTERED_CLOSED_ROOTS = Array.from({ length: 256 }, () => new WeakSet<ClosedRootRecord>());

function closedRootTable(record: ClosedRootRecord): WeakSet<ClosedRootRecord> | undefined {
	const digest: unknown = record.canonicalDigest;
	return typeof digest === 'string'
		? REGISTERED_CLOSED_ROOTS[Number.parseInt(digest.slice(-2), 16)]
		: undefined;
}

export function isRegisteredClosedRoot(value: unknown): value is ClosedRootRecord {
	return (
		typeof value === 'object' &&
		value !== null &&
		closedRootTable(value as ClosedRootRecord)?.has(value as ClosedRootRecord) === true
	);
}

function validateSpectralHistoryBinding(
	payload: SpectralContributionPayload,
	node: HistoryNode,
	seenRootLanes: Set<string>,
	base: string,
	issues: ValidationIssue[],
): void {
	const expectedAncestry = encodeCanonicalTuple([node.splitAncestry]);
	let containsNodeLane = false;
	payload.lanes.forEach((lane, idx) => {
		if (encodeCanonicalTuple([lane.splitAncestry]) !== expectedAncestry)
			issues.push(
				issue(
					`${base}.payload.lanes[${idx}].splitAncestry`,
					'lane-ancestry-mismatch',
					`Spectral lane splitAncestry disagrees with owning history node "${node.historyId}".`,
				),
			);
		if (lane.lane === node.lane) containsNodeLane = true;
		const rootLaneKey = encodeCanonicalTuple([lane.lane, lane.splitAncestry]);
		if (seenRootLanes.has(rootLaneKey))
			issues.push(
				issue(
					`${base}.payload.lanes[${idx}]`,
					'duplicate-root-lane-contribution',
					`Duplicate (lane=${lane.lane}, splitAncestry) contribution across root incident sinks.`,
				),
			);
		seenRootLanes.add(rootLaneKey);
	});
	if (payload.lanes.length === 1) {
		if (payload.lanes[0]!.lane !== node.lane)
			issues.push(
				issue(
					`${base}.payload.lanes[0].lane`,
					'lane-history-mismatch',
					`Single-lane spectral deposit lane ${payload.lanes[0]!.lane} disagrees with history node lane ${node.lane}.`,
				),
			);
	} else if (!containsNodeLane) {
		issues.push(
			issue(
				`${base}.payload.lanes`,
				'missing-hero-lane-in-bundle',
				`Coupled spectral bundle must include its owning history node lane ${node.lane}.`,
			),
		);
	}
}

function bindSinkEvents(
	rawSinks: unknown,
	byId: ReadonlyMap<string, HistoryNode>,
	derivedFlags: ReadonlyMap<string, PrefixFlags>,
	spec: SamplingPlanSpec,
	domain: AcceptedDomain,
	resolvedDraw: ResolvedDraw | null,
	allowBoundedTruncation: boolean,
	unitConversion: QualifiedUnitConversion | undefined,
	issues: ValidationIssue[],
	isPlain: PlainObjectTest,
): {
	readonly deposits: BoundIncidentDeposit[];
	readonly sinksByHistory: Map<string, RootSinkEvent[]>;
	readonly hasTruncated: boolean;
	readonly omittedMassBound: number;
} {
	const deposits: BoundIncidentDeposit[] = [];
	const sinksByHistory = new Map<string, RootSinkEvent[]>();
	let hasTruncated = false;
	let omittedMassBound = 0;
	if (!Array.isArray(rawSinks)) {
		issues.push(issue('$.sink', 'missing-sink', 'Sink list is required.'));
		return { deposits, sinksByHistory, hasTruncated, omittedMassBound };
	}
	const seenEventIds = new Set<string>();
	const seenRootLanes = new Set<string>();
	rawSinks.forEach((rawSink, index) => {
		const base = `$.sink[${index}]`;
		if (!isPlain(rawSink)) {
			issues.push(issue(base, 'invalid-sink-event', 'Sink event must be a plain object.'));
			return;
		}
		const start = issues.length;
		if (!isNonEmptyString(rawSink.eventId))
			issues.push(issue(`${base}.eventId`, 'invalid-event-id', 'Sink eventId is required.'));
		else if (seenEventIds.has(rawSink.eventId))
			issues.push(
				issue(
					`${base}.eventId`,
					'duplicate-event-id',
					'Sink eventIds must be unique within a root.',
				),
			);
		else seenEventIds.add(rawSink.eventId);
		if (!isNonEmptyString(rawSink.historyId) || !byId.has(rawSink.historyId))
			issues.push(
				issue(
					`${base}.historyId`,
					'unknown-history-id',
					'Sink historyId must reference a descendant.',
				),
			);
		validateSinkPayload(rawSink.payload, `${base}.payload`, issues, isPlain);
		if (issues.length > start) return;
		const sink = rawSink as unknown as RootSinkEvent;
		const list = sinksByHistory.get(sink.historyId) ?? [];
		list.push(sink);
		sinksByHistory.set(sink.historyId, list);

		if (sink.payload.kind === 'no-deposit') {
			if (sink.address !== undefined)
				issues.push(
					issue(
						`${base}.address`,
						'unexpected-address',
						'No-deposit sink must not carry a surface address.',
					),
				);
			if (sink.incomingDirection !== undefined)
				issues.push(
					issue(
						`${base}.incomingDirection`,
						'unexpected-incoming-direction',
						'No-deposit sink must not carry incomingDirection.',
					),
				);
			if (sink.payload.outcome === 'unresolved')
				issues.push(
					issue(
						`${base}.payload.outcome`,
						'unresolved-root-outcome',
						'Unresolved outcome cannot become a physical zero.',
					),
				);
			if (sink.payload.outcome === 'truncated') {
				hasTruncated = true;
				omittedMassBound += sink.payload.omittedMassBound ?? 0;
				if (!Number.isFinite(omittedMassBound))
					issues.push(
						issue(
							`${base}.payload.omittedMassBound`,
							'numerical-overflow',
							'Accumulated omittedMassBound overflowed finite range.',
						),
					);
				if (!allowBoundedTruncation)
					issues.push(
						issue(
							`${base}.payload.outcome`,
							'truncated-outside-bounded-estimator',
							'Truncated history requires an explicit bounded provisional estimator.',
						),
					);
			}
			return;
		}

		// Prefix eligibility runs unconditionally BEFORE inspecting scalar or spectral values.
		const flags = derivedFlags.get(sink.historyId);
		if (!flags || !prefixAllowsIncidentDeposit(flags)) {
			issues.push(
				issue(
					base,
					!flags || !flags.hasSpecular
						? 'incident-without-specular-prefix'
						: 'incident-after-diffuse-prefix',
					'Every incident observation requires S+ with no prior diffuse event, regardless of scalar or spectral magnitude.',
				),
			);
			return;
		}
		validatePayloadAgainstPlan(sink.payload, spec, unitConversion, `${base}.payload`, issues);
		if (sink.payload.kind === 'spectral-contribution') {
			const node = byId.get(sink.historyId)!;
			validateSpectralHistoryBinding(sink.payload, node, seenRootLanes, base, issues);
		}
		if (!isUnitVec3(sink.incomingDirection)) {
			issues.push(
				issue(
					`${base}.incomingDirection`,
					'invalid-incoming-direction',
					'Incident observation needs unit incomingDirection.',
				),
			);
			return;
		}
		const resolved = domain.resolvePoint(sink.address, sink.domainKey);
		if (!resolved.ok) {
			issues.push(issue(`${base}.address`, resolved.reason, resolved.message));
			return;
		}
		const address = sink.address as SurfaceAddress;
		if (!(sideCosine(address, sink.incomingDirection) > 0)) {
			issues.push(
				issue(
					`${base}.incomingDirection`,
					'wrong-hemisphere-side',
					'Incoming direction must lie on the struck side of the surface.',
				),
			);
			return;
		}
		if (resolvedDraw) {
			deposits.push({
				eventId: sink.eventId,
				historyId: sink.historyId,
				sourceId: resolvedDraw.sourceId,
				replicateId: resolvedDraw.replicateId,
				ordinal: resolvedDraw.ordinal,
				leafId: resolved.support.leafId,
				domainKey: resolved.support.domainKey,
				support: resolved.support,
				address,
				incomingDirection: sink.incomingDirection,
				payload: sink.payload,
			});
		}
	});
	return { deposits, sinksByHistory, hasTruncated, omittedMassBound };
}

function reconcileNodeSinks(
	nodes: readonly HistoryNode[],
	sinksByHistory: ReadonlyMap<string, RootSinkEvent[]>,
	issues: ValidationIssue[],
): void {
	nodes.forEach((node, idx) => {
		const base = `$.descendants[${idx}]`;
		const attached = sinksByHistory.get(node.historyId) ?? [];
		const incidentCount = attached.filter((s) => s.payload.kind !== 'no-deposit').length;
		if (incidentCount > 1)
			issues.push(
				issue(
					base,
					'multiple-incident-sinks',
					'At most one incident observation per history node.',
				),
			);
		if (node.status === 'continuing') {
			if (attached.some((s) => s.payload.kind === 'no-deposit'))
				issues.push(
					issue(
						base,
						'continuing-terminal-sink',
						'Continuing node can only carry an incident deposit.',
					),
				);
		} else if (node.status === 'terminal') {
			if (attached.length !== 1) {
				issues.push(
					issue(
						base,
						'missing-terminal-sink',
						'Terminal node needs exactly one matching sink event.',
					),
				);
			} else {
				const sink = attached[0]!;
				const actualOutcome =
					sink.payload.kind === 'no-deposit' ? sink.payload.outcome : 'incident';
				if (actualOutcome !== node.outcome)
					issues.push(
						issue(
							base,
							'outcome-sink-mismatch',
							`Terminal outcome ${String(node.outcome)} disagrees with sink outcome ${actualOutcome}.`,
						),
					);
			}
		}
	});
}

type AdmissionOptions = {
	readonly allowBoundedTruncation?: boolean;
	readonly unitConversion?: QualifiedUnitConversion;
};

/**
 * Admissions of frozen histories. The walk admits a root to read its sensor power
 * and the store admits the same object again; the history, plan and domain are
 * immutable, so the first record stands. Refusals are never remembered.
 */
const ADMITTED_HISTORIES = createRecentWeakMap<
	object,
	{
		readonly plan: SamplingPlan;
		readonly domain: AcceptedDomain;
		readonly allowBoundedTruncation: boolean;
		readonly unitConversion: QualifiedUnitConversion | undefined;
		readonly record: ClosedRootRecord;
	}
>();

export function admitClosedRootHistory(
	raw: unknown,
	plan: SamplingPlan,
	domain: AcceptedDomain,
	options: AdmissionOptions = {},
): ValidationResult<ClosedRootRecord> {
	if (!isFrozenContract(raw)) return validateClosedRootHistory(raw, plan, domain, options);
	const allowBoundedTruncation = Boolean(options.allowBoundedTruncation);
	const known = ADMITTED_HISTORIES.get(raw);
	if (
		known &&
		known.plan === plan &&
		known.domain === domain &&
		known.allowBoundedTruncation === allowBoundedTruncation &&
		known.unitConversion === options.unitConversion
	)
		return { ok: true, value: known.record };
	const admitted = validateClosedRootHistory(raw, plan, domain, options);
	if (admitted.ok)
		ADMITTED_HISTORIES.set(raw, {
			plan,
			domain,
			allowBoundedTruncation,
			unitConversion: options.unitConversion,
			record: admitted.value,
		});
	return admitted;
}

function validateClosedRootHistory(
	raw: unknown,
	plan: SamplingPlan,
	domain: AcceptedDomain,
	options: AdmissionOptions,
): ValidationResult<ClosedRootRecord> {
	const issues: ValidationIssue[] = [];
	const owned = isFrozenContract(raw);
	const isPlain = owned ? isOwnedPlainObject : isPlainObject;
	const spec = getRegisteredPlanSpec(plan);
	if (!spec)
		return {
			ok: false,
			issues: [issue('$.plan', 'unregistered-sampling-plan', 'Sampling plan is not registered.')],
		};
	if (!isRegisteredAcceptedDomain(domain))
		return {
			ok: false,
			issues: [issue('$.domain', 'unregistered-domain', 'Accepted domain is not registered.')],
		};
	if (!isPlain(raw))
		return {
			ok: false,
			issues: [issue('$', 'missing-root-history', 'A root history object is required.')],
		};
	if (raw.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue('$.identityVersion', 'unsupported-identity-version', 'Unsupported identity version.'),
		);
	if (raw.status !== 'complete') {
		const code =
			raw.status === 'cancelled'
				? 'cancelled-root-transaction'
				: raw.status === 'incomplete'
					? 'incomplete-root-transaction'
					: 'invalid-root-status';
		issues.push(issue('$.status', code, 'Only complete closed root histories can be admitted.'));
	}
	if (raw.snapshotKey !== domain.snapshotKey || raw.snapshotKey !== spec.snapshotKey)
		issues.push(
			issue(
				'$.snapshotKey',
				'root-snapshot-mismatch',
				'Root snapshot must match both domain and plan.',
			),
		);
	if (raw.measurementEpoch !== spec.measurementEpoch)
		issues.push(
			issue(
				'$.measurementEpoch',
				'root-measurement-epoch-mismatch',
				'Root measurementEpoch disagrees with plan.',
			),
		);
	if (raw.sourceId !== spec.sourceId)
		issues.push(issue('$.sourceId', 'root-source-mismatch', 'Root sourceId disagrees with plan.'));
	if (raw.proposalEpoch !== spec.proposalEpoch)
		issues.push(
			issue(
				'$.proposalEpoch',
				'root-proposal-epoch-mismatch',
				'Root proposalEpoch disagrees with plan.',
			),
		);
	if (!isNonEmptyString(raw.proposalId) || !spec.proposalKeys.includes(raw.proposalId))
		issues.push(
			issue(
				'$.proposalId',
				'root-proposal-mismatch',
				'Root proposalId must be one of the plan proposalKeys.',
			),
		);

	let resolvedDraw: ResolvedDraw | null = null;
	if (isNonEmptyString(raw.replicateId) && isNonNegativeInteger(raw.ordinal)) {
		const drawRes = plan.resolveDraw(raw.replicateId, raw.ordinal);
		if (!drawRes.ok) issues.push(...drawRes.issues);
		else {
			resolvedDraw = drawRes.value;
			if (raw.sequenceId !== resolvedDraw.sequenceId)
				issues.push(
					issue(
						'$.sequenceId',
						'root-sequence-mismatch',
						'Root sequenceId disagrees with planned interval.',
					),
				);
			if (raw.designEpoch !== resolvedDraw.designEpoch)
				issues.push(
					issue('$.designEpoch', 'root-design-mismatch', 'Root designEpoch disagrees with plan.'),
				);
			if (raw.randomizationId !== resolvedDraw.randomizationId)
				issues.push(
					issue(
						'$.randomizationId',
						'root-randomization-mismatch',
						'Root randomizationId disagrees with plan.',
					),
				);
		}
	} else {
		issues.push(
			issue('$.ordinal', 'invalid-draw-coordinates', 'Valid replicateId and ordinal are required.'),
		);
	}

	const { nodes, byId, derivedFlags, children } = validateHistoryNodes(
		raw.descendants,
		'$.descendants',
		issues,
		isPlain,
	);
	if (nodes.some((n) => n.status === 'cancelled'))
		issues.push(
			issue(
				'$.descendants',
				'complete-with-cancelled-branch',
				'Closed root cannot contain a cancelled branch.',
			),
		);
	if (
		nodes.some((n) => n.status === 'continuing' && (children.get(n.historyId)?.length ?? 0) === 0)
	)
		issues.push(
			issue(
				'$.descendants',
				'complete-with-open-branch',
				'Closed root cannot contain an open continuing leaf.',
			),
		);
	if (nodes.length > 0 && !nodes.some((n) => n.status === 'terminal'))
		issues.push(
			issue(
				'$.descendants',
				'complete-without-terminal',
				'Closed root requires at least one terminal leaf.',
			),
		);

	const bound = bindSinkEvents(
		raw.sink,
		byId,
		derivedFlags,
		spec,
		domain,
		resolvedDraw,
		Boolean(options.allowBoundedTruncation),
		options.unitConversion,
		issues,
		isPlain,
	);
	reconcileNodeSinks(nodes, bound.sinksByHistory, issues);
	if (issues.length || !resolvedDraw) return { ok: false, issues };

	const rawSinks = raw.sink as readonly RootSinkEvent[];
	const isAllMiss =
		rawSinks.length > 0 &&
		rawSinks.every((sink) => sink.payload.kind === 'no-deposit' && sink.payload.outcome === 'miss');
	const canonicalDigest = closedRootDigest(
		plan.planKey,
		raw.proposalId as string,
		resolvedDraw.launchKey,
		bound.deposits,
		rawSinks,
	);
	// A frozen history already owns every part of its record.
	const own = owned ? sealContract : freezeContract;
	const record = own<ClosedRootRecord>({
		contract: 'g4-closed-root/v1',
		launchKey: resolvedDraw.launchKey,
		planKey: plan.planKey,
		domainSnapshotKey: domain.snapshotKey,
		draw: resolvedDraw,
		proposalId: raw.proposalId as string,
		quality: bound.hasTruncated ? 'provisional-truncated' : 'exact',
		omittedMassBound: bound.omittedMassBound,
		isAllMiss,
		deposits: bound.deposits,
		sinkCount: rawSinks.length,
		descendantCount: nodes.length,
		canonicalDigest,
	});
	closedRootTable(record)!.add(record);
	return { ok: true, value: record };
}

export {
	computeSensorLedgerPower,
	evaluateExclusiveLedger,
	type ExclusiveLedgerInput,
	type ExclusiveLedgerReport,
} from './incident-ledgers';
