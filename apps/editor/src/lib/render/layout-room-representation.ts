import type { SurfaceReflection } from './reflection-bindings';
/**
 * The retained Room representation.
 *
 * Membranes and derived soffits are drawn by their Room owner. Slab claims
 * stay in the Region representation and share the Room's Finish chart.
 * Lit lids receive shadows, and block light under a physical Sky; Lift changes only the lid's layer.
 */
import { Group, Mesh, Shape, ShapeGeometry, type BufferGeometry, type Object3D } from 'three';
import { countWork } from '@portfolio/layout-core/kernel';
import type {
	CompiledLayoutGeometry,
	CompiledRoom,
	PhysicalSurface,
	LayoutVec2,
} from '@portfolio/layout-core/geometry';

import { LIFTED_RENDER_LAYER, SHADE_RENDER_LAYER } from '$lib/render/render-layers';
import { reconcileHidden, tagRenderIdentity } from '$lib/render/render-identity';
import type { MaterialStore } from '$lib/render/resources/material-store';
import type { MaterialTreatment } from '$lib/render/resources/material-descriptor';
import { roomSurfaceDescriptors } from '$lib/render/layout/horizontal-defaults';
import type { TextureLoadScope } from '$lib/render/resources/texture-store';
import { createSceneSurfaceMaterials } from '$lib/render/layout/scene-surface-materials';
import type { FinishViewGeneration } from '$lib/render/resources/finish-views';
import type { FinishOutcomeSink } from '$lib/render/resources/finish-outcome-sink';
import type { SceneSurfaceLookResolver } from '$lib/render/layout/surface-look';

/** How far above a lid its shade lies (m): past what a softened shadow looks around. */
const SHADE_RISE = 0.15;

/** One retained Room: what it was built from, its group, its buffers and its floor/lid meshes. */
type RetainedRoom = {
	readonly key: string;
	readonly roomId: string;
	readonly group: Group;
	/** The mesh the identity index returns for this Room. */
	readonly floor: Mesh;
	/** The generated lid, or `null` for `open-to-sky`. */
	readonly ceiling: Mesh | null;
	readonly soffit: Mesh | null;
	/** What shadow maps see above the lid (`SHADE_RENDER_LAYER`). */
	readonly shade: Mesh | null;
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
	/** Distinct materials the representation holds (two, shared by every Room). */
	readonly materials: number;
};

