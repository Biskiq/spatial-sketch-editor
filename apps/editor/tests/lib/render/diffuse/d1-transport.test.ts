/**
 * D1 transport witnesses: analytic patch exchange, the white-furnace and open-sky
 * identities, lossless withholding, source/exposure scaling, the production
 * reflectance adapter and contact cuts.
 */
import { describe, expect, it } from 'vitest';
import {
	Box3, BoxGeometry, type BufferAttribute, BufferGeometry, DataUtils, ExtrudeGeometry, Float32BufferAttribute, Mesh,
	MeshBasicMaterial, MeshLambertMaterial, MeshPhysicalMaterial, MeshStandardMaterial, Shape, Texture, TorusGeometry,
} from 'three';
// @ts-expect-error three publishes no declaration for its source LUT module.
import { getDFGLUT } from 'three/src/renderers/shaders/DFGLUTData.js';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { participantReflectance } from '$lib/render/diffuse/binding';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import { DFG_AT_FLUX, interfaceTransmission, reflectanceOf } from '$lib/render/diffuse/reflectance';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import { createGeometryStore } from '$lib/render/resources/geometry-store';
import { FLUX_NODES, GRAZING_POWER, GRAZING_SCALE } from '$lib/render/skylight/bounce-material';
import { card, group, lambert, sealedRoom, uniformSky } from './fixtures';
import { opticalWorld } from './world';

const fromHalf = DataUtils.fromHalfFloat;
const NONE: DiffuseSources = { sky: null, lights: [], key: 'none' };
const point = (position: [number, number, number], i: number): DiffuseSources => ({
	sky: null, lights: [{ kind: 'point', key: 'p', position, intensity: [i, i, i] }], key: 'point',
});

