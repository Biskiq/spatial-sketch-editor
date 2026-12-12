import { describe, expect, it } from 'vitest';
import {
	DataUtils,
	BoxGeometry,
	Mesh,
	MeshBasicMaterial,
	MeshLambertMaterial,
	MeshPhysicalMaterial,
	MeshStandardMaterial,
	Texture,
} from 'three';
// @ts-expect-error three publishes no declaration for its source LUT module.
import { getDFGLUT } from 'three/src/renderers/shaders/DFGLUTData.js';
import { participantReflectance } from '$lib/render/diffuse/binding';
import { DFG_AT_FLUX, interfaceTransmission, reflectanceOf } from '$lib/render/diffuse/reflectance';
import { FLUX_NODES, GRAZING_POWER, GRAZING_SCALE } from '$lib/render/skylight/bounce-material';

describe('D1 production reflectance adapter', () => {
	it('carries three.js DFG LUT exactly at the LF6 flux nodes', () => {
		const data = (getDFGLUT() as { image: { data: Uint16Array } }).image.data;
		const at = (x: number, y: number, c: number) =>
			DataUtils.fromHalfFloat(data[2 * (y * 16 + x) + c]!);
		FLUX_NODES.forEach(([mu], node) => {
			const v = Math.min(15, Math.max(0, mu * 16 - 0.5));
			const y0 = Math.floor(v);
			const t = v - y0;
			for (let x = 0; x < 16; x++)
				for (let c = 0; c < 2; c++)
					expect(DFG_AT_FLUX[node]![2 * x + c]).toBeCloseTo(
						(1 - t) * at(x, y0, c) + t * at(x, Math.min(15, y0 + 1), c),
						5,
					);
		});
	});

	it('derives rho without altering authored colour and labels non-Lambert reads', () => {
		const lambert = reflectanceOf(new MeshLambertMaterial({ color: 0x808080 }));
		const grey = new MeshLambertMaterial({ color: 0x808080 }).color.r;
		expect(lambert).toEqual({ rho: [grey, grey, grey], labels: [] });

		const dielectric = new MeshStandardMaterial({
			color: 0xffffff,
			roughness: 1,
			metalness: 0,
		});
		const plain = reflectanceOf(dielectric);
		expect(plain.labels).toEqual([]);
		expect(plain.rho[0]).toBeGreaterThan(0.9);
		expect(plain.rho[0]).toBeLessThan(0.98);
		expect(dielectric.color.r).toBe(1);

		expect(reflectanceOf(new MeshStandardMaterial({ metalness: 1 })).rho).toEqual([0, 0, 0]);
		expect(reflectanceOf(new MeshStandardMaterial({ metalness: 0.5 })).labels).toContain(
			'metallic',
		);
		expect(reflectanceOf(new MeshStandardMaterial({ map: new Texture() })).labels).toContain(
			'textured-reflectance',
		);
		expect(reflectanceOf(new MeshStandardMaterial({ vertexColors: true })).labels).toContain(
			'vertex-colour',
		);
		expect(reflectanceOf(new MeshStandardMaterial({ emissive: 0xffffff })).labels).toContain(
			'emissive',
		);
		expect(reflectanceOf(new MeshPhysicalMaterial({ transmission: 1 })).labels).toContain(
			'transmissive',
		);
		const sheen = reflectanceOf(new MeshPhysicalMaterial({ sheen: 1 }));
		expect(sheen).toEqual({ rho: [0, 0, 0], labels: ['unqualified-lobe'] });
		expect(reflectanceOf(new MeshBasicMaterial())).toEqual({
			rho: [0, 0, 0],
			labels: ['unlit'],
		});
		const coat = reflectanceOf(new MeshPhysicalMaterial({ clearcoat: 1, roughness: 1 }));
		expect(coat.rho[0]).toBeLessThan(plain.rho[0]);
	});

	it('bounds the declared direct-light interface loss for dielectrics', () => {
		for (const roughness of [0.0525, 0.25, 0.5, 1]) {
			const mean = interfaceTransmission(0.04, 1, roughness);
			for (let step = 0; step <= 20; step++) {
				const mu = step / 20;
				const direct = 1 - (0.04 + 0.96 * GRAZING_SCALE * (1 - mu) ** GRAZING_POWER);
				expect(Math.abs(direct - mean) / direct).toBeLessThan(0.05);
			}
		}
	});

	it('labels a cut-out alpha map: V1 reads red, LF5 coverage reads green', () => {
		const opaque = new MeshStandardMaterial();
		const cutout = new MeshStandardMaterial({ alphaMap: new Texture(), alphaTest: 0.5 });
		const blended = new MeshStandardMaterial({ alphaMap: new Texture(), transparent: true });
		const entries = [opaque, cutout, blended].map((material) => ({
			mesh: new Mesh(new BoxGeometry(), material),
			source: [material],
			uncertain: false,
		}));
		const { table } = participantReflectance(entries as never);
		const labels = new Map(table.map(([uuid, entry]) => [uuid, entry.labels]));
		expect(labels.get(opaque.uuid)).not.toContain('alpha-channel-divergence');
		expect(labels.get(cutout.uuid)).toContain('alpha-channel-divergence');
		expect(labels.get(blended.uuid)).not.toContain('alpha-channel-divergence');
	});
});
