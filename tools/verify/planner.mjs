/**
 * The shadow planner.
 *
 * It maps a delta to obligations, then to the exact test files and suites that
 * must run. Consequential work is selected by the obligation's *sound
 * envelope*: every test in the obligation runs, including tests outside the
 * changed file's import closure. Recoverable work may use the narrower closure.
 *
 * Broad fallbacks select Full and are controls, not escape hatches: an
 * unresolved dynamic import, a config or harness change, a delete, a rename, an
 * empty delta or a file no obligation owns all force Full. A planner that
 * cannot bound a change never claims a narrowed population.
 */
import { execFileSync } from 'node:child_process';

import { digest, isDocsPath, isTestPath, laneOfTest, matchesAny } from './canonical.mjs';
import { createSourceGraph } from './graph.mjs';
import { obligationForTest } from './manifest.mjs';
import { inputRoot, projectedTreeDigest, treeDigest } from './snapshot.mjs';

const CONFIG =
	/(?:^|\/)(?:package-lock\.json|package\.json|.*config.*|tsconfig.*\.json|biome\.json|Dockerfile[^/]*|svelte\.config\.js|\.github\/workflows\/.*|vitest\.shared\.ts)$/i;
const HARNESS = /^(?:tools\/harness\/|tools\/verify\/|tools\/admission\/)/;
const LOCKFILE = /(?:^|\/)package-lock\.json$/;

const GRAPH_CACHE = new Map();

function graphFor(root, entries) {
	const key = `${root}\0${treeDigest(entries)}`;
	const cached = GRAPH_CACHE.get(key);
	if (cached) return cached;
	const graph = createSourceGraph(root, entries);
	if (GRAPH_CACHE.size > 3) GRAPH_CACHE.clear();
	GRAPH_CACHE.set(key, graph);
	return graph;
}

function git(root, ...args) {
	return execFileSync('git', args, {
		cwd: root,
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
	});
}

/** Changed paths with statuses, from a rename-aware diff. */
export function changedPaths(root, base, head) {
	const output = git(root, 'diff', '--name-status', '-z', '-M', base, head);
	const fields = output.split('\0').filter(Boolean);
	const changes = [];
	for (let index = 0; index < fields.length; ) {
		const status = fields[index];
		if (status === undefined) break;
		const code = status[0];
		if (code === 'R' || code === 'C') {
			changes.push({ status: code, path: fields[index + 1], from: fields[index + 2] });
			index += 3;
		} else {
			changes.push({ status: code, path: fields[index + 1] });
			index += 2;
		}
	}
	return changes.sort((a, b) => a.path.localeCompare(b.path));
}

function laneOfSuite(manifest, suite) {
	return manifest.suites.find((entry) => entry.name === suite)?.lane ?? null;
}

function _allTestPaths(_manifest, testPaths) {
	if (testPaths) return [...testPaths].sort();
	return [];
}

function listFiles(obligation, testPaths) {
	return [...testPaths].filter((path) => matchesAny(path, obligation.tests ?? [])).sort();
}

function edgeTargets(obligation, path, allTests) {
	const targets = [];
	for (const edge of obligation.edges ?? []) {
		const from = edge.from.endsWith('/**') ? edge.from.slice(0, -3) : edge.from;
		const hit = edge.from.endsWith('/**')
			? path.startsWith(`${from}/`) || path === from
			: path === edge.from;
		if (!hit) continue;
		for (const target of edge.to) {
			if (target.endsWith('/**')) {
				const prefix = target.slice(0, -3);
				for (const test of allTests)
					if (test === prefix || test.startsWith(`${prefix}/`)) targets.push(test);
			} else if (allTests.has(target)) {
				targets.push(target);
			}
		}
	}
	return targets;
}

/**
 * Plan one delta.
 *
 * `testPaths` is canonical discovery when available; the tracked tree is a
 * fallback for local planning only. `mainBlobs` resolves declared history
 * inputs without trusting the working tree.
 */
