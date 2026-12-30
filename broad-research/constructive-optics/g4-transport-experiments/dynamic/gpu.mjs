// Chromium/Metal. Reuses the actual intersection routine. No product writes.
import { chromium } from 'playwright';
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const base = process.argv[2];
const read = (s, enc) => readFileSync(base + '/' + s, enc);
const { at, samples: R, keys } = JSON.parse(read('still.json', 'utf8'));
const N = keys.length;
const parts = {};
for (const k of [
	'geometry',
	'sheets',
	'points',
	'row',
	'col',
	'value',
	'rho',
	...Array.from({ length: 13 }, (_, i) => 'lamp' + i),
	'jump',
])
	parts[k] = read('still-' + k + '.bin', 'base64');
parts.warm = read('warm.bin', 'base64');
const layout = process.env.LAYOUT ?? 'csr';
assert(['csr', 'sell'].includes(layout));
let kernel = readFileSync(new URL('./kernels.wgsl', import.meta.url), 'utf8')
	.replaceAll('PATCHES', String(N))
	.replaceAll('SAMPLES', String(R));
if (layout === 'sell') {
	const begin = kernel.indexOf('@compute @workgroup_size(64)\nfn exchange(');
	const end = kernel.indexOf('// Preserve the current indirect');
	assert(begin >= 0 && end > begin);
	kernel =
		kernel.slice(0, begin) +
		readFileSync(new URL('./sell.wgsl', import.meta.url), 'utf8') +
		kernel.slice(end);
}
const [shadow, solve] = kernel.split('// --- exchange module');
const lib = read('rays.wgsl', 'utf8').split('@compute')[0];
assert(lib.includes('patchAt(h, s.position)'));
// D1-only binary shadow semantics. In this fixture covered backs occlude, no buried callback.
// Isolate a supported dielectric stop (G4-owned zero). Never treat an unsupported hit as open.
const program =
	lib
		.replace('patchAt(h, s.position)', 'NONE')
		.replace(
			'if ((info.w & (F_DIELECTRIC | F_UNSUPPORTED)) != 0u) { return UNKNOWN; }',
			'if ((info.w & F_UNSUPPORTED) != 0u) { return UNKNOWN; } if((info.w & F_DIELECTRIC)!=0u){return vec4u(0u);}',
		) + shadow;
