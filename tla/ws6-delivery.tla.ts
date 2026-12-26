/**
 * TLA-ts model for apps/editor/src/lib/render/g4/ws6-delivery.ts.
 *
 * Drives the real `createWs6DeliveryTransaction` through a canonical
 * 2-milestone plan (1 source, 1 replicate; the production controller uses 8,
 * dropped here to keep the nondeterministic search tractable) with
 * nondeterministic replies, admission refusals, install failures and
 * cancellation. The transaction's own closure state is checked directly. The
 * mirrored variables below only make each step readable in the trace.
 */
import {
	createWs6DeliveryTransaction,
	WS6_MILESTONE_REPLY_CONTRACT,
	type Ws6DeliveryResult,
	type Ws6MilestoneReply,
	type Ws6MilestoneReplyFlags,
	type Ws6MilestoneRequest,
} from "../apps/editor/src/lib/render/g4/ws6-delivery.ts";
import {
	createWs6ProductionPlan,
	type Ws6MilestoneRange,
	type Ws6ProductionPlan,
} from "../apps/editor/src/lib/render/g4/ws6-allocation.ts";

const created = createWs6ProductionPlan({
	sources: [{ sourceId: "sun", targetRoots: 65536, exponent: 1 }],
	replicateCount: 1,
});
if (!created.ok) throw new Error(created.message);
const plan: Ws6ProductionPlan = created.plan;
const MILESTONES = plan.milestones.length;

const TOKEN_ID = 1;
const PHYSICAL_KEY = "physical-key";
const REALIZATION_KEY = "realization-key";
const EPOCH_KEY = "epoch-key";
const CAPTURE_KEY = "capture-key";

export type ReplyKind =
	| "publication"
	| "limited"
	| "withheld-outcome"
	| "withheld-flag"
	| "progress-no-candidate"
	| "progress-with-candidate"
	| "publication-missing-candidate"
	| "stale-step"
	| "stale-token"
	| "noncumulative-prefix"
	| "wrong-sealed-total"
	| "empty-prefix"
	| "null"
	| "reject";

export type Candidate = { readonly id: string };

type Waiter = {
	resolve: ((reply: Ws6MilestoneReply<Candidate> | null) => void) | null;
	reject: ((error: Error) => void) | null;
};
const waiter: Waiter = { resolve: null, reject: null };

// ---------------------------------------------------------------------------
// Mirrored observable state (makes each step readable in the trace).
// ---------------------------------------------------------------------------
let started = false;
let finished = false;
let awaitingReply = false;
let pendingStep = -1;
let pendingFinalSeal = false;
let lastReplyKind: ReplyKind = "publication";
let status = "none";
let resultReason = "";
let resultReasons = 0;
let resultIncumbent = false;
let publishCount = 0;
let installOkCount = 0;
let installFinalCount = 0;
let installNonFinalCount = 0;
let releaseCount = 0;
let lastReleaseReason = "none";
let installsAfterCancel = 0;
let installKindViolations = 0;
let terminalBeforeFinalInstalls = 0;
let cancelRequested = false;
let candidateViolations = 0;
let progressState: "none" | "first" | "refining" | "settled" | "limited" = "none";
let installState: "none" | "first" | "refining" | "settled" | "limited" = "none";
let c0: "none" | "pending" | "installed" | "released" = "none";
let c1: "none" | "pending" | "installed" | "released" = "none";
let denyAdmissionFrom: -1 | 0 | 1 = -1;
let installMode: "accept" | "reject" | "throw" = "accept";

function cumulativeRanges(step: number): Ws6MilestoneRange[] {
	const result: Ws6MilestoneRange[] = [];
	for (let s = 0; s <= step && s < MILESTONES; s++)
		for (const range of plan.milestones[s]!.ranges) result.push({ ...range });
	return result;
}

function sealedTotals(step: number): Record<string, number[]> {
	const result: Record<string, number[]> = {};
	const milestone = plan.milestones[step]!;
	for (const source of plan.sources) {
		const entry = milestone.sources.find((s) => s.sourceId === source.sourceId);
		const perReplicate = entry?.cumulativePerReplicate ?? 0;
		result[source.sourceId] = new Array<number>(plan.replicateCount).fill(perReplicate);
	}
	return result;
}

