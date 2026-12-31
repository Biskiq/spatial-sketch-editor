#!/usr/bin/env node
/**
 * Atomic concurrent-agent hardware coordination for G4 experimentation and
 * qualification (Workstream 7).
 *
 * Uses a POSIX-atomic directory mutex (`mkdirSync`) around a single atomically
 * renamed state file (`locks/coord-state.json`) and synchronized
 * `heavy-qualification.lock` so concurrent processes NEVER experience:
 *   - partial lease file reads;
 *   - CPU core-budget oversubscription;
 *   - GPU/CPU cross-class acquisition races;
 *   - premature release by non-owning processes or while a wrapped child runs;
 *   - unsafe stale reclamation of live processes or recycled PIDs (`pidStartTime`).
 *
 * Workload classes:
 *   - `gpu-timing`: exclusive WebGPU timing / mounted Stage & Preview / parity.
 *     Mutually exclusive with other `gpu-timing` and ALL `cpu-heavy` leases.
 *   - `cpu-heavy`: core-budgeted numerical compute up to `max(1, totalCores - 1)`.
 *     Mutually exclusive with `gpu-timing`.
 *
 * CLI:
 *   node tools/qualification/coord.mjs status
 *   node tools/qualification/coord.mjs preflight [--class=gpu-timing|cpu-heavy] [--cores=N]
 *   node tools/qualification/coord.mjs run --class=cpu-heavy --cores=4 --owner=cp05 --label="job" -- <cmd...>
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { cpus, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostReadiness, storeRoot } from './qei.mjs';

export const WORKLOAD_CLASSES = ['gpu-timing', 'cpu-heavy'];

const MUTEX_TIMEOUT_MS = 10_000;
const MUTEX_STALE_MS = 30_000;

function sleepSync(ms) {
	const buf = new SharedArrayBuffer(4);
	Atomics.wait(new Int32Array(buf), 0, 0, Math.max(1, ms));
}

function isAlive(pid) {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === 'EPERM';
	}
}

/** Process start timestamp string for PID-reuse detection on macOS/Linux. */
function pidStartTime(pid) {
	if (!Number.isInteger(pid) || pid <= 0) return null;
	try {
		const out = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
			encoding: 'utf8',
			timeout: 2000,
			stdio: ['ignore', 'pipe', 'ignore'],
		}).trim();
		return out || null;
	} catch {
		return null;
	}
}

/** Safe liveness check: foreign hosts are assumed alive; local host checks PID + start time. */
function isLeaseAlive(lease) {
	if (!lease || typeof lease !== 'object') return false;
	if (lease.host !== hostname()) return true;
	if (!isAlive(lease.pid)) return false;
	if (lease.pidStartTime) {
		const currentStart = pidStartTime(lease.pid);
		if (currentStart && currentStart !== lease.pidStartTime) return false;
	}
	return true;
}

function defaultRoot(repo = process.cwd()) {
	return storeRoot(repo, 'coord');
}

function locksDir(root) {
	const dir = join(root, '..', 'locks');
	mkdirSync(dir, { recursive: true });
	return dir;
}

function resolvedTotalCores(override) {
	if (override !== undefined) return Math.max(1, Math.floor(Number(override)));
	if (process.env.COORD_TOTAL_CORES) {
		const envVal = Math.floor(Number(process.env.COORD_TOTAL_CORES));
		if (Number.isFinite(envVal) && envVal >= 1) return envVal;
	}
	return cpus().length;
}

