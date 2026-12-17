/**
 * S5b — the retained Region representation resolves Scene-owned Region faces.
 *
 * One material factory, one mesh per slab, three groups: top, underside, edge.
 * An unpainted face keeps its default (a Paper floor top, a **neutral** slab
 * edge/underside); a painted face replaces only its own group, and a Scene
 * change re-leases without rebuilding the slab's geometry.
 */
import { describe, expect, it } from 'vitest';
import type { RuntimeScene } from '@portfolio/project-model/scene';
import {
	Group,
	Mesh,
	MeshBasicMaterial,
	MeshStandardMaterial,
	Raycaster,
	Vector3,
	type Material,
} from 'three';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { LayoutDocumentFields } from '@portfolio/layout-core/wall';
import {
	g1DocumentWithRooms,
	g1RoomPolygon,
} from '../../../../../packages/layout-core/tests/__fixtures__/layout-g1-fixtures';
import {
	box,
	nestedHall,
	slab,
	storey,
} from '../../../../../packages/layout-core/tests/__fixtures__/physical-surface-layout';
import { planSurfaceRef } from '$lib/authoring/layout/plan-surface-ref';
import { sectionMeshes } from '$lib/authoring/stage/slice/mesh-plane-section';
import { createScenePickSource } from '$lib/authoring/scene/scene-pick-source';
import { createRoomRepresentation } from '$lib/render/layout-room-representation';
import {
	createRegionRepresentation,
	SLAB_EDGE_COLOR,
} from '$lib/render/layout-region-representation';
import { resolveSceneSurfaceLook } from '$lib/render/layout/scene-surface-look';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { renderIdentityOf } from '$lib/render/render-identity';
import { getMaterial } from '$lib/content/materials';
import { CLAY_COLOR } from '$lib/render/materials/treatment';
import { DEFAULT_FLOOR_COLOR } from '$lib/visitor/room-presentation';

function regionDocument(): LayoutDocumentFields {
	const document = g1DocumentWithRooms([
		g1RoomPolygon('room', [
			[0, 0],
			[8, 0],
			[8, 6],
			[0, 6],
		]),
	]);
	document.regions.push({
		id: 'terrace',
		levelId: document.levels[0]!.id,
		role: 'floor',
		footprint: {
			kind: 'polygon',
			points: [
				[1, 1],
				[7, 1],
				[7, 5],
				[1, 5],
			],
		},
		elevation: 0.2,
		thickness: 0.2,
		form: { kind: 'flat' },
		intendedGaps: [],
	});
	return document;
}

/** A floor slab, a datum-aligned floor slab and an overhead slab in one Room. */
function slabsDocument(): LayoutDocumentFields {
	const document = regionDocument();
	document.regions.push(
		{
			id: 'mat',
			levelId: document.levels[0]!.id,
			role: 'floor',
			footprint: {
				kind: 'polygon',
				points: [
					[1, 1],
					[3, 1],
					[3, 2],
					[1, 2],
				],
			},
			elevation: 0,
			thickness: 0.05,
			form: { kind: 'flat' },
			intendedGaps: [],
		},
		{
			id: 'canopy',
			levelId: document.levels[0]!.id,
			role: 'overhead',
			footprint: {
				kind: 'polygon',
				points: [
					[1, 1],
					[7, 1],
					[7, 5],
					[1, 5],
				],
			},
			elevation: 2.6,
			thickness: 0.15,
			form: { kind: 'flat' },
			intendedGaps: [],
		},
	);
	return document;
}

function oneMesh(representation: ReturnType<typeof createRegionRepresentation>): Mesh {
	const mesh = representation.objectOf('terrace');
	if (mesh === null) throw new Error('the terrace was not built');
	return mesh;
}

function faceMaterials(mesh: Mesh): [Material, Material, Material] {
	const materials = mesh.material;
	if (!Array.isArray(materials)) throw new Error('the slab must carry three face materials');
	return [materials[0]!, materials[1]!, materials[2]!];
}

function colorOf(material: Material): string {
	return (material as MeshStandardMaterial | MeshBasicMaterial).color.getHexString();
}

function paintedScene(): RuntimeScene {
	return {
		textures: [],
		materials: [],
		entities: [],
		objects: [],
		surfaceFinishes: [
			{
				surface: { kind: 'region-face', regionId: 'terrace', face: 'top' },
				finish: { materialId: 'marble-light' },
			},
			{
				surface: { kind: 'region-face', regionId: 'terrace', face: 'underside' },
				finish: { materialId: 'velvet-dark' },
			},
		],
	};
}