export type RoomRepresentation = {
	/** The subtree to mount; it is never replaced, only reconciled. */
	readonly object3d: Group;
	/** Mounted next to it, and never part of a capture: it is no surface of the World. */
	readonly shades: Group;
	update(geometry: CompiledLayoutGeometry): RoomRepresentationStats;
	/** Re-resolve every Room surface after the producer's selection changed. */
	refreshReflection(): boolean;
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
	setScene(scene: object | null, scope: TextureLoadScope | null, carrierRevision?: number): boolean;
	/** Ask again for the surface images that failed, without rebuilding geometry. */
	reloadTextures(): void;
	/**
	 * Lift exactly these Rooms' generated lids out of the Stage view and out of
	 * rays, by moving each lid mesh off the world layer onto
	 * `LIFTED_RENDER_LAYER`. Returns whether any retained mesh changed layer, so a
	 * host that renders on demand can ask for exactly one frame.
	 *
	 * It never writes `visible` (which stays the pick source's "mounted and
	 * eligible" flag), the floor, a material, geometry or `castShadow`.
	 */
	setLifted(roomIds: ReadonlySet<string>): boolean;
	/**
	 * Whether lids and soffits keep light out, as they do in every solve of the World's light.
	 * A stylized Sky lights Rooms through their lids. Returns whether any mesh changed.
	 */
	setLidsBlockLight(block: boolean): boolean;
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
	const shades = new Group();
	shades.name = 'VisitorLayoutShades';
	shades.visible = false;
	const retained = new Map<string, RetainedRoom>();
	const descriptors = roomSurfaceDescriptors(treatment);
	let floorLease = store.acquire(descriptors.floor);
	let ceilingLease = store.acquire(descriptors.ceiling);
	const materialKeys = new Set([floorLease.key, ceilingLease.key]);
	let disposed = false;
	let activeScene = initialScene;
	let activeScope = initialScope;
	/** The channel-fact revision the retained looks were last resolved against. */
	let carrierRevision = 0;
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
	let lidsBlockLight = false;
	let topFloor = -Infinity;

	/** The museum layer a lid sits on for one lifted state. */
	const layerOf = (isLifted: boolean): number => (isLifted ? LIFTED_RENDER_LAYER : 0);

	function shadeUnlessHidden(roomId: string, entry: RetainedRoom, isHidden = hidden.has(roomId)) {
		if (entry.shade === null || entry.ceiling === null) return;
		entry.shade.visible = !isHidden && entry.ceiling.position.y > topFloor + 1e-6;
	}

	function updateMaterialKeys(): void {
		materialKeys.clear();
		for (const key of [floorLease.key, ceilingLease.key, ...surfaceMaterials.materialKeys()]) {
			materialKeys.add(key);
		}
	}

	function refreshSurfaceMaterials(): void {
		if (disposed) return;
		surfaceMaterials.beginRefresh();
		for (const entry of retained.values()) {
			entry.floor.material =
				surfaceMaterials.materialFor({ kind: 'room-floor', roomId: entry.roomId }) ??
				floorLease.material;
			if (entry.soffit !== null) entry.soffit.material = ceilingLease.material;
			if (entry.shade !== null) entry.shade.material = ceilingLease.material;
			if (entry.ceiling !== null) {
				entry.ceiling.material =
					surfaceMaterials.materialFor({ kind: 'room-lid', roomId: entry.roomId }) ??
					ceilingLease.material;
			}
		}
		// A full pass has asked every retained Room for its current look; any look
		// nobody asked for belongs to a replaced assignment and is released now.
		surfaceMaterials.reconcile();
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

	function build(
		room: CompiledRoom,
		surfaces: readonly PhysicalSurface[] | undefined,
	): {
		group: Group;
		floor: Mesh;
		ceiling: Mesh | null;
		soffit: Mesh | null;
		shade: Mesh | null;
		geometry: readonly BufferGeometry[];
		triangulations: number;
	} {
		const group = new Group();
		group.name = `VisitorRoom:${room.roomId}`;

		// One floor triangulation: a lit default surface that receives and casts shadows.
		const pieces = (kind: 'room-floor' | 'room-lid' | 'room-soffit') =>
			surfaces
				?.filter(({ ref }) => ref.kind === kind)
				.flatMap(({ pieces }) => pieces.map(({ ring }) => ring));
		const floorRings = pieces('room-floor') ?? [room.floorPolygon];
		const lidRings =
			pieces('room-lid') ?? (room.overhead === 'closed' ? [room.ceilingPolygon] : []);
		const floorGeometry = new ShapeGeometry(floorRings.map((ring) => polygonShape(ring)));

		const floorMaterial =
			surfaceMaterials.materialFor({ kind: 'room-floor', roomId: room.roomId }) ??
			floorLease.material;
		const floor = new Mesh(floorGeometry, floorMaterial);
		floor.name = `VisitorFloor:${room.roomId}`;
		tagRenderIdentity(floor, 'floor', room.roomId);
		floor.position.set(0, room.floorElevation, 0);
		floor.rotation.set(-Math.PI / 2, 0, 0);
		floor.castShadow = true;
		floor.receiveShadow = true;

		group.add(floor);
		const geometry: BufferGeometry[] = [floorGeometry];
		let ceiling: Mesh | null = null;
		let shade: Mesh | null = null;
		if (lidRings.length) {
			const ceilingGeometry = new ShapeGeometry(lidRings.map((ring) => polygonShape(ring, false)));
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
			ceiling.castShadow = lidsBlockLight;
			// A Room rebuilt mid-Lift is born lifted: the reading is remembered above,
			// exactly as the hidden set is, and the rebuild's own frame draws it so.
			ceiling.layers.set(layerOf(lifted.has(room.roomId)));
			group.add(ceiling);
			geometry.push(ceilingGeometry);
			shade = new Mesh(ceilingGeometry, ceilingLease.material);
			shade.name = `VisitorShade:${room.roomId}`;
			shade.position.set(0, room.ceilingElevation + SHADE_RISE, 0);
			shade.rotation.copy(ceiling.rotation);
			shade.castShadow = true;
			shade.layers.set(SHADE_RENDER_LAYER);
		}

		let soffit: Mesh | null = null;
		const soffitRings = pieces('room-soffit');
		if (soffitRings?.length) {
			const buffer = new ShapeGeometry(soffitRings.map((ring) => polygonShape(ring, false)));
			soffit = new Mesh(buffer, ceilingLease.material);
			soffit.position.set(0, room.floorElevation, 0);
			soffit.rotation.set(Math.PI / 2, 0, 0);
			soffit.castShadow = lidsBlockLight;
			group.add(soffit);
			geometry.push(buffer);
		}
		return { group, floor, ceiling, soffit, shade, geometry, triangulations: geometry.length };
	}

	return {
		object3d,
		shades,

		update(geometry) {
			if (disposed) throw new Error('the layout room representation has been disposed');
			let built = 0;
			let kept = 0;
			let triangulations = 0;
			const present = new Set<string>();

			const byOwner = new Map<string, PhysicalSurface[]>();
			for (const piece of geometry.surfaces ?? []) {
				if (piece.owner.kind !== 'room') continue;
				const owned = byOwner.get(piece.owner.id) ?? [];
				owned.push(piece);
				byOwner.set(piece.owner.id, owned);
			}
			for (const room of geometry.rooms) {
				countWork('representation:room-entry-test');
				present.add(room.roomId);
				const previous = retained.get(room.roomId);
				const owned =
					geometry.surfaces === undefined ? undefined : (byOwner.get(room.roomId) ?? []);
				const key =
					owned === undefined
						? room.cacheKey
						: [room.cacheKey, ...owned.map(({ digest }) => digest)].join(':');
				if (previous && previous.key === key) {
					kept += 1;
					continue;
				}
				const next = build(room, owned);
				next.group.visible = !hidden.has(room.roomId);
				previous?.shade?.removeFromParent();
				if (next.shade !== null) shades.add(next.shade);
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
				retained.set(room.roomId, { key, roomId: room.roomId, ...next });
				updateMaterialKeys();
				built += 1;
				triangulations += next.triangulations;
			}

			// A shade would darken the floor of a Room upstairs.
			topFloor = Math.max(...geometry.rooms.map(({ floorElevation }) => floorElevation));
			let released = 0;
			for (const [roomId, entry] of retained) {
				countWork('representation:room-removal-test');
				if (present.has(roomId)) continue;
				entry.group.removeFromParent();
				entry.shade?.removeFromParent();
				for (const buffer of entry.geometry) buffer.dispose();
				retained.delete(roomId);
				released += 1;
			}

			for (const [roomId, entry] of retained) shadeUnlessHidden(roomId, entry);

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
				if (entry === undefined) return;
				entry.group.visible = !isHidden;
				shadeUnlessHidden(roomId, entry, isHidden);
			});
		},

		setTreatment(next) {
			if (disposed) throw new Error('the layout room representation has been disposed');
			if (next === treatment) return false;
			treatment = next;
			const nextDescriptors = roomSurfaceDescriptors(treatment);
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

		setScene(next, scope, nextCarrierRevision = 0) {
			if (disposed) throw new Error('the layout room representation has been disposed');
			const revisionChanged = nextCarrierRevision !== carrierRevision;
			if (next === activeScene && scope === activeScope && !revisionChanged) return false;
			const scopeChanged = scope !== activeScope;
			activeScene = next;
			activeScope = scope;
			carrierRevision = nextCarrierRevision;
			if (scopeChanged) replaceSurfaceMaterials();
			// The same scope re-resolves through retained looks: equal identities keep
			// their leases and an emission-only edit writes one uniform.
			else refreshSurfaceMaterials();
			return true;
		},

		refreshReflection(): boolean {
			if (disposed) return false;
			refreshSurfaceMaterials();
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

		setLidsBlockLight(block) {
			if (disposed) throw new Error('the layout room representation has been disposed');
			if (block === lidsBlockLight) return false;
			lidsBlockLight = block;
			shades.visible = block;
			let changed = false;
			for (const { ceiling, soffit } of retained.values())
				for (const mesh of [ceiling, soffit]) {
					if (mesh === null) continue;
					mesh.castShadow = block;
					changed = true;
				}
			return changed;
		},

		dispose() {
			if (disposed) return;
			disposed = true;
			hidden = new Set();
			lifted = new Set();
			for (const entry of retained.values()) {
				entry.group.removeFromParent();
				entry.shade?.removeFromParent();
				for (const buffer of entry.geometry) buffer.dispose();
			}
			retained.clear();
			surfaceMaterials.dispose();
			floorLease.release();
			ceilingLease.release();
		},
	};
}
