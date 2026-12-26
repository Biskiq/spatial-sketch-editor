/**
 * G4 Stage 6b · WS5-inventory fixtures.
 *
 * Four qualification scenes on the CPU production path: Cabinet (Stage 6a
 * mirror fixture), Hall (three-room Stage 6a fixture), Grand Hall (I2 layout
 * world) and Exhibition World (WS0 ordinary F2 source through the Stage entity
 * representation). The headless worlds use the same production OpticalScene,
 * D1 host and caustic producer as the mounted surfaces; the inventory isolates
 * allocation and transport from browser timing and GPU raster.
 */
import { Color, DoubleSide, Group, Mesh, MeshStandardMaterial, PlaneGeometry, BoxGeometry, type Material } from 'three';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import { prepareUnitRuntime, type ProjectEnvelope } from '@portfolio/project-model/units';
import type { Epoch, SurfaceShading } from '$lib/render/optics/types';
import type { Rgb } from '$lib/render/diffuse/types';
import { createDiffuseHost, type DiffuseJob } from '$lib/render/diffuse/host';
import { OpticalScene } from '$lib/render/optics/scene';
import type { Update } from '$lib/render/optics/types';
import { createOpticalCapture, occurrencePath } from '$lib/render/optics/capture';
import { createExactSurfaceAdmission } from '$lib/render/optics/exact-surface-admission';
import { registerOpticalEntity } from '$lib/render/optics/identity';
import { createRoomRepresentation } from '$lib/render/layout-room-representation';
import { createWallRepresentation } from '$lib/render/layout-wall-representation';
import { createObjectRepresentation } from '$lib/render/layout-object-representation';
import { createRegionRepresentation } from '$lib/render/layout-region-representation';
import { createGeometryStore } from '$lib/render/resources/geometry-store';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { createSceneEntityRepresentation } from '$lib/render/scene-entity-representation';
import { describeSceneRender } from '$lib/render/scene-render-description';
import { surfaceShading } from '$lib/render/transport/shading';
import { lambert } from '../../diffuse/fixtures';
import { opticalWorld } from '../../diffuse/world';
import { mirrorScene, PRODUCTION_OPTIONS, opaqueShading, SUN_E } from '../stage-6a-fixtures';
import { evaluateWorld } from '../../../../e2e/l0-laboratory/world';
import { grandHallLayout, hallEnvelope, hallScene } from '../../../../e2e/i2-qualification/hall';
import { exhibitionEnvelope, type ExhibitionVariant } from '../../../../e2e/g4-stage-6b/exhibition';

const COS45 = Math.SQRT1_2;

export type InventoryScene =
	| 'cabinet'
	| 'hall'
	| 'grand-hall'
	| 'exhibition-full'
	| 'exhibition-no-dielectric';

export type ProductionFixture = {
	readonly name: InventoryScene;
	readonly scene: OpticalScene;
	readonly host: ReturnType<typeof createDiffuseHost>;
	readonly epoch: () => Epoch;
	readonly d1Job: () => DiffuseJob;
	readonly shading: [string, SurfaceShading][];
	readonly reflectance: DiffuseJob['reflectance'];
	readonly revision: string;
	readonly note: string;
	/** What the scene was made from, for a second one elsewhere. */
	readonly update?: Update;
};

const sun = (irradiance = SUN_E): DiffuseJob['sources'] => ({
	sky: null,
	lights: [{ kind: 'distant', key: 'sun', direction: [COS45, COS45, 0], irradiance: [irradiance, irradiance, irradiance] }],
	key: 'sun',
});

const PRODUCTION_D1_OPTIONS = PRODUCTION_OPTIONS;

function materialTables(root: Group, update: Update): {
	shading: [string, SurfaceShading][];
	reflectance: DiffuseJob['reflectance'];
} {
	const byUuid = new Map<string, Material>();
	root.traverse((object) => {
		const mesh = object as Mesh;
		if (!mesh.isMesh) return;
		for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
			byUuid.set(material.uuid, material);
		}
	});
	const shading: [string, SurfaceShading][] = [];
	const reflectance: DiffuseJob['reflectance'] = [];
	const seen = new Set<string>();
	for (const optical of update.materials) {
		const drawable = optical.drawableId ?? '';
		if (!drawable || seen.has(drawable)) continue;
		seen.add(drawable);
		const material = byUuid.get(drawable);
		if (!material) continue;
		const colour = (material as Material & { color?: Color }).color;
		const opaque = optical.surface.kind === 'opaque';
		const rho: Rgb = opaque
			? [colour?.r ?? 0.5, colour?.g ?? 0.5, colour?.b ?? 0.5]
			: ([0, 0, 0] as Rgb);
		reflectance.push([drawable, { rho }]);
		shading.push([
			drawable,
			opaque ? surfaceShading(material, rho) : opaqueShading({ rho: [0, 0, 0] }),
		]);
	}
	return { shading, reflectance };
}

