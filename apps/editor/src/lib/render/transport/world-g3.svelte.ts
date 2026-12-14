/**
 * G3 · one view-tile stage per World Canvas, composed with the skylight that
 * owns D1: the tile is requested only once D1's fine level is on screen and
 * closes on that solve, so it lives and dies with the skylight composition.
 */
import { useTask, useThrelte } from '@threlte/core';
import { onDestroy } from 'svelte';
import { Vector2, type Object3D } from 'three';
import { tryUseCanvasRendererState } from '../renderer-context';
import type { D1Settled } from '../skylight/bounce-d1';
import { createG3Stage, type TraceClient } from './stage';

export function provideG3Stage(
	client: TraceClient,
	settled: () => D1Settled | null,
	roots: () => readonly Object3D[],
	paused: () => boolean,
	invalidate: () => void,
) {
	const { scene, camera } = useThrelte();
	const rendererState = tryUseCanvasRendererState();
	const drawingBuffer = new Vector2();
	const stage = createG3Stage({
		client,
		scene: () => (paused() ? null : scene),
		camera: () => camera.current,
		roots,
		settled,
		size: () => {
			const renderer = rendererState?.renderer;
			if (!renderer) return null;
			renderer.getDrawingBufferSize(drawingBuffer);
			return drawingBuffer.x > 0 && drawingBuffer.y > 0 ? [drawingBuffer.x, drawingBuffer.y] : null;
		},
		invalidate,
	});
	useTask(() => stage.frame(), { autoInvalidate: false });
	onDestroy(() => stage.dispose());
	return stage;
}
