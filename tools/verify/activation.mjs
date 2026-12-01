/**
 * Activation switches for the CI transition.
 *
 * Implementation is separate from activation. Every switch below defaults to
 * today's behaviour, so merging the implementation changes no gate, no required
 * job and no live hosting setting. Each switch belongs to one owner approval
 * point in `broad-research/ci-acceleration/slices.md`; naming that point here
 * keeps the mapping reviewable and makes an accidental activation visible in
 * one file. C3 has no switch: it is a ruleset entry, and the workflow it
 * requires runs (unrequired) from merge.
 *
 * Postsubmit certification and the daily audit are deliberately absent: they
 * add verification and weaken nothing, so they go live on merge.
 */
export const SWITCHES = [
	{
		id: 'readiness',
		variable: 'VERIFY_READINESS',
		approval: 'C5',
		default: '0',
		effect: 'ordinary diagnostic pushes stop collecting the canonical case inventory',
	},
	{
		id: 'integration',
		variable: 'VERIFY_INTEGRATION_DOMAINS',
		approval: 'C1',
		default: '',
		effect: 'merge groups may narrow the population of the named domains',
	},
	{
		id: 'promotion',
		variable: 'VERIFY_PROMOTION_BINDING',
		approval: 'C2',
		default: '0',
		effect: 'production promotion requires a complete postsubmit certification',
	},
	{
		id: 'redMainAutomation',
		variable: 'VERIFY_RED_MAIN_AUTOMATION',
		approval: 'C4',
		default: '0',
		effect: 'a consequential red main opens an issue and an automatic revert PR',
	},
];

/** Behaviour that merges live because it only adds verification. */
export const LIVE_ON_MERGE = [
	{
		id: 'postsubmit',
		effect: 'every merge commit is certified by complete obligation accounting',
	},
	{
		id: 'audit',
		effect: 'a fresh, fully isolated Full certification runs daily and on verifier changes',
	},
	{
		id: 'redMainRouting',
		effect: 'a red main produces a routing record (issue, domain pause, bisect, revert plan)',
	},
	{
		id: 'verifierAnchor',
		// C3 is a repository setting, not an environment variable: the owner
		// adds the "Verifier anchor" workflow to the ruleset. The workflow runs
		// from merge and decides nothing until then, so there is no variable to
		// flip and no code path that could report a required pass while skipped.
		effect:
			'the Verifier anchor workflow re-derives every claim with main code, unrequired until C3',
	},
];

const BY_ID = new Map(SWITCHES.map((entry) => [entry.id, entry]));

export function switchFor(id) {
	const entry = BY_ID.get(id);
	if (!entry) throw new Error(`unknown activation switch ${id}`);
	return entry;
}

/** A boolean switch is on only for the exact value the approval session sets. */
export function switchOn(env, id) {
	const entry = switchFor(id);
	// Integration is a domain list, not a boolean; it is on only when at least
	// one valid domain is named (see `enabledDomains`).
	if (id === 'integration') return false;
	return (env[entry.variable] ?? entry.default) === '1';
}

export function switchValue(env, id) {
	const entry = switchFor(id);
	return env[entry.variable] ?? entry.default;
}

/**
 * Domains the owner has enabled for selective integration.
 *
 * An unknown name is never ignored: it falls back to Full and is reported, so
 * a typo cannot silently enable a narrower population than the owner intended.
 */
export function enabledDomains({ manifest, env = process.env }) {
	const raw = (env.VERIFY_INTEGRATION_DOMAINS ?? '').trim();
	const known = new Set(Object.keys(manifest.domains ?? {}));
	if (raw === '') return { domains: [], unknown: [], raw, enabled: false };
	const names = raw
		.split(',')
		.map((name) => name.trim())
		.filter(Boolean);
	const unknown = names.filter((name) => !known.has(name));
	const domains = names.filter((name) => known.has(name));
	return { domains, unknown, raw, enabled: domains.length > 0 && unknown.length === 0 };
}

/**
 * The whole activation picture, as one record.
 *
 * `verify activation` prints it; the workflow artifacts it beside the plan so
 * a review can read which behaviour was live for a given run.
 */
export function activationState({ manifest, env = process.env }) {
	const domains = enabledDomains({ manifest, env });
	const switches = SWITCHES.map((entry) => ({
		id: entry.id,
		variable: entry.variable,
		approval: entry.approval,
		value: switchValue(env, entry.id),
		enabled: entry.id === 'integration' ? domains.enabled : switchOn(env, entry.id),
	}));
	const integration = switches.find((entry) => entry.id === 'integration');
	if (domains.unknown.length > 0) {
		integration.refused = domains.unknown;
	}
	return {
		schemaVersion: 1,
		kind: 'activation',
		policyEpoch: manifest.policyEpoch,
		switches,
		domains: {
			enabled: domains.domains,
			unknown: domains.unknown,
			declared: Object.keys(manifest.domains ?? {}).sort(),
		},
		live: LIVE_ON_MERGE.map((entry) => entry.id),
	};
}

/**
 * S5 before S6.
 *
 * Selective integration may only narrow a domain when the postsubmit safety net
 * is operational for this candidate. The evidence is the latest postsubmit
 * certification for the current main commit, not a switch: if the safety net
 * has not produced a complete certification, every domain stays Full.
 */
export function safetyNetOperational(certification, { head = null } = {}) {
	if (certification === null || typeof certification !== 'object') {
		return { ok: false, reason: 'no postsubmit certification is available for main' };
	}
	if (certification.kind !== 'certification') {
		return { ok: false, reason: 'the safety-net record is not a certification' };
	}
	if (certification.purpose !== 'postsubmit') {
		return { ok: false, reason: `the safety-net certification is for ${certification.purpose}` };
	}
	if (certification.status !== 'complete') {
		return { ok: false, reason: `the postsubmit certification is ${certification.status}` };
	}
	if (head !== null && certification.headSha !== head) {
		return {
			ok: false,
			reason: `the postsubmit certification is for ${certification.headSha}, not ${head}`,
		};
	}
	return { ok: true, reason: null };
}
