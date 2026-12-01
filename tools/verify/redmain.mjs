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

/**
 * Failed and unproven obligations from one certification.
 *
 * Only a row whose producer reported a real failure (`status: failed`) is an
 * obligation failure. A missing, invalid or incomplete row, an obligation the
 * certification does not name, or a non-complete certification with no rows
 * at all is *unproven*: infrastructure or unknown. Unproven is never green —
 * its domains pause like a failure — but it does not authorize a revert,
 * because nothing proved the commit wrong.
 */
export function classifyFailure({ certification, manifest }) {
	const rows = Array.isArray(certification?.obligations) ? certification.obligations : [];
	const complete = certification?.kind === 'certification' && certification?.status === 'complete';
	const named = new Map(rows.map((row) => [row.id, row]));
	const failed = [];
	const unproven = [];
	const entry = (obligation, row, fallback) => ({
		id: obligation.id,
		domain: obligation.domain ?? null,
		harmClass: obligation.harmClass,
		freshness: obligation.freshness,
		status: row?.status ?? 'missing',
		cause: row?.cause ?? fallback,
		reason: row?.reason ?? null,
		triggers: NOT_APPLICABLE_TRIGGERS.has(row?.trigger) ? row.trigger : null,
	});
	const certificationCause =
		certification?.cause === 'obligation' ? 'unknown' : (certification?.cause ?? 'unknown');
	for (const obligation of manifest.obligations) {
		const row = named.get(obligation.id);
		if (row?.status === 'satisfied' || row?.status === 'not-applicable') continue;
		if (row?.status === 'failed' && row.cause !== 'infrastructure') {
			failed.push(entry(obligation, row, 'obligation'));
			continue;
		}
		if (!row && complete) {
			// A complete certification that silently omits an obligation is not
			// complete; the omission is unproven, never satisfied.
			unproven.push({
				...entry(obligation, null, 'unknown'),
				reason: 'not named by the certification',
			});
			continue;
		}
		if (!row) {
			unproven.push({
				...entry(obligation, null, certificationCause),
				reason: (certification?.failures ?? [])[0] ?? 'no certification row',
			});
			continue;
		}
		unproven.push(entry(obligation, row, 'infrastructure'));
	}
	// A failed certification whose every row is satisfied still failed (for
	// example a push that did not fast-forward). Its failure is unknown and
	// applies to the whole commit.
	if (!complete && failed.length === 0 && unproven.length === 0) {
		for (const obligation of manifest.obligations) {
			unproven.push({
				...entry(obligation, null, certificationCause),
				status: certification?.status ?? 'missing',
				reason: (certification?.failures ?? [])[0] ?? 'the certification did not complete',
			});
		}
	}
	const affected = [...failed, ...unproven];
	const domains = [...new Set(affected.map((item) => item.domain).filter(Boolean))].sort();
	return {
		failed,
		unproven,
		domains,
		consequential: failed.filter((item) => item.harmClass === 'consequential'),
		recoverable: failed.filter((item) => item.harmClass === 'recoverable'),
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

export function renderIssue({
	head,
	failures,
	unproven = [],
	domains,
	revert,
	contradiction,
	runUrl = null,
	purpose = 'postsubmit',
}) {
	const lines = [
		`# Red main: ${purpose} certification failed`,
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
	if (failures.length === 0) lines.push('- (none proven)');
	if (unproven.length > 0) {
		lines.push('', '## Unproven obligations (infrastructure or unknown)', '');
		for (const item of unproven) {
			lines.push(
				`- \`${item.id}\` — ${item.harmClass}, domain ${item.domain ?? '(none)'}, ${item.cause}${item.reason ? `: ${item.reason}` : ''}`,
			);
		}
	}
	lines.push('', '## Route', '');
	lines.push(
		revert.required && revert.authorized
			? `- A consequential obligation failed. The revert is prepared on \`${revert.branch}\` and verified by a dispatched merge gate; a comment links the ready-to-open PR. Opening it is the human-authorized recovery step.`
			: revert.required
				? `- A consequential obligation failed. A revert is required on \`${revert.branch}\`; automatic preparation is off, so the owner prepares it.`
				: failures.length > 0
					? `- Fix forward within ${FIX_FORWARD_HOURS}h; no consequential obligation failed.`
					: '- Rerun the certification. Nothing proved the commit wrong, so no revert is authorized; the owner triages the infrastructure failure.',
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
 * `automation` records whether the owner has authorized C4: CI prepares the
 * revert branch, verifies it with a dispatched merge gate and links a
 * ready-to-open PR. Opening the PR stays a person's decision by design; the
 * workflow token creates no pull request. The record is still produced when
 * C4 is off: the issue, pause and bisect are informational and the owner
 * performs the revert.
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
	repository = null,
}) {
	const classified = classifyFailure({ certification, manifest });
	if (classified.failed.length === 0 && classified.unproven.length === 0) {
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
	const title = `Revert ${shorten(head)} (red main)`;
	const revert = revertRequired
		? {
				required: true,
				authorized: automation === true,
				branch,
				title,
				body: renderRevertPr({ head, failures: classified.failed, bisect }),
				// The human-authorized recovery step: GitHub's compare view with the
				// prepared branch and title filled in.
				pullUrl: repository
					? `https://github.com/${repository}/compare/main...${branch}?quick_pull=1&title=${encodeURIComponent(title)}`
					: null,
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
		cause: classified.failed.length > 0 ? 'obligation' : (certification?.cause ?? 'unknown'),
		route: classified.failed.length > 0 ? (revertRequired ? 'revert' : 'fix-forward') : 'rerun',
		failed: classified.failed,
		unproven: classified.unproven,
		consequential: classified.consequential.map((entry) => entry.id),
		recoverable: classified.recoverable.map((entry) => entry.id),
		issue: {
			title:
				classified.failed.length > 0
					? `Red main: ${classified.failed.length} obligation(s) failed at ${shorten(head)}`
					: `Red main: ${classified.unproven.length} obligation(s) unproven at ${shorten(head)}`,
			labels: ['red-main', 'verification'],
			body: renderIssue({
				head,
				failures: classified.failed,
				unproven: classified.unproven,
				domains: classified.domains,
				revert: revert ?? { required: false },
				contradiction,
				runUrl,
				purpose: certification?.purpose ?? 'postsubmit',
			}),
		},
		bisect: { ...bisect, strategy: 'first-parent-halving' },
		revert,
		fixForwardUntil:
			revertRequired || classified.failed.length === 0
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
