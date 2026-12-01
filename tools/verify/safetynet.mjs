/**
 * The S5 safety net that S6 narrowing depends on.
 *
 * Selective integration may narrow a domain only when main's postsubmit is
 * operational for the exact base being integrated. That is a fact about the
 * base commit, the policy epoch and the verifier, and about what has happened
 * on main since: a green certification is not evidence once a newer audit or
 * postsubmit has failed, and a domain an open red-main issue pauses stays
 * paused until the issue is closed. The state is gathered independently of
 * the latest successful run, then re-checked by the integration planner.
 */
import { certificationIdVerifies } from './records.mjs';

const SATISFIED = new Set(['satisfied', 'not-applicable']);

/**
 * A complete postsubmit certification for exactly `head`, under exactly this
 * verifier and policy epoch, naming every obligation as satisfied. Identity
 * fields alone are not enough: the id must name the record's bytes and the
 * rows must prove the whole manifest.
 */
export function certificationOperational(
	certification,
	{ head = null, verifier = null, manifest = null } = {},
) {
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
	if (verifier !== null) {
		if (certification.verifierDigest !== verifier.digest) {
			return { ok: false, reason: 'the postsubmit certification names another verifier' };
		}
		if (certification.policyEpoch !== verifier.policyEpoch) {
			return { ok: false, reason: 'the postsubmit certification names another policy epoch' };
		}
	}
	if (manifest !== null) {
		if (!certificationIdVerifies(certification)) {
			return { ok: false, reason: 'the postsubmit certification id does not verify' };
		}
		const rows = new Map((certification.obligations ?? []).map((row) => [row.id, row]));
		for (const obligation of manifest.obligations) {
			if (!SATISFIED.has(rows.get(obligation.id)?.status)) {
				return {
					ok: false,
					reason: `the postsubmit certification does not prove ${obligation.id}`,
				};
			}
		}
	}
	return { ok: true, reason: null };
}

/** Paused domains and quarantined key families named by one red-main issue body. */
export function parseRedIssue(body = '') {
	const domains = [];
	const quarantined = [];
	for (const line of String(body).split('\n')) {
		const paused = line.match(/^Domains paused:\s*(.+)$/);
		if (paused && paused[1].trim() !== '(none)') {
			domains.push(
				...paused[1]
					.split(',')
					.map((entry) => entry.trim())
					.filter(Boolean),
			);
		}
		const family = line.match(/Key family `([^`]+)` is quarantined/);
		if (family) quarantined.push(family[1]);
	}
	return { domains, quarantined };
}

/**
 * Build the safety-net state for one base.
 *
 * `run` is main's latest completed push run for `base`; `certification` is
 * the postsubmit certification that run uploaded. `later` lists every failed
 * or cancelled push, audit or dispatch run created after it, each with the
 * red-main record it uploaded (null when none was readable). `issues` are the
 * open red-main issues. Any unreadable fact leaves the state unknown, which
 * the planner treats as Full.
 */
export function safetyNetState({
	manifest,
	base,
	verifier,
	run = null,
	certification = null,
	later = [],
	issues = [],
	error = null,
}) {
	const all = Object.keys(manifest.domains ?? {}).sort();
	const red = new Set();
	const quarantined = new Set();
	const sources = [];
	const unknown = error;
	for (const entry of later) {
		const record = entry.record;
		sources.push({
			runId: entry.run?.id ?? null,
			event: entry.run?.event ?? null,
			conclusion: entry.run?.conclusion ?? null,
			red: record?.red ?? null,
		});
		if (!record || record.kind !== 'red-main') {
			// A newer failure whose routing is unreadable pauses everything: its
			// scope is unknown, and an older green record cannot answer for it.
			for (const domain of all) red.add(domain);
			continue;
		}
		for (const domain of record.domains ?? []) if (domain.state === 'paused') red.add(domain.id);
		for (const item of record.quarantine ?? []) quarantined.add(item.keyFamily);
	}
	for (const issue of issues) {
		const parsed = parseRedIssue(issue.body);
		for (const domain of parsed.domains) red.add(domain);
		for (const family of parsed.quarantined) quarantined.add(family);
		sources.push({ issue: issue.number ?? null, domains: parsed.domains });
	}
	let operational = { ok: false, reason: unknown };
	if (!unknown) {
		if (!run) operational = { ok: false, reason: `main has no completed push run for ${base}` };
		else if (run.event !== 'push' || run.head_sha !== base) {
			operational = { ok: false, reason: `the push run ${run.id} is not for ${base}` };
		} else if (run.conclusion !== 'success') {
			operational = { ok: false, reason: `main's postsubmit for ${base} is ${run.conclusion}` };
		} else {
			operational = certificationOperational(certification, { head: base, verifier, manifest });
		}
	}
	return {
		schemaVersion: 1,
		kind: 'safety-net',
		base,
		verifierDigest: verifier?.digest ?? null,
		policyEpoch: verifier?.policyEpoch ?? null,
		operational: operational.ok,
		reason: operational.reason,
		runId: run?.id ?? null,
		certification,
		redDomains: [...red].sort(),
		quarantined: [...quarantined].sort(),
		sources,
	};
}

