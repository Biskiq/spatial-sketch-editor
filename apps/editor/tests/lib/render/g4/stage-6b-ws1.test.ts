/**
 * Stage 6b WS1 · dielectric partition witnesses.
 *
 * Independent references are evaluated in this file (closed-form Fresnel,
 * Beer–Lambert, Snell critical angle and series optics), never by calling the
 * production chord helper. These are CPU contract and production-pipeline
 * witnesses; they do not replace the mounted WS0 qualification evidence.
 */
import { rehydrateSkyRadianceMap } from '$lib/render/atmosphere/spectral/field';
import { evaluateForwardSkyField } from '$lib/render/g4/forward-emission';
import { describe, expect, it } from 'vitest';
import {
	BackSide,
	BoxGeometry,
	DoubleSide,
	ExtrudeGeometry,
	Group,
	Mesh,
	MeshBasicMaterial,
	MeshLambertMaterial,
	MeshStandardMaterial,
	PlaneGeometry,
	Shape,
	ShapeGeometry,
	SphereGeometry,
} from 'three';
import {
	queryOpticalScene,
	dielectricSceneSignature,
	orderCoincidentDielectricHits,
} from '$lib/render/optics/query';
import type { OpticalScene } from '$lib/render/optics/scene';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import type { OpticalSolidDescriptor } from '$lib/render/resources/material-descriptor';
import { solidMedium } from '$lib/render/optical/solid-medium';
import { createDiffuseHost, type DiffuseJob } from '$lib/render/diffuse/host';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import { opticalWorld } from '../diffuse/world';
import { lambert, uniformSky } from '../diffuse/fixtures';
import { castShadow, emptyShadow, addDirect } from '$lib/render/diffuse/sources';
import { castDirectSample, emptyDirectRow, directCorrection, settledDirect } from '$lib/render/diffuse/direct';
import { classify, emptyRow, chordWeight } from '$lib/render/diffuse/exchange';
import { compressGather } from '$lib/render/diffuse/gather';
import { buildOperator } from '$lib/render/diffuse/operator';
import { G4_OWNED_SKY, type DiffuseLight } from '$lib/render/diffuse/types';
import {
	causticSourceCandidates,
	scanCausticCasters,
	forwardSkyFieldFromInput,
} from '$lib/render/g4/caustic-producer';
import { skySplit } from '$lib/render/g4/receiver-gather';
import { admitForwardSources } from '$lib/render/g4/forward-source-admission';
import {
	classifyRetainedGains,
	relightSourceDescriptorsFromAdmitted,
} from '$lib/render/g4/relightable-store';
import type { Epoch } from '$lib/render/optics/types';
import { mirrorScene, opaqueShading, SUN_E } from './stage-6a-fixtures';
import { produceCaustic, type CausticJob } from '$lib/render/g4/caustic-producer';
import { createCausticController } from '$lib/render/g4/caustic-controller';
import { scatterForwardSheet } from '$lib/render/g4/forward-scattering';
import { PRODUCTION_DIFFUSE_OPTIONS } from '$lib/render/skylight/bounce-d1';
import { participants } from '$lib/render/skylight/participants';
import { tagCaptureQuiet } from '$lib/render/resources/capture-fallback';

const GLASS: OpticalSolidDescriptor = {
	transmittance: [0.8, 0.9, 1],
	distance: 1,
	refraction: { kind: 'constant', ior: 1.5 },
	roughness: 0,
};

/** Unpolarized Fresnel reflectance at an interface, written independently. */
function fresnel(cosI: number, n1: number, n2: number): number {
	const sinT2 = (n1 / n2) ** 2 * (1 - cosI * cosI);
	if (sinT2 >= 1) return 1;
	const cosT = Math.sqrt(1 - sinT2);
	const rs = (n1 * cosI - n2 * cosT) / (n1 * cosI + n2 * cosT);
	const rp = (n2 * cosI - n1 * cosT) / (n2 * cosI + n1 * cosT);
	return (rs * rs + rp * rp) / 2;
}

const setUuid = (material: object, uuid: string) => {
	(material as { uuid: string }).uuid = uuid;
};

async function glassScene(
	recipe: OpticalSolidDescriptor = GLASS,
	box: [number, number, number] = [0.4, 2, 2],
) {
	const glass = createOpticalSolidMaterial(recipe);
	setUuid(glass, 'ws1-glass');
	const slab = new Mesh(new BoxGeometry(...box), glass);
	slab.uuid = 'ws1-slab';
	const world = opticalWorld([slab]);
	await world.install();
	return { world, slab, glass, scene: world.scene };
}

const ORIGIN: [number, number, number] = [-2, 0.73, 0.41];
const ray = {
	kind: 'incident' as const,
	ray: { origin: ORIGIN, direction: [1, 0, 0] as [number, number, number], mip: 0 as const, blockBackfaces: true },
};

