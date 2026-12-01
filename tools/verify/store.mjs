/**
 * Receipt and discovery stores.
 *
 * GitHub Actions artifacts are the production store. The API is read with the
 * job token; run metadata is fetched by the admitting job and never taken from
 * a receipt. The local store is the same interface on disk, for the CLI and
 * adversarial tests; local records are never trusted.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { canonicalJson } from './canonical.mjs';
import { verifyPart, verifyReceipt } from './records.mjs';
import { readZip } from './zip.mjs';

function ensure(path) {
	mkdirSync(dirname(path), { recursive: true });
}

function readJson(path) {
	return JSON.parse(readFileSync(path, 'utf8'));
}

function writeJson(path, value) {
	ensure(path);
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function sha256(buffer) {
	return createHash('sha256').update(buffer).digest('hex');
}

export class LocalStore {
	constructor(root) {
		this.root = root;
		this.base = join(root, '.harness/receipts');
		this.computations = join(this.base, 'computations');
		this.discoveries = join(this.base, 'discovery');
		this.artifacts = join(this.base, 'artifacts');
		this.quarantinePath = join(this.base, 'quarantine.json');
	}

	putArtifact(name, bytes) {
		const value = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
		const artifact = { name, digest: sha256(value), size: value.byteLength };
		writeJson(join(this.artifacts, `${artifact.digest}.json`), {
			...artifact,
			body: value.toString('base64'),
		});
		return artifact;
	}

	getArtifact(digest) {
		const path = join(this.artifacts, `${digest}.json`);
		if (!existsSync(path)) return null;
		const value = readJson(path);
		return { ...value, body: Buffer.from(value.body, 'base64') };
	}

	quarantine() {
		if (!existsSync(this.quarantinePath)) return {};
		try {
			return readJson(this.quarantinePath);
		} catch {
			return {};
		}
	}

	isQuarantined(computationId) {
		return Boolean(this.quarantine()[computationId]);
	}

	addQuarantine(computationId, reason) {
		const value = this.quarantine();
		value[computationId] = { reason, at: new Date().toISOString() };
		writeJson(this.quarantinePath, value);
		return value[computationId];
	}

	putReceipt(receipt) {
		const problem = verifyReceipt(receipt);
		if (problem) throw new Error(problem);
		if (this.isQuarantined(receipt.computation.id)) {
			throw new Error(`computation ${receipt.computation.id} is quarantined`);
		}
		const path = join(this.computations, receipt.computation.id);
		const existing = existsSync(path) ? readJson(path) : [];
		const key = `${receipt.producer?.runId ?? 'local'}:${receipt.producer?.attempt ?? 0}`;
		const same = existing.find(
			(entry) => `${entry.producer?.runId ?? 'local'}:${entry.producer?.attempt ?? 0}` === key,
		);
		if (same) {
			if (same.receiptDigest !== receipt.receiptDigest) {
				this.addQuarantine(
					receipt.computation.id,
					'contradictory receipts for one producer attempt',
				);
				throw new Error('contradictory receipts for one producer attempt');
			}
			return receipt;
		}
		const outcomes = new Set(
			existing.map((entry) => entry.outcome?.digest ?? JSON.stringify(entry.outcome)),
		);
		const outcome = receipt.outcome?.digest ?? JSON.stringify(receipt.outcome);
		if (existing.length > 0 && !outcomes.has(outcome)) {
			this.addQuarantine(receipt.computation.id, 'contradictory outcomes for one computation');
			throw new Error('contradictory outcomes for one computation');
		}
		existing.push(receipt);
		writeJson(path, existing);
		return receipt;
	}

	getReceipt(computationId) {
		if (this.isQuarantined(computationId)) return null;
		const path = join(this.computations, computationId);
		if (!existsSync(path)) return null;
		const value = readJson(path);
		return value.length > 0 ? value[value.length - 1] : null;
	}

	listReceipts() {
		if (!existsSync(this.computations)) return [];
		return readdirSync(this.computations)
			.filter((name) => !name.startsWith('.'))
			.flatMap((name) => {
				try {
					return readJson(join(this.computations, name));
				} catch {
					return [];
				}
			});
	}

	putPart(part) {
		const problem = verifyPart(part);
		if (problem) throw new Error(problem);
		const key = `${part.computationId}-${part.shard ?? 'all'}-${part.partDigest}`;
		writeJson(join(this.base, 'parts', `${key}.json`), part);
		return part;
	}

	getPart(digest) {
		if (!existsSync(join(this.base, 'parts'))) return null;
		for (const name of readdirSync(join(this.base, 'parts'))) {
			if (!name.endsWith(`${digest}.json`)) continue;
			try {
				return readJson(join(this.base, 'parts', name));
			} catch {
				return null;
			}
		}
		return null;
	}

	putDiscovery(discovery) {
		const path = join(this.discoveries, `${discovery.identity}.json`);
		if (existsSync(path)) {
			const existing = readJson(path);
			if (existing.digest !== discovery.digest) {
				throw new Error('contradictory discovery records for one identity');
			}
			return existing;
		}
		writeJson(path, discovery);
		return discovery;
	}

	getDiscovery(identity) {
		const path = join(this.discoveries, `${identity}.json`);
		return existsSync(path) ? readJson(path) : null;
	}
}

/**
 * GitHub's REST API on a job token.
 *
 * Artifacts are downloaded as ZIPs and verified against the digest the receipt
 * names. Run metadata is the authority for A1; a receipt cannot claim its own
 * producer.
 */
