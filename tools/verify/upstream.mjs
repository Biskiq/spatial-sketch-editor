/**
 * Upstream admission: admit reusable evidence before any job is scheduled.
 *
 * Discovery and the fast lane are both computations whose answer can be reused
 * when the identity matches. A certification boundary (prepare, or later a
 * postsubmit/audit preflight) runs this before the matrix exists, so a
 * qualified hit removes work instead of being compared after the work is paid
 * for.
 *
 * Nothing here can weaken a guarantee:
 *
 * - the expected canonical inventory is read only from the independently
 *   admitted discovery record, never from an execution report;
 * - a hit is admitted against main's verifier and the candidate tree, both
 *   recomputed locally;
 * - any miss, refusal or error leaves the fresh job in charge;
 * - `applied` stays false unless the corresponding switch is on, so the
 *   default path runs every job exactly as before.
 */
import { producerMatchesRun } from './admission.mjs';
import { inventoryFromDiscovery, suiteProjection } from './computations.mjs';
import { ensureCommit } from './context.mjs';
import {
	discoveryFilesDigest,
	discoveryPayloadDigest,
	verifyDiscoveryRecord,
} from './discovery.mjs';
import { FAST_SUITE, decideFastReuse, compareReuse } from './reuse.mjs';
import { treeDigest, verifierAt, projectedTreeDigest } from './snapshot.mjs';

export const DISCOVERY_LANES = ['fast', 'arch', 'heavy', 'cohort'];

export function discoveryEnabled(env = process.env) {
	return env.VERIFY_DISCOVERY_ADMISSION === '1';
}

export function fastReuseEnabled(env = process.env) {
	return env.VERIFY_FAST_REUSE === '1';
}

/** The suite that owns a lane, from the manifest rather than a second registry. */
export function suiteForLane(manifest, lane) {
	return manifest.suites.find((entry) => entry.lane === lane)?.name ?? null;
}

/**
 * The trusted producer run for a candidate source head.
 *
 * For a `pull_request` run GitHub reports the PR head as the run's `head_sha`,
 * and the pull-request metadata is frequently empty in the REST payload. The
 * source identity is therefore `head_sha`, corroborated by the metadata when
 * it is present. The *execution* identity is not in the run at all: it is the
 * synthetic merge commit named by the receipt, and it is established
 * independently by recomputing that commit's tree and verifier.
 */
export function producerRunFor(run, { repository, candidate }) {
	if (!run || run.head_sha !== candidate) return null;
	const named = (run.pull_requests ?? []).filter((value) => value.head?.sha);
	if (named.length > 0 && !named.some((value) => value.head.sha === candidate)) return null;
	return {
		repository,
		workflowPath: run.path,
		workflowName: run.name,
		event: run.event,
		conclusion: run.conclusion,
		headRepository: run.head_repository?.full_name ?? null,
		headBranch: run.head_branch ?? null,
		runId: run.id,
		attempt: run.run_attempt ?? 1,
		sourceHead: run.head_sha,
		// Unknown from the API; the receipt names it and the admitting verifier
		// recomputes it. Never substitute the source head here.
		executionHead: null,
		headSha: run.head_sha,
		actorAuthorized: run.event === 'workflow_dispatch' ? false : null,
	};
}

/**
 * Admit a sealed discovery record produced by another run.
 *
 * A1 and A2 are checked from trusted run metadata and git objects, never from
 * the record. A3/A4 are the identity and the exact case inventory.
 */
export function admitDiscoveryRecord({
	record,
	lane,
	entries,
	verifier,
	projection,
	producerRun,
	producerVerifier,
	policy,
	env = process.env,
	runner = null,
	root = process.cwd(),
}) {
	if (record === null || typeof record !== 'object') {
		return { hit: false, code: 'A1', reason: 'no sealed discovery record' };
	}
	if (record.inventoryKind !== 'cases') {
		return { hit: false, code: 'A4', reason: 'a file-only discovery cannot be admitted' };
	}
	const producerProblem = producerMatchesRun({ producer: record.producer }, producerRun, policy);
	if (producerProblem) return { hit: false, code: 'A1', reason: producerProblem };
	if (record.head && record.head !== record.producer.executionHead) {
		return { hit: false, code: 'A1', reason: 'discovery head does not match its producer' };
	}
	if (!producerVerifier || producerVerifier.digest !== verifier.digest) {
		return {
			hit: false,
			code: 'A2',
			reason: 'the producing run used a verifier that is not admitted',
		};
	}
	const verified = verifyDiscoveryRecord(record, {
		lane,
		entries,
		verifier,
		projection,
		env,
		runner,
		root,
	});
	if (!verified.ok) return { hit: false, code: 'A3', reason: verified.reason };
	return { hit: true, code: null, reason: null, identity: verified.identity, record };
}

