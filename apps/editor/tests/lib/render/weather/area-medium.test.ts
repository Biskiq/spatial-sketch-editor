/**
 * E2/G1 integration: a finite Area's contribution to local medium in-scatter.
 *
 * The production `incidentSource` samples the rectangle uniformly by area with
 * the shared G1 sampler, traces one finite V1 segment per sample and applies
 * that segment's medium transmittance. The independent reference is the same
 * integral by direct quadrature with 256 × 256 area samples. No punctual substitute
 * exists: the rectangle's own size, orientation and distance set the weight.
 *
 * Overlapping media are qualified together, and the authored Area shadow policy
 * is checked off and on. The default 8-sample grid is a complete 2 × 4 cover, so
 * a blocker over any emitter cell is sampled. A profiled Point shares the medium
 * path and keeps its Type C factor exactly once.
 */
import { describe, expect, it } from 'vitest';
import { Mesh, BoxGeometry, MeshStandardMaterial } from 'three';
import type { FogVolume } from '@portfolio/project-model/units';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { OpticalScene } from '$lib/render/optics/scene';
import { pointAttenuation } from '$lib/render/diffuse/sources';
import type { DiffuseLight } from '$lib/render/diffuse/types';
import { sampleEmitter } from '$lib/render/emitters/sampling';
import { rectFromFrame } from '$lib/render/emitters/sampling';
import { fogDepth } from '$lib/render/weather/bounds';
import { hg, dot } from '$lib/render/weather/clouds';
import { incidentSource, visibility, type MediumWorld } from '$lib/render/weather/media';

type Vec3 = readonly [number, number, number];
const white: Vec3 = [1, 1, 1];

async function fixture(boxes: number[][]) {
	const roots = boxes.map(([x, y, z, w, h, d], index) => {
		const mesh = new Mesh(new BoxGeometry(w, h, d), new MeshStandardMaterial());
		mesh.uuid = `area-medium-${index}`;
		mesh.position.set(x, y, z);
		mesh.updateMatrixWorld();
		return mesh;
	});
	const update = await createOpticalCapture()(
		roots,
		{ project: 'area-medium', source: 1, assets: 0, acceptance: 1 },
		null,
	);
	const scene = new OpticalScene();
	expect(scene.install(update.update).status).toBe('installed');
	return scene;
}

const panel: Extract<DiffuseLight, { kind: 'rect' }> = {
	kind: 'rect',
	key: 'panel',
	emitter: rectFromFrame([0, 2, 2.5], [1, 0, 0], [0, 0, -1], 1.2, 0.6),
	radiance: [120, 90, 60],
	shadow: true,
};
const near: FogVolume = {
	id: 'near',
	center: [0, 0.8, 2.5],
	halfSize: [2, 1.1, 2],
	density: 0.45,
	albedo: [0.9, 0.7, 0.5],
	g: 0.55,
	yaw: 0,
};
const far: FogVolume = {
	id: 'far',
	center: [0.4, 0.7, 2.6],
	halfSize: [1.6, 0.9, 1.5],
	density: 0.25,
	albedo: [0.3, 0.5, 0.9],
	g: -0.2,
	yaw: 0.35,
};
const p: Vec3 = [0, 0.5, 2.5];
const view: Vec3 = [0, 0, 1];

/** Direct quadrature of the same finite-area in-scatter integral. */
function reference(
	world: MediumWorld,
	active: readonly FogVolume[],
	samples: number,
	shadow: boolean,
) {
	const total = [0, 0, 0];
	for (let y = 0; y < samples; y++)
		for (let x = 0; x < samples; x++) {
			const sample = sampleEmitter(
				panel.emitter,
				p,
				(x + 0.5) / samples,
				(y + 0.5) / samples,
			);
			if (sample === null) continue;
			const t = shadow
				? visibility(world.scene, p, sample.direction, sample.point)
				: white;
			const beer = Math.exp(-fogDepth(world.volumes, p, sample.direction, sample.distance));
			const scale = sample.cosLight / (sample.distance * sample.distance * sample.pdfArea);
			for (const volume of active) {
				const phase = hg(volume.g, dot(sample.direction, view));
				for (let c = 0; c < 3; c++)
					total[c]! +=
						volume.density *
						scale *
						beer *
						phase *
						volume.albedo[c]! *
						t[c]! *
						panel.radiance[c]!;
			}
		}
	return total.map((v) => v / (samples * samples));
}

