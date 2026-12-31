#!/usr/bin/env node
/**
 * Atomic concurrent-agent hardware coordination for G4 experimentation and
 * qualification (Workstream 7).
 *
 * Reservation identity is strictly **machine-scoped** (`machineCoordDir()`),
 * completely decoupled from `QEI_STORE` and git worktrees so independently
 * isolated evidence stores on the same machine always respect each other's
 * reservations.
 *
 * Uses a POSIX-atomic directory mutex (`mkdirSync`) around a single atomically
 * renamed state file (`coord-state.json`) and synchronized
 * `heavy-qualification.lock` so concurrent processes NEVER experience:
 *   - cross-`QEI_STORE` reservation bypasses on the same machine;
 *   - partial lease file reads;
 *   - CPU core-budget oversubscription;
 *   - GPU/CPU cross-class acquisition races;
 *   - premature release by non-owning processes or premature reclamation when
 *     a coordinator dies while its child workload (or process group) survives;
 *   - fail-open resets on corrupted or unreadable coordinator state.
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
import { hostReadiness, machineCoordDir } from './qei.mjs';

export const WORKLOAD_CLASSES = ['gpu-timing', 'cpu-heavy'];
export { machineCoordDir };

const STATE_FORMAT = 'biskiq-coord/2';
const MUTEX_TIMEOUT_MS = 10_000;
const MUTEX_STALE_MS = 30_000;

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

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

function isPidAliveWithStart(pid, expectedStartTime) {
	if (!isAlive(pid)) return false;
	if (expectedStartTime) {
		const currentStart = pidStartTime(pid);
		if (currentStart && currentStart !== expectedStartTime) return false;
	}
	return true;
}

/**
 * Check whether any live process remains in a detached workload process group.
 * Uses portable `ps -eo pid=,pgid=,lstart=` (identical on macOS and Linux) and
 * guards against recycled PGIDs by requiring at least one member whose start
 * time is on/after the lease acquisition timestamp (with 5 s clock slack).
 */
function isProcessGroupAlive(pgid, leaseAtIso) {
	if (!Number.isInteger(pgid) || pgid <= 0) return false;
	let pgAlive = false;
	try {
		process.kill(-pgid, 0);
		pgAlive = true;
	} catch (error) {
		pgAlive = error.code === 'EPERM';
	}
	if (!pgAlive) return false;
	try {
		const out = execFileSync('ps', ['-eo', 'pid=,pgid=,lstart='], {
			encoding: 'utf8',
			timeout: 2000,
			stdio: ['ignore', 'pipe', 'ignore'],
		}).trim();
		if (!out) return false;
		const leaseEpoch = leaseAtIso ? Date.parse(leaseAtIso) : Number.NaN;
		for (const line of out.split(/\r?\n/)) {
			const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
			if (!match) continue;
			if (Number(match[2]) !== pgid) continue;
			if (!Number.isFinite(leaseEpoch)) return true;
			const started = Date.parse(match[3].trim());
			if (!Number.isFinite(started) || started >= leaseEpoch - 5000) return true;
		}
		return false;
	} catch {
		// Conservative: if signal-0 succeeded and `ps` is unavailable, assume alive
		return true;
	}
}

function isAttachedWorkloadAlive(lease) {
	if (!isPlainObject(lease)) return false;
	if (Number.isInteger(lease.childPid) && lease.childPid > 0) {
		if (isPidAliveWithStart(lease.childPid, lease.childPidStartTime)) return true;
	}
	if (Number.isInteger(lease.childPgid) && lease.childPgid > 0) {
		if (isProcessGroupAlive(lease.childPgid, lease.at)) return true;
	}
	return false;
}

/**
 * Validate an individual lease record before any liveness check or reclamation.
 * Missing or malformed PID, core count, host, owner, timestamp, leaseId, or
 * optional child metadata MUST fail closed rather than being reaped as stale.
 */
