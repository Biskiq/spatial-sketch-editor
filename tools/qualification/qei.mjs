/**
 * QEI · qualification execution infrastructure (T2).
 *
 * One small library shared by qualification runners. It holds no knowledge of
 * G4; a runner supplies its witnesses and phases. It provides:
 *
 * - gate dispositions: every declared gate ends `pass`, `fail`, `not-observed`,
 *   `blocked` or `outstanding`; a gate never disappears because an observation
 *   is missing (`need()` turns a missing observation into `not-observed`);
 * - phase planning: the phases a witness selection needs, in canonical order,
 *   with prerequisites resolved transitively;
 * - content fingerprints of dependency groups (git blob ids, dirty and untracked
 *   files hashed), environment and configuration, compared component by
 *   component with an explanation, failing closed when a component is unknown;
 * - a filesystem evidence store shared by every worktree of the repository
 *   (`<git-common-dir>/qei`), one immutable directory per run, checkpointed
 *   after each phase and witness;
 * - retention: the latest compatible completed record of a witness is reused;
 *   a compatible failure is retained as a failure (no rerun-until-pass);
 * - immutable provenance-keyed reference artifacts;
 * - host readiness diagnostics and an exclusive heavy-qualification lock.
 *
 * See docs/qa/qei/README.md for the evidence format and validity guarantees.
 */
import { createHash, randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
	writeSync,
} from 'node:fs';
import { cpus, freemem, hostname, loadavg, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';

export const QEI_FORMAT = 'biskiq-qei/1';
/** Bump when retention, disposition or fingerprint semantics change: it invalidates all evidence. */
export const QEI_SEMANTICS = 1;

/**
 * `not-applicable` is a declared, explained exemption that counts as satisfied:
 * a witness raises it only where its contract states the condition (for
 * example "the control was captured while its update was still running; the
 * full-scene toggle covers it"). It is never produced by a missing value.
 */
export const DISPOSITIONS = [
	'pass',
	'not-applicable',
	'fail',
	'not-observed',
	'blocked',
	'outstanding',
];
const SATISFIED = new Set(['pass', 'not-applicable']);

export const sha256 = (value) => createHash('sha256').update(value).digest('hex');

/** Stable JSON: object keys sorted, so digests do not depend on insertion order. */
export function stableJson(value) {
	if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
	if (value && typeof value === 'object') {
		return `{${Object.keys(value)
			.sort()
			.filter((key) => value[key] !== undefined)
			.map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
			.join(',')}}`;
	}
	return JSON.stringify(value ?? null);
}

// ---------------------------------------------------------------- gates

/** Thrown by `need()` when an observation a gate consumes is absent. */
export class NotObserved extends Error {
	constructor(reason) {
		super(reason);
		this.name = 'NotObserved';
	}
}

/** Thrown by `notApplicable()` for a declared exemption. */
export class NotApplicable extends Error {
	constructor(reason) {
		super(reason);
		this.name = 'NotApplicable';
	}
}

/** Mark the calling gate `not-applicable` under its declared condition. */
export function notApplicable(reason) {
	throw new NotApplicable(reason);
}

/** Return `value`, or make the calling gate `not-observed` with `reason`. */
export function need(value, reason) {
	if (value === undefined || value === null) throw new NotObserved(reason);
	return value;
}

/**
 * Evaluate one witness into a complete gate record.
 *
 * `witness.evaluate(obs, gate)` calls `gate(id, check)` once per declared gate,
 * unconditionally; `check()` returns `[ok, message]` and may call `need()` or
 * `notApplicable()`. Code outside checks must only derive values with optional
 * chaining, because inventory mode calls `evaluate({}, gate)` and runs no
 * check: the ids it emits are the witness's declared inventory.
 *
 * After a real evaluation the emitted ids are reconciled with the declared
 * inventory: a declared gate that was not emitted, an undeclared emitted gate
 * and a throw from `evaluate` itself are all `fail`, so a gate cannot disappear.
 *
 * `blocked` (a consumed phase failed or did not run) and `outstanding` (a
 * declared downstream capability has not landed) are decided by the runner;
 * the check still runs so its observation is recorded with the disposition.
 */
export function evaluateWitness(witness, obs, { blockedBy = null, pendingCapabilities = [] } = {}) {
	const inventory = obs === null;
	const gates = [];
	const seen = new Set();
	const gate = (id, check) => {
		if (seen.has(id)) throw new Error(`witness ${witness.id} emits gate ${id} twice`);
		seen.add(id);
		let disposition;
		let message = '';
		try {
			if (inventory) throw new NotObserved('inventory');
			const [ok, text] = check();
			disposition = ok ? 'pass' : 'fail';
			message = String(text ?? '');
		} catch (error) {
			if (error instanceof NotObserved) {
				disposition = 'not-observed';
				message = `not observed: ${error.message}`;
			} else if (error instanceof NotApplicable) {
				disposition = 'not-applicable';
				message = `not applicable: ${error.message}`;
			} else {
				disposition = 'fail';
				message = `gate error: ${String(error?.message ?? error).slice(0, 300)}`;
			}
		}
		if (!inventory && blockedBy) {
			message = `blocked by ${blockedBy}${message ? `; observed ${disposition}: ${message}` : ''}`;
			disposition = 'blocked';
		} else if (!inventory && pendingCapabilities.length > 0) {
			message = `outstanding on ${pendingCapabilities.join(', ')}; observed ${disposition}${message ? `: ${message}` : ''}`;
			disposition = 'outstanding';
		}
		gates.push({ id, disposition, message: message.slice(0, 600) });
	};
	let evaluationError = null;
	try {
		witness.evaluate(inventory ? {} : obs, gate);
	} catch (error) {
		if (inventory) throw error;
		evaluationError = String(error?.message ?? error).slice(0, 300);
	}
	if (!inventory) {
		const declared = inventoryOf(witness);
		const declaredSet = new Set(declared);
		for (const id of declared) {
			if (!seen.has(id)) {
				gates.push({
					id,
					disposition: 'fail',
					message: evaluationError
						? `declared gate not evaluated: witness evaluation error: ${evaluationError}`
						: 'declared gate not emitted',
				});
			}
		}
		for (const item of gates) {
			if (!declaredSet.has(item.id)) {
				item.message = `undeclared gate (conditional emission): ${item.message}`.slice(0, 600);
				item.disposition = 'fail';
			}
		}
		const order = new Map(declared.map((id, index) => [id, index]));
		gates.sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));
	}
	const counts = Object.fromEntries(DISPOSITIONS.map((d) => [d, 0]));
	for (const item of gates) counts[item.disposition] += 1;
	return { gates, counts, verdict: verdictOf(counts, gates.length), evaluationError };
}