describe('D1 analytic transport and solve', () => {
	it('estimates the coaxial unit-square form factor and keeps exchange reciprocal', async () => {
		const world = opticalWorld([group(
			card([0, 0, 0], [0, 1, 0], 1, lambert(0.5)),
			card([0, 1, 0], [0, -1, 0], 1, lambert(0.5)),
		)]);
		await world.install();
		const result = await new DiffuseEngine({ patch: 1, rays: 8192, maxRays: 8192 }).update(world.scene, {
			reflectance: world.reflectance(), sources: NONE, receivers: [], changes: world.take(),
		});
		if (result === 'cancelled') throw new Error('cancelled');
		const analytic = 0.19982;
		expect(result.patches.keys).toHaveLength(2);
		expect(result.operator.nonzeros).toBe(2);
		expect(Math.abs(result.operator.rawMass / 2 - analytic)).toBeLessThan(
			3 * Math.sqrt((analytic * (1 - analytic)) / 8192),
		);
	});

	it('closes the white-furnace energy identity in a sealed room', async () => {
		const rho = 0.82;
		const world = opticalWorld([group(sealedRoom([4, 3, 5], lambert(rho)))]);
		await world.install();
		const result = await new DiffuseEngine({ rays: 256, maxRays: 256, tolerance: 1e-6 }).update(world.scene, {
			reflectance: world.reflectance(), sources: point([1.3, 1.7, 2.1], 40), receivers: [], changes: world.take(),
		});
		if (result === 'cancelled') throw new Error('cancelled');
		expect(result.status).toBe('converged');
		const { area, h0, b } = result.patches;
		let injected = 0;
		let reflected = 0;
		for (let i = 0; i < area.length; i++) {
			injected += area[i]! * h0[i * 3]!;
			reflected += area[i]! * b[i * 3]!;
		}
		// Every exchange ray lands on a patch: Σ A B = ρ Σ A H0 / (1 − ρ).
		expect(Math.abs(reflected / ((rho * injected) / (1 - rho)) - 1)).toBeLessThan(1e-4);
	});

	it('passes bounced light on by the sheen of dull surfaces too, and tells the matte part apart', async () => {
		const [rho, gloss] = [0.7, 0.05];
		const world = opticalWorld([group(sealedRoom([4, 3, 5], lambert(rho)))]);
		await world.install();
		const engine = new DiffuseEngine({ rays: 256, maxRays: 256, tolerance: 1e-6 });
		const result = await engine.update(world.scene, {
			reflectance: new Map([...world.reflectance()].map(([id, entry]) => [id, { ...entry, gloss: [gloss, gloss, gloss] }])),
			sources: point([1.3, 1.7, 2.1], 40), receivers: [], changes: world.take(),
		});
		if (result === 'cancelled') throw new Error('cancelled');
		const { area, h0, b } = result.patches;
		const state = engine.closure()!.state!();
		const sum = (of: ArrayLike<number>) => area.reduce((all, a, i) => all + a * of[i * 3]!, 0);
		// Straight from the lamp only the matte part counts: G4 follows the rest.
		const first = rho * sum(h0);
		expect(sum(b) / (first / (1 - rho - gloss))).toBeCloseTo(1, 4);
		const matte = first + (rho / (rho + gloss)) * (sum(b) - first);
		expect(sum(state.exitance) / matte).toBeCloseTo(1, 6);
	});

	it('withholds a lossless sealed room with a source instead of altering albedo', async () => {
		const world = opticalWorld([group(sealedRoom([3, 3, 3], lambert(1)))]);
		await world.install();
		const result = await new DiffuseEngine({ rays: 64, maxRays: 64 }).update(world.scene, {
			reflectance: world.reflectance(), sources: point([1.5, 1.5, 1.5], 10), receivers: [], changes: world.take(),
		});
		if (result === 'cancelled') throw new Error('cancelled');
		expect(result.status).toBe('unsupported-lossless');
		expect(result.labels).toContain('unsupported-lossless');
		expect([...result.patches.rho].every((v) => v === 1)).toBe(true);
		expect(result.patches.withheld.every((v) => v === 1)).toBe(true);
	});

	it('reports open-sky irradiance πL and nonzero incident light on a black receiver', async () => {
		const L = 1000;
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0));
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		await world.install();
		const result = await new DiffuseEngine({ rays: 256, maxRays: 256 }).update(world.scene, {
			reflectance: world.reflectance(),
			sources: { sky: uniformSky(L), lights: [], key: 'sky' },
			receivers: [{ position: [0, 5, 10], normal: [0, 1, 0] }, { position: [0, 0, -1.5], normal: [0, 1, 0] }],
			changes: world.take(), gatherRays: 4096,
		});
		if (result === 'cancelled') throw new Error('cancelled');
		const { sky, bounceOne, remaining } = result.receivers;
		// Unobstructed upward receiver: exactly πL (uniform sky above and below).
		expect(sky[0]! / (Math.PI * L)).toBeCloseTo(1, 6);
		expect(bounceOne[0]).toBe(0);
		// The black floor near the wall: sky blocked by the wall, bounce from the wall.
		expect(bounceOne[3]!).toBeGreaterThan(0);
		expect(sky[3]! + bounceOne[3]! + remaining[3]!).toBeGreaterThan(0);
		// A black receiver patch reflects nothing.
		const floorPatches = result.patches.keys.map((key, i) => [key, i] as const)
			.filter(([, i]) => result.patches.rho[i * 3] === 0);
		expect(floorPatches.length).toBeGreaterThan(0);
		for (const [, i] of floorPatches) expect(result.patches.b[i * 3]).toBe(0);
	});

	it('scales with the source and carries no exposure dependency', async () => {
		// D1 works in scene radiometry: no exposure, tone map or output transfer enters
		// a job, so a source ×1000 scales every component and display texel by 1000.
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.3));
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		await world.install();
		const changes = world.take();
		const run = async (k: number) => {
			const result = await new DiffuseEngine({ rays: 128, maxRays: 128, tolerance: 1e-9 }).update(world.scene, {
				reflectance: world.reflectance(),
				sources: {
					sky: uniformSky(k),
					lights: [{ kind: 'point', key: 'p', position: [0.4, 1.2, -1], intensity: [k, k, k] }],
					key: `k${k}`,
				},
				receivers: [{ position: [0, 0.01, -1.5], normal: [0, 1, 0] }],
				changes, gatherRays: 512,
				display: { level: 'coarse', sites: [[0.3, 0.6, -1.1]], charts: null, sky: null },
			});
			if (result === 'cancelled') throw new Error('cancelled');
			return result;
		};
		const [a, b] = [await run(1), await run(1000)];
		for (const key of ['direct', 'sky', 'bounceOne', 'remaining'] as const)
			for (let i = 0; i < a.receivers[key].length; i++)
				expect(b.receivers[key][i]!).toBeCloseTo(a.receivers[key][i]! * 1000, 6);
		const decode = (r: typeof a) =>
			Array.from(r.display!.irradiance, (h) => fromHalf(h) * 2 ** -r.display!.exponent);
		const [da, db] = [decode(a), decode(b)];
		for (let i = 0; i < da.length; i++)
			if (da[i]! > 1e-3) expect(Math.abs(db[i]! / (1000 * da[i]!) - 1)).toBeLessThan(2e-3);
	});
});

