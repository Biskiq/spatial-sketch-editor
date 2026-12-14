/**
 * T2 G3 — production view-tile probe runner.
 *
 * Bundles `probe-entry.ts` and the production optical worker
 * (`src/lib/render/optics/scene.worker.ts`) with the editor's workspace
 * resolution. The worker bundle is served at the URL the production client
 * resolves (`new URL('./scene.worker.ts', import.meta.url)`), so the probe
 * exercises the real worker, protocol and transfers. Runs in the packaged
 * Chromium on both product backends; prints one JSON object per backend and
 * exits 0 only if every gate passes.
 */
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '.build');
await mkdir(outDir, { recursive: true });

// The workspace aliases its optical BVH dependency by name; esbuild would fall
// back to the package's UMD build and lose the class exports, so point the alias
// at the same ESM entry the app's bundler uses.
const require = createRequire(import.meta.url);
const bvhEntry = require.resolve('biskiq-optics-bvh');
const entries = [
	[join(here, 'probe-entry.ts'), join(outDir, 'probe.js')],
	[join(here, '../../../src/lib/render/optics/scene.worker.ts'), join(outDir, 'scene.worker.js')],
];
for (const [entry, outfile] of entries) await build({
	entryPoints: [entry],
	bundle: true,
	format: 'esm',
	platform: 'browser',
	outfile,
	logLevel: 'silent',
	define: { 'process.env.NODE_ENV': '"production"' },
	// The optical BVH package's browser entry still reads `process.env`.
	banner: {
		js: 'var process = { env: { NODE_ENV: "production" }, emitWarning: function () {} };',
	},
	plugins: [
		{
			name: 'optical-bvh-esm',
			setup(builder) {
				builder.onResolve({ filter: /^biskiq-optics-bvh$/ }, () => ({ path: bvhEntry }));
				// SvelteKit's `$lib` alias, for production modules that use it.
				const lib = join(here, '../../../src/lib');
				builder.onResolve({ filter: /^\$lib\// }, (args) =>
					builder.resolve('./' + args.path.slice(5), { resolveDir: lib, kind: args.kind }),
				);
			},
		},
	],
});

const html = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#000}</style></head><body><script type="module" src="/probe.js"></script></body></html>`;
await writeFile(join(outDir, 'index.html'), html);

const server = createServer(async (request, response) => {
	const path = request.url === '/' ? 'index.html' : request.url.slice(1);
	const name = path === 'scene.worker.ts' ? 'scene.worker.js' : path;
	try {
		const body = await readFile(join(outDir, name));
		response.writeHead(200, {
			'content-type': name.endsWith('.js') ? 'text/javascript' : 'text/html',
		});
		response.end(body);
	} catch {
		response.writeHead(404).end();
	}
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({
	args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
});

const results = [];
for (const backend of ['webgpu', 'webgl2']) {
	const page = await browser.newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push(String(error)));
	try {
		await page.goto(origin, { waitUntil: 'load' });
		const support = await page.evaluate(() => ({
			webgpu: typeof navigator.gpu !== 'undefined',
			webgl2: Boolean(document.createElement('canvas').getContext('webgl2')),
		}));
		const measured = await page.evaluate((target) => window.runG3Probe(target), backend);
		results.push({ ...measured, support, errors });
	} catch (error) {
		results.push({
			backend,
			pass: false,
			verdict: 'unavailable',
			error: error instanceof Error ? (error.stack ?? error.message) : String(error),
			errors,
		});
	}
	await page.close();
}

await browser.close();
server.close();

const output = process.argv[2];
if (output) {
	const evidence = results.map(({ debug: _debug, ...rest }) => rest);
	await writeFile(output, JSON.stringify(evidence, null, 2));
}

for (const result of results) {
	const images = result.debug?.images;
	if (images) {
			for (const [name, data] of Object.entries(images))
			await writeFile(join(outDir, `g3-${result.backend}-${name}.png`), Buffer.from(data, 'base64'));
	}
	console.log(JSON.stringify(result));
}
process.exit(results.every((result) => result.pass === true) ? 0 : 1);