export function planDelta({
	root,
	manifest,
	base,
	head,
	changed = null,
	testPaths = null,
	cohort = new Set(),
	purpose = 'integration',
	mainBlobs = null,
	treeEntries = null,
	execution = null,
}) {
	const entries = treeEntries ?? [];
	const tests = new Set(
		testPaths ?? entries.filter((entry) => isTestPath(entry.path)).map((entry) => entry.path),
	);
	const allTests = tests;
	const graph = graphFor(root, entries);
	const entryPaths = new Set(entries.map((entry) => entry.path));
	const fallbacks = [];
	const changedList = changed ?? changedPaths(root, base, head);

	if (changedList.length === 0) {
		fallbacks.push({
			code: 'empty-delta',
			reason: 'an empty delta is never admitted as narrowed work',
		});
	}

	for (const change of changedList) {
		const path = change.path;
		if (LOCKFILE.test(path)) {
			fallbacks.push({ code: 'lockfile', path, reason: 'the lockfile changes the toolchain' });
		} else if (
			HARNESS.test(path) ||
			path === manifest.path ||
			matchesAny(path, manifest.verifierPaths ?? []) ||
			(change.from && matchesAny(change.from, manifest.verifierPaths ?? []))
		) {
			fallbacks.push({ code: 'harness', path, reason: 'verifier code changed' });
		} else if (CONFIG.test(path) && !isTestPath(path)) {
			fallbacks.push({ code: 'config', path, reason: 'configuration or workflow changed' });
		} else if (change.status === 'D') {
			fallbacks.push({
				code: 'delete',
				path,
				reason: 'a deleted input cannot be resolved statically',
			});
		} else if (change.status === 'R' || change.status === 'C') {
			fallbacks.push({
				code: 'rename',
				path,
				reason: 'a rename cannot be resolved as a stable identity',
			});
		} else {
			if (entries.length > 0 && !entryPaths.has(path)) {
				fallbacks.push({
					code: 'unavailable-source',
					path,
					reason: 'the changed source is absent from the execution tree',
				});
				continue;
			}
			const opaque = graph.opaqueClosure(path);
			if (opaque.length > 0) {
				const codes = new Set();
				if (opaque.includes('unresolved dependency')) codes.add('unresolved-dependency');
				if (opaque.includes('unsupported syntax')) codes.add('unsupported-syntax');
				if (opaque.includes('unavailable source bytes')) codes.add('unavailable-source');
				if (codes.size === 0) codes.add('unresolved-dynamic');
				for (const code of codes) {
					fallbacks.push({
						code,
						path,
						reason: `unbounded input: ${opaque.join(', ')}`,
					});
				}
			}
		}
	}

	const docsOnly = changedList.length > 0 && changedList.every((change) => isDocsPath(change.path));
	const obligations = new Map();
	const selectedTests = new Set();
	const selectedSuites = new Set();

	function addObligation(obligation, mode, reason, paths = []) {
		const current = obligations.get(obligation.id) ?? {
			id: obligation.id,
			owner: obligation.owner,
			harmClass: obligation.harmClass,
			freshness: obligation.freshness,
			readsDocs: obligation.readsDocs,
			mode,
			reasons: new Set(),
			files: new Set(),
		};
		current.reasons.add(reason);
		if (mode === 'full' || (mode === 'envelope' && current.mode !== 'full')) current.mode = mode;
		for (const path of paths) current.files.add(path);
		obligations.set(obligation.id, current);
		for (const path of paths) selectedTests.add(path);
		for (const [_lane, suite] of Object.entries(obligation.producers ?? {})) {
			if (!laneOfSuite(manifest, suite)) continue;
			selectedSuites.add(suite);
		}
	}

	const changedSources = changedList.filter(
		(change) => !isTestPath(change.path) && change.status !== 'D',
	);
	const changedTests = changedList.filter((change) => isTestPath(change.path));

	for (const change of changedTests) {
		const obligation = obligationForTest(manifest, change.path);
		if (!obligation) continue;
		addObligation(obligation, 'test', `changed test ${change.path}`, [change.path]);
	}

	// Envelope selection: a consequential obligation runs whole when any file in
	// its sound envelope changes. This is the property that survives a file that
	// no test imports but that the obligation still depends on.
	for (const change of changedSources) {
		for (const obligation of manifest.obligations) {
			if (!matchesAny(change.path, obligation.envelope ?? [])) continue;
			if (obligation.harmClass === 'consequential') {
				addObligation(
					obligation,
					'envelope',
					`${change.path} is inside ${obligation.id}'s sound envelope`,
					listFiles(obligation, allTests),
				);
			} else {
				const reached = graph.testsReaching([change.path], allTests);
				const paths = [...reached].filter(
					(path) => isTestPath(path) && matchesAny(path, obligation.tests ?? []),
				);
				addObligation(obligation, 'closure', `${change.path} is in ${obligation.id}`, paths);
			}
		}
	}

	// The static reverse closure reaches tests in other obligations that import
	// the changed file, even when their own envelope does not name it.
	const reached = graph.testsReaching(
		changedSources.map((change) => change.path),
		allTests,
	);
	for (const path of reached) {
		const obligation = obligationForTest(manifest, path);
		if (!obligation) continue;
		addObligation(obligation, 'closure', `import closure reaches ${path}`, [path]);
	}

	// Explicit edges cover guards and directory targets that read source rather
	// than importing it. These are the seven catalog canaries outside the static
	// closure.
	for (const change of changedSources) {
		for (const obligation of manifest.obligations) {
			const targets = edgeTargets(obligation, change.path, allTests);
			if (targets.length === 0) continue;
			addObligation(obligation, 'edge', `explicit edge from ${change.path}`, targets);
		}
	}

	// A changed file that no envelope and no edge owns forces Full: the planner
	// cannot prove what it affects.
	if (fallbacks.length === 0) {
		for (const change of changedSources) {
			// Documentation has its own projection: it is owned by the
			// readsDocs obligations added below, not by a product envelope.
			if (isDocsPath(change.path)) continue;
			const owned = manifest.obligations.some(
				(obligation) =>
					matchesAny(change.path, obligation.envelope ?? []) ||
					(obligation.edges ?? []).some((edge) => {
						const from = edge.from.endsWith('/**') ? edge.from.slice(0, -3) : edge.from;
						return edge.from.endsWith('/**')
							? change.path.startsWith(`${from}/`) || change.path === from
							: change.path === edge.from;
					}),
			);
			if (!owned) {
				fallbacks.push({
					code: 'unknown-owner',
					path: change.path,
					reason: 'no obligation envelope owns this change',
				});
			}
		}
	}

	const full = fallbacks.length > 0;
	if (full) {
		for (const obligation of manifest.obligations) {
			addObligation(
				obligation,
				'full',
				fallbacks.map((fallback) => fallback.code).join(','),
				listFiles(obligation, allTests),
			);
		}
	}
	if (docsOnly && !full) {
		for (const obligation of manifest.obligations) {
			if (!obligation.readsDocs) continue;
			addObligation(obligation, 'docs', 'documentation change', listFiles(obligation, allTests));
		}
	}

	// Command producers are obligations too: selecting a source change names the
	// static checks and the build when their envelope covers it.
	for (const change of changedSources) {
		for (const obligation of manifest.obligations) {
			if (obligation.tests.length > 0) continue;
			if (!matchesAny(change.path, obligation.envelope ?? [])) continue;
			addObligation(
				obligation,
				full ? 'full' : 'envelope',
				`${change.path} is in its envelope`,
				[],
			);
		}
	}

	// Tooling is always paid for by the static lane for any non-documentation
	// change; naming it here keeps the plan and the real run comparable.
	if (!docsOnly && changedList.length > 0) {
		const tooling = manifest.obligations.find((obligation) => obligation.id === 'tooling.static');
		if (tooling) {
			addObligation(
				tooling,
				full ? 'full' : 'envelope',
				'the static lane runs tooling on every code change',
				listFiles(tooling, allTests),
			);
		}
	}

	const suiteFiles = {};
	for (const suite of selectedSuites) {
		suiteFiles[suite] = { files: new Set(), lanes: new Set() };
	}
	for (const path of selectedTests) {
		if (!isTestPath(path)) continue;
		const obligation = obligationForTest(manifest, path);
		if (!obligation) continue;
		const lane = laneOfTest(path, cohort);
		const suite = obligation.producers?.[lane];
		if (!suite) continue;
		suiteFiles[suite] ??= { files: new Set(), lanes: new Set() };
		suiteFiles[suite].files.add(path);
		suiteFiles[suite].lanes.add(lane);
	}
	const suites = {};
	for (const [suite, value] of Object.entries(suiteFiles)) {
		suites[suite] = { files: [...value.files].sort(), lanes: [...value.lanes].sort() };
	}

	const projection = [...obligations.values()].some((value) => value.readsDocs) ? null : 'docs-v1';
	const tree = treeDigest(entries);
	const projected = projectedTreeDigest(entries);
	const declaredInputs = {};
	for (const obligation of obligations.values()) {
		const row = manifest.obligations.find((candidate) => candidate.id === obligation.id);
		for (const input of row?.declaredInputs ?? []) {
			declaredInputs[input.name] = {
				path: input.path,
				source: input.source,
				blob: mainBlobs?.[input.path] ?? null,
			};
		}
	}

	const value = {
		schemaVersion: 1,
		kind: 'plan',
		purpose,
		base: base ?? null,
		head: head ?? null,
		manifest: {
			version: manifest.manifestVersion,
			policyEpoch: manifest.policyEpoch,
			path: manifest.path,
		},
		changed: changedList,
		fallbacks,
		full,
		docsOnly,
		obligations: [...obligations.values()]
			.map((obligation) => ({
				id: obligation.id,
				owner: obligation.owner,
				harmClass: obligation.harmClass,
				freshness: obligation.freshness,
				readsDocs: obligation.readsDocs,
				mode: obligation.mode,
				reasons: [...obligation.reasons].sort(),
				files: [...obligation.files].sort(),
			}))
			.sort((a, b) => a.id.localeCompare(b.id)),
		suites: Object.fromEntries(Object.entries(suites).sort(([a], [b]) => a.localeCompare(b))),
		inputRoot:
			projection === null
				? { kind: 'tree', digest: tree }
				: { kind: 'projected-tree', digest: projected, projection },
		declaredInputs,
	};
	// The scheduled layout is part of what a certification claims, so it is
	// inside the plan identity. Local planning has no event and no layout.
	const lanes = execution ? executionLayout({ ...execution, plannerFull: full }) : null;
	if (lanes) value.lanes = lanes;
	value.digest = digest(value);
	return value;
}