describe('Stage 6b WS1a · query policies and definite G4-owned zero', () => {
	it('keeps the default refusal, returns a qualified tagged zero for g4-owned-zero, and traverses under chord', async () => {
		const { scene, glass } = await glassScene();
		const refused = queryOpticalScene(scene, ray);
		expect(refused).toMatchObject({ status: 'uncertain', reason: 'refracted-path-required' });

		const zero = queryOpticalScene(scene, { ...ray, dielectrics: 'g4-owned-zero' });
		if (zero.status !== 'incident') throw new Error('expected qualified incident');
		expect(zero.termination).toBe('surface');
		expect(zero.hit?.mediumInterface.kind).toBe('dielectric');
		expect(zero.transmission).toEqual([0, 0, 0]);
		expect(zero.dielectric).toMatchObject({ policy: 'g4-owned-zero', crossings: 1, g4Owned: true });
		expect(zero.dielectric?.caster).toContain(glass.userData.biskiqOpticalSolid.key);

		const chord = queryOpticalScene(scene, { ...ray, dielectrics: 'chord' });
		if (chord.status !== 'incident') throw new Error('expected qualified incident');
		expect(chord.termination).toBe('environment');
		expect(chord.dielectric).toMatchObject({ policy: 'chord', crossings: 2 });
		expect(chord.dielectric?.media).toHaveLength(1);
		expect(chord.dielectric?.media[0]).toContain(glass.userData.biskiqOpticalSolid.key);
		expect(chord.dielectric?.tir).toBe(false);
		// Independent series optics: two normal interfaces and Beer over 0.4 m.
		const f = fresnel(1, 1.5, 1); // entry; exit is the reciprocal interface with the same reflectance
		const expected = [0, 1, 2].map(
			(k) => (1 - f) ** 2 * GLASS.transmittance[k]! ** (0.4 / GLASS.distance),
		);
		for (let k = 0; k < 3; k++) expect(chord.transmission[k]).toBeCloseTo(expected[k]!, 7);
	});

	it('matches an independent oblique-incidence reference (Snell, Fresnel, chord Beer)', async () => {
		const { glass } = await glassScene();
		const glassMat = createOpticalSolidMaterial(GLASS);
		setUuid(glassMat, 'ws1-oblique-glass');
		const slab = new Mesh(new BoxGeometry(0.4, 4, 4), glassMat);
		slab.rotation.y = Math.PI / 6;
		const world = opticalWorld([slab]);
		await world.install();
		const result = queryOpticalScene(world.scene, { ...ray, dielectrics: 'chord' });
		if (result.status !== 'incident') throw new Error('expected qualified incident');
		const cosI = Math.cos(Math.PI / 6);
		// Snell-corrected chord: entry air→glass at 30° external; inside the glass
		// the refracted cosine is cosT, which drives exit Fresnel and the
		// refracted Beer path length (slab thickness / cosT).
		const sinT2 = (1 - cosI * cosI) / (1.5 * 1.5);
		const cosT = Math.sqrt(1 - sinT2);
		const fEntry = fresnel(cosI, 1, 1.5);
		const fExit = fresnel(cosT, 1.5, 1);
		const chordLength = 0.4 / cosT;
		for (let k = 0; k < 3; k++) {
			const expected =
				(1 - fEntry) * (1 - fExit) * GLASS.transmittance[k]! ** (chordLength / GLASS.distance);
			expect(result.transmission[k]!).toBeCloseTo(expected, 7);
		}
		expect(glass).toBeDefined();
	});

	it('never fakes exit TIR on a parallel slab: diffuse hemispherical T is ~0.835', async () => {
		const { scene } = await glassScene({ ...GLASS, transmittance: [1, 1, 1] });
		// Integrate the two-interface Snell/Schlick-free Fresnel chord over a
		// Lambertian incident hemisphere (2 μ dμ). Every external angle exits
		// below the internal critical angle, so no sample is TIR-forced.
		let transmitted = 0;
		const n = 200_000;
		for (let i = 0; i < n; i++) {
			const cosine = (i + 0.5) / n;
			const cosT = Math.sqrt(1 - (1 - cosine * cosine) / (1.5 * 1.5));
			transmitted += (2 * cosine * (1 - fresnel(cosine, 1, 1.5)) * (1 - fresnel(cosT, 1.5, 1))) / n;
		}
		expect(transmitted).toBeGreaterThan(0.83);
		expect(transmitted).toBeLessThan(0.84);
		// A grazing external ray (external cosine 0.2588) must still pass the
		// slab: no fake exit TIR.
		const grazingBox = await glassScene({ ...GLASS, transmittance: [1, 1, 1] }, [0.4, 20, 4]);
		const cosI = Math.cos((15 * Math.PI) / 180);
		const sinI = Math.sin((15 * Math.PI) / 180);
		const grazing = queryOpticalScene(grazingBox.scene, {
			kind: 'incident',
			ray: {
				origin: [-2, 0, 0],
				direction: [cosI, sinI, 0],
				mip: 0,
				blockBackfaces: true,
			},
			dielectrics: 'chord',
		});
		if (grazing.status !== 'incident') throw new Error('expected qualified incident');
		expect(grazing.dielectric?.tir).toBe(false);
		expect(grazing.transmission[0]!).toBeGreaterThan(0);
		const cosT = Math.sqrt(1 - (sinI / 1.5) ** 2);
		expect(grazing.transmission[0]!).toBeCloseTo(
			(1 - fresnel(Math.abs(cosI), 1, 1.5)) * (1 - fresnel(cosT, 1.5, 1)),
			6,
		);
	});

	it('orders coincident dielectric boundaries deterministically: innermost exit before outer exit before entry', () => {
		const hit = (instancePath: string, side: 'front' | 'back', sourceTriangle = 0) =>
			({
				instancePath,
				side,
				groupIndex: 0,
				materialIndex: 0,
				sourceTriangle,
			}) as unknown as import('$lib/render/optics/types').OpticalHit;
		// Touching stack, reverse BVH order and nested active frames.
		const ordered = orderCoincidentDielectricHits(
			[hit('B', 'front'), hit('outer', 'back', 7), hit('inner', 'back', 2), hit('A', 'back')],
			['outer', 'inner'],
		);
		expect(ordered.map((entry) => `${entry.instancePath}:${entry.side}`)).toEqual([
			'inner:back',
			'outer:back',
			'A:back',
			'B:front',
		]);
		// Same side and no stack depth is a pure path/face order, independent of input.
		const entries = orderCoincidentDielectricHits(
			[hit('b', 'front', 3), hit('a', 'front', 2), hit('a', 'front', 1)],
			[],
		);
		expect(entries.map((entry) => `${entry.instancePath}:${entry.sourceTriangle}`)).toEqual([
			'a:1',
			'a:2',
			'b:3',
		]);
	});

	it('uses occurrence-keyed media for two identical solids in series', async () => {
		const glass = createOpticalSolidMaterial(GLASS);
		setUuid(glass, 'ws1-series-glass');
		const a = new Mesh(new BoxGeometry(0.4, 2, 2), glass);
		a.uuid = 'glass-a';
		a.position.x = -0.5;
		const b = new Mesh(new BoxGeometry(0.4, 2, 2), glass);
		b.uuid = 'glass-b';
		b.position.x = 0.5;
		const world = opticalWorld([a, b]);
		await world.install();
		const result = queryOpticalScene(world.scene, { ...ray, dielectrics: 'chord' });
		if (result.status !== 'incident') throw new Error('expected qualified incident');
		expect(result.dielectric?.crossings).toBe(4);
		expect(result.dielectric?.media).toHaveLength(2);
		expect(result.dielectric?.media[0]).not.toBe(result.dielectric?.media[1]);
		expect(new Set(result.dielectric?.media).size).toBe(2);
		expect(result.dielectric?.media.every((entry) => entry.includes('#'))).toBe(true);
		const f = fresnel(1, 1.5, 1);
		for (let k = 0; k < 3; k++) {
			const expected = (1 - f) ** 4 * GLASS.transmittance[k]! ** (0.8 / GLASS.distance);
			expect(result.transmission[k]!).toBeCloseTo(expected, 6);
		}
	});

	it('W5b TIR prism: exit-face total internal reflection gives zero straight transmission', async () => {
		const glass = createOpticalSolidMaterial({ ...GLASS, transmittance: [1, 1, 1] });
		setUuid(glass, 'ws1-prism-glass');
		const shape = new Shape();
		shape.moveTo(-0.5, -0.5);
		shape.lineTo(0.5, -0.5);
		shape.lineTo(-0.5, 0.5);
		shape.closePath();
		const geometry = new ExtrudeGeometry(shape, { depth: 0.8, bevelEnabled: false });
		geometry.translate(0, 0, -0.4);
		const prism = new Mesh(geometry, glass);
		prism.uuid = 'ws1-prism';
		const world = opticalWorld([prism]);
		await world.install();
		const result = queryOpticalScene(world.scene, {
			kind: 'incident',
			ray: {
				origin: [-2, -0.1, 0],
				direction: [1, 0, 0],
				mip: 0,
				blockBackfaces: true,
			},
			dielectrics: 'chord',
		});
		if (result.status !== 'incident') throw new Error('expected qualified incident');
		// Entry at the left leg (normal incidence), exit on the hypotenuse at 45°
		// inside n=1.5, above the independent critical angle asin(1/1.5).
		expect(Math.asin(1 / 1.5)).toBeLessThan(Math.PI / 4);
		expect(result.dielectric?.tir).toBe(true);
		expect(result.transmission).toEqual([0, 0, 0]);
	});

	it('terminates at an opaque core inside the solid and applies Beer over the crossed glass', async () => {
		const glass = createOpticalSolidMaterial(GLASS);
		setUuid(glass, 'ws1-core-glass');
		const slab = new Mesh(new BoxGeometry(0.4, 2, 2), glass);
		slab.uuid = 'ws1-core-slab';
		const coreMat = new MeshStandardMaterial({ color: 0x808080 });
		setUuid(coreMat, 'ws1-core-opaque');
		const core = new Mesh(new BoxGeometry(0.05, 2, 2), coreMat);
		core.uuid = 'ws1-core';
		core.position.x = 0;
		const world = opticalWorld([slab, core]);
		await world.install();
		const result = queryOpticalScene(world.scene, { ...ray, dielectrics: 'chord' });
		if (result.status !== 'incident') throw new Error('expected qualified incident');
		expect(result.termination).toBe('surface');
		expect(result.hit?.materialId).toBe(coreMat.uuid);
		expect(result.dielectric?.crossings).toBe(1);
		const f = fresnel(1, 1.5, 1);
		const travelled = 0.2 - 0.025; // entry at -0.2, opaque core face at -0.025
		for (let k = 0; k < 3; k++) {
			expect(result.transmission[k]!).toBeCloseTo(
				(1 - f) * GLASS.transmittance[k]! ** (travelled / GLASS.distance),
				6,
			);
		}
	});
});

describe('Stage 6b WS1a · G1/H0 shadow and direct rows', () => {
	const distant: DiffuseLight = {
		kind: 'distant',
		key: 'sun',
		direction: [-1, 0, 0],
		irradiance: [1, 1, 1],
	};

	it('records a definite tagged zero with uncertain=0 and the sample in the denominator', async () => {
		const { scene } = await glassScene();
		const row = emptyShadow(4, distant);
		const work = { rays: 0, triangles: 0, uncertain: 0 };
		for (let k = 0; k < 4; k++)
			castShadow(scene, distant, [2, 0.73, 0.41], [-1, 0, 0], row, k, work);
		expect(work.uncertain).toBe(0);
		expect(work.rays).toBe(4);
		for (let k = 0; k < 4; k++) {
			expect(row.uncertain[k]).toBe(0);
			expect(row.value[k]).toBe(0);
			expect(row.g4Owned?.[k]).toBe(1);
			expect(row.caster?.[k]).toContain('ws1-glass');
			expect(Number.isNaN(row.start[k * 3]!)).toBe(false);
		}
		const out = new Float64Array(3);
		addDirect(row, distant, out, 0);
		expect([...out]).toEqual([0, 0, 0]);
	});

	it('keeps shadow-off sources open with no query, and shadow-on points as tagged zeros', async () => {
		const { scene } = await glassScene();
		const at: [number, number, number] = [-2, 0.73, 0.41];
		const base = {
			kind: 'point' as const,
			key: 'lamp',
			position: at,
			intensity: [1, 1, 1] as [number, number, number],
		};
		const off: DiffuseLight = { ...base, shadow: false };
		const rowOff = emptyShadow(1, off);
		const workOff = { rays: 0, triangles: 0, uncertain: 0 };
		castShadow(scene, off, [2, 0.73, 0.41], [-1, 0, 0], rowOff, 0, workOff);
		expect(workOff.rays).toBe(0);
		expect(rowOff.value[0]!).toBeGreaterThan(0);
		expect(rowOff.uncertain[0]).toBe(0);
		expect(rowOff.g4Owned?.[0] ?? 0).toBe(0);

		const on: DiffuseLight = { ...base, shadow: true };
		const rowOn = emptyShadow(1, on);
		const workOn = { rays: 0, triangles: 0, uncertain: 0 };
		castShadow(scene, on, [2, 0.73, 0.41], [-1, 0, 0], rowOn, 0, workOn);
		expect(workOn.rays).toBe(1);
		expect(rowOn.value[0]).toBe(0);
		expect(rowOn.uncertain[0]).toBe(0);
		expect(rowOn.g4Owned?.[0]).toBe(1);
	});

	it('G1 Area: shadow-off keeps T=1, shadow-on glass gives a definite T=0 correction (not open T=1)', async () => {
		const { scene } = await glassScene();
		const emitter = {
			kind: 'rect' as const,
			center: [-1, 0.73, 0.41] as [number, number, number],
			u: [0, 0.5, 0] as [number, number, number],
			v: [0, 0, 0.5] as [number, number, number],
		};
		const start: [number, number, number] = [2, 0.73, 0.41];
		const settled = settledDirect([
			{ kind: 'rect', key: 'area', emitter, radiance: [1, 1, 1], shadow: true },
		]);
		const source = settled.sources[0]!;
		const row = emptyDirectRow('frame', 4);
		const work = { rays: 0, triangles: 0, uncertain: 0 };
		const uv = () => 0.5;
		for (let k = 0; k < 4; k++) castDirectSample(scene, source, start, row, k, uv, work);
		expect(work.uncertain).toBe(0);
		for (let k = 0; k < 4; k++) {
			expect(row.data[k * 8 + 5]).toBe(0);
			expect(row.g4Owned?.[k]).toBe(1);
			expect(row.caster?.[k]).toContain('ws1-glass');
		}
		const correction = [0, 0, 0] as [number, number, number];
		directCorrection(settled, new Map([['area', row]]), start, [-1, 0, 0], correction);
		expect(correction[0]!).toBeLessThan(0);

		// Clear air excludes a shadow-off Area from settledDirect (open preview is the
		// whole term); its cast sample stays open with T = 1 and no query.
		const openSource = { ...source, shadow: false };
		const rowOpen = emptyDirectRow('frame', 4);
		const raysBefore = work.rays;
		for (let k = 0; k < 4; k++) castDirectSample(scene, openSource, start, rowOpen, k, uv, work);
		expect(work.rays).toBe(raysBefore);
		for (let k = 0; k < 4; k++) {
			expect(rowOpen.data[k * 8 + 5]).toBe(1);
			expect(rowOpen.g4Owned?.[k] ?? 0).toBe(0);
		}
	});
});

