import { describe, expect, it } from 'vitest';
import { MATERIAL_ROWS, packMaterialsSteps } from '$lib/render/gpu-view/material-pack';
import { packPhotonMaterialsSteps } from '$lib/render/gpu-photons/photon-pack';
import { drainSteps } from '$lib/render/optics/cooperative';
import type { OpticalMaterial, SurfaceShading } from '$lib/render/optics/types';

const brass: SurfaceShading = {
	rho: [0, 0, 0],
	f0: [0.9, 0.8, 0.5],
	roughness: 0.3,
	metalness: 1,
	emission: [0, 0, 0],
	labels: ['polished'],
};
const materials = () => [{ id: 'm', surface: { kind: 'opaque' } } as unknown as OpticalMaterial];

describe('the material records of a World', () => {
	it('are packed once for the view and for photons, who add to a copy', () => {
		const own = materials();
		const view = drainSteps(packMaterialsSteps(own, new Map([['m', brass]])));
		const before = view.slice();
		const photons = drainSteps(packPhotonMaterialsSteps(own, new Map([['m', { ...brass }]])))!;
		expect(drainSteps(packMaterialsSteps(own, new Map([['m', { ...brass }]])))).toBe(view);
		expect(view).toEqual(before);
		const last = 4 * (MATERIAL_ROWS - 1);
		expect(photons.rows.slice(0, last)).toEqual(view.slice(0, last));
		expect(photons.rows[last]).toBeGreaterThan(0);
	});

	it('are packed anew for another look', () => {
		const own = materials();
		const view = drainSteps(packMaterialsSteps(own, new Map([['m', brass]])));
		const duller = drainSteps(packMaterialsSteps(own, new Map([['m', { ...brass, roughness: 0.6 }]])));
		expect(duller).not.toBe(view);
		expect([view[3], duller[3]]).toEqual([Math.fround(0.3), Math.fround(0.6)]);
	});
});
