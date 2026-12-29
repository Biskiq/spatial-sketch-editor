/**
 * G4 · CP3C.2 D5 controlled-replay cause diagnostics.
 *
 * Pure accounting over the production replicate capture. For every missed or
 * unsupported terminal objective it reproduces the gate's scored slot, then
 * replays the captured stochastic technique streams with their own means
 * substituted inside each source/replicate. When that controlled replay clears
 * the miss, the miss is fully explained by sampling variance and receives a
 * positive `variance` diagnostic. An independent reference mean supplies a
 * `bias` residual; explicit residuals from other controlled replays are passed
 * through unchanged. No value is invented and no gate verdict is changed.
 */
import {
	WS6_ATTRIBUTION_TECHNIQUES,
	type Ws6TerminalReplicates,
} from './ws6-attribution';
import {
	reconcileWs6TerminalChecks,
	type Ws6ObjectiveDiagnostics,
	type Ws6TerminalReconciliation,
	type Ws6TerminalReconciliationInput,
} from './ws6-terminal-reconciliation';
import type {
	Ws6TerminalEvidence,
	Ws6TerminalObjective,
	Ws6TerminalTargets,
} from './ws6-terminal-checks';

export type Ws6CauseReplayOptions = {
	/** Production evidence used by the gate; its variance is the production SE. */
	readonly evidence?: Ws6TerminalEvidence;
	/** Independent reference mean per objective ID at the scored slot, in target units. */
	readonly referenceMeans?: ReadonlyMap<string, number>;
	/** Explicit residuals from other controlled replays (discretization, arithmetic, …). */
	readonly residuals?: ReadonlyMap<string, Ws6ObjectiveDiagnostics>;
};

const DIAGNOSTIC_FIELDS = [
	'variance',
	'bias',
	'discretization',
	'arithmetic',
	'projection',
	'solver',
] as const;

const slotCount = (objective: Ws6TerminalObjective): number =>
	objective.kind === 'peak' ? objective.leaves.length : 1;

/** Current target of every objective using the same equations as the gate. */
export function ws6ObjectiveTargetMap(
	targets: Ws6TerminalTargets,
	evidence: Pick<Ws6TerminalEvidence, 'varianceBySource' | 'gatheredBySource'>,
	gains: Readonly<Record<string, number>> = {},
): ReadonlyMap<string, number> {
	const out = new Map<string, number>();
	for (const [index, objective] of targets.objectives.entries()) {
		const gathered = (evidence.gatheredBySource ?? []).reduce(
			(total, scales, s) =>
				total + (gains[targets.sourceIds[s]!] ?? 1) * (scales[index] ?? 0),
			0,
		);
		const total = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);
		out.set(
			objective.objectiveId,
			Math.max(
				objective.fraction * (total(objective.scaleBySource) + gathered),
				objective.floorFraction * total(objective.floorBySource),
			),
		);
	}
	return out;
}

/** Express replay residuals as fractions of each objective's target. */
export function normalizeWs6ReplayDiagnostics(
	diagnostics: ReadonlyMap<string, Ws6ObjectiveDiagnostics>,
	targets: Ws6TerminalTargets,
	evidence: Pick<Ws6TerminalEvidence, 'varianceBySource' | 'gatheredBySource'>,
	gains: Readonly<Record<string, number>> = {},
): ReadonlyMap<string, Ws6ObjectiveDiagnostics> {
	const targetById = ws6ObjectiveTargetMap(targets, evidence, gains);
	const out = new Map<string, Ws6ObjectiveDiagnostics>();
	for (const [id, diagnosticsEntry] of diagnostics) {
		const target = targetById.get(id);
		if (target === undefined || !(target > 0) || !Number.isFinite(target)) continue;
		const normalized: Ws6ObjectiveDiagnostics = {};
		for (const field of DIAGNOSTIC_FIELDS) {
			const value = diagnosticsEntry[field];
			if (value === undefined || !Number.isFinite(value)) continue;
			normalized[field] = value / target;
		}
		if (Object.keys(normalized).length > 0) out.set(id, normalized);
	}
	return out;
}

/** Scale target-normalized replay residuals back to current target units. */
export function scaleWs6ReplayDiagnostics(
	fractions: ReadonlyMap<string, Ws6ObjectiveDiagnostics>,
	targetById: ReadonlyMap<string, number>,
): ReadonlyMap<string, Ws6ObjectiveDiagnostics> {
	const out = new Map<string, Ws6ObjectiveDiagnostics>();
	for (const [id, fraction] of fractions) {
		const target = targetById.get(id);
		if (target === undefined || !(target > 0) || !Number.isFinite(target)) continue;
		const scaled: Ws6ObjectiveDiagnostics = {};
		for (const field of DIAGNOSTIC_FIELDS) {
			const value = fraction[field];
			if (value === undefined || !Number.isFinite(value)) continue;
			scaled[field] = value * target;
		}
		if (Object.keys(scaled).length > 0) out.set(id, scaled);
	}
	return out;
}

