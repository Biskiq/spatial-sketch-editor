import appConfig from './svelte.config.js';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import { bundleProvenancePlugin } from './vite/bundle-provenance-plugin';
import { previewSurfaceBoundaryPlugin } from './vite/preview-surface-boundary-plugin';
import { publicSurfaceBoundaryPlugin } from './vite/public-surface-boundary-plugin';
import { localAuthPlugin } from './vite/local-auth-plugin';

const localApi = process.env.BISKIQ_LOCAL_SESSION_SCOPE &&
	process.env.NODE_ENV === 'development' &&
	/^http:\/\/localhost:\d+$/.test(process.env.API_ORIGIN ?? '')
	? process.env.API_ORIGIN : undefined;

export default defineConfig({
	define: { __BISKIQ_BUILD_REVISION__: JSON.stringify(appConfig.kit?.version?.name ?? 'unverified') },
		plugins: [localAuthPlugin(), previewSurfaceBoundaryPlugin(), publicSurfaceBoundaryPlugin(), sveltekit(), bundleProvenancePlugin()],
		server: {
			proxy: localApi ? { '/api/': { target: localApi, rewrite: (path) => path.slice(4) } } : undefined,
			fs: {
				// SvelteKit replaces Vite's default fs.allow with its own fixed set
				// (src, .svelte-kit, node_modules), which blocks workspace packages
				// resolved to ../packages/* sources in dev. strict:false is the only
				// key that survives that merge; the repo is a trusted local tree.
				strict: false
			}
		},
		// Keep museum's dep cache out of shared paths so preview/dev restarts
		// don't race on stale hashed chunks under node_modules/.vite/deps.
		// The import worker (`authoring/adapters/scene/import/worker.ts`) is reached
		// through `new Worker(new URL(…, import.meta.url))`. ES is the only format
		// Rollup can code-split, so the lazy worker chunk (glTF reader, decoders,
		// encoders) stays out of the Stage's first-load set.
		worker: { format: 'es' },
		cacheDir: 'node_modules/.vite/editor',
	optimizeDeps: {
		// Prebundle Three/Threlte and deep JSM/addons up front. Late discovery
		// of these paths rewrites deps mid-session and leaves browsers holding
		// deleted chunk-* URLs (the "file does not exist … optimize deps" error).
		include: [
			'three',
			'three/addons/lines/Line2.js',
			'three/addons/lines/LineGeometry.js',
			'three/addons/lines/LineMaterial.js',
			'three/examples/jsm/controls/TransformControls.js',
			'three/examples/jsm/utils/SkeletonUtils.js',
			'@threlte/core',
			'@threlte/extras'
		]
	}
});
