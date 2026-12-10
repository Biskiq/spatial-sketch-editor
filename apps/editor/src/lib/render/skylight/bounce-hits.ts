/**
 * LF6 hit shading: the reflected radiance at every surface-chart hit, drawn by
 * the hit primitive's own capture lobe.
 *
 * LF5 traces each chart direction to its nearest covered triangle and retains
 * that triangle. Here each hit becomes one point whose shading attributes
 * (position, normal, tangent, UVs, vertex colour) are interpolated from the
 * primitive at the hit, in world space. A unit draws up to `UNIT` points, one
 * output texel each, with each material's hit variant (bounce-material): the
 * same Lambert lobe, Fresnel weight, LF5 direct-sky read and shadowed punctual
 * sources a site capture uses, inside the same capture scope. The radiance is
 * therefore the capture shader's value at the hit itself rather than at a
 * site's texel near it, with no witness search, fill or footprint. Textures are
 * read at their base level: a point has no derivatives, and the chart's
 * quadrature averages many hits.
 *
 * A hit with no reconstructable primitive (an instance-coloured mesh) is left
 * unshaded for the witness path; a hit on an uncertain participant's bounds
 * stand-in is black, as its capture is. An arrival at a face its material
 * does not render is black too (for a one-sided surface it lies inside a
 * solid). Radiance is stored as halves at a running
 * power-of-two scale (`storeHitRadiance`), so a bright surface no site sees
 * keeps its range, and its peak joins the integrator's scale.
 */
import {
	BufferAttribute,
	BufferGeometry,
	Color,
	FloatType,
	PerspectiveCamera,
	Points,
	RenderTarget,
	RGBAFormat,
	type Object3D,
} from 'three';
import { WebGPUCoordinateSystem, type WebGPURenderer } from 'three/webgpu';
import type { Vec3 } from '../atmosphere/types';
import { beginCaptureScope } from '../capture-scope';
import { CAPTURE_RENDER_LAYER, LIFTED_RENDER_LAYER } from '../render-layers';
import {
	beginLinearCapture,
	restoreRenderer,
	saveRenderer,
} from '../resources/local-reflection-capture-basis';
import { beginBounceScene, type BounceCaptureOptions } from './bounce-capture';
import {
	assembleGroup,
	type HitRadiance,
	type HitRange,
	type HitShadingInput,
	planHits,
	storeHitRadiance,
	UNIT,
	UNIT_HEIGHT,
	UNIT_WIDTH,
	type UnitArrays,
} from './bounce-hit-plan';

export {
	assembleGroup,
	hitBarycentric,
	type HitPlan,
	type HitRadiance,
	type HitShadingInput,
	planHits,
	storeHitRadiance,
	UNIT,
	UNSHADED,
} from './bounce-hit-plan';

/** Two float targets: one unit draws while the previous one reads back. */
export const HIT_TARGET_BYTES = 2 * UNIT * 16;
/** Hits assembled between yields, so no main-thread slice runs long. */
const SLICE = 8192;

export type HitShadingStats = {
	hits: number;
	shaded: number;
	black: number;
	unshaded: number;
	units: number;
	groups: number;
	planMs: number;
	assemblyMs: number;
	maxSliceMs: number;
	drawMs: number;
	maxDrawMs: number;
	readbackMs: number;
	/** Peak transient bytes: plan arrays, two units' attributes and both targets. */
	peakBytes: number;
};

