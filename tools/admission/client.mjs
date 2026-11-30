/**
 * Admission client.
 *
 * The socket is owner-only. A client starts the service detached when the
 * socket is absent, then holds one connection open until a grant or refusal;
 * a queued request is answered on that same connection.
 */
import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defaultSocketPath } from './service.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

function tryConnect(socketPath) {
	return new Promise((resolve, reject) => {
		const socket = connect(socketPath);
		socket.once('connect', () => resolve(socket));
		socket.once('error', reject);
	});
}

export async function ensureService({
	socketPath = process.env.BISKIQ_ADMISSION_SOCKET ?? defaultSocketPath(),
	start = true,
} = {}) {
	try {
		const socket = await tryConnect(socketPath);
		socket.destroy();
		return socketPath;
	} catch {
		if (!start) throw new Error(`admission: no service at ${socketPath}`);
	}
	const child = spawn(process.execPath, [join(HERE, 'service.mjs')], {
		detached: true,
		stdio: 'ignore',
		env: { ...process.env, BISKIQ_ADMISSION_SOCKET: socketPath },
	});
	child.unref();
	const deadline = Date.now() + 5000;
	while (Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 50));
		if (!existsSync(socketPath)) continue;
		try {
			const socket = await tryConnect(socketPath);
			socket.destroy();
			return socketPath;
		} catch {
			// Still starting.
		}
	}
	throw new Error(`admission: the service did not start at ${socketPath}`);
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

/** Hold the connection until the server grants or refuses. */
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
				socket.end();
				if (answer.op === 'granted') resolve(answer);
				else if (answer.op === 'refused') reject(new Error(`admission: ${answer.reason}`));
				else reject(new Error(`admission: unexpected ${String(answer.op)}`));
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
