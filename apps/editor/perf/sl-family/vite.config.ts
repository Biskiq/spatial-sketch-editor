import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const here = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
	resolve: {
		alias: {
			$lib: fileURLToPath(new URL('../../src/lib', import.meta.url)),
		},
	},
	// The probe is a Node script; nothing is bundled or served.
	root: here,
});
