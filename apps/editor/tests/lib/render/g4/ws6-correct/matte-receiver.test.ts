import { describe, expect, it } from 'vitest';
import { MeshLambertMaterial, MeshStandardMaterial, type Material } from 'three';
import { reflectanceOf } from '$lib/render/diffuse/reflectance';
import { resolveEyeDiffuseRoute } from '$lib/render/g4/eye-walk';
import { surfaceShading } from '$lib/render/transport/shading';

/** The route a production material takes when the retained field exists and no U store does. */
const routeOf = (material: Material) =>
	resolveEyeDiffuseRoute({
		policy: 'gated-hybrid',
		shading: surfaceShading(material, reflectanceOf(material).rho),
		qAvailable: true,
		uAvailable: () => false,
	});

describe('WS6 matte receivers', () => {
	it('gives a Lambert display material no interface lobe, so retained Q serves it', () => {
		const matte = new MeshLambertMaterial({ color: '#f6f3ec' });
		expect(surfaceShading(matte, reflectanceOf(matte).rho).f0).toEqual([0, 0, 0]);
		expect(routeOf(matte)).toEqual({ kind: 'Q', family: 'lambert-uncoupled' });
	});

	it('leaves ordinary dielectric and metallic receivers out of the retained-Q route', () => {
		const dielectric = new MeshStandardMaterial({ color: '#cccccc', roughness: 1 });
		expect(surfaceShading(dielectric, [0.5, 0.5, 0.5]).f0).toEqual([0.04, 0.04, 0.04]);
		expect(routeOf(dielectric)).toMatchObject({
			kind: 'withheld',
			family: 'coupled-dielectric-diffuse',
		});
		expect(routeOf(new MeshStandardMaterial({ color: '#cccccc', metalness: 0.5 }))).toMatchObject({
			kind: 'withheld',
			family: 'coupled-dielectric-diffuse',
			reason: 'u-response-unavailable',
		});
		expect(routeOf(new MeshStandardMaterial({ color: '#cccccc', metalness: 1 }))).toEqual({
			kind: 'no-diffuse',
		});
	});
});
