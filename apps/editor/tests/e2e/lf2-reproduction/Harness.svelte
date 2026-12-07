<script lang="ts">
	/**
	 * LF2 witness page. Mounts the real `CanvasHost` (product renderer, generation
	 * lifecycle, presenter) with unlit chart content and exposes read/drive hooks on
	 * `window.lf2`. Query: `scene=chart|ink`, `ev=<stops>|calibrated`, `ink=1|0`
	 * (whether editor ink is bound), `surface=stage|preview`, `mode=on-demand|always`.
	 */
	import { onMount } from 'svelte';
	import CanvasHost from '$lib/render/CanvasHost.svelte';
	import type { CanvasRendererState } from '$lib/render/renderer-context';
	import { CALIBRATED_RESPONSE, type DisplayResponse } from '$lib/render/presentation/reproduction';
	import { renderStageSnapshot } from '$lib/authoring/stage/shell/StageSnapshotRenderer.svelte';
	import { Color, Scene, Vector2, Vector4 } from 'three';
	import { buildLit } from './lit';
	import Content from './Content.svelte';
	import {
		buildGroup, INK_LAYER, REGIONS, HOT_VALUES, PATCH_LINEAR, INK_RED, INK_TRANSLUCENT, OCCLUDER_VALUE, FRONT_WORLD_VALUE
	} from './chart';

	const query = new URLSearchParams(location.search);
	const sceneKind = (query.get('scene') ?? 'chart') as 'chart' | 'ink' | 'lit';
	const evParam = query.get('ev') ?? 'calibrated';
	const inkBound = query.get('ink') !== '0';
	const surface = (query.get('surface') ?? 'stage') as 'stage' | 'preview';
	const mode = (query.get('mode') ?? 'on-demand') as 'on-demand' | 'always';

	let response = $state<DisplayResponse>(
		evParam === 'calibrated' ? CALIBRATED_RESPONSE : { kind: 'spatial-v1', exposureEV: Number(evParam) },
	);
	let rendererState: CanvasRendererState | null = null;

	function stats() {
		const presenter = rendererState?.presenter ?? null;
		const info = rendererState?.renderer?.info as unknown as { render: { frame: number; calls: number }; memory: Record<string, number> } | undefined;
		const buffer = rendererState?.renderer?.getDrawingBufferSize(new Vector2()) ?? null;
		return {
			drawingBuffer: buffer === null ? null : [buffer.x, buffer.y],
			samples: (rendererState?.renderer as unknown as { samples?: number } | undefined)?.samples ?? null,
			memory: info === undefined ? null : { ...info.memory },
			calls: info?.render.calls ?? 0,
			dpr: window.devicePixelRatio,
			backend: rendererState?.backend ?? null,
			generation: rendererState?.generation ?? 0,
			frame: info?.render.frame ?? 0,
			presenter: presenter?.stats() ?? null,
		};
	}

	onMount(() => {
		Object.assign(window, {
			lf2: {
				stats,
				setResponse(next: DisplayResponse) {
					response = next;
				},
				/** Render the chart through the real snapshot function and encode it; returns top-down sRGB8 RGBA. */
				async snapshot(ev: number | null) {
					const renderer = rendererState?.renderer;
					const backend = rendererState?.backend;
					if (renderer == null || backend == null) return null;
					const scene = new Scene();
					const lit = sceneKind === 'lit' ? await buildLit(0.01) : null;
					scene.add(lit === null ? buildGroup(0.01, 'chart') : lit.group);
					const request = {
						pose: { eye: [0, 0, 10], target: [0, 0, 0], fovDegrees: (2 * Math.atan(3 / 10) * 180) / Math.PI },
						aspect: 1.6,
						sourceRevision: 'lf2',
					} as never;
					const frame = await renderStageSnapshot(
						renderer as never,
						scene,
						request,
						null,
						null,
						backend,
						null,
						ev === null ? CALIBRATED_RESPONSE : { kind: 'spatial-v1', exposureEV: ev },
					);
					if (frame === null) return null;
					const pixels =
						frame.encoding === 'srgb8'
							? frame.pixels
							: Uint8Array.from(frame.pixels); // linear8: the host encodes; the witness reads Spatial only
					const out = { width: frame.width, height: frame.height, encoding: frame.encoding, pixels: [...pixels] };
					frame.target.dispose();
					lit?.dispose();
					return out;
				},
				/**
				 * Qualify the output-target snapshot: renderer state before and after each
				 * snapshot, the texture ledger after repeated captures, and wall-clock cost.
				 */
				async snapshotAudit(runs: number) {
					const renderer = rendererState?.renderer as unknown as {
						toneMapping: number; toneMappingExposure: number; autoClear: boolean;
						getRenderTarget(): unknown; getOutputRenderTarget(): unknown;
						getViewport(v: Vector4): Vector4; getScissor(v: Vector4): Vector4; getScissorTest(): boolean;
						getClearColor(c: Color): Color; getClearAlpha(): number;
						info: { memory: Record<string, number> };
					} | null | undefined;
					const backend = rendererState?.backend;
					if (renderer == null || backend == null) return null;
					const state = () => ({
						tone: renderer.toneMapping, exposure: renderer.toneMappingExposure, autoClear: renderer.autoClear,
						target: renderer.getRenderTarget() === null ? 'null' : 'set', output: renderer.getOutputRenderTarget() === null ? 'null' : 'set',
						viewport: renderer.getViewport(new Vector4()).toArray(), scissor: renderer.getScissor(new Vector4()).toArray(),
						scissorTest: renderer.getScissorTest(), clear: renderer.getClearColor(new Color()).getHex(), clearAlpha: renderer.getClearAlpha(),
					});
					const scene = new Scene();
					scene.add(buildGroup(0.01, 'chart'));
					const request = { pose: { eye: [0, 0, 10], target: [0, 0, 0], fovDegrees: (2 * Math.atan(3 / 10) * 180) / Math.PI }, aspect: 1.6, sourceRevision: 'lf2' } as never;
					const snap = (ev: number | null) => renderStageSnapshot(renderer as never, scene, request, null, null, backend, null, ev === null ? CALIBRATED_RESPONSE : { kind: 'spatial-v1', exposureEV: ev });
					const rows: unknown[] = [];
					for (const ev of [0, 2, null]) {
						const before = state();
						const frame = await snap(ev);
						const during = state();
						frame?.target.dispose();
						const after = state();
						rows.push({ ev, restored: JSON.stringify(before) === JSON.stringify(after), restoredBeforeDispose: JSON.stringify(before) === JSON.stringify(during), before, after, encoding: frame?.encoding, bytes: frame === null ? 0 : frame.width * frame.height * 4, size: frame === null ? null : [frame.width, frame.height] });
					}
					const textures0 = renderer.info.memory.textures;
					const times: number[] = [];
					for (let i = 0; i < runs; i += 1) {
						const t0 = performance.now();
						const frame = await snap(0);
						times.push(performance.now() - t0);
						frame?.target.dispose();
					}
					await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
					const textures1 = renderer.info.memory.textures;
					times.sort((a, b) => a - b);
					return { rows, runs, textures: [textures0, textures1], medianMs: times[Math.floor(times.length / 2)], p95Ms: times[Math.floor(times.length * 0.95)], maxMs: times[times.length - 1] };
				},
				async loseDevice() {
					const renderer = rendererState?.renderer as unknown as {
						backend: { device?: { destroy(): void }; gl?: WebGL2RenderingContext };
						onDeviceLost: (info: { api: string; message: string; reason: string | null }) => void;
					} | null;
					if (renderer === null) return false;
					const device = renderer.backend.device;
					if (device !== undefined) {
						// Three filters its own `destroyed` loss callback, so a real destroy is
						// followed by the notification the browser would have delivered.
						device.destroy();
						renderer.onDeviceLost({ api: 'WebGPU', message: 'lf2 witness', reason: 'unknown' });
						return 'webgpu';
					}
					renderer.backend.gl?.getExtension('WEBGL_lose_context')?.loseContext();
					return 'webgl2';
				},
				inkLayer: INK_LAYER,
				content: { regions: REGIONS, hot: HOT_VALUES, patch: PATCH_LINEAR, inkRed: INK_RED, inkTranslucent: INK_TRANSLUCENT, occluder: OCCLUDER_VALUE, frontWorld: FRONT_WORLD_VALUE },
			},
			lf2Ready: false,
		});
	});

	function onState(state: CanvasRendererState | null): void {
		rendererState = state;
		(window as unknown as { lf2Ready: boolean }).lf2Ready = state !== null;
	}
</script>

<CanvasHost
	{surface}
	renderMode={mode}
	{response}
	inkLayer={inkBound ? INK_LAYER : null}
	onRendererState={onState}
>
	{#snippet children()}
		<Content scene={sceneKind} />
	{/snippet}
</CanvasHost>