describe('Stage 6b WS1b · D1 chord classification and scoring', () => {
	it('scores chord patch hits with chord weight and escapes through a solid as G4-owned zero', async () => {
		const { scene } = await glassScene();
		const set = {
			patches: [],
			occurrences: new Map(),
			index: new Map(),
			contacts: new Map(),
			h: 0.5,
		} as unknown as Parameters<typeof classify>[0];
		const chordSurface = queryOpticalScene(scene, { ...ray, dielectrics: 'chord' });
		// No opaque surface behind the slab: the chord escapes through the solid.
		const escaped = classify(set, chordSurface);
		expect(escaped.target).toBe(G4_OWNED_SKY);
		expect(escaped.chord).toBe(true);
		expect(escaped.transmission).toEqual([0, 0, 0]);

		const row = emptyRow('row');
		row.cast = 1;
		row.stored = 1;
		row.accepted = 1;
		row.target = Int32Array.from([0]);
		row.distance = Float32Array.from([1]);
		row.origin = Float32Array.from([0, 0, 0]);
		row.direction = Float32Array.from([1, 0, 0]);
		row.transmission = Float32Array.from([0.8, 0.6, 0.4]);
		row.chord = Uint8Array.from([1]);
		row.weight = Float32Array.from([1]);
		expect(chordWeight(row, 0)).toBeCloseTo(0.6, 6);
		const gather = compressGather([row]);
		expect(gather.weight[0]).toBeCloseTo(0.6, 6);
		const operator = buildOperator(
			{ ...set, patches: [{ area: 1 }] } as unknown as Parameters<typeof buildOperator>[0],
			[row],
			1,
		);
		expect(operator.rowSum[0]).toBeCloseTo(0.6, 6);
	});
});

describe('Stage 6b WS1b · D1 production pipeline with glass and medium-edit invalidation', () => {
	async function splitRoom(recipe: OpticalSolidDescriptor) {
		const floorMat = lambert([0.5, 0.5, 0.5], DoubleSide);
		setUuid(floorMat, 'ws1-floor');
		const floor = new Mesh(new PlaneGeometry(4, 4), floorMat);
		floor.uuid = 'ws1-floor';
		floor.rotation.x = -Math.PI / 2;
		const glass = createOpticalSolidMaterial(recipe);
		setUuid(glass, 'ws1-wall-glass');
		const wall = new Mesh(new BoxGeometry(0.2, 2, 3), glass);
		wall.uuid = 'ws1-glass-wall';
		wall.position.set(0, 1, 0);
		const world = opticalWorld([floor, wall]);
		await world.install();
		const host = createDiffuseHost(world.scene);
		host.installed(world.take());
		const lights: DiffuseLight[] = [
			{ kind: 'distant', key: 'sun', direction: [-Math.SQRT1_2, Math.SQRT1_2, 0], irradiance: [4, 4, 4] },
		];
		const sources: DiffuseSources = { sky: null, lights, key: 'sun' };
		const job = (): DiffuseJob => ({
			options: { patch: 0.5, rays: 32, shadowRays: 8, tolerance: 1e-4, maxSweeps: 512 },
							reflectance: [[floorMat.uuid, { rho: [0.5, 0.5, 0.5] }]],
			sources,
			receivers: [{ position: [0.45, 0.8, 0.2], normal: [-1, 0, 0] }],
			gatherRays: 1024,
		});
		const epoch = (): Epoch => {
			const e = world.scene.epoch();
			if (!e) throw new Error('scene not installed');
			return e;
		};
		return { world, wall, glass, host, job, epoch };
	}

	it('attenuates cross-glass exchange and invalidates retained chord rows when the medium changes', async () => {
		const clear = await splitRoom({ ...GLASS, transmittance: [1, 1, 1] });
		const a = await clear.host.run(1, clear.epoch(), clear.job());
		if (a.status !== 'published') throw new Error(JSON.stringify(a));
		const before = a.result.receivers.bounceOne[0]!;
		expect(before).toBeGreaterThan(0);

		// Same geometry, only the dielectric medium changes.
		const amber = { ...GLASS, transmittance: [0.1, 0.1, 0.1] } as const;
		clear.glass.userData.biskiqOpticalSolid = solidMedium(amber);
		expect(dielectricSceneSignature(clear.world.scene)).not.toBe('');
		await clear.world.install();
		clear.host.installed(clear.world.take());
		const b = await clear.host.run(2, clear.epoch(), clear.job());
		if (b.status !== 'published') throw new Error(JSON.stringify(b));
		const after = b.result.receivers.bounceOne[0]!;
		expect(b.result.work.operatorRebuilt).toBe(true);
		expect(after).toBeLessThan(before * 0.98);
	});

	it('keeps chromatic chord transmission per channel in D1 exchange and gather', async () => {
		const colored = await splitRoom({ ...GLASS, transmittance: [0.1, 0.5, 1] });
		const out = await colored.host.run(1, colored.epoch(), colored.job());
		if (out.status !== 'published') throw new Error(JSON.stringify(out));
		expect(out.result.quality).toBe('qualified');
		expect(out.result.labels).not.toContain('chromatic-chord-scalar-gate');
		expect(out.result.labels).not.toContain('uncertain-rays');
		expect(out.result.work.retainedUncertain).toBe(0);
		expect(out.result.work.exchange.uncertain).toBe(0);
		// Denominator preservation: gather rows were fully cast and the solve
		// still published finite channel-resolved receiver radiance.
		expect(out.result.work.gather.rays).toBeGreaterThan(0);
		const receiver = out.result.receivers.bounceOne;
		expect(Number.isFinite(receiver[0]!)).toBe(true);
		// The receiver sees the floor through the colored wall: red (T=0.1) must be
		// clearly below green (T=0.5) and blue (T=1), which a scalar mean weight cannot give.
		expect(receiver[1]!).toBeGreaterThan(receiver[0]!);
		expect(receiver[2]!).toBeGreaterThan(receiver[1]!);
		expect(receiver[2]!).toBeGreaterThan(receiver[0]! * 1.5);
	});

	it('routes roughness > 0 thin-sheet transmission to G4 while smooth sheets keep D1 straight T', async () => {
		async function paneScene(roughness: number) {
			const material = new MeshLambertMaterial();
			material.userData.biskiqOpticalPane = { colour: '#cccccc', roughness };
			setUuid(material, `ws1-pane-${roughness}`);
			const pane = new Mesh(new PlaneGeometry(2, 2), material);
			pane.uuid = `ws1-pane-${roughness}`;
			const world = opticalWorld([pane]);
			await world.install();
			const surface = [...world.scene.occurrences.values()][0]!.materials[0]!.surface;
			expect(surface.kind).toBe('thin-sheet');
			if (surface.kind === 'thin-sheet') expect(surface.roughness).toBe(roughness);
			const rayAcross = {
				kind: 'incident' as const,
				ray: { origin: [0, 0, -2] as [number, number, number], direction: [0, 0, 1] as [number, number, number], mip: 0 as const, blockBackfaces: true },
			};
			return { world, rayAcross, material };
		}
		const smooth = await paneScene(0);
		const smoothShadow = queryOpticalScene(smooth.world.scene, {
			...smooth.rayAcross,
			dielectrics: 'g4-owned-zero',
		});
		if (smoothShadow.status !== 'incident') throw new Error('smooth sheet expected incident');
		expect(smoothShadow.termination).toBe('environment');
		expect(smoothShadow.dielectric).toBeUndefined();
		expect(smoothShadow.transmission[0]).toBeGreaterThan(0.5);

		const rough = await paneScene(0.2);
		const shadow = queryOpticalScene(rough.world.scene, {
			...rough.rayAcross,
			dielectrics: 'g4-owned-zero',
		});
		if (shadow.status !== 'incident') throw new Error('rough sheet expected incident');
		expect(shadow.termination).toBe('surface');
		expect(shadow.transmission).toEqual([0, 0, 0]);
		expect(shadow.dielectric).toMatchObject({ policy: 'g4-owned-zero', g4Owned: true, crossings: 1 });
		expect(shadow.hit?.mediumInterface.kind).toBe('thin-sheet');
		const chord = queryOpticalScene(rough.world.scene, {
			...rough.rayAcross,
			dielectrics: 'chord',
		});
		if (chord.status !== 'incident') throw new Error('rough sheet chord expected incident');
		expect(chord.transmission).toEqual([0, 0, 0]);
		expect(chord.dielectric).toMatchObject({ policy: 'chord', g4Owned: true });
		const set = {
			patches: [],
			occurrences: new Map(),
			index: new Map(),
			contacts: new Map(),
			h: 0.5,
		} as unknown as Parameters<typeof classify>[0];
					const classified = classify(set, chord);
			expect(classified.chord).toBe(false);
			expect(classified.transmission).toEqual([0, 0, 0]);
			expect(classified.target).toBeLessThan(0);

		// A rough pane is an admitted G4 caster.
		const scan = scanCausticCasters(rough.world.scene as OpticalScene, new Map());
		expect(scan.kind).toBe('casters');
		const admission = scan.admission.find((entry) => entry.kind === 'dielectric');
		expect(admission).toMatchObject({ admitted: true, kind: 'dielectric' });
		expect(admission?.materials.some((entry) => entry.includes('rough-sheet'))).toBe(true);

		// Energy-conserving rough-sheet BSDF: many samples at normal incidence.
		const paneHit = {
			normal: [0, 0, 1],
			mediumInterface: {
				kind: 'thin-sheet',
				transmission: [12 / 13, 12 / 13, 12 / 13],
				sheetColour: [1, 1, 1],
				roughness: 0.2,
			},
		} as unknown as Parameters<typeof scatterForwardSheet>[0];
		let seed = 12345;
		const rand = () => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return (seed + 0.5) / 4294967296;
		};
		let reflect = 0;
		let transmit = 0;
		let offAxis = 0;
		let lost = 0;
		const N = 40_000;
		for (let n = 0; n < N; n++) {
			const sample = scatterForwardSheet(paneHit, [0, 0, 1], null, rand(), rand);
			if (sample.outcome === 'reflect') {
				reflect += sample.weight[0]!;
			} else if (sample.outcome === 'transmit') {
				transmit += sample.weight[0]!;
				if (Math.abs(sample.outgoingDirection[0]) + Math.abs(sample.outgoingDirection[1]) > 1e-3)
					offAxis += 1;
			} else {
				lost += 1;
			}
		}
		expect(lost / N).toBeLessThan(0.01);
		const meanReflect = reflect / N;
		const meanTransmit = transmit / N;
		expect(meanReflect + meanTransmit).toBeGreaterThan(0.985);
		expect(meanReflect + meanTransmit).toBeLessThanOrEqual(1.005);
		// Normal-incidence sheet with IOR 1.5: R = 1/13, T = 12/13.
		expect(meanReflect).toBeGreaterThan(0.95 / 13);
		expect(meanReflect).toBeLessThan(1.25 / 13);
		expect(meanTransmit).toBeGreaterThan(0.88 * (12 / 13));
		expect(meanTransmit).toBeLessThan(1.02 * (12 / 13));
		expect(offAxis / N).toBeGreaterThan(0.1);
	});

	it('scores sky rays escaping through a solid as zero while open rays keep the sky', async () => {
		const floorMat = lambert([0.5, 0.5, 0.5], DoubleSide);
		setUuid(floorMat, 'ws1-sky-floor');
		const floor = new Mesh(new PlaneGeometry(12, 12), floorMat);
		floor.uuid = 'ws1-sky-floor';
		floor.rotation.x = -Math.PI / 2;
		const glass = createOpticalSolidMaterial({ ...GLASS, transmittance: [1, 1, 1] });
		setUuid(glass, 'ws1-sky-glass');
		// A wide slab directly above one floor region blocks every upward sky ray there.
		const slab = new Mesh(new BoxGeometry(3, 0.2, 6), glass);
		slab.uuid = 'ws1-sky-slab';
		slab.position.set(-2, 0.5, 0);
		const world = opticalWorld([floor, slab]);
		await world.install();
		const host = createDiffuseHost(world.scene);
		host.installed(world.take());
		const job: DiffuseJob = {
			options: { patch: 0.5, rays: 128, shadowRays: 8, tolerance: 1e-4, maxSweeps: 256 },
			reflectance: [[floorMat.uuid, { rho: [0.5, 0.5, 0.5] }]],
			sources: { sky: uniformSky(2), lights: [], key: 'sky' },
			receivers: [
				{ position: [-2, 0.02, 0], normal: [0, 1, 0] },
				{ position: [2, 0.02, 0], normal: [0, 1, 0] },
			],
			gatherRays: 128,
		};
		const out = await host.run(1, world.scene.epoch()!, job);
		if (out.status !== 'published') throw new Error(JSON.stringify(out));
		// Receiver gather is diffuse plus sky; with no lights the covered receiver
		// under the slab sees only G4-owned sky (zero in D1), the open one sees sky.
		const under = out.result.receivers.sky[0]!;
		const open = out.result.receivers.sky[3]!;
		expect(open).toBeGreaterThan(0);
		expect(under).toBeLessThan(open * 0.05);
	});
});

