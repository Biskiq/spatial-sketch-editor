/**
 * Fingerprint of the JavaScript runtime's transcendental math.
 *
 * `Math.sin`, `Math.atan2`, `Math.exp` and the rest are not correctly rounded, and
 * their last bit differs between V8 releases and platforms (Node 22 on Linux x64
 * and Node 26 on macOS arm64 disagree on every one of them). Planner outputs that
 * sample arcs or measure angles carry those bits, so an exact digest is only
 * comparable with one produced under the same math. The key hashes the raw IEEE
 * bytes of each function over a fixed input grid built from exact arithmetic.
 *
 * Imports only `node:crypto`, so the identical code runs standalone under
 * `node --experimental-strip-types` when a frozen tree is regenerated elsewhere.
 */
import { createHash } from 'node:crypto';

const UNARY = [
	'sin',
	'cos',
	'tan',
	'asin',
	'acos',
	'atan',
	'sinh',
	'cosh',
	'tanh',
	'exp',
	'expm1',
	'log',
	'log1p',
	'log2',
	'log10',
	'cbrt',
] as const;
const BINARY = ['atan2', 'pow', 'hypot'] as const;

export type MathRuntime = { key: string; description: string };

export function mathRuntimeFingerprint(): MathRuntime {
	const hash = createHash('sha256');
	const samples = 4096;
	const grid = Float64Array.from({ length: samples }, (_, index) => (index - samples / 2) / 97.25);
	for (const name of UNARY) {
		const unit = name === 'asin' || name === 'acos';
		const positive = name.startsWith('log') && name !== 'log1p';
		const values = grid.map((x) => Math[name](unit ? x / 21.1 : positive ? Math.abs(x) + 1 / 64 : x));
		hash.update(name).update(new Uint8Array(values.buffer));
	}
	for (const name of BINARY) {
		const values = grid.map((x, index) => Math[name](Math.abs(x) + 1 / 8, grid[samples - 1 - index]));
		hash.update(name).update(new Uint8Array(values.buffer));
	}
	return {
		key: hash.digest('hex').slice(0, 16),
		description: `node ${process.version} ${process.platform} ${process.arch}`,
	};
}

if (process.argv[1]?.endsWith('math-runtime.ts')) {
	console.log(JSON.stringify(mathRuntimeFingerprint()));
}
