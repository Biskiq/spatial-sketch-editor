/**
 * G4 Stage 6b WS6-correct · Slice 5 progressive delivery transaction.
 *
 * One live continuation owns the mutable accumulation prefix under the scene
 * host token. Each milestone is a separate bounded request on the same
 * capability; only a fully verified reply may prepare and install a candidate
 * atomically. Cancelled or superseded mutable prefixes are dropped, stale
 * replies never install, and the progress label (`first`/`refining`/`settled`/
 * `limited`) is derived only from whatever the transaction actually accepted.
 */
import { validWs6FieldNoise } from './ws6-terminal-checks';
import type { CausticAllocationReport, CausticOutcome, CausticReport } from './caustic-producer';
import { compareCodeUnits, encodeCanonicalTuple, freezeContract } from './contract';
import {
	evaluateWs6Progress,
	type Ws6MilestonePlan,
	type Ws6MilestoneRange,
	type Ws6ProductionPlan,
	type Ws6Progress,
	type Ws6ProgressInput,
	type Ws6ProgressState,
	type Ws6TerminalLinearSeCheck,
} from './ws6-allocation';

export const WS6_MILESTONE_REQUEST_CONTRACT = 'g4-ws6-milestone-request/v1' as const;
export const WS6_MILESTONE_REPLY_CONTRACT = 'g4-ws6-milestone-reply/v1' as const;
export const WS6_CONTINUATION_CONTRACT = 'g4-ws6-continuation/v1' as const;
export const WS6_ALLOCATION_REPLY_CONTRACT = 'g4-ws6-allocation-reply/v1' as const;

/** Reply of the validation-pilot allocation preflight recipe. */
export type Ws6AllocationReply =
	| {
			readonly contract: typeof WS6_ALLOCATION_REPLY_CONTRACT;
			readonly ok: true;
			readonly plan: Ws6ProductionPlan;
			readonly allocation: CausticAllocationReport;
			readonly guideKey: string | null;
			readonly labels: readonly string[];
	  }
	| {
			readonly contract: typeof WS6_ALLOCATION_REPLY_CONTRACT;
			readonly ok: false;
			readonly outcome: CausticOutcome;
	  };

export type Ws6MilestoneRequest = {
	readonly contract: typeof WS6_MILESTONE_REQUEST_CONTRACT;
	readonly continuationId: string;
	readonly tokenId: number;
	readonly physicalKey: string;
	readonly realizationKey: string;
	readonly planKey: string;
	readonly epochKey: string;
	readonly captureKey: string;
	readonly step: number;
	readonly ranges: readonly Ws6MilestoneRange[];
	/** Absent on the first milestone; equals `continuationId` afterwards. */
	readonly expectedContinuationId?: string;
	readonly finalSeal: boolean;
	/** The plan of the base that `planKey` appends to, on the steps after a base. */
	readonly extendsPlanKey?: string;
};

/** What the page names of a solve before a plan does, so that its base can be traced meanwhile. */
export type Ws6BaseIds = Pick<
	Ws6MilestoneRequest,
	'continuationId' | 'tokenId' | 'physicalKey' | 'realizationKey' | 'epochKey' | 'captureKey'
>;

/** The one request of a base, which the worker makes for itself once the base is a plan. */
export const ws6BaseRequest = (ids: Ws6BaseIds, plan: Ws6ProductionPlan): Ws6MilestoneRequest =>
	freezeContract({
		contract: WS6_MILESTONE_REQUEST_CONTRACT,
		...ids,
		planKey: plan.planKey,
		step: 0,
		ranges: freezeContract(plan.milestones[0]!.ranges.map((range) => ({ ...range }))),
		finalSeal: false,
	});

/** The light of a base, as the reply of its one step, and the plan that it is a step of. */
export type Ws6BaseDelivery<TCandidate> = {
	readonly plan: Ws6ProductionPlan;
	readonly reply: Ws6MilestoneReply<TCandidate>;
};
/** Whoever asks for a plan and can take the light of its base before it. */
export type Ws6BaseRequester<TCandidate> = {
	readonly ids: Ws6BaseIds;
	deliver(base: Ws6BaseDelivery<TCandidate>): void;
};

