/**
 * X1 · the qualification harness has its own bare Vite server: SvelteKit's dev
 * middleware owns every app route, so a static harness page needs the editor as
 * a plain root plus the `$lib` alias. It serves the production modules the app
 * draws with; nothing here is a test double.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const editor = resolve(here, '../../..');

export default defineConfig({
	root: editor,
	resolve: {
		alias: { $lib: resolve(editor, 'src/lib') },
	},
	server: {
		port: Number(process.env.X1_PORT ?? 5356),
		strictPort: true,
		fs: { strict: false },
	},
	optimizeDeps: {
		// The editor tree holds every other harness page; scanning all of them
		// would make this bare server depend on their fixtures. This page is the
		// only entry, and its three imports are explicit.
		noDiscovery: true,
		include: ['three', 'three/webgpu', 'three/tsl', 'earcut'],
	},
});