function markCandidatePending(step: number): boolean {
	if (step === 0) {
		if (c0 !== "none") {
			candidateViolations += 1;
			return false;
		}
		c0 = "pending";
		return true;
	}
	if (step === 1) {
		if (c1 !== "none") {
			candidateViolations += 1;
			return false;
		}
		c1 = "pending";
		return true;
	}
	candidateViolations += 1;
	return false;
}

function baseReply(
	step: number,
	outcome: "publication" | "progress" | "withheld",
): Ws6MilestoneReply<Candidate> {
	return {
		contract: WS6_MILESTONE_REPLY_CONTRACT,
		continuationId: tx.continuationId,
		tokenId: TOKEN_ID,
		physicalKey: PHYSICAL_KEY,
		realizationKey: REALIZATION_KEY,
		planKey: plan.planKey,
		epochKey: EPOCH_KEY,
		captureKey: CAPTURE_KEY,
		step,
		finalSeal: pendingFinalSeal,
		sealedRanges: cumulativeRanges(step),
		sealedBySource: sealedTotals(step),
		outcome,
		candidate: { id: `c${step}` },
	};
}

const hooks = {
	now: () => 0,
	estimateBytes: () => 1,
	admit: ({ step }: { readonly step: number }) => {
		if (denyAdmissionFrom >= 0 && step >= denyAdmissionFrom)
			return { ok: false as const, reason: "capacity-denied" };
		return { ok: true as const };
	},
	dispatch: (request: Ws6MilestoneRequest): Promise<Ws6MilestoneReply<Candidate> | null> => {
		pendingStep = request.step;
		pendingFinalSeal = request.finalSeal;
		awaitingReply = true;
		return new Promise<Ws6MilestoneReply<Candidate> | null>((resolve, reject) => {
			waiter.resolve = resolve;
			waiter.reject = reject;
		});
	},
	installAtomic: (candidate, meta) => {
		const slot = candidate.id === "c0" ? c0 : c1;
		if (slot !== "pending") candidateViolations += 1;
		if (cancelRequested) installsAfterCancel += 1;
		if (lastReplyKind !== "publication" && lastReplyKind !== "limited")
			installKindViolations += 1;
		// The real transaction derives the barrier from evaluateWs6Progress:
		// only a final-seal reply may report settled or limited.
		if ((meta.progress.state === "settled" || meta.progress.state === "limited") && !meta.final)
			terminalBeforeFinalInstalls += 1;
		if (installMode === "throw") throw new Error("install-failed");
		if (installMode === "reject") return { ok: false as const, reason: "install-rejected" };
		if (candidate.id === "c0") c0 = "installed";
		else c1 = "installed";
		installOkCount += 1;
		if (meta.final) installFinalCount += 1;
		else installNonFinalCount += 1;
		return { ok: true as const };
	},
	releaseCandidate: (candidate: Candidate) => {
		const slot = candidate.id === "c0" ? c0 : c1;
		if (slot !== "pending") candidateViolations += 1;
		if (candidate.id === "c0") c0 = "released";
		else c1 = "released";
	},
	releaseContinuation: (id: string) => {
		releaseCount += 1;
		if (id !== tx.continuationId) candidateViolations += 1;
	},
	onMilestone: (meta: {
		readonly progress: { readonly state: "first" | "refining" | "settled" | "limited" };
	}) => {
		progressState = meta.progress.state;
	},
};

const tx = createWs6DeliveryTransaction<Candidate>(
	{
		plan,
		tokenId: TOKEN_ID,
		physicalKey: PHYSICAL_KEY,
		realizationKey: REALIZATION_KEY,
		epochKey: EPOCH_KEY,
		captureKey: CAPTURE_KEY,
	},
	hooks,
);

function recordResult(result: Ws6DeliveryResult): void {
	finished = true;
	status = result.status;
	publishCount = result.publications;
	resultReason = result.reason ?? "";
	resultReasons = result.reasons.length;
	resultIncumbent = result.incumbentRetained;
	lastReleaseReason = result.reason ?? result.status;
	if (result.lastProgress) installState = result.lastProgress.state;
}

// ---------------------------------------------------------------------------
// Actions.
// ---------------------------------------------------------------------------
export const begin = () => {
	if (started || finished) return;
	started = true;
	void tx.start().then(recordResult);
};

export const setDenyAdmission = (from: -1 | 0 | 1) => {
	if (denyAdmissionFrom === from) return;
	denyAdmissionFrom = from;
};

export const setInstallMode = (mode: "accept" | "reject" | "throw") => {
	if (installMode === mode) return;
	installMode = mode;
};

