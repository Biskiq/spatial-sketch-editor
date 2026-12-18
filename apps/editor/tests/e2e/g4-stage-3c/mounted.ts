/**
 * G4 Stage 3c mounted Cabinet qualification entry point.
 *
 * Mounts BOTH:
 * - Stage: `<CanvasHost surface="stage">` + `<WorldReflectionScope caustic={...}>`
 * - Detached Preview: `<CanvasHost surface="preview">` + `<WorldReflectionScope>` (no caustic)
 *
 * Backend selection follows I2: `webgl2` disables `navigator.gpu` so
 * `WebGPURenderer` executes on its WebGL2 backend and compiles GLSL.
 */
import { mount, unmount } from 'svelte';
import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { CausticStageSource } from '$lib/render/g4/publication-binding';
import MountedCabinet from './MountedCabinet.svelte';

const backend = new URLSearchParams(location.search).get('backend') ?? 'webgpu';
if (backend === 'webgl2') {
	Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true });
}

const compiled = compileWallFirstLayoutGeometry(createEmptyWallFirstLayoutDocument());
if (!compiled.geometry) throw new Error(`empty layout compile failed`);
const layout = compiled.geometry;
const root = document.getElementById('mount-root')!;

// Real opt-in CausticStageSource passed into Stage's <WorldReflectionScope>.
// Detached Preview receives NO caustic prop.
const scopeCausticSource: CausticStageSource = {
	surface: 'stage',
	read: () => null,
};

const stageApp = mount(MountedCabinet, {
	target: root,
	props: {
		layout,
		host: 'stage',
		caustic: scopeCausticSource,
		probeKey: 'g4Stage',
	},
}) as ReturnType<typeof mount> & { expose?: (ev: number | null) => void };

const previewApp = mount(MountedCabinet, {
	target: root,
	props: {
		layout,
		host: 'preview',
		probeKey: 'g4Preview',
	},
}) as ReturnType<typeof mount> & { expose?: (ev: number | null) => void };

Object.assign(window, {
	g4Backend: backend,
	g4Expose(ev: number | null) {
		stageApp.expose?.(ev);
		previewApp.expose?.(ev);
	},
	async g4UnmountAll() {
		await unmount(stageApp);
		await unmount(previewApp);
	},
});