describe('E2/G1 finite Area in local media', () => {
	it('matches direct quadrature with finite V1 and medium transmittance', async () => {
		const scene = await fixture([]);
		const world: MediumWorld = {
			scene,
			volumes: [near, far],
			lights: [panel],
			diffuse: [0, 0, 0],
			areaSamples: 8,
		};
		const measured = incidentSource(world, [near, far], p, [view])[0]!;
		const exact = reference(world, [near, far], 256, true);
		const relative = Math.max(
			...measured.map((v, c) => Math.abs(v - exact[c]!) / Math.max(exact[c]!, 1e-12)),
		);
		expect(relative).toBeLessThan(0.03);
		// Both overlapping media contributed, and the far one is not a copy.
		expect(measured[0]).toBeGreaterThan(0);
		expect(measured[0]).not.toBeCloseTo(measured[2]!, 3);
	});

	it('follows the authored shadow policy around a finite V1 blocker', async () => {
		const scene = await fixture([[0.4, 1.35, 2.5, 0.5, 0.05, 2]]);
		const base = {
			scene,
			volumes: [near],
			diffuse: [0, 0, 0],
			areaSamples: 64,
		} satisfies Omit<MediumWorld, 'lights'>;
		const shadowed = incidentSource(
			{ ...base, lights: [panel] },
			[near],
			p,
			[view],
		)[0]!;
		const open = incidentSource(
			{ ...base, lights: [{ ...panel, shadow: false }] },
			[near],
			p,
			[view],
		)[0]!;
		const shadowRef = reference(
			{ ...base, lights: [panel] },
			[near],
			256,
			true,
		);
		const openRef = reference(
			{ ...base, lights: [{ ...panel, shadow: false }] },
			[near],
			256,
			false,
		);
		expect(shadowed[0]!).toBeGreaterThan(0);
		expect(shadowed[0]!).toBeLessThan(0.9 * open[0]!);
		expect(open[0]!).toBeGreaterThan(0);
		// A finite-area penumbra edge: the 64-sample grid and the independent
		// 256² quadrature differ by the clipped emitter fraction, not by policy.
		expect(Math.abs(shadowed[0]! / shadowRef[0]! - 1)).toBeLessThan(0.06);
		expect(Math.abs(open[0]! / openRef[0]! - 1)).toBeLessThan(0.03);
	});

	it('covers the default 8-sample grid around a finite V1 blocker', async () => {
		// The blocker covers the emitter corner that an incomplete 3 × 3 grid
		// omitted entirely (u and v above 2/3). A complete 2 × 4 grid samples it.
		const scene = await fixture([[0.227, 1.35, 2.387, 0.3, 0.05, 0.16]]);
		const world: MediumWorld = {
			scene,
			volumes: [near],
			lights: [panel],
			diffuse: [0, 0, 0],
		};
		const openWorld: MediumWorld = { ...world, lights: [{ ...panel, shadow: false }] };
		const shadowed = incidentSource(world, [near], p, [view])[0]!;
		const open = incidentSource(openWorld, [near], p, [view])[0]!;
		const shadowRef = reference(world, [near], 256, true);
		const openRef = reference(openWorld, [near], 256, false);
		const shadowRel = Math.abs(shadowed[0]! / shadowRef[0]! - 1);
		const openRel = Math.abs(open[0]! / openRef[0]! - 1);
		expect(shadowed[0]!).toBeGreaterThan(0);
		expect(shadowed[0]!).toBeLessThan(0.9 * open[0]!);
		expect(shadowRel).toBeLessThan(0.15);
		expect(openRel).toBeLessThan(0.03);
	});

	it('keeps a profiled Point Type C factor in the same medium path', async () => {
		const scene = await fixture([]);
		const profile: Extract<DiffuseLight, { kind: 'point' }> = {
			kind: 'point',
			key: 'lamp',
			position: [0.3, 2, 2.5],
			intensity: [40, 40, 40],
			decay: 2,
			range: 0,
			shadow: false,
			profile: {
				table: {
					format: 'lm63-type-c',
					vertical: [0, 90, 180],
					horizontal: [0, 90],
					candela: [
						[100, 40, 5],
						[80, 20, 2],
					],
					multiplier: 1,
					license: 'CC0 synthetic',
				},
				peak: 100,
				axes: [
					[1, 0, 0],
					[0, 0, -1],
					[0, 1, 0],
				],
				digest: 'area-medium',
				integral: 1,
			},
		};
		const plain = { ...profile, profile: undefined, key: 'plain' } as DiffuseLight;
		const world = (light: DiffuseLight): MediumWorld => ({
			scene,
			volumes: [near],
			lights: [light],
			diffuse: [0, 0, 0],
		});
		const profiled = incidentSource(world(profile), [near], p, [view])[0]!;
		const plainValue = incidentSource(world(plain), [near], p, [view])[0]!;
		const to: Vec3 = [profile.position[0] - p[0], profile.position[1] - p[1], profile.position[2] - p[2]];
		const len = Math.hypot(...to);
		const direction: Vec3 = [to[0]! / len, to[1]! / len, to[2]! / len];
		const expected =
			near.density *
			pointAttenuation(profile, len, direction) *
			Math.exp(-fogDepth([near], p, direction, len)) *
			hg(near.g, dot(direction, view)) *
			near.albedo[0]! *
			profile.intensity[0]!;
		// The plain Path has no profile, so the two differ; the profiled value is
		// the frozen formula above, with h/peak applied once.
		expect(profiled[0]).not.toBeCloseTo(plainValue[0]!, 3);
		expect(Math.abs(profiled[0]! / expected - 1)).toBeLessThan(1e-12);
	});
});