describe('S5b — retained Region face materials', () => {
	it('keeps the floor-top and dark underside/edge defaults unpainted, with three groups', () => {
		const geometry = compileWallFirstLayoutGeometry(regionDocument()).geometry;
		const store = createMaterialStore();
		const representation = createRegionRepresentation(store);
		expect(representation.update(geometry)).toBe(true);
		const mesh = oneMesh(representation);
		const [top, underside, edge] = faceMaterials(mesh);
		expect(top).toBeInstanceOf(MeshStandardMaterial);
		expect(underside).toBeInstanceOf(MeshStandardMaterial);
		expect(edge).toBe(underside);
		expect(colorOf(top)).toBe(DEFAULT_FLOOR_COLOR.slice(1));
		// The unpainted slab edge is a neutral tone, never a near-black hole: dark
		// enough to separate from the floor top, mid enough to read as a cut edge.
		expect(colorOf(underside)).toBe(SLAB_EDGE_COLOR.slice(1));
		expect(SLAB_EDGE_COLOR).not.toBe('#111018');
		const channels = [1, 3, 5].map(
			(index) => Number.parseInt(SLAB_EDGE_COLOR.slice(index, index + 2), 16) / 255,
		);
		const luminance = channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
		expect(luminance).toBeGreaterThan(0.25);
		expect(luminance).toBeLessThan(0.75);
		expect(Math.max(...channels) - Math.min(...channels)).toBeLessThan(0.08);
		expect(renderIdentityOf(mesh)).toEqual({ kind: 'region', id: 'terrace' });
		const surfaces = mesh.geometry.userData.regionSurfaces as readonly string[];
		const expected = ['top', 'underside', 'edge'] as const;
		for (const group of mesh.geometry.groups) {
			expect(surfaces[group.start / 3]).toBe(expected[group.materialIndex!]);
		}
		expect(new Set(mesh.geometry.groups.map((group) => group.materialIndex))).toEqual(
			new Set([0, 1, 2]),
		);
		// The Region top and the claimed Room floor share one default floor instance.
		expect(store.stats().created).toBe(3);
		representation.dispose();
		store.dispose();
		expect(store.stats().live).toBe(0);
	});

	it('resolves top and underside through the one Scene material resolver', () => {
		const geometry = compileWallFirstLayoutGeometry(regionDocument()).geometry;
		const scene = paintedScene();
		const store = createMaterialStore();
		const representation = createRegionRepresentation(
			store,
			null,
			() => {},
			(surface) => resolveSceneSurfaceLook(scene, surface, undefined),
		);
		representation.update(geometry);
		const mesh = oneMesh(representation);
		const [top, underside, edge] = faceMaterials(mesh);
		expect(top).toBeInstanceOf(MeshStandardMaterial);
		expect(colorOf(top)).toBe(getMaterial('marble-light').fallbackColor.slice(1));
		expect(colorOf(underside)).toBe(getMaterial('velvet-dark').fallbackColor.slice(1));
		// An authored Finish still wins over the neutral slab fallback.
		expect(colorOf(underside)).not.toBe(SLAB_EDGE_COLOR.slice(1));
		expect(colorOf(edge)).toBe(SLAB_EDGE_COLOR.slice(1));
		expect(top).not.toBe(underside);
		expect(edge).not.toBe(underside);
		representation.dispose();
		store.dispose();
	});

	it('re-resolves only the materials on a Scene change and releases the superseded leases', () => {
		const geometry = compileWallFirstLayoutGeometry(regionDocument()).geometry;
		let scene: RuntimeScene = paintedScene();
		const store = createMaterialStore();
		const representation = createRegionRepresentation(
			store,
			null,
			() => {},
			(surface) => resolveSceneSurfaceLook(scene, surface, undefined),
		);
		representation.update(geometry);
		const mesh = oneMesh(representation);
		const painted = faceMaterials(mesh);
		const beforeGeometry = mesh.geometry;

		scene = { ...scene, surfaceFinishes: [] };
		expect(representation.setScene(scene, null)).toBe(true);
		expect(mesh.geometry).toBe(beforeGeometry);
		const defaults = faceMaterials(mesh);
		expect(defaults[0]).not.toBe(painted[0]);
		expect(defaults[1]).not.toBe(painted[1]);
		expect(colorOf(defaults[0]!)).not.toBe(getMaterial('marble-light').fallbackColor.slice(1));
		// The physical and claimed Room defaults remain (the Region top and Room floor
		// share one instance); the painted leases were released.
		expect(store.stats().live).toBe(3);
		expect(representation.setScene(scene, null)).toBe(false);

		representation.dispose();
		store.dispose();
	});

	it('restores role-specific defaults after a Scene change for floor, datum and overhead slabs', () => {
		const geometry = compileWallFirstLayoutGeometry(slabsDocument()).geometry;
		let scene: RuntimeScene = paintedScene();
		const store = createMaterialStore();
		const representation = createRegionRepresentation(
			store,
			null,
			() => {},
			(surface) => resolveSceneSurfaceLook(scene, surface, undefined),
		);
		representation.update(geometry);

		scene = { ...scene, surfaceFinishes: [] };
		expect(representation.setScene(scene, null)).toBe(true);

		const terrace = representation.objectOf('terrace') as Mesh;
		const [terraceTop, terraceUnderside, terraceEdge] = faceMaterials(terrace);
		expect(colorOf(terraceTop)).toBe(DEFAULT_FLOOR_COLOR.slice(1));
		expect(colorOf(terraceUnderside)).toBe(SLAB_EDGE_COLOR.slice(1));
		expect(terraceEdge).toBe(terraceUnderside);

		// The membrane is cut under this inlay, so the top has ordinary depth.
		const mat = representation.objectOf('mat') as Mesh;
		const [matTop, matUnderside, matEdge] = faceMaterials(mat);
		expect(mat.renderOrder).toBe(0);
		expect((matTop as MeshStandardMaterial).polygonOffset).toBe(false);
		expect(colorOf(matTop)).toBe(DEFAULT_FLOOR_COLOR.slice(1));
		expect(matEdge).toBe(matUnderside);

		// An overhead Region's unpainted top stays the slab edge tone, never the floor.
		const canopy = representation.objectOf('canopy') as Mesh;
		const [canopyTop, canopyUnderside, canopyEdge] = faceMaterials(canopy);
		expect(colorOf(canopyTop)).toBe(SLAB_EDGE_COLOR.slice(1));
		expect(colorOf(canopyUnderside)).toBe(SLAB_EDGE_COLOR.slice(1));
		expect(canopyEdge).toBe(canopyUnderside);

		representation.dispose();
		store.dispose();
	});

	it('re-leases unpainted Region defaults under a Treatment', () => {
		const geometry = compileWallFirstLayoutGeometry(regionDocument()).geometry;
		const store = createMaterialStore();
		const representation = createRegionRepresentation(store);
		representation.update(geometry);
		const mesh = oneMesh(representation);
		expect(colorOf(faceMaterials(mesh)[0]!)).toBe(DEFAULT_FLOOR_COLOR.slice(1));

		expect(representation.setTreatment('clay')).toBe(true);
		expect(colorOf(faceMaterials(mesh)[0]!)).toBe(CLAY_COLOR.slice(1));
		expect(colorOf(faceMaterials(mesh)[1]!)).toBe(CLAY_COLOR.slice(1));
		expect(representation.setTreatment('clay')).toBe(false);

		expect(representation.setTreatment(undefined)).toBe(true);
		expect(colorOf(faceMaterials(mesh)[0]!)).toBe(DEFAULT_FLOOR_COLOR.slice(1));
		expect(colorOf(faceMaterials(mesh)[1]!)).toBe(SLAB_EDGE_COLOR.slice(1));

		representation.dispose();
		store.dispose();
		expect(store.stats().live).toBe(0);
	});
});

