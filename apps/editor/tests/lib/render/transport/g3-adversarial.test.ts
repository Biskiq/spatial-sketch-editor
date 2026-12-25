/**
 * G3 · discriminating adversarial witnesses covering MIS conservation across
 * thin sheets and rough dielectrics, NEE unbiasedness, geometric solid
 * admission, D1 diffuse-only closure reconciliation, opaque energy
 * conservation, zero-transmittance Beer robustness, C2 layered shading, and
 * stage lifecycle (pause/abort, material edits, supersession, renderer swap,
 * refused-solid fallback, non-geographic withholding).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	BoxGeometry,
	BufferGeometry,
	Float32BufferAttribute,
	Mesh,
	MeshStandardMaterial,
	PerspectiveCamera,
	PlaneGeometry,
	Scene,
	TorusGeometry,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { evaluateDielectric } from '@portfolio/project-model/materials';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
import { occurrencePath } from '$lib/render/optics/capture';
import { admitLocalSolid } from '$lib/render/optics/solid-admission';
import type { DiffuseLight, DiffuseSources } from '$lib/render/diffuse/types';
import type { Epoch, Install, SurfaceShading } from '$lib/render/optics/types';
import {
	createTraceHost,
	type TraceJob,
	type TraceOutcome,
} from '$lib/render/transport/host';
import { tracePathSample } from '$lib/render/transport/path';
import { sampler } from '$lib/render/transport/random';
import { createG3Stage, REST_MS, type G3LightInputs, type TraceClient } from '$lib/render/transport/stage';
import { uniformSky } from '../diffuse/fixtures';
import { context, estimate, glass, world, type Vec3 } from './fixtures';

const opaque = (over: Partial<SurfaceShading>): SurfaceShading => ({
	rho: [0, 0, 0],
	f0: [0, 0, 0],
	roughness: 1,
	metalness: 0,
	emission: [0, 0, 0],
	labels: [],
	...over,
});

function invertGeometry(g: BufferGeometry) {
	const non = g.toNonIndexed();
	const p = non.getAttribute('position');
	const flipped = new Float32Array(p.count * 3);
	for (let t = 0; t < p.count; t += 3)
		for (const [to, from] of [
			[0, 0],
			[1, 2],
			[2, 1],
		] as const)
			for (let k = 0; k < 3; k++) flipped[3 * (t + to) + k] = p.getComponent(t + from, k);
	const out = new BufferGeometry();
	out.setAttribute('position', new Float32BufferAttribute(flipped, 3));
	return out;
}

describe('G3 adversarial transport & MIS conservation', () => {
	it('CE1: thin-sheet transmission preserves MIS provenance without double counting', async () => {
		const wall = new MeshStandardMaterial();
		const pane = createThinPaneMaterial({ colour: '#ffffff', roughness: 0 }).material;
		const { scene } = await world([
			{ geometry: new BoxGeometry(100, 100, 1), material: wall, at: [0, 0, -0.5] },
			{ geometry: new PlaneGeometry(100, 100), material: pane, at: [0, 0, 1] },
		]);
		const lamp: Extract<DiffuseLight, { kind: 'rect' }> = {
			kind: 'rect',
			key: 'lamp',
			emitter: { kind: 'rect', center: [0, 0, 2], u: [0, 1.5, 0], v: [1.5, 0, 0] },
			radiance: [10, 10, 10],
			shadow: true,
		};
		const shading = new Map([[wall.uuid, opaque({ rho: [0.8, 0.8, 0.8] })]]);
		const ctx = context(scene, [lamp], shading);
		const measured = estimate(ctx, [0, 0, 0.5], [0, 0, -1], 20_000);

		const emissiveMat = new MeshStandardMaterial();
		const { scene: refScene } = await world([
			{ geometry: new BoxGeometry(100, 100, 1), material: wall, at: [0, 0, -0.5] },
			{ geometry: new PlaneGeometry(100, 100), material: pane, at: [0, 0, 1] },
			{ geometry: new BoxGeometry(3, 3, 0.02), material: emissiveMat, at: [0, 0, 2.01] },
		]);
		const refShading = new Map([
			[wall.uuid, opaque({ rho: [0.8, 0.8, 0.8] })],
			[emissiveMat.uuid, opaque({ emission: [10, 10, 10] })],
		]);
		const ref = estimate(context(refScene, [], refShading), [0, 0, 0.5], [0, 0, -1], 20_000);
		const sigma = Math.hypot(measured.sigma[0]!, ref.sigma[0]!);
		expect(Math.abs(measured.mean[0]! - ref.mean[0]!)).toBeLessThan(4 * sigma + 0.02 * ref.mean[0]!);
	});

	it('CE2: rough dielectric exit to air matches unbiased emissive control (no MIS energy loss)', async () => {
		const d = 0.5;
		const { scene } = await world([
			{
				geometry: new BoxGeometry(20, 20, d),
				material: createOpticalSolidMaterial(glass({ roughness: 0.7 })),
				at: [0, 0, 0],
			},
		]);
		const lamp: Extract<DiffuseLight, { kind: 'rect' }> = {
			kind: 'rect',
			key: 'lamp',
			emitter: { kind: 'rect', center: [0, 0, -2.5], u: [0.5, 0, 0], v: [0, 0.5, 0] },
			radiance: [100, 100, 100],
			shadow: true,
		};
		const measured = estimate(context(scene, [lamp]), [0, 0, 2], [0, 0, -1], 30_000);

		const emissiveMat = new MeshStandardMaterial();
		const { scene: refScene } = await world([
			{
				geometry: new BoxGeometry(20, 20, d),
				material: createOpticalSolidMaterial(glass({ roughness: 0.7 })),
				at: [0, 0, 0],
			},
			{ geometry: new BoxGeometry(1, 1, 0.02), material: emissiveMat, at: [0, 0, -2.51] },
		]);
		const refShading = new Map([[emissiveMat.uuid, opaque({ emission: [100, 100, 100] })]]);
		const ref = estimate(context(refScene, [], refShading), [0, 0, 2], [0, 0, -1], 30_000);
		const sigma = Math.hypot(measured.sigma[0]!, ref.sigma[0]!);
		expect(Math.abs(measured.mean[0]! - ref.mean[0]!)).toBeLessThan(4 * sigma + 0.02 * ref.mean[0]!);
	});

	it('CE2b: rough dielectric entry NEE has zero conditioning bias at grazing incidence', async () => {
		const { scene } = await world([
			{
				geometry: new BoxGeometry(20, 20, 1),
				// Opaque interior isolates entry-side reflection NEE from multi-bounce exit NEE.
				material: createOpticalSolidMaterial(
					glass({ roughness: 0.8, transmittance: [0, 0, 0] }),
				),
				at: [0, 0, -0.5],
			},
		]);
		const point: Extract<DiffuseLight, { kind: 'point' }> = {
			kind: 'point',
			key: 'pt',
			position: [0, 0, 2],
			intensity: [100, 100, 100],
			decay: 2,
			range: 0,
			shadow: true,
		};
		const theta = (82 * Math.PI) / 180;
		const dir: Vec3 = [Math.sin(theta), 0, -Math.cos(theta)];
		const origin: Vec3 = [-2 * dir[0], 0, -2 * dir[2]];
		const { mean, sigma } = estimate(context(scene, [point]), origin, dir, 30_000);
		const wo: Vec3 = [-dir[0], -dir[1], -dir[2]];
		const exact = evaluateDielectric({ eta: 1.5, roughness: 0.8 }, wo, [0, 0, 1], 'radiance') * (100 / 4);
		expect(Math.abs(mean[0]! - exact)).toBeLessThan(4 * sigma[0]! + 1e-4 * exact);
	});

	it('CE4: D1 diffuse-only closure preserves glossy dielectric specular highlights', async () => {
		const roughMetal = new MeshStandardMaterial();
		const glossyCard = new MeshStandardMaterial();
		const { scene } = await world([
			{ geometry: new BoxGeometry(50, 50, 1), material: roughMetal, at: [0, 0, -0.5] },
			{ geometry: new BoxGeometry(1, 50, 50), material: glossyCard, at: [4, 0, 0] },
		]);
		const shading = new Map([
			[roughMetal.uuid, opaque({ f0: [0.95, 0.95, 0.95], roughness: 0.05, metalness: 1 })],
			[
				glossyCard.uuid,
				opaque({
					rho: [0.05, 0.05, 0.05],
					f0: [0.04, 0.04, 0.04],
					roughness: 0.05,
					metalness: 0,
				}),
			],
		]);
		const lamp: DiffuseLight = {
			kind: 'rect',
			key: 'lamp',
			emitter: { kind: 'rect', center: [0, 0, 4], u: [0, 2, 0], v: [2, 0, 0] },
			radiance: [500, 500, 500],
			shadow: true,
		};
		const B: Vec3 = [0.5, 0.5, 0.5];
		const withClosure = context(scene, [lamp], shading, {
			closure: { radiance: () => [...B], patches: 1 },
		});
		const specOnlyShading = new Map([
			[roughMetal.uuid, opaque({ f0: [0.95, 0.95, 0.95], roughness: 0.05, metalness: 1 })],
			[glossyCard.uuid, opaque({ rho: [0, 0, 0], f0: [0.04, 0.04, 0.04], roughness: 0.05, metalness: 0 })],
		]);
		const specOnly = context(scene, [lamp], specOnlyShading);
		const dir: Vec3 = [Math.SQRT1_2, 0, -Math.SQRT1_2];
		const closed = estimate(withClosure, [0, 0, 2], dir, 8000);
		const specRef = estimate(specOnly, [0, 0, 2], dir, 8000);
		expect(withClosure.stats.closures).toBeGreaterThan(7500);
		// Closed estimate equals D1's diffuse B (weighted by metal Fresnel ~0.95) plus the full specular highlight!
		const expected = 0.95 * B[0] + specRef.mean[0]!;
		const sigma = Math.hypot(closed.sigma[0]!, specRef.sigma[0]!);
		expect(closed.mean[0]!).toBeGreaterThan(15);
		expect(Math.abs(closed.mean[0]! - expected)).toBeLessThan(4 * sigma + 0.05 * expected);
	});

	it('CE5: opaque dielectric grazing reflection and C2 clearcoat conserve energy (≤ L)', async () => {
		const m = new MeshStandardMaterial();
		const { scene } = await world([
			{ geometry: new BoxGeometry(50, 50, 1), material: m, at: [0, 0, -0.5] },
		]);
		const sky = uniformSky(1);
		const theta = (84 * Math.PI) / 180;
		for (const sh of [
			opaque({ rho: [1, 1, 1], f0: [0.04, 0.04, 0.04], roughness: 0.1, metalness: 0 }),
			opaque({
				rho: [0.9, 0.9, 0.9],
				f0: [0.04, 0.04, 0.04],
				roughness: 0.4,
				metalness: 0,
				clearcoat: 1,
				clearcoatRoughness: 0.08,
			}),
		]) {
			const ctx = context(scene, [], new Map([[m.uuid, sh]]), { sky });
			const { mean, sigma } = estimate(ctx, [0, 0, 2], [Math.sin(theta), 0, -Math.cos(theta)], 8000);
			expect(mean[0]!).toBeLessThan(1.0 + 4 * sigma[0]! + 0.01);
			expect(mean[0]!).toBeGreaterThan(0.5);
		}
	});

	it('CE6: zero-transmittance channel at coincident box edge produces zero NaN throughput', async () => {
		const sky = uniformSky(3);
		const { scene } = await world([
			{
				geometry: new BoxGeometry(2, 2, 2),
				material: createOpticalSolidMaterial(glass({ transmittance: [0, 1, 1], roughness: 0 })),
				at: [0, 0, 0],
			},
		]);
		const ctx = context(scene, [], new Map(), { sky });
		for (let i = 0; i < 200; i++) {
			const eps = (i - 100) * 1e-9;
			estimate(ctx, [0, 0, 0], [Math.SQRT1_2, Math.SQRT1_2 + eps, 0], 10);
		}
		expect(ctx.stats.uncertain['non-finite-throughput'] ?? 0).toBe(0);
	});

	it('G3/G4 contract: excludes caustic class (L S+ D E) from both NEE and BSDF paths while preserving L S+ E', async () => {
		const floor = new MeshStandardMaterial();
		const { scene } = await world([
			{ geometry: new BoxGeometry(40, 40, 0.2), material: floor, at: [0, 0, -0.1] },
			{
				geometry: new BoxGeometry(40, 40, 0.2),
				material: createOpticalSolidMaterial(glass({ roughness: 0 })),
				at: [0, 0, 1.0],
			},
		]);
		const lamp: Extract<DiffuseLight, { kind: 'rect' }> = {
			kind: 'rect',
			key: 'overhead',
			emitter: { kind: 'rect', center: [0, 0, 2.5], u: [0, 6, 0], v: [6, 0, 0] },
			radiance: [200, 200, 200],
			shadow: true,
		};
		const shading = new Map([[floor.uuid, opaque({ rho: [0.8, 0.8, 0.8] })]]);
		// Eye -> Floor (D) -> Glass (S+) -> Lamp (L): G4 caustic class, must be 0!
		const causticCtx = context(scene, [lamp], shading);
		const caustic = estimate(causticCtx, [0, 0, 0.4], [0, 0, -1], 4000);
		expect(caustic.mean[0]).toBe(0);
		expect(causticCtx.stats.causticOmitted).toBeGreaterThan(2000);

		// Positive control: Eye -> Glass (S+) -> Lamp (L) is G3's class and stays bright!
		const directGlassCtx = context(scene, [lamp], shading);
		const directGlass = estimate(directGlassCtx, [0, 0, 0.4], [0, 0, 1], 1000);
		expect(directGlass.mean[0]!).toBeGreaterThan(150);
	});

	it('G3/G4 physical-lobe: C2 craft diffuse excludes L S+ D_craft E while preserving L S_coat S E', async () => {
		// Floor is a C2 clearcoated diffuse material (diffuse base + sharp clearcoat).
		// Glass slab sits above it; overhead lamp illuminates through the glass.
		const craftFloor = new MeshStandardMaterial();
		const { scene } = await world([
			{ geometry: new BoxGeometry(40, 40, 0.2), material: craftFloor, at: [0, 0, -0.1] },
			{
				geometry: new BoxGeometry(40, 40, 0.2),
				material: createOpticalSolidMaterial(glass({ roughness: 0 })),
				at: [0, 0, 1.0],
			},
		]);
		const lamp: Extract<DiffuseLight, { kind: 'rect' }> = {
			kind: 'rect',
			key: 'overhead',
			emitter: { kind: 'rect', center: [0, 0, 2.5], u: [0, 6, 0], v: [6, 0, 0] },
			radiance: [200, 200, 200],
			shadow: true,
		};
		// Pure C2 diffuse-base with zero coat (sheen triggers CraftBsdf with diffuse-only lobes):
		// Eye -> Craft(diffuse) -> Glass(S+) -> Lamp(L) MUST be 0 (caustic excluded)!
		const diffuseCraftShading = new Map([
			[
				craftFloor.uuid,
				opaque({
					rho: [0.8, 0.8, 0.8],
					f0: [0, 0, 0],
					roughness: 0.9,
					metalness: 0,
					sheen: [0.2, 0.2, 0.2],
					sheenRoughness: 0.8,
				}),
			],
		]);
		const diffCtx = context(scene, [lamp], diffuseCraftShading);
		const diffRes = estimate(diffCtx, [0, 0, 0.4], [0, 0, -1], 2000);
		expect(diffRes.mean[0]).toBe(0);
		expect(diffCtx.stats.causticOmitted).toBeGreaterThan(1000);

		// Coated C2 craft surface: coat specular path Eye -> Craft(coat S) -> Glass(S+) -> Lamp(L)
		// is L S+ E (non-caustic) and MUST remain bright, while its diffuse base through glass is 0.
		const coatedShading = new Map([
			[
				craftFloor.uuid,
				opaque({
					rho: [0.8, 0.8, 0.8],
					f0: [0.04, 0.04, 0.04],
					roughness: 0.8,
					metalness: 0,
					clearcoat: 1,
					clearcoatRoughness: 0.02,
				}),
			],
		]);
		const coatedOnlyCoatShading = new Map([
			[
				craftFloor.uuid,
				opaque({
					rho: [0, 0, 0],
					f0: [0.04, 0.04, 0.04],
					roughness: 0.8,
					metalness: 0,
					clearcoat: 1,
					clearcoatRoughness: 0.02,
				}),
			],
		]);
		const coatedCtx = context(scene, [lamp], coatedShading);
		const coatControlCtx = context(scene, [lamp], coatedOnlyCoatShading);
		const coatedRes = estimate(coatedCtx, [0, 0, 0.4], [0, 0, -1], 4000);
		const coatCtrl = estimate(coatControlCtx, [0, 0, 0.4], [0, 0, -1], 4000);
		// Specular coat chain L S_glass S_coat E is preserved (> 0) and diffuse adds zero caustic!
		expect(coatedRes.mean[0]!).toBeGreaterThan(2);
		expect(Math.abs(coatedRes.mean[0]! - coatCtrl.mean[0]!)).toBeLessThan(
			4 * Math.hypot(coatedRes.sigma[0]!, coatCtrl.sigma[0]!) + 0.5,
		);
	});

	it('G3/G4 physical-lobe: combined glossy+diffuse wall excludes specular caustic while preserving diffuse bounce', async () => {
		// Floor (diffuse) views a mixed glossy+diffuse wall (metalness=0, rho=0.6, f0=0.04, r=0.03)
		// lit by a bright small area light; floor is shielded from direct light by a baffle so the
		// only paths are E -> D_floor -> wall -> L.
		const floor = new MeshStandardMaterial();
		const wall = new MeshStandardMaterial();
		const baffle = new MeshStandardMaterial();
		const { scene } = await world([
			{ geometry: new BoxGeometry(10, 10, 0.2), material: floor, at: [0, 0, -0.1] },
			{ geometry: new BoxGeometry(0.2, 10, 6), material: wall, at: [2.0, 0, 3.0] },
			{ geometry: new BoxGeometry(10, 10, 0.2), material: baffle, at: [-4.5, 0, 1.8] },
		]);
		const lamp: Extract<DiffuseLight, { kind: 'rect' }> = {
			kind: 'rect',
			key: 'spot',
			emitter: { kind: 'rect', center: [-1.0, 0, 3.0], u: [0, 0.6, 0], v: [0, 0, 0.6] },
			radiance: [400, 400, 400],
			shadow: true,
		};
		const mixedShading = new Map([
			[floor.uuid, opaque({ rho: [0.8, 0.8, 0.8] })],
			[wall.uuid, opaque({ rho: [0.6, 0.6, 0.6], f0: [0.04, 0.04, 0.04], roughness: 0.03, metalness: 0 })],
			[baffle.uuid, opaque({ rho: [0, 0, 0] })],
		]);
		const diffuseOnlyShading = new Map([
			[floor.uuid, opaque({ rho: [0.8, 0.8, 0.8] })],
			[wall.uuid, opaque({ rho: [0.6, 0.6, 0.6], f0: [0, 0, 0], roughness: 0.9, metalness: 0 })],
			[baffle.uuid, opaque({ rho: [0, 0, 0] })],
		]);
		const mixedCtx = context(scene, [lamp], mixedShading);
		const diffCtx = context(scene, [lamp], diffuseOnlyShading);
		const mixedRes = estimate(mixedCtx, [0, 0, 0.5], [0, 0, -1], 6000);
		const diffRes = estimate(diffCtx, [0, 0, 0.5], [0, 0, -1], 6000);
		// Diffuse bounce L -> D_wall -> D_floor -> E is preserved (> 0.5).
		expect(mixedRes.mean[0]!).toBeGreaterThan(0.5);
		// Specular bounce L -> S_wall -> D_floor -> E is excluded (causticOmitted > 0) and
		// mixed result never exceeds the diffuse-only wall (coupling slightly reduces diffuse by ~4%).
		expect(mixedCtx.stats.causticOmitted).toBeGreaterThan(100);
		expect(mixedRes.mean[0]!).toBeLessThanOrEqual(
			diffRes.mean[0]! + 4 * Math.hypot(mixedRes.sigma[0]!, diffRes.sigma[0]!) + 0.1,
		);
	});

	it('G3/G4 physical-lobe: thin-sheet reflection excludes L R_sheet D E while preserving L R_sheet E and L T_sheet D E', async () => {
		const floor = new MeshStandardMaterial();
		const baffle = new MeshStandardMaterial();
		const sheetMat = createThinPaneMaterial({ colour: '#ffffff', roughness: 0 }).material;
		// Thin sheet at z = 1.0 facing +/-z; baffle at z = 2.0 blocks transmission to overhead sky
		// while a downward-facing lamp at z = 0.6 illuminates the sheet from below (only R_sheet
		// can bounce light from z = 0.6 back down to the floor at z = 0).
		const { scene } = await world([
			{ geometry: new BoxGeometry(20, 20, 0.2), material: floor, at: [0, 0, -0.1] },
			{ geometry: new PlaneGeometry(20, 20), material: sheetMat, at: [0, 0, 1.0] },
			{ geometry: new BoxGeometry(20, 20, 0.2), material: baffle, at: [0, 0, 2.0] },
		]);
		const upwardLamp: Extract<DiffuseLight, { kind: 'rect' }> = {
			kind: 'rect',
			key: 'upward',
			// Normal points +z (toward the sheet above, away from the floor below).
			emitter: { kind: 'rect', center: [0, 0, 0.6], u: [4, 0, 0], v: [0, 4, 0] },
			radiance: [200, 200, 200],
			shadow: true,
		};
		const shading = new Map([
			[floor.uuid, opaque({ rho: [0.8, 0.8, 0.8] })],
			[baffle.uuid, opaque({ rho: [0, 0, 0] })],
		]);
		// 1. E -> Floor (D) -> Sheet (R_sheet) -> UpwardLamp (L): reflected caustic MUST be 0!
		const causticCtx = context(scene, [upwardLamp], shading);
		const causticRes = estimate(causticCtx, [0, 0, 0.3], [0, 0, -1], 4000);
		expect(causticRes.mean[0]).toBe(0);
		expect(causticCtx.stats.causticOmitted).toBeGreaterThan(50);

		// 2. E -> Sheet (R_sheet) -> UpwardLamp (L): direct reflection of lamp in pane is preserved!
		const directReflCtx = context(scene, [upwardLamp], shading);
		const directRefl = estimate(directReflCtx, [0, 0, 0.8], [0, 0, 1], 2000);
		expect(directRefl.mean[0]!).toBeGreaterThan(5);

		// 3. E -> Floor (D) -> Sheet (T_sheet) -> Sky (L): straight-through pane transmission is preserved!
		const openPaneScene = (
			await world([
				{ geometry: new BoxGeometry(20, 20, 0.2), material: floor, at: [0, 0, -0.1] },
				{ geometry: new PlaneGeometry(20, 20), material: sheetMat, at: [0, 0, 1.0] },
			])
		).scene;
		const transCtx = context(openPaneScene, [], shading, { sky: uniformSky(2) });
		const transRes = estimate(transCtx, [0, 0, 0.3], [0, 0, -1], 1000);
		expect(transRes.mean[0]!).toBeGreaterThan(0.8);
	});

	it('G3/G4 physical-lobe: light a matte surface receives through a rough sheet is G4\'s', async () => {
		const floor = new MeshStandardMaterial();
		const pane = createThinPaneMaterial({ colour: '#ffffff', roughness: 0.04 }).material;
		const { scene } = await world([
			{ geometry: new BoxGeometry(20, 20, 0.2), material: floor, at: [0, 0, -0.1] },
			{ geometry: new PlaneGeometry(400, 400), material: pane, at: [0, 0, 1] },
		]);
		const sky = { sky: uniformSky(2) };
		const matte = new Map([[floor.uuid, opaque({ rho: [0.8, 0.8, 0.8] })]]);
		const received = context(scene, [], matte, sky);
		// Not quite nothing: a sliver of sky shows beyond the edges of the pane.
		expect(estimate(received, [0, 0, 0.3], [0, 0, -1], 500).mean[0]!).toBeLessThan(1e-3);
		expect(received.stats.causticOmitted).toBeGreaterThan(400);

		// Seen through the pane, or in a mirror below it, the sky stays G3's.
		const seen = estimate(context(scene, [], matte, sky), [0, 0, 0.3], [0, 0, 1], 500);
		expect(seen.mean[0]!).toBeGreaterThan(1);
		const mirror = new Map([[floor.uuid, opaque({ f0: [1, 1, 1], roughness: 0.3, metalness: 1 })]]);
		const reflected = estimate(context(scene, [], mirror, sky), [0, 0, 0.3], [0, 0, -1], 500);
		expect(reflected.mean[0]!).toBeGreaterThan(1);
		// A glossy coat over the matte floor keeps only what the coat reflects.
		const coat = opaque({ rho: [0.8, 0.8, 0.8], f0: [0.04, 0.04, 0.04], roughness: 0.3 });
		const coated = context(scene, [], new Map([[floor.uuid, coat]]), sky);
		const glossy = estimate(coated, [0, 0, 0.3], [0, 0, -1], 4000).mean[0]!;
		expect(glossy).toBeGreaterThan(0.02);
		expect(glossy).toBeLessThan(0.2);
	});

	it('G3/G4 emitter-type: emissive mesh excludes L_mesh S+ D E while preserving L_mesh S+ E and L_mesh D E', async () => {
		const floor = new MeshStandardMaterial();
		const glow = new MeshStandardMaterial();
		const { scene } = await world([
			{ geometry: new BoxGeometry(40, 40, 0.2), material: floor, at: [0, 0, -0.1] },
			{
				geometry: new BoxGeometry(40, 40, 0.2),
				material: createOpticalSolidMaterial(glass({ roughness: 0 })),
				at: [0, 0, 1.0],
			},
			{ geometry: new BoxGeometry(40, 40, 0.2), material: glow, at: [0, 0, 2.5] },
		]);
		const shading = new Map([
			[floor.uuid, opaque({ rho: [0.8, 0.8, 0.8] })],
			[glow.uuid, opaque({ rho: [0, 0, 0], emission: [50, 50, 50] })],
		]);
		// 1. E -> Floor (D) -> Glass (S+) -> EmissiveMesh (L_mesh): MUST be 0!
		const causticCtx = context(scene, [], shading);
		const causticRes = estimate(causticCtx, [0, 0, 0.4], [0, 0, -1], 2000);
		expect(causticRes.mean[0]).toBe(0);
		expect(causticCtx.stats.causticOmitted).toBeGreaterThan(1000);

		// 2. E -> Glass (S+) -> EmissiveMesh (L_mesh): direct view through glass MUST be preserved!
		const throughGlassCtx = context(scene, [], shading);
		const throughGlass = estimate(throughGlassCtx, [0, 0, 0.4], [0, 0, 1], 1000);
		expect(throughGlass.mean[0]!).toBeGreaterThan(40);

		// 3. E -> Floor (D) -> EmissiveMesh (L_mesh) without glass: direct diffuse illumination preserved!
		const noGlassScene = (
			await world([
				{ geometry: new BoxGeometry(40, 40, 0.2), material: floor, at: [0, 0, -0.1] },
				{ geometry: new BoxGeometry(40, 40, 0.2), material: glow, at: [0, 0, 2.5] },
			])
		).scene;
		const directDiffCtx = context(noGlassScene, [], shading);
		const directDiff = estimate(directDiffCtx, [0, 0, 0.4], [0, 0, -1], 1000);
		expect(directDiff.mean[0]!).toBeGreaterThan(30);
	});

	it('D1 directional closure coupling conserves energy at grazing incidence on glossy dielectrics', async () => {
		const mirror = new MeshStandardMaterial();
		const glossy = new MeshStandardMaterial();
		const { scene } = await world([
			{ geometry: new BoxGeometry(50, 50, 0.2), material: mirror, at: [0, 0, -0.5] },
			{ geometry: new BoxGeometry(50, 50, 0.2), material: glossy, at: [0, 0, 0.5] },
		]);
		const sky = uniformSky(1);
		const shading = new Map([
			[mirror.uuid, opaque({ f0: [1, 1, 1], roughness: 0, metalness: 1 })],
			[
				glossy.uuid,
				opaque({
					rho: [0.95, 0.95, 0.95],
					f0: [0.04, 0.04, 0.04],
					roughness: 0.1,
					metalness: 0,
				}),
			],
		]);
		// Mirror reflects at 84 deg onto the glossy plate; D1 supplies B/pi = 0.95 * 1.
		const ctx = context(scene, [], shading, {
			sky,
			closure: { radiance: () => [0.95, 0.95, 0.95], patches: 1 },
		});
		const theta = (84 * Math.PI) / 180;
		const { mean, sigma } = estimate(ctx, [0, 0, 0], [Math.sin(theta), 0, -Math.cos(theta)], 4000);
		expect(ctx.stats.closures).toBeGreaterThan(3000);
		expect(ctx.stats.labels.has('closure-directional-coupling')).toBe(true);
		// Without directional exit coupling κ(wo), grazing B/π + F_spec would exceed 1.5!
		expect(mean[0]!).toBeLessThan(1.0 + 4 * sigma[0]! + 0.02);
	});

	it('qualified sample gate withholds pixels whose mid-path hits an uncertain refused solid', async () => {
		const openBox = new BoxGeometry(4, 4, 0.4);
		openBox.setIndex(Array.from(openBox.getIndex()!.array).slice(0, 30)); // open -> solid-open
		const { scene } = await world([
			{
				geometry: new BoxGeometry(1, 1, 0.4),
				// Matched IOR transmits 100% straight into the refused open solid behind it.
				material: createOpticalSolidMaterial(
					glass({ roughness: 0, refraction: { kind: 'constant', ior: 1 } }),
				),
				at: [0, 0, 0],
			},
			{
				geometry: openBox,
				material: createOpticalSolidMaterial(glass({ roughness: 0 })),
				at: [0, 0, -1.5],
			},
		]);
		const sky = uniformSky(2);
		const ctx = context(scene, [], new Map(), { sky });
		const sample = tracePathSample(
			ctx,
			{ origin: [0, 0, 3], direction: [0, 0, -1], stack: [], stratum: 0, rotation: 0 },
			sampler(1, 0, 0),
		);
		expect(sample.qualified).toBe(false);

		const epoch: Epoch = { project: 'g3', source: 1, assets: 0, acceptance: 1 };
		const host = createTraceHost(scene, () => null);
		const cam = new PerspectiveCamera(40, 1, 0.1, 50);
		cam.position.set(0, 0, 4);
		cam.lookAt(0, 0, 0);
		cam.updateMatrixWorld();
		cam.updateProjectionMatrix();
		const out = await host.run(
			1,
			epoch,
			{
				view: {
					key: 'uncertain-behind-glass',
					width: 16,
					height: 16,
					inverseProjection: cam.projectionMatrixInverse.elements.slice(),
					world: cam.matrixWorld.elements.slice(),
				},
				sources: {
					fog: [],
					skyIrradiance: [0, 0, 0],
					sky,
					lights: [],
					key: 'sky',
				} as unknown as DiffuseSources,
				shading: [],
				passes: [2],
			},
			() => {},
		);
		expect(out.status).toBe('pass');
		if (out.status === 'pass') {
			// Pixels whose transmitted rays hit the refused open solid behind glass are withheld (alpha 0).
			expect(out.pass.unresolved).toBeGreaterThan(0);
			expect(out.pass.owned).toBe(0);
		}
	});
});

describe('G3 adversarial solid admission', () => {
	it('CE3a: refuses an inverted pocket in a torus hole (inside AABB, outside solid)', () => {
		const torus = new TorusGeometry(1, 0.3, 16, 32).toNonIndexed();
		const outer = new BufferGeometry();
		outer.setAttribute('position', torus.getAttribute('position'));
		const pocketInHole = invertGeometry(new BoxGeometry(0.4, 0.4, 0.4));
		const merged = mergeGeometries([outer, pocketInHole])!;
		const pos = merged.getAttribute('position').array as Float32Array;
		const idx = Array.from({ length: pos.length / 3 }, (_, i) => i);
		expect(admitLocalSolid(pos, idx)).toEqual({ status: 'refused', reason: 'unenclosed-pocket' });
	});

	it('CE3b/c: refuses identical overlapping solids and touching coplanar distinct solids', async () => {
		const matA = createOpticalSolidMaterial(glass({ refraction: { kind: 'constant', ior: 1.5 } }));
		const matB = createOpticalSolidMaterial(glass({ refraction: { kind: 'constant', ior: 1.33 } }));
		const { installed: identical } = await world([
			{ geometry: new BoxGeometry(1, 1, 1), material: matA, at: [0, 0, 0] },
			{ geometry: new BoxGeometry(1, 1, 1), material: matB, at: [0, 0, 0] },
		]);
		expect(
			identical.status === 'installed' &&
				identical.solids.every(([, a]) => a.status === 'refused' && a.reason === 'solid-overlapping-media'),
		).toBe(true);

		const { installed: touching } = await world([
			{ geometry: new BoxGeometry(1, 2, 2), material: matA, at: [-0.5, 0, 0] },
			{ geometry: new BoxGeometry(1, 2, 2), material: matB, at: [0.5, 0, 0] },
		]);
		expect(
			touching.status === 'installed' &&
				touching.solids.every(([, a]) => a.status === 'refused' && a.reason === 'solid-overlapping-media'),
		).toBe(true);
	});
});

describe('G3 stage lifecycle, refused fallback & non-geographic withholding', () => {
	afterEach(() => vi.useRealTimers());

	it('aborts on pause, invalidates immediately on material edit, retries after superseded, swaps refused solid to opaque fallback', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
		const epoch: Epoch = { project: 'g3', source: 1, assets: 0, acceptance: 1 };
		const sources = {
			fog: [],
			skyIrradiance: [0, 0, 0],
			sky: uniformSky(2),
			lights: [],
			key: 'sky',
		} as unknown as DiffuseSources & G3LightInputs['sources'];

		const openBox = new BoxGeometry(1, 1, 1);
		openBox.setIndex(Array.from(openBox.getIndex()!.array).slice(0, 30));
		const solidMat = createOpticalSolidMaterial(glass());
		const openMesh = new Mesh(openBox, solidMat);
		const metalMat = new MeshStandardMaterial({ metalness: 1, roughness: 0.2 });
		const metalMesh = new Mesh(new BoxGeometry(1, 1, 1), metalMat);
		const world3 = new Scene();
		world3.add(openMesh, metalMesh);
		const openPath = occurrencePath(openMesh).path;

		let install: Install = {
			status: 'installed',
			epoch,
			bounds: [],
			solids: [[openPath, { status: 'refused', reason: 'solid-open' }]],
			work: {} as never,
		};
		const jobs: { job: TraceJob; signal?: AbortSignal; resolve: (o: TraceOutcome) => void }[] = [];
		const client: TraceClient = {
			epoch: () => epoch,
			stats: () => ({ install }),
			trace: (job, _onPass, signal) =>
				new Promise((resolve) => {
					jobs.push({ job, signal, resolve });
					signal?.addEventListener('abort', () =>
						resolve({ status: 'cancelled', epoch, reason: 'cancelled' }),
					);
				}),
		};
		const camera = new PerspectiveCamera(40, 1.5, 0.1, 100);
		camera.position.set(0, 0, 6);
		let paused = false;
		let rendererToken: object = {};
		let withheld: string | null = null;
		const settled: G3LightInputs = { serial: 1, sources, reflectance: [], labels: [] };

		const stage = createG3Stage({
			client,
			scene: () => (paused ? null : world3),
			camera: () => camera,
			roots: () => [openMesh, metalMesh],
			settled: () => settled,
			withheld: () => withheld,
			renderer: () => rendererToken,
			size: () => [48, 32],
			invalidate: () => {},
		});

		const pass = (job: TraceJob): TraceOutcome => ({
			status: 'pass',
			epoch,
			pass: {
				view: job.view.key,
				width: 48,
				height: 32,
				spp: 1,
				samples: 1,
				radiance: new Float32Array(48 * 32 * 4).fill(1),
				guides: new Float32Array(0),
				owned: 48 * 32,
				unresolved: 0,
				final: true,
				labels: [],
				closure: 'd1',
				stats: {} as never,
				milliseconds: 1,
				bytes: 0,
			},
		});

		// Refused solid gets safe opaque fallback on first frame.
		stage.frame();
		expect((openMesh.material as { userData: Record<string, unknown> }).userData.biskiqSolidRefusedFallback).toBe(true);
		expect(stage.stats().refusedSolids).toEqual(['solid-open']);

		// Rest and start job 1.
		vi.advanceTimersByTime(REST_MS + 1);
		stage.frame();
		expect(jobs).toHaveLength(1);

		// Pause must abort the running job immediately.
		paused = true;
		stage.frame();
		expect(jobs[0]!.signal?.aborted).toBe(true);

		// Resume -> starts job 2; transient superseded must NOT lock out retry.
		paused = false;
		stage.frame();
		expect(jobs).toHaveLength(2);
		jobs[1]!.resolve({ status: 'superseded', epoch, reason: 'obsolete-acceptance' });
		await Promise.resolve();
		await Promise.resolve();
		stage.frame();
		expect(jobs).toHaveLength(3);

		// Complete job 3 (settled), then pause and resume with UNCHANGED inputs -> must recover tile!
		jobs[2]!.resolve(pass(jobs[2]!.job));
		await Promise.resolve();
		await Promise.resolve();
		expect(stage.stats().shown).toBe(true);
		expect(stage.stats().finals).toBe(1);
		paused = true;
		stage.frame();
		expect(stage.stats().shown).toBe(false);
		paused = false;
		stage.frame();
		expect(jobs).toHaveLength(4);
		jobs[3]!.resolve(pass(jobs[3]!.job));
		await Promise.resolve();
		await Promise.resolve();
		expect(stage.stats().shown).toBe(true);
		expect(stage.stats().finals).toBe(2);

		// Material-only roughness edit -> invalidates on next frame (0 ms).
		metalMat.roughness = 0.45;
		stage.frame();
		expect(stage.stats().shown).toBe(false);
		expect(jobs).toHaveLength(5);

		// Renderer generation swap hides, aborts job 4, and restarts as job 5 at rest.
		rendererToken = {};
		stage.frame();
		expect(jobs[4]!.signal?.aborted).toBe(true);
		expect(jobs).toHaveLength(6);

		// Explicit non-geographic withholding aborts job 5, reports reason, and starts no new job.
		withheld = 'unsupported-non-geographic-sky';
		stage.frame();
		expect(jobs[5]!.signal?.aborted).toBe(true);
		expect(stage.stats().withheldReason).toBe('unsupported-non-geographic-sky');
		expect(jobs).toHaveLength(6);

		// Dispose restores refused solid's authored material.
		stage.dispose();
		expect(openMesh.material).toBe(solidMat);
	});
});
