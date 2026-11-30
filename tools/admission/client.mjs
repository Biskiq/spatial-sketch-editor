/**
 * Admission client.
 *
 * The socket is owner-only. A client starts the service detached when the
 * socket is absent, then holds one connection open until a grant or refusal; a
 * queued request is answered on that same connection. The granted connection
 * is the lease: closing it — including when its process dies — returns capacity.
 *
 * Startup is atomic across worktrees. A lock directory beside the socket makes
 * exactly one client the starter; the others wait for its socket instead of
 * unlinking it or spawning a second service. A lock whose owner is dead, or
 * older than the startup budget, is recovered.
 */
import { spawn } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defaultSocketPath } from './service.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const LOCK_TTL_MS = 10_000;

function delay(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function tryConnect(socketPath, timeoutMs = 1000) {
	return new Promise((resolve, reject) => {
		const socket = connect(socketPath);
		let settled = false;
		let timer;
		const done = (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (error) {
				socket.destroy();
				reject(error);
			} else resolve(socket);
		};
		socket.once('connect', () => done());
		socket.once('error', done);
		timer = setTimeout(() => done(new Error(`admission: no service at ${socketPath}`)), timeoutMs);
		timer.unref?.();
	});
}

async function canConnect(socketPath) {
	try {
		const socket = await tryConnect(socketPath, 500);
		socket.destroy();
		return true;
	} catch {
		return false;
	}
}

function lockIsStale(lockPath) {
	try {
		const owner = JSON.parse(readFileSync(join(lockPath, 'owner.json'), 'utf8'));
		// A live owner is never evicted, however long its startup takes. Two
		// starters must not run even when the machine is slow; the waiter gives
		// up at its own deadline and the next attempt reuses the lock.
		if (Number.isInteger(owner.pid)) {
			try {
				process.kill(owner.pid, 0);
				return false;
			} catch {
				return true;
			}
		}
		if (!Number.isFinite(owner.at)) return true;
		return Date.now() - owner.at > LOCK_TTL_MS;
	} catch {
		try {
			return Date.now() - statSync(lockPath).mtimeMs > LOCK_TTL_MS;
		} catch {
			return true;
		}
	}
}

function takeLock(lockPath) {
	try {
		mkdirSync(lockPath, { mode: 0o700 });
		writeFileSync(
			join(lockPath, 'owner.json'),
			JSON.stringify({ pid: process.pid, at: Date.now() }),
		);
		return true;
	} catch (error) {
		if (error.code === 'EEXIST') return false;
		throw error;
	}
}

function dropLock(lockPath) {
	rmSync(lockPath, { recursive: true, force: true });
}

export async function ensureService({
	socketPath = process.env.BISKIQ_ADMISSION_SOCKET ?? defaultSocketPath(),
	start = true,
	deadlineMs = 10_000,
} = {}) {
	if (await canConnect(socketPath)) return socketPath;
	if (!start) throw new Error(`admission: no service at ${socketPath}`);
	// First use may name a socket in a directory that does not exist yet. The
	// service creates it before listening, but the startup lock beside the
	// socket needs the parent first.
	mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
	const lockPath = `${socketPath}.lock`;
	const deadline = Date.now() + deadlineMs;
	for (;;) {
		if (await canConnect(socketPath)) return socketPath;
		if (Date.now() > deadline)
			throw new Error(`admission: the service did not start at ${socketPath}`);
		if (takeLock(lockPath)) {
			try {
				if (await canConnect(socketPath)) return socketPath;
				if (existsSync(socketPath)) {
					if (await canConnect(socketPath)) return socketPath;
					unlinkSync(socketPath);
				}
				const child = spawn(process.execPath, [join(HERE, 'service.mjs')], {
					detached: true,
					stdio: 'ignore',
					env: { ...process.env, BISKIQ_ADMISSION_SOCKET: socketPath },
				});
				child.unref();
				while (Date.now() < deadline) {
					await delay(50);
					if (await canConnect(socketPath)) return socketPath;
				}
				throw new Error(`admission: the service did not start at ${socketPath}`);
			} finally {
				dropLock(lockPath);
			}
		}
		if (lockIsStale(lockPath)) {
			dropLock(lockPath);
			continue;
		}
		await delay(50);
	}
}

/** One request/response exchange; the socket closes after the answer. */
export function request(socketPath, payload) {
	return new Promise((resolve, reject) => {
		const socket = connect(socketPath);
		let buffer = '';
		socket.setEncoding('utf8');
		socket.once('error', reject);
		socket.on('data', (chunk) => {
			buffer += chunk;
			const index = buffer.indexOf('\n');
			if (index < 0) return;
			try {
				resolve(JSON.parse(buffer.slice(0, index)));
			} catch (error) {
				reject(error);
			}
			socket.end();
		});
		socket.once('connect', () => socket.write(`${JSON.stringify(payload)}\n`));
	});
}

/** Hold the connection open until the server grants or refuses. */
export function acquire(socketPath, payload) {
	return new Promise((resolve, reject) => {
		const socket = connect(socketPath);
		let buffer = '';
		socket.setEncoding('utf8');
		socket.once('error', reject);
		socket.on('data', (chunk) => {
			buffer += chunk;
			let index = buffer.indexOf('\n');
			while (index >= 0) {
				const line = buffer.slice(0, index);
				buffer = buffer.slice(index + 1);
				index = buffer.indexOf('\n');
				if (line.trim() === '') continue;
				const answer = JSON.parse(line);
				if (answer.op === 'queued') continue;
				if (answer.op === 'granted') {
					// The server keeps this connection as the lease. It must not be
					// ended here: closing it releases the granted capacity.
					resolve({ ...answer, socket });
				} else {
					socket.end();
					if (answer.op === 'refused') reject(new Error(`admission: ${answer.reason}`));
					else reject(new Error(`admission: unexpected ${String(answer.op)}`));
				}
				return;
			}
		});
		socket.once('connect', () =>
			socket.write(`${JSON.stringify({ op: 'acquire', ...payload })}\n`),
		);
	});
}

export async function release(socketPath, id) {
	if (!id) return;
	await request(socketPath, { op: 'release', id });
}

/** Attach the spawned workload so the lease outlives a killed wrapper. */
export async function attach(socketPath, { id, pid, startToken }) {
	return request(socketPath, { op: 'attach', id, pid, startToken });
}
