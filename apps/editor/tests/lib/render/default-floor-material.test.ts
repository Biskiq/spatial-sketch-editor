/**
 * The unfinished Room floor is a lit matte neutral surface.
 *
 * It used to be an unlit `MeshBasicMaterial` with `toneMapped: false` plus a
 * duplicate `ShadowMaterial` overlay. These witnesses hold the replacement:
 * a lit `MeshStandardMaterial` that receives shadows itself, answers every
 * Treatment, mounts no shadow overlay, and is admitted as a lit optical
 * receiver by LF5/D1 instead of reading as unlit black.
 */
import { describe, expect, it } from 'vitest';
import {
	Mesh,
	MeshBasicMaterial,
	MeshStandardMaterial,
	ShadowMaterial,
	type Material,
} from 'three';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import { buildScaleFixture, SCALE_FIXTURE_SEEDS } from '../../../../../packages/layout-core/tests/__fixtures__/layout-scale-fixtures';
import { createRoomRepresentation } from '$lib/render/layout-room-representation';
import { roomSurfaceDescriptors } from '$lib/render/layout/horizontal-defaults';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { bindSkylightMaterial, createSkylightReceiver } from '$lib/render/skylight/receiver';
import { participants } from '$lib/render/skylight/participants';
import { snapshotSurfaces } from '$lib/render/skylight/surface-meshes';
import { reflectanceOf } from '$lib/render/diffuse/reflectance';
import {
	admitsLocalReflection,
	runtimeLocalSurface,
} from '$lib/render/resources/reflection-material';
import { CLAY_COLOR, CLAY_ROUGHNESS, FLAT_MIN_ROUGHNESS } from '$lib/render/materials/treatment';
import { DEFAULT_FLOOR_COLOR } from '$lib/visitor/room-presentation';

function smallGeometry() {
	return compileWallFirstLayoutGeometry(buildScaleFixture(SCALE_FIXTURE_SEEDS.small)).geometry;
}

describe('default Room floor — lit matte neutral', () => {
	it('acquires a lit standard material, receives shadows, has no shadow overlay, and follows treatments', () => {
		const geometry = smallGeometry();
		const store = createMaterialStore();
		const rooms = createRoomRepresentation(store);
		rooms.update(geometry);
		const floor = rooms.objectOf(geometry.rooms[0]!.roomId) as Mesh;

		const material = floor.material as MeshStandardMaterial;
		expect(material).toBeInstanceOf(MeshStandardMaterial);
		expect(material).not.toBeInstanceOf(MeshBasicMaterial);
		expect(material.color.getHexString()).toBe(DEFAULT_FLOOR_COLOR.slice(1));
		expect(material.roughness).toBeGreaterThanOrEqual(0.95);
		expect(material.roughness).toBeLessThanOrEqual(1);
		expect(material.metalness).toBe(0);
		expect(material.toneMapped).toBe(true);
		expect(floor.receiveShadow).toBe(true);
		expect(floor.castShadow).toBe(true);
		const floorMeshes: Mesh[] = [];
		floor.parent?.traverse((object) => {
			if (object instanceof Mesh) floorMeshes.push(object);
		});
		expect(floorMeshes.some((mesh) => mesh.name.startsWith('VisitorFloorShadow:'))).toBe(false);
		expect(floorMeshes.some((mesh) => (mesh.material as Material) instanceof ShadowMaterial)).toBe(false);

		expect(rooms.setTreatment('clay')).toBe(true);
		const clay = floor.material as MeshStandardMaterial;
		expect(clay).toBeInstanceOf(MeshStandardMaterial);
		expect(clay).not.toBe(material);
		expect(clay.color.getHexString()).toBe(CLAY_COLOR.slice(1));
		expect(clay.roughness).toBe(CLAY_ROUGHNESS);
		expect(clay.metalness).toBe(0);
		expect(clay.toneMapped).toBe(true);
		expect(floor.receiveShadow).toBe(true);

		expect(rooms.setTreatment('flat-colour')).toBe(true);
		const flat = floor.material as MeshStandardMaterial;
		expect(flat).toBeInstanceOf(MeshStandardMaterial);
		expect(flat.color.getHexString()).toBe(DEFAULT_FLOOR_COLOR.slice(1));
		expect(flat.roughness).toBeGreaterThanOrEqual(FLAT_MIN_ROUGHNESS);
		expect(flat.metalness).toBe(0);
		expect(flat.toneMapped).toBe(true);

		expect(rooms.setTreatment(undefined)).toBe(true);
		expect((floor.material as MeshStandardMaterial).color.getHexString()).toBe(
			DEFAULT_FLOOR_COLOR.slice(1),
		);
		rooms.dispose();
		store.dispose();
	});

	it('is admitted as a lit LF5/D1 receiver instead of an unlit black surface', async () => {
		const geometry = smallGeometry();
		const receiver = createSkylightReceiver();
		const store = createMaterialStore({
			bindSkylight: (material, content, role) =>
				bindSkylightMaterial(material, receiver, content, role),
		});
		const rooms = createRoomRepresentation(store);
		rooms.update(geometry);
		const floor = rooms.objectOf(geometry.rooms[0]!.roomId) as Mesh;

		// LF5: the store binds the default floor to the skylight receiver and gives
		// it the view-independent capture and hit twins.
		const material = floor.material as Material & { isMeshStandardMaterial?: boolean };
		expect(material.isMeshStandardMaterial).toBe(true);
		expect(material.type).not.toBe('MeshBasicMaterial');
		expect(material.toneMapped).toBe(true);
		expect(receiver.contentKey(material)).toBeTruthy();
		expect(receiver.captureVariant(material)).not.toBeNull();
		expect(receiver.hitVariant(material)).not.toBeNull();

		// D1: the lit surface has a real diffuse reflectance, never the unlit zero.
		const reflectance = reflectanceOf(material);
		expect(reflectance.labels).not.toContain('unlit');
		expect(reflectance.labels).not.toContain('metallic');
		expect(Math.min(...reflectance.rho)).toBeGreaterThan(0.5);

		// LF5 chart admission: the floor is an opaque participant, and no duplicate
		// shadow-catcher mesh is mounted beside it.
		const entries = participants([rooms.object3d]);
		const floorEntry = entries.find(({ mesh }) => mesh === floor);
		expect(floorEntry).toBeDefined();
		expect(floorEntry!.uncertain).toBe(false);
		expect(entries.some(({ mesh }) => mesh.name.startsWith('VisitorFloorShadow:'))).toBe(false);
		expect(entries.every(({ source }) => source.every((item) => !item.isShadowMaterial))).toBe(
			true,
		);
		const snapshot = await snapshotSurfaces([rooms.object3d], new AbortController().signal);
		expect(snapshot).not.toBeNull();
		const index = snapshot!.objects.get(floor);
		expect(index).toBeDefined();
		expect(snapshot!.meshes[index!]?.charts.length).toBeGreaterThan(0);

		// LF3: the matte default resolves as a dielectric and is not a local
		// reflector receiver (roughness 1), while remaining a normal participant.
		const descriptor = roomSurfaceDescriptors(undefined).floor;
		expect(descriptor.kind).toBe('standard');
		if (descriptor.kind === 'standard') {
			const surface = runtimeLocalSurface(descriptor, material);
			expect(surface).not.toBeNull();
			expect(admitsLocalReflection(surface!)).toBe(false);
		}

		rooms.dispose();
		store.dispose();
		receiver.dispose();
	});
});