/** `pass` only when every declared gate is satisfied. */
export function verdictOf(counts, total) {
	if (total === 0) return 'fail';
	if ((counts.pass ?? 0) + (counts['not-applicable'] ?? 0) === total) return 'pass';
	if (counts.fail > 0) return 'fail';
	if (counts.blocked > 0) return 'blocked';
	if (counts['not-observed'] > 0) return 'not-observed';
	return 'outstanding';
}

export const isSatisfied = (disposition) => SATISFIED.has(disposition);

/** Gate ids a witness declares, from inventory mode. */
export function inventoryOf(witness) {
	return evaluateWitness(witness, null).gates.map((item) => item.id);
}

// ---------------------------------------------------------------- planning

/**
 * Phases needed for `witnesses`, in the canonical order of `phases`.
 *
 * A phase is `{ id, requires: [ids], effect: 'action' | 'wait' | 'read' }`.
 * A witness is `{ id, phases: [ids], context: 'independent' | 'canonical' }`.
 * A canonical witness also requires every `action` phase that precedes its last
 * phase in canonical order, so its state history is the full journey.
 */
export function planPhases(phases, witnesses) {
	const byId = new Map(phases.map((phase, index) => [phase.id, { ...phase, index }]));
	const needed = new Set();
	const visit = (id, from) => {
		const phase = byId.get(id);
		if (!phase) throw new Error(`${from} requires unknown phase ${id}`);
		if (needed.has(id)) return;
		needed.add(id);
		for (const dep of phase.requires ?? []) {
			if (byId.get(dep)?.index >= phase.index)
				throw new Error(`phase ${id} requires later phase ${dep}`);
			visit(dep, `phase ${id}`);
		}
	};
	for (const witness of witnesses) {
		for (const id of witness.phases) visit(id, `witness ${witness.id}`);
		if (witness.context === 'canonical') {
			const last = Math.max(...witness.phases.map((id) => byId.get(id).index));
			for (const phase of phases.slice(0, last))
				if (phase.effect === 'action') visit(phase.id, `witness ${witness.id}`);
		}
	}
	return phases.filter((phase) => needed.has(phase.id)).map((phase) => phase.id);
}

/** Action phases executed before (and including) the witness's last phase: its state history. */
export function contextOf(phases, executed, witness) {
	const order = phases.map((phase) => phase.id);
	const last = Math.max(...witness.phases.map((id) => order.indexOf(id)));
	const actions = new Set(
		phases.filter((phase) => phase.effect === 'action').map((phase) => phase.id),
	);
	return executed.filter((id) => actions.has(id) && order.indexOf(id) <= last);
}

// ---------------------------------------------------------------- fingerprints

function git(repo, args, input) {
	return execFileSync('git', ['-C', repo, ...args], {
		encoding: 'utf8',
		input,
		maxBuffer: 256 * 1024 * 1024,
	});
}

/** Git blob id of working-tree content, so clean and dirty files share one id space. */
function blobId(content) {
	return createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex');
}

/**
 * Content identity of a dependency group: every tracked and untracked
 * (non-ignored) file under `roots`, keyed by path, valued by git blob id of the
 * working-tree content. Throws when git cannot answer, so callers fail closed.
 */
export function fingerprintFiles(repo, roots) {
	const files = {};
	const listed = git(repo, ['ls-files', '-s', '-z', '--', ...roots])
		.split('\0')
		.filter(Boolean);
	for (const line of listed) {
		const tab = line.indexOf('\t');
		const [, blob] = line.slice(0, tab).split(' ');
		files[line.slice(tab + 1)] = blob;
	}
	const changed = new Set(
		git(repo, ['diff', '--name-only', '-z', 'HEAD', '--', ...roots])
			.split('\0')
			.filter(Boolean),
	);
	for (const path of git(repo, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...roots])
		.split('\0')
		.filter(Boolean)) {
		changed.add(path);
	}
	for (const path of changed) {
		const absolute = join(repo, path);
		if (existsSync(absolute) && statSync(absolute).isFile())
			files[path] = blobId(readFileSync(absolute));
		else delete files[path];
	}
	if (Object.keys(files).length === 0)
		throw new Error(`dependency group ${roots.join(', ')} is empty`);
	const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
	return {
		digest: sha256(stableJson(sorted)),
		count: Object.keys(sorted).length,
		files: sorted,
		dirty: [...changed].sort(),
	};
}

