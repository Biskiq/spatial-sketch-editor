/**
 * The readiness trigger.
 *
 * Ordinary diagnostic pushes are a developer loop, not a certification
 * boundary. Once C5 activates the readiness trigger they run classification,
 * static checks, the architecture lane and tooling when touched, and no
 * canonical case discovery. Certification starts from an explicit per-SHA
 * request: the `verify` label, `ready_for_review`, or `workflow_dispatch`. That
 * request runs the plan as a preflight that produces receipts other boundaries
 * can admit. The preflight first asks the base verifier to admit discovery for
 * its lanes and collects once on a miss.
 *
 * With the switch off, the workflow keeps today's Lean set on every push; this
 * module only reports what *would* run and never changes the default path.
 */
import { matchesAny } from './canonical.mjs';

export const READINESS_LABEL = 'verify';

const DIAGNOSTIC_LANES = new Set(['checks', 'arch', 'tooling', 'docs']);

/** Whether this event is an explicit per-SHA readiness request. */
export function readinessRequest({ eventName = null, action = null, label = null } = {}) {
	if (eventName === 'workflow_dispatch') {
		return { requested: true, trigger: 'workflow_dispatch' };
	}
	if (eventName === 'pull_request' && action === 'labeled' && label === READINESS_LABEL) {
		return { requested: true, trigger: 'label' };
	}
	if (eventName === 'pull_request' && action === 'ready_for_review') {
		return { requested: true, trigger: 'ready_for_review' };
	}
	return { requested: false, trigger: null };
}

/**
 * The suites an ordinary diagnostic push runs.
 *
 * "When touched" is the same envelope test the planner uses, restricted to the
 * cheap lanes. Nothing here collects cases: a preflight that needs the
 * inventory admits it, and a diagnostic push does not need it at all.
 */
export function diagnosticSelection({ manifest, changed = [] } = {}) {
	const suites = new Set();
	const touched = changed.filter((entry) => typeof entry?.path === 'string');
	for (const obligation of manifest.obligations) {
		const lanes = Object.keys(obligation.producers ?? {});
		if (!lanes.every((lane) => DIAGNOSTIC_LANES.has(lane))) continue;
		const hit = touched.some(
			(change) =>
				matchesAny(change.path, obligation.envelope ?? []) ||
				matchesAny(change.path, obligation.tests ?? []),
		);
		if (!hit) continue;
		for (const suite of Object.values(obligation.producers ?? {})) suites.add(suite);
	}
	// Static checks are the first signal for any code change and are cheap.
	if (touched.some((change) => !/^(?:docs|broad-research)\/.*\.md$/.test(change.path))) {
		suites.add('npm run check');
	}
	return {
		suites: [...suites].sort(),
		collect: 'none',
		discovery: 'deferred',
		purpose: 'diagnostic',
	};
}

/**
 * The preflight plan an explicit request runs: the plan, with receipts.
 *
 * The discovery identities the base verifier admitted for this request are
 * recorded with the plan. A lane absent here was collected fresh, once.
 */
export function readinessPreflight({
	plan,
	trigger,
	headSha,
	executionHead,
	base,
	admission = null,
}) {
	return {
		...plan,
		purpose: 'preflight',
		preflight: true,
		requestedBy: trigger,
		headSha,
		executionHead,
		base,
		collect: 'admitted-or-fresh',
		receipts: 'produce',
		discovery: preflightDiscovery(admission),
	};
}

function preflightDiscovery(admission) {
	if (admission?.kind !== 'admission' || admission.purpose !== 'preflight') {
		return {
			attempted: false,
			admitted: {},
			reason: admission?.reason ?? 'no preflight admission',
		};
	}
	const admitted = {};
	for (const lane of admission.applied?.discovery ?? []) {
		const decision = admission.discovery?.[lane];
		if (decision?.hit !== true) continue;
		admitted[lane] = {
			identity: decision.identity,
			payloadDigest: decision.payloadDigest,
			filesDigest: decision.filesDigest,
		};
	}
	return {
		attempted: true,
		producerRunId: admission.identities?.producerRunId ?? null,
		admitted,
		misses: Object.fromEntries(
			Object.entries(admission.discovery ?? {})
				.filter(([lane]) => !(lane in admitted))
				.map(([lane, decision]) => [lane, decision?.code ?? null]),
		),
	};
}

/** Clear the readiness label on a new push, so one preflight covers one SHA. */
export function labelAction({ eventName = null, action = null, labels = [] } = {}) {
	if (eventName !== 'pull_request') return { remove: false, label: READINESS_LABEL };
	if (action !== 'synchronize') return { remove: false, label: READINESS_LABEL };
	return { remove: labels.includes(READINESS_LABEL), label: READINESS_LABEL };
}
