/**
 * D1's separable components (sky, direct, first and further reflections) follow
 * the display's pack order, so a resident fine page reads its coarse parent's
 * components resampled exactly like its values. The X1 illumination field reads
 * the components; before this, a page read another chart's trace-order entries.
 */
import { describe, expect, it } from 'vitest';
import { Mesh, PlaneGeometry } from 'three';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import { fieldFromDisplay } from '$lib/render/illumination/display-field';
import {
	chartPosition,
	layoutFromDirectory,
	makeSurfaceDirectory,
	type SurfaceLayout,
} from '$lib/render/skylight/surface-layout';
import type { SurfaceSnapshot } from '$lib/render/skylight/surface-meshes';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { group, lambert } from '../../e2e/d1-qualification/fixtures';
import { opticalWorld } from '../../e2e/d1-qualification/world';

const W = 9;
const H = 4;
const snapshot: SurfaceSnapshot = (() => {
	const [a, b, c, d]: Vec3[] = [
		[0, 0, 0],
		[W, 0, 0],
		[0, H, 0],
		[W, H, 0],
	];
	return {
		triangles: [
			{ a, b, c, coverage: null },
			{ a: c, b, c: d, coverage: null },
		],
		meshes: [{ index: 0, key: 'occurrence-0', charts: [{ triangle: 0, side: 1 }, { triangle: 1, side: 1 }] }],
		provisional: 0,
	};
})();

async function fieldFor(layout: SurfaceLayout) {
	const wall = new Mesh(new PlaneGeometry(W, H), lambert(0.5));
	wall.position.set(W / 2, H / 2, 0);
	const world = opticalWorld([group(wall)]);
	await world.install();
	// A near point light: irradiance varies strongly along the wall.
	const sources: DiffuseSources = {
		sky: null,
		lights: [{ kind: 'point', key: 'lamp', position: [1, 1, 1.2], intensity: [40, 40, 40], decay: 2 }],
		key: 'lamp',
	};
	const engine = new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 8, offset: 0, seed: 4, patch: 0.5, tolerance: 5e-3, maxSweeps: 64 });
	const result = await engine.update(world.scene, {
		reflectance: world.reflectance(),
		sources,
		receivers: [],
		changes: world.take(),
		gatherRays: 256,
		display: { level: 'fine', sites: [], charts: layout, sky: null, components: true },
	});
	if (result === 'cancelled') throw new Error('cancelled');
	return fieldFromDisplay({ product: result.display!, grid: null, sites: [], charts: layout, key: 'lamp', generation: 1, qualified: true, source: 'test' });
}

describe('I2 D1 components with resident pages', () => {
	it('reads a page’s components from its coarse parent, not from another chart', async () => {
		const directory = makeSurfaceDirectory(snapshot, 2);
		const coarse = layoutFromDirectory(directory);
		const paged = layoutFromDirectory(directory, new Map(directory.tiles.slice(0, 3).map((tile, slot) => [tile.key, slot])), 3);
		expect(paged.pages).toHaveLength(3);
		const [reference, field] = [await fieldFor(coarse), await fieldFor(paged)];
		const normal: Vec3 = [0, 0, 1];
		let checked = 0;
		for (const { chart } of paged.pages) {
			const page = paged.charts[chart]!;
			for (const [x, y] of [[0, 0], [page.width - 1, 0], [0, page.height - 1], [page.width >> 1, page.height >> 1]]) {
				const p = chartPosition(page, x!, y!);
				const want = reference.sample(p, normal).direct[0];
				const got = field.sample(p, normal).direct[0];
				expect(want).toBeGreaterThan(0);
				expect(Math.abs(got - want) / want).toBeLessThan(0.05);
				checked++;
			}
		}
		expect(checked).toBe(12);
	}, 60_000);
});