/** Git identity of the working tree; `tree` is null when tracked files are dirty. */
export function gitIdentity(repo) {
	const status = git(repo, ['status', '--porcelain']).split('\n').filter(Boolean);
	const tracked = status.filter((line) => !line.startsWith('??'));
	return {
		commit: git(repo, ['rev-parse', 'HEAD']).trim(),
		branch: git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(),
		headTree: git(repo, ['rev-parse', 'HEAD^{tree}']).trim(),
		trackedDirty: tracked.length > 0,
		trackedDirtyPaths: tracked.slice(0, 40).map((line) => line.slice(3)),
	};
}

/**
 * Compare a stored witness fingerprint with the current one.
 *
 * Returns `{ compatible, reasons }`. Every component must be present on both
 * sides and equal; a missing component is `unknown` and incompatible.
 */
export function compareFingerprints(stored, current) {
	const reasons = [];
	if (!stored || stored.semantics !== QEI_SEMANTICS) {
		return {
			compatible: false,
			reasons: [`unknown: QEI semantics ${stored?.semantics ?? 'absent'} != ${QEI_SEMANTICS}`],
		};
	}
	for (const key of Object.keys(current.components)) {
		const a = stored.components?.[key];
		const b = current.components[key];
		if (a === undefined) reasons.push(`unknown: ${key} not recorded`);
		else if (a !== b) reasons.push(`changed: ${key}`);
	}
	for (const key of Object.keys(stored.components ?? {})) {
		if (!(key in current.components)) reasons.push(`unknown: ${key} no longer computed`);
	}
	return { compatible: reasons.length === 0, reasons };
}

/** Up to `limit` paths whose content differs between two file maps. */
export function changedFiles(before = {}, after = {}, limit = 12) {
	const out = [];
	for (const path of new Set([...Object.keys(before), ...Object.keys(after)])) {
		if (before[path] !== after[path]) {
			out.push(
				before[path] === undefined ? `+${path}` : after[path] === undefined ? `-${path}` : path,
			);
		}
	}
	out.sort();
	return { total: out.length, paths: out.slice(0, limit) };
}

// ---------------------------------------------------------------- store

/** The evidence store: shared by all worktrees of one repository, never committed. */
export function storeRoot(repo, programme) {
	const base =
		process.env.QEI_STORE ??
		join(resolve(repo, git(repo, ['rev-parse', '--git-common-dir']).trim()), 'qei');
	const root = join(base, programme);
	mkdirSync(join(root, 'runs'), { recursive: true });
	return root;
}

