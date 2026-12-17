/**
 * X2 · the qualification harness uses its own bare Vite server, like X1: it
 * serves the production presenter, optics, miniature helpers and material store
 * with the editor `$lib` alias and no app routes.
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
		port: Number(process.env.X2_PORT ?? 5357),
		strictPort: true,
		fs: { strict: false },
	},
	optimizeDeps: {
		noDiscovery: true,
		include: ['three', 'three/webgpu', 'three/tsl', 'earcut'],
	},
});
