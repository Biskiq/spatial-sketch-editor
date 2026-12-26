/**
 * TLA-ts model for the pure plan/progress functions in
 * apps/editor/src/lib/render/g4/ws6-allocation.ts.
 *
 * Calls the real `createWs6ProductionPlan`, `verifyWs6ProductionPlan` and
 * `evaluateWs6Progress`. The state space is a small finite set of committed
 * root counts, flag sets and realization keys for a 2-milestone plan.
 */
import {
	createWs6ProductionPlan,
	evaluateWs6Progress,
	verifyWs6ProductionPlan,
	type Ws6ProductionPlan,
} from "../apps/editor/src/lib/render/g4/ws6-allocation.ts";

const BASE = 32768;

const single = createWs6ProductionPlan({
	sources: [{ sourceId: "sun", targetRoots: 65536, exponent: 1 }],
	replicateCount: 1,
});
if (!single.ok) throw new Error(single.message);
const SINGLE: Ws6ProductionPlan = single.plan;

const multi = createWs6ProductionPlan({
	sources: [
		{ sourceId: "a", targetRoots: BASE, exponent: 0 },
		{ sourceId: "b", targetRoots: BASE * 4, exponent: 2 },
	],
	replicateCount: 8,
});
if (!multi.ok) throw new Error(multi.message);
const MULTI: Ws6ProductionPlan = multi.plan;

const maxPlan = createWs6ProductionPlan({
	sources: [{ sourceId: "s", targetRoots: BASE * 512, exponent: 9 }],
	replicateCount: 8,
});
if (!maxPlan.ok) throw new Error(maxPlan.message);
const MAX_PLAN: Ws6ProductionPlan = maxPlan.plan;

const rejected = [
	[
		"zero-replicates",
		createWs6ProductionPlan({
			sources: [{ sourceId: "a", targetRoots: BASE, exponent: 0 }],
			replicateCount: 0,
		}),
		"invalid-replicate-count",
	],
	[
		"empty-sources",
		createWs6ProductionPlan({ sources: [], replicateCount: 8 }),
		"empty-sources",
	],
	[
		"duplicate-source",
		createWs6ProductionPlan({
			sources: [
				{ sourceId: "a", targetRoots: BASE, exponent: 0 },
				{ sourceId: "a", targetRoots: BASE, exponent: 0 },
			],
			replicateCount: 8,
		}),
		"duplicate-source",
	],
	[
		"empty-source-id",
		createWs6ProductionPlan({
			sources: [{ sourceId: "", targetRoots: BASE, exponent: 0 }],
			replicateCount: 8,
		}),
		"invalid-source",
	],
	[
		"exponent-high",
		createWs6ProductionPlan({
			sources: [{ sourceId: "a", targetRoots: BASE, exponent: 10 }],
			replicateCount: 8,
		}),
		"invalid-exponent",
	],
	[
		"target-mismatch",
		createWs6ProductionPlan({
			sources: [{ sourceId: "a", targetRoots: BASE * 4, exponent: 0 }],
			replicateCount: 8,
		}),
		"target-mismatch",
	],
	[
		"target-not-divisible",
		createWs6ProductionPlan({
			sources: [{ sourceId: "a", targetRoots: BASE, exponent: 0 }],
			replicateCount: 3,
		}),
		"target-not-divisible",
	],
	[
		"replicates-not-block-aligned",
		createWs6ProductionPlan({
			sources: [{ sourceId: "a", targetRoots: BASE, exponent: 0 }],
			replicateCount: 256,
		}),
		"milestone-not-block-aligned",
	],
] as const;

function shapeOk(plan: Ws6ProductionPlan): boolean {
	if (plan.milestones.length === 0) return false;
	const steps = plan.milestones.length;
	for (const source of plan.sources) {
		if (source.milestones.length === 0 || source.milestones.length > steps) return false;
		const last = source.milestones[source.milestones.length - 1]!;
		if (last.cumulativePerReplicate !== source.targetPerReplicate) return false;
	}
	for (let step = 0; step < steps; step++) {
		const milestone = plan.milestones[step]!;
		if (milestone.step !== step) return false;
		const expectedRanges = new Map<string, { first: number; count: number }>();
		for (const source of plan.sources) {
			const entry = milestone.sources.find((s) => s.sourceId === source.sourceId);
			if (!entry) return false;
			const prevTotal =
				step === 0 ? 0 : Math.min(source.targetRoots, BASE * 2 ** (step - 1));
			const total = Math.min(source.targetRoots, BASE * 2 ** step);
			const append = (total - prevTotal) / plan.replicateCount;
			const cumulative = total / plan.replicateCount;
			if (entry.appendPerReplicate !== append) return false;
			if (entry.cumulativePerReplicate !== cumulative) return false;
			if (cumulative % 256 !== 0 || append % 256 !== 0) return false;
			if (append > 0) {
				for (let r = 0; r < plan.replicateCount; r++)
					expectedRanges.set(`${source.sourceId}:${r}`, {
						first: cumulative - append,
						count: append,
					});
			}
		}
		if (milestone.ranges.length !== expectedRanges.size) return false;
		const seen = new Set<string>();
		for (const range of milestone.ranges) {
			const key = `${range.sourceId}:${range.replicateIndex}`;
			const expected = expectedRanges.get(key);
			if (!expected || seen.has(key)) return false;
			seen.add(key);
			if (range.firstOrdinal !== expected.first || range.count !== expected.count) return false;
		}
	}
	return true;
}

