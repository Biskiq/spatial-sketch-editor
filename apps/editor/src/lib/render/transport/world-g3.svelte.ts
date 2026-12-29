/**
 * G3 · one view-tile stage per World Canvas, composed with the skylight that
 * owns D1. Under a geographic sky it closes on D1's settled fine level; under
 * a non-geographic punctual World (`sky === null` or `preset === 'studio'`) it
 * consumes the existing `punctualSources` and `participantReflectance`
 * contracts directly; stylized non-geographic skies with no physical sky field
 * are explicitly withheld.
 */
import { perfMarksEnabled, perfResult } from '$lib/platform/perf-marks';
import { isGeographicSky, type SceneSkySource } from '@portfolio/project-model/units';
import { useTask, useThrelte } from '@threlte/core';
import { onDestroy } from 'svelte';
import { Vector2, type Object3D } from 'three';
import { webgpuDevice } from '../renderer-backend';
import { tryUseCanvasRendererState } from '../renderer-context';
import type { D1Settled } from '../skylight/bounce-d1';
import type { Epoch } from '../optics/types';
import type { TracePass } from './host';
import type { CausticStageRequest, CausticStageSource } from '../g4/publication-binding';
import { createDisplayDenoiser } from './display-denoiser';
import { createG3Stage, type G3LightInputs, type TraceClient } from './stage';
import { nonGeoRouteAvailable, resolveNonGeoLighting } from './non-geo-lighting';
import type { TransportShadingMemo } from './shading';

export function provideG3Stage(
	client: TraceClient,
	settled: () => D1Settled | null,
	roots: () => readonly Object3D[],
	paused: () => boolean,
	invalidate: () => void,
	readSky?: () => SceneSkySource | null,
	caustic?: CausticStageSource,
	onPassObserved?: (pass: TracePass, epoch: Epoch) => void,
	shadingMemo?: TransportShadingMemo,
	onCaustic?: (request: CausticStageRequest | null) => void,
	drawnOnly?: () => boolean,
	wantsReadback?: () => boolean,
) {
	const { scene, camera } = useThrelte();
	const rendererState = tryUseCanvasRendererState();
	const drawingBuffer = new Vector2();
	let nonGeoSerial = 0;
	let lastNonGeoKey = '';
	let cachedNonGeo: G3LightInputs | null = null;

	function withheld(): string | null {
		if (!readSky) return null;
		const sky = readSky();
		if (sky === null || isGeographicSky(sky) || sky.preset === 'studio') return null;
		return 'unsupported-non-geographic-sky';
	}

	function resolveInputs(): G3LightInputs | null {
		const d1 = settled();
		if (d1) return d1;
		if (!readSky) return null;
		if (!nonGeoRouteAvailable(readSky())) return null;
		const lighting = resolveNonGeoLighting(scene, roots());
		if (!lighting) return null;
		if (lighting.key !== lastNonGeoKey || !cachedNonGeo) {
			lastNonGeoKey = lighting.key;
			cachedNonGeo = {
				serial: --nonGeoSerial,
				sources: lighting.sources,
				reflectance: lighting.reflectance,
				labels: [...lighting.labels],
				closure: false,
			};
		}
		return cachedNonGeo;
	}

	const stage = createG3Stage({
		client,
		scene: () => (paused() ? null : scene),
		...(drawnOnly ? { drawnOnly } : {}),
		camera: () => camera.current,
		roots,
		settled: resolveInputs,
		withheld,
		...(shadingMemo ? { shadingMemo } : {}),
		renderer: () => rendererState?.renderer ?? null,
		denoiser: createDisplayDenoiser({
			device: () => (rendererState?.renderer ? webgpuDevice(rendererState.renderer) : null),
			capacity: () => rendererState?.opticalCapacity ?? null,
			owner: `display-denoiser:${caustic?.surface ?? 'stage'}`,
			...(client.gpuGroup ? { group: client.gpuGroup } : {}),
			...(client.residentPass ? { residentTextures: client.residentPass } : {}),
		}),
		size: () => {
			const renderer = rendererState?.renderer;
			if (!renderer) return null;
			renderer.getDrawingBufferSize(drawingBuffer);
			return drawingBuffer.x > 0 && drawingBuffer.y > 0 ? [drawingBuffer.x, drawingBuffer.y] : null;
		},
		onPass: (pass, epoch) => {
			onPassObserved?.(pass, epoch);
			if (!perfMarksEnabled()) return;
			perfResult('g3:pass', {
				backend: rendererState?.backend ?? 'unknown',
				width: pass.width,
				height: pass.height,
				spp: pass.spp,
				owned: pass.owned,
				unresolved: pass.unresolved,
				final: pass.final,
				closure: pass.closure,
				closures: pass.stats.closures,
				labels: pass.labels,
				...(pass.g4 ? { g4: { qualified: pass.g4.qualified, labels: pass.g4.labels } } : {}),
			});
		},
		...(caustic
			? {
					caustic: {
						surface: caustic.surface ?? 'stage',
						...(rendererState?.opticalCapacity ? { capacity: rendererState.opticalCapacity } : {}),
						read: caustic.read,
						...(caustic.updating ? { updating: caustic.updating } : {}),
						...(caustic.onOutcome ? { onOutcome: caustic.onOutcome } : {}),
					},
				}
			: {}),
		invalidate,
		...(onCaustic ? { onCaustic } : {}),
		...(wantsReadback ? { wantsReadback } : {}),
	});
	useTask(() => stage.frame(), { autoInvalidate: false });
	onDestroy(() => stage.dispose());
	return stage;
}