/**
 * The fast-lane shard layout the merge gate schedules for an event.
 *
 * This mirrors the workflow's scheduling policy: `tools/harness/plan.mjs`
 * gives a merge group, main push, dispatch and schedule the Full profile and
 * any other pull request Lean. The `fullness` step in `merge-gate.yml` then
 * forces Full for a verifier change and for a non-diagnostic run whose plan
 * fell back to Full. Full schedules four fast shards and Lean two
 * (`tools/harness/matrix.mjs`). A diagnostic push emits no claim, so the
 * fallback rule needs no diagnostic exception here.
 */
export function executionLayout({ eventName, verifierChange = false, plannerFull = false } = {}) {
	if (!eventName) return null;
	if (eventName !== 'pull_request') return { fast: 4 };
	return { fast: verifierChange || plannerFull ? 4 : 2 };
}

/** First changed input or policy reason for `verify explain`. */
export function explainPlan(plan, id) {
	const obligation = plan.obligations.find((entry) => entry.id === id);
	if (!obligation) {
		const changed = plan.changed.find(
			(change) => change.path === id || change.path.startsWith(`${id}/`),
		);
		if (changed) return { kind: 'path', path: changed.path, reasons: plan.fallbacks };
		return null;
	}
	return { kind: 'obligation', obligation, fallbacks: plan.fallbacks };
}

export { inputRoot };