function validateLeaseRecord(lease, expectedClass, { allowLegacyHeavy = false } = {}) {
	if (!isPlainObject(lease)) return `${expectedClass} lease is not an object`;
	if (lease.unreadable) return `${expectedClass} lease is marked unreadable`;
	if (!Number.isInteger(lease.pid) || lease.pid <= 0) {
		return `${expectedClass} lease has missing or malformed pid (${JSON.stringify(lease.pid)})`;
	}
	if (typeof lease.host !== 'string' || !lease.host.trim()) {
		return `${expectedClass} lease lacks valid host`;
	}
	if (typeof lease.owner !== 'string' || !lease.owner.trim()) {
		return `${expectedClass} lease lacks valid owner`;
	}
	if (typeof lease.at !== 'string' || !Number.isFinite(Date.parse(lease.at))) {
		return `${expectedClass} lease lacks valid timestamp`;
	}
	if (!allowLegacyHeavy) {
		if (typeof lease.leaseId !== 'string' || !lease.leaseId.trim()) {
			return `${expectedClass} lease lacks valid leaseId`;
		}
		if (lease.workloadClass !== expectedClass) {
			return `${expectedClass} lease has invalid workloadClass (${JSON.stringify(lease.workloadClass)})`;
		}
	}
	if (expectedClass === 'cpu-heavy') {
		if (!Number.isInteger(lease.cores) || lease.cores < 1) {
			return `cpu-heavy lease has missing or malformed cores (${JSON.stringify(lease.cores)})`;
		}
	}
	if (lease.pidStartTime !== undefined && lease.pidStartTime !== null) {
		if (typeof lease.pidStartTime !== 'string' || !lease.pidStartTime.trim()) {
			return `${expectedClass} lease has malformed pidStartTime`;
		}
	}
	if (lease.childPid !== undefined && lease.childPid !== null) {
		if (!Number.isInteger(lease.childPid) || lease.childPid <= 0) {
			return `${expectedClass} lease has malformed childPid (${JSON.stringify(lease.childPid)})`;
		}
	}
	if (lease.childPgid !== undefined && lease.childPgid !== null) {
		if (!Number.isInteger(lease.childPgid) || lease.childPgid <= 0) {
			return `${expectedClass} lease has malformed childPgid (${JSON.stringify(lease.childPgid)})`;
		}
	}
	if (lease.childPidStartTime !== undefined && lease.childPidStartTime !== null) {
		if (typeof lease.childPidStartTime !== 'string' || !lease.childPidStartTime.trim()) {
			return `${expectedClass} lease has malformed childPidStartTime`;
		}
	}
	return null;
}

/**
 * Safe liveness check (caller must validate lease schema first):
 * - unreadable or foreign-host leases are conservatively treated as alive;
 * - local leases stay alive if EITHER the coordinator PID OR its attached
 *   child PID OR any process in its detached child process group is still alive.
 */
function isLeaseAlive(lease) {
	if (!isPlainObject(lease)) return true;
	if (lease.unreadable) return true;
	if (typeof lease.host !== 'string' || !lease.host.trim()) return true;
	if (!Number.isInteger(lease.pid) || lease.pid <= 0) return true;
	if (lease.host !== hostname()) return true;
	if (isPidAliveWithStart(lease.pid, lease.pidStartTime)) return true;
	if (isAttachedWorkloadAlive(lease)) return true;
	return false;
}

