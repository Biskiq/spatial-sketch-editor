/**
 * G4 Stage 6b WS5 · pure cancellation evidence summary and SAB disposition.
 *
 * Shared by `m2-responsiveness-abba.mjs` and Vitest unit tests so missing,
 * insufficient, or unconfirmed cancellation evidence ALWAYS produces an
 * explicit `inconclusive` or `failed` disposition — never a fallback of 0 ms
 * or a false `message-channel-abort` pass.
 */

/**
 * Nearest-rank percentile, returning `null` for an empty sample set.
 * @param {readonly number[]} values
 * @param {number} p
 * @returns {number | null}
 */
export function nearestRankPercentile(values, p) {
	const finite = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
	if (finite.length === 0) return null;
	const sorted = [...finite].sort((a, b) => a - b);
	const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
	return sorted[idx] ?? null;
}

/**
 * @typedef {{
 *   readonly armed?: boolean;
 *   readonly aborted?: boolean;
 *   readonly confirmed?: boolean;
 *   readonly workerReportedMs?: number;
 *   readonly latencyMs?: number;
 *   readonly reason?: string;
 * }} CancellationTrialLike
 */

/**
 * Summarize raw cancellation trials into explicit counts, nearest-rank
 * percentiles, and a strict status (`passed` | `failed` | `inconclusive`).
 * @param {readonly CancellationTrialLike[]} trials
 * @param {{ readonly minArmed?: number; readonly limitMs?: number }} [options]
 */
export function summarizeCancellationTrials(trials, options = {}) {
	const minArmed = options.minArmed ?? 3;
	const limitMs = options.limitMs ?? 50;

	const attempted = trials.length;
	const armedTrials = trials.filter((t) => t.armed === true);
	const abortedTrials = armedTrials.filter((t) => t.aborted === true);
	const confirmedTrials = abortedTrials.filter((t) => t.confirmed === true);

	/** @type {number[]} */
	const workerReportedMs = [];
	/** @type {number[]} */
	const pollObservedMs = [];
	for (const t of confirmedTrials) {
		if (typeof t.workerReportedMs === 'number' && Number.isFinite(t.workerReportedMs) && t.workerReportedMs >= 0)
			workerReportedMs.push(t.workerReportedMs);
		if (typeof t.latencyMs === 'number' && Number.isFinite(t.latencyMs))
			pollObservedMs.push(t.latencyMs);
	}

	const p50Ms = nearestRankPercentile(workerReportedMs, 50);
	const p95Ms = workerReportedMs.length === confirmedTrials.length
		? nearestRankPercentile(workerReportedMs, 95)
		: null;
	const maxMs = workerReportedMs.length > 0 ? Math.max(...workerReportedMs) : null;
	const pollObservedP95Ms = nearestRankPercentile(pollObservedMs, 95);

	const armed = armedTrials.length;
	const aborted = abortedTrials.length;
	const confirmed = confirmedTrials.length;

	const sufficientArmed = armed >= minArmed;
	const allArmedConfirmed = armed > 0 && confirmed === armed;

	/** @type {'passed' | 'failed' | 'inconclusive'} */
	let status;
	/** @type {string} */
	let reason;
	if (!sufficientArmed) {
		status = 'inconclusive';
		reason = armed === 0 ? 'no-armed-trials' : 'insufficient-armed-trials';
	} else if (!allArmedConfirmed) {
		status = 'failed';
		reason = 'unconfirmed-armed-cancellations';
	} else if (p95Ms === null || !Number.isFinite(p95Ms)) {
		status = 'inconclusive';
		reason = 'missing-latency-observations';
	} else if (p95Ms > limitMs) {
		status = 'failed';
		reason = 'p95-exceeds-limit';
	} else {
		status = 'passed';
		reason = 'within-limit';
	}

	return {
		attempted,
		armed,
		aborted,
		confirmed,
		minArmed,
		limitMs,
		p50Ms,
		p95Ms,
		maxMs,
		pollObservedP95Ms,
		sufficientArmed,
		allArmedConfirmed,
		valid: status === 'passed' || status === 'failed',
		status,
		reason,
	};
}

