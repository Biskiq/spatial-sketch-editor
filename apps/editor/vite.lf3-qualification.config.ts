/**
 * LF3 qualification harness. Test-only: serves the probe page over product
 * source so the real world-reflection scope, capture, material and inspection
 * transfer are exercised; `tests/e2e/lf3-qualification/run.mjs` drives it.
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
	define: { __BISKIQ_BUILD_REVISION__: JSON.stringify('lf3-qualification') },
	server: {
		host: '127.0.0.1',
		port: Number(process.env.LF3_PORT ?? 5343),
		strictPort: true,
		fs: { strict: false },
	},
	optimizeDeps: {
		include: ['three', 'three/webgpu', 'three/tsl', '@threlte/core', '@threlte/extras'],
	},
});