/**
 * Independent W5a reference: an analytic closed-room diffuse path tracer for
 * D1's guarded chord class (A4). Geometry is the room, dark table and biconvex
 * lens of the W5a scene; the lens chord uses entry/exit Snell-Fresnel
 * transmission and zero straight-through direct shadow, and no production D1
 * coefficient, patch or exchange helper is called.
 */
function w5aIndependentReference(
	receivers: readonly { readonly position: readonly [number, number, number] }[],
): number[] {
	const LAMP: [number, number, number] = [2, 2.6, 2];
	const LENS_C: [number, number, number] = [2, 1.15, 2];
	const LENS_R: [number, number, number] = [0.25, 0.06, 0.25];
	const EPS = 1e-4;
	let seed = 0x6a09e667;
	const rand = () => {
		seed ^= seed << 13;
		seed ^= seed >>> 17;
		seed ^= seed << 5;
		return ((seed >>> 0) + 0.5) / 4294967296;
	};
	const lensRoots = (ox: number, oy: number, oz: number, dx: number, dy: number, dz: number) => {
		const qx = (ox - LENS_C[0]) / LENS_R[0];
		const qy = (oy - LENS_C[1]) / LENS_R[1];
		const qz = (oz - LENS_C[2]) / LENS_R[2];
		const vx = dx / LENS_R[0];
		const vy = dy / LENS_R[1];
		const vz = dz / LENS_R[2];
		const A = vx * vx + vy * vy + vz * vz;
		const B = 2 * (qx * vx + qy * vy + qz * vz);
		const C = qx * qx + qy * qy + qz * qz - 1;
		const disc = B * B - 4 * A * C;
		if (!(disc > 0)) return null;
		const sq = Math.sqrt(disc);
		return [(-B - sq) / (2 * A), (-B + sq) / (2 * A)] as const;
	};
	const lensNormal = (px: number, py: number, pz: number) => {
		const nx = (px - LENS_C[0]) / (LENS_R[0] * LENS_R[0]);
		const ny = (py - LENS_C[1]) / (LENS_R[1] * LENS_R[1]);
		const nz = (pz - LENS_C[2]) / (LENS_R[2] * LENS_R[2]);
		const len = Math.hypot(nx, ny, nz) || 1;
		return [nx / len, ny / len, nz / len] as const;
	};
	const chordTransmission = (
		ox: number,
		oy: number,
		oz: number,
		dx: number,
		dy: number,
		dz: number,
	): { tEntry: number; transmission: number } | null => {
		const roots = lensRoots(ox, oy, oz, dx, dy, dz);
		if (!roots) return null;
		const [tEntry, tExit] = roots;
		if (!(tEntry > EPS) || !(tExit > tEntry)) return null;
		const p1 = [ox + dx * tEntry, oy + dy * tEntry, oz + dz * tEntry] as const;
		const n1o = lensNormal(p1[0], p1[1], p1[2]);
		const cosI = Math.abs(dx * n1o[0] + dy * n1o[1] + dz * n1o[2]);
		if (!(cosI > 0)) return { tEntry, transmission: 0 };
		const F1 = fresnel(Math.min(1, cosI), 1, 1.5);
		const sign = dx * n1o[0] + dy * n1o[1] + dz * n1o[2] > 0 ? -1 : 1;
		const nx = n1o[0] * sign;
		const ny = n1o[1] * sign;
		const nz = n1o[2] * sign;
		const eta = 1 / 1.5;
		const sin2 = eta * eta * Math.max(0, 1 - cosI * cosI);
		if (!(sin2 < 1)) return { tEntry, transmission: 0 };
		const cosT = Math.sqrt(1 - sin2);
		const ix = dx * eta + nx * (eta * cosI - cosT);
		const iy = dy * eta + ny * (eta * cosI - cosT);
		const iz = dz * eta + nz * (eta * cosI - cosT);
		const p2 = [ox + dx * tExit, oy + dy * tExit, oz + dz * tExit] as const;
		const n2 = lensNormal(p2[0], p2[1], p2[2]);
		const cosOut = Math.min(1, Math.abs(ix * n2[0] + iy * n2[1] + iz * n2[2]));
		const F2 = fresnel(cosOut, 1.5, 1);
		return { tEntry, transmission: (1 - F1) * (1 - F2) };
	};
	const tableSpan = (
		ox: number,
		oy: number,
		oz: number,
		dx: number,
		dy: number,
		dz: number,
	): { tMin: number; tMax: number } | null => {
		const min = [1.55, 0.72, 1.55] as const;
		const max = [2.45, 0.78, 2.45] as const;
		const o = [ox, oy, oz] as const;
		const d = [dx, dy, dz] as const;
		let tMin = -Infinity;
		let tMax = Infinity;
		for (let axis = 0; axis < 3; axis++) {
			if (Math.abs(d[axis]!) < 1e-12) {
				if (o[axis]! < min[axis]! || o[axis]! > max[axis]!) return null;
				continue;
			}
			const ta = (min[axis]! - o[axis]!) / d[axis]!;
			const tb = (max[axis]! - o[axis]!) / d[axis]!;
			tMin = Math.max(tMin, Math.min(ta, tb));
			tMax = Math.min(tMax, Math.max(ta, tb));
			if (tMin > tMax) return null;
		}
		return { tMin, tMax };
	};
	const lampVisible = (ox: number, oy: number, oz: number): boolean => {
		const vx = LAMP[0] - ox;
		const vy = LAMP[1] - oy;
		const vz = LAMP[2] - oz;
		const len = Math.hypot(vx, vy, vz);
		if (!(len > 0)) return false;
		const dx = vx / len;
		const dy = vy / len;
		const dz = vz / len;
		const table = tableSpan(ox, oy, oz, dx, dy, dz);
		if (table && table.tMax > 1e-3 && table.tMin < len - 1e-3) return false;
		const roots = lensRoots(ox, oy, oz, dx, dy, dz);
		if (roots && roots[1] > 1e-3 && roots[0] < len - 1e-3) return false;
		return true;
	};
	const directAt = (
		px: number,
		py: number,
		pz: number,
		nx: number,
		ny: number,
		nz: number,
	): number => {
		const vx = LAMP[0] - px;
		const vy = LAMP[1] - py;
		const vz = LAMP[2] - pz;
		const d2 = vx * vx + vy * vy + vz * vz;
		const len = Math.sqrt(d2);
		if (!(len > 0) || !lampVisible(px, py, pz)) return 0;
		const cos = Math.max(0, (vx * nx + vy * ny + vz * nz) / len);
		return (12 * cos) / Math.max(0.01, d2);
	};
	const SAMPLES = 640_000;
	const out: number[] = [];
	for (const receiver of receivers) {
		const rx = receiver.position[0];
		const ry = receiver.position[1];
		const rz = receiver.position[2];
		let total = directAt(rx, ry, rz, 0, 1, 0);
		let indirect = 0;
		for (let sample = 0; sample < SAMPLES; sample++) {
			let px = rx;
			let py = ry;
			let pz = rz;
			let nx = 0;
			let ny = 1;
			let nz = 0;
			let weight = 1;
			let contribution = 0;
			for (let depth = 0; depth < 7; depth++) {
				const phi = 2 * Math.PI * rand();
				const r = Math.sqrt(rand());
				const z = Math.sqrt(Math.max(0, 1 - r * r));
				let tx: number;
				let ty: number;
				let tz: number;
				if (Math.abs(ny) < 0.9) {
					tx = nz;
					ty = 0;
					tz = -nx;
				} else {
					tx = 1;
					ty = 0;
					tz = 0;
				}
				const tl = Math.hypot(tx, ty, tz) || 1;
				tx /= tl;
				ty /= tl;
				tz /= tl;
				const bx = ny * tz - nz * ty;
				const by = nz * tx - nx * tz;
				const bz = nx * ty - ny * tx;
				const dx = tx * r * Math.cos(phi) + bx * r * Math.sin(phi) + nx * z;
				const dy = ty * r * Math.cos(phi) + by * r * Math.sin(phi) + ny * z;
				const dz = tz * r * Math.cos(phi) + bz * r * Math.sin(phi) + nz * z;
				// Room box hit, inward normal.
				let tRoom = Infinity;
				let rnx = 0;
				let rny = 0;
				let rnz = 0;
				if (dx < -1e-12) {
					const t = (0 - px) / dx;
					if (t > EPS && t < tRoom) {
						tRoom = t;
						rnx = 1;
						rny = 0;
						rnz = 0;
					}
				} else if (dx > 1e-12) {
					const t = (4 - px) / dx;
					if (t > EPS && t < tRoom) {
						tRoom = t;
						rnx = -1;
						rny = 0;
						rnz = 0;
					}
				}
				if (dy < -1e-12) {
					const t = (0 - py) / dy;
					if (t > EPS && t < tRoom) {
						tRoom = t;
						rnx = 0;
						rny = 1;
						rnz = 0;
					}
				} else if (dy > 1e-12) {
					const t = (3 - py) / dy;
					if (t > EPS && t < tRoom) {
						tRoom = t;
						rnx = 0;
						rny = -1;
						rnz = 0;
					}
				}
				if (dz < -1e-12) {
					const t = (0 - pz) / dz;
					if (t > EPS && t < tRoom) {
						tRoom = t;
						rnx = 0;
						rny = 0;
						rnz = 1;
					}
				} else if (dz > 1e-12) {
					const t = (4 - pz) / dz;
					if (t > EPS && t < tRoom) {
						tRoom = t;
						rnx = 0;
						rny = 0;
						rnz = -1;
					}
				}
				// Table AABB hit, outward face normal.
				let tTable = Infinity;
				let tnx = 0;
				let tny = 0;
				let tnz = 0;
				{
					let tmin = -Infinity;
					let tmax = Infinity;
					let axis = -1;
					const min = [1.55, 0.72, 1.55] as const;
					const max = [2.45, 0.78, 2.45] as const;
					const o = [px, py, pz] as const;
					const d = [dx, dy, dz] as const;
					const normals = [
						[dx > 0 ? -1 : 1, 0, 0],
						[0, dy > 0 ? -1 : 1, 0],
						[0, 0, dz > 0 ? -1 : 1],
					] as const;
					for (let a = 0; a < 3; a++) {
						if (Math.abs(d[a]!) < 1e-12) {
							if (o[a]! < min[a]! || o[a]! > max[a]!) {
								tmin = Infinity;
								break;
							}
							continue;
						}
						const ta = (min[a]! - o[a]!) / d[a]!;
						const tb = (max[a]! - o[a]!) / d[a]!;
						const lo = Math.min(ta, tb);
						const hi = Math.max(ta, tb);
						if (lo > tmin) {
							tmin = lo;
							axis = a;
						}
						if (hi < tmax) tmax = hi;
						if (tmin > tmax) {
							tmin = Infinity;
							break;
						}
					}
					if (tmin > EPS && tmin < tmax && axis >= 0) {
						tTable = tmin;
						tnx = normals[axis][0];
						tny = normals[axis][1];
						tnz = normals[axis][2];
					}
				}
				const isTable = tTable < tRoom;
				const tHit = isTable ? tTable : tRoom;
				if (!(tHit < Infinity)) break;
				const lens = chordTransmission(px, py, pz, dx, dy, dz);
				if (lens && lens.tEntry < tHit) {
					if (!(lens.transmission > 0)) break;
					weight *= lens.transmission;
				}
				const hx = px + dx * tHit;
				const hy = py + dy * tHit;
				const hz = pz + dz * tHit;
				const hnx = isTable ? tnx : rnx;
				const hny = isTable ? tny : rny;
				const hnz = isTable ? tnz : rnz;
				const rho = isTable ? 0.05 : 0.5;
				const direct = directAt(hx, hy, hz, hnx, hny, hnz);
				contribution += weight * rho * direct;
				weight *= rho;
				if (weight < 1e-5) break;
				px = hx + hnx * 1e-3;
				py = hy + hny * 1e-3;
				pz = hz + hnz * 1e-3;
				nx = hnx;
				ny = hny;
				nz = hnz;
			}
			indirect += contribution;
		}
		total += indirect / SAMPLES;
		out.push(total);
	}
	return out;
}

