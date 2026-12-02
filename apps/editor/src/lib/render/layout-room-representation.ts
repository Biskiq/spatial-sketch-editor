import type { SurfaceReflection } from './reflection-bindings';
/**
 * The retained Room representation.
 *
 * Every compiled Room's floor and floor-shadow catcher, and each closed Room's
 * ceiling, are owned here imperatively, on the same terms as the Wall and object
 * representations, rather than mounted per Room through Svelte:
 *
 * - **Retained by the Room's own `cacheKey`.** A Room whose key did not move
 *  keeps its group, its geometries, its transforms and its meshes.
 * - **One or two geometries per Room.** One floor triangulation, shared by the
 *  floor and the floor-shadow mesh; a closed Room adds one ceiling
 *  triangulation, while `open-to-sky` has no lid mesh to build.
  * - **Three materials for every Room.** Acquired once from the Canvas's
 *   `MaterialStore`: the unlit ground-coloured floor, the shadow catcher and the
 *   dark plaster ceiling. Equal descriptors share one instance, so 196 Rooms draw
 *   three materials, not 588.
 * - **The lit lid receives light and shadow.** The generated ceiling — and a
 *   painted lid through the same mesh — is a lit standard surface, so it takes
 *   `receiveShadow` exactly as a Wall does. It still casts nothing (Layout keeps
 *   that eligibility), and the separate floor catcher is unchanged. Lift moves
 *   the lid's layer; it never touches reception or casting.
 * - **Released in the same update.** A Room that left the document, and every
 *  superseded buffer, is disposed there; the material leases go back at the end.
 *
 * Deliberately unchanged: the world placement of each surface (floor
 * `-π/2` at `floorElevation`, ceiling `+π/2` at `ceilingElevation`), the
 * shadow-catcher's `raycast` opt-out (it is never picked), and the framed door
 * portals, which stay with the shell. The lid carries its own `lid` identity so
 * Paint can name `room-lid`; selection still resolves a Room through its floor.
 */
import { Group, Mesh, Shape, ShapeGeometry, type BufferGeometry, type Object3D } from 'three';
import { countWork } from '@portfolio/layout-core/kernel';
import type {
	CompiledLayoutGeometry,
	CompiledRoom,
	LayoutVec2,
} from '@portfolio/layout-core/geometry';

import { getMaterial } from '$lib/content/materials';
import { LIFTED_RENDER_LAYER } from '$lib/render/render-layers';
import { reconcileHidden, tagRenderIdentity } from '$lib/render/render-identity';
import type { MaterialStore } from '$lib/render/resources/material-store';
import type {
	MaterialDescriptor,
	MaterialTreatment,
} from '$lib/render/resources/material-descriptor';
import { applyTreatment } from '$lib/render/materials/treatment';
import { DEFAULT_FLOOR_COLOR } from '$lib/visitor/room-presentation';
import type { TextureLoadScope } from '$lib/render/resources/texture-store';
import { createSceneSurfaceMaterials } from '$lib/render/layout/scene-surface-materials';
import type { FinishViewGeneration } from '$lib/render/resources/finish-views';
import type { FinishOutcomeSink } from '$lib/render/resources/finish-outcome-sink';
import type { SceneSurfaceLookResolver } from '$lib/render/layout/surface-look';

/** One retained Room: what it was built from, its group, its buffers and its floor/lid meshes. */
type RetainedRoom = {
	readonly key: string;
	readonly roomId: string;
	readonly group: Group;
	/** The mesh the identity index returns for this Room. */
	readonly floor: Mesh;
	/** The generated lid, or `null` for `open-to-sky`. */
	readonly ceiling: Mesh | null;
	readonly geometry: readonly BufferGeometry[];
};

/** What one update did, as counts — tests read these, never a stopwatch. */
export type RoomRepresentationStats = {
	/** Compiled Rooms in the geometry. */
	readonly rooms: number;
	/** Rooms rebuilt by this update (changed, new). */
	readonly built: number;
	/** Rooms kept from the previous update. */
	readonly retained: number;
	/** Rooms removed and released because the document no longer has them. */
	readonly released: number;
	/** `ShapeGeometry` triangulations built by this update: two per built Room. */
	readonly triangulations: number;
	/** Distinct materials the representation holds (three, shared by every Room). */
	readonly materials: number;
};