describe('ML4 — nested Room Finishes and picking', () => {
	it.each([false, true])(
		'picks the independently painted floor on both sides of the Booth outline (carrier: %s)',
		(carried) => {
			const { doc, hallId, boothId, carrier } = nestedHall();
			const compiled = compileWallFirstLayoutGeometry({
				...doc,
				regions: carried ? [carrier] : [],
			});
			expect(compiled.issues).toEqual([]);
			const scene: RuntimeScene = {
				...paintedScene(),
				surfaceFinishes: [
					{
						surface: { kind: 'room-floor', roomId: hallId },
						finish: { materialId: 'marble-light' },
					},
					{
						surface: { kind: 'room-floor', roomId: boothId },
						finish: { materialId: 'velvet-dark' },
					},
				],
			};
			const store = createMaterialStore();
			const resolver = (surface: Parameters<typeof resolveSceneSurfaceLook>[1]) =>
				resolveSceneSurfaceLook(scene, surface, undefined);
			const rooms = createRoomRepresentation(store, undefined, scene, null, undefined, resolver);
			const regions = createRegionRepresentation(store, null, undefined, resolver);
			rooms.update(compiled.geometry);
			regions.update(compiled.geometry);
			const root = new Group();
			root.add(rooms.object3d, regions.object3d);
			const picks = createScenePickSource();
			picks.setSource(scene);
			const unregister = picks.registerLayout(root);
			const cast = (x: number) => ({
				origin: [x, 1, 3] as [number, number, number],
				direction: [0, -1, 0] as [number, number, number],
			});

			for (const { x, roomId, finish } of [
				{ x: 3, roomId: boothId, finish: 'velvet-dark' },
				{ x: 8, roomId: hallId, finish: 'marble-light' },
			] as const) {
				const hit = picks.pick(cast(x), scene);
				expect(hit?.worldPoint[0]).toBeCloseTo(x, 10);
				expect(hit?.worldPoint[1]).toBeCloseTo(0, 10);
				expect(hit?.worldPoint[2]).toBeCloseTo(3, 10);
				expect(hit?.surfaceRef).toEqual({ kind: 'room-floor', roomId });
				expect(hit?.region?.regionId).toBe(carried ? carrier.id : undefined);
				const ray = cast(x);
				const rendered = new Raycaster(
					new Vector3(...ray.origin),
					new Vector3(...ray.direction),
				).intersectObject(root, true)[0]!;
				const mesh = rendered.object as Mesh;
				const material = Array.isArray(mesh.material)
					? mesh.material[rendered.face!.materialIndex]!
					: mesh.material;
				expect(colorOf(material)).toBe(getMaterial(finish).fallbackColor.slice(1));

				if (carried) {
					expect(
						planSurfaceRef(
							{
								sourceId: carrier.id,
								sourceKind: 'region',
								generationId: 'paint',
								stream: 'projected',
								subRef: { kind: 'component', componentId: 'top' },
							},
							compiled.geometry,
							[x, 0, 3],
						),
					).toEqual({ kind: 'room-floor', roomId });
				}
			}
			unregister();
			rooms.dispose();
			regions.dispose();
			store.dispose();
		},
	);
});

