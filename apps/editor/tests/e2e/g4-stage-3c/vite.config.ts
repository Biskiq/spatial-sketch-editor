import { svelte, vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const editorDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

export default defineConfig({
	root: editorDir,
	appType: 'mpa',
	publicDir: resolve(editorDir, 'static'),
	plugins: [svelte({ preprocess: vitePreprocess() })],
	resolve: {
		alias: {
			$lib: resolve(editorDir, 'src/lib'),
		},
	},
	server: {
		fs: { strict: false },
	},
	optimizeDeps: {
		include: ['three'],
	},
});
