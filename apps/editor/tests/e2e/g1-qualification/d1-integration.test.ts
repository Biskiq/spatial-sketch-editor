/**
 * G1 integration witness: the production path from an authored Area and a
 * profiled Point (Scene entity → descriptor → light store → three.js light →
 * `punctualSources`) into D1's settled direct term, compared with the
 * independent G1 estimator on the same V1 scene. The luminous face rides in
 * the captured roots and must neither occlude its own light nor double its
 * flux; a proxy Point on that face is detected by the energy control.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { Group, Scene } from 'three';
import { describe, expect, it } from 'vitest';
import type { SceneLightEntity } from '@portfolio/project-model/scene';
import type { PhotometricTable } from '@portfolio/project-model/photometry';
import { punctualSources } from '$lib/render/diffuse/binding';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
import type { DiffuseLight } from '$lib/render/diffuse/types';
import { estimateDirect, type DirectSource } from '$lib/render/emitters/estimator';
import { typeCProfile } from '$lib/render/emitters/profile';
import { createLightStore } from '$lib/render/resources/light-store';
import { describeSceneLights } from '$lib/render/scene-light-description';
import { createSceneLightRepresentation } from '$lib/render/scene-light-representation';
import { runtimeScene } from '../../lib/render/fixtures/light-parity-cases';
import { card, group, opticalWorld, restingBox } from './world';
import { opticalWorld as d1World } from '../d1-qualification/world';

const HEIGHT = 2;
const PANEL: Extract<SceneLightEntity, { light: 'area' }> = {
	kind: 'light',
	light: 'area',
	id: 'panel',
	name: 'Panel',
	color: '#ffffff',
	width: 0.6,
	height: 0.6,
	flux: { unit: 'lm', value: 1000 },
	castShadow: true,
	position: [0, HEIGHT, 0],
	// Local −Z → world −Y: the face looks down at the floor.
	rotation: [-Math.PI / 2, 0, 0],
};

const TABLE: PhotometricTable = {
	format: 'lm63-type-c',
	vertical: [0, 15, 30, 45, 60, 75, 90],
	horizontal: [0, 90],
	candela: [
		[500, 480, 400, 260, 120, 40, 0],
		[500, 440, 300, 160, 60, 20, 0],
	],
	multiplier: 1,
	license: 'CC0 synthetic',
};

const PENDANT: Extract<SceneLightEntity, { light: 'point' }> = {
	kind: 'light',
	light: 'point',
	id: 'pendant',
	name: 'Pendant',
	color: '#ffffff',
	intensity: 300,
	profile: { table: TABLE },
	castShadow: false,
	position: [3, HEIGHT, 0],
	// Aimed down (local −Z → −Y), its C = 0 plane turned 0.4 rad about that axis.
	rotation: [-Math.PI / 2, 0, 0.4],
};

function realize(entities: SceneLightEntity[]) {
	const representation = createSceneLightRepresentation({ lights: createLightStore() });
	representation.update(describeSceneLights(runtimeScene(entities)));
	return representation;
}

const RECEIVERS = [
	{ name: 'open below panel', position: [0, 0, 1.2] as const },
	{ name: 'beside the box', position: [0.35, 0, 0] as const },
	{ name: 'below the pendant', position: [3.4, 0, 0.3] as const },
];

describe('G1 sources in D1 settled direct light', () => {
	it('matches the independent estimator through the production light path', { timeout: 300_000 }, async () => {
		const lights = realize([PANEL, PENDANT]);
		const floor = card([1.5, 0, 0], [0, 1, 0], [8, 4]);
		const box = restingBox(0, 0, [0.4, 0.4, 0.4]);
		const solids = group(floor, box);
		const lightRoot = new Group();
		lightRoot.add(lights.object3d);
		const world = new Scene();
		world.add(solids, lightRoot);
		world.updateMatrixWorld(true);

		const sources = punctualSources(world);
		expect(sources.labels).toEqual([]);
		const rect = sources.lights.find((light) => light.kind === 'rect') as Extract<
			DiffuseLight,
			{ kind: 'rect' }
		>;
		const point = sources.lights.find((light) => light.kind === 'point') as Extract<
			DiffuseLight,
			{ kind: 'point' }
		>;
		expect(rect.radiance[0]).toBeCloseTo(1000 / (Math.PI * 0.36), 9);
		expect(rect.shadow).toBe(true);
		expect(point.intensity[0]).toBe(300);
		expect(point.profile?.peak).toBe(500);
		// The authored `castShadow: false` reaches D1, so settled transport cannot
		// keep occluding a source whose raster map is off.
		expect(point.shadow).toBe(false);

		// D1 on the captured roots, light face included.
		const d1 = d1World([solids, lightRoot]);
		await d1.install();
		const engine = new DiffuseEngine({ shadowRays: 4096, patch: 1 });
		const result = await engine.update(d1.scene, {
			reflectance: d1.reflectance(),
			sources: { sky: null, lights: sources.lights, key: sources.key },
			receivers: RECEIVERS.map((r) => ({ position: [...r.position], normal: [0, 1, 0] })),
			changes: [],
			gatherRays: 1,
		});
		if (result === 'cancelled') throw new Error('cancelled');

		// The independent G1 estimator on its own capture of the solids only.
		const scene = await opticalWorld([group(card([1.5, 0, 0], [0, 1, 0], [8, 4]), restingBox(0, 0, [0.4, 0.4, 0.4]))]);
		const rectSource: DirectSource = { kind: 'rect', id: 'panel', emitter: rect.emitter, radiance: rect.radiance };
		const pointSource: DirectSource = {
			kind: 'point',
			id: 'pendant',
			position: point.position,
			intensity: point.intensity,
			profile: typeCProfile(TABLE, 500, point.profile!.axes),
		};
		const report: Record<string, unknown> = {};
		RECEIVERS.forEach((r, i) => {
			const receiver = { position: r.position, normal: [0, 1, 0] as const, positionError: 1e-6 };
			const area = estimateDirect(scene, rectSource, receiver, { samples: 16_384, seed: 99, branch: 'plain' });
			const pendant = estimateDirect(scene, pointSource, receiver, { samples: 1, seed: 1 });
			const expected = area.irradiance[0] + pendant.irradiance[0];
			const measured = result.receivers.direct[i * 3]!;
			// D1's 4096 shadow rays against the 16k reference: five combined sigmas.
			const sigma = Math.hypot(area.standardError, area.standardError * 2) + 1e-9;
			report[r.name] = { d1: measured, estimator: expected, open: area.open?.[0] ?? null, sigma };
			expect(Math.abs(measured - expected)).toBeLessThan(5 * sigma + 1e-6 * expected);
		});
		// The open receiver also agrees with the exact polygon irradiance.
		const open = report['open below panel'] as { d1: number; open: number; sigma: number };
		const pendantOnly = (report['open below panel'] as { estimator: number }).estimator - open.open;
		expect(Math.abs(open.d1 - pendantOnly - open.open)).toBeLessThan(5 * open.sigma);
		if (process.env.G1_EVIDENCE) {
			mkdirSync('tests/e2e/g1-qualification/evidence', { recursive: true });
			writeFileSync('tests/e2e/g1-qualification/evidence/d1-integration.json', `${JSON.stringify(report, null, 2)}\n`);
		}
	});

	it('detects a proxy Point duplicating an Area face, and only that', () => {
		const onFace = realize([PANEL, { ...PENDANT, id: 'proxy', position: [0.1, HEIGHT - 0.01, -0.2] }]);
		const elsewhere = realize([PANEL, PENDANT]);
		const scene = (root: Group) => {
			const world = new Scene();
			world.add(root);
			world.updateMatrixWorld(true);
			return world;
		};
		expect(punctualSources(scene(onFace.object3d)).labels).toContain('duplicate-proxy-energy');
		expect(punctualSources(scene(elsewhere.object3d)).labels).not.toContain('duplicate-proxy-energy');
	});

	it('labels an Area whose authored shadow is off as artistic and traces nothing for it', async () => {
		const lights = realize([{ ...PANEL, castShadow: false }]);
		const world = new Scene();
		world.add(lights.object3d);
		world.updateMatrixWorld(true);
		const sources = punctualSources(world);
		expect(sources.labels).toEqual(['artistic-shadow-off']);
		const rect = sources.lights[0] as Extract<DiffuseLight, { kind: 'rect' }>;
		expect(rect.shadow).toBe(false);
	});
});