it('draws an unpainted Room floor claimed by a carrier with the lit Room default, without a shadow overlay', () => {
	const hall = storey('floor', 0, 3);
	const { geometry } = compileWallFirstLayoutGeometry({
		...hall,
		regions: [slab('slab', 'floor', 'floor', 0, box(-1, -1, 13, 5))],
	});
	const roomId = hall.rooms[0]!.id;
	const claimedFloor = { kind: 'room-floor' as const, roomId };
	const unpainted: RuntimeScene = { ...paintedScene(), surfaceFinishes: [] };
	let scene = unpainted;
	const store = createMaterialStore();
	const rep = createRegionRepresentation(store, null, undefined, (ref) =>
		resolveSceneSurfaceLook(scene, ref, undefined),
	);
	const rooms = createRoomRepresentation(store);
	rep.update(geometry);
	rooms.update(geometry);
	const carrier = rep.objectOf('slab')!;
	// The carrier itself receives and casts shadows; no separate ShadowMaterial
	// overlay is mounted for its unpainted Room floor slot.
	expect(carrier.receiveShadow).toBe(true);
	expect(carrier.castShadow).toBe(true);
	expect(carrier.children).toEqual([]);
	const claimedSlot = carrier.geometry.userData.materialRefs.findIndex(
		(ref: { kind: string }) => ref.kind === 'room-floor',
	);
	const floorDefault = (carrier.material as Material[])[claimedSlot]!;
	expect(floorDefault).toBeInstanceOf(MeshStandardMaterial);
	expect(floorDefault).not.toBeInstanceOf(MeshBasicMaterial);
	expect(colorOf(floorDefault)).toBe(DEFAULT_FLOOR_COLOR.slice(1));
	expect((floorDefault as MeshStandardMaterial).roughness).toBe(1);
	expect((floorDefault as MeshStandardMaterial).metalness).toBe(0);
	expect(floorDefault.toneMapped).toBe(true);
	const membrane = rooms.objectOf(roomId);
	expect(membrane).toBeInstanceOf(Mesh);
	expect((membrane as Mesh).geometry.getAttribute('position').count).toBe(0);
	rep.object3d.updateMatrixWorld(true);
	const ray = new Raycaster(new Vector3(6, 1, 2), new Vector3(0, -1, 0));
	expect(ray.intersectObject(carrier, true)[0]?.object).toBe(carrier);
	expect(rep.setLifted(new Set(['slab']))).toBe(true);
	expect(carrier.layers.mask).not.toBe(1);
	expect(rep.setLifted(new Set())).toBe(true);
	expect(carrier.layers.mask).toBe(1);

	scene = {
		...unpainted,
		surfaceFinishes: [{ surface: claimedFloor, finish: { materialId: 'velvet-dark' } }],
	};
	rep.setScene(scene, null);
	expect(rep.objectOf('slab')).toBe(carrier);
	expect((carrier.material as Material[])[claimedSlot]).toBeInstanceOf(MeshStandardMaterial);
	expect(colorOf((carrier.material as Material[])[claimedSlot]!)).toBe(
		getMaterial('velvet-dark').fallbackColor.slice(1),
	);
	scene = unpainted;
	rep.setScene(scene, null);
	expect(colorOf((carrier.material as Material[])[claimedSlot]!)).toBe(DEFAULT_FLOOR_COLOR.slice(1));
	rooms.dispose();
	rep.dispose();
	store.dispose();
});

