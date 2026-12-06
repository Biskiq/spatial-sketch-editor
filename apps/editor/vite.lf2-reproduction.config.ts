/**
 * The LF2 display-response witness's harness. Test-only: never selected by dev,
 * build or production scripts. It serves `tests/e2e/lf2-reproduction/` over the
 * product source; `tests/e2e/lf2-reproduction/run.mjs` drives it.
 */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { svelte, vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

const ROOT = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
	root: ROOT,
	appType: 'mpa',
	publicDir: join(ROOT, 'static'),
	plugins: [svelte({ preprocess: vitePreprocess() })],
	resolve: {
		alias: { $lib: join(ROOT, 'src/lib') },
		dedupe: ['three'],
	},
	define: { __BISKIQ_BUILD_REVISION__: JSON.stringify('lf2-reproduction') },
	server: {
		host: '127.0.0.1',
		port: Number(process.env.LF2_PORT ?? 5341),
		strictPort: true,
		fs: { strict: false },
	},
	optimizeDeps: {
		include: ['three', 'three/webgpu', 'three/tsl', '@threlte/core', '@threlte/extras'],
	},
});
