// One process per arm. The end-to-end clock starts with packed transferable input.
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const clock = () => performance.now(),
	cells = 44382;
if (!isMainThread) {
	const { folder, lang, op, size, out } = workerData;
	const t = clock();
	let run,
		src,
		dst,
		linear = 0;
	if (lang === 'ts') {
		run = (await import(pathToFileURL(folder + '/packed.mjs').href))[op];
	} else {
		const { instance } = await WebAssembly.instantiate(readFileSync(folder + '/packed.wasm'));
		const api = instance.exports;
		const first = api.__heap_base.value;
		const b = first + size;
		const mem = api.memory;
		const pages = Math.ceil((b + out - mem.buffer.byteLength) / 65536);
		if (pages > 0) mem.grow(pages);
		linear = mem.buffer.byteLength;
		src = new Int32Array(mem.buffer, first, size / 4);
		dst = new Int32Array(mem.buffer, b, out / 4);
		run = () => api[op](first, b, size / 16, cells);
	}
	const init = clock() - t;
	parentPort.on('message', ({ a, b }) => {
		const start = clock();
		if (src) src.set(a);
		const k = clock();
		run(a, b);
		const e = clock();
		if (dst) b.set(dst);
		const f = clock();
		parentPort.postMessage({ a, b, init, linear, core: e - k, boundary: k - start + f - e }, [
			a.buffer,
			b.buffer,
		]);
	});
} else {
	const [, file, folder, op, lang] = process.argv;
	const path = (name) => folder + '/' + name;
	if (!op) {
		const data = JSON.parse(readFileSync(path('peaks.json'))).packed;
		assert.equal(data.length, 105763 * 4);
		let m = 0;
		for (let i = 0; i < data.length; i++) {
			if (i % 4) m = Math.max(m, Math.abs(data[i]));
			else assert(Number.isInteger(data[i]) && data[i] >= 0 && data[i] < cells);
		}
		assert(m > 0 && Number.isFinite(m));
		writeFileSync(
			path('scatter.bin'),
			Int32Array.from(data, (x, i) => (i % 4 ? Math.round((x / m) * 2 ** 30) : x)),
		);
		const boxes = new Int32Array(8192 * 4);
		let seed = 700;
		function draw() {
			seed = (1664525 * seed + 1013904223) >>> 0;
			return (seed >>> 19) - 2048;
		}
		for (let i = 0; i < boxes.length; i += 4) {
			boxes[i] = draw();
			boxes[i + 1] = draw();
			boxes[i + 2] = boxes[i] + 5243;
			boxes[i + 3] = boxes[i + 1] + 5243;
		}
		writeFileSync(path('clip.bin'), boxes);
		for (const name of ['scatter', 'clip']) {
			const samples = { ts: [], wasm: [] };
			for (let pair = 0; pair < 12; pair++) {
				for (const impl of pair % 2 ? ['wasm', 'ts'] : ['ts', 'wasm']) {
					const r = spawnSync(process.execPath, [file, folder, name, impl], { encoding: 'utf8' });
					assert.equal(r.status, 0, r.stderr);
					samples[impl].push(JSON.parse(r.stdout));
				}
				assert(readFileSync(path('ts.out')).equals(readFileSync(path('wasm.out'))));
			}
			for (const [impl, rows] of Object.entries(samples)) {
				const median = (v) => {
					v.sort((a, b) => a - b);
					return (v[5] + v[6]) / 2;
				};
				console.log(
					name,
					impl,
					JSON.stringify(
						Object.fromEntries(
							Object.keys(rows[0]).map((key) => [key, +median(rows.map((r) => r[key])).toFixed(4)]),
						),
					),
					'maxRSSKiB',
					Math.max(...rows.map((r) => r.peakKiB)),
				);
			}
		}
	} else {
		const raw = readFileSync(path(op + '.bin'));
		let a = new Int32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
		assert.equal(raw.byteLength, a.buffer.byteLength);
		const size = a.byteLength,
			out = op === 'scatter' ? cells * 24 : 8192 * 64 * 4;
		assert(size === (op === 'scatter' ? 105763 : 8192) * 16);
		if (op === 'scatter') for (let i = 0; i < a.length; i += 4) assert(a[i] >= 0 && a[i] < cells);
		const baseline = process.memoryUsage.rss();
		const start = clock();
		let b = new Int32Array(out);
		const worker = new Worker(new URL(import.meta.url), {
			workerData: { folder, lang, op, size, out },
		});
		const all = [];
		for (let i = 0; i <= 40; i++) {
			const t = clock();
			const r = once(worker, 'message');
			worker.postMessage({ a, b }, [a.buffer, b.buffer]);
			const [row] = await r;
			const ms = clock() - (i ? t : start);
			({ a, b } = row);
			all.push({ ms, core: row.core, boundary: row.boundary, init: row.init, linear: row.linear });
		}
		const median = (key) =>
			all
				.slice(11)
				.map((r) => r[key])
				.sort((a, b) => a - b)[14];
		console.log(
			JSON.stringify({
				size,
				out,
				code: statSync(path(lang === 'ts' ? 'packed.mjs' : 'packed.wasm')).size,
				linear: all[0].linear,
				baseline,
				peakKiB: process.resourceUsage().maxRSS,
				cold: all[0].ms,
				init: all[0].init,
				warm: median('ms'),
				core: median('core'),
				boundary: median('boundary'),
			}),
		);
		writeFileSync(path(lang + '.out'), b);
		await worker.terminate();
	}
}