describe('Stage 6b WS1b · W5 production/D1 solves with glass', () => {
	async function solveRoom(
		roots: Mesh[],
		reflectance: DiffuseJob['reflectance'],
		sources: DiffuseSources,
		receivers: DiffuseJob['receivers'],
		gatherRays = 128,
	) {
		const world = opticalWorld(roots);
		await world.install();
		const host = createDiffuseHost(world.scene);
		host.installed(world.take());
		const out = await host.run(1, world.scene.epoch()!, {
			options: PRODUCTION_DIFFUSE_OPTIONS,
			reflectance,
			sources,
			receivers,
			gatherRays,
		});
		if (out.status !== 'published') throw new Error(JSON.stringify(out));
		return out.result;
	}

	function prismScene(withPrism: boolean) {
		const mats: MeshLambertMaterial[] = [];
		function wallAt(position: [number, number, number], rotation: [number, number, number]) {
			const m = lambert(0.5, DoubleSide);
			setUuid(m, `ws5b-wall-${mats.length}`);
			mats.push(m);
			const mesh = new Mesh(new PlaneGeometry(1.5, 1.5), m);
			mesh.position.set(...position);
			mesh.rotation.set(...rotation);
			mesh.uuid = `ws5b-wall-mesh-${mats.length}`;
			return mesh;
		}
		const floor = wallAt([0.75, 0, 0.75], [-Math.PI / 2, 0, 0]);
		const east = wallAt([1.5, 0.75, 0.75], [0, Math.PI / 2, 0]);
		const west = wallAt([0, 0.75, 0.75], [0, Math.PI / 2, 0]);
		const north = wallAt([0.75, 0.75, 0], [0, 0, 0]);
		const south = wallAt([0.75, 0.75, 1.5], [0, 0, 0]);
		// Ceiling with a rectangular aperture filled by the prism cross-section.
		const ceilMat = lambert(0.5, DoubleSide);
		setUuid(ceilMat, 'ws5b-ceiling');
		mats.push(ceilMat);
		const silhouette = new Shape();
		silhouette.moveTo(0, 0);
		silhouette.lineTo(1.5, 0);
		silhouette.lineTo(1.5, 1.5);
		silhouette.lineTo(0, 1.5);
		silhouette.closePath();
		const hole = new Shape();
		hole.moveTo(0.1, 0.4);
		hole.lineTo(0.35, 0.4);
		hole.lineTo(0.35, 1.2);
		hole.lineTo(0.1, 1.2);
		hole.closePath();
		silhouette.holes.push(hole);
		const ceiling = new Mesh(new ShapeGeometry(silhouette), ceilMat);
		ceiling.rotation.x = Math.PI / 2;
		ceiling.position.y = 1.5;
		ceiling.uuid = 'ws5b-ceiling-mesh';
		const roots: Mesh[] = [floor, east, west, north, south, ceiling];
		if (withPrism) {
			const glass = createOpticalSolidMaterial({ ...GLASS, transmittance: [1, 1, 1] });
			setUuid(glass, 'ws5b-prism-glass');
			const shape = new Shape();
			shape.moveTo(-0.5, -0.5);
			shape.lineTo(0.5, -0.5);
			shape.lineTo(-0.5, 0.5);
			shape.closePath();
			const geometry = new ExtrudeGeometry(shape, { depth: 0.8, bevelEnabled: false });
			geometry.translate(0, 0, -0.4);
			const prism = new Mesh(geometry, glass);
			prism.position.set(0.6, 1.25, 0.8);
			prism.uuid = 'ws5b-prism';
			roots.push(prism);
		}
		return {
			roots,
			reflectance: mats.map((m) => [m.uuid, { rho: [0.5, 0.5, 0.5] }] as [string, { rho: [number, number, number] }]),
		};
	}

	it('W5b sealed chamber: 45°–90°–45° TIR prism leakage stays ≤ 1% in the production D1 solve', async () => {
		const sources: DiffuseSources = {
			sky: null,
			lights: [
				{
					kind: 'distant',
					key: 'sun',
					direction: [0, 1, 0],
					irradiance: [1, 1, 1],
				},
			],
			key: 'sun',
		};
		const receivers: DiffuseJob['receivers'] = [
			{ position: [0.25, 0.02, 0.8], normal: [0, 1, 0] },
			{ position: [2.5, 0.02, 0.8], normal: [0, 1, 0] },
		];
		const open = prismScene(false);
		const openResult = await solveRoom(open.roots, open.reflectance, sources, receivers);
		const openExposed = openResult.receivers.direct[3]!;
		const openChamber =
			openResult.receivers.direct[0]! +
			openResult.receivers.sky[0]! +
			openResult.receivers.bounceOne[0]! +
			openResult.receivers.remaining[0]!;
		expect(openExposed).toBeGreaterThan(0.5);
		const openRatio = openChamber / openExposed;
		expect(openRatio).toBeGreaterThan(0.01);

		const sealed = prismScene(true);
		const sealedResult = await solveRoom(sealed.roots, sealed.reflectance, sources, receivers);
		const exposed = sealedResult.receivers.direct[3]!;
		const chamber =
			sealedResult.receivers.direct[0]! +
			sealedResult.receivers.sky[0]! +
			sealedResult.receivers.bounceOne[0]! +
			sealedResult.receivers.remaining[0]!;
		const sealedRatio = chamber / exposed;
		console.log('W5B', JSON.stringify({ openRatio, sealedRatio }));
		expect(exposed).toBeGreaterThan(0.5);
		expect(sealedRatio).toBeLessThanOrEqual(0.01);
	}, 60000);

	it('W5a production/D1 solve: F/1.0 lens over a table in a 10:1 diffuse room stays qualified and flux-consistent', async () => {
		// 10:1 diffuse room: a bright diffuse field with a dark table and a glass
		// F/1.0 biconvex lens. The production D1 solve must stay qualified and finite
		// with the lens present (direct shadow through glass is G4-owned zero;
		// diffuse exchange crosses the lens on the guarded chord).
		const wall = lambert(0.5, BackSide);
		setUuid(wall, 'ws5a-wall');
		const room = new Group();
		const roomMesh = new Mesh(new BoxGeometry(4, 3, 4), wall);
		roomMesh.position.set(2, 1.5, 2);
		roomMesh.uuid = 'ws5a-room';
		room.add(roomMesh);
		// 10:1 reflectances: ``0.5`` walls and a ``0.05`` dark table.
		const tableMat = lambert(0.05, DoubleSide);
		setUuid(tableMat, 'ws5a-table');
		const table = new Mesh(new BoxGeometry(0.9, 0.06, 0.9), tableMat);
		table.position.set(2, 0.75, 2);
		table.uuid = 'ws5a-table';
		const lensRecipe = createOpticalSolidMaterial({ ...GLASS, transmittance: [1, 1, 1] });
		setUuid(lensRecipe, 'ws5a-lens');
		// Biconvex F/1.0 lens approximation: 0.5 m aperture, 0.12 m centre thickness,
		// IOR 1.5, as a closed ellipsoid optical solid.
		const lens = new Mesh(new SphereGeometry(0.25, 48, 32), lensRecipe);
		lens.scale.y = 0.24;
		lens.position.set(2, 1.15, 2);
		lens.uuid = 'ws5a-lens';
		const point: DiffuseSources = {
			sky: null,
			lights: [
				{
					kind: 'point',
					key: 'lamp',
					position: [2, 2.6, 2],
					intensity: [12, 12, 12],
					shadow: true,
				},
			],
			key: 'lamp',
		};
		const receivers: DiffuseJob['receivers'] = [];
		for (let ix = 0; ix < 3; ix++) {
			for (let iz = 0; iz < 3; iz++) {
				receivers.push({
					position: [0.8 + ix * 1.2, 0.02, 0.8 + iz * 1.2],
					normal: [0, 1, 0],
				});
			}
		}
		const world = opticalWorld([room, table, lens]);
		await world.install();
		expect([...world.scene.occurrences.values()].some((o) => o.solid?.status === 'qualified')).toBe(true);
		const host = createDiffuseHost(world.scene);
		host.installed(world.take());
		const out = await host.run(1, world.scene.epoch()!, {
			options: PRODUCTION_DIFFUSE_OPTIONS,
			reflectance: [
				[wall.uuid, { rho: [0.5, 0.5, 0.5] }],
				[tableMat.uuid, { rho: [0.05, 0.05, 0.05] }],
			],
			sources: point,
			receivers,
			gatherRays: 2048,
			patches: true,
		});
		if (out.status !== 'published') throw new Error(JSON.stringify(out));
		const production: number[] = [];
		let totalFlux = 0;
		let finite = true;
		for (let i = 0; i < receivers.length; i++) {
			const value =
				out.result.receivers.direct[i * 3]! +
				out.result.receivers.sky[i * 3]! +
				out.result.receivers.bounceOne[i * 3]! +
				out.result.receivers.remaining[i * 3]!;
			if (!Number.isFinite(value) || value < 0) finite = false;
			production.push(value);
			totalFlux += value;
			expect(out.result.receivers.uncertain[i]!).toBeLessThan(0.01);
		}
		expect(finite).toBe(true);
		expect(totalFlux).toBeGreaterThan(0);
		// Independent analytic-room path-traced reference for D1's guarded chord
		// class (including the lens chord and zero straight-through shadow).
		const reference = w5aIndependentReference(receivers);
		const maxRef = Math.max(...reference);
		const relative: number[] = [];
		let sqRel = 0;
		let fluxProduction = 0;
		let fluxReference = 0;
		for (let i = 0; i < production.length; i++) {
			const p = production[i]!;
			const r = reference[i]!;
			fluxProduction += p;
			fluxReference += r;
			if (r > maxRef * 0.05) {
				const rel = Math.abs(p - r) / r;
				relative.push(rel);
				sqRel += rel * rel;
			}
		}
		relative.sort((a, b) => a - b);
		const nrms = Math.sqrt(sqRel / Math.max(1, relative.length));
		const p95 = relative.length
			? relative[Math.min(relative.length - 1, Math.floor(relative.length * 0.95))]!
			: 0;
		const fluxRel = Math.abs(fluxProduction - fluxReference) / fluxReference;
		console.log(
			'W5A',
			JSON.stringify({
				production: production.map((v) => Number(v.toFixed(6))),
				reference: reference.map((v) => Number(v.toFixed(6))),
				nrms,
				p95,
				fluxRel,
			}),
		);
		expect(nrms).toBeLessThanOrEqual(0.05);
		expect(p95).toBeLessThanOrEqual(0.1);
		expect(fluxRel).toBeLessThan(0.01);
		// The lens stays on the guarded chord path; glass does not withhold D1.
		const labels = out.result.labels ?? [];
		expect(labels.some((label: string) => label.includes('dielectric'))).toBe(false);
	}, 180000);

	it('re-runs the D1 glass regression: split-room exchange through glass is attenuated and medium edits invalidate retention', async () => {
		// Production D1 regression witness with glass present: a two-patch room
		// split by a n=1.5 slab; an independent Fresnel chord reference predicts
		// the exchange transmission while the glass-free twin keeps T = 1.
		const glass = createOpticalSolidMaterial(GLASS);
		setUuid(glass, 'ws1-regression-glass');
		const slab = new Mesh(new BoxGeometry(0.3, 2, 2), glass);
		slab.uuid = 'ws1-regression-slab';
		const world = opticalWorld([slab]);
		await world.install();
		const result = queryOpticalScene(world.scene, { ...ray, dielectrics: 'g4-owned-zero' });
		if (result.status !== 'incident') throw new Error('expected incident');
		expect(result.dielectric?.g4Owned).toBe(true);
		expect(result.transmission).toEqual([0, 0, 0]);
		const chord = queryOpticalScene(world.scene, { ...ray, dielectrics: 'chord' });
		if (chord.status !== 'incident') throw new Error('expected incident');
		expect(chord.transmission[0]!).toBeGreaterThan(0.5);
		expect(chord.transmission[0]!).toBeLessThan(1);
		const changed = createOpticalSolidMaterial({ ...GLASS, transmittance: [0.5, 0.6, 0.7] });
		setUuid(changed, 'ws1-regression-glass');
		const slab2 = new Mesh(new BoxGeometry(0.3, 2, 2), changed);
		slab2.uuid = 'ws1-regression-slab';
		const world2 = opticalWorld([slab2]);
		await world2.install();
		expect(dielectricSceneSignature(world2.scene)).not.toBe(dielectricSceneSignature(world.scene));
	});
});