export type RoomRepresentation = {
	/** The subtree to mount; it is never replaced, only reconciled. */
	readonly object3d: Group;
	update(geometry: CompiledLayoutGeometry): RoomRepresentationStats;
	/** The retained floor mesh drawing this Room, or null. Reads the owned index. */
	objectOf(roomId: string): Object3D | null;
	/** Hide exactly these Rooms; work is proportional to the ids that changed state. */
	setHidden(roomIds: ReadonlySet<string>): void;
	/**
	 * Swap the resolve-time Treatment of the default floor and ceiling. New leases
	 * are taken before the old ones go back, so no surface is briefly unleased.
	 * Returns whether any material changed.
	 */
	setTreatment(treatment: MaterialTreatment | undefined): boolean;
	/** Re-resolve Scene-owned Room floor/lid assignments without rebuilding geometry. */
	setScene(scene: object | null, scope: TextureLoadScope | null): boolean;
	/** Ask again for the surface images that failed, without rebuilding geometry. */
	reloadTextures(): void;
	/**
	 * Lift exactly these Rooms' generated lids out of the Stage view and out of
	 * rays, by moving each lid mesh off the world layer onto
	 * `LIFTED_RENDER_LAYER`. Returns whether any retained mesh changed layer, so a
	 * host that renders on demand can ask for exactly one frame.
	 *
	 * It never writes `visible` (which stays the pick source's "mounted and
	 * eligible" flag), the floor, the shadow catcher, a material, geometry or
	 * `castShadow`.
	 */
	setLifted(roomIds: ReadonlySet<string>): boolean;
	/** Release every retained Room and its material leases. Idempotent. */
	dispose(): void;
};

/**
 * The room polygon as the shell has always built it for `ShapeGeometry`.
 *
 * The floor's z is negated so the shape's +y maps to world -z after the
 * `-π/2` x-rotation; the ceiling keeps it and rotates the other way. This is the
 * component path's transform, moved, not re-decided — the parity test compares
 * the resulting world vertices against a from-scratch build of the old template.
 */
function polygonShape(points: readonly LayoutVec2[], invertZ = true): Shape {
	const shape = new Shape();
	const first = points[0];
	if (!first) return shape;
	const mapZ = (point: LayoutVec2) => (invertZ ? -point[1] : point[1]);
	shape.moveTo(first[0], mapZ(first));
	for (const point of points.slice(1)) shape.lineTo(point[0], mapZ(point));
	shape.closePath();
	return shape;
}

/** The three Layout Room surfaces, as plain data. The ceiling reads the catalogue's plaster values. */
function roomDescriptors(treatment: MaterialTreatment | undefined): {
	readonly floor: MaterialDescriptor;
	readonly floorShadow: MaterialDescriptor;
	readonly ceiling: MaterialDescriptor;
} {
	const plaster = getMaterial('plaster-warm');
	const floor = applyTreatment(treatment, {
		color: DEFAULT_FLOOR_COLOR,
		roughness: 1,
		metalness: 0,
		slotUris: {},
		normalScale: null,
	});
	const ceiling = applyTreatment(treatment, {
		color: '#111018',
		roughness: plaster.roughness,
		metalness: plaster.metalness,
		slotUris: {},
		normalScale: null,
	});
	return {
		floor: { kind: 'basic', color: floor.color, toneMapped: false },
		floorShadow: {
			kind: 'shadow',
			opacity: 0.3,
			depthWrite: false,
			polygonOffset: true,
			polygonOffsetFactor: -1,
			polygonOffsetUnits: -1,
		},
		ceiling: {
			kind: 'standard',
			color: ceiling.color,
			roughness: ceiling.roughness,
			metalness: ceiling.metalness,
			// `CatalogueMaterial` defaults `receiveLighting`, and with `textures="off"`
			// it draws a plain untoned-free standard surface: `toneMapped = true`.
			toneMapped: true,
		},
	};
}