/** Execute `fn` inside a POSIX-atomic cross-process directory mutex. */
function withCoordMutex(root, fn) {
	const dir = locksDir(root);
	const mutexDir = join(dir, '.coord.mutex');
	const ownerFile = join(mutexDir, 'owner.json');
	const token = `${process.pid}-${randomBytes(6).toString('hex')}`;
	const deadline = Date.now() + MUTEX_TIMEOUT_MS;

	let acquired = false;
	while (!acquired) {
		try {
			mkdirSync(mutexDir);
			writeFileSync(
				ownerFile,
				JSON.stringify({
					token,
					pid: process.pid,
					host: hostname(),
					pidStartTime: pidStartTime(process.pid),
					at: Date.now(),
				}),
			);
			acquired = true;
		} catch (error) {
			if (error.code !== 'EEXIST') throw error;
			// Safe stale-mutex check: only reclaim if holder is confirmed dead OR mutex is older than MUTEX_STALE_MS
			try {
				const st = statSync(mutexDir);
				let stale = false;
				if (existsSync(ownerFile)) {
					try {
						const owner = JSON.parse(readFileSync(ownerFile, 'utf8'));
						if (!isLeaseAlive(owner)) stale = true;
					} catch {
						if (Date.now() - st.mtimeMs > MUTEX_STALE_MS) stale = true;
					}
				} else if (Date.now() - st.mtimeMs > MUTEX_STALE_MS) {
					stale = true;
				}
				if (stale) {
					rmSync(mutexDir, { recursive: true, force: true });
					continue;
				}
			} catch {
				/* mutex disappeared concurrently — retry */
				continue;
			}
			if (Date.now() > deadline) {
				const err = new Error(`timed out acquiring coordinator mutex at ${mutexDir}`);
				err.code = 'COORD_MUTEX_TIMEOUT';
				throw err;
			}
			sleepSync(5 + Math.floor(Math.random() * 15));
		}
	}

	try {
		return fn(dir);
	} finally {
		try {
			const owner = existsSync(ownerFile) ? JSON.parse(readFileSync(ownerFile, 'utf8')) : null;
			if (!owner || owner.token === token) {
				rmSync(mutexDir, { recursive: true, force: true });
			}
		} catch {
			/* ignore */
		}
	}
}

function readStateLocked(dir) {
	const statePath = join(dir, 'coord-state.json');
	const heavyPath = join(dir, 'heavy-qualification.lock');
	let state = { format: 'biskiq-coord/2', gpuTiming: null, cpuHeavy: [] };
	if (existsSync(statePath)) {
		try {
			const parsed = JSON.parse(readFileSync(statePath, 'utf8'));
			if (parsed && typeof parsed === 'object') {
				state = {
					format: 'biskiq-coord/2',
					gpuTiming: parsed.gpuTiming ?? null,
					cpuHeavy: Array.isArray(parsed.cpuHeavy) ? parsed.cpuHeavy : [],
				};
			}
		} catch {
			state = { format: 'biskiq-coord/2', gpuTiming: null, cpuHeavy: [] };
		}
	}

	const reaped = [];
	let dirty = false;

	// Reap dead CPU leases safely
	const liveCpu = [];
	for (const lease of state.cpuHeavy) {
		if (isLeaseAlive(lease)) {
			liveCpu.push(lease);
		} else {
			reaped.push({
				class: 'cpu-heavy',
				pid: lease.pid,
				owner: lease.owner,
				leaseId: lease.leaseId,
			});
			dirty = true;
		}
	}
	state.cpuHeavy = liveCpu;

	// Reconcile state.gpuTiming with legacy heavy-qualification.lock
	let heavyHolder = null;
	if (existsSync(heavyPath)) {
		try {
			const parsed = JSON.parse(readFileSync(heavyPath, 'utf8'));
			if (isLeaseAlive(parsed)) {
				heavyHolder = parsed;
			} else {
				rmSync(heavyPath, { force: true });
				reaped.push({
					class: 'gpu-timing',
					pid: parsed?.pid,
					owner: parsed?.owner,
					source: 'legacy-lock',
				});
				dirty = true;
			}
		} catch {
			// Unreadable heavy lock: treat as held (fail-closed) unless empty/stale? Fail-closed!
			heavyHolder = { pid: null, host: hostname(), owner: 'unreadable-lock', unreadable: true };
		}
	}

	if (state.gpuTiming && !isLeaseAlive(state.gpuTiming)) {
		reaped.push({
			class: 'gpu-timing',
			pid: state.gpuTiming.pid,
			owner: state.gpuTiming.owner,
			leaseId: state.gpuTiming.leaseId,
		});
		state.gpuTiming = null;
		dirty = true;
	}
	if (!state.gpuTiming && heavyHolder) {
		state.gpuTiming = heavyHolder;
	}
	if (state.gpuTiming && !heavyHolder && state.gpuTiming.leaseId) {
		// External caller deleted heavy lock while state still had it -> keep state.gpuTiming authoritative
	}

	if (dirty) writeStateLocked(dir, state);
	return { state, reaped, heavyHolder };
}