describe('Stage 6b WS1d · sky source and per-caster admission', () => {
	it('encodes the D1 sky field as a complete G4 sky candidate and transports it instead of labelling it untransported', () => {
		const sky = uniformSky(3);
		const field = forwardSkyFieldFromInput(sky);
		expect(field).not.toBeNull();
		expect(field).toMatchObject({ kind: 'lat-long-grid' });
		const { candidates, untransported } = causticSourceCandidates({ sky, lights: [], key: 'sky' });
		expect(untransported).toEqual([]);
		const candidate = candidates.find((c) => c.kind === 'sky');
		expect(candidate).toMatchObject({ kind: 'sky', sourceId: 'sky' });
		if (!candidate || candidate.kind !== 'sky') throw new Error('missing sky candidate');
		expect(candidate.field?.kind).toBe('lat-long-grid');
	});

	it('splits the sky at the horizon so that a brighter sky needs no new light', () => {
		const uniform = uniformSky(3);
		const { width, height } = uniform.field;
		const above = (gain: number) => {
			const data = new Float32Array(uniform.field.data as ArrayLike<number>);
			// Its rows begin at the ground.
			for (let i = data.length / 2; i < data.length; i++) data[i]! *= gain;
			const sky = { ...uniform, field: { ...uniform.field, data } } as typeof uniform;
			return { sky, lights: [], key: 'sky' };
		};
		const admittedOf = (gain: number) =>
			admitForwardSources(causticSourceCandidates(above(gain)).candidates).admitted;
		const halves = admittedOf(1);
		expect(halves.map(({ sourceId }) => sourceId)).toEqual(['sky', 'sky-ground']);
		const whole = forwardSkyFieldFromInput(above(1).sky)!.rgb;
		const [upper, lower] = halves.map((half) =>
			half.kind === 'sky' && half.field.kind === 'lat-long-grid' ? half.field.rgb : [],
		);
		expect(whole.map((_, i) => upper![i]! + lower![i]!)).toEqual([...whole]);
		expect(whole.every((_, i) => upper![i] === 0 || lower![i] === 0)).toBe(true);

		// Neither half of an even sky has a halo, whose light would be drawn a few rays at a time.
		for (const half of halves)
			expect(half.kind === 'sky' && skySplit(half)?.total).toBeCloseTo(0, 9);

		const kept = relightSourceDescriptorsFromAdmitted(halves);
		const said = classifyRetainedGains(
			{ baseSources: Object.fromEntries(kept.map((k) => [k.sourceId, k])), residualSources: [] },
			relightSourceDescriptorsFromAdmitted(admittedOf(1.5)),
		);
		expect(said).toMatchObject({ ok: true, gains: { 'sky-ground': 1 } });
		expect(said.ok && said.gains.sky).toBeCloseTo(1.5, 6);
	});

	it('keeps the light and the colour of a sky that changes fast at the horizon', () => {
		const uniform = uniformSky(1);
		const data = new Float32Array(uniform.field.data as ArrayLike<number>);
		const { width, height } = uniform.field;
		for (let y = 0; y < height; y++) {
			const glow = Math.exp(-(((y + 0.5) / height - 0.5) ** 2) / 0.002);
			for (let x = 0; x < width; x++) data[(y * width + x) * 3] = 1 + 5 * glow;
		}
		const sky = { ...uniform, field: { ...uniform.field, data } } as typeof uniform;
		const field = forwardSkyFieldFromInput(sky)!;
		const map = rehydrateSkyRadianceMap(sky.field);
		for (const normal of [[0, 1, 0], [1, 0, 0], [0, 0, -1]] as const) {
			const sums = { cells: [0, 0, 0], sky: [0, 0, 0] };
			const [rows, columns] = [240, 240];
			for (let j = 0; j < rows; j++)
				for (let i = 0; i < columns; i++) {
					const y = 1 - (j + 0.5) / rows;
					const phi = ((i + 0.5) / columns) * 2 * Math.PI;
					const r = Math.sqrt(1 - y * y);
					const d: [number, number, number] = [r * Math.cos(phi), y, r * Math.sin(phi)];
					const cos = d[0] * normal[0] + d[1] * normal[1] + d[2] * normal[2];
					if (!(cos > 0)) continue;
					const cell = evaluateForwardSkyField(field, d).radiance;
					const exact = map.sample(d);
					for (let c = 0; c < 3; c++) {
						sums.cells[c]! += cos * cell[c]!;
						sums.sky[c]! += cos * exact[c]!;
					}
				}
			for (let c = 0; c < 3; c++)
				expect(Math.abs(sums.cells[c]! / sums.sky[c]! - 1)).toBeLessThan(0.02);
		}
	});

	it('admits specular and dielectric casters independently and refuses only an unqualified dielectric caster', async () => {
		const glass = createOpticalSolidMaterial(GLASS);
		setUuid(glass, 'ws1-caster-glass');
		const slab = new Mesh(new BoxGeometry(0.4, 2, 2), glass);
		slab.uuid = 'ws1-caster-slab';
		const mirrorMat = new MeshStandardMaterial({ metalness: 1, roughness: 0 });
		setUuid(mirrorMat, 'ws1-caster-mirror');
		const mirror = new Mesh(new PlaneGeometry(1, 1), mirrorMat);
		mirror.uuid = 'ws1-caster-mirror';
		const world = opticalWorld([slab, mirror]);
		await world.install();
		const shading = new Map<string, import('$lib/render/optics/types').SurfaceShading>([
			[
				mirrorMat.uuid,
				{ rho: [0, 0, 0], f0: [0.9, 0.9, 0.9], roughness: 0, metalness: 1, emission: [0, 0, 0], labels: [] },
			],
		]);
		const scan = scanCausticCasters(world.scene as OpticalScene, shading);
		expect(scan.kind).toBe('casters');
		expect(scan.admission.find((c) => c.kind === 'dielectric')?.admitted).toBe(true);
		expect(scan.admission.find((c) => c.kind === 'specular')?.admitted).toBe(true);
		expect(scan.casters).toContain(mirrorMat.uuid);
	});

	it('publishes a sky source through dielectric and specular casters without an untransported-sky label', async () => {
		const fixture = await mirrorScene({ dielectric: true });
		(fixture.sources as { sky: unknown }).sky = uniformSky(2);
		(fixture.sources as { key: string }).key = 'sun+sky';
		const d1 = await fixture.host.run(1, fixture.epoch(), fixture.d1Job());
		expect(d1.status).toBe('published');
		const outcome = await produceCaustic(
			fixture.world.scene,
			fixture.host,
			2,
			fixture.epoch(),
			fixture.causticJob({ replicates: 2, rootsPerReplicate: 128, cellSizeM: 0.25 }),
			() => false,
		);
		expect(outcome.status).toBe('published');
		if (outcome.status !== 'published') return;
		expect(outcome.report.sources).toContain('sky');
		expect(outcome.report.untransported).toEqual([]);
		expect(outcome.report.labels).not.toContain('untransported-sky');
		expect(outcome.report.labels).toContain('dielectric-caster-active');
		expect(outcome.report.transmissionFallback).toBeNull();
	}, 60000);

	it('withholds with labelled raster-only fallback when every dielectric caster is refused', async () => {
		const glass = createOpticalSolidMaterial(GLASS);
		setUuid(glass, 'ws1-overlap-glass');
		const a = new Mesh(new BoxGeometry(0.6, 0.6, 0.6), glass);
		a.uuid = 'ws1-overlap-a';
		const b = new Mesh(new BoxGeometry(0.6, 0.6, 0.6), glass);
		b.uuid = 'ws1-overlap-b';
		b.position.set(0.2, 0, 0);
		const world = opticalWorld([a, b]);
		await world.install();
		const scan = scanCausticCasters(world.scene as OpticalScene, new Map());
		expect(scan.kind).toBe('none');
		expect(scan.admission.some((c) => c.kind === 'dielectric' && !c.admitted)).toBe(true);

		const host = createDiffuseHost(world.scene);
		host.installed(world.take());
		const sources: DiffuseSources = {
			sky: null,
			lights: [
				{
					kind: 'distant',
					key: 'sun',
					direction: [-Math.SQRT1_2, Math.SQRT1_2, 0],
					irradiance: [1, 1, 1],
				},
			],
			key: 'sun',
		};
		const job: CausticJob = {
			revision: 'rev-1',
			route: 'd1-coupled',
			sources,
			reflectance: [],
			options: PRODUCTION_DIFFUSE_OPTIONS,
			shading: [],
		};
		const outcome = await produceCaustic(
			world.scene,
			host,
			1,
			world.scene.epoch()!,
			job,
			() => false,
		);
		expect(outcome.status).toBe('withheld');
		if (outcome.status !== 'withheld') return;
		expect(outcome.reason).toBe('caustic-caster-refused');
		expect(outcome.report.transmissionFallback).toBe('preview-approx-transmission');
		expect(outcome.report.labels).toContain('preview-approx-transmission');
		expect(outcome.report.labels.some((label) => label.startsWith('caster-refused:'))).toBe(true);
		expect(outcome.report.labels).not.toContain('dielectric-caster-active');
		expect(
			outcome.report.casterAdmission.some((entry) => entry.kind === 'dielectric' && !entry.admitted),
		).toBe(true);

		// Controller presentation exposes the labelled fallback while the refusal is retained.
		const root = new Group();
		const mesh = new Mesh(
			new PlaneGeometry(1, 1),
			new MeshStandardMaterial({ metalness: 1, roughness: 0 }),
		);
		root.add(mesh);
		root.updateMatrixWorld(true);
		const controller = createCausticController({
			client: {
				epoch: () => world.scene.epoch()!,
				dependencyKey: () => 'dep-1',
				caustic: async () => outcome,
			},
			settled: () => ({
				serial: 1,
				sources: {
					sky: sources.sky,
					lights: [...sources.lights],
					key: sources.key,
					skyIrradiance: [0, 0, 0],
					fog: undefined,
				},
				reflectance: [],
				labels: [],
			}),
			roots: () => [root],
			invalidate: () => {},
		});
		try {
			controller.read();
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(controller.stats().lastStatus).toBe('withheld');
			expect(controller.stats().transmissionFallback).toBe('preview-approx-transmission');
		} finally {
			controller.dispose();
		}
	});

	it('keeps an admitted specular caster while refusing overlapping dielectric casters with a scoped fallback', async () => {
		const floorMat = lambert(0.5, DoubleSide);
		setUuid(floorMat, 'ws1-mixed-floor');
		const floor = new Mesh(new PlaneGeometry(4, 4), floorMat);
		floor.uuid = 'ws1-mixed-floor';
		floor.rotation.x = -Math.PI / 2;
		const mirrorMat = new MeshStandardMaterial({ metalness: 1, roughness: 0 });
		setUuid(mirrorMat, 'ws1-mixed-mirror');
		const mirror = new Mesh(new PlaneGeometry(1, 1), mirrorMat);
		mirror.uuid = 'ws1-mixed-mirror';
		mirror.position.set(-1, 1, 0);
		mirror.rotation.y = Math.PI / 2;
		const glass = createOpticalSolidMaterial(GLASS);
		setUuid(glass, 'ws1-mixed-glass');
		const a = new Mesh(new BoxGeometry(0.5, 0.5, 0.5), glass);
		a.uuid = 'ws1-mixed-a';
		a.position.set(1, 0.75, 0);
		const b = new Mesh(new BoxGeometry(0.5, 0.5, 0.5), glass);
		b.uuid = 'ws1-mixed-b';
		b.position.set(1.2, 0.75, 0);
		const world = opticalWorld([floor, mirror, a, b]);
		await world.install();
		const host = createDiffuseHost(world.scene);
		host.installed(world.take());
		const shading: [string, import('$lib/render/optics/types').SurfaceShading][] = [
			[floorMat.uuid, opaqueShading({ rho: [0.5, 0.5, 0.5] })],
			[
				mirrorMat.uuid,
				opaqueShading({ f0: [0.9, 0.9, 0.9], metalness: 1, roughness: 0 }),
			],
			[glass.uuid, opaqueShading()],
		];
		const sources: DiffuseSources = {
			sky: null,
			lights: [
				{
					kind: 'distant',
					key: 'sun',
					direction: [Math.SQRT1_2, Math.SQRT1_2, 0],
					irradiance: [SUN_E, SUN_E, SUN_E],
				},
			],
			key: 'sun',
		};
		const reflectance: DiffuseJob['reflectance'] = [
			[floorMat.uuid, { rho: [0.5, 0.5, 0.5] }],
			[mirrorMat.uuid, { rho: [0, 0, 0] }],
		];
		const scan = scanCausticCasters(world.scene as OpticalScene, new Map(shading));
		expect(scan.kind).toBe('casters');
		expect(scan.admission.some((entry) => entry.kind === 'specular' && entry.admitted)).toBe(true);
		const dielectric = scan.admission.filter((entry) => entry.kind === 'dielectric');
		expect(dielectric.length).toBe(2);
		expect(dielectric.every((entry) => !entry.admitted)).toBe(true);
		expect(scan.casters).toContain(mirrorMat.uuid);
		expect(scan.casters).not.toContain(glass.uuid);

		const d1 = await host.run(1, world.scene.epoch()!, {
			options: PRODUCTION_DIFFUSE_OPTIONS,
			reflectance,
			sources,
			receivers: [],
			gatherRays: 0,
		});
		expect(d1.status).toBe('published');
		const outcome = await produceCaustic(
			world.scene,
			host,
			2,
			world.scene.epoch()!,
			{
				revision: 'rev-mixed',
				sources,
				reflectance,
				options: PRODUCTION_DIFFUSE_OPTIONS,
				shading,
				budget: { replicates: 2, rootsPerReplicate: 128, cellSizeM: 0.25 },
			},
			() => false,
		);
		if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
		expect(outcome.report.sources).toContain('sun');
		expect(outcome.report.casters.filter((id) => id === mirrorMat.uuid)).toHaveLength(1);
		expect(outcome.report.casters).not.toContain(glass.uuid);
		expect(outcome.report.casterAdmission.some((entry) => entry.kind === 'specular' && entry.admitted)).toBe(
			true,
		);
		expect(
			outcome.report.casterAdmission
				.filter((entry) => entry.kind === 'dielectric')
				.every((entry) => !entry.admitted),
		).toBe(true);
		expect(outcome.report.labels).toContain('caster-refused:solid-overlapping-media');
		expect(outcome.report.labels).toContain('preview-approx-transmission');
		expect(outcome.report.labels).not.toContain('dielectric-caster-active');
		expect(outcome.report.transmissionFallback).toBe('preview-approx-transmission');
	}, 60000);

	it('reports preview-approx-transmission on cold start when the scene has a dielectric caster and no report yet', async () => {
		const { scene } = await glassScene();
		const root = new Group();
		root.add(new Mesh(new BoxGeometry(0.4, 2, 2), createOpticalSolidMaterial(GLASS)));
		root.updateMatrixWorld(true);
		const controller = createCausticController({
			client: {
				epoch: () => scene.epoch()!,
				dependencyKey: () => 'dep-cold',
				caustic: () => new Promise(() => {}),
			},
			settled: () => ({
				serial: 1,
				sources: {
					sky: null,
					lights: [],
					key: 'none',
					skyIrradiance: [0, 0, 0],
					fog: undefined,
				},
				reflectance: [],
				labels: [],
			}),
			roots: () => [root],
			invalidate: () => {},
		});
		try {
			expect(controller.stats().lastReport).toBeNull();
			expect(controller.stats().transmissionFallback).toBe('preview-approx-transmission');
			controller.read();
			await new Promise((r) => setTimeout(r, 0));
			expect(controller.stats().lastReport).toBeNull();
			expect(controller.stats().transmissionFallback).toBe('preview-approx-transmission');
		} finally {
			controller.dispose();
		}
	});

	it('keys physical participants by the authored material while a presentation binding is shown', () => {
		const authored = new MeshStandardMaterial({ color: '#a9d6ea', roughness: 0.04 });
		const mirrorAuthored = new MeshStandardMaterial({ color: '#ffffff', roughness: 0, metalness: 1 });
		const pane: Mesh = new Mesh(new PlaneGeometry(1, 1), authored);
		const mirror: Mesh = new Mesh(new PlaneGeometry(1, 1), mirrorAuthored);
		const root = new Group();
		root.add(pane, mirror);
		const before = participants([root]);
		expect(before[0]!.source[0]).toBe(authored);
		expect(before[1]!.source[0]).toBe(mirrorAuthored);
		// Frame optics swaps in tagged presentation materials while the occurrence is
		// admitted and restores the authored ones when it is released.
		const paneBinding = new MeshBasicMaterial();
		const undoPane = tagCaptureQuiet(paneBinding, { kind: 'hide', authored });
		const mirrorBinding = new MeshBasicMaterial();
		const undoMirror = tagCaptureQuiet(mirrorBinding, {
			kind: 'material',
			material: mirrorAuthored,
		});
		pane.material = paneBinding;
		mirror.material = mirrorBinding;
		try {
			// Camera-driven binding admission never changes the shading table's materials.
			const bound = participants([root]);
			expect(bound[0]!.source[0]).toBe(authored);
			expect(bound[1]!.source[0]).toBe(mirrorAuthored);
		} finally {
			undoPane();
			undoMirror();
			pane.material = authored;
			mirror.material = mirrorAuthored;
		}
	});
});