export function createRoomRepresentation(
	store: MaterialStore,
	treatment: MaterialTreatment | undefined = undefined,
	initialScene: object | null = null,
	initialScope: TextureLoadScope | null = null,
	onMaterialChange: () => void = () => {},
	resolveSurfaceLook?: SceneSurfaceLookResolver,
	viewGeneration?: () => FinishViewGeneration | null,
	onFinishOutcome?: FinishOutcomeSink,
	reflectionFor?: SurfaceReflection,
): RoomRepresentation {
	const object3d = new Group();
	object3d.name = 'VisitorLayoutRooms';
	const retained = new Map<string, RetainedRoom>();
	const descriptors = roomDescriptors(treatment);
	let floorLease = store.acquire(descriptors.floor);
	const shadowLease = store.acquire(descriptors.floorShadow);
	let ceilingLease = store.acquire(descriptors.ceiling);
	const materialKeys = new Set([floorLease.key, shadowLease.key, ceilingLease.key]);
	let disposed = false;
	let activeScene = initialScene;
	let activeScope = initialScope;
	let surfaceMaterials = createSceneSurfaceMaterials({
		store,
		scope: activeScope,
		onMaterialChange: refreshSurfaceMaterials,
		resolveSurfaceLook,
		viewGeneration,
		onFinishOutcome,
		reflectionFor,
	});
	let hidden: ReadonlySet<string> = new Set();
	/** The remembered reading: a Room built later is born lifted. */
	let lifted: ReadonlySet<string> = new Set();

	/** The museum layer a lid sits on for one lifted state. */
	const layerOf = (isLifted: boolean): number => (isLifted ? LIFTED_RENDER_LAYER : 0);

	function updateMaterialKeys(): void {
		materialKeys.clear();
		for (const key of [
			floorLease.key,
			shadowLease.key,
			ceilingLease.key,
			...surfaceMaterials.materialKeys(),
		]) {
			materialKeys.add(key);
		}
	}

	function refreshSurfaceMaterials(): void {
		if (disposed) return;
		for (const entry of retained.values()) {
			entry.floor.material =
				surfaceMaterials.materialFor({ kind: 'room-floor', roomId: entry.roomId }) ??
				floorLease.material;
			if (entry.ceiling !== null) {
				entry.ceiling.material =
					surfaceMaterials.materialFor({ kind: 'room-lid', roomId: entry.roomId }) ??
					ceilingLease.material;
			}
		}
		updateMaterialKeys();
		onMaterialChange();
	}

	function replaceSurfaceMaterials(): void {
		const next = createSceneSurfaceMaterials({
			store,
			scope: activeScope,
			onMaterialChange: refreshSurfaceMaterials,
			resolveSurfaceLook,
			viewGeneration,
			onFinishOutcome,
			reflectionFor,
		});
		const previous = surfaceMaterials;
		surfaceMaterials = next;
		refreshSurfaceMaterials();
		previous.dispose();
	}

	/**
	 * Attach `group` at `index`.
	 *
	 * three has no ordered insert, and assigning `parent.children[index]` directly
	 * leaves `group.parent` unset — which silently disables `removeFromParent` and
	 * leaks the subtree. `add` first, then move the child to its slot.
	 */
	function attachAt(parent: Group, group: Group, index: number): void {
		parent.add(group);
		const end = parent.children.indexOf(group);
		if (end === index) return;
		parent.children.splice(end, 1);
		parent.children.splice(index, 0, group);
	}

	function build(room: CompiledRoom): {
		group: Group;
		floor: Mesh;
		ceiling: Mesh | null;
		geometry: readonly BufferGeometry[];
		triangulations: number;
	} {
		const group = new Group();
		group.name = `VisitorRoom:${room.roomId}`;

		// One floor triangulation, drawn twice: the unlit ground and the shadow
		// catcher that keeps the floor eligible for an authored light's shadow.
		const floorGeometry = new ShapeGeometry(polygonShape(room.floorPolygon));

		const floorMaterial =
			surfaceMaterials.materialFor({ kind: 'room-floor', roomId: room.roomId }) ??
			floorLease.material;
		const floor = new Mesh(floorGeometry, floorMaterial);
		floor.name = `VisitorFloor:${room.roomId}`;
		tagRenderIdentity(floor, 'floor', room.roomId);
		floor.position.set(0, room.floorElevation, 0);
		floor.rotation.set(-Math.PI / 2, 0, 0);

		// With no casting light it draws nothing. Never picked: the pick ray must
		// see the floor beneath it, not the catcher that shares its plane.
		const floorShadow = new Mesh(floorGeometry, shadowLease.material);
		floorShadow.name = `VisitorFloorShadow:${room.roomId}`;
		floorShadow.position.set(0, room.floorElevation, 0);
		floorShadow.rotation.set(-Math.PI / 2, 0, 0);
		floorShadow.receiveShadow = true;
		floorShadow.raycast = () => {};

		group.add(floor, floorShadow);
		const geometry: BufferGeometry[] = [floorGeometry];
		let ceiling: Mesh | null = null;
		if (room.overhead !== 'open-to-sky') {
			const ceilingGeometry = new ShapeGeometry(polygonShape(room.ceilingPolygon, false));
			const lidMaterial =
				surfaceMaterials.materialFor({ kind: 'room-lid', roomId: room.roomId }) ??
				ceilingLease.material;
			ceiling = new Mesh(ceilingGeometry, lidMaterial);
			ceiling.name = `VisitorCeiling:${room.roomId}`;
			tagRenderIdentity(ceiling, 'lid', room.roomId);
			ceiling.position.set(0, room.ceilingElevation, 0);
			ceiling.rotation.set(Math.PI / 2, 0, 0);
			// F3/P6: the actual lit Room lid is a receiver. Without this the lid is
			// lit by an authored local light but takes none of its shadow, which is
			// why painted ceilings read as uniformly glowing under a close fixture.
			ceiling.receiveShadow = true;
			// A Room rebuilt mid-Lift is born lifted: the reading is remembered above,
			// exactly as the hidden set is, and the rebuild's own frame draws it so.
			ceiling.layers.set(layerOf(lifted.has(room.roomId)));
			group.add(ceiling);
			geometry.push(ceilingGeometry);
		}

		return { group, floor, ceiling, geometry, triangulations: ceiling ? 2 : 1 };
	}

	return {
		object3d,

		update(geometry) {
			if (disposed) throw new Error('the layout room representation has been disposed');
			let built = 0;
			let kept = 0;
			let triangulations = 0;
			const present = new Set<string>();

			for (const room of geometry.rooms) {
				countWork('representation:room-entry-test');
				present.add(room.roomId);
				const previous = retained.get(room.roomId);
				if (previous && previous.key === room.cacheKey) {
					kept += 1;
					continue;
				}
				const next = build(room);
				next.group.visible = !hidden.has(room.roomId);
				if (previous) {
					// Swap in place so draw order follows compiled Room order.
					countWork('representation:child-array-scan-bound', object3d.children.length);
					const index = object3d.children.indexOf(previous.group);
					previous.group.removeFromParent();
					if (index >= 0) attachAt(object3d, next.group, index);
					else object3d.add(next.group);
					for (const buffer of previous.geometry) buffer.dispose();
				} else {
					object3d.add(next.group);
				}
				retained.set(room.roomId, { key: room.cacheKey, roomId: room.roomId, ...next });
				updateMaterialKeys();
				built += 1;
				triangulations += next.triangulations;
			}

			let released = 0;
			for (const [roomId, entry] of retained) {
				countWork('representation:room-removal-test');
				if (present.has(roomId)) continue;
				entry.group.removeFromParent();
				for (const buffer of entry.geometry) buffer.dispose();
				retained.delete(roomId);
				released += 1;
			}

			return {
				rooms: retained.size,
				built,
				retained: kept,
				released,
				triangulations,
				materials: materialKeys.size,
			};
		},

		objectOf(roomId) {
			return retained.get(roomId)?.floor ?? null;
		},

		setHidden(roomIds) {
			if (disposed) throw new Error('the layout room representation has been disposed');
			hidden = reconcileHidden(hidden, roomIds, (roomId, isHidden) => {
				countWork('representation:visibility-write');
				const entry = retained.get(roomId);
				if (entry !== undefined) entry.group.visible = !isHidden;
			});
		},

		setTreatment(next) {
			if (disposed) throw new Error('the layout room representation has been disposed');
			if (next === treatment) return false;
			treatment = next;
			const nextDescriptors = roomDescriptors(treatment);
			const nextFloor = store.acquire(nextDescriptors.floor);
			const nextCeiling = store.acquire(nextDescriptors.ceiling);
			const previousFloor = floorLease;
			const previousCeiling = ceilingLease;
			floorLease = nextFloor;
			ceilingLease = nextCeiling;
			replaceSurfaceMaterials();
			previousFloor.release();
			previousCeiling.release();
			return true;
		},

		reloadTextures() {
			if (disposed) return;
			surfaceMaterials.reloadTextures();
		},

		setScene(next, scope) {
			if (disposed) throw new Error('the layout room representation has been disposed');
			if (next === activeScene && scope === activeScope) return false;
			activeScene = next;
			activeScope = scope;
			replaceSurfaceMaterials();
			return true;
		},

		setLifted(roomIds) {
			if (disposed) throw new Error('the layout room representation has been disposed');
			let changed = false;
			// Work is proportional to the ids that changed state, and only a mesh that
			// actually moved layer is a change: an id with no retained Room is
			// remembered for the build that follows, not counted here.
			const apply = (roomId: string, isLifted: boolean): void => {
				const entry = retained.get(roomId);
				if (entry === undefined || entry.ceiling === null) return;
				if (entry.ceiling.layers.mask === 1 << layerOf(isLifted)) return;
				countWork('representation:layer-write');
				entry.ceiling.layers.set(layerOf(isLifted));
				changed = true;
			};
			for (const roomId of lifted) if (!roomIds.has(roomId)) apply(roomId, false);
			for (const roomId of roomIds) if (!lifted.has(roomId)) apply(roomId, true);
			lifted = new Set(roomIds);
			return changed;
		},

		dispose() {
			if (disposed) return;
			disposed = true;
			hidden = new Set();
			lifted = new Set();
			for (const entry of retained.values()) {
				entry.group.removeFromParent();
				for (const buffer of entry.geometry) buffer.dispose();
			}
			retained.clear();
			surfaceMaterials.dispose();
			floorLease.release();
			shadowLease.release();
			ceilingLease.release();
		},
	};
}
