import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
	root: resolve('.'),
	appType: 'mpa',
	plugins: [svelte()],
	resolve: {
		alias: { $lib: resolve('./src/lib') },
	},
	server: { fs: { strict: false } },
	build: {
		outDir: resolve('./tests/e2e/bv1-qualification/dist'),
		emptyOutDir: true,
		rollupOptions: {
			input: { orbit: resolve('./tests/e2e/bv1-qualification/orbit.html') },
		},
	},
});
