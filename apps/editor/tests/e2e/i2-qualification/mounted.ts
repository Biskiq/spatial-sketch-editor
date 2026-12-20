/**
 * I2 mounted Grand Hall: the production World components (CanvasHost,
 * WorldReflectionScope, VisitorLayoutShell, VisitorEntities) on the multilevel
 * Hall, with a real imported GLB screen, hosted as the Stage Canvas (its clip
 * and session readings) or as detached visitor Preview. Edits and Undo replace
 * the accepted runtime in place; a cold open unmounts and mounts afresh.
 */
import { mount, unmount } from 'svelte';
import { BoxGeometry, Mesh, MeshStandardMaterial, Scene } from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { prepareUnitRuntime, type ProjectEnvelope } from '@portfolio/project-model/units';
import {
	HALL,
	HALL_IDS,
	HALL_POSES,
	HALL_RECEIVERS,
	HALL_SUNLIT_HOUR,
	SCREEN_ASSET,
	changeLowerFinish,
	fixtureOff,
	grandHallLayout,
	hallEnvelope,
	hallScene,
	moveUpperOpening,
	type StageReading,
} from './hall';
import MountedHall from './MountedHall.svelte';

const backend = new URLSearchParams(location.search).get('backend') ?? 'webgpu';
if (backend !== 'webgpu') {
	const refusal = {
		requestedBackend: backend,
		reason: 'webgpu-required',
		message: `I2 qualification requires WebGPU; '${backend}' is unsupported (webgpu-required).`,
	};
	Object.assign(window, { i2Backend: backend, i2UnsupportedBackend: refusal });
	throw new Error(refusal.message);
}

// A large imported screen: one 4.2 × 2.4 m panel, exported as a binary glTF.
const panel = new Mesh(new BoxGeometry(4.2, 2.4, 0.08), new MeshStandardMaterial({ color: 0x1b1d22, roughness: 0.35 }));
panel.name = 'i2-screen-panel';
const exported = new Scene().add(panel);
const glb = (await new GLTFExporter().parseAsync(exported, { binary: true })) as ArrayBuffer;
const modelUrls = new Map([[SCREEN_ASSET, URL.createObjectURL(new Blob([glb], { type: 'model/gltf-binary' }))]]);

const layout = grandHallLayout();
const moved = moveUpperOpening(layout);
const scene = hallScene();
const finished = changeLowerFinish(scene);
const sources: Record<string, ProjectEnvelope> = {
	base: await hallEnvelope(layout, scene),
	opening: await hallEnvelope(moved, scene),
	finish: await hallEnvelope(moved, finished),
	fixture: await hallEnvelope(moved, fixtureOff(finished)),
	// The sunlit witness: the opened Hall at an early hour on the same day.
	sunlit: await hallEnvelope(layout, hallScene(HALL_SUNLIT_HOUR)),
};
function runtimeOf(name: string) {
	const runtime = prepareUnitRuntime(sources[name]!);
	if (runtime.kind !== 'ready') throw new Error(`Hall ${name} refused ${JSON.stringify(runtime).slice(0, 800)}`);
	return runtime;
}
const target = document.body;
let current: ReturnType<typeof mount> & {
	replace?: (next: ReturnType<typeof runtimeOf>) => void;
	read?: (reading: StageReading | null) => void;
	expose?: (ev: number | null) => void;
};
function open(name: string, host: 'stage' | 'preview', skylight = true) {
	current = mount(MountedHall, { target, props: { initial: runtimeOf(name), pose: HALL_POSES.both, modelUrls, host, skylight } });
}
// The journey runs in the Stage host; the final cold open is detached Preview.
open('base', 'stage');
/** Lift the roof, cut the gallery walls 1 m above its floor and Slice below the roof. */
const stageReading: StageReading = {
	liftedRegionIds: [HALL_IDS.roof],
	cutawayWallIds: layout.walls.filter((wall) => wall.levelId === 'upper').map((wall) => wall.id),
	cutawayTop: HALL.upper + 1,
	sliceY: HALL.upper + HALL.upperHeight - 0.5,
};
Object.assign(window, {
	i2Backend: backend,
	i2UnsupportedBackend: null,
	i2Poses: HALL_POSES,
	i2GlbBytes: glb.byteLength,
	i2Receivers: HALL_RECEIVERS,
	i2SunlitHour: HALL_SUNLIT_HOUR,
	/** Display exposure (`spatial-v1` EV), or `null` for the calibrated response. */
	i2Exposure(ev: number | null) {
		current.expose!(ev);
	},
	/** Apply the Stage reading (Lift, cutaway, Slice) or reset it. */
	i2Reading(on: boolean) {
		current.read!(on ? stageReading : null);
	},
	/** Replace the accepted source in place (an edit or an Undo). */
	i2Show(name: string) {
		current.replace!(runtimeOf(name));
	},
	/** Cold open: a fresh Canvas, ledger and producer on the named source (skylight off: the control). */
	async i2Cold(name: string, host: 'stage' | 'preview', skylight = true) {
		await unmount(current);
		delete (window as { i2Read?: unknown }).i2Read;
		open(name, host, skylight);
	},
});