const RETRY_DELAYS_MS = [2000, 5000, 15000, 30000];

export class GitHubArtifactStore {
	constructor({
		repository,
		token,
		api = 'https://api.github.com',
		fetchImpl = globalThis.fetch,
		retryDelaysMs = RETRY_DELAYS_MS,
		sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
	} = {}) {
		if (!repository) throw new Error('repository is required');
		this.repository = repository;
		this.token = token;
		this.api = api.replace(/\/$/, '');
		this.fetchImpl = fetchImpl;
		this.retryDelaysMs = retryDelaysMs;
		this.sleep = sleep;
	}

	/**
	 * A throttled or failing artifact store is not an answer. A 429 or 5xx, or
	 * a network error, is retried with backoff; any other status is returned.
	 * The bytes are still digested and checked, so a retry admits nothing new.
	 */
	async fetch(url, options) {
		for (let attempt = 0; ; attempt += 1) {
			let response = null;
			let error = null;
			try {
				response = await this.fetchImpl(url, options);
			} catch (caught) {
				error = caught;
			}
			const transient = error || response.status === 429 || response.status >= 500;
			if (!transient || attempt >= this.retryDelaysMs.length) {
				if (error) throw error;
				return response;
			}
			await this.sleep(this.retryDelaysMs[attempt]);
		}
	}

	headers(extra = {}) {
		const headers = {
			Accept: 'application/vnd.github+json',
			'X-GitHub-Api-Version': '2022-11-28',
			'User-Agent': 'biskiq-verify',
			...extra,
		};
		if (this.token) headers.Authorization = `Bearer ${this.token}`;
		return headers;
	}

	async json(path) {
		const response = await this.fetch(`${this.api}${path}`, { headers: this.headers() });
		if (!response.ok) throw new Error(`GitHub API ${path} answered ${response.status}`);
		return response.json();
	}

	async getRun(runId) {
		return this.json(`/repos/${this.repository}/actions/runs/${runId}`);
	}

	async findRuns({ headSha, event = 'pull_request', perPage = 100, pages = 3 }) {
		// Search by PR source head. GitHub can omit pull_requests metadata,
		// so also match the run's head_sha as reported by the runs endpoint.
		const matches = (run) =>
			!headSha ||
			run.head_sha === headSha ||
			(run.pull_requests ?? []).some((entry) => entry.head?.sha === headSha);
		const runs = [];
		for (let page = 1; page <= pages; page += 1) {
			const query = new URLSearchParams({ event, per_page: String(perPage), page: String(page) });
			const value = await this.json(`/repos/${this.repository}/actions/runs?${query}`);
			const batch = value.workflow_runs ?? [];
			runs.push(...batch);
			// The producer is recent by construction; stop as soon as it is found
			// rather than paying for pages that cannot change the answer.
			if (runs.some(matches)) break;
			if (batch.length < perPage) break;
		}
		return runs.filter(matches);
	}

	/** One page of workflow runs filtered by the REST query parameters. */
	async listRuns(filters = {}) {
		const query = new URLSearchParams({ per_page: '100', ...filters });
		const value = await this.json(`/repos/${this.repository}/actions/runs?${query}`);
		return value.workflow_runs ?? [];
	}

	/** Issues filtered by the REST query parameters (pull requests excluded). */
	async listIssues(filters = {}) {
		const query = new URLSearchParams({ per_page: '100', ...filters });
		const value = await this.json(`/repos/${this.repository}/issues?${query}`);
		return (Array.isArray(value) ? value : []).filter((issue) => !issue.pull_request);
	}

	async listArtifacts(runId) {
		const value = await this.json(
			`/repos/${this.repository}/actions/runs/${runId}/artifacts?per_page=100`,
		);
		return value.artifacts ?? [];
	}

	async downloadArtifact(artifactId) {
		const response = await this.fetch(
			`${this.api}/repos/${this.repository}/actions/artifacts/${artifactId}/zip`,
			{ headers: this.headers(), redirect: 'follow' },
		);
		if (!response.ok) throw new Error(`artifact ${artifactId} answered ${response.status}`);
		const buffer = Buffer.from(await response.arrayBuffer());
		return { buffer, digest: sha256(buffer), files: readZip(buffer) };
	}

