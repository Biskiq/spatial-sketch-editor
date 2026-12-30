/**
 * G4 · CP3C.2 D5 causal reconciliation and unseen-stratum accounting.
 *
 * Keeps `ws6-terminal-checks.ts` as the frozen numeric gate and adds a pure
 * accounting layer: stable physical objective IDs, per-objective cause, complete
 * cause-to-ID mapping, gain re-evaluation and explicit support obligations.
 * Diagnosis never changes a gate verdict: a missed objective stays missed.
 */
import {
	evaluateWs6TerminalChecks,
	ws6ObjectiveNumbers,
	ws6Unproven,
	type Ws6TerminalEvidence,
	type Ws6TerminalGroup,
	type Ws6TerminalObjective,
	type Ws6TerminalTargets,
} from './ws6-terminal-checks';
import { ws6ProvenDark, type Ws6DarkProofs } from './ws6-dark-support';

export type Ws6TerminalCause =
	| 'met'
	| 'variance'
	| 'unproven'
	| 'support-gap'
	| 'bias'
	| 'discretization'
	| 'arithmetic'
	| 'projection'
	| 'solver'
	| 'dark-support-unobserved';

export type Ws6TerminalObjectiveStatus = 'met' | 'missed' | 'unsupported' | 'limited';

/** Controlled-replay residuals for one objective, in the target's units. */
export type Ws6ObjectiveDiagnostics = Partial<
	Record<'variance' | 'bias' | 'discretization' | 'arithmetic' | 'projection' | 'solver', number>
>;

export type Ws6TerminalReconciliationInput = {
	readonly targets: Ws6TerminalTargets;
	readonly evidence: Ws6TerminalEvidence;
	/** Current gains relative to the radiometry of `evidence`; targets are already current. */
	readonly gains?: Readonly<Record<string, number>>;
	/** Proofs that nothing arrives at an objective. One without a complete proof stays `limited`. */
	readonly darkProofs?: Ws6DarkProofs;
	readonly diagnostics?: ReadonlyMap<string, Ws6ObjectiveDiagnostics>;
};

export type Ws6ObjectiveReconciliation = {
	readonly objectiveId: string;
	readonly kind: Ws6TerminalObjective['kind'];
	readonly regionKind: Ws6TerminalObjective['regionKind'];
	readonly channel: number;
	readonly status: Ws6TerminalObjectiveStatus;
	readonly cause: Ws6TerminalCause;
	readonly target: number;
	readonly se: number;
	readonly ratio: number;
	/** Diagnostic residual used for the cause, when one was supplied. */
	readonly diagnosticResidual: number | null;
};

export type Ws6CauseAccount = {
	readonly cause: Ws6TerminalCause;
	readonly objectives: number;
	/** Complete mapping back to every stable physical ID assigned this cause. */
	readonly objectiveIds: readonly string[];
};

export type Ws6TerminalReconciliation = {
	readonly contract: 'g4-ws6-terminal-reconciliation/v1';
	readonly groups: readonly Ws6TerminalGroup[];
	readonly causes: readonly Ws6CauseAccount[];
	readonly objectives: readonly Ws6ObjectiveReconciliation[];
};

const DIAGNOSTIC_CAUSES = [
	'bias',
	'discretization',
	'arithmetic',
	'projection',
	'solver',
	'variance',
] as const;

function pickDiagnosticCause(
	diagnostics: Ws6ObjectiveDiagnostics | undefined,
): { cause: Ws6TerminalCause; residual: number } | null {
	if (!diagnostics) return null;
	let best: { cause: Ws6TerminalCause; residual: number } | null = null;
	for (const cause of DIAGNOSTIC_CAUSES) {
		const residual = diagnostics[cause];
		if (residual === undefined || !Number.isFinite(residual) || residual <= 0) continue;
		if (!best || residual > best.residual) best = { cause, residual };
	}
	return best;
}

/**
 * Reconcile every objective at the current gains. Each objective lands in exactly
 * one cause account; sums of cause counts equal the frozen objective count.
 */