it('keeps one Finish and UV phase across two carriers and slices their combined solid', () => {
	const hall = storey('floor', 0, 3);
	const compiled = compileWallFirstLayoutGeometry({
		...hall,
		regions: [
			slab('west', 'floor', 'floor', 0, box(0, 0, 6, 4), 0.25),
			slab('east', 'floor', 'floor', 0, box(6, 0, 12, 4), 0.5),
			slab('island', 'floor', 'floor', 0, box(12, 4, 14, 6), 0.25),
		],
	});
	expect(compiled.issues).toEqual([]);
	const roomId = hall.rooms[0]!.id;
	const scene: RuntimeScene = {
		...paintedScene(),
		surfaceFinishes: [
			{ surface: { kind: 'room-floor', roomId }, finish: { materialId: 'velvet-dark' } },
		],
	};
	const store = createMaterialStore();
	const rep = createRegionRepresentation(store, null, undefined, (ref) =>
		resolveSceneSurfaceLook(scene, ref, undefined),
	);
	rep.update(compiled.geometry);
	for (const regionId of ['west', 'east']) {
		const mesh = rep.objectOf(regionId)!;
		mesh.updateMatrixWorld(true);
		const position = mesh.geometry.getAttribute('position');
		const uv = mesh.geometry.getAttribute('uv');
		const ray = new Raycaster(
			new Vector3(regionId === 'west' ? 3 : 9, 1, 2),
			new Vector3(0, -1, 0),
		);
		const hit = ray.intersectObject(mesh)[0]!;
		const material = (mesh.material as Material[])[hit.face!.materialIndex]!;
		expect(colorOf(material)).toBe(getMaterial('velvet-dark').fallbackColor.slice(1));
		const slot = hit.face!.materialIndex;
		let seamVertices = 0;
		for (const { materialIndex, count, start } of mesh.geometry.groups) {
			if (materialIndex !== slot) continue;
			for (let index = start; index < start + count; index++) {
				const vertex = new Vector3()
					.fromBufferAttribute(position, index)
					.applyMatrix4(mesh.matrixWorld);
				if (Math.abs(vertex.x - 6) > 1e-6) continue;
				expect(uv.getX(index)).toBeCloseTo(6, 8);
				expect(uv.getY(index)).toBeCloseTo(-vertex.z, 8);
				seamVertices++;
			}
		}
		expect(seamVertices).toBeGreaterThanOrEqual(2);
	}
	const picks = createScenePickSource();
	const unregister = picks.registerLayout(rep.object3d);
	const sources = picks.sectionSources();
	const groups = new Map(sources.map(({ identity, group }) => [identity, group]));
	expect(groups.get('region:east')).toBe('layout-contacting-carriers');
	expect(groups.get('region:west')).toBe(groups.get('region:east'));
	// The island only touches one corner, so it has its own closed cap group.
	expect(groups.get('region:island')).toBe('layout-region:island');
	const section = sectionMeshes(sources, { normal: [0, -1, 0], constant: -0.125 });
	expect(section.issues).toEqual([]);
	expect(section.groups).toHaveLength(2);
	const areas = section.groups
		.flatMap(({ loops }) => loops.map(({ signedArea }) => signedArea))
		.sort((a, b) => a - b);
	expect(areas[0]).toBeCloseTo(4, 6);
	expect(areas[1]).toBeCloseTo(48, 6);
	unregister();
	rep.dispose();
	store.dispose();
});
