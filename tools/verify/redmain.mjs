/**
 * Red-main routing.
 *
 * A red main is not only a status colour. The route names which domains are
 * paused, where the regression can be bisected, whether an automatic revert PR
 * is authorized, and which computation key family must be quarantined after a
 * contradiction. The record is pure data: the workflow performs the issue and
 * PR writes, so the routing can be drilled without touching a live repository.
 */
import { digest, matchesAny } from './canonical.mjs';
import { keyFamily } from './snapshot.mjs';
import { NOT_APPLICABLE_TRIGGERS } from './accounting.mjs';

const FIX_FORWARD_HOURS = 24;

/** Failed obligations from one certification, with their domains and harm. */
export function classifyFailure({ certification, manifest }) {
	const rows = Array.isArray(certification?.obligations) ? certification.obligations : [];
	const failed = [];
	for (const row of rows) {
		if (row.status === 'satisfied' || row.status === 'not-applicable') continue;
		const obligation = manifest.obligations.find((entry) => entry.id === row.id);
		if (!obligation) continue;
		failed.push({
			id: row.id,
			domain: obligation.domain ?? null,
			harmClass: obligation.harmClass,
			freshness: obligation.freshness,
			status: row.status,
			reason: row.reason ?? null,
			triggers: NOT_APPLICABLE_TRIGGERS.has(row.trigger) ? row.trigger : null,
		});
	}
	const domains = [...new Set(failed.map((entry) => entry.domain).filter(Boolean))].sort();
	return {
		failed,
		domains,
		consequential: failed.filter((entry) => entry.harmClass === 'consequential'),
		recoverable: failed.filter((entry) => entry.harmClass === 'recoverable'),
	};
}

/**
 * The first-parent window since the last green main.
 *
 * `commits` is oldest-first. `good` is the last commit with a complete
 * certification; everything after it is a suspect. The next probe is the
 * midpoint, so each rerun halves the window.
 */
export function bisectRange({ commits = [], good = null } = {}) {
	if (commits.length === 0) return { good, bad: null, suspects: [], next: null, steps: 0 };
	const bad = commits[commits.length - 1];
	const index = good === null ? -1 : commits.indexOf(good);
	const suspects = index < 0 ? commits.slice() : commits.slice(index + 1);
	const next = suspects.length > 1 ? suspects[Math.floor((suspects.length - 1) / 2)] : null;
	return {
		good: index < 0 ? null : good,
		bad,
		suspects,
		next,
		steps: suspects.length > 1 ? Math.ceil(Math.log2(suspects.length)) : 0,
	};
}

/** Force the full population for every obligation in a paused domain. */
export function applyRedFlags({ plan, manifest, redDomains = [], testPaths = [] }) {
	if (redDomains.length === 0) return { plan, flagged: [] };
	const paused = new Set(redDomains);
	const flagged = [];
	const obligations = (plan.obligations ?? []).map((obligation) => {
		const row = manifest.obligations.find((entry) => entry.id === obligation.id);
		if (!row || !paused.has(row.domain)) return obligation;
		flagged.push(obligation.id);
		return {
			...obligation,
			mode: 'envelope',
			reasons: [...new Set([...(obligation.reasons ?? []), `domain ${row.domain} is red`])].sort(),
			files: testPaths.filter((path) => matchesAny(path, row.tests ?? [])).sort(),
		};
	});
	const suites = { ...(plan.suites ?? {}) };
	for (const id of flagged) {
		const row = manifest.obligations.find((entry) => entry.id === id);
		const files = testPaths.filter((path) => matchesAny(path, row.tests ?? [])).sort();
		for (const suite of Object.values(row.producers ?? {})) {
			const current = new Set(suites[suite]?.files ?? []);
			for (const file of files) current.add(file);
			suites[suite] = { ...(suites[suite] ?? {}), files: [...current].sort() };
		}
	}
	const value = {
		...plan,
		obligations,
		suites,
		redFlagged: flagged.sort(),
		redDomains: [...paused].sort(),
	};
	value.digest = digest({ ...value, digest: undefined });
	return { plan: value, flagged: flagged.sort() };
}

function shorten(sha) {
	return typeof sha === 'string' ? sha.slice(0, 12) : '(unknown)';
}