	/**
	 * Every artifact of a run whose name starts with `prefix`, extracted.
	 *
	 * `stats` accumulates the retrieval cost so the caller can report artifact
	 * overhead rather than claim it.
	 */
	async runEvidence(runId, prefix = 'evidence-', { stats = null } = {}) {
		const listStart = Date.now();
		const artifacts = await this.listArtifacts(runId);
		const listMs = Date.now() - listStart;
		const selected = artifacts
			.filter((artifact) => artifact.name.startsWith(prefix) && !artifact.expired)
			.sort((a, b) => a.name.localeCompare(b.name));
		const result = [];
		let downloadMs = 0;
		let bytes = 0;
		for (const artifact of selected) {
			const start = Date.now();
			const download = await this.downloadArtifact(artifact.id);
			downloadMs += Date.now() - start;
			bytes += download.buffer.byteLength;
			if (artifact.digest && artifact.digest !== `sha256:${download.digest}`) {
				throw new Error(`artifact ${artifact.name} digest does not verify`);
			}
			result.push({ ...artifact, ...download });
		}
		if (stats) {
			stats.listMs = (stats.listMs ?? 0) + listMs;
			stats.downloadMs = (stats.downloadMs ?? 0) + downloadMs;
			stats.bytes = (stats.bytes ?? 0) + bytes;
			stats.artifacts = (stats.artifacts ?? 0) + selected.length;
		}
		return result;
	}
}

/**
 * A directory of producer artifacts, for the end-to-end control.
 *
 * The layout is the one the GitHub store produces after extraction:
 * `<root>/<runId>/<artifactName>/<files...>`, plus `<root>/runs.json` for run
 * metadata. It exists so a test can drive the real CLI from a clean checkout
 * with no network and no replay state; the workflow never selects it.
 */
export class DirectoryArtifactStore {
	constructor({ root, runs = null } = {}) {
		if (!root) throw new Error('an artifact directory is required');
		this.root = root;
		this.runsPath = runs ?? join(root, 'runs.json');
	}

	async findRuns({ headSha, event = 'pull_request' } = {}) {
		const value = existsSync(this.runsPath) ? readJson(this.runsPath) : [];
		const runs = Array.isArray(value) ? value : (value.workflow_runs ?? []);
		return runs.filter(
			(run) =>
				(run.event ?? event) === event &&
				(!headSha ||
					run.head_sha === headSha ||
					(run.pull_requests ?? []).some((entry) => entry.head?.sha === headSha)),
		);
	}

	async listArtifacts(runId) {
		const directory = join(this.root, String(runId));
		if (!existsSync(directory)) return [];
		return readdirSync(directory, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => ({ name: entry.name, id: entry.name, expired: false }));
	}

	async downloadArtifact(artifactId) {
		throw new Error(`artifact ${artifactId} must be read by runEvidence`);
	}

	async runEvidence(runId, prefix = 'evidence-', { stats = null } = {}) {
		const artifacts = await this.listArtifacts(runId);
		const selected = artifacts
			.filter((artifact) => artifact.name.startsWith(prefix))
			.sort((a, b) => a.name.localeCompare(b.name));
		const result = [];
		let bytes = 0;
		for (const artifact of selected) {
			const directory = join(this.root, String(runId), artifact.name);
			const files = new Map();
			const walk = (current, relative) => {
				for (const entry of readdirSync(current, { withFileTypes: true })) {
					const path = join(current, entry.name);
					const name = relative ? `${relative}/${entry.name}` : entry.name;
					if (entry.isDirectory()) walk(path, name);
					else files.set(name, readFileSync(path));
				}
			};
			walk(directory, '');
			for (const content of files.values()) bytes += content.byteLength;
			result.push({ ...artifact, files });
		}
		if (stats) {
			stats.listMs = (stats.listMs ?? 0) + 1;
			stats.downloadMs = (stats.downloadMs ?? 0) + 1;
			stats.bytes = (stats.bytes ?? 0) + bytes;
			stats.artifacts = (stats.artifacts ?? 0) + selected.length;
		}
		return result;
	}
}

export function readEvidenceFiles(files, prefix = '') {
	const selected = new Map();
	for (const [name, content] of files) {
		if (!name.startsWith(prefix)) continue;
		const relative = name.slice(prefix.length).replace(/^\/+/, '');
		selected.set(relative, content);
	}
	return selected;
}

export function parseJsonFiles(files) {
	const value = new Map();
	for (const [name, content] of files) {
		if (!name.endsWith('.json')) continue;
		try {
			value.set(name, JSON.parse(content.toString('utf8')));
		} catch {
			// A malformed artifact file is a miss, never a silently ignored result.
		}
	}
	return value;
}

export { canonicalJson };
