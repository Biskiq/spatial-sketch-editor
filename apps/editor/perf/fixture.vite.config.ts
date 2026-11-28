/**
 * Builds the A-S1 rendered fixture as one self-contained IIFE, so Playwright can
 * inject it into a blank page without a second server or a product route.
 *
 *   npx vite build --config perf/fixture.vite.config.ts
 */
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const editor = fileURLToPath(new URL('..', import.meta.url));

export default defineConfig({
	root: editor,
	configFile: false,
	resolve: {
		alias: {
			$lib: fileURLToPath(new URL('../src/lib', import.meta.url)),
		},
	},
	build: {
		target: 'es2022',
		minify: false,
		emptyOutDir: true,
		outDir: fileURLToPath(new URL('./fixtures/dist', import.meta.url)),
		lib: {
			entry: fileURLToPath(new URL('./fixtures/section-sheet-fixture.ts', import.meta.url)),
			formats: ['iife'],
			name: 'SectionSheetFixtureBundle',
			fileName: () => 'section-sheet-fixture.js',
		},
		rollupOptions: {
			output: { inlineDynamicImports: true },
		},
	},
});
