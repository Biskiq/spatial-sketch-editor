// Allocate the proposed numeric payloads, including overlap, in Node. No OS/GC claims.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { trials } = JSON.parse(readFileSync(new URL('./spatial.json', import.meta.url)));
const focus = trials.filter((t) => t.controls.field).sort((a, b) => b.leaves - a.leaves)[0];
function run(L, F, S, R, D, K) {
	const domain = 1,
		A = L,
		H = L,
		P = 64,
		V = 0,
		T = 8,
		Q = 32768;
	const B = Math.min(S, K) + (S > K ? 1 : 0);
	const moment = 8 * (D + (D * (D + 1)) / 2);
	const allocations = new Map(),
		timeline = [];
	let peak = 0;
	function stage(name, blocks, release = []) {
		for (const key of release) assert(allocations.delete(key));
		for (const [key, size] of Object.entries(blocks)) {
			assert(!allocations.has(key));
			const array = new Uint8Array(size);
			for (let i = 0; i < size; i += 4096) array[i] = 1;
			allocations.set(key, array);
		}
		const bytes = Object.fromEntries([...allocations].map(([k, a]) => [k, a.byteLength]));
		const live = Object.values(bytes).reduce((a, b) => a + b, 0);
		peak = Math.max(peak, live);
		timeline.push({ name, live, bytes });
	}
	const mesh = 96 * L + 32 * H + 40 * F + 16 * V + 16 * A + 4 * (L + 1);
	const result = 8 * L * D * (2 * B + 1) + 8 * S * R * D * (P + 1);
	stage('resident', { oldMesh: mesh, oldResult: result });
	stage('one pilot scale', {
		pilotBins: 112 * Q,
		sort: 2 * 32 * 2 * Q,
		guide: 3120 * T * S,
		guideScratch: 3120 * T,
	});
	stage('topology', { mesh, build: 2 * 32 * 4 * L + 16 * L }, [
		'pilotBins',
		'sort',
		'guideScratch',
	]);
	stage('measure', { raw: moment * R * S * (L + domain), range: 2 * 256 * 32 }, ['build']);
	stage('reconstruct', { result, pcg: 11 * 8 * L, graph: 16 * (L + F), radius: 8 * L }, ['range']);
	stage('swap', {}, ['pcg', 'graph', 'radius']);
	stage('settled', {}, ['oldMesh', 'oldResult', 'raw', 'guide']);
	return { L, F, H, A, V, S, R, D, K, P, Q, T, peak, timeline };
}
const rows = [
	run(1024, 1984, 1, 8, 3, 4),
	run(focus.leaves, focus.edges, 1, 8, 3, 4),
	run(focus.leaves, focus.edges, 4, 8, 3, 4),
	run(focus.leaves, focus.edges, 4, 16, 3, 4),
	run(focus.leaves, focus.edges, 4, 8, 6, 4),
	run(2 * focus.leaves, 2 * focus.edges, 4, 8, 3, 4),
];
assert.equal(rows[3].timeline[3].bytes.raw, 2 * rows[2].timeline[3].bytes.raw);
console.log(JSON.stringify(rows, null, 2));
