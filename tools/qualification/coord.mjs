/**
 * Concurrent-agent hardware coordination for G4 experimentation and qualification.
 *
 * Separates two mutually exclusive hardware workload classes on a shared workstation
 * (such as the 16 GB Apple M2 floor tier):
 *   - `gpu-timing`: exclusive WebGPU timing / mounted Stage & Preview / live-timeline.
 *     Refuses acquisition if another `gpu-timing` lease OR any `cpu-heavy` lease is active.
 *     Interoperates with QEI's `heavy-qualification.lock` so `mounted.mjs` and newer
 *     tools see each other automatically.
 *   - `cpu-heavy`: core-budgeted numerical compute (e.g., CP05 C++ references, Vitest
 *     heavy, CPU parity reference generation). Multiple `cpu-heavy` jobs may share the
 *     machine up to `maxCores` (default `max(1, os.cpus().length - 1)`), but refuse to
 *     start while an exclusive `gpu-timing` lease is active.
 *
 * Dead-PID leases are detected and reaped safely with audit metadata preserved.
 *
 * CLI:
 *   node tools/qualification/coord.mjs status
 *   node tools/qualification/coord.mjs preflight [--class=gpu-timing|cpu-heavy] [--cores=N]
 *   node tools/qualification/coord.mjs run --class=cpu-heavy --cores=4 --owner=cp05 --label="job" -- <cmd...>
 */
import { spawn } from 'node:child_process';
import {
	closeSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeSync,
} from 'node:fs';
import { cpus, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireHostLock, hostReadiness, lockStatus, storeRoot } from './qei.mjs';

export const WORKLOAD_CLASSES = ['gpu-timing', 'cpu-heavy'];

function isAlive(pid) {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === 'EPERM';
	}
}

function defaultRoot(repo = process.cwd()) {
	return storeRoot(repo, 'coord');
}

function locksDir(root) {
	const dir = join(root, '..', 'locks');
	mkdirSync(dir, { recursive: true });
	return dir;
}

function cpuSlotsDir(root) {
	const dir = join(locksDir(root), 'cpu-slots');
	mkdirSync(dir, { recursive: true });
	return dir;
}

/** Read all live CPU-heavy leases, reaping dead-PID lease files on this host. */
export function readCpuLeases(root) {
	const dir = cpuSlotsDir(root);
	const active = [];
	const reaped = [];
	for (const file of readdirSync(dir).sort()) {
		if (!file.endsWith('.json')) continue;
		const full = join(dir, file);
		let body = null;
		try {
			body = JSON.parse(readFileSync(full, 'utf8'));
		} catch {
			rmSync(full, { force: true });
			reaped.push({ file, reason: 'unreadable' });
			continue;
		}
		if (body.host === hostname() && !isAlive(body.pid)) {
			rmSync(full, { force: true });
			reaped.push({ file, pid: body.pid, owner: body.owner, label: body.label });
			continue;
		}
		active.push({ file, path: full, ...body });
	}
	return { active, reaped };
}

/** Combined cluster/workstation resource status across GPU-timing and CPU-heavy leases. */
export function coordStatus(root, { totalCores = cpus().length } = {}) {
	const gpu = lockStatus(root);
	const { active: cpuLeases, reaped } = readCpuLeases(root);
	const reservedCores = cpuLeases.reduce((sum, lease) => sum + (Number(lease.cores) || 1), 0);
	const maxCpuCores = Math.max(1, totalCores - 1);
	const availableCores = gpu.held ? 0 : Math.max(0, maxCpuCores - reservedCores);
	return {
		host: hostname(),
		totalCores,
		maxCpuCores,
		reservedCores,
		availableCores,
		gpuTiming: gpu,
		cpuHeavy: cpuLeases,
		reapedStale: reaped,
		readiness: hostReadiness(),
	};
}

/**
 * Acquire a coordinated lease for `workloadClass` (`gpu-timing` or `cpu-heavy`).
 * Returns a release function. Throws with `err.code = 'COORD_CONFLICT'` if
 * incompatible work is active or insufficient CPU core budget remains.
 */