describe('D1 production reflectance adapter', () => {
	it('matches three.js DFG LUT at the LF6 flux nodes and bounds interface loss', () => {
		const data = (getDFGLUT() as { image: { data: Uint16Array } }).image.data;
		const at = (x: number, y: number, c: number) => fromHalf(data[2 * (y * 16 + x) + c]!);
		FLUX_NODES.forEach(([mu], node) => {
			const v = Math.min(15, Math.max(0, mu * 16 - 0.5));
			const y0 = Math.floor(v);
			const t = v - y0;
			for (let x = 0; x < 16; x++)
				for (let c = 0; c < 2; c++)
					expect(DFG_AT_FLUX[node]![2 * x + c]).toBeCloseTo(
						(1 - t) * at(x, y0, c) + t * at(x, Math.min(15, y0 + 1), c), 5,
					);
		});
		for (const roughness of [0.0525, 0.5, 1]) {
			const mean = interfaceTransmission(0.04, 1, roughness);
			for (let step = 0; step <= 20; step++) {
				const mu = step / 20;
				const direct = 1 - (0.04 + 0.96 * GRAZING_SCALE * (1 - mu) ** GRAZING_POWER);
				expect(Math.abs(direct - mean) / direct).toBeLessThan(0.05);
			}
		}
	});

	it('derives rho without altering authored colour and labels non-Lambert reads', () => {
		const lambert = reflectanceOf(new MeshLambertMaterial({ color: 0x808080 }));
		const grey = new MeshLambertMaterial({ color: 0x808080 }).color.r;
		expect(lambert).toEqual({ rho: [grey, grey, grey], labels: [] });

		const dielectric = new MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
		const plain = reflectanceOf(dielectric);
		expect(plain.labels).toEqual([]);
		expect(plain.rho[0]).toBeGreaterThan(0.9);
		expect(plain.rho[0]).toBeLessThan(0.98);
		expect(dielectric.color.r).toBe(1);
		// A dull surface reflects the rest off its interface. A smooth one sends it one way only.
		expect(plain.rho[0] + plain.gloss![0]).toBeCloseTo(1, 12);
		expect(reflectanceOf(new MeshStandardMaterial({ roughness: 0.2 })).gloss).toBeUndefined();
		expect(reflectanceOf(new MeshStandardMaterial({ roughness: 0.6, metalness: 1 })).gloss![0]).toBeGreaterThan(0.8);

		expect(reflectanceOf(new MeshStandardMaterial({ metalness: 1 })).rho).toEqual([0, 0, 0]);
		expect(reflectanceOf(new MeshStandardMaterial({ metalness: 0.5 })).labels).toContain('metallic');
		expect(reflectanceOf(new MeshStandardMaterial({ map: new Texture() })).labels).toContain('textured-reflectance');
		expect(reflectanceOf(new MeshStandardMaterial({ emissive: 0xffffff })).labels).toContain('emissive');
		expect(reflectanceOf(new MeshPhysicalMaterial({ transmission: 1 })).labels).toContain('transmissive');
		expect(reflectanceOf(new MeshPhysicalMaterial({ sheen: 1 }))).toEqual({ rho: [0, 0, 0], labels: ['unqualified-lobe'] });
		expect(reflectanceOf(new MeshBasicMaterial())).toEqual({ rho: [0, 0, 0], labels: ['unlit'] });
		const coat = reflectanceOf(new MeshPhysicalMaterial({ clearcoat: 1, roughness: 1 }));
		expect(coat.rho[0]).toBeLessThan(plain.rho[0]);

		const opaque = new MeshStandardMaterial();
		const cutout = new MeshStandardMaterial({ alphaMap: new Texture(), alphaTest: 0.5 });
		const blended = new MeshStandardMaterial({ alphaMap: new Texture(), transparent: true });
		const entries = [opaque, cutout, blended].map((material) => ({
			mesh: new Mesh(new BoxGeometry(), material), source: [material], uncertain: false,
		}));
		const { table } = participantReflectance(entries as never);
		const labels = new Map(table.map(([uuid, entry]) => [uuid, entry.labels]));
		expect(labels.get(opaque.uuid)).not.toContain('alpha-channel-divergence');
		expect(labels.get(cutout.uuid)).toContain('alpha-channel-divergence');
		expect(labels.get(blended.uuid)).not.toContain('alpha-channel-divergence');
	});
});