export function createHitShader(renderer: WebGPURenderer) {
	const targets = [0, 1].map(
		() =>
			new RenderTarget(UNIT_WIDTH, UNIT_HEIGHT, {
				format: RGBAFormat,
				type: FloatType,
				depthBuffer: false,
			}),
	);
	// Points write their own clip position; the camera only frames lights and
	// shadows (world-fixed) and culls every ordinary mesh behind its near plane.
	const camera = new PerspectiveCamera(1, 1, 1e5, 2e5);
	camera.layers.set(CAPTURE_RENDER_LAYER);
	camera.layers.enable(LIFTED_RENDER_LAYER);
	const native = renderer.coordinateSystem === WebGPUCoordinateSystem;
	const clear = new Color(0);

	function draw(
		target: RenderTarget,
		units: readonly UnitArrays[],
		options: BounceCaptureOptions,
		origin: Vec3,
	) {
		const points: Object3D[] = [];
		for (const { batch, count, arrays } of units) {
			const geometry = new BufferGeometry();
			for (const [name, array] of Object.entries(arrays))
				geometry.setAttribute(name, new BufferAttribute(array, array.length / count));
			const object = new Points(geometry, batch.material);
			object.frustumCulled = false;
			object.receiveShadow = batch.receiveShadow;
			object.castShadow = false;
			object.layers.set(CAPTURE_RENDER_LAYER);
			object.matrixAutoUpdate = false;
			object.matrixWorldAutoUpdate = false;
			points.push(object);
		}
		const saved = saveRenderer(renderer);
		const end = beginCaptureScope(options.owner, 'spatial-skylight-bounce-hits');
		const restore = beginBounceScene(options);
		try {
			for (const object of points) options.scene.add(object);
			beginLinearCapture(renderer);
			renderer.setClearColor(clear, 0);
			renderer.setRenderTarget(target);
			renderer.autoClear = true;
			camera.position.set(...origin);
			camera.coordinateSystem = renderer.coordinateSystem;
			camera.updateProjectionMatrix();
			camera.updateMatrixWorld(true);
			renderer.render(options.scene, camera);
		} finally {
			for (const object of points) options.scene.remove(object);
			restore();
			restoreRenderer(renderer, saved);
			end();
			for (const object of points) (object as Points).geometry.dispose();
		}
	}

	async function shade(
		input: HitShadingInput,
		options: BounceCaptureOptions,
		origin: Vec3,
	): Promise<{ radiance: HitRadiance; stats: HitShadingStats }> {
		const { signal } = options;
		const yieldChunk = options.yieldChunk;
		let start = performance.now();
		const plan = await planHits(input, signal, yieldChunk);
		const stats: HitShadingStats = {
			hits: input.visibility.hits.length,
			shaded: plan.order.length,
			black: plan.black,
			unshaded: plan.unshaded,
			units: 0,
			groups: plan.groups.length,
			planMs: performance.now() - start,
			assemblyMs: 0,
			maxSliceMs: 0,
			drawMs: 0,
			maxDrawMs: 0,
			readbackMs: 0,
			peakBytes: 0,
		};
		const planBytes =
			plan.radiance.byteLength +
			plan.direction.byteLength +
			plan.sample.byteLength +
			plan.order.byteLength +
			4 * plan.direction.length;
		type Pending = {
			units: UnitArrays[];
			base: number;
			bytes: number;
			pixels: Promise<unknown>;
			start: number;
		};
		let pending: Pending | null = null;
		const range: HitRange = { scale: 0, peak: 0 };
		const settle = async ({ units, base, pixels: read, start: began }: Pending) => {
			const pixels = await read;
			stats.readbackMs += performance.now() - began;
			signal.throwIfAborted();
			if (!(pixels instanceof Float32Array) || pixels.length !== 4 * UNIT) {
				throw new Error('Spatial skylight hit shading failed its float readback check');
			}
			let k = 0;
			for (const unit of units) {
				const hits = plan.order.subarray(base + k, base + k + unit.count);
				const invalid = storeHitRadiance(plan.radiance, range, hits, pixels, unit.first);
				stats.shaded -= invalid;
				stats.unshaded += invalid;
				k += unit.count;
			}
		};
		let position = 0;
		let group = 0;
		while (position < plan.order.length) {
			// Fill one unit: slices of SLICE points, group by group.
			const units: UnitArrays[] = [];
			let texel = 0;
			let unitBytes = 0;
			while (texel < UNIT && position < plan.order.length) {
				while (position >= plan.spans[group]![1]) group++;
				const to = Math.min(plan.spans[group]![1], position + SLICE, position + UNIT - texel);
				await yieldChunk();
				signal.throwIfAborted();
				start = performance.now();
				const unit = assembleGroup(plan, input, group, position, to, texel, native);
				const ms = performance.now() - start;
				stats.assemblyMs += ms;
				stats.maxSliceMs = Math.max(stats.maxSliceMs, ms);
				for (const array of Object.values(unit.arrays)) unitBytes += array.byteLength;
				units.push(unit);
				texel += to - position;
				position = to;
			}
			await yieldChunk();
			signal.throwIfAborted();
			start = performance.now();
			const target = targets[stats.units % 2]!;
			draw(target, units, options, origin);
			const ms = performance.now() - start;
			stats.drawMs += ms;
			stats.maxDrawMs = Math.max(stats.maxDrawMs, ms);
			stats.units++;
			// The unit in flight still holds its attributes.
			stats.peakBytes = Math.max(
				stats.peakBytes,
				planBytes + unitBytes + (pending?.bytes ?? 0) + HIT_TARGET_BYTES,
			);
			// The previous unit's readback overlaps this unit's assembly and draw.
			if (pending) await settle(pending);
			pending = {
				units,
				base: position - texel,
				bytes: unitBytes,
				pixels: renderer.readRenderTargetPixelsAsync(target, 0, 0, UNIT_WIDTH, UNIT_HEIGHT),
				start: performance.now(),
			};
		}
		if (pending) await settle(pending);
		const decode = range.scale > 0 ? 1 / range.scale : 1;
		return { radiance: { values: plan.radiance, decode, peak: range.peak }, stats };
	}

	return {
		shade,
		dispose: () => {
			for (const target of targets) target.dispose();
		},
	};
}
