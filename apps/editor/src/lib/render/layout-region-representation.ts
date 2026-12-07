import type { SurfaceReflection } from './reflection-bindings';
import type { CompiledLayoutGeometry, CompiledRegion } from '@portfolio/layout-core/geometry';
import { BufferGeometry, Group, Mesh } from 'three';
import { roomSurfaceDescriptors } from '$lib/render/layout/horizontal-defaults';
import {
	buildRegionMeshGeometry,
	regionMaterialReferences,
} from '$lib/render/layout/region-mesh-builder';
import { createSceneSurfaceMaterials } from '$lib/render/layout/scene-surface-materials';
import type { FinishViewGeneration } from '$lib/render/resources/finish-views';
import type { FinishOutcomeSink } from '$lib/render/resources/finish-outcome-sink';
import type { SceneSurfaceLookResolver } from '$lib/render/layout/surface-look';
import type { TextureLoadScope } from '$lib/render/resources/texture-store';
import { DEFAULT_FLOOR_COLOR } from '$lib/visitor/room-presentation';
import { tagRenderIdentity } from './render-identity';
import { LIFTED_RENDER_LAYER } from './render-layers';
import type { MaterialStore } from './resources/material-store';
import type { MaterialTreatment } from './resources/material-descriptor';
import { applyTreatment } from './materials/treatment';

/**
 * An unpainted Region's slab edge and underside: a neutral architectural tone.
 *
 * Nearly black read as a hole rather than as the cut edge of a slab. This is the
 * same neutral family as the visitor shell's accent (`#a6a6ad`), darker than the
 * Paper floor top so the edge still separates from the floor it bounds. It is a
 * **fallback only**: an authored Finish claims the face and replaces this tone.
 */
export const SLAB_EDGE_COLOR = '#a6a6ad';