/** Replace random Three.js material UUIDs with stable ids so runs and diffs are reproducible. */
function stabiliseMaterialUuids(root: Group, name: InventoryScene): void {
	const seen = new Set<Material>();
	let serial = 0;
	root.traverse((object) => {
		const mesh = object as Mesh;
		if (!mesh.isMesh) return;
		for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
			if (!material || seen.has(material)) continue;
			seen.add(material);
			(material as { uuid: string }).uuid = `ws5-${name}-material-${serial++}`;
		}
	});
}

/** Assign deterministic identities to untagged meshes, as authored World objects carry. */
function stabiliseIdentities(root: Group, name: InventoryScene): void {
	let serial = 0;
	root.traverse((object) => {
		const mesh = object as Mesh;
		if (!mesh.isMesh) return;
		if (occurrencePath(mesh).identity) return;
		registerOpticalEntity(mesh, `ws5-inventory:${name}:${serial++}`);
	});
}

export async function buildCabinet(): Promise<ProductionFixture> {
	const fixture = await mirrorScene();
	const epoch = () => fixture.epoch();
	return {
		name: 'cabinet',
		scene: fixture.world.scene,
		host: fixture.host,
		epoch,
		d1Job: () => fixture.d1Job(),
		shading: fixture.shading,
		reflectance: fixture.reflectance,
		revision: 'ws5-cabinet',
		note: 'Stage 6a mirror fixture: 4×4 m double-sided Lambert floor, 1 m² metal mirror, 45° distant sun E=10.',
	};
}

export async function buildHall(rooms = 3): Promise<ProductionFixture> {
	const floorMaterial = lambert(0.5, DoubleSide);
	(floorMaterial as { uuid: string }).uuid = 'hall-floor';
	const wallMaterial = lambert(0.6, DoubleSide);
	(wallMaterial as { uuid: string }).uuid = 'hall-wall';
	const mirrorMaterial = new MeshStandardMaterial({ metalness: 1, roughness: 0 });
	(mirrorMaterial as { uuid: string }).uuid = 'hall-mirror';
	const roots: Mesh[] = [];
	for (let i = 0; i < rooms; i++) {
		const x = i * 5;
		const floor = new Mesh(new PlaneGeometry(4, 4), floorMaterial);
		floor.rotation.x = -Math.PI / 2;
		floor.position.set(x, 0, 0);
		const mirror = new Mesh(new PlaneGeometry(1, 1), mirrorMaterial);
		mirror.position.set(x - 1, 1, 0);
		mirror.rotation.y = Math.PI / 2;
		const wall = new Mesh(new BoxGeometry(0.1, 3, 4), wallMaterial);
		wall.position.set(x + 2.5, 1.5, 0);
		roots.push(floor, mirror, wall);
	}
	const world = opticalWorld(roots);
	await world.install();
	const host = createDiffuseHost(world.scene);
	host.installed(world.take());
	const shading: [string, SurfaceShading][] = [
		['hall-floor', opaqueShading({ rho: [0.5, 0.5, 0.5] })],
		['hall-wall', opaqueShading({ rho: [0.6, 0.6, 0.6] })],
		['hall-mirror', opaqueShading({ f0: [0.9, 0.9, 0.9], metalness: 1, roughness: 0 })],
	];
	const sources = sun();
	const reflectance: DiffuseJob['reflectance'] = [
		['hall-floor', { rho: [0.5, 0.5, 0.5] }],
		['hall-wall', { rho: [0.6, 0.6, 0.6] }],
		['hall-mirror', { rho: [0, 0, 0] }],
	];
	const epoch = () => {
		const current = world.scene.epoch();
		if (!current) throw new Error('Hall scene not installed');
		return current;
	};
	return {
		name: 'hall',
		scene: world.scene,
		host,
		epoch,
		d1Job: () => ({ options: PRODUCTION_D1_OPTIONS, reflectance, sources, receivers: [], gatherRays: 0 }),
		shading,
		reflectance,
		revision: `ws5-hall-${rooms}`,
		note: `${rooms}-room Stage 6a Hall: 4×4 m double-sided floors, three partition walls, one 1 m² mirror per room, 45° distant sun E=10.`,
	};
}