const FLOOR = 16;
const FLOOR_RHO = 0.5;

async function exposedFloor(solid: Mesh) {
	const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(FLOOR_RHO));
	const world = opticalWorld([group(floor, solid)]);
	await world.install();
	const result = await new DiffuseEngine({ rays: 16, maxRays: 16 }).update(world.scene, {
		reflectance: world.reflectance(), sources: NONE, receivers: [], changes: world.take(),
	});
	if (result === 'cancelled') throw new Error('cancelled');
	let area = 0;
	result.patches.area.forEach((a, i) => {
		if (result.patches.rho[i * 3] === FLOOR_RHO) area += a;
	});
	return { area, contact: result.work.contact, labels: result.labels };
}

function resting(geometry: BufferGeometry, place: (mesh: Mesh) => void = () => {}) {
	const mesh = new Mesh(geometry, lambert(0.7));
	place(mesh);
	mesh.updateMatrixWorld(true);
	return mesh;
}

/** An L-shaped prism (non-convex, closed), footprint 3 m² in x–z, 1 m tall. */
function lPrism() {
	const shape = new Shape();
	shape.moveTo(0, 0); shape.lineTo(2, 0); shape.lineTo(2, 1); shape.lineTo(1, 1); shape.lineTo(1, 2); shape.lineTo(0, 2);
	shape.closePath();
	const geometry = new ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false });
	// Shape lies in x–y and extrudes along +z: lay it on the floor (y up).
	geometry.rotateX(Math.PI / 2);
	geometry.translate(-1, 1, -1);
	// One material over caps and sides (ExtrudeGeometry groups them as 0 and 1).
	geometry.clearGroups();
	return geometry;
}

