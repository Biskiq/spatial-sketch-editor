/**
 * G3 navigation · browser GPU decode verification runner.
 *
 * Bundles `decode-probe.ts`, runs it in packaged Chromium on WebGPU and WebGL2,
 * and writes the JSON evidence. Exits 0 only when every backend passes all
 * decode gates.
 */
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '.build');
await mkdir(outDir, { recursive: true });
await build({
	entryPoints: [join(here, 'decode-probe.ts')],
	bundle: true,
	format: 'esm',
	platform: 'browser',
	outfile: join(outDir, 'decode.js'),
	logLevel: 'silent',
	define: { 'process.env.NODE_ENV': '"production"' },
	banner: {
		js: 'var process = { env: { NODE_ENV: "production" }, emitWarning: function () {} };',
	},
	plugins: [
		{
			name: 'sveltekit-alias',
			setup(builder) {
				const lib = join(here, '../../../src/lib');
				builder.onResolve({ filter: /^\$lib\// }, (args) =>
					builder.resolve('./' + args.path.slice(5), { resolveDir: lib, kind: args.kind }),
				);
			},
		},
	],
});
await writeFile(
	join(outDir, 'decode.html'),
	'<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#000}</style></head><body><script type="module" src="/decode.js"></script></body></html>',
);
const server = createServer(async (request, response) => {
	const path = request.url === '/' ? 'decode.html' : request.url.slice(1);
	try {
		const body = await readFile(join(outDir, path));
		response.writeHead(200, {
			'content-type': path.endsWith('.js') ? 'text/javascript' : 'text/html',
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
		const measured = await page.evaluate((target) => window.runG3DecodeProbe(target), backend);
		results.push({ ...measured, errors });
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
if (output) await writeFile(output, JSON.stringify(results, null, 2));
for (const result of results) console.log(JSON.stringify(result));
process.exit(results.every((result) => result.pass === true) ? 0 : 1);