export type Ws6MilestoneReplyFlags = {
	readonly unresolvedDiscovery?: boolean;
	readonly unsupportedUncertainty?: boolean;
	readonly unqualifiedCoverage?: boolean;
	readonly missingSampledStrata?: boolean;
	readonly unboundedTails?: boolean;
	readonly openFieldNoise?: Ws6ProgressInput['openFieldNoise'];
	readonly failedPhysicalLaw?: boolean;
	readonly invalidSolver?: boolean;
	readonly inadmissibleGeneration?: boolean;
	readonly pilotRootsBySource?: Readonly<Record<string, number>>;
	readonly droppedCandidates?: number;
	readonly unresolvedStrata?: number;
	readonly coverageKey?: string;
	readonly terminalLinearSeChecks?: Ws6ProgressInput['terminalLinearSeChecks'];
};

export type Ws6MilestoneReply<TCandidate> = {
	readonly contract: typeof WS6_MILESTONE_REPLY_CONTRACT;
	readonly continuationId: string;
	readonly tokenId: number;
	readonly physicalKey: string;
	readonly realizationKey: string;
	readonly planKey: string;
	readonly epochKey: string;
	readonly captureKey: string;
	readonly step: number;
	readonly finalSeal: boolean;
	/** Ranges sealed by the worker up to and including this step. */
	readonly sealedRanges: readonly Ws6MilestoneRange[];
	/** Committed roots per source, indexed by replicate, after sealing. */
	readonly sealedBySource: Readonly<Record<string, readonly number[]>>;
	readonly outcome: 'publication' | 'progress' | 'withheld';
	readonly flags?: Ws6MilestoneReplyFlags;
	readonly reason?: string;
	readonly detail?: string;
	/**
	 * Publication candidate transfer. Present exactly for `publication`; its
	 * leases are transferred on successful atomic install and released by
	 * `releaseCandidate` on every other path.
	 */
	readonly candidate?: TCandidate;
};

export type Ws6DeliveryAdmission =
	| { readonly ok: true }
	| { readonly ok: false; readonly reason: string };

export type Ws6DeliveryInstallReceipt =
	| { readonly ok: true }
	| { readonly ok: false; readonly reason: string };

export type Ws6MilestoneOutcomeMeta = {
	readonly continuationId: string;
	readonly step: number;
	readonly final: boolean;
	readonly progress: Ws6Progress;
	readonly sealedBySource: Readonly<Record<string, readonly number[]>>;
};

export type Ws6DeliveryHooks<TCandidate> = {
	readonly now: () => number;
	/** Capacity admission immediately before dispatching the milestone. */
	readonly admit: (input: {
		readonly step: number;
		readonly ranges: readonly Ws6MilestoneRange[];
		readonly estimateBytes: number;
	}) => Ws6DeliveryAdmission;
	/** Accounted transient + persistent bytes for this milestone. */
	readonly estimateBytes: (input: {
		readonly step: number;
		readonly ranges: readonly Ws6MilestoneRange[];
	}) => number;
	/** Send one milestone request on the single live continuation. */
	readonly dispatch: (
		request: Ws6MilestoneRequest,
	) => Promise<Ws6MilestoneReply<TCandidate> | null>;
	/** Install a verified candidate atomically; must not partially mutate state. */
	readonly installAtomic: (
		candidate: TCandidate,
		meta: Ws6MilestoneOutcomeMeta & {
			readonly captureKey: string;
			readonly epochKey: string;
		},
	) => Ws6DeliveryInstallReceipt;
	/** Release an uninstalled candidate transfer (rejected, stale, cancelled, withheld). */
	readonly releaseCandidate: (candidate: TCandidate, reason: string) => void;
	/**
	 * A reply to the first step that was here before the transaction, as the one of a base is. It is
	 * this transaction's from then on: it installs the candidate or releases it, whatever ends it.
	 */
	readonly received?: Ws6MilestoneReply<TCandidate>;
	/**
	 * With it, the plan of the configuration is a base: its one step ends nothing. This is asked for the
	 * whole plan once that step is installed, and `null` says that none will come.
	 */
	readonly extend?: () => Promise<Ws6ProductionPlan | null>;
	/** Release the worker continuation and discard its unsealed mutable prefix. */
	readonly releaseContinuation: (continuationId: string, reason: string) => void;
	readonly onMilestone?: (meta: Ws6MilestoneOutcomeMeta & { readonly durationMs: number }) => void;
	readonly onWithheld?: (input: {
		readonly step: number;
		readonly reasons: readonly string[];
	}) => void;
};