export function renderIssue({ head, failures, domains, revert, contradiction, runUrl = null }) {
	const lines = [
		'# Red main: postsubmit certification failed',
		'',
		`Commit: \`${head}\``,
		`Domains paused: ${domains.length > 0 ? domains.join(', ') : '(none)'}`,
		'',
		'## Failed obligations',
		'',
	];
	for (const failure of failures) {
		lines.push(
			`- \`${failure.id}\` — ${failure.harmClass}, domain ${failure.domain ?? '(none)'}, ${failure.status}${failure.reason ? `: ${failure.reason}` : ''}`,
		);
	}
	lines.push('', '## Route', '');
	lines.push(
		revert.required
			? `- A revert PR is required because a consequential obligation failed: \`${revert.branch}\`.`
			: `- Fix forward within ${FIX_FORWARD_HOURS}h; no consequential obligation failed.`,
	);
	lines.push(
		'- The paused domains run their full population until this issue is closed and a fresh certification is complete.',
	);
	if (contradiction) {
		lines.push(
			`- Key family \`${keyFamily(contradiction.computationId)}\` is quarantined: ${contradiction.reason}.`,
		);
	}
	if (runUrl) lines.push('', `Run: ${runUrl}`);
	return lines.join('\n');
}

export function renderRevertPr({ head, failures, bisect }) {
	const lines = [
		'# Revert the red-main commit',
		'',
		`This reverts \`${head}\` because a consequential obligation failed its postsubmit certification.`,
		'',
		'## Evidence',
		'',
	];
	for (const failure of failures)
		lines.push(`- \`${failure.id}\`: ${failure.reason ?? failure.status}`);
	lines.push(
		'',
		'## Bisect window',
		'',
		`- Last complete certification: \`${shorten(bisect?.good)}\``,
		`- Suspects: ${(bisect?.suspects ?? []).map(shorten).join(', ') || '(none)'}`,
		'',
		'The revert restores the last certified tree. The fix may land again once the failing obligation is understood.',
	);
	return lines.join('\n');
}

/**
 * The whole route for one red main.
 *
 * `automation` records whether the owner has authorized the automatic revert
 * (C4). The record is still produced when it is off: the issue, pause and
 * bisect are informational and the owner performs the revert.
 */
export function redMainRoute({
	head,
	base = null,
	certification,
	manifest,
	history = null,
	contradiction = null,
	automation = false,
	runUrl = null,
}) {
	const classified = classifyFailure({ certification, manifest });
	if (classified.failed.length === 0) {
		return {
			schemaVersion: 1,
			kind: 'red-main',
			red: false,
			head,
			base,
			domains: [],
			revert: null,
			quarantine: [],
		};
	}
	const bisect = bisectRange(history ?? {});
	const revertRequired = classified.consequential.length > 0;
	const branch = `revert/${shorten(head).replace(/[^0-9a-z]/gi, '')}`;
	const revert = revertRequired
		? {
				required: true,
				authorized: automation === true,
				branch,
				title: `Revert ${shorten(head)} (red main)`,
				body: renderRevertPr({ head, failures: classified.failed, bisect }),
			}
		: null;
	const quarantine = contradiction
		? [
				{
					computationId: contradiction.computationId,
					keyFamily: keyFamily(contradiction.computationId),
					reason: contradiction.reason,
				},
			]
		: [];
	const record = {
		schemaVersion: 1,
		kind: 'red-main',
		red: true,
		head,
		base,
		domains: classified.domains.map((domain) => ({ id: domain, state: 'paused' })),
		failed: classified.failed,
		consequential: classified.consequential.map((entry) => entry.id),
		recoverable: classified.recoverable.map((entry) => entry.id),
		issue: {
			title: `Red main: ${classified.failed.length} obligation(s) failed at ${shorten(head)}`,
			labels: ['red-main', 'verification'],
			body: renderIssue({
				head,
				failures: classified.failed,
				domains: classified.domains,
				revert: revert ?? { required: false },
				contradiction,
				runUrl,
			}),
		},
		bisect: { ...bisect, strategy: 'first-parent-halving' },
		revert,
		fixForwardUntil: revertRequired
			? null
			: new Date(Date.now() + FIX_FORWARD_HOURS * 3600 * 1000).toISOString(),
		quarantine,
	};
	return record;
}

/** Every obligation id a routing record pauses, for the planner. */
export function pausedDomains(record) {
	return (record?.domains ?? [])
		.filter((entry) => entry.state === 'paused')
		.map((entry) => entry.id);
}