function discoveryFromArtifacts(artifacts, lane) {
	for (const artifact of artifacts) {
		for (const [name, content] of artifact.files) {
			if (!name.endsWith(`discovery.${lane}.receipt.json`)) continue;
			try {
				return JSON.parse(content.toString('utf8'));
			} catch {
				// A malformed record is a miss, never a silent skip.
				return null;
			}
		}
	}
	return null;
}

function fastPartsFromArtifacts(artifacts) {
	const parts = [];
	for (const artifact of artifacts) {
		for (const [name, content] of artifact.files) {
			if (!name.endsWith('.receipt-part.json')) continue;
			try {
				const part = JSON.parse(content.toString('utf8'));
				if (part.suite === FAST_SUITE) parts.push(part);
			} catch {
				// A malformed part refuses reuse.
			}
		}
	}
	return parts;
}

/** Successful runs examined, newest first, before admission reports a miss. */
export const PRODUCER_LOOKBACK = 10;

/**
 * The newest successful merge-gate run for the candidate that collected its
 * discovery evidence.
 *
 * Once readiness is active, ordinary diagnostic runs succeed without
 * collecting anything, and one can be newer than the preflight at the same
 * head (a reopen, for example). Taking the newest success would then miss
 * evidence that exists. Selecting a run only by what it carries changes no
 * trust: every check below still binds the record to this run, its source
 * head, its execution tree and the admitting verifier.
 */
export async function producerCandidate(store, runs, { stats = null } = {}) {
	const successful = runs
		.filter((entry) => entry.conclusion === 'success' && /merge-gate/.test(entry.path ?? ''))
		.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
		.slice(0, PRODUCER_LOOKBACK);
	let carrier = null;
	for (const run of successful) {
		const artifacts = await store.listArtifacts(run.id);
		if (!artifacts.some((artifact) => artifact.name === 'evidence-discover' && !artifact.expired)) {
			continue;
		}
		const discover = await store.runEvidence(run.id, 'evidence-discover', { stats });
		if (collectedBy(run, discover)) return { run, discover };
		carrier ??= { run, discover };
	}
	// No run collected its own discovery. The newest carrier may still hold
	// lanes it collected; the others miss with A1 and run fresh.
	return carrier;
}

/**
 * Whether every discovery receipt a run carries names that run.
 *
 * A run that admitted discovery republishes the admitted receipts, which
 * still name the run that collected them, so admitting against the carrier
 * misses every such lane with A1. The collecting run is the producer. This only
 * chooses which run to try; admission still binds each receipt to its run.
 */
function collectedBy(run, artifacts) {
	const receipts = [];
	for (const artifact of artifacts) {
		for (const [name, bytes] of artifact.files) {
			if (!/(?:^|\/)discovery\.[^/]+\.receipt\.json$/.test(name)) continue;
			try {
				receipts.push(JSON.parse(bytes.toString('utf8')));
			} catch {
				return false;
			}
		}
	}
	return (
		receipts.length > 0 &&
		receipts.every((receipt) => String(receipt.producer?.runId) === String(run.id))
	);
}

/**
 * Run the whole upstream admission for one merge group or readiness preflight.
 *
 * A preflight admits discovery only. Fast reuse stays the merge-group decision
 * the owner approved as B1, so a preflight computes it for the record and
 * never applies it.
 *
 * Returns a decision document; it never throws for a miss, because the fresh
 * job is always a valid answer.
 */