export type Ws6DeliveryConfig = {
	readonly plan: Ws6ProductionPlan;
	readonly tokenId: number;
	readonly physicalKey: string;
	readonly realizationKey: string;
	readonly epochKey: string;
	readonly captureKey: string;
	readonly continuationNonce?: string;
	/** Named before the plan is, where a base is traced while the plan is made. */
	readonly continuationId?: string;
	readonly flags?: Ws6MilestoneReplyFlags;
};

export type Ws6MilestoneRecord = {
	readonly step: number;
	readonly ranges: readonly Ws6MilestoneRange[];
	readonly durationMs: number;
	readonly progress: Ws6Progress;
};

export type Ws6DeliveryResult = {
	readonly status:
		| 'settled'
		| 'limited'
		| 'withheld'
		| 'cancelled'
		| 'capacity-limited'
		| 'install-rejected'
		| 'stale-discarded'
		| 'protocol-violation'
		| 'failed';
	readonly reason: string | null;
	/** What a worker fault said of itself. Told to people, never matched on. */
	readonly detail: string | null;
	readonly reasons: readonly string[];
	readonly continuationId: string;
	readonly lastProgress: Ws6Progress | null;
	/** Progress transitions accepted by atomic installation, in order. */
	readonly labels: readonly Ws6ProgressState[];
	readonly milestones: readonly Ws6MilestoneRecord[];
	readonly publications: number;
	/** Time from transaction start to the first accepted publication that had positive roots. */
	readonly firstLightMs: number | null;
	/** Whether a previously installed publication remains in force. */
	readonly incumbentRetained: boolean;
};

/**
 * The steps that append a whole plan to its base. A plan that appends no roots still has one: only its
 * terminal checks end the solve.
 */
export function ws6ExtensionSteps(plan: Ws6ProductionPlan): readonly Ws6MilestonePlan[] {
	return plan.milestones.length > 1
		? plan.milestones.slice(1)
		: [{ step: 1, sources: plan.milestones[0]!.sources, ranges: [] }];
}

/** A plan as a continuation or a delivery walks it once its first step was traced as a base. */
export const ws6ExtendedPlan = (plan: Ws6ProductionPlan): Ws6ProductionPlan =>
	plan.milestones.length > 1
		? plan
		: Object.freeze({
				...plan,
				milestones: [plan.milestones[0]!, ...ws6ExtensionSteps(plan)],
			});

function rangesKey(ranges: readonly Ws6MilestoneRange[]): string {
	return encodeCanonicalTuple(
		[...ranges]
			.map((r) => [r.sourceId, r.replicateIndex, r.firstOrdinal, r.count] as const)
			.sort((a, b) => {
				const x = compareCodeUnits(a[0], b[0]);
				if (x !== 0) return x;
				if (a[1] !== b[1]) return a[1] - b[1];
				return a[2] - b[2];
			}),
	);
}

/**
 * Cumulative ranges sealed through `milestone.step`, in plan order. Every
 * accepted reply reports the whole sealed prefix, not only the latest step.
 */
function expectedSealedRanges(
	plan: Ws6ProductionPlan,
	milestone: Ws6MilestonePlan,
): Ws6MilestoneRange[] {
	const result: Ws6MilestoneRange[] = [];
	for (let step = 0; step <= milestone.step && step < plan.milestones.length; step++)
		for (const range of plan.milestones[step]!.ranges) result.push({ ...range });
	return result;
}

function expectedSealedBySource(
	plan: Ws6ProductionPlan,
	milestone: Ws6MilestonePlan,
): Record<string, number[]> {
	const result: Record<string, number[]> = {};
	for (const source of plan.sources) {
		const entry = milestone.sources.find((s) => s.sourceId === source.sourceId);
		const perReplicate = entry?.cumulativePerReplicate ?? 0;
		result[source.sourceId] = new Array<number>(plan.replicateCount).fill(perReplicate);
	}
	return result;
}