/**
 * The planner's re-check. The state must be for this base, verifier and
 * epoch; the certification inside it is checked again rather than trusted
 * from the record's own `operational` flag.
 */
export function safetyNetOperational(
	state,
	{ base = null, verifier = null, manifest = null } = {},
) {
	if (state === null || typeof state !== 'object' || state.kind !== 'safety-net') {
		return { ok: false, reason: 'no safety-net state is available for main' };
	}
	if (base !== null && state.base !== base) {
		return { ok: false, reason: `the safety net is for ${state.base}, not ${base}` };
	}
	if (verifier !== null) {
		if (state.verifierDigest !== verifier.digest || state.policyEpoch !== verifier.policyEpoch) {
			return { ok: false, reason: 'the safety net was gathered under another verifier or epoch' };
		}
	}
	if (state.operational !== true) return { ok: false, reason: state.reason ?? 'not operational' };
	return certificationOperational(state.certification, { head: state.base, verifier, manifest });
}

const WORKFLOW = '.github/workflows/merge-gate.yml';

function fromWorkflow(run) {
	return !run.path || run.path.startsWith(WORKFLOW);
}

function fileFrom(artifacts, name) {
	for (const artifact of artifacts) {
		for (const [path, content] of artifact.files ?? []) {
			if (path === name || path.endsWith(`/${name}`)) return JSON.parse(content.toString('utf8'));
		}
	}
	return null;
}

/**
 * Gather the safety-net state for `base` from the GitHub store.
 *
 * Three independent reads: main's push run for exactly `base` and the
 * certification it uploaded; every later failed or cancelled run on main with
 * the red-main record it uploaded; and the open red-main issues. None of them
 * is inferred from "the latest successful run". Any read error returns a state
 * whose `reason` names it, which the planner treats as Full.
 */
export async function gatherSafetyNet({ store, manifest, base, verifier, branch = 'main' }) {
	try {
		const pushes = (await store.listRuns({ event: 'push', branch, head_sha: base }))
			.filter((run) => fromWorkflow(run) && run.head_sha === base && run.status === 'completed')
			.sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
		const run = pushes[0] ?? null;
		let certification = null;
		if (run) {
			const artifacts = await store.runEvidence(run.id, 'verify-postsubmit');
			certification = fileFrom(
				artifacts.filter((artifact) => artifact.name === 'verify-postsubmit'),
				'postsubmit-certification.json',
			);
		}
		const since = run?.created_at ?? '';
		const later = [];
		for (const candidate of await store.listRuns({ branch, status: 'completed' })) {
			if (!fromWorkflow(candidate)) continue;
			if (!['push', 'schedule', 'workflow_dispatch'].includes(candidate.event)) continue;
			if (
				!['failure', 'cancelled', 'timed_out', 'startup_failure'].includes(candidate.conclusion)
			) {
				continue;
			}
			if (run && String(candidate.created_at ?? '') <= since) continue;
			let record = null;
			try {
				record = fileFrom(
					await store.runEvidence(candidate.id, 'verify-red-main'),
					'red-main.json',
				);
			} catch {
				record = null;
			}
			later.push({ run: candidate, record });
		}
		const issues = await store.listIssues({ labels: 'red-main', state: 'open' });
		return safetyNetState({ manifest, base, verifier, run, certification, later, issues });
	} catch (error) {
		return safetyNetState({
			manifest,
			base,
			verifier,
			error: `the safety net could not be read: ${error.message}`,
		});
	}
}
