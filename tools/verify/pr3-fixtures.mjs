/**
 * Fixtures for the transition-boundary tests.
 *
 * They are deliberately small: one lane per obligation so a missing obligation,
 * a stale execution or a duplicated case is obvious in the assertion rather
 * than buried in a real suite's population.
 */
export const VERIFIER = { digest: 'a'.repeat(64), policyEpoch: 3 };
export const HEAD = 'b'.repeat(40);
export const BASE = 'c'.repeat(40);

const LANES = [
	{ lane: 'fast', suite: 'npm run test:fast', file: 'apps/x/tests/a.test.ts', name: 'a' },
	{ lane: 'arch', suite: 'npm run test:arch', file: 'apps/x/tests/b.arch.test.ts', name: 'b' },
	{ lane: 'heavy', suite: 'npm run test:heavy', file: 'apps/x/tests/c.heavy.test.ts', name: 'c' },
	{ lane: 'cohort', suite: 'npm run test:cohort', file: 'apps/x/tests/d.test.ts', name: 'd' },
];

export function fixtureManifest({
	domains = { core: { label: 'Core' }, api: { label: 'API' } },
	extraObligations = [],
	policyEpoch = 3,
} = {}) {
	return {
		schemaVersion: 1,
		manifestVersion: 1,
		policyEpoch,
		path: 'tools/verify/obligations.json',
		domains,
		verifierPaths: ['tools/**'],
		suites: LANES.map(({ lane, suite }) => ({
			name: suite,
			lane,
			inventory: 'cases',
			required: true,
		})),
		obligations: [
			...LANES.map(({ lane, suite, file, name }) => ({
				id: `core.${lane}`,
				owner: 'core',
				domain: 'core',
				harmClass: 'consequential',
				freshness: 'tree',
				readsDocs: false,
				producers: { [lane]: suite },
				tests: [file],
				envelope: ['apps/x/src/**'],
				// The name is part of the case identity the fixture asserts.
				fixtureCase: `${file}::${name}`,
			})),
			...extraObligations,
		],
	};
}

export function fixtureExecution({
	lane = 'fast',
	runId = '100',
	event = 'merge_group',
	isolation = 'lane',
	startedAt = '2026-12-01T00:00:00.000Z',
	status = 'passed',
} = {}) {
	const row = LANES.find((entry) => entry.lane === lane);
	const id = `${row.file}::${row.name}`;
	return {
		suite: row.suite,
		verified: true,
		shard: null,
		files: [row.file],
		cases: [id],
		manifestDigest: `${lane}`.padEnd(64, 'f'),
		isolation,
		startedAt,
		producer: { runId, event, executionHead: HEAD, sourceHead: HEAD },
		status,
	};
}

export function fixtureMembership() {
	return Object.fromEntries(
		LANES.map(({ lane, suite, file, name }) => [
			suite,
			{ shards: [null], files: [file], cases: new Map([[`${file}::${name}`, 1]]) },
		]),
	);
}

export function fixtureDiscoveries({ runId = '100', event = 'schedule', admitted = null } = {}) {
	return LANES.map(({ lane }) => ({
		schemaVersion: 1,
		kind: 'discovery',
		lane,
		inventoryKind: 'cases',
		files: LANES.filter((entry) => entry.lane === lane).map((entry) => entry.file),
		cases: [
			{
				id: `${LANES.find((entry) => entry.lane === lane).file}::${LANES.find((entry) => entry.lane === lane).name}`,
			},
		],
		head: HEAD,
		projection: null,
		collection: 'vitest-list-v1',
		admitted,
		producer: { runId, event, executionHead: HEAD, sourceHead: HEAD },
	}));
}

export function fixtureCertification({
	purpose = 'postsubmit',
	status = 'complete',
	rows = null,
} = {}) {
	return {
		schemaVersion: 1,
		kind: 'certification',
		purpose,
		headSha: HEAD,
		baseSha: BASE,
		planDigest: 'p'.repeat(64),
		verifierDigest: VERIFIER.digest,
		policyEpoch: VERIFIER.policyEpoch,
		status,
		obligations:
			rows ??
			LANES.map(({ lane }) => ({
				id: `core.${lane}`,
				status: 'satisfied',
				sources: [
					{
						lane,
						suite: LANES.find((entry) => entry.lane === lane).suite,
						source: 'verified-execution',
					},
				],
			})),
	};
}

export const SUITE_BY_LANE = Object.fromEntries(LANES.map((entry) => [entry.lane, entry.suite]));