export async function admitUpstream({
	purpose = 'integration',
	root,
	entries,
	manifest,
	policy,
	currentVerifier,
	candidate,
	base,
	store,
	evidenceDirectory,
	env = process.env,
	runner = null,
	candidateInputs = {},
	freshManifests = [],
}) {
	const started = Date.now();
	const stats = {};
	const record = {
		schemaVersion: 1,
		kind: 'admission',
		purpose,
		at: new Date().toISOString(),
		enabled: { discovery: discoveryEnabled(env), fast: fastReuseEnabled(env) },
		applied: { discovery: [], fast: false },
		identities: {
			sourceHead: candidate,
			base,
			verifierDigest: currentVerifier.digest,
			policyEpoch: currentVerifier.policyEpoch,
			groupVerifierDigest: null,
			producerRunId: null,
			producerExecutionHead: null,
			producerExecutionTree: null,
		},
		activation: { allowed: false, code: null, reason: 'not evaluated' },
		discovery: {},
		fast: { hit: false, code: null, reason: 'not attempted' },
		timings: {},
		errors: [],
	};
	const finish = () => {
		record.timings = { ...stats, totalMs: Date.now() - started };
		return record;
	};

	// Admission runs with the base code. A verifier-changing group must still
	// execute fresh, even if the looked-up producer happens to match the base.
	const activationStart = Date.now();
	let groupVerifier = null;
	try {
		groupVerifier = verifierAt(root, { revision: 'HEAD' }).verifier;
	} catch {
		// A tree without the verifier cannot activate; the refusal below is the answer.
	}
	stats.activationMs = Date.now() - activationStart;
	record.identities.groupVerifierDigest = groupVerifier?.digest ?? null;
	record.activation =
		groupVerifier?.digest === currentVerifier.digest
			? { allowed: true, code: null, reason: null }
			: {
					allowed: false,
					code: 'A8',
					reason: 'the merge group changes the base verifier; fresh execution is required',
				};

	let run;
	let discoverArtifacts;
	try {
		const runs = await store.findRuns({ headSha: candidate, event: 'pull_request' });
		({ run, discover: discoverArtifacts } =
			(await producerCandidate(store, runs, { stats })) ?? {});
	} catch (error) {
		// Selection retrieves discovery artifacts, so a retrieval failure lands
		// here and keeps its A7 code.
		record.errors.push(`run lookup failed: ${error.message}`);
		record.fast = { hit: false, code: 'A7', reason: `run lookup failed: ${error.message}` };
		return finish();
	}
	if (!run) {
		record.fast = {
			hit: false,
			code: 'A1',
			reason: 'no successful producer run for the candidate',
		};
		return finish();
	}
	const producerRun = producerRunFor(run, { repository: policy.repository, candidate });
	if (!producerRun) {
		record.fast = {
			hit: false,
			code: 'A1',
			reason: 'the producer run does not name the candidate as its source head',
		};
		return finish();
	}
	record.identities.producerRunId = producerRun.runId;
	record.identities.producerExecutionHead = producerRun.executionHead;

	// The selected run's discovery artifacts were already retrieved to choose it.
	let fastArtifacts;
	try {
		fastArtifacts = await store.runEvidence(producerRun.runId, 'evidence-test-fast', { stats });
	} catch (error) {
		record.errors.push(`artifact retrieval failed: ${error.message}`);
		record.fast = { hit: false, code: 'A7', reason: `artifact retrieval failed: ${error.message}` };
		return finish();
	}

	const parts = fastPartsFromArtifacts(fastArtifacts);
	const producerExecutionHead =
		parts[0]?.producer?.executionHead ??
		DISCOVERY_LANES.map((lane) => discoveryFromArtifacts(discoverArtifacts, lane))
			.map((value) => value?.producer?.executionHead)
			.find(Boolean) ??
		null;
	if (!producerExecutionHead) {
		record.fast = { hit: false, code: 'A3', reason: 'the producer execution head is missing' };
		return finish();
	}
	record.identities.producerExecutionHead = producerExecutionHead;

	// Fetch before resolving. The verifier and the tree are only meaningful once
	// the producing commit is actually present.
	const fetchStart = Date.now();
	const present = ensureCommit(root, producerExecutionHead, { token: env.GITHUB_TOKEN });
	stats.fetchMs = Date.now() - fetchStart;
	if (!present) {
		record.fast = {
			hit: false,
			code: 'A3',
			reason: `the producer execution commit ${producerExecutionHead} is unavailable`,
		};
		return finish();
	}

	let producerVerifier;
	let producerExecutionTree;
	const verifyStart = Date.now();
	try {
		const producer = verifierAt(root, { revision: producerExecutionHead });
		producerVerifier = producer.verifier;
		const projection = suiteProjection(manifest, FAST_SUITE);
		producerExecutionTree = projection
			? projectedTreeDigest(producer.entries, projection)
			: treeDigest(producer.entries);
	} catch (error) {
		record.fast = {
			hit: false,
			code: 'A2',
			reason: `producer verifier is unavailable: ${error.message}`,
		};
		return finish();
	}
	stats.producerIdentityMs = Date.now() - verifyStart;
	record.identities.producerExecutionTree = producerExecutionTree;

	const groupProjection = projectedTreeDigest(entries);
	const projection = suiteProjection(manifest, FAST_SUITE);
	const groupTree = projection ? groupProjection : treeDigest(entries);
	if (producerExecutionTree !== groupTree) {
		record.fast = {
			hit: false,
			code: 'A3',
			reason: 'the producer execution tree does not match the candidate',
		};
		return finish();
	}
	// Apply the verified execution head to every receipt from this run,
	// including discovery records produced in a separate job.
	producerRun.executionHead = producerExecutionHead;

	// Discovery admission, one lane at a time.
	const discoveryStart = Date.now();
	for (const lane of DISCOVERY_LANES) {
		const suite = suiteForLane(manifest, lane);
		if (!suite) {
			record.discovery[lane] = {
				hit: false,
				code: 'A4',
				reason: 'the manifest has no suite for this lane',
			};
			continue;
		}
		const sealed = discoveryFromArtifacts(discoverArtifacts, lane);
		const decision = admitDiscoveryRecord({
			record: sealed,
			lane,
			entries,
			verifier: currentVerifier,
			projection: suiteProjection(manifest, suite),
			producerRun,
			producerVerifier,
			policy,
			env,
			runner,
			root,
		});
		record.discovery[lane] = {
			hit: decision.hit,
			code: decision.code,
			reason: decision.reason,
			identity: decision.identity ?? null,
			// The gate recomputes this from the materialized payload, so an
			// edited inventory cannot ride on a valid identity.
			payloadDigest: decision.hit ? discoveryPayloadDigest(decision.record) : null,
			filesDigest: decision.hit ? discoveryFilesDigest(decision.record) : null,
			record: decision.hit ? decision.record : null,
		};
	}
	stats.discoveryMs = Date.now() - discoveryStart;

	// Fast reuse admission. The canonical inventory is the record just admitted,
	// not a file: a fresh `prepare` job has no evidence directory to read.
	const sealedFast = record.discovery.fast?.hit ? record.discovery.fast.record : null;
	const admittedInventory = sealedFast ? inventoryFromDiscovery(sealedFast, 'fast') : null;
	const reuseStart = Date.now();
	let decision;
	try {
		decision = decideFastReuse({
			entries,
			manifest,
			policy,
			currentVerifier,
			producer: {
				run: producerRun,
				verifier: producerVerifier,
				receiptProducer: parts[0]?.producer ?? null,
			},
			parts,
			evidenceDirectory,
			admittedInventory,
			env,
			mainBlobs: candidateInputs,
			runner,
		});
	} catch (error) {
		decision = { hit: false, code: 'A7', reason: `admission failed closed: ${error.message}` };
	}
	stats.reuseMs = Date.now() - reuseStart;

	let comparison = null;
	if (decision.hit) {
		// Before the jobs run there is no fresh execution to compare with; the
		// gate's own shadow step is the comparison instrument, so reporting one
		// here would be a false signal.
		if (freshManifests.length > 0) comparison = compareReuse({ parts, freshManifests });
		record.fast = {
			hit: true,
			code: null,
			reason: null,
			computationId: decision.receipt.computation.id,
			receiptDigest: decision.receipt.receiptDigest,
			obligations: decision.obligations,
			receipt: decision.receipt,
			comparison,
		};
	} else {
		record.fast = {
			hit: false,
			code: decision.code ?? 'A7',
			reason: decision.reason ?? 'not admitted',
			comparison: null,
		};
	}

	// `applied` is the scheduling decision. It is only true when the evidence
	// was admitted and the corresponding switch is on; B1 stays off until the
	// independent review and the owner's approval.
	if (
		purpose === 'integration' &&
		record.fast.hit &&
		record.enabled.fast &&
		record.activation.allowed
	) {
		record.applied.fast = true;
	}
	if (record.enabled.discovery && record.activation.allowed) {
		record.applied.discovery = DISCOVERY_LANES.filter((lane) => record.discovery[lane]?.hit);
	}
	record.fresh = {
		suites: freshManifests.map((manifest) => manifest.suite).filter(Boolean),
		cases: freshManifests.length,
	};
	return finish();
}
