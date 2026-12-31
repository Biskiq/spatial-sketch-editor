#!/usr/bin/env node
/**
 * Consolidated qualification status from the QEI evidence store.
 *
 *   node tools/qualification/report.mjs <programme module> [--lane=<name>] [--json=<path>] [--gates] [--check]
 *   node tools/qualification/report.mjs <programme module> --void=<runId> --reason="<why>"
 *
 * For every witness of the lane (default `integrated`): the retained record at
 * the current fingerprint, re-evaluated from its checkpoint with the current
 * gate code and capability state; every compatible attempt (a disagreement is
 * `unstable`, never a pass); and, when nothing is compatible, why each older
 * record was rejected. A witness without compatible evidence is listed with all
 * its gates `not-observed` (or `outstanding`), never omitted.
 *
 * Lane acceptance needs every witness of the lane accepted: acceptance-tier,
 * pass on replay, stable, with a passing `always` run-health record in its run.
 * Programme acceptance additionally needs every declared external obligation
 * satisfied. `--check` exits 1 unless the requested acceptance holds.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { evaluateWitnessRetention, formatPlanReport, planExperiment } from './preflight.mjs';
import {
	changedFiles,
	computeBase,
	hostIdentity,
	hostReadiness,
	lockStatus,
	readRunFiles,
	readRuns,
	storeRoot,
	unrunRecord,
	voidRun,
	witnessFingerprint,
} from './qei.mjs';

const positional = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const flags = Object.fromEntries(
	process.argv
		.slice(2)
		.filter((arg) => arg.startsWith('--'))
		.map((arg) => {
			const [key, ...value] = arg.slice(2).split('=');
			return [key, value.length ? value.join('=') : true];
		}),
);
if (!positional[0]) {
	console.error(
		'usage: report.mjs <programme module> [--lane=<name>] [--json=<path>] [--check] [--void=<runId> --reason=<text>]',
	);
	process.exit(2);
}
const repo = process.cwd();
const programme = await import(pathToFileURL(resolve(positional[0])).href);
const { PROGRAMME, WITNESSES, LANES, FINGERPRINT_GROUPS, runConfig } = programme;
const OBLIGATIONS = programme.OBLIGATIONS ?? [];
const root = storeRoot(repo, PROGRAMME);

if (flags.void) {
	if (typeof flags.reason !== 'string' || flags.reason.trim().length < 8) {
		console.error('--void needs --reason="<auditable reason, at least 8 characters>"');
		process.exit(2);
	}
	voidRun(root, flags.void, flags.reason.trim());
	console.log(`voided run ${flags.void}: ${flags.reason.trim()}`);
	process.exit(0);
}

const laneName = typeof flags.lane === 'string' ? flags.lane : 'integrated';
if (!LANES[laneName]) {
	console.error(`unknown lane ${laneName}; known: ${Object.keys(LANES).join(', ')}`);
	process.exit(2);
}
if (flags.plan) {
	const { runs } = readRuns(root);
	const plan = planExperiment({
		repo,
		root,
		programme,
		selected: LANES[laneName],
		spec: {
			groups: FINGERPRINT_GROUPS,
			environment: hostIdentity(),
			config: runConfig(process.env),
		},
		runs,
		readiness: hostReadiness(),
		lock: lockStatus(root),
	});
	console.log(formatPlanReport(plan));
	process.exit(0);
}
const base = computeBase(repo, {
	groups: FINGERPRINT_GROUPS,
	environment: hostIdentity(),
	config: runConfig(process.env),
});
const current = witnessFingerprint(base);
const { runs, unreadable } = readRuns(root);
const rows = [];
for (const id of LANES[laneName]) {
	const witness = WITNESSES.find((w) => w.id === id);
	const evalRes = evaluateWitnessRetention({
		runs,
		root,
		programme,
		witness,
		current,
		minTier: 'diagnostic',
	});
	if (!evalRes.retained) {
		const pending = evalRes.pendingCapabilities;
		const reason =
			pending.length > 0
				? `outstanding on ${pending.join(', ')}; no compatible evidence`
				: 'no compatible evidence';
		const record = unrunRecord(
			witness,
			pending.length > 0 ? 'outstanding' : 'not-observed',
			reason,
		);
		rows.push({
			id,
			owner: witness.owner,
			status: record.verdict,
			accepted: false,
			replay: record,
			explain: evalRes.explain,
			attempts: [],
		});
		continue;
	}
	const accepted =
		evalRes.state === 'retained-pass' && evalRes.tier === 'acceptance' && evalRes.healthy;
	rows.push({
		id,
		owner: witness.owner,
		status: evalRes.verdict,
		accepted,
		tier: evalRes.tier,
		runId: evalRes.retained.runId,
		health: evalRes.health,
		replay: evalRes.replay,
		storedVerdict: evalRes.storedVerdict,
		attempts: evalRes.attempts,
		explain: evalRes.explain,
	});
}

const obligations = OBLIGATIONS.map((item) => ({
	...item,
	satisfied: item.status === 'satisfied' && Boolean(item.evidence),
}));
const laneAccepted = rows.every((row) => row.accepted);
const programmeAccepted =
	laneName === 'integrated' && laneAccepted && obligations.every((item) => item.satisfied);

const pad = (text, width) => String(text).padEnd(width);
const lock = lockStatus(root);
const readiness = hostReadiness();
console.log(`QEI ${PROGRAMME} · lane ${laneName} · store ${root}`);
console.log(
	`host: ${readiness.ready ? 'ready' : `not ready (${readiness.reasons.join(', ')})`}; lock: ${lock.held ? `held by pid ${lock.holder?.pid} (${lock.holder?.owner ?? '?'}: ${lock.holder?.label ?? ''})` : 'free'}`,
);
if (base.unknown.length > 0)
	console.log(`fingerprint unknown (fails closed): ${base.unknown.join('; ')}`);
if (base.dirty.length > 0)
	console.log(
		`fingerprinted sources differ from HEAD (${base.dirty.length}): new evidence will be diagnostic`,
	);
if (unreadable.length > 0)
	console.log(
		`unreadable runs (ignored): ${unreadable.map((item) => `${item.id}: ${item.reason}`).join('; ')}`,
	);
console.log('');
for (const row of rows) {
	const counts = Object.entries(row.replay.counts ?? {})
		.filter(([, n]) => n > 0)
		.map(([d, n]) => `${d} ${n}`)
		.join(', ');
	console.log(
		`${row.accepted ? 'ACCEPTED' : '        '} ${pad(row.id, 36)} ${pad(row.status, 13)} ${pad(row.tier ?? '-', 10)} ${row.runId ?? '-'}  ${counts}`,
	);
	if (row.storedVerdict && row.storedVerdict !== row.replay.verdict) {
		console.log(
			`         recorded ${row.storedVerdict}; current gates and capabilities give ${row.replay.verdict}`,
		);
	}
	if (row.status === 'unstable')
		console.log(
			`         unstable: ${row.attempts.map((a) => `${a.runId} ${a.verdict}`).join(', ')}`,
		);
	if (row.health && !row.health.every((item) => item.verdict === 'pass')) {
		console.log(
			`         run health: ${row.health.map((item) => `${item.id} ${item.verdict}`).join(', ')}`,
		);
	}
	if (!row.runId && row.explain.length > 0) {
		for (const item of row.explain.slice(0, 3)) {
			console.log(
				`         rejected ${item.runId} (${item.verdict}): ${item.reasons.slice(0, 4).join('; ')}`,
			);
			for (const reason of item.reasons) {
				const match = reason.match(/^changed: group:(.+)$/);
				if (!match) continue;
				const prev = readRunFiles(root, item.runId, match[1]);
				if (prev && base.files[match[1]]) {
					const diff = changedFiles(prev, base.files[match[1]], 6);
					if (diff.total > 0) {
						console.log(
							`           ${match[1]} (${diff.total} files): ${diff.paths.join(', ')}${diff.total > diff.paths.length ? ', ...' : ''}`,
						);
					}
				}
			}
		}
	}
	if (flags.gates) {
		for (const gate of row.replay.gates)
			if (gate.disposition !== 'pass')
				console.log(`         ${gate.disposition} ${gate.id}: ${gate.message}`);
	}
}
if (obligations.length > 0) {
	console.log('');
	for (const item of obligations)
		console.log(
			`${item.satisfied ? 'SATISFIED' : 'OUTSTANDING'} ${item.id} (${item.owner}): ${item.note}`,
		);
}
console.log('');
console.log(
	`lane ${laneName}: ${laneAccepted ? 'accepted' : `not accepted (${rows.filter((row) => !row.accepted).length} of ${rows.length} witnesses)`}`,
);
if (laneName === 'integrated') {
	console.log(
		`programme acceptance: ${programmeAccepted ? 'accepted' : 'NOT ACCEPTED: obligations outstanding'}`,
	);
}

if (typeof flags.json === 'string') {
	writeFileSync(
		resolve(flags.json),
		`${JSON.stringify({ programme: PROGRAMME, lane: laneName, fingerprint: current, dirty: base.dirty, rows, obligations, laneAccepted, programmeAccepted, comparedAt: new Date().toISOString() }, null, 1)}\n`,
	);
}
if (flags.check)
	process.exitCode = (laneName === 'integrated' ? programmeAccepted : laneAccepted) ? 0 : 1;
