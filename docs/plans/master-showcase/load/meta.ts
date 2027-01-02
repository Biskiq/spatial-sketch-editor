import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

function git(...args: string[]) {
	return execFileSync('git', args, { encoding: 'utf8' }).trim();
}
export const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
export const head = git('rev-parse', 'HEAD');
const info = {
	head,
	started: new Date().toISOString(),
	node: process.version,
	platform: os.platform(),
	kernel: os.release(),
	cpu: os.cpus()[0].model,
	cores: os.cpus().length,
	memory: os.totalmem(),
	arch: process.arch,
	trees: Object.fromEntries(
		['apps/editor/src', 'packages', 'package-lock.json'].map((p) => [p, git('rev-parse', 'HEAD:' + p)]),
	),
};
export function report(file: string, data: unknown) {
	writeFileSync(
		file,
		JSON.stringify(
			{ ...info, ended: new Date().toISOString(), data },
			(_, n) => (typeof n === 'number' && !Number.isInteger(n) ? Number(n.toFixed(4)) : n),
			2,
		) + '\n',
	);
}