export async function buildGrandHall(): Promise<ProductionFixture> {
	const envelope = await hallEnvelope(grandHallLayout(), hallScene());
	const world = await evaluateWorld(envelope);
	stabiliseMaterialUuids(world.root, 'grand-hall');
	stabiliseIdentities(world.root, 'grand-hall');
	const epoch: Epoch = { project: 'i2-grand-hall', source: 0, assets: 0, acceptance: 0 };
	const capture = createOpticalCapture();
	const prepared = await capture([world.root], epoch, null);
	const scene = new OpticalScene();
	const installed = scene.install(prepared.update);
	if (installed.status !== 'installed') throw new Error(`Grand Hall optical install failed: ${JSON.stringify(installed)}`);
	const host = createDiffuseHost(scene);
	host.installed(installed.bounds);
	const tables = materialTables(world.root, prepared.update);
	const sources = sun();
	return {
		name: 'grand-hall',
		scene,
		host,
		epoch: () => epoch,
		d1Job: () => ({
			options: PRODUCTION_D1_OPTIONS,
			reflectance: tables.reflectance,
			sources,
			receivers: [],
			gatherRays: 0,
		}),
		shading: tables.shading,
		reflectance: tables.reflectance,
		revision: 'ws5-grand-hall',
		note: 'I2 multilevel Grand Hall layout world through evaluateWorld (production Room/Wall/Object/Region representations) with default layout materials and a 45° distant sun; renderer material finishes are not part of the evaluated L0 shell.',
	};
}

async function buildExhibitionScene(variant: ExhibitionVariant, exact = false) {
	const name: InventoryScene = variant === 'full' ? 'exhibition-full' : 'exhibition-no-dielectric';
	const envelope: ProjectEnvelope = await exhibitionEnvelope({ variant });
	const runtime = prepareUnitRuntime(envelope);
	if (runtime.kind !== 'ready') throw new Error(`Exhibition runtime refused: ${variant}`);
	const geometry = compileWallFirstLayoutGeometry(envelope.units.layout.data).geometry;
	const materials = createMaterialStore();
	const geometryStore = createGeometryStore();
	const root = new Group();
	root.name = 'ws5-exhibition-world';
	const shell = [
		createRoomRepresentation(materials),
		createWallRepresentation(materials),
		createObjectRepresentation(materials, geometryStore),
		createRegionRepresentation(materials),
	];
	for (const representation of shell) {
		representation.update(geometry);
		root.add(representation.object3d);
	}
	const entities = createSceneEntityRepresentation({ store: materials, geometry: geometryStore });
	entities.update(describeSceneRender(runtime.runtimeScene));
	root.add(entities.object3d);
	stabiliseIdentities(root, name);
	if (exact) createExactSurfaceAdmission(() => true).sync([root]);
	stabiliseMaterialUuids(root, name);
	const epoch: Epoch = { project: 'g4-stage-6b-exhibition', source: 0, assets: 0, acceptance: 0 };
	const capture = createOpticalCapture();
	const prepared = await capture([root], epoch, null);
	const scene = new OpticalScene();
	const installed = scene.install(prepared.update);
	if (installed.status !== 'installed') throw new Error(`Exhibition optical install failed: ${JSON.stringify(installed)}`);
	const host = createDiffuseHost(scene);
	host.installed(installed.bounds);
	const tables = materialTables(root, prepared.update);
	const sources = sun();
	return {
		name,
		scene,
		host,
		epoch: () => epoch,
		d1Job: () => ({
			options: PRODUCTION_D1_OPTIONS,
			reflectance: tables.reflectance,
			sources,
			receivers: [],
			gatherRays: 0,
		}),
		shading: tables.shading,
		reflectance: tables.reflectance,
		revision: `ws5-${name}`,
		update: prepared.update,
		note:
			variant === 'full'
				? 'WS0 Exhibition World through the production Room/Wall/Object/Region and Scene entity representations with admitted material resources; 45° distant sun replaces the geographic sky for headless D1/G4 inventory.'
				: 'WS0 noDielectric control: the two optical-solid exhibits are removed, all other entities/resources stay.',
	} satisfies ProductionFixture;
}

/** `exact`: spheres and cylinders are themselves rather than their triangles, as on WebGPU. */
export const buildExhibitionFull = (exact = false): Promise<ProductionFixture> =>
	buildExhibitionScene('full', exact);
export const buildExhibitionNoDielectric = (): Promise<ProductionFixture> =>
	buildExhibitionScene('noDielectric');