function sameSealedTotals(
	actual: Readonly<Record<string, readonly number[]>>,
	expected: Readonly<Record<string, readonly number[]>>,
): boolean {
	const actualKeys = Object.keys(actual).sort(compareCodeUnits);
	const expectedKeys = Object.keys(expected).sort(compareCodeUnits);
	if (actualKeys.length !== expectedKeys.length) return false;
	for (let i = 0; i < expectedKeys.length; i++) {
		const key = expectedKeys[i]!;
		if (actualKeys[i] !== key) return false;
		const a = actual[key];
		const e = expected[key]!;
		if (!a || a.length !== e.length) return false;
		for (let j = 0; j < e.length; j++) if (a[j] !== e[j]) return false;
	}
	return true;
}

function positiveRoots(progress: Ws6Progress): boolean {
	return progress.completeRoots.some((count) => count > 0);
}

/**
 * Derive terminal progress flags from a published production report. These
 * flags only classify the final barrier; they never add samples or change the
 * frozen work target.
 */
export function ws6PublishedReplyFlags(
	report: Pick<CausticReport, 'labels' | 'terminal' | 'allocation' | 'accuracy'>,
): Ws6MilestoneReplyFlags | undefined {
	const labels = new Set(report.labels);
	const supportDiagnostics = report.labels.filter(
		(label) => label.startsWith('ws6-support-') && label !== 'ws6-support-index',
	);
	const unresolvedDiscovery =
		labels.has('ws6-discovery-low-evidence') || labels.has('ws6-adaptive-limited');
	const unqualifiedCoverage = supportDiagnostics.length > 0;
	const unboundedTails = supportDiagnostics.some(
		(label) =>
			label.includes('depth-limit') ||
			label.includes('nonterminating') ||
			label.includes('restriction'),
	);
	const allocationSources = report.allocation?.sources ?? [];
	// Production answers the same question about casters as the pilots, with far more paths.
	const casters = report.terminal?.casters ?? [];
	const missingCasters = casters.length
		? casters.some((caster) => caster.sparse && !caster.unreachable)
		: labels.has('ws6-sparse-pilot-view') ||
			allocationSources.some(
				(source) =>
					source.sparse ||
					source.unresolvedFlags.some(
						(flag) =>
							flag === 'sparse-caster-support' || flag === 'wholly-unobserved-active-support',
					),
			);
	// The checks by family name the worst number and pass over regions that nobody saw light in.
	const accuracy = report.accuracy;
	const unresolvedStrata = accuracy?.strata.limited ?? 0;
	const missingSampledStrata =
		missingCasters ||
		unresolvedStrata > 0 ||
		allocationSources.some((source) =>
			source.unresolvedFlags.some(
				(flag) => flag.startsWith('sparse-objective:') || flag.startsWith('zero-denominator:'),
			),
		);
	const terminal = report.terminal;
	const terminalLinearSeChecks: Ws6TerminalLinearSeCheck[] = [];
	// One check per objective family; the report names its worst objective.
	for (const group of terminal?.groups ?? [])
		if (group.worstObjectiveId !== '')
			terminalLinearSeChecks.push({
				objectiveId: group.group,
				sourceId: 'combined',
				se: group.worstSe,
				target: group.worstTarget,
			});
	// No goal by region reads the noise of the whole field, so it closes the barrier by itself.
	// A report that says nothing sound of it leaves it open too.
	const openFieldNoise = !terminal
		? undefined
		: terminal.fieldNoiseUnresolved || !validWs6FieldNoise(terminal.fieldNoise)
			? 'unresolved'
			: terminal.fieldNoise.met
				? undefined
				: 'missed';
	const flags: Ws6MilestoneReplyFlags = {
		...(unresolvedDiscovery ? { unresolvedDiscovery: true } : {}),
		// Without frozen targets, or an account of every goal, the final accuracy cannot be judged.
		...(terminal && accuracy && accuracy.limited === 0 && accuracy.unsupported === 0
			? {}
			: { unsupportedUncertainty: true }),
		...(unresolvedStrata > 0 ? { unresolvedStrata } : {}),
		...(unqualifiedCoverage ? { unqualifiedCoverage: true } : {}),
		...(missingSampledStrata ? { missingSampledStrata: true } : {}),
		...(unboundedTails ? { unboundedTails: true } : {}),
		...(openFieldNoise ? { openFieldNoise } : {}),
		...(terminalLinearSeChecks.length > 0 ? { terminalLinearSeChecks } : {}),
	};
	return Object.keys(flags).length > 0 ? flags : undefined;
}

