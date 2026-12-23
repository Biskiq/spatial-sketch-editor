/** Every albedo table a surface reads while tracing is built by its preparation. */
import { describe, expect, it } from 'vitest';
import {
	clearCraftAlbedoTables,
	craftAlbedoTableCount,
} from '../../../../../../packages/project-model/src/materials/craft-albedo';
import type { SurfaceShading } from '$lib/render/optics/types';
import { computeOpaqueDirectionalAlbedo } from '$lib/render/g4/forward-walk-handlers';
import { diffuseClosureScale, prepareSurfaceAlbedoSteps } from '$lib/render/transport/surface';

const base: SurfaceShading = {
	rho: [0.4, 0.3, 0.2],
	f0: [0.04, 0.04, 0.04],
	roughness: 0.37,
	metalness: 0,
	emission: [0, 0, 0],
	labels: [],
};

const surfaces: readonly (readonly [string, SurfaceShading])[] = [
	['dielectric', base],
	['partial metal', { ...base, metalness: 0.5 }],
	['metal', { ...base, metalness: 1, f0: [0.9, 0.8, 0.7] }],
	['brushed partial metal', { ...base, metalness: 0.5, anisotropy: 0.6 }],
	['coated', { ...base, clearcoat: 1, clearcoatRoughness: 0.1 }],
	['cloth', { ...base, sheen: [0.5, 0.5, 0.5], sheenRoughness: 0.7 }],
];

describe('surface albedo tables', () => {
	it.each(surfaces)('%s: tracing builds no table after preparation', (_, surface) => {
		clearCraftAlbedoTables();
		for (const _step of prepareSurfaceAlbedoSteps(surface));
		const prepared = craftAlbedoTableCount();
		for (const wo of [[0, 0, 1], [0.6, 0, 0.8], [0.1, 0.99, 0.0995]] as const) {
			computeOpaqueDirectionalAlbedo(surface, wo, null);
			if (surface.metalness < 1) diffuseClosureScale(surface, wo);
		}
		expect(craftAlbedoTableCount()).toBe(prepared);
	});
});