const browser = await chromium.launch({
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
try {
	const page = await browser.newPage();
	page.on('console', (m) => console.error(m.text().slice(0, 500)));
	await page.route('http://localhost/**', (r) =>
		r.fulfill({ contentType: 'text/html', body: '<title>G4</title>' }),
	);
	await page.goto('http://localhost/');
	console.log('chromium', browser.version(), layout);
	const data = await page.evaluate(
		async ({ at, R, N, program, solve, parts, layout }) => {
			const time = () => performance.now(),
				start = time();
			const adapter = await navigator.gpu.requestAdapter();
			if (!adapter || adapter.info.isFallbackAdapter) throw Error('hardware required');
			const dev = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'] });
			let error = null;
			dev.onuncapturederror = (e) => {
				error = e.error.message;
				console.error(error);
			};
			const q = dev.queue,
				U = GPUBufferUsage;
			console.log(
				adapter.info.vendor,
				adapter.info.architecture,
				'adapter/device ms',
				time() - start,
			);
			const build = time(),
				pipes = {};
			for (const [code, names] of [
				[program, ['shadows']],
				[solve, ['exchange', 'accumulate', 'remember', 'writeImage', 'combine']],
			]) {
				const module = dev.createShaderModule({ code });
				const msgs = await module.getCompilationInfo();
				for (const m of msgs.messages)
					if (m.type === 'error') throw Error(m.lineNum + ' ' + m.message);
				for (const entryPoint of names)
					pipes[entryPoint] = await dev.createComputePipelineAsync({
						layout: 'auto',
						compute: { entryPoint, module },
					});
			}
			console.log('compile ms', time() - build);
			const setup = time();
			const raw = Object.fromEntries(
				Object.entries(parts).map(([k, b]) => [k, Uint8Array.fromBase64(b)]),
			);
			const f = (k) => new Float64Array(raw[k].buffer),
				u = (k) => new Uint32Array(raw[k].buffer);
			const pack = (v, fn = (x) => x) => {
				const a = new Float32Array((v.length / 3) * 4);
				for (let i = 0; i < v.length; i++) a[4 * Math.floor(i / 3) + (i % 3)] = fn(v[i], i);
				return a;
			};
			const rho = f('rho'),
				rows = u('row'),
				col = u('col'),
				M = col.length;
			const values = f('value'),
				coeff = pack(values);
			for (let i = 0; i < N; i++)
				for (let j = rows[i]; j < rows[i + 1]; j++)
					for (let c = 0; c < 3; c++) coeff[4 * j + c] = values[3 * j + c] * rho[3 * i + c];

			const atlas = new Float32Array(14 * N * 4);
			for (let i = 0; i < 14; i++)
				atlas.set(
					pack(f(i === 13 ? 'jump' : 'lamp' + i), (v, j) => v * rho[j]),
					i * N * 4,
				);
			let bytes = 0;
			const buf = (src, usage = U.STORAGE | U.COPY_DST | U.COPY_SRC) => {
				const size = src.byteLength ?? src;
				const b = dev.createBuffer({ size, usage });
				bytes += size;
				if (src.byteLength) q.writeBuffer(b, 0, src);
				return b;
			};
			const geo = buf(raw.geometry),
				sheet = buf(raw.sheets),
				points = buf(raw.points),
				met = buf(N * R * 16),
				reflect = buf(pack(rho)),
				warm = pack(f('warm')),
				history = buf(warm),
				params = buf(48, U.UNIFORM | U.COPY_DST),
				image = buf(576000 * 16),
				query = dev.createQuerySet({ type: 'timestamp', count: 2 }),
				result = buf(16, U.QUERY_RESOLVE | U.COPY_SRC),
				stage = buf(2 * N * 16, U.MAP_READ | U.COPY_DST);
			const args = new Uint32Array(12),
				lights = new Float32Array(args.buffer, 16, 4);
			args.set([at.entries, at.triangles, at.normals]);
			const bind = (name, map, n) => {
				const pipe = pipes[name];
				return [
					pipe,
					dev.createBindGroup({
						layout: pipe.getBindGroupLayout(0),
						entries: Object.entries(map).map(([k, buffer]) => ({
							binding: +k,
							resource: { buffer },
						})),
					}),
					Math.ceil(n / 64),
				];
			};
			let groups = {},
				owned = [],
				copies = 0,
				b,
				x,
				y;
			const init = (count) => {
				for (const a of owned) {
					bytes -= a.size;
					a.destroy();
				}
				copies = count;
				const r = new Uint32Array(count * N + 1),
					c = new Uint32Array(count * M),
					v = new Float32Array(count * 4 * M),
					bb = new Float32Array(4 * N * count);
				for (let k = 0; k < count; k++) {
					r.set(
						rows.map((j) => j + k * M),
						k * N,
					);
					c.set(
						col.map((i) => i + k * N),
						k * M,
					);
					v.set(coeff, k * 4 * M);
					bb.set(atlas.subarray(7 * 4 * N, 8 * 4 * N), 4 * k * N);
				}
				let rr, cc, vv;
				if (layout === 'sell') {
					const order = Array.from({ length: N * count }, (_, i) => i).sort(
						(i, j) => r[j + 1] - r[j] - (r[i + 1] - r[i]),
					);
					const h = new Uint32Array(3 * N * count);
					let size = 0,
						start;
					for (const [i, k] of order.entries()) {
						const n = r[k + 1] - r[k];
						if (i % 32 === 0) {
							start = size;
							size += n * 32;
						}
						h.set([k, start + (i % 32), n], 3 * i);
					}
					const cols = new Uint32Array(size),
						vals = new Float32Array(size * 4);
					for (const [i, k] of order.entries())
						for (let j = r[k], t = h[3 * i + 1]; j < r[k + 1]; j++, t += 32) {
							cols[t] = c[j];
							for (let ch = 0; ch < 4; ch++) vals[t * 4 + ch] = v[j * 4 + ch];
						}
					rr = buf(h);
					cc = buf(cols);
					vv = buf(vals);
				} else {
					rr = buf(r);
					cc = buf(c);
					vv = buf(v);
				}
				x = buf(bb);
				y = buf(bb);
				b = buf(bb);
				owned = [x, y, b, rr, cc, vv];
				const common = { 0: params, 7: rr, 8: cc, 9: vv, 10: b };
				groups = {
					xy: bind('exchange', { ...common, 1: x, 2: y }, N * count),
					yx: bind('exchange', { ...common, 1: y, 2: x }, N * count),
					acc: bind('accumulate', { 0: params, 1: met, 2: b, 3: reflect, 5: history, 6: x }, N),
					remember: bind('remember', { 1: x, 2: history, 10: b }, N),
					combine: bind('combine', { 0: params, 1: b, 2: y, 5: history }, N),
					show: bind('writeImage', { 0: params, 1: x, 2: image }, 576000),
					gainShow: bind('writeImage', { 0: params, 1: y, 2: image }, 576000),
				};
				for (const r of [1, 4, R])
					groups['ray' + r] = bind(
						'shadows',
						{ 0: params, 1: geo, 3: sheet, 4: points, 5: met },
						N * r,
					);
			};
			init(1);
			await q.onSubmittedWorkDone();
			console.log('decode/pack/upload/bind ms', time() - setup, 'buffers', bytes);
			const records = [],
				bench = [];
			async function run(frame, rays, depth, show, validate = false, gain = false) {
				const commands = gain ? ['combine'] : rays ? ['ray' + rays, 'acc'] : [];
				for (let i = 0; i < depth; i++) commands.push(i % 2 ? 'yx' : 'xy');
				if (rays) commands.push('remember');
				if (show) commands.push(gain ? 'gainShow' : 'show');
				const t = time(),
					s = frame / 12;
				lights.set(frame === 13 ? [9.2, 1.82, 3.3, 0] : [1.7 + s, 1.82, 6.7 - 0.35 * s, 0]);
				args.set([frame, N * rays, N * copies, copies], 8);
				q.writeBuffer(params, 0, args);
				const enc = dev.createCommandEncoder();
				for (const [i, name] of commands.entries()) {
					const stamps = { querySet: query };
					if (i === 0) stamps.beginningOfPassWriteIndex = 0;
					if (i === commands.length - 1) stamps.endOfPassWriteIndex = 1;
					const p = enc.beginComputePass({
						timestampWrites: Object.keys(stamps).length > 1 ? stamps : undefined,
					});
					const [pipe, group, work] = groups[name];
					p.setPipeline(pipe);
					p.setBindGroup(0, group);
					p.dispatchWorkgroups(work);
					p.end();
				}
				enc.resolveQuerySet(query, 0, 2, result, 0);
				if (validate) {
					enc.copyBufferToBuffer(b, 0, stage, 0, 16 * N);
					enc.copyBufferToBuffer(x, 0, stage, 16 * N, 16 * N);
				} else enc.copyBufferToBuffer(result, 0, stage, 0, 16);
				q.submit([enc.finish()]);
				await q.onSubmittedWorkDone();
				const wall = time() - t;
				if (error) throw Error(error);
				await stage.mapAsync(GPUMapMode.READ, 0, validate ? N * 32 : 16);
				const a = stage.getMappedRange(0, validate ? N * 32 : 16);
				if (validate) records.push({ frame, rays, depth, values: new Uint8Array(a).toBase64() });
				const [begin, end] = new BigUint64Array(a, 0, 2);
				stage.unmap();
				return [wall, Number(end - begin) / 1e6];
			}
			for (const [count, rays, steps, show, gain = false] of [
				[1, 0, 0, false, true],
				[1, 0, 0, true, true],
				[1, 0, 2, false],
				[1, 0, 8, false],
				[1, 1, 2, true],
				[1, 4, 2, true],
				[1, R, 2, true],
				[1, R, 8, true],
				[1, R, 16, true],
				[4, 0, 8, false],
				[8, 0, 8, false],
				[16, 0, 8, false],
			]) {
				if (count !== copies) init(count);
				const sample = [];
				for (let k = -8; k < 64; k++) {
					const pair = await run(Math.abs(12 - (Math.abs(k) % 24)), rays, steps, show, false, gain);
					if (k >= 0) sample.push(pair);
				}
				const quantile = (col) =>
					[0.5, 0.95].map(
						(q) =>
							sample.map((r) => r[col]).sort((a, b) => a - b)[Math.ceil(q * sample.length) - 1],
					);
				const row = { count, rays, steps, show, gain, bytes, wall: quantile(0), gpu: quantile(1) };
				console.log(JSON.stringify(row));
				bench.push(row);
			}
			init(1);
			for (const [rays, depth] of [
				[1, 2],
				[4, 2],
				[R, 2],
				[R, 8],
				[R, 16],
			]) {
				q.writeBuffer(history, 0, warm);
				for (let frame = 7; frame <= 13; frame++) await run(frame, rays, depth, true, true);
			}
			dev.destroy();
			return { records, bench };
		},
		{ at, R, N, program, solve, parts, layout },
	);
	writeFileSync(base + '/results.json', JSON.stringify(data));
} finally {
	await browser.close();
}