/**
 * Convert optional milestone/progress flags into the exact optional fields
 * accepted by `evaluateWs6Progress`. Shared by the delivery transaction and
 * the progressive receiver session.
 */
export function ws6ProgressFlagFields(flags: Ws6MilestoneReplyFlags): Partial<Ws6ProgressInput> {
	return {
		...(flags.pilotRootsBySource ? { pilotRootsBySource: flags.pilotRootsBySource } : {}),
		...(flags.droppedCandidates !== undefined
			? { droppedCandidates: flags.droppedCandidates }
			: {}),
		...(flags.unresolvedStrata !== undefined ? { unresolvedStrata: flags.unresolvedStrata } : {}),
		...(flags.coverageKey ? { coverageKey: flags.coverageKey } : {}),
		...(flags.unresolvedDiscovery !== undefined
			? { unresolvedDiscovery: flags.unresolvedDiscovery }
			: {}),
		...(flags.unsupportedUncertainty !== undefined
			? { unsupportedUncertainty: flags.unsupportedUncertainty }
			: {}),
		...(flags.unqualifiedCoverage !== undefined
			? { unqualifiedCoverage: flags.unqualifiedCoverage }
			: {}),
		...(flags.missingSampledStrata !== undefined
			? { missingSampledStrata: flags.missingSampledStrata }
			: {}),
		...(flags.unboundedTails !== undefined ? { unboundedTails: flags.unboundedTails } : {}),
		...(flags.openFieldNoise ? { openFieldNoise: flags.openFieldNoise } : {}),
		...(flags.failedPhysicalLaw !== undefined
			? { failedPhysicalLaw: flags.failedPhysicalLaw }
			: {}),
		...(flags.invalidSolver !== undefined ? { invalidSolver: flags.invalidSolver } : {}),
		...(flags.inadmissibleGeneration !== undefined
			? { inadmissibleGeneration: flags.inadmissibleGeneration }
			: {}),
		...(flags.terminalLinearSeChecks
			? { terminalLinearSeChecks: flags.terminalLinearSeChecks }
			: {}),
	};
}

export type Ws6DeliveryTransaction = {
	readonly continuationId: string;
	start(): Promise<Ws6DeliveryResult>;
	cancel(reason: string): void;
	getStatus(): {
		readonly cancelled: boolean;
		readonly step: number;
		readonly lastProgress: Ws6Progress | null;
	};
};

/**
 * Create a single-live-continuation milestone transaction. `start()` runs one
 * milestone at a time; call `cancel()` from navigation, epoch changes or
 * disposal. A cancelled transaction never installs a later candidate.
 */
