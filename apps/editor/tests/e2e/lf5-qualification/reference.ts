import type { WebGPURenderer } from 'three/webgpu';
import type { SceneGeographicSky } from '@portfolio/project-model/units';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { cachedGeographicOpticalProduct } from '$lib/render/geographic-environment';
import { directions } from '$lib/render/skylight/sampling';
import { createVisibilityCapture } from '$lib/render/skylight/visibility-capture';
import { createVisibilityScene } from '$lib/render/skylight/visibility-scene';
import type { createSpecimen } from './specimen';

type Specimen = ReturnType<typeof createSpecimen>;

function distanceToBlocker(origin: Vec3, ray: Vec3, specimen: Specimen) {
	let nearest = Infinity;
	for (const { part, min, max } of specimen.blockers) {
		if (!part.visible) continue;
		let enters = -Infinity;
		let exits = Infinity;
		for (let i = 0; i < 3; i += 1) {
			const a = (min[i]! - origin[i]!) / ray[i]!;
			const b = (max[i]! - origin[i]!) / ray[i]!;
			enters = Math.max(enters, Math.min(a, b));
			exits = Math.min(exits, Math.max(a, b));
		}
		if (exits < Math.max(0.001, enters)) continue;
		nearest = Math.min(nearest, enters > 0.001 ? enters : exits);
	}
	// The radiometer cards are real drawn planes, so include their finite
	// rectangles in the reference as well. A ray launched on a card skips self-hit.
	for (const card of specimen.patches) {
		if (card.built) continue;
		const axis = card.normal ? 2 : 1;
		const across = card.normal ? 1 : 2;
		const t = (card.point[axis] - origin[axis]) / ray[axis];
		if (!Number.isFinite(t) || t < 0.001 || t >= nearest) continue;
		if (Math.abs(origin[0] + t * ray[0] - card.point[0]) > 0.3) continue;
		if (Math.abs(origin[across] + t * ray[across] - card.point[across]) > 0.3) continue;
		nearest = t;
	}
	return nearest;
}

const LUMINANCE = ([r, g, b]: Vec3) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

export function referencePatches(specimen: Specimen, sky: SceneGeographicSky) {
	const product = cachedGeographicOpticalProduct(sky);
	if (product === undefined) return null;
	const samples = 8192;
	const rotations = [0, 0.543, 0.137];
	return Object.fromEntries(specimen.patches.map((patch) => {
		const values = rotations.map((spin) => {
			let total = 0;
			for (const x of [-0.2, 0, 0.2]) {
				for (const z of [-0.2, 0, 0.2]) {
					const origin: Vec3 = patch.normal
						? [patch.point[0] + x, patch.point[1] + z, patch.point[2]]
						: [patch.point[0] + x, patch.point[1], patch.point[2] + z];
					for (let i = 0; i < samples; i += 1) {
						const u = (i + 0.5) / samples;
						const v = 2 * Math.PI * ((i * 0.618033988749895 + spin) % 1);
						const rad = Math.sqrt(u);
						const ray: Vec3 = patch.normal
							? [rad * Math.cos(v), rad * Math.sin(v), patch.normal[2] * Math.sqrt(1 - u)]
							: [rad * Math.cos(v), Math.sqrt(1 - u), rad * Math.sin(v)];
						if (!Number.isFinite(distanceToBlocker(origin, ray, specimen)))
							total += LUMINANCE(ray[1] < 0 ? product.groundRadiance : product.field.sample(ray));
					}
				}
			}
			return total * Math.PI / (9 * samples);
		});
		return [patch.name, { mean: values.reduce((a, b) => a + b, 0) / values.length,
			repeatRange: Math.max(...values) - Math.min(...values) }];
	}));
}

export async function inspectVisibility(renderer: WebGPURenderer, specimen: Specimen, point: Vec3) {
	const pass = createVisibilityCapture(renderer);
	const scene = createVisibilityScene([specimen.root]);
	const far = 40;
	const { depth, hit } = await pass.capture(point, far, {
		visibility: scene, owner: null, signal: new AbortController().signal,
		yieldChunk: async () => {}, onFace: () => {},
	});
	pass.dispose();
	scene.dispose();
	return Array.from({length: 6}, (_, face) => {
		let missing = 0;
		let extra = 0;
		let relative = 0;
		for (let i = face * 256; i < (face + 1) * 256; i += 1) {
			const distance = distanceToBlocker(point, directions[i]!.direction, specimen);
			if (Number.isFinite(distance) && !hit[i]) missing++;
			if (!Number.isFinite(distance) && hit[i]) extra++;
			if (hit[i] && Number.isFinite(distance)) relative = Math.max(relative, Math.abs(distance - depth[i]! * far));
		}
		return { missing, extra, maxDistanceError: relative };
	});
}