const techniqueKey = (
	sourceId: string,
	technique: string,
	objectiveId: string,
	slot: number,
): string => `${sourceId}\0${technique}\0${objectiveId}\0${slot}`;

function sampleMean(values: readonly number[]): number {
	let mean = 0;
	for (const value of values) mean += value / values.length;
	return mean;
}

function sampleVarianceOfMean(values: readonly number[]): number {
	const n = values.length;
	if (n < 2) return 0;
	let mean = 0;
	for (const value of values) mean += value / n;
	let squares = 0;
	for (const value of values) squares += (value - mean) ** 2;
	return squares / (n * (n - 1));
}

const allFinite = (values: readonly number[]): boolean =>
	values.every((value) => Number.isFinite(value));

function mergeDiagnostic(
	target: Ws6ObjectiveDiagnostics,
	source: Ws6ObjectiveDiagnostics | undefined,
): void {
	if (!source) return;
	for (const field of DIAGNOSTIC_FIELDS) {
		const value = source[field];
		if (value === undefined || !Number.isFinite(value)) continue;
		const previous = target[field];
		target[field] = previous === undefined ? value : Math.max(previous, value);
	}
}

function mergeMaps(
	base: ReadonlyMap<string, Ws6ObjectiveDiagnostics>,
	extra: ReadonlyMap<string, Ws6ObjectiveDiagnostics> | undefined,
): ReadonlyMap<string, Ws6ObjectiveDiagnostics> {
	if (!extra || extra.size === 0) return base;
	const merged = new Map<string, Ws6ObjectiveDiagnostics>();
	for (const [id, value] of base) merged.set(id, { ...value });
	for (const [id, value] of extra) {
		const target: Ws6ObjectiveDiagnostics = { ...(merged.get(id) ?? {}) };
		mergeDiagnostic(target, value);
		merged.set(id, target);
	}
	return merged;
}

/**
 * Controlled-replay diagnostics for every missed or unsupported objective.
 *
 * Production SE comes from `options.evidence` when supplied (as the gate uses
 * it), otherwise from the capture's independent technique streams. Variance of
 * the scored slot that evidence holds beyond the captured technique streams is
 * not removed by mean-substitution, so it stays `unproven` unless another
 * controlled replay explains it.
 */