export function createWs6DeliveryTransaction<TCandidate>(
	config: Ws6DeliveryConfig,
	hooks: Ws6DeliveryHooks<TCandidate>,
): Ws6DeliveryTransaction {
	let plan = config.plan;
	const continuationId =
		config.continuationId ??
		encodeCanonicalTuple([
			WS6_CONTINUATION_CONTRACT,
			config.tokenId,
			config.physicalKey,
			config.realizationKey,
			config.epochKey,
			config.captureKey,
			plan.planKey,
			config.continuationNonce ?? null,
		]);
	let cancelled = false;
	let cancelReason = 'cancelled';
	let running = false;
	let generation = 0;
	let stepDone = 0;
	let lastProgress: Ws6Progress | null = null;
	let released = false;
	let received = hooks.received ?? null;

	function releaseContinuationOnce(reason: string): void {
		const unused = received?.candidate;
		received = null;
		if (unused !== undefined) hooks.releaseCandidate(unused, reason);
		if (released) return;
		released = true;
		hooks.releaseContinuation(continuationId, reason);
	}

	function finish(input: {
		readonly status: Ws6DeliveryResult['status'];
		readonly reason?: string | null;
		readonly detail?: string | null;
		readonly reasons?: readonly string[];
		readonly labels?: readonly Ws6ProgressState[];
		readonly milestones?: readonly Ws6MilestoneRecord[];
		readonly publications?: number;
		readonly firstLightMs?: number | null;
	}): Ws6DeliveryResult {
		return freezeContract({
			status: input.status,
			reason: input.reason ?? null,
			detail: input.detail ?? null,
			reasons: freezeContract([...(input.reasons ?? [])]),
			continuationId,
			lastProgress,
			labels: freezeContract([...(input.labels ?? [])]),
			milestones: freezeContract([...(input.milestones ?? [])]),
			publications: input.publications ?? 0,
			firstLightMs: input.firstLightMs ?? null,
			incumbentRetained: (input.publications ?? 0) > 0 && lastProgress !== null,
		});
	}

	async function start(): Promise<Ws6DeliveryResult> {
		if (running) return finish({ status: 'protocol-violation', reason: 'already-started' });
		running = true;
		try {
			return await deliver();
		} catch (error) {
			// A hook failed. The caller still has to hear that the delivery ended.
			releaseContinuationOnce('delivery-error');
			return finish({
				status: 'failed',
				reason: `delivery-error: ${error instanceof Error ? error.message : String(error)}`,
				publications: stepDone,
			});
		}
	}

	async function deliver(): Promise<Ws6DeliveryResult> {
		const startedAtMs = hooks.now();
		const labels: Ws6ProgressState[] = [];
		const milestones: Ws6MilestoneRecord[] = [];
		let publications = 0;
		let firstLightMs: number | null = null;
		const finishCancelled = (reason: string): Ws6DeliveryResult => {
			releaseContinuationOnce(reason);
			return finish({
				status: 'cancelled',
				reason,
				labels,
				milestones,
				publications,
				firstLightMs,
			});
		};
		const base = hooks.extend ? plan.planKey : null;
		for (let step = 0; step < plan.milestones.length || (base !== null && step === 1); step++) {
			if (cancelled) return finishCancelled(cancelReason);
			if (base !== null && step === 1) {
				const whole = await hooks.extend!();
				if (cancelled) return finishCancelled(cancelReason);
				if (!whole) {
					releaseContinuationOnce('extension-unavailable');
					return finish({
						status: 'withheld',
						reason: 'ws6-extension-unavailable',
						reasons: ['ws6-extension-unavailable'],
						labels,
						milestones,
						publications,
						firstLightMs,
					});
				}
				plan = ws6ExtendedPlan(whole);
			}
			const milestone = plan.milestones[step]!;
			const provisional = base !== null && step === 0;
			const finalSeal = !provisional && step === plan.milestones.length - 1;
			const estimateBytes = hooks.estimateBytes({ step, ranges: milestone.ranges });
			const admission = hooks.admit({ step, ranges: milestone.ranges, estimateBytes });
			if (!admission.ok) {
				releaseContinuationOnce('capacity-denied');
				return finish({
					status: 'capacity-limited',
					reason: admission.reason,
					labels,
					milestones,
					publications,
					firstLightMs,
				});
			}
			const request: Ws6MilestoneRequest = freezeContract({
				contract: WS6_MILESTONE_REQUEST_CONTRACT,
				continuationId,
				tokenId: config.tokenId,
				physicalKey: config.physicalKey,
				realizationKey: config.realizationKey,
				planKey: plan.planKey,
				epochKey: config.epochKey,
				captureKey: config.captureKey,
				step,
				ranges: freezeContract(milestone.ranges.map((r) => ({ ...r }))),
				...(step > 0 ? { expectedContinuationId: continuationId } : {}),
				...(step > 0 && base !== null ? { extendsPlanKey: base } : {}),
				finalSeal,
			});
			const dispatchGeneration = generation;
			const dispatchStartedAtMs = hooks.now();
			let reply: Ws6MilestoneReply<TCandidate> | null;
			try {
				const here = step === 0 ? received : null;
				if (here) received = null;
				reply = here ?? (await hooks.dispatch(request));
			} catch (error) {
				// A cancelled transaction reports cancelled even when its pending dispatch
				// rejects (for example, after the transport aborts on the same signal).
				if (cancelled || generation !== dispatchGeneration) return finishCancelled(cancelReason);
				releaseContinuationOnce('dispatch-error');
				return finish({
					status: 'failed',
					reason: `dispatch-error: ${error instanceof Error ? error.message : String(error)}`,
					labels,
					milestones,
					publications,
					firstLightMs,
				});
			}
			const durationMs = hooks.now() - dispatchStartedAtMs;
			const staleByCancel = cancelled || generation !== dispatchGeneration;
			if (staleByCancel) {
				if (reply?.candidate !== undefined) hooks.releaseCandidate(reply.candidate, 'cancelled');
				return finishCancelled(cancelReason);
			}
			if (reply === null) return finishCancelled('no-reply');
			const discard = (reason: string) => {
				if (reply.candidate !== undefined) hooks.releaseCandidate(reply.candidate, reason);
				releaseContinuationOnce(reason);
			};
			// Identity validation: stale or cross-talk replies are discarded before touching state.
			if (
				reply.contract !== WS6_MILESTONE_REPLY_CONTRACT ||
				reply.continuationId !== continuationId ||
				reply.tokenId !== config.tokenId ||
				reply.physicalKey !== config.physicalKey ||
				reply.realizationKey !== config.realizationKey ||
				reply.planKey !== plan.planKey ||
				reply.epochKey !== config.epochKey ||
				reply.captureKey !== config.captureKey ||
				reply.step !== step ||
				reply.finalSeal !== finalSeal
			) {
				const reason = 'stale-reply';
				discard(reason);
				return finish({
					status: 'stale-discarded',
					reason,
					labels,
					milestones,
					publications,
					firstLightMs,
				});
			}
			const { outcome, candidate } = reply;
			if (outcome === 'progress') {
				const reason = 'progress-without-publication';
				discard(reason);
				return finish({
					status: 'protocol-violation',
					reason,
					labels,
					milestones,
					publications,
					firstLightMs,
				});
			}
			if ((outcome === 'publication') !== (candidate !== undefined)) {
				const reason = 'candidate-transfer-mismatch';
				discard(reason);
				return finish({
					status: 'protocol-violation',
					reason,
					labels,
					milestones,
					publications,
					firstLightMs,
				});
			}
			// A withheld reply is a refusal: it need not claim the requested prefix
			// was sealed and never carries a candidate.
			if (outcome === 'withheld') {
				if (candidate !== undefined) hooks.releaseCandidate(candidate, 'withheld');
				releaseContinuationOnce('withheld');
				const reasons = [
					reply.reason ?? 'withheld',
					...(reply.flags?.failedPhysicalLaw ? ['failed-physical-law'] : []),
					...(reply.flags?.invalidSolver ? ['invalid-solver'] : []),
					...(reply.flags?.inadmissibleGeneration ? ['inadmissible-generation'] : []),
				];
				hooks.onWithheld?.({ step, reasons });
				return finish({
					status: 'withheld',
					reason: reply.reason ?? 'withheld',
					detail: reply.detail,
					reasons,
					labels,
					milestones,
					publications,
					firstLightMs,
				});
			}
			if (
				rangesKey(reply.sealedRanges) !== rangesKey(expectedSealedRanges(plan, milestone)) ||
				!sameSealedTotals(reply.sealedBySource, expectedSealedBySource(plan, milestone))
			) {
				const reason = 'sealed-prefix-mismatch';
				discard(reason);
				return finish({
					status: 'protocol-violation',
					reason,
					labels,
					milestones,
					publications,
					firstLightMs,
				});
			}
			const mergedFlags: Ws6MilestoneReplyFlags = {
				...(config.flags ?? {}),
				...(reply.flags ?? {}),
			};
			const evaluated = evaluateWs6Progress({
				plan,
				committedBySource: reply.sealedBySource,
				realizationKey: config.realizationKey,
				continuationId,
				...(provisional ? { provisional } : {}),
				...ws6ProgressFlagFields(mergedFlags),
			});
			if (!evaluated.ok) {
				discard(evaluated.reason);
				return finish({
					status: 'protocol-violation',
					reason: evaluated.reason,
					labels,
					milestones,
					publications,
					firstLightMs,
				});
			}
			if (evaluated.disposition === 'withheld') {
				if (candidate !== undefined) hooks.releaseCandidate(candidate, 'withheld');
				releaseContinuationOnce('withheld');
				hooks.onWithheld?.({ step, reasons: evaluated.reasons });
				return finish({
					status: 'withheld',
					reason: reply.reason ?? evaluated.reasons[0] ?? 'withheld',
					detail: reply.detail,
					reasons: evaluated.reasons,
					labels,
					milestones,
					publications,
					firstLightMs,
				});
			}
			const progress = evaluated.progress;
			if ((progress.state === 'settled' || progress.state === 'limited') && !finalSeal) {
				const reason = 'terminal-barrier-before-final-seal';
				discard(reason);
				return finish({
					status: 'protocol-violation',
					reason,
					labels,
					milestones,
					publications,
					firstLightMs,
				});
			}
			if (finalSeal && progress.state !== 'settled' && progress.state !== 'limited') {
				const reason = 'terminal-barrier-missing';
				discard(reason);
				return finish({
					status: 'protocol-violation',
					reason,
					labels,
					milestones,
					publications,
					firstLightMs,
				});
			}
			if (outcome === 'publication') {
				let installed: Ws6DeliveryInstallReceipt;
				try {
					installed = hooks.installAtomic(candidate as TCandidate, {
						continuationId,
						step,
						final: finalSeal,
						progress,
						sealedBySource: reply.sealedBySource,
						captureKey: reply.captureKey,
						epochKey: reply.epochKey,
					});
				} catch (error) {
					installed = {
						ok: false,
						reason: `install-exception: ${error instanceof Error ? error.message : String(error)}`,
					};
				}
				if (!installed.ok) {
					hooks.releaseCandidate(candidate as TCandidate, 'install-rejected');
					releaseContinuationOnce('install-rejected');
					return finish({
						status: 'install-rejected',
						reason: installed.reason,
						labels,
						milestones,
						publications,
						firstLightMs,
					});
				}
				publications += 1;
				if (firstLightMs === null && positiveRoots(progress))
					firstLightMs = hooks.now() - startedAtMs;
			} else if (candidate !== undefined) {
				hooks.releaseCandidate(candidate, 'progress-only');
			}
			lastProgress = progress;
			stepDone = step + 1;
			if (labels.length === 0 || labels[labels.length - 1] !== progress.state)
				labels.push(progress.state);
			const record: Ws6MilestoneRecord = freezeContract({
				step,
				ranges: freezeContract(milestone.ranges.map((r) => ({ ...r }))),
				durationMs,
				progress,
			});
			milestones.push(record);
			hooks.onMilestone?.({
				...record,
				continuationId,
				final: finalSeal,
				sealedBySource: reply.sealedBySource,
			});
			if (finalSeal) {
				releaseContinuationOnce('sealed');
				return finish({
					status: progress.state === 'limited' ? 'limited' : 'settled',
					reason: progress.state === 'limited' ? (progress.reason[0] ?? 'limited') : null,
					reasons: progress.reason,
					labels,
					milestones,
					publications,
					firstLightMs,
				});
			}
		}
		// A plan with zero milestones never reaches the terminal barrier.
		releaseContinuationOnce('empty-plan');
		return finish({
			status: 'protocol-violation',
			reason: 'empty-plan',
			labels,
			milestones,
			publications,
			firstLightMs,
		});
	}

	return {
		continuationId,
		start,
		cancel(reason: string) {
			if (cancelled) return;
			cancelled = true;
			cancelReason = reason;
			generation += 1;
			releaseContinuationOnce(reason);
		},
		getStatus() {
			return freezeContract({ cancelled, step: stepDone, lastProgress });
		},
	};
}