function writeStateLocked(dir, state) {
	const statePath = join(dir, 'coord-state.json');
	const tmp = `${statePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(state, null, 1)}\n`);
	renameSync(tmp, statePath);
}

/** Combined workstation resource status across GPU-timing and CPU-heavy leases. */
export function coordStatus(root, { totalCores } = {}) {
	const cores = resolvedTotalCores(totalCores);
	const { state, reaped } = withCoordMutex(root, (dir) => readStateLocked(dir));
	const reservedCores = state.cpuHeavy.reduce((sum, lease) => sum + (Number(lease.cores) || 1), 0);
	const maxCpuCores = Math.max(1, cores - 1);
	const gpuHeld = Boolean(state.gpuTiming);
	const availableCores = gpuHeld ? 0 : Math.max(0, maxCpuCores - reservedCores);
	return {
		host: hostname(),
		totalCores: cores,
		maxCpuCores,
		reservedCores,
		availableCores,
		gpuTiming: gpuHeld ? { held: true, holder: state.gpuTiming } : { held: false },
		cpuHeavy: state.cpuHeavy,
		reapedStale: reaped,
		readiness: hostReadiness(),
	};
}

/**
 * Atomically acquire a coordinated lease for `workloadClass` (`gpu-timing` or `cpu-heavy`).
 * Returns an idempotent `release()` function that only releases this exact `leaseId`.
 * Throws with `err.code = 'COORD_CONFLICT'` on any conflict or core oversubscription.
 */