export function acquireLease(
	root,
	{
		workloadClass = 'gpu-timing',
		cores = 1,
		owner = process.env.QEI_OWNER ?? 'unattributed',
		label = '',
		worktree = process.cwd(),
		totalCores = cpus().length,
	} = {},
) {
	if (!WORKLOAD_CLASSES.includes(workloadClass)) {
		throw new Error(
			`unknown workloadClass ${workloadClass}; expected ${WORKLOAD_CLASSES.join(', ')}`,
		);
	}
	if (workloadClass === 'gpu-timing') {
		const { active } = readCpuLeases(root);
		if (active.length > 0) {
			const summary = active
				.map((l) => `pid ${l.pid} (${l.owner}: ${l.cores} cores, ${l.label})`)
				.join('; ');
			const err = new Error(
				`gpu-timing lease refused while cpu-heavy leases are active: ${summary}`,
			);
			err.code = 'COORD_CONFLICT';
			err.blockers = active;
			throw err;
		}
		// Reuse QEI's exclusive heavy-qualification.lock so mounted.mjs and coord interoperate.
		const release = acquireHostLock(root, { owner, label, worktree, workloadClass: 'gpu-timing' });
		// Re-check CPU leases after acquiring exclusive lock to close the race window.
		const { active: after } = readCpuLeases(root);
		if (after.length > 0) {
			release();
			const err = new Error(
				`gpu-timing lease lost race against cpu-heavy lease pid ${after[0].pid}`,
			);
			err.code = 'COORD_CONFLICT';
			err.blockers = after;
			throw err;
		}
		return release;
	}

	// cpu-heavy: core-budgeted pool, mutually exclusive with gpu-timing
	const requested = Math.max(1, Math.floor(Number(cores)));
	const maxCpuCores = Math.max(1, totalCores - 1);
	const gpu = lockStatus(root);
	if (gpu.held) {
		const err = new Error(
			`cpu-heavy lease refused while exclusive gpu-timing lock is held by pid ${gpu.holder?.pid} (${gpu.holder?.owner ?? 'unknown'})`,
		);
		err.code = 'COORD_CONFLICT';
		err.holder = gpu.holder;
		throw err;
	}
	const { active } = readCpuLeases(root);
	const used = active.reduce((sum, l) => sum + (Number(l.cores) || 1), 0);
	if (used + requested > maxCpuCores) {
		const err = new Error(
			`cpu-heavy lease requests ${requested} cores, but ${used}/${maxCpuCores} cores are already reserved (${active.map((l) => `${l.owner}:${l.cores}`).join(', ')})`,
		);
		err.code = 'COORD_CONFLICT';
		err.usedCores = used;
		err.maxCpuCores = maxCpuCores;
		throw err;
	}
	const dir = cpuSlotsDir(root);
	const leaseFile = join(
		dir,
		`${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.json`,
	);
	const body = {
		workloadClass: 'cpu-heavy',
		cores: requested,
		owner,
		label,
		worktree,
		pid: process.pid,
		host: hostname(),
		at: new Date().toISOString(),
	};
	const fd = openSync(leaseFile, 'wx');
	writeSync(fd, JSON.stringify(body));
	closeSync(fd);
	// Re-verify no gpu-timing lock raced in.
	if (lockStatus(root).held) {
		rmSync(leaseFile, { force: true });
		const err = new Error('cpu-heavy lease lost race against gpu-timing lock');
		err.code = 'COORD_CONFLICT';
		throw err;
	}
	let released = false;
	return () => {
		if (released) return;
		released = true;
		rmSync(leaseFile, { force: true });
	};
}

/** Non-destructive preflight check: can this workload class start cleanly right now? */
export function preflightResources(
	root,
	{
		workloadClass = 'gpu-timing',
		cores = 1,
		requireQuietHost = workloadClass === 'gpu-timing',
		totalCores = cpus().length,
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
		const release = acquireLease(root, {
			workloadClass,
			cores,
			owner: typeof flags.owner === 'string' ? flags.owner : (process.env.QEI_OWNER ?? 'cli'),
			label: typeof flags.label === 'string' ? flags.label : cmdArgs.join(' ').slice(0, 120),
		});
		const child = spawn(cmdArgs[0], cmdArgs.slice(1), { stdio: 'inherit' });
		const cleanup = () => release();
		process.on('exit', cleanup);
		process.on('SIGINT', () => {
			child.kill('SIGINT');
			cleanup();
			process.exit(130);
		});
		process.on('SIGTERM', () => {
			child.kill('SIGTERM');
			cleanup();
			process.exit(143);
		});
		child.on('exit', (code, signal) => {
			cleanup();
			process.exit(signal ? 1 : (code ?? 0));
		});
		return;
	}
	console.error(`unknown command ${cmd}; expected status, preflight, or run`);
	process.exit(2);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	runCli();
}
