// Temporary Vite observer. No product imports from this folder and no checkout edits.
import { createServer } from 'vite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
const dir = resolve(process.argv[2]),
	root = resolve('apps/editor');
mkdirSync(dir, { recursive: true });
const server = await createServer({
	root,
	configFile: root + '/vitest.config.ts',
	server: { middlewareMode: true, hmr: false, watch: null },
	logLevel: 'error',
	optimizeDeps: { noDiscovery: true },
	plugins: [
		{
			name: 'read-operators',
			enforce: 'pre',
			transform(src, id) {
				if (id.endsWith('/diffuse/operator.ts'))
					return src.replace(
						'const scaled = mean[e]!',
						'if (e === 0) globalThis.__rawG4?.(c,{mean,own,available,scale,clamp}); const scaled = mean[e]!',
					);
				if (id.endsWith('/gpu-photons/patch-rays.ts'))
					return src.replace('function sheetsOf(', 'export function sheetsOf(');
				if (id.endsWith('/render/diffuse/engine.ts'))
					return src.replace(
						'const next: State = {\n',
						'globalThis.__capturedG4?.({operator,rho,h0,rows,solution,set,o}); const next: State = {\n',
					);
				if (id.endsWith('/ws5-inventory/fixtures.ts'))
					return src.replace(
						'await exhibitionEnvelope({ variant });',
						'await exhibitionEnvelope({ variant, moved:globalThis.__movingG4 });',
					);
			},
		},
	],
});
try {
	const { buildExhibitionFull } = await server.ssrLoadModule(
		'/tests/lib/render/g4/ws5-inventory/fixtures.ts',
	);
	const { gallerySources, matteRows } = await server.ssrLoadModule(
		'/tests/e2e/g4-stage-6b/gpu-parity/gallery-sources.ts',
	);
	const { ESCAPE } = await server.ssrLoadModule('/src/lib/render/diffuse/types.ts');
	const load = (path) => server.ssrLoadModule('/src/lib/render/' + path + '.ts');
	const { shadowPoints } = await load('diffuse/shadow-blocks');
	const { packScene } = await load('gpu-view/scene-pack');
	const { sheetsOf } = await load('gpu-photons/patch-rays');
	const { PATCH_RAYS_PROGRAM } = await load('gpu-photons/wgsl/patch-rays');
	const sources = await gallerySources();
	let id = 0;
	for (const [name, moved] of [
		['still'],
		['bench', { id: 'gallery-bench-west', by: [0.5, 0, 0] }],
		['glass', { id: 'exhibit-glass-block', by: [0.08, 0, 0] }],
	]) {
		globalThis.__movingG4 = moved;
		const { host, scene, epoch, d1Job, shading, reflectance } = await buildExhibitionFull(true);
		const save = (what, arr) =>
			writeFileSync(
				dir + '/' + name + '-' + what + '.bin',
				Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength),
			);
		let raw = [];
		globalThis.__rawG4 = (c, data) => {
			raw[c] = data;
		};
		const run = async (tag, s) => {
			let got = false;
			globalThis.__capturedG4 = ({ operator: o, rho, h0, rows, solution, set, o: opts }) => {
				got = true;
				save(tag, h0);
				if (tag !== 'all') return;
				assert.equal(solution.withheld.some(Boolean), false);
				for (const [key, val] of Object.entries({
					area: o.area,
					row: o.rowPtr,
					col: o.col,
					value: o.valueRgb ?? o.value,
					rho,
					sol: solution.x,
				}))
					save(key, val);
				assert.equal(raw.length, 3);
				for (const [c, items] of raw.entries())
					for (const [key, data] of Object.entries(items)) save(key + c, data);
				console.log('balance', o.balanceSweeps, o.projection);
				const patches = set.patches;
				const packed = packScene(scene),
					points = new Float32Array(8 * o.n * opts.shadowRays);
				save('geometry', packed.geometry);
				save('sheets', sheetsOf(packed));
				writeFileSync(dir + '/rays.wgsl', PATCH_RAYS_PROGRAM);
				for (const [i, p] of patches.entries()) {
					const sample = shadowPoints(scene, p, opts);
					for (let r = 0; r < opts.shadowRays; r++) {
						const v = sample(r);
						if (v) points.set([...v.origin, 1, ...v.normal, 0], 8 * (i * opts.shadowRays + r));
					}
				}
				save('points', points);
				console.log({ samples: opts.shadowRays, geometry: packed.geometry.byteLength });
				writeFileSync(
					dir + '/' + name + '.json',
					JSON.stringify({
						at: packed.at,
						samples: opts.shadowRays,
						keys: patches.map((p) => p.key),
						pos: patches.map((p) => p.centroid),
						normals: patches.map((p) => p.normal),
					}),
				);
				let rays = 0;
				const sky = [];
				for (const [i, r] of rows.entries()) {
					rays += r.cast;
					for (let k = 0; k < r.cast; k++)
						if (r.target[k] === ESCAPE) {
							sky.push(
								i,
								...r.direction.subarray(3 * k, 3 * k + 3),
								...r.transmission
									.subarray(3 * k, 3 * k + 3)
									.map((t) => (Math.PI * t * r.weight[k]) / r.accepted),
							);
						}
				}
				save('sky', Float64Array.from(sky));
				console.log(
					JSON.stringify({
						name,
						n: o.n,
						nnz: o.col.length,
						rgb: !!o.valueRgb,
						rays,
						escaped: sky.length / 7,
						status: solution.status,
						q: solution.q,
						bound: solution.bound,
					}),
				);
			};
			const solved = await host.run(++id, epoch(), {
				...d1Job(),
				reflectance: matteRows(shading)(reflectance),
				sources: { ...s, key: tag },
			});
			assert.equal(solved.status, 'published');
			assert(got);
		};
		await run('all', sources);
		if (name === 'still') {
			for (let i = 0; i < 13; i++) {
				const t = i / 12;
				await run('lamp' + i, {
					sky: null,
					lights: [
						{
							kind: 'point',
							key: 'shadow-lamp',
							position: [1.7 + t, 1.82, 6.7 - 0.35 * t],
							shadow: true,
							intensity: [2, 1, 0.4],
						},
					],
				});
			}
			await run('jump', {
				sky: null,
				lights: [
					{
						kind: 'point',
						key: 'shadow-lamp',
						position: [9.2, 1.82, 3.3],
						shadow: true,
						intensity: [2, 1, 0.4],
					},
				],
			});
		}
	}
} finally {
	await server.close();
}
