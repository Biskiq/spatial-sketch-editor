/**
 * G4 Stage 3c mounted Cabinet qualification entry point.
 *
 * Mounts real production `<CanvasHost>` + `<WorldReflectionScope>` surfaces:
 * - Stage (`g4Stage`): `<CanvasHost surface="stage">` + `<WorldReflectionScope caustic={stageScope}>`
 * - Detached Preview isolated (`g4Preview`): `<CanvasHost surface="preview">` + `<WorldReflectionScope>` (no caustic)
 * - Detached Preview G4-enabled (`g4PreviewCaustic`, mounted on demand):
 *   `<CanvasHost surface="preview">` + `<WorldReflectionScope caustic={previewScope}>`
 *
 * G4 qualification requires WebGPU; a non-webgpu `backend` parameter refuses
 * with `webgpu-required` and records the refusal instead of mounting a WebGL2 run.
 */
import { mount, unmount } from 'svelte';
import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { CausticStageRequest, CausticStageSource } from '$lib/render/g4/publication-binding';
import MountedCabinet from './MountedCabinet.svelte';

const backend = new URLSearchParams(location.search).get('backend') ?? 'webgpu';
if (backend !== 'webgpu') {
	const refusal = {
		requestedBackend: backend,
		reason: 'webgpu-required',
		message: `G4 qualification requires WebGPU; '${backend}' is unsupported (webgpu-required).`,
	};
	Object.assign(window, { g4Backend: backend, g4UnsupportedBackend: refusal });
	throw new Error(refusal.message);
}

const compiled = compileWallFirstLayoutGeometry(createEmptyWallFirstLayoutDocument());
if (!compiled.geometry) throw new Error('empty layout compile failed');
const layout = compiled.geometry;
const root = document.getElementById('mount-root')!;

function createScopeCausticController(surface: 'stage' | 'preview') {
	let request: CausticStageRequest | null = null;
	let reads = 0;
	let nonNullReads = 0;
	const source: CausticStageSource = {
		surface,
		read: () => {
			reads += 1;
			if (request !== null) nonNullReads += 1;
			return request;
		},
	};
	return {
		source,
		set: (next: CausticStageRequest | null) => {
			request = next;
		},
		stats: () => ({ surface, reads, nonNullReads, hasRequest: request !== null }),
	};
}

const stageScope = createScopeCausticController('stage');

type MountedApp = ReturnType<typeof mount> & { expose?: (ev: number | null) => void };

const stageApp = mount(MountedCabinet, {
	target: root,
	props: {
		layout,
		host: 'stage',
		caustic: stageScope.source,
		setScopeRequest: stageScope.set,
		getScopeStats: stageScope.stats,
		probeKey: 'g4Stage',
	},
}) as MountedApp;

const previewApp = mount(MountedCabinet, {
	target: root,
	props: {
		layout,
		host: 'preview',
		probeKey: 'g4Preview',
	},
}) as MountedApp;

let previewCausticApp: MountedApp | null = null;
let previewCausticScope: ReturnType<typeof createScopeCausticController> | null = null;

Object.assign(window, {
	g4Backend: backend,
	g4UnsupportedBackend: null,
	g4Expose(ev: number | null) {
		stageApp.expose?.(ev);
		previewApp.expose?.(ev);
		previewCausticApp?.expose?.(ev);
	},
	async g4MountPreviewCaustic() {
		if (previewCausticApp) return;
		previewCausticScope = createScopeCausticController('preview');
		// Reuse the right-hand slot visually by hiding the isolated preview pane while testing.
		const isoEl = root.querySelector('[data-probe="g4Preview"]') as HTMLElement | null;
		if (isoEl) isoEl.style.display = 'none';
		previewCausticApp = mount(MountedCabinet, {
			target: root,
			props: {
				layout,
				host: 'preview',
				caustic: previewCausticScope.source,
				setScopeRequest: previewCausticScope.set,
				getScopeStats: previewCausticScope.stats,
				probeKey: 'g4PreviewCaustic',
			},
		}) as MountedApp;
	},
	async g4UnmountPreviewCaustic() {
		if (previewCausticApp) {
			await unmount(previewCausticApp);
			previewCausticApp = null;
			previewCausticScope = null;
		}
		const isoEl = root.querySelector('[data-probe="g4Preview"]') as HTMLElement | null;
		if (isoEl) isoEl.style.display = '';
	},
	async g4UnmountAll() {
		if (previewCausticApp) {
			await unmount(previewCausticApp);
			previewCausticApp = null;
		}
		await unmount(stageApp);
		await unmount(previewApp);
	},
});