export function reconcileWs6TerminalChecks(
	input: Ws6TerminalReconciliationInput,
): Ws6TerminalReconciliation {
	const { targets, evidence } = input;
	const gains = input.gains ?? {};
	// Frozen gate contract: targets are already current; gains scale noise and gathered
	// weighting relative to the radiometry of `evidence`. Callers rescale targets with
	// `scaleWs6TerminalTargets` first when they change after the evidence was measured.
	const report = evaluateWs6TerminalChecks(targets, evidence, gains);
	const numbers = ws6ObjectiveNumbers(targets, evidence, gains);
	const byCause = new Map<Ws6TerminalCause, string[]>();
	const objectives: Ws6ObjectiveReconciliation[] = [];
	for (const [index, objective] of targets.objectives.entries()) {
		const target = numbers.target[index]!;
		const se = numbers.se[index]!;
		const diagnostic = pickDiagnosticCause(input.diagnostics?.get(objective.objectiveId));
		let status: Ws6TerminalObjectiveStatus;
		let cause: Ws6TerminalCause;
		let residual: number | null = null;
		const unproven = ws6Unproven(evidence, gains, objective.objectiveId);
		if (target === 0 && se === 0 && !unproven) {
			if (ws6ProvenDark(objective.objectiveId, targets.sourceIds, gains, input.darkProofs)) {
				status = 'met';
				cause = 'met';
			} else {
				status = 'limited';
				cause = 'dark-support-unobserved';
			}
		} else if (target === 0) {
			status = 'unsupported';
			cause = diagnostic?.cause ?? 'support-gap';
			residual = diagnostic?.residual ?? null;
		} else if (se > target) {
			// A diagnosed miss is still a miss: diagnosis satisfies accounting only.
			// Without controlled-replay diagnostics the miss cause is unproven, not assumed variance.
			status = 'missed';
			cause = diagnostic?.cause ?? 'unproven';
			residual = diagnostic?.residual ?? null;
		} else if (unproven) {
			// Within target by roots that are too few to say so.
			status = 'unsupported';
			cause = 'unproven';
		} else {
			status = 'met';
			cause = 'met';
		}
		const ids = byCause.get(cause);
		if (ids) ids.push(objective.objectiveId);
		else byCause.set(cause, [objective.objectiveId]);
		objectives.push({
			objectiveId: objective.objectiveId,
			kind: objective.kind,
			regionKind: objective.regionKind,
			channel: objective.channel,
			status,
			cause,
			target,
			se,
			ratio: target === 0 ? (se === 0 ? 0 : Number.POSITIVE_INFINITY) : se / target,
			diagnosticResidual: residual,
		});
	}
	const causes: Ws6CauseAccount[] = [...byCause.entries()]
		.map(([cause, objectiveIds]) => ({ cause, objectives: objectiveIds.length, objectiveIds }))
		.sort((a, b) => (a.cause < b.cause ? -1 : a.cause > b.cause ? 1 : 0));
	return {
		contract: 'g4-ws6-terminal-reconciliation/v1',
		groups: report.groups,
		causes,
		objectives,
	};
}

export type Ws6UnseenStratum = {
	readonly stratumId: string;
	readonly required: boolean;
	readonly observed: boolean;
	/** Conservative nonnegative mass bound when the stratum was not observed. */
	readonly supportBound?: number;
	/** Most missing mass that its goals can take, in the unit of the bound. Zero when not given. */
	readonly allowance?: number;
};

export type Ws6StratumStatus = {
	readonly stratumId: string;
	readonly status: 'observed' | 'bounded' | 'limited' | 'optional-unobserved';
	/** Mass that may be missing, where a rule bounds it; what paths observed needs no bound. */
	readonly supportBound: number | null;
};

/**
 * Every required unseen stratum is observed or bounded within its allowance; else `limited`. A bound
 * wider than that is reported and settles nothing.
 */
export function reconcileWs6Strata(strata: readonly Ws6UnseenStratum[]): {
	readonly strata: readonly Ws6StratumStatus[];
	readonly limited: readonly string[];
} {
	const rows = strata.map((stratum): Ws6StratumStatus => {
		if (stratum.observed)
			return { stratumId: stratum.stratumId, status: 'observed', supportBound: null };
		if (!stratum.required)
			return { stratumId: stratum.stratumId, status: 'optional-unobserved', supportBound: null };
		const { supportBound: bound = Number.NaN, allowance = 0 } = stratum;
		if (!(Number.isFinite(bound) && bound >= 0))
			return { stratumId: stratum.stratumId, status: 'limited', supportBound: null };
		return {
			stratumId: stratum.stratumId,
			status: bound <= allowance ? 'bounded' : 'limited',
			supportBound: bound,
		};
	});
	return {
		strata: rows,
		limited: rows.filter((row) => row.status === 'limited').map((row) => row.stratumId),
	};
}