/**
 * @typedef {{
 *   readonly ok?: boolean;
 *   readonly cancelLatencyP95Ms?: number | null;
 *   readonly cancellation?: { readonly status?: string };
 *   readonly targets?: { readonly cancelArmedTrialsAllConfirmed?: boolean };
 * }} MeasuredBackendLike
 */

/**
 * Evaluate the report-level cancellation / SAB disposition across all measured
 * backends. Missing, invalid, or inconclusive backend evidence NEVER falls back
 * to 0 ms or claims `message-channel-abort` is sufficient.
 * @param {Record<string, MeasuredBackendLike>} measuredBackends
 * @param {number} [targetMs]
 */
export function evaluateSabDisposition(measuredBackends, targetMs = 50) {
	const entries = Object.values(measuredBackends ?? {});
	if (entries.length === 0) {
		return {
			cancellationMechanism: 'inconclusive',
			maxCancelP95Ms: null,
			targetMs,
			coopCoepRequired: null,
			rationale:
				'No measured backends provided cancellation evidence; disposition is inconclusive.',
		};
	}

	/** @type {number[]} */
	const validP95s = [];
	let anyInconclusive = false;
	let anyUnconfirmed = false;
	let anyBackendFailed = false;

	for (const r of entries) {
		if (!r || !r.ok) {
			anyBackendFailed = true;
			continue;
		}
		const status = r.cancellation?.status;
		const p95 = r.cancelLatencyP95Ms;
		const allConfirmed = r.targets?.cancelArmedTrialsAllConfirmed === true;
		if ((status !== 'passed' && status !== 'failed') || p95 === null || p95 === undefined || !Number.isFinite(p95) || p95 < 0) {
			anyInconclusive = true;
			continue;
		}
		validP95s.push(p95);
		if (!allConfirmed || status === 'failed') {
			if (p95 <= targetMs) anyUnconfirmed = true;
		}
	}

	const maxCancelP95Ms = validP95s.length > 0 ? Math.max(...validP95s) : null;

	if (maxCancelP95Ms !== null && maxCancelP95Ms > targetMs) {
		return {
			cancellationMechanism: 'shared-array-buffer-evaluation-required',
			maxCancelP95Ms,
			targetMs,
			coopCoepRequired: true,
			rationale: `Worker-reported request-to-scratch-release cancellation p95 (${maxCancelP95Ms} ms) exceeded ${targetMs} ms on physical M2; evaluate SharedArrayBuffer.`,
		};
	}

	if (anyBackendFailed || anyInconclusive || maxCancelP95Ms === null) {
		return {
			cancellationMechanism: 'inconclusive',
			maxCancelP95Ms,
			targetMs,
			coopCoepRequired: null,
			rationale:
				'Cancellation evidence is missing or insufficient on at least one measured backend; cannot conclude that message-channel-abort meets the 50 ms target.',
		};
	}

	if (anyUnconfirmed) {
		return {
			cancellationMechanism: 'inconclusive',
			maxCancelP95Ms,
			targetMs,
			coopCoepRequired: null,
			rationale:
				'One or more armed cancellations were not confirmed (e.g. un-aborted exit or unreleased CPU scratch); cancellation compliance is not established.',
		};
	}

	return {
		cancellationMechanism: 'message-channel-abort',
		maxCancelP95Ms,
		targetMs,
		coopCoepRequired: false,
		rationale:
			'Worker-reported request-to-scratch-release cancellation p95 is under the 50 ms target with all armed trials confirmed on physical M2; SharedArrayBuffer and COOP/COEP headers are not required. Main-thread poll-observed p95 is reported per backend as a conservative upper bound.',
	};
}