/** Write JSON atomically: a reader never sees a partial manifest. */
export function writeJsonAtomic(path, value) {
	const temp = `${path}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
	writeFileSync(temp, `${JSON.stringify(value, null, 1)}\n`);
	renameSync(temp, path);
}

export function newRunId() {
	return `${new Date()
		.toISOString()
		.replace(/[-:]/g, '')
		.replace(/\.\d+Z$/, 'Z')}-${randomBytes(3).toString('hex')}`;
}

/** Every readable run manifest, oldest first. Unreadable manifests are reported, not trusted. */
export function readRuns(root) {
	const runs = [];
	const unreadable = [];
	for (const id of readdirSync(join(root, 'runs')).sort()) {
		try {
			const manifest = JSON.parse(readFileSync(join(root, 'runs', id, 'manifest.json'), 'utf8'));
			if (manifest.format !== QEI_FORMAT) throw new Error(`format ${manifest.format}`);
			const voided = join(root, 'runs', id, 'void.json');
			if (existsSync(voided)) manifest.voided = JSON.parse(readFileSync(voided, 'utf8'));
			runs.push(manifest);
		} catch (error) {
			unreadable.push({ id, reason: String(error?.message ?? error).slice(0, 200) });
		}
	}
	return { runs, unreadable };
}

/** Load the file map a run recorded for a dependency group. */
export function readRunFiles(root, runId, group) {
	try {
		return JSON.parse(readFileSync(join(root, 'runs', runId, `sources-${group}.json`), 'utf8'));
	} catch {
		return null;
	}
}

/**
 * Mark a run's evidence environmental (excluded from retention and acceptance)
 * with an auditable reason. The run itself is never deleted or rewritten.
 */
export function voidRun(root, runId, reason) {
	const dir = join(root, 'runs', runId);
	if (!existsSync(join(dir, 'manifest.json'))) throw new Error(`no run ${runId}`);
	if (!reason) throw new Error('a void needs a reason');
	writeJsonAtomic(join(dir, 'void.json'), {
		reason,
		at: new Date().toISOString(),
		host: hostname(),
	});
}

/**
 * Retention decision for one witness.
 *
 * Considers completed records of `witness.id` in non-voided runs, newest first.
 * The newest compatible one is retained whatever its verdict, so a failure is
 * never replaced by rerunning unchanged code. `explain` lists why each newer
 * record was rejected.
 */
export function retentionFor(
	runs,
	witness,
	current,
	{ minTier = 'diagnostic', context = null } = {},
) {
	const tierRank = { diagnostic: 0, acceptance: 1 };
	const explain = [];
	const records = [];
	for (const run of runs) {
		if (run.voided) continue;
		for (const record of run.witnesses ?? [])
			if (record.id === witness.id) records.push({ run, record });
	}
	records.reverse();
	for (const { run, record } of records) {
		const { compatible, reasons } = compareFingerprints(record.fingerprint, current);
		if (!compatible) {
			explain.push({ runId: run.runId, verdict: record.verdict, reasons });
			continue;
		}
		if ((tierRank[record.evidenceTier] ?? -1) < tierRank[minTier]) {
			explain.push({
				runId: run.runId,
				verdict: record.verdict,
				reasons: [`tier ${record.evidenceTier} < ${minTier}`],
			});
			continue;
		}
		if (context && stableJson(record.context) !== stableJson(context)) {
			explain.push({
				runId: run.runId,
				verdict: record.verdict,
				reasons: ['context: different action history'],
			});
			continue;
		}
		return { retained: { runId: run.runId, record }, explain };
	}
	return { retained: null, explain };
}

/**
 * All attempts of a witness under one fingerprint. A witness is stable only when
 * every compatible attempt agrees; a pass after a compatible failure is
 * `unstable`, never a pass.
 */
export function attemptsFor(runs, witnessId, fingerprint) {
	const attempts = [];
	for (const run of runs) {
		if (run.voided) continue;
		for (const record of run.witnesses ?? []) {
			if (record.id !== witnessId) continue;
			if (compareFingerprints(record.fingerprint, fingerprint).compatible) {
				attempts.push({ runId: run.runId, verdict: record.verdict });
			}
		}
	}
	return attempts;
}

// ---------------------------------------------------------------- references

/**
 * Obtain an immutable reference artifact keyed by its full provenance.
 *
 * `provenance` must name the physical problem, the reference algorithm and its
 * version, the precision requirement, the sampling identity (seed/streams/count)
 * and the generator's dependency digest. Any change is a different key; there is
 * no in-place update. `generate()` returns JSON-serializable data. The artifact
 * is verified by content digest on every read; a mismatch regenerates.
 */
export async function cachedReference(root, provenance, generate) {
	for (const key of ['problem', 'algorithm', 'precision', 'sampling', 'generator']) {
		if (provenance?.[key] === undefined) throw new Error(`reference provenance lacks ${key}`);
	}
	const key = sha256(stableJson({ semantics: QEI_SEMANTICS, ...provenance }));
	const dir = join(root, 'references', key);
	const artifactPath = join(dir, 'artifact.json');
	const metaPath = join(dir, 'provenance.json');
	if (existsSync(artifactPath) && existsSync(metaPath)) {
		const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
		const text = readFileSync(artifactPath, 'utf8');
		if (meta.digest === sha256(text)) return { key, reused: true, data: JSON.parse(text), meta };
	}
	const started = performance.now();
	const data = await generate();
	const text = JSON.stringify(data);
	const meta = {
		key,
		provenance,
		digest: sha256(text),
		generatedAt: new Date().toISOString(),
		generationMs: Math.round(performance.now() - started),
		host: hostname(),
	};
	mkdirSync(dir, { recursive: true });
	writeFileSync(`${artifactPath}.tmp`, text);
	renameSync(`${artifactPath}.tmp`, artifactPath);
	writeJsonAtomic(metaPath, meta);
	return { key, reused: false, data, meta };
}

/**
 * Obtain an immutable multi-file artifact bundle (JSON and/or binary files)
 * keyed by its full provenance.
 *
 * `provenance` must name `problem`, `algorithm`, `precision`, `sampling` and
 * `generator` (any extra semantic boundary fields such as `support`,
 * `normalization`, `ownership`, `rngNamespace`, `measurementDef` are also
 * included in the key). `fileNames` lists the relative filenames the generator
 * produces into a staging directory. Every file's SHA-256 is verified on every
 * read; any missing or corrupted file triggers clean atomic regeneration.
 */
export async function cachedArtifact(root, provenance, fileNames, generate) {
	for (const key of ['problem', 'algorithm', 'precision', 'sampling', 'generator']) {
		if (provenance?.[key] === undefined) throw new Error(`artifact provenance lacks ${key}`);
	}
	if (!Array.isArray(fileNames) || fileNames.length === 0) {
		throw new Error('cachedArtifact requires a non-empty fileNames list');
	}
	for (const name of fileNames) {
		if (
			typeof name !== 'string' ||
			!name ||
			name.includes('/') ||
			name.includes('\\') ||
			name === '..'
		) {
			throw new Error(
				`cachedArtifact requires single-segment filenames, got ${JSON.stringify(name)}`,
			);
		}
	}
	const key = sha256(
		stableJson({ semantics: QEI_SEMANTICS, files: [...fileNames].sort(), ...provenance }),
	);
	const dir = join(root, 'artifacts', key);
	const metaPath = join(dir, 'provenance.json');
	if (existsSync(metaPath)) {
		try {
			const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
			const allIntact =
				meta.key === key &&
				fileNames.every((name) => {
					const full = join(dir, name);
					return existsSync(full) && meta.files?.[name] === sha256(readFileSync(full));
				});
			if (allIntact) {
				return {
					key,
					dir,
					reused: true,
					files: Object.fromEntries(fileNames.map((name) => [name, join(dir, name)])),
					meta,
				};
			}
		} catch {
			/* fall through to clean regeneration */
		}
	}
	const stage = join(
		root,
		'artifacts',
		`.stage-${key}-${process.pid}-${randomBytes(3).toString('hex')}`,
	);
	mkdirSync(stage, { recursive: true });
	const started = performance.now();
	try {
		await generate(stage);
		const digests = {};
		let totalBytes = 0;
		for (const name of fileNames) {
			const full = join(stage, name);
			if (!existsSync(full)) throw new Error(`cachedArtifact generator did not produce ${name}`);
			const bytes = readFileSync(full);
			digests[name] = sha256(bytes);
			totalBytes += bytes.byteLength;
		}
		const meta = {
			key,
			provenance,
			files: digests,
			totalBytes,
			generatedAt: new Date().toISOString(),
			generationMs: Math.round(performance.now() - started),
			host: hostname(),
		};
		writeJsonAtomic(join(stage, 'provenance.json'), meta);
		mkdirSync(join(root, 'artifacts'), { recursive: true });
		if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
		renameSync(stage, dir);
		return {
			key,
			dir,
			reused: false,
			files: Object.fromEntries(fileNames.map((name) => [name, join(dir, name)])),
			meta,
		};
	} catch (error) {
		rmSync(stage, { recursive: true, force: true });
		throw error;
	}
}

// ---------------------------------------------------------------- host

const HEAVY =
	/\b(vitest|vite-node|tsc|svelte-check|playwright|mounted\.mjs|run-m2\.sh)\b|--type=gpu-process.*(chrome|chromium)/i;

/**
 * Host readiness: load, free memory, power, thermal limit and other heavy
 * processes. `ready` is false with explicit reasons; runners record it with the
 * evidence so environmental interruption can be told from production failure.
 */
export function hostReadiness({ ownPid = process.pid } = {}) {
	const reasons = [];
	const mac = process.platform === 'darwin';
	const cores = cpus().length;
	const [load1] = loadavg();
	if (load1 > cores * 0.5)
		reasons.push(`load-average-${load1.toFixed(1)}-over-${(cores * 0.5).toFixed(1)}`);
	const run = (cmd, args) => {
		try {
			return execFileSync(cmd, args, { encoding: 'utf8', timeout: 5000 });
		} catch {
			return null;
		}
	};
	let available = freemem();
	if (mac) {
		const vm = run('vm_stat', []);
		const page = Number(vm?.match(/page size of (\d+)/)?.[1] ?? 16384);
		const pages = (name) => Number(vm?.match(new RegExp(`${name}:\\s+(\\d+)`))?.[1] ?? 0);
		if (vm)
			available =
				(pages('Pages free') + pages('Pages inactive') + pages('Pages speculative')) * page;
	}
	if (available < totalmem() * 0.25)
		reasons.push(`available-memory-${Math.round(available / 2 ** 20)}-MiB-under-25%`);
	const power = mac ? run('pmset', ['-g', 'batt']) : null;
	if (power && !/AC Power/.test(power)) reasons.push('not-on-ac-power');
	const therm = mac ? run('pmset', ['-g', 'therm']) : null;
	const speed = Number(therm?.match(/CPU_Speed_Limit\s*=\s*(\d+)/)?.[1] ?? 100);
	if (speed < 100) reasons.push(`cpu-speed-limit-${speed}`);
	const lowPower = mac ? run('pmset', ['-g']) : null;
	if (/lowpowermode\s+1/.test(lowPower ?? '')) reasons.push('low-power-mode');
	const heavy = [];
	for (const line of (run('ps', ['-axo', 'pid=,ppid=,pcpu=,args=']) ?? '').split('\n')) {
		const match = line.trim().match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/);
		if (!match) continue;
		const [, pid, ppid, pcpu, args] = match;
		if (Number(pid) === ownPid || Number(ppid) === ownPid) continue;
		if (HEAVY.test(args) && Number(pcpu) >= 20)
			heavy.push({ pid: Number(pid), pcpu: Number(pcpu), args: args.slice(0, 120) });
	}
	if (heavy.length > 0) reasons.push(`heavy-processes-${heavy.length}`);
	return {
		ready: reasons.length === 0,
		reasons,
		at: new Date().toISOString(),
		load1,
		cores,
		availableBytes: available,
		heavy: heavy.slice(0, 8),
	};
}

/**
 * Machine-level coordination directory, strictly separated from `QEI_STORE` and
 * git worktrees so independently isolated evidence stores on the same machine
 * always respect each other's hardware reservations.
 *
 * Set `BISKIQ_COORD_DIR` only for isolated unit/subprocess tests.
 */
export function machineCoordDir() {
	const override = process.env.BISKIQ_COORD_DIR?.trim();
	const dir = override
		? resolve(override)
		: join(
				tmpdir(),
				`biskiq-coord-${typeof process.getuid === 'function' ? process.getuid() : 'host'}`,
			);
	mkdirSync(dir, { recursive: true });
	return dir;
}

function validateHostLockRecord(record) {
	if (!record || typeof record !== 'object' || Array.isArray(record)) {
		return 'heavy-qualification.lock is not a JSON object';
	}
	if (!Number.isInteger(record.pid) || record.pid <= 0) {
		return `heavy-qualification.lock has missing or malformed pid (${JSON.stringify(record.pid)})`;
	}
	if (typeof record.host !== 'string' || !record.host.trim()) {
		return 'heavy-qualification.lock lacks valid host';
	}
	if (typeof record.owner !== 'string' || !record.owner.trim()) {
		return 'heavy-qualification.lock lacks valid owner';
	}
	if (typeof record.at !== 'string' || !Number.isFinite(Date.parse(record.at))) {
		return 'heavy-qualification.lock lacks valid timestamp';
	}
	return null;
}

/**
 * Exclusive lock for heavy qualification on this host (the physical M2).
 * Uses machine-level reservation identity (`machineCoordDir()`), independent of
 * `QEI_STORE`. Returns a release function, or throws with the holder when held
 * by a live process or unreadable/malformed lock file (fail-closed).
 */
export function acquireHostLock(_root, holder) {
	const dir = machineCoordDir();
	const path = join(dir, 'heavy-qualification.lock');
	const body = { ...holder, pid: process.pid, host: hostname(), at: new Date().toISOString() };
	for (let attempt = 0; attempt < 2; attempt += 1) {
		try {
			const fd = openSync(path, 'wx');
			writeSync(fd, JSON.stringify(body));
			closeSync(fd);
			let released = false;
			return () => {
				if (released) return;
				released = true;
				try {
					if (JSON.parse(readFileSync(path, 'utf8')).pid === process.pid) rmSync(path);
				} catch {
					/* already gone */
				}
			};
		} catch (error) {
			if (error.code !== 'EEXIST') throw error;
			let current = null;
			try {
				current = JSON.parse(readFileSync(path, 'utf8'));
			} catch {
				const err = new Error(
					`heavy-qualification lock at ${path} is unreadable; refusing fail-closed`,
				);
				err.code = 'QEI_LOCKED';
				err.holder = null;
				err.unreadable = true;
				throw err;
			}
			const recordErr = validateHostLockRecord(current);
			if (recordErr) {
				const err = new Error(
					`heavy-qualification lock at ${path} is malformed (${recordErr}); refusing fail-closed`,
				);
				err.code = 'QEI_LOCKED';
				err.holder = current;
				err.unreadable = true;
				throw err;
			}
			if (current.host !== hostname() || isAlive(current.pid)) {
				const err = new Error(
					`heavy-qualification lock held by pid ${current.pid} (${current.owner}: ${current.label ?? ''}) since ${current.at}`,
				);
				err.code = 'QEI_LOCKED';
				err.holder = current;
				throw err;
			}
			body.tookOverStale = current;
			rmSync(path, { force: true });
		}
	}
	throw new Error('could not acquire the heavy-qualification lock');
}

export function lockStatus(_root) {
	const path = join(machineCoordDir(), 'heavy-qualification.lock');
	if (!existsSync(path)) return { held: false };
	try {
		const holder = JSON.parse(readFileSync(path, 'utf8'));
		const recordErr = validateHostLockRecord(holder);
		if (recordErr) {
			return { held: true, holder: null, reason: recordErr };
		}
		return { held: holder.host !== hostname() || isAlive(holder.pid), holder };
	} catch {
		return { held: true, holder: null, reason: 'unreadable lock' };
	}
}

function isAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === 'EPERM';
	}
}

// ---------------------------------------------------------------- host identity

/** Stable identity of the qualification host: the environment fingerprint component. */
export function hostIdentity() {
	const read = (cmd, args) => {
		try {
			return execFileSync(cmd, args, { encoding: 'utf8', timeout: 5000 }).trim();
		} catch {
			return null;
		}
	};
	const mac = process.platform === 'darwin';
	return {
		platform: process.platform,
		arch: process.arch,
		model: mac ? read('sysctl', ['-n', 'hw.model']) : null,
		chip: mac ? read('sysctl', ['-n', 'machdep.cpu.brand_string']) : null,
		memoryBytes: totalmem(),
		os: mac ? read('sw_vers', ['-productVersion']) : release(),
		node: process.version,
	};
}

// ---------------------------------------------------------------- runs

/** Phases a witness needs, in canonical order (its prerequisite closure). */
export function witnessClosure(phases, witness) {
	return planPhases(phases, [witness]);
}

/** Action phases of the closure that precede or equal the witness's last phase: its expected context. */
export function expectedContext(phases, witness) {
	return contextOf(phases, witnessClosure(phases, witness), witness);
}

/**
 * Fingerprint of one witness's observations: dependency groups, toolchain,
 * environment and run configuration. Gate code and capability state are not
 * components: retained observations are re-evaluated with the current gates.
 */
export function witnessFingerprint(base) {
	return { semantics: QEI_SEMANTICS, components: { ...base.components } };
}

/** Compute every dependency group digest once; a failure fails closed. */
export function computeBase(repo, spec) {
	const components = {};
	const files = {};
	const unknown = [];
	const dirty = [];
	for (const [name, roots] of Object.entries(spec.groups)) {
		try {
			const group = fingerprintFiles(repo, roots);
			components[`group:${name}`] = group.digest;
			files[name] = group.files;
			dirty.push(...group.dirty);
		} catch (error) {
			unknown.push(`group:${name}: ${String(error?.message ?? error).slice(0, 200)}`);
		}
	}
	components.environment = sha256(stableJson(spec.environment));
	components.config = sha256(stableJson(spec.config));
	return { components, files, unknown, dirty, environment: spec.environment, config: spec.config };
}

export const gzipJson = (value) => gzipSync(Buffer.from(JSON.stringify(value)));
export const gunzipJson = (buffer) => JSON.parse(gunzipSync(buffer).toString('utf8'));

/** Disposition of every gate of a witness that has no record: declared and visible, never absent. */
export function unrunRecord(witness, disposition, reason) {
	return {
		id: witness.id,
		owner: witness.owner,
		verdict: disposition,
		counts: { [disposition]: inventoryOf(witness).length },
		gates: inventoryOf(witness).map((id) => ({ id, disposition, message: reason })),
	};
}

/**
 * Witness ids for a selection: `--witness=a,b` wins over `--lane=name`; the
 * default is the `integrated` lane. Unknown ids or lanes throw.
 */
export function selectWitnesses(programme, lanes, { lane = null, witness = null } = {}) {
	const known = new Set(programme.WITNESSES.map((w) => w.id));
	if (witness) {
		const ids = [
			...new Set(
				witness
					.split(',')
					.map((id) => id.trim())
					.filter(Boolean),
			),
		];
		const unknown = ids.filter((id) => !known.has(id));
		if (unknown.length > 0)
			throw new Error(`unknown witness ${unknown.join(', ')}; known: ${[...known].join(', ')}`);
		return ids;
	}
	const name = lane ?? 'integrated';
	if (!lanes[name])
		throw new Error(`unknown lane ${name}; known: ${Object.keys(lanes).join(', ')}`);
	return [...lanes[name]];
}

/** Capabilities a witness waits on that have not landed. */
export const pendingOf = (witness, capabilities) =>
	(witness.capabilities ?? []).filter((name) => capabilities?.[name]?.landed !== true);

/**
 * One qualification run.
 *
 * - `programme`: `{ PROGRAMME, PHASES, WITNESSES, CAPABILITIES }`.
 * - `selected`: witness ids to run (the plan is their prerequisite closure).
 * - `spec`: `{ groups, environment, config }` for the fingerprint.
 * - `observe()`: returns the JSON-serializable observation object witnesses
 *   evaluate (`{ row, ... }`). It is checkpointed after each phase that
 *   completes a witness, and witnesses are evaluated on the checkpoint, so a
 *   later replay of the checkpoint gives the same result.
 *
 * `phase(id, fn)` runs a planned phase, or records it `blocked` when a
 * prerequisite did not complete or an earlier phase raised. Every planned
 * phase gets a record. `finish(runInfo)` evaluates the remaining witnesses,
 * checks that sources did not change during the run, decides the evidence
 * tier and writes the manifest.
 */
export function createRun({
	repo,
	programme,
	selected,
	spec,
	observe,
	label = '',
	tierRequest = 'acceptance',
	notes = [],
}) {
	const { PROGRAMME, PHASES, WITNESSES } = programme;
	const byId = new Map(WITNESSES.map((w) => [w.id, w]));
	for (const id of selected) if (!byId.has(id)) throw new Error(`unknown witness ${id}`);
	const witnesses = selected.map((id) => byId.get(id));
	const always = WITNESSES.filter((w) => w.lane === 'always' && !selected.includes(w.id));
	const evaluated = [...witnesses, ...always];
	const plan = planPhases(PHASES, evaluated);
	const root = storeRoot(repo, PROGRAMME);
	const runId = newRunId();
	const dir = join(root, 'runs', runId);
	mkdirSync(join(dir, 'checkpoints'), { recursive: true });
	const base = computeBase(repo, spec);
	for (const [name, files] of Object.entries(base.files))
		writeJsonAtomic(join(dir, `sources-${name}.json`), files);
	const startGit = gitIdentity(repo);
	const phaseRecords = new Map();
	const records = [];
	let abortedBy = null;
	const started = performance.now();
	const manifest = {
		format: QEI_FORMAT,
		semantics: QEI_SEMANTICS,
		programme: PROGRAMME,
		runId,
		label,
		status: 'running',
		startedAt: new Date().toISOString(),
		host: hostname(),
		pid: process.pid,
		git: { start: startGit, end: null },
		selected,
		plan,
		fingerprint: {
			components: base.components,
			unknown: base.unknown,
			dirty: base.dirty.slice(0, 40),
		},
		environment: base.environment,
		config: base.config,
		tierRequest,
		evidenceTier: null,
		tierReasons: [],
		notes,
		phases: [],
		witnesses: records,
	};
	const save = () => {
		manifest.phases = plan.map((id) => phaseRecords.get(id) ?? { id, status: 'pending' });
		manifest.elapsedMs = Math.round(performance.now() - started);
		writeJsonAtomic(join(dir, 'manifest.json'), manifest);
	};
	save();

	const closureOf = new Map(evaluated.map((w) => [w.id, witnessClosure(PHASES, w)]));
	const done = new Set();
	const settled = (id) => ['completed', 'failed', 'blocked'].includes(phaseRecords.get(id)?.status);
	const fingerprint = witnessFingerprint(base);

	const evaluateReady = (afterPhase, final = false) => {
		const ready = evaluated.filter(
			(w) =>
				!done.has(w.id) &&
				(final ? true : w.lane !== 'always' && closureOf.get(w.id).every(settled)),
		);
		if (ready.length === 0) return;
		const checkpoint = `checkpoints/${String(phaseRecords.size).padStart(2, '0')}-${afterPhase}.json.gz`;
		const buffer = gzipJson(observe());
		writeFileSync(join(dir, checkpoint), buffer);
		const obs = gunzipJson(buffer);
		for (const w of ready) {
			done.add(w.id);
			const closure = closureOf.get(w.id);
			const blockedPhase =
				closure.find((id) => phaseRecords.get(id)?.status !== 'completed') ?? null;
			const completed = plan.filter((id) => phaseRecords.get(id)?.status === 'completed');
			const actions = new Set(PHASES.filter((p) => p.effect === 'action').map((p) => p.id));
			const context =
				w.phases.length > 0
					? contextOf(PHASES, completed, w)
					: completed.filter((id) => actions.has(id));
			const result = evaluateWitness(w, obs, {
				blockedBy: blockedPhase
					? `${blockedPhase} (${phaseRecords.get(blockedPhase)?.status ?? 'not run'})`
					: null,
				pendingCapabilities: pendingOf(w, programme.CAPABILITIES),
			});
			records.push({
				id: w.id,
				owner: w.owner,
				lane: w.lane,
				phases: w.phases,
				closure,
				context,
				expectedContext: w.lane === 'always' ? context : expectedContext(PHASES, w),
				checkpoint,
				evaluatedAt: new Date().toISOString(),
				fingerprint,
				evidenceTier: null,
				verdict: result.verdict,
				counts: result.counts,
				gates: result.gates,
			});
		}
	};

	return {
		runId,
		dir,
		plan,
		want: (id) => plan.includes(id),
		async phase(id, fn) {
			if (!plan.includes(id)) return undefined;
			const phaseDef = PHASES.find((p) => p.id === id);
			const unmet = (phaseDef.requires ?? []).filter(
				(dep) => phaseRecords.get(dep)?.status !== 'completed',
			);
			const t0 = performance.now();
			const startedAt = new Date().toISOString();
			if (abortedBy || unmet.length > 0) {
				phaseRecords.set(id, {
					id,
					effect: phaseDef.effect,
					status: 'blocked',
					reason: abortedBy
						? `earlier phase ${abortedBy} raised`
						: `prerequisite ${unmet.join(', ')} did not complete`,
					startedAt,
					elapsedMs: 0,
				});
				evaluateReady(id);
				save();
				return undefined;
			}
			let value;
			try {
				value = await fn();
				phaseRecords.set(id, {
					id,
					effect: phaseDef.effect,
					status: 'completed',
					startedAt,
					elapsedMs: Math.round(performance.now() - t0),
				});
			} catch (error) {
				abortedBy = id;
				phaseRecords.set(id, {
					id,
					effect: phaseDef.effect,
					status: 'failed',
					error: String(error?.message ?? error).slice(0, 600),
					startedAt,
					elapsedMs: Math.round(performance.now() - t0),
				});
			}
			evaluateReady(id);
			save();
			return value;
		},
		/** Phase records so far, in plan order (for witnesses that check the run itself). */
		phaseRecords: () =>
			plan.filter((id) => phaseRecords.has(id)).map((id) => ({ ...phaseRecords.get(id) })),
		/** Record an exception outside any phase (for example browser launch). */
		abort(reason) {
			abortedBy ??= reason;
		},
		finish({ tierBlockers = [] } = {}) {
			for (const id of plan) {
				if (!phaseRecords.has(id)) {
					phaseRecords.set(id, {
						id,
						status: 'blocked',
						reason: abortedBy ? `run aborted: ${abortedBy}` : 'not reached',
						elapsedMs: 0,
					});
				}
			}
			manifest.phases = plan.map((id) => phaseRecords.get(id));
			evaluateReady('finish', true);
			const end = computeBase(repo, spec);
			const changed = Object.keys(base.components).filter(
				(key) => base.components[key] !== end.components[key],
			);
			const reasons = [...tierBlockers];
			if (tierRequest !== 'acceptance') reasons.push(`requested ${tierRequest}`);
			if (base.unknown.length > 0)
				reasons.push(`unknown fingerprint components: ${base.unknown.join('; ')}`);
			if (changed.length > 0) reasons.push(`sources changed during the run: ${changed.join(', ')}`);
			if (base.dirty.length > 0) {
				reasons.push(
					`fingerprinted sources differ from HEAD: ${base.dirty.slice(0, 6).join(', ')}${base.dirty.length > 6 ? ', ...' : ''}`,
				);
			}
			if (abortedBy) reasons.push(`run aborted at ${abortedBy}`);
			manifest.evidenceTier = reasons.length === 0 ? 'acceptance' : 'diagnostic';
			manifest.tierReasons = reasons;
			for (const record of records) {
				record.evidenceTier = manifest.evidenceTier;
				if (changed.length > 0 || base.unknown.length > 0)
					record.fingerprint = { semantics: QEI_SEMANTICS, components: {}, invalid: reasons };
			}
			manifest.git.end = gitIdentity(repo);
			manifest.status = abortedBy ? 'aborted' : 'complete';
			manifest.finishedAt = new Date().toISOString();
			save();
			return manifest;
		},
	};
}
