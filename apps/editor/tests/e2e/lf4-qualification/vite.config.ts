import { svelte, vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import { resolve } from 'node:path';

/**
 * The LF3/LF4 pages are complete documents, not SvelteKit routes. SvelteKit's
 * dev middleware owns `.html` requests, so this test-only config mounts the
 * same Svelte compiler and `$lib` alias as an ordinary multi-page Vite app.
 */
export default defineConfig({
	root: resolve('.'),
	appType: 'mpa',
	plugins: [svelte({ preprocess: vitePreprocess() })],
	resolve: {
		alias: {
			$lib: resolve('./src/lib'),
		},
	},
	server: {
		fs: { strict: false },
	},
	optimizeDeps: {
		include: ['three', '@threlte/core', '@threlte/extras'],
	},
});