export function buildWs6ReplayDiagnostics(
	targets: Ws6TerminalTargets,
	capture: Ws6TerminalReplicates,
	options: Ws6CauseReplayOptions = {},
): ReadonlyMap<string, Ws6ObjectiveDiagnostics> {
	let replicates = 0;
	for (const entry of capture.techniques) {
		for (const slot of entry.slots) replicates = Math.max(replicates, slot.values.length);
	}
	const out = new Map<string, Ws6ObjectiveDiagnostics>();
	if (replicates < 2) return out;

	const valuesByKey = new Map<string, readonly number[]>();
	const invalidObjectives = new Set<string>();
	for (const entry of capture.techniques) {
		for (const slot of entry.slots) {
			if (slot.values.length !== replicates || !allFinite(slot.values)) {
				invalidObjectives.add(slot.objectiveId);
				continue;
			}
			valuesByKey.set(
				techniqueKey(entry.sourceId, entry.technique, slot.objectiveId, slot.slot),
				slot.values,
			);
		}
	}

	const gatheredBySource = capture.gatheredBySource ?? options.evidence?.gatheredBySource ?? [];
	let slotCursor = 0;
	for (const [objectiveIndex, objective] of targets.objectives.entries()) {
		const slots = slotCount(objective);
		const slotBase = slotCursor;
		slotCursor += slots;
		const id = objective.objectiveId;
		if (invalidObjectives.has(id)) continue;

		const captureVarBySlot: number[][] = [];
		const productionVarBySlot: number[] = [];
		const hasCaptureBySlot: boolean[] = [];
		const meanBySlot: number[] = [];
		let invalid = false;

		for (let slot = 0; slot < slots; slot++) {
			const key = (sourceId: string, technique: string) =>
				techniqueKey(sourceId, technique, id, slot);
			const captureVars: number[] = [];
			let hasCapture = false;
			let meanSum = 0;
			for (const sourceId of targets.sourceIds) {
				let sourceVar = 0;
				for (const technique of WS6_ATTRIBUTION_TECHNIQUES) {
					const values = valuesByKey.get(key(sourceId, technique));
					if (!values) continue;
					hasCapture = true;
					sourceVar += sampleVarianceOfMean(values);
					meanSum += sampleMean(values);
				}
				captureVars.push(sourceVar);
			}
			let productionVar: number;
			if (options.evidence) {
				productionVar = 0;
				for (const [sourceIndex] of targets.sourceIds.entries()) {
					const value = options.evidence.varianceBySource[sourceIndex]?.[slotBase + slot];
					if (value === undefined || !Number.isFinite(value)) {
						invalid = true;
						break;
					}
					productionVar += value;
				}
			} else {
				productionVar = captureVars.reduce((total, value) => total + value, 0);
			}
			captureVarBySlot.push(captureVars);
			productionVarBySlot.push(productionVar);
			hasCaptureBySlot.push(hasCapture);
			meanBySlot.push(meanSum);
		}
		if (invalid) continue;

		let worstSlot = 0;
		let worstVariance = -1;
		for (let slot = 0; slot < slots; slot++) {
			const value = productionVarBySlot[slot]!;
			if (value > worstVariance) {
				worstVariance = value;
				worstSlot = slot;
			}
		}
		if (!(worstVariance >= 0) || !Number.isFinite(worstVariance)) continue;
		const productionSe = Math.sqrt(Math.max(0, worstVariance));

		const gathered = gatheredBySource.reduce(
			(total, scales) => total + (scales[objectiveIndex] ?? 0),
			0,
		);
		const scaleSum = objective.scaleBySource.reduce((total, value) => total + value, 0);
		const floorSum = objective.floorBySource.reduce((total, value) => total + value, 0);
		const target = Math.max(
			objective.fraction * (scaleSum + gathered),
			objective.floorFraction * floorSum,
		);
		if (!Number.isFinite(target)) continue;

		const missed = target > 0 && productionSe > target;
		const unsupported = target === 0 && productionSe > 0;
		if (!missed && !unsupported) continue;

		const diagnostics: Ws6ObjectiveDiagnostics = {};
		const worstSlotGlobal = slotBase + worstSlot;
		if (missed) {
			// Mean-substitute every captured stochastic technique inside each
			// source and replicate, then take the joint replicate variance. With
			// all stochastic streams substituted their own variance is zero; any
			// evidence variance not present in the capture remains unexplained.
			let substitutedVariance = 0;
			for (const [sourceIndex, sourceId] of targets.sourceIds.entries()) {
				const byReplicate = new Array<number>(replicates).fill(0);
				for (const technique of WS6_ATTRIBUTION_TECHNIQUES) {
					const values = valuesByKey.get(
						techniqueKey(sourceId, technique, id, worstSlot),
					);
					if (!values) continue;
					const mean = sampleMean(values);
					for (let r = 0; r < replicates; r++) byReplicate[r]! += mean;
				}
				substitutedVariance += sampleVarianceOfMean(byReplicate);
				if (options.evidence) {
					const evidenceVariance =
						options.evidence.varianceBySource[sourceIndex]?.[worstSlotGlobal] ?? 0;
					const capturedVariance = captureVarBySlot[worstSlot]?.[sourceIndex] ?? 0;
					substitutedVariance += Math.max(0, evidenceVariance - capturedVariance);
				}
			}
			const substitutedSe = Math.sqrt(Math.max(0, substitutedVariance));
			if (substitutedSe <= target) {
				const residual = productionSe - substitutedSe;
				if (Number.isFinite(residual) && residual > 0) diagnostics.variance = residual;
			}
		}

		if (hasCaptureBySlot[worstSlot] && options.referenceMeans?.has(id)) {
			const reference = options.referenceMeans.get(id);
			if (reference !== undefined && Number.isFinite(reference)) {
				const residual = Math.abs(meanBySlot[worstSlot]! - reference);
				if (Number.isFinite(residual) && residual > 0) diagnostics.bias = residual;
			}
		}

		mergeDiagnostic(diagnostics, options.residuals?.get(id));
		if (Object.keys(diagnostics).length > 0) out.set(id, diagnostics);
	}
	return out;
}

/**
 * Reconcile with controlled-replay diagnostics from the production capture.
 * Explicit diagnostics supplied by the caller merge with the replay residuals
 * by taking the larger residual for each cause.
 */
export function reconcileWs6TerminalChecksWithReplay(
	input: Ws6TerminalReconciliationInput,
	capture: Ws6TerminalReplicates,
	options: Omit<Ws6CauseReplayOptions, 'evidence'> = {},
): Ws6TerminalReconciliation {
	const replay = buildWs6ReplayDiagnostics(input.targets, capture, {
		...options,
		evidence: input.evidence,
	});
	return reconcileWs6TerminalChecks({
		...input,
		diagnostics: mergeMaps(replay, input.diagnostics),
	});
}
