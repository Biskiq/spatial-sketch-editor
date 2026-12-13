import { svelte, vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
	root: resolve('.'),
	appType: 'mpa',
	publicDir: resolve('./static'),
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
		include: ['three'],
	},
});