export function acquireLease(
	root,
	{
		workloadClass = 'gpu-timing',
		cores = 1,
		owner = process.env.QEI_OWNER ?? 'unattributed',
		label = '',
		worktree = process.cwd(),
		totalCores,
	} = {},
) {
	if (!WORKLOAD_CLASSES.includes(workloadClass)) {
		throw new Error(
			`unknown workloadClass ${workloadClass}; expected ${WORKLOAD_CLASSES.join(', ')}`,
		);
	}
	const machineCores = resolvedTotalCores(totalCores);
	const maxCpuCores = Math.max(1, machineCores - 1);
	const leaseId = randomBytes(16).toString('hex');
	const startStr = pidStartTime(process.pid);

	withCoordMutex(root, (dir) => {
		const { state } = readStateLocked(dir);
		const heavyPath = join(dir, 'heavy-qualification.lock');

		if (workloadClass === 'gpu-timing') {
			if (state.gpuTiming) {
				const err = new Error(
					`gpu-timing lease held by pid ${state.gpuTiming.pid} (${state.gpuTiming.owner ?? 'unknown'}: ${state.gpuTiming.label ?? ''})`,
				);
				err.code = 'COORD_CONFLICT';
				err.holder = state.gpuTiming;
				throw err;
			}
			if (state.cpuHeavy.length > 0) {
				const summary = state.cpuHeavy
					.map((l) => `pid ${l.pid} (${l.owner}: ${l.cores} cores, ${l.label})`)
					.join('; ');
				const err = new Error(
					`gpu-timing lease refused while cpu-heavy leases are active: ${summary}`,
				);
				err.code = 'COORD_CONFLICT';
				err.blockers = state.cpuHeavy;
				throw err;
			}
			const lease = {
				leaseId,
				workloadClass: 'gpu-timing',
				owner,
				label,
				worktree,
				pid: process.pid,
				pidStartTime: startStr,
				host: hostname(),
				at: new Date().toISOString(),
			};
			// Publish heavy-qualification.lock atomically via tmp + rename so QEI readers never see partial JSON
			const tmpHeavy = `${heavyPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
			writeFileSync(tmpHeavy, JSON.stringify(lease));
			renameSync(tmpHeavy, heavyPath);
			state.gpuTiming = lease;
			writeStateLocked(dir, state);
			return;
		}

		// cpu-heavy
		const requested = Math.floor(Number(cores));
		if (!Number.isInteger(requested) || requested < 1) {
			throw new Error(`cpu-heavy requires positive integer cores, got ${cores}`);
		}
		if (state.gpuTiming) {
			const err = new Error(
				`cpu-heavy lease refused while exclusive gpu-timing lock is held by pid ${state.gpuTiming.pid} (${state.gpuTiming.owner ?? 'unknown'})`,
			);
			err.code = 'COORD_CONFLICT';
			err.holder = state.gpuTiming;
			throw err;
		}
		const used = state.cpuHeavy.reduce((sum, l) => sum + (Number(l.cores) || 1), 0);
		if (used + requested > maxCpuCores) {
			const err = new Error(
				`cpu-heavy lease requests ${requested} cores, but ${used}/${maxCpuCores} cores are already reserved (${state.cpuHeavy.map((l) => `${l.owner}:${l.cores}`).join(', ')})`,
			);
			err.code = 'COORD_CONFLICT';
			err.usedCores = used;
			err.maxCpuCores = maxCpuCores;
			throw err;
		}
		const lease = {
			leaseId,
			workloadClass: 'cpu-heavy',
			cores: requested,
			owner,
			label,
			worktree,
			pid: process.pid,
			pidStartTime: startStr,
			host: hostname(),
			at: new Date().toISOString(),
		};
		state.cpuHeavy.push(lease);
		writeStateLocked(dir, state);
	});

	let released = false;
	const release = () => {
		if (released) return;
		released = true;
		withCoordMutex(root, (dir) => {
			const { state } = readStateLocked(dir);
			if (workloadClass === 'gpu-timing') {
				if (state.gpuTiming?.leaseId === leaseId) {
					state.gpuTiming = null;
					writeStateLocked(dir, state);
				}
				const heavyPath = join(dir, 'heavy-qualification.lock');
				if (existsSync(heavyPath)) {
					try {
						const cur = JSON.parse(readFileSync(heavyPath, 'utf8'));
						if (cur.leaseId === leaseId && cur.pid === process.pid) {
							rmSync(heavyPath, { force: true });
						}
					} catch {
						/* leave unreadable external lock intact */
					}
				}
				return;
			}
			const next = state.cpuHeavy.filter((l) => l.leaseId !== leaseId);
			if (next.length !== state.cpuHeavy.length) {
				state.cpuHeavy = next;
				writeStateLocked(dir, state);
			}
		});
	};
	release.leaseId = leaseId;
	return release;
}

/** Non-destructive preflight check: can this workload class start cleanly right now? */
export function preflightResources(
	root,
	{
		workloadClass = 'gpu-timing',
		cores = 1,
		requireQuietHost = workloadClass === 'gpu-timing',
		totalCores,
	} = {},
) {
	const status = coordStatus(root, { totalCores });
	const blockers = [];
	if (workloadClass === 'gpu-timing') {
		if (status.gpuTiming.held) {
			blockers.push(
				`gpu-timing lock held by pid ${status.gpuTiming.holder?.pid} (${status.gpuTiming.holder?.owner ?? 'unknown'})`,
			);
		}
		if (status.cpuHeavy.length > 0) {
			blockers.push(
				`${status.cpuHeavy.length} active cpu-heavy lease(s) reserving ${status.reservedCores} cores`,
			);
		}
		if (requireQuietHost && !status.readiness.ready) {
			blockers.push(`host not ready: ${status.readiness.reasons.join(', ')}`);
		}
	} else if (workloadClass === 'cpu-heavy') {
		if (status.gpuTiming.held) {
			blockers.push(`exclusive gpu-timing lock held by pid ${status.gpuTiming.holder?.pid}`);
		}
		if (cores > status.availableCores) {
			blockers.push(
				`requested ${cores} cores exceeds available core budget (${status.availableCores}/${status.maxCpuCores})`,
			);
		}
	} else {
		blockers.push(`unknown workloadClass ${workloadClass}`);
	}
	return { ok: blockers.length === 0, workloadClass, blockers, status };
}

// ---------------------------------------------------------------- CLI

function runCli() {
	const argv = process.argv.slice(2);
	const sep = argv.indexOf('--');
	const ownArgs = sep === -1 ? argv : argv.slice(0, sep);
	const cmdArgs = sep === -1 ? [] : argv.slice(sep + 1);
	const cmd = ownArgs[0] ?? 'status';
	const flags = Object.fromEntries(
		ownArgs
			.slice(1)
			.filter((a) => a.startsWith('--'))
			.map((a) => {
				const [k, ...v] = a.slice(2).split('=');
				return [k, v.length ? v.join('=') : true];
			}),
	);
	const root = defaultRoot(process.cwd());
	if (cmd === 'status') {
		const s = coordStatus(root);
		console.log(
			`Host ${s.host}: ${s.totalCores} cores (cpu-heavy pool ${s.reservedCores}/${s.maxCpuCores} reserved, ${s.availableCores} free)`,
		);
		console.log(
			`  gpu-timing : ${s.gpuTiming.held ? `HELD by pid ${s.gpuTiming.holder?.pid} (${s.gpuTiming.holder?.owner}: ${s.gpuTiming.holder?.label ?? ''})` : 'free'}`,
		);
		console.log(`  cpu-heavy  : ${s.cpuHeavy.length} active lease(s)`);
		for (const l of s.cpuHeavy) {
			console.log(`    pid ${l.pid}  ${l.cores} cores  ${l.owner}  ${l.label}  since ${l.at}`);
		}
		console.log(
			`  readiness  : ${s.readiness.ready ? 'ready' : `not ready (${s.readiness.reasons.join(', ')})`}`,
		);
		if (flags.json) console.log(JSON.stringify(s, null, 2));
		return;
	}
	if (cmd === 'preflight') {
		const workloadClass = typeof flags.class === 'string' ? flags.class : 'gpu-timing';
		const cores = Number(flags.cores ?? 1);
		const check = preflightResources(root, {
			workloadClass,
			cores,
			requireQuietHost: !flags['allow-contended'] && workloadClass === 'gpu-timing',
		});
		if (flags.json) {
			console.log(JSON.stringify(check, null, 2));
		} else {
			console.log(`preflight ${workloadClass}: ${check.ok ? 'READY' : 'BLOCKED'}`);
			for (const b of check.blockers) console.log(`  - ${b}`);
		}
		process.exitCode = check.ok ? 0 : 3;
		return;
	}
	if (cmd === 'run') {
		if (cmdArgs.length === 0) {
			console.error(
				'usage: coord.mjs run --class=cpu-heavy|gpu-timing [--cores=N] [--owner=X] [--label=Y] -- <cmd...>',
			);
			process.exit(2);
		}
		const workloadClass = typeof flags.class === 'string' ? flags.class : 'cpu-heavy';
		const cores = Number(flags.cores ?? 1);
		let release;
		try {
			release = acquireLease(root, {
				workloadClass,
				cores,
				owner: typeof flags.owner === 'string' ? flags.owner : (process.env.QEI_OWNER ?? 'cli'),
				label: typeof flags.label === 'string' ? flags.label : cmdArgs.join(' ').slice(0, 120),
			});
		} catch (error) {
			console.error(String(error.message ?? error));
			process.exit(error.code === 'COORD_CONFLICT' ? 3 : 1);
		}
		const child = spawn(cmdArgs[0], cmdArgs.slice(1), { stdio: 'inherit' });
		// Forward signals to child, and release the lease ONLY once the child actually exits
		// so the reservation is never released prematurely while the workload is still running.
		let signaled = null;
		const forward = (sig) => {
			signaled = sig;
			try {
				child.kill(sig);
			} catch {
				/* already gone */
			}
		};
		process.on('SIGINT', () => forward('SIGINT'));
		process.on('SIGTERM', () => forward('SIGTERM'));
		child.on('error', (err) => {
			release();
			console.error(String(err.message ?? err));
			process.exit(1);
		});
		child.on('exit', (code, signal) => {
			release();
			if (signal || signaled) {
				const s = signal ?? signaled;
				process.exit(s === 'SIGINT' ? 130 : s === 'SIGTERM' ? 143 : 1);
			}
			process.exit(code ?? 0);
		});
		return;
	}
	console.error(`unknown command ${cmd}; expected status, preflight, or run`);
	process.exit(2);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	runCli();
}