export const cancelNow = (reason: "navigation" | "epoch" | "dispose") => {
	if (finished) return;
	cancelRequested = true;
	lastReleaseReason = reason;
	tx.cancel(reason);
};

export const reply = (kind: ReplyKind) => {
	if (!started || finished || !awaitingReply) return;
	const resolve = waiter.resolve;
	const reject = waiter.reject;
	if (resolve === null || reject === null) return;
	awaitingReply = false;
	waiter.resolve = null;
	waiter.reject = null;
	lastReplyKind = kind;
	const step = pendingStep;
	if (kind === "reject") {
		reject(new Error("worker-lost"));
		return;
	}
	if (kind === "null") {
		resolve(null);
		return;
	}
	const base = baseReply(step, "publication");
	let value: Ws6MilestoneReply<Candidate>;
	if (kind === "publication") value = base;
	else if (kind === "limited") {
		const flags: Ws6MilestoneReplyFlags = { unresolvedDiscovery: true };
		value = { ...base, flags, reason: "unresolved-discovery" };
	} else if (kind === "withheld-outcome") value = { ...base, outcome: "withheld", candidate: undefined, sealedRanges: [], sealedBySource: {}, reason: "failed-physical-law" };
	else if (kind === "withheld-flag") value = { ...base, flags: { failedPhysicalLaw: true }, reason: "failed-physical-law" };
	else if (kind === "progress-no-candidate") value = { ...base, outcome: "progress", candidate: undefined };
	else if (kind === "progress-with-candidate") value = { ...base, outcome: "progress" };
	else if (kind === "publication-missing-candidate") value = { ...base, candidate: undefined };
	else if (kind === "stale-step") value = { ...base, step: step + 10 };
	else if (kind === "stale-token") value = { ...base, tokenId: 99 };
	else if (kind === "noncumulative-prefix")
		// Drop the last cumulative range so the prefix is incomplete at every step.
		value = { ...base, sealedRanges: cumulativeRanges(step).slice(0, -1) };
	else if (kind === "wrong-sealed-total") value = { ...base, sealedBySource: { sun: [1] } };
	else value = { ...base, sealedRanges: [] };
	if (value.candidate !== undefined) {
		if (!markCandidatePending(step)) return;
	}
	resolve(value);
};

// ---------------------------------------------------------------------------
// Invariants.
// ---------------------------------------------------------------------------
export const releaseAtMostOnce = () => releaseCount <= 1;

export const releasesExactlyOnceWhenFinished = () => !finished || releaseCount === 1;

export const noCandidateViolations = () => candidateViolations === 0;

export const noPendingCandidates = () => c0 !== "pending" && c1 !== "pending";

export const noPendingReplyWhenFinished = () => !finished || !awaitingReply;

export const noInstallAfterCancel = () => installsAfterCancel === 0;

export const cancelAlwaysWins = () => !finished || !cancelRequested || status === "cancelled";

export const installsMatchPublications = () => !finished || installOkCount === publishCount;

export const installsNeverExceedMilestones = () => installOkCount <= MILESTONES;

export const noBadKindInstalls = () => installKindViolations === 0;

export const noTerminalBeforeFinalSealInstalls = () => terminalBeforeFinalInstalls === 0;

export const settledMeansFinalBarrier = () =>
	!finished ||
	(status !== "settled" && status !== "limited") ||
	(installOkCount === MILESTONES &&
		installFinalCount === 1 &&
		installNonFinalCount === MILESTONES - 1 &&
		progressState === status &&
		resultIncumbent);

export const settledHasNoReasons = () => !finished || status !== "settled" || resultReasons === 0;

export const limitedHasReasons = () => !finished || status !== "limited" || resultReasons > 0;

export const withheldHasReasons = () => !finished || status !== "withheld" || resultReasons > 0;

export const incumbentMatchesAcceptedProgress = () =>
	!finished || resultIncumbent === (publishCount > 0 && installState !== "none");

export const withheldNeverClaimsTerminal = () =>
	!finished || status !== "withheld" || (progressState !== "settled" && progressState !== "limited");

export const lastReplyMustBePublicationToInstall = () =>
	!finished ||
	(status !== "settled" && status !== "limited") ||
	lastReplyKind === "publication" ||
	lastReplyKind === "limited";

export const withheldReasonRecorded = () =>
	!finished || status !== "withheld" || resultReason.length > 0;