/** One retained mesh per slab, mounted by both Stage and Preview. */
export function createRegionRepresentation(
	store: MaterialStore,
	textureScope: TextureLoadScope | null = null,
	onMaterialChange: () => void = () => {},
	resolveSurfaceLook?: SceneSurfaceLookResolver,
	treatment: MaterialTreatment | undefined = undefined,
	viewGeneration?: () => FinishViewGeneration | null,
	onFinishOutcome?: FinishOutcomeSink,
	reflectionFor?: SurfaceReflection,
) {
	const object3d = new Group();
	object3d.name = 'LayoutRegions';
	const floorShadowDescriptor = roomSurfaceDescriptors(treatment).floorShadow;
	function defaultDescriptors(active: MaterialTreatment | undefined) {
		const floor = applyTreatment(active, {
			color: DEFAULT_FLOOR_COLOR,
			roughness: 1,
			metalness: 0,
			slotUris: {},
			normalScale: null,
		});
		const slab = applyTreatment(active, {
			color: SLAB_EDGE_COLOR,
			roughness: 0.9,
			metalness: 0,
			slotUris: {},
			normalScale: null,
		});
		const top = {
			kind: 'standard',
			color: floor.color,
			roughness: floor.roughness,
			metalness: floor.metalness,
		} as const;
		return {
			top,
			slab: {
				kind: 'standard',
				color: slab.color,
				roughness: slab.roughness,
				metalness: slab.metalness,
			} as const,
		};
	}
	type RetainedRegion = {
		readonly cacheKey: string;
		readonly mesh: Mesh;
		readonly role: CompiledRegion['role'];
		readonly shadow: ReturnType<typeof buildFloorShadow>;
	};
	const entries = new Map<string, RetainedRegion>();
	let leases: ReturnType<MaterialStore['acquire']>[] = [];
	let scene: object | null = null;
	let activeScope: TextureLoadScope | null = textureScope;
	/** The channel-fact revision the retained looks were last resolved against. */
	let carrierRevision = 0;
	let activeTreatment = treatment;
	/** Session Lift: a lifted slab moves off the Stage camera and out of rays. */
	let lifted = new Set<string>();
	function materials() {
		if (leases.length === 0) {
			const descriptors = defaultDescriptors(activeTreatment);
			const room = roomSurfaceDescriptors(activeTreatment);
			leases = [
				store.acquire(descriptors.top),
				store.acquire(descriptors.slab),
				store.acquire(room.floor),
				store.acquire(room.ceiling),
			];
		}
		return leases;
	}
	/** Share the carrier's triangles and enable only groups using the unlit Room default. */
	function buildFloorShadow(mesh: Mesh) {
		const buffer = mesh.geometry;
		if (!regionMaterialReferences(buffer).some(({ kind }) => kind === 'room-floor')) return null;
		const geometry = new BufferGeometry();
		geometry.setAttribute('position', buffer.getAttribute('position'));
		geometry.setAttribute('normal', buffer.getAttribute('normal'));
		const lease = store.acquire(floorShadowDescriptor);
		const shadow = new Mesh(geometry, [lease.material]);
		shadow.name = `${mesh.name}:FloorShadow`;
		shadow.receiveShadow = true;
		shadow.raycast = () => {};
		shadow.layers.mask = mesh.layers.mask;
		mesh.add(shadow);
		return {
			mesh: shadow,
			dispose() {
				geometry.dispose();
				lease.release();
			},
		};
	}
	function applyFaceMaterials({ mesh, role, shadow }: RetainedRegion): void {
		const [top, slab, roomFloor, roomLid] = materials();
		const unlit = new Set<number>();
		mesh.material = regionMaterialReferences(mesh.geometry).map((reference, slot) => {
			const fallback =
				reference.kind === 'room-floor'
					? roomFloor
					: reference.kind === 'room-lid'
						? roomLid
						: reference.face === 'top' && role === 'floor'
							? top
							: slab;
			const finish = surfaceMaterials.materialFor(reference);
			if (!finish && reference.kind === 'room-floor') unlit.add(slot);
			return finish ?? fallback!.material;
		});
		if (shadow) {
			const overlay = shadow.mesh.geometry;
			overlay.clearGroups();
			for (const { start, count, materialIndex } of mesh.geometry.groups) {
				if (materialIndex !== undefined && unlit.has(materialIndex))
					overlay.addGroup(start, count, 0);
			}
			shadow.mesh.visible = overlay.groups.length > 0;
		}
	}
	let surfaceMaterials = createSceneSurfaceMaterials({
		store,
		scope: textureScope,
		onMaterialChange: refreshSurfaceMaterials,
		resolveSurfaceLook,
		viewGeneration,
		onFinishOutcome,
		reflectionFor,
	});
	function refreshSurfaceMaterials(): void {
		if (entries.size === 0) return;
		surfaceMaterials.beginRefresh();
		for (const entry of entries.values()) applyFaceMaterials(entry);
		surfaceMaterials.reconcile();
		onMaterialChange();
	}
	function replaceSurfaceMaterials(): void {
		const previous = surfaceMaterials;
		surfaceMaterials = createSceneSurfaceMaterials({
			store,
			scope: activeScope,
			onMaterialChange: refreshSurfaceMaterials,
			resolveSurfaceLook,
			viewGeneration,
			onFinishOutcome,
			reflectionFor,
		});
		refreshSurfaceMaterials();
		previous.dispose();
	}
	function remove(id: string): void {
		const entry = entries.get(id);
		if (!entry) return;
		entry.mesh.removeFromParent();
		entry.shadow?.dispose();
		entry.mesh.geometry.dispose();
		entries.delete(id);
	}
	function releaseUnused(): void {
		if (entries.size !== 0) return;
		for (const lease of leases) lease.release();
		leases = [];
	}
	let compiled: CompiledLayoutGeometry['regions'] | undefined;
	let rooms: CompiledLayoutGeometry['rooms'] | undefined;
	return {
		object3d,
		update(geometry: CompiledLayoutGeometry): boolean {
			const reflectionChanged = reflectionFor && rooms !== geometry.rooms;
			rooms = geometry.rooms;
			if (geometry.regions === compiled) {
				if (reflectionChanged) refreshSurfaceMaterials();
				return !!reflectionChanged;
			}
			compiled = geometry.regions;
			let changed = false;
			const live = new Set<string>();
			for (const region of compiled) {
				const id = region.regionId;
				live.add(id);
				const cacheKey = region.surfaceKey ?? region.cacheKey;
				if (entries.get(id)?.cacheKey === cacheKey) continue;
				remove(id);
				const [x, z] = region.footprint[0]!;
				const origin: [number, number, number] = [x, region.bottomY, z];
				const buffer = buildRegionMeshGeometry(region, origin);
				const mesh: Mesh = new Mesh(buffer, []);
				mesh.position.set(...origin);
				mesh.name = `LayoutRegion:${id}`;
				mesh.castShadow = mesh.receiveShadow = true;
				mesh.layers.set(lifted.has(id) ? LIFTED_RENDER_LAYER : 0);
				tagRenderIdentity(mesh, 'region', id);
				const entry = { cacheKey, mesh, role: region.role, shadow: buildFloorShadow(mesh) };
				applyFaceMaterials(entry);
				object3d.add(mesh);
				entries.set(id, entry);
				changed = true;
			}
			for (const id of entries.keys()) {
				if (live.has(id)) continue;
				remove(id);
				changed = true;
			}
			releaseUnused();
			if (reflectionChanged) refreshSurfaceMaterials();
			return changed || !!reflectionChanged;
		},
		/** A layer write only for the ids whose state actually changed. */
		refreshReflection(): boolean {
			refreshSurfaceMaterials();
			return true;
		},

		setLifted(ids: ReadonlySet<string>): boolean {
			let changed = false;
			const apply = (id: string, isLifted: boolean): void => {
				const entry = entries.get(id);
				if (entry === undefined) return;
				const mask = 1 << (isLifted ? LIFTED_RENDER_LAYER : 0);
				if (entry.mesh.layers.mask === mask) return;
				entry.mesh.layers.set(isLifted ? LIFTED_RENDER_LAYER : 0);
				if (entry.shadow) entry.shadow.mesh.layers.mask = mask;
				changed = true;
			};
			for (const id of lifted) if (!ids.has(id)) apply(id, false);
			for (const id of ids) if (!lifted.has(id)) apply(id, true);
			lifted = new Set(ids);
			return changed;
		},
		objectOf(id: string) {
			return entries.get(id)?.mesh ?? null;
		},
		/** Ask again for the face images that failed, without rebuilding geometry. */
		reloadTextures(): void {
			surfaceMaterials.reloadTextures();
		},
		/** Re-resolve Scene-owned Region faces without rebuilding geometry. */
		setScene(
			next: object | null,
			scope: TextureLoadScope | null,
			nextCarrierRevision = 0,
		): boolean {
			const revisionChanged = nextCarrierRevision !== carrierRevision;
			if (next === scene && scope === activeScope && !revisionChanged) return false;
			const scopeChanged = scope !== activeScope;
			scene = next;
			activeScope = scope;
			carrierRevision = nextCarrierRevision;
			if (scopeChanged) replaceSurfaceMaterials();
			// Retained looks survive a same-scope Scene edit so an emission-only
			// change is a uniform write, not a new material or texture upload.
			else refreshSurfaceMaterials();
			return true;
		},
		/** A Treatment is resolve-time: re-resolve painted Region faces like Rooms. */
		setTreatment(next: MaterialTreatment | undefined): boolean {
			if (next === activeTreatment) return false;
			activeTreatment = next;
			treatment = next;
			// Re-lease the solid defaults as well as the painted faces, so an
			// unpainted Region responds to the Look exactly like a Room does.
			const previous = leases;
			leases = [];
			replaceSurfaceMaterials();
			for (const lease of previous) lease.release();
			return true;
		},
		*meshes() {
			for (const { mesh } of entries.values()) yield mesh;
		},
		dispose() {
			for (const id of entries.keys()) remove(id);
			surfaceMaterials.dispose();
			releaseUnused();
			compiled = undefined;
			lifted = new Set();
		},
	};
}
