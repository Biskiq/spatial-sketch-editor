/**
 * The catalogue sample-tile generator's harness. Test-only: never selected by
 * dev, build or production scripts. It serves `tests/e2e/material-tiles/` over
 * the product source and static tree; `scripts/generate-material-tiles.mjs`
 * drives it.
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
	define: { __BISKIQ_BUILD_REVISION__: JSON.stringify('material-tiles') },
	server: {
		host: '127.0.0.1',
		port: Number(process.env.MATERIAL_TILES_PORT ?? 5331),
		strictPort: true,
		fs: { strict: false },
	},
	optimizeDeps: {
		include: ['three', 'three/webgpu', 'three/tsl', '@threlte/core', '@threlte/extras'],
	},
});