describe('D1 contact cuts', () => {
	it('removes exactly the footprint of an axis-aligned or mirrored box', async () => {
		const box = resting(new BoxGeometry(1, 1, 1), (m) => m.position.set(0.3, 0.5, -0.2));
		const axis = await exposedFloor(box);
		// Within the coordinate tolerance band along the footprint's perimeter.
		expect(axis.area).toBeCloseTo(FLOOR - 1, 4);

		const mirrored = resting(new BoxGeometry(1, 1, 2), (m) => {
			m.position.set(0.1, 0.5, 0.2);
			m.scale.set(-1, 1, 1);
		});
		const flipped = await exposedFloor(mirrored);
		expect(flipped.area).toBeCloseTo(FLOOR - 2, 4);
	});

	it('removes a non-convex footprint exactly, at any angle', async () => {
		for (const angle of [0, 0.37]) {
			const { area, labels } = await exposedFloor(resting(lPrism(), (m) => { m.rotation.y = angle; }));
			expect(area).toBeCloseTo(FLOOR - 3, 4);
			expect(labels).toEqual([]);
		}
	});

	it('keeps the floor inside a ring, sunk or resting', async () => {
		// An artwork frame laid flat: a closed ring whose opening is not covered.
		const store = createGeometryStore();
		const frame = store.acquire({ kind: 'artwork-frame', outerWidth: 1.2, outerHeight: 0.9, faceMeters: 0.05, depth: 0.03 });
		const ring = 1.2 * 0.9 - 1.1 * 0.8;
		const { min, max } = new Box3().setFromBufferAttribute(frame.geometry.getAttribute('position') as BufferAttribute);
		for (const y of [-min.z, -(min.z + max.z) / 2]) {
			const { area } = await exposedFloor(resting(frame.geometry, (m) => {
				m.rotation.set(-Math.PI / 2, 0, 0.2);
				m.position.set(0.31, y, -0.17);
			}));
			expect(area).toBeCloseTo(FLOOR - ring, 4);
		}
		frame.release();
	});

	it('cuts a curved outline to its facets, however dense', async () => {
		// A torus half sunk: its section is the ring between two regular polygons.
		const section = (tubular: number, size = 1) =>
			(tubular / 2) * Math.sin((2 * Math.PI) / tubular) * (1.25 ** 2 - 0.75 ** 2) * size ** 2;
		const torus = (tubular: number, size = 1) =>
			resting(new TorusGeometry(size, size / 4, 8, tubular).rotateX(-Math.PI / 2));
		const exact = await exposedFloor(torus(48));
		// The outline is taken 13.5 µm above the floor, where walls leaning 22.5° over a
		// 12.6 m perimeter have drawn in by 7e-5 m².
		const drawnIn = 13.5e-6 * Math.tan(Math.PI / 8) * 4 * Math.PI;
		expect(exact.area - (FLOOR - section(48))).toBeCloseTo(drawnIn, 5);

		const dense = await exposedFloor(torus(1000, 0.15));
		expect(dense.area).toBeCloseTo(FLOOR - section(1000, 0.15), 4);
	});

	it('cuts nothing under an open (non-closed) shell and leaks no light under it', async () => {
		// A box without its bottom is no closed solid: the floor keeps its area, and every
		// ray from under it meets the shell's non-receiving inner side and is absorbed.
		const box = new BoxGeometry(1, 1, 1).toNonIndexed();
		const position = box.getAttribute('position');
		const keep: number[] = [];
		for (let v = 0; v < position.count; v += 3) {
			const bottom = [0, 1, 2].every((k) => position.getY(v + k) === -0.5);
			if (!bottom) for (let k = 0; k < 3; k++)
				keep.push(position.getX(v + k), position.getY(v + k), position.getZ(v + k));
		}
		const open = new BufferGeometry();
		open.setAttribute('position', new Float32BufferAttribute(keep, 3));
		open.computeVertexNormals();
		const shell = resting(open, (m) => m.position.set(0, 0.5, 0));
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(FLOOR_RHO));
		const wall = card([0, 1, -1.5], [0, 0, 1], 4, lambert(0.8));
		const world = opticalWorld([group(floor, wall, shell)]);
		await world.install();
		const result = await new DiffuseEngine({ rays: 64, maxRays: 64 }).update(world.scene, {
			reflectance: world.reflectance(),
			sources: { sky: uniformSky(100), lights: [], key: 'sky' },
			receivers: [{ position: [0.1, 0.001, 0.2], normal: [0, 1, 0] }, { position: [1.5, 0.001, 0.5], normal: [0, 1, 0] }],
			changes: world.take(), gatherRays: 1024,
		});
		if (result === 'cancelled') throw new Error('cancelled');
		expect(result.work.contact.clipped).toBe(0);
		const { sky, bounceOne, remaining } = result.receivers;
		expect([sky[0], bounceOne[0], remaining[0]]).toEqual([0, 0, 0]);
		expect(sky[3]! + bounceOne[3]!).toBeGreaterThan(0);
	});

	it('reproduces a full rebuild when a touching solid moves under a surviving component key', async () => {
		// One 2 m floor cell keeps its lowest corner while a resting box slides inside
		// it: the component key and its area survive, its clipped domain does not.
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(FLOOR_RHO));
		const box = resting(new BoxGeometry(0.6, 0.6, 0.6), (m) => m.position.set(-1.2, 0.3, -1.2));
		const world = opticalWorld([group(floor, box)]);
		const options = { patch: 2, rays: 64, maxRays: 64 };
		const request = () => ({
			reflectance: world.reflectance(),
			sources: {
				sky: uniformSky(1),
				lights: [{ kind: 'point' as const, key: 'lamp', position: [-1, 1.5, -1] as Vec3, intensity: [5, 5, 5] as [number, number, number] }],
				key: 'sky+lamp',
			},
			receivers: [-1.6, -1.2, -0.8, -0.4].map((x) => ({ position: [x, 0.001, -1.0] as Vec3, normal: [0, 1, 0] as Vec3 })),
			gatherRays: 64,
		});
		await world.install();
		const retained = new DiffuseEngine(options);
		const cold = (await retained.update(world.scene, { ...request(), changes: world.take() })) as DiffuseResult;
		box.position.x += 0.35;
		box.updateMatrixWorld(true);
		await world.install();
		const incremental = (await retained.update(world.scene, { ...request(), changes: world.take() })) as DiffuseResult;
		const full = (await new DiffuseEngine(options).update(world.scene, { ...request(), changes: [] })) as DiffuseResult;
		// The adverse case: same component keys and areas before and after the move.
		expect(incremental.patches.keys).toEqual(cold.patches.keys);
		expect(Array.from(incremental.patches.area)).toEqual(Array.from(full.patches.area));
		expect(incremental.patches.keys).toEqual(full.patches.keys);
		expect(incremental.operator.rawMass).toBe(full.operator.rawMass);
		expect(Array.from(incremental.patches.h0)).toEqual(Array.from(full.patches.h0));
		for (const key of ['sky', 'direct', 'bounceOne'] as const)
			expect(Array.from(incremental.receivers[key])).toEqual(Array.from(full.receivers[key]));
		expect(incremental.work.exchange.recast + incremental.work.exchange.rays).toBeGreaterThan(0);
	});
});