function locksDir(_root, coordDir) {
	const dir = coordDir ? resolve(coordDir) : machineCoordDir();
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
function withCoordMutex(root, fn, { coordDir } = {}) {
	const dir = locksDir(root, coordDir);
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

function validateParsedState(parsed) {
	if (!isPlainObject(parsed)) return 'coord-state.json root is not a JSON object';
	if (parsed.format !== STATE_FORMAT) {
		return `unsupported coord-state format ${JSON.stringify(parsed.format)}`;
	}
	if (parsed.gpuTiming !== null) {
		const gpuErr = validateLeaseRecord(parsed.gpuTiming, 'gpu-timing');
		if (gpuErr) return `coord-state.json gpuTiming invalid: ${gpuErr}`;
	}
	if (!Array.isArray(parsed.cpuHeavy)) {
		return 'coord-state.json cpuHeavy must be an array of lease objects';
	}
	for (let i = 0; i < parsed.cpuHeavy.length; i += 1) {
		const cpuErr = validateLeaseRecord(parsed.cpuHeavy[i], 'cpu-heavy');
		if (cpuErr) return `coord-state.json cpuHeavy[${i}] invalid: ${cpuErr}`;
	}
	return null;
}

function readStateLocked(dir) {
	const statePath = join(dir, 'coord-state.json');
	const heavyPath = join(dir, 'heavy-qualification.lock');
	let state = { format: STATE_FORMAT, gpuTiming: null, cpuHeavy: [] };
	let unreadableState = null;

	if (existsSync(statePath)) {
		try {
			const parsed = JSON.parse(readFileSync(statePath, 'utf8'));
			const schemaErr = validateParsedState(parsed);
			if (schemaErr) {
				unreadableState = schemaErr;
			} else {
				state = {
					format: STATE_FORMAT,
					gpuTiming: parsed.gpuTiming,
					cpuHeavy: parsed.cpuHeavy,
				};
			}
		} catch (error) {
			unreadableState = `unreadable coord-state.json: ${String(error?.message ?? error).slice(0, 160)}`;
		}
	}

	// Conservative fail-closed handling: NEVER reset or overwrite corrupted coordinator state.
	if (unreadableState) {
		return {
			state: {
				format: STATE_FORMAT,
				gpuTiming: {
					pid: null,
					host: hostname(),
					owner: 'unreadable-coord-state',
					label: unreadableState,
					unreadable: true,
				},
				cpuHeavy: [],
			},
			reaped: [],
			heavyHolder: null,
			unreadableState,
		};
	}

	const reaped = [];
	let dirty = false;

	// Reap dead CPU leases safely (only when coordinator AND child workload are both gone)
	const liveCpu = [];
	for (const lease of state.cpuHeavy) {
		if (isLeaseAlive(lease)) {
			liveCpu.push(lease);
		} else {
			reaped.push({
				class: 'cpu-heavy',
				pid: lease.pid,
				childPid: lease.childPid ?? null,
				owner: lease.owner,
				leaseId: lease.leaseId,
			});
			dirty = true;
		}
	}
	state.cpuHeavy = liveCpu;

	// Reconcile state.gpuTiming with heavy-qualification.lock
	let heavyHolder = null;
	if (existsSync(heavyPath)) {
		try {
			const parsed = JSON.parse(readFileSync(heavyPath, 'utf8'));
			const heavyErr = validateLeaseRecord(parsed, 'gpu-timing', { allowLegacyHeavy: true });
			if (heavyErr) {
				unreadableState = `malformed heavy-qualification.lock: ${heavyErr}`;
				heavyHolder = {
					pid: null,
					host: hostname(),
					owner: 'unreadable-lock',
					label: unreadableState,
					unreadable: true,
				};
			} else if (isLeaseAlive(parsed)) {
				heavyHolder = parsed;
			} else {
				rmSync(heavyPath, { force: true });
				reaped.push({
					class: 'gpu-timing',
					pid: parsed.pid,
					childPid: parsed.childPid ?? null,
					owner: parsed.owner,
					source: 'legacy-lock',
				});
				dirty = true;
			}
		} catch (error) {
			unreadableState = `unreadable heavy-qualification.lock: ${String(error?.message ?? error).slice(0, 160)}`;
			heavyHolder = {
				pid: null,
				host: hostname(),
				owner: 'unreadable-lock',
				label: unreadableState,
				unreadable: true,
			};
		}
	}

	if (state.gpuTiming && !isLeaseAlive(state.gpuTiming)) {
		reaped.push({
			class: 'gpu-timing',
			pid: state.gpuTiming.pid,
			childPid: state.gpuTiming.childPid ?? null,
			owner: state.gpuTiming.owner,
			leaseId: state.gpuTiming.leaseId,
		});
		state.gpuTiming = null;
		dirty = true;
	}
	if (!state.gpuTiming && heavyHolder) {
		state.gpuTiming = heavyHolder;
	}

	if (dirty && !unreadableState) writeStateLocked(dir, state);
	return { state, reaped, heavyHolder, unreadableState };
}

function writeStateLocked(dir, state) {
	const statePath = join(dir, 'coord-state.json');
	const tmp = `${statePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(state, null, 1)}\n`);
	renameSync(tmp, statePath);
}

function writeHeavyLockLocked(dir, lease) {
	const heavyPath = join(dir, 'heavy-qualification.lock');
	const tmpHeavy = `${heavyPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
	writeFileSync(tmpHeavy, JSON.stringify(lease));
	renameSync(tmpHeavy, heavyPath);
}

/** Combined workstation resource status across GPU-timing and CPU-heavy leases. */
export function coordStatus(root, { totalCores, coordDir } = {}) {
	const cores = resolvedTotalCores(totalCores);
	const { state, reaped, unreadableState } = withCoordMutex(root, (dir) => readStateLocked(dir), {
		coordDir,
	});
	const reservedCores = state.cpuHeavy.reduce((sum, lease) => sum + (Number(lease.cores) || 1), 0);
	const maxCpuCores = Math.max(1, cores - 1);
	const gpuHeld = Boolean(state.gpuTiming);
	const availableCores = unreadableState || gpuHeld ? 0 : Math.max(0, maxCpuCores - reservedCores);
	return {
		host: hostname(),
		coordDir: locksDir(root, coordDir),
		totalCores: cores,
		maxCpuCores,
		reservedCores,
		availableCores,
		gpuTiming: gpuHeld ? { held: true, holder: state.gpuTiming } : { held: false },
		cpuHeavy: state.cpuHeavy,
		reapedStale: reaped,
		unreadableState,
		readiness: hostReadiness(),
	};
}

/**
 * Atomically acquire a machine-scoped coordinated lease for `workloadClass`
 * (`gpu-timing` or `cpu-heavy`).
 *
 * Returns an idempotent `release()` function with:
 * - `release.leaseId`: unique 128-bit reservation id
 * - `release.attachChild(childPid, { childPgid })`: binds a spawned child
 *   workload (and detached process group) to this lease so killing the
 *   coordinator while the child survives never causes premature reclamation.
 *
 * Throws `err.code = 'COORD_CONFLICT'` on resource contention or
 * `err.code = 'COORD_STATE_UNREADABLE'` on corrupted coordinator state.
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
		coordDir,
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

	withCoordMutex(
		root,
		(dir) => {
			const { state, unreadableState } = readStateLocked(dir);
			if (unreadableState || state.gpuTiming?.unreadable) {
				const reason = unreadableState ?? state.gpuTiming?.label ?? 'unreadable coordinator state';
				const err = new Error(
					`refusing ${workloadClass} lease: coordinator state is unreadable/corrupted (${reason})`,
				);
				err.code = 'COORD_STATE_UNREADABLE';
				throw err;
			}

			if (workloadClass === 'gpu-timing') {
				if (state.gpuTiming) {
					const err = new Error(
						`gpu-timing lease held by pid ${state.gpuTiming.pid}${state.gpuTiming.childPid ? ` (child ${state.gpuTiming.childPid})` : ''} (${state.gpuTiming.owner ?? 'unknown'}: ${state.gpuTiming.label ?? ''})`,
					);
					err.code = 'COORD_CONFLICT';
					err.holder = state.gpuTiming;
					throw err;
				}
				if (state.cpuHeavy.length > 0) {
					const summary = state.cpuHeavy
						.map(
							(l) =>
								`pid ${l.pid}${l.childPid ? `/child ${l.childPid}` : ''} (${l.owner}: ${l.cores} cores, ${l.label})`,
						)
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
					childPid: null,
					childPidStartTime: null,
					childPgid: null,
					host: hostname(),
					at: new Date().toISOString(),
				};
				writeHeavyLockLocked(dir, lease);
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
					`cpu-heavy lease refused while exclusive gpu-timing lock is held by pid ${state.gpuTiming.pid}${state.gpuTiming.childPid ? ` (child ${state.gpuTiming.childPid})` : ''} (${state.gpuTiming.owner ?? 'unknown'})`,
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
				childPid: null,
				childPidStartTime: null,
				childPgid: null,
				host: hostname(),
				at: new Date().toISOString(),
			};
			state.cpuHeavy.push(lease);
			writeStateLocked(dir, state);
		},
		{ coordDir },
	);

	let released = false;
	const attachChild = (childPid, { childPgid = childPid } = {}) => {
		if (released || !Number.isInteger(childPid) || childPid <= 0) return;
		const childStart = pidStartTime(childPid);
		withCoordMutex(
			root,
			(dir) => {
				const { state, unreadableState } = readStateLocked(dir);
				if (unreadableState) return;
				if (workloadClass === 'gpu-timing') {
					if (state.gpuTiming?.leaseId === leaseId) {
						state.gpuTiming = {
							...state.gpuTiming,
							childPid,
							childPidStartTime: childStart,
							childPgid,
						};
						writeHeavyLockLocked(dir, state.gpuTiming);
						writeStateLocked(dir, state);
					}
					return;
				}
				const idx = state.cpuHeavy.findIndex((l) => l.leaseId === leaseId);
				if (idx !== -1) {
					state.cpuHeavy[idx] = {
						...state.cpuHeavy[idx],
						childPid,
						childPidStartTime: childStart,
						childPgid,
					};
					writeStateLocked(dir, state);
				}
			},
			{ coordDir },
		);
	};

	const release = () => {
		if (released) return { released: true };
		return withCoordMutex(
			root,
			(dir) => {
				const { state, unreadableState } = readStateLocked(dir);
				if (unreadableState) return { released: false, unreadableState };
				if (workloadClass === 'gpu-timing') {
					const active = state.gpuTiming?.leaseId === leaseId ? state.gpuTiming : null;
					// Refuse to drop the lease while any attached child or process-group descendant survives
					if (active && isAttachedWorkloadAlive(active)) {
						return {
							released: false,
							survivingProcessGroup: active.childPgid ?? active.childPid,
						};
					}
					if (active) {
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
					released = true;
					return { released: true };
				}
				const active = state.cpuHeavy.find((l) => l.leaseId === leaseId);
				if (active && isAttachedWorkloadAlive(active)) {
					return {
						released: false,
						survivingProcessGroup: active.childPgid ?? active.childPid,
					};
				}
				const next = state.cpuHeavy.filter((l) => l.leaseId !== leaseId);
				if (next.length !== state.cpuHeavy.length) {
					state.cpuHeavy = next;
					writeStateLocked(dir, state);
				}
				released = true;
				return { released: true };
			},
			{ coordDir },
		);
	};
	release.leaseId = leaseId;
	release.attachChild = attachChild;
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
		coordDir,
	} = {},
) {
	const status = coordStatus(root, { totalCores, coordDir });
	const blockers = [];
	if (status.unreadableState) {
		blockers.push(`coordinator state unreadable/corrupted: ${status.unreadableState}`);
	} else if (workloadClass === 'gpu-timing') {
		if (status.gpuTiming.held) {
			blockers.push(
				`gpu-timing lock held by pid ${status.gpuTiming.holder?.pid}${status.gpuTiming.holder?.childPid ? ` (child ${status.gpuTiming.holder.childPid})` : ''} (${status.gpuTiming.holder?.owner ?? 'unknown'})`,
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
	if (cmd === 'status') {
		const s = coordStatus(null);
		console.log(
			`Host ${s.host}: ${s.totalCores} cores (cpu-heavy pool ${s.reservedCores}/${s.maxCpuCores} reserved, ${s.availableCores} free)`,
		);
		console.log(`  coord dir  : ${s.coordDir}`);
		if (s.unreadableState) {
			console.log(`  STATE ERR  : ${s.unreadableState} (fail-closed)`);
		}
		console.log(
			`  gpu-timing : ${s.gpuTiming.held ? `HELD by pid ${s.gpuTiming.holder?.pid}${s.gpuTiming.holder?.childPid ? `/child ${s.gpuTiming.holder.childPid}` : ''} (${s.gpuTiming.holder?.owner}: ${s.gpuTiming.holder?.label ?? ''})` : 'free'}`,
		);
		console.log(`  cpu-heavy  : ${s.cpuHeavy.length} active lease(s)`);
		for (const l of s.cpuHeavy) {
			console.log(
				`    pid ${l.pid}${l.childPid ? `/child ${l.childPid}` : ''}  ${l.cores} cores  ${l.owner}  ${l.label}  since ${l.at}`,
			);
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
		const check = preflightResources(null, {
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
			release = acquireLease(null, {
				workloadClass,
				cores,
				owner: typeof flags.owner === 'string' ? flags.owner : (process.env.QEI_OWNER ?? 'cli'),
				label: typeof flags.label === 'string' ? flags.label : cmdArgs.join(' ').slice(0, 120),
			});
		} catch (error) {
			console.error(String(error.message ?? error));
			process.exit(
				error.code === 'COORD_CONFLICT' || error.code === 'COORD_STATE_UNREADABLE' ? 3 : 1,
			);
		}
		// Spawn in its own process group (`detached: true`) and bind its PID + PGID to the lease so
		// killing the coordinator while the child workload survives never causes premature reclamation.
		const child = spawn(cmdArgs[0], cmdArgs.slice(1), { stdio: 'inherit', detached: true });
		if (Number.isInteger(child.pid) && child.pid > 0) {
			release.attachChild(child.pid, { childPgid: child.pid });
		}
		let signaled = null;
		const forward = (sig) => {
			signaled = sig;
			try {
				if (child.pid) process.kill(-child.pid, sig);
				else child.kill(sig);
			} catch {
				try {
					child.kill(sig);
				} catch {
					/* already gone */
				}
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
			const finish = () => {
				const outcome = release();
				if (outcome && outcome.released === false && outcome.survivingProcessGroup) {
					// Immediate child exited while process-group descendants survive: hold the lease until the
					// entire attached process group has exited.
					setTimeout(finish, 40);
					return;
				}
				if (signal || signaled) {
					const s = signal ?? signaled;
					process.exit(s === 'SIGINT' ? 130 : s === 'SIGTERM' ? 143 : 1);
				}
				process.exit(code ?? 0);
			};
			finish();
		});
		return;
	}
	console.error(`unknown command ${cmd}; expected status, preflight, or run`);
	process.exit(2);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	runCli();
}