// ---------------------------------------------------------------------------
// Bounded nondeterministic inputs for evaluateWs6Progress on SINGLE.
// ---------------------------------------------------------------------------
export type CommittedCase =
	| "zero"
	| "one"
	| "below-block"
	| "step0"
	| "between"
	| "near-target"
	| "at-target"
	| "over-target"
	| "negative";

let committedCase: CommittedCase = "zero";
let flagCase: "none" | "limited" | "withheld" = "none";
let realizationCase: "valid" | "empty" = "valid";

function committedRoots(c: CommittedCase): number {
	if (c === "zero") return 0;
	if (c === "one") return 1;
	if (c === "below-block") return 4096;
	if (c === "step0") return 32768;
	if (c === "between") return 49152;
	if (c === "near-target") return 65535;
	if (c === "at-target") return 65536;
	if (c === "over-target") return 65537;
	return -1;
}

function evaluateNow() {
	return evaluateWs6Progress({
		plan: SINGLE,
		committedBySource: { sun: [committedRoots(committedCase)] },
		realizationKey: realizationCase === "valid" ? "realization-key" : "",
		...(flagCase === "limited" ? { unresolvedDiscovery: true } : {}),
		...(flagCase === "withheld" ? { failedPhysicalLaw: true } : {}),
	});
}

export const chooseCommitted = (next: CommittedCase) => {
	if (committedCase === next) return;
	committedCase = next;
};

export const chooseFlags = (next: "none" | "limited" | "withheld") => {
	if (flagCase === next) return;
	flagCase = next;
};

export const chooseRealization = (next: "valid" | "empty") => {
	if (realizationCase === next) return;
	realizationCase = next;
};

// ---------------------------------------------------------------------------
// Invariants.
// ---------------------------------------------------------------------------
export const singlePlanValid = () =>
	verifyWs6ProductionPlan(SINGLE).ok && SINGLE.planKey.length > 0 && shapeOk(SINGLE);

export const multiPlanValid = () =>
	MULTI.replicateCount === 8 &&
	verifyWs6ProductionPlan(MULTI).ok &&
	MULTI.milestones.length === 3 &&
	shapeOk(MULTI);

export const maxPlanValid = () =>
	MAX_PLAN.milestones.length === 10 && verifyWs6ProductionPlan(MAX_PLAN).ok && shapeOk(MAX_PLAN);

export const invalidInputsRejected = () =>
	rejected.every(([, result, reason]) => !result.ok && result.reason === reason);

export const progressMatchesSpec = () => {
	const result = evaluateNow();
	if (realizationCase === "empty")
		return !result.ok && result.reason === "invalid-realization-key";
	if (flagCase === "withheld")
		return (
			result.ok &&
			result.disposition === "withheld" &&
			result.reasons.length === 1 &&
			result.reasons[0] === "failed-physical-law" &&
			result.reasons[0] === "failed-physical-law"
		);
	const n = committedRoots(committedCase);
	if (n < 0) return !result.ok && result.reason === "invalid-committed-count";
	if (n > 65536) return !result.ok && result.reason === "committed-exceeds-target";
	if (!result.ok || result.disposition !== "publication") return false;
	const progress = result.progress;
	if (n === 0)
		return progress.state === "first" && progress.step === 0 && progress.reason.length === 0;
	if (n < 65536)
		return (
			progress.state === "refining" &&
			progress.step === (n >= 32768 ? 1 : 0) &&
			progress.reason.length === 0
		);
	if (flagCase === "limited")
		return (
			progress.state === "limited" &&
			progress.step === 2 &&
			progress.reason.length === 1 &&
			progress.reason[0] === "unresolved-discovery"
		);
	return progress.state === "settled" && progress.step === 2 && progress.reason.length === 0;
};
