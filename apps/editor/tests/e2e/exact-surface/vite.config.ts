import { defineConfig } from 'vite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const editorDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export default defineConfig({
	root: editorDir,
	appType: 'mpa',
	publicDir: false,
	cacheDir: resolve(editorDir, 'node_modules/.vite/exact-surface'),
	resolve: { alias: { $lib: resolve(editorDir, 'src/lib') } },
	server: { fs: { strict: false } },
	optimizeDeps: {
		entries: ['tests/e2e/exact-surface/raster.html'],
		 include: ['three', 'three/webgpu', 'three/tsl'] },
});
