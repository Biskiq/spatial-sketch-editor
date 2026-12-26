<script lang="ts">
	import { useWorldReflections } from '$lib/render/world-reflection-context.svelte';
	import { untrack } from 'svelte';
	import { T, useThrelte } from '@threlte/core';
	import {
		lowestFloorDatum,
		subjectBaseReader,
		type CompiledLayoutGeometry
	} from '@portfolio/layout-core/geometry';
	import { resolveSceneSurfaceLook } from '$lib/render/layout/scene-surface-look';
	import type { SceneSurfaceLookResolver } from '$lib/render/layout/surface-look';
	import type { FinishOutcomeSink } from '$lib/render/resources/finish-outcome-sink';
	import { neutralVisitorRoomPresentation } from './room-presentation';
	import { createRegionRepresentation } from '$lib/render/layout-region-representation';
	import { createWallRepresentation } from '$lib/render/layout-wall-representation';
	import { createObjectRepresentation } from '$lib/render/layout-object-representation';
	import { createRoomRepresentation } from '$lib/render/layout-room-representation';
	import { useRenderResources } from '$lib/render/resources/render-resources';
	import { tryUseCanvasRendererState } from '$lib/render/renderer-context';
	import type { LayoutIdentityIndex } from '$lib/render/render-identity';
	import type { TextureLoadScope } from '$lib/render/resources/texture-store';
	import type { ProjectTextureScope } from '$lib/render/resources/project-texture-scope';
	import { carrierChannelsForScene } from '$lib/render/materials/scene-finish';
	import type { RuntimeScene } from '@portfolio/project-model/scene';
	import { samePhysicalScene } from './physical-scene';
	import { isGeographicSky, type SceneTreatment } from '@portfolio/project-model/units';
	import RoomPortal from '$lib/render/layout/RoomPortal.svelte';
	import GroundPlinth from '$lib/render/layout/GroundPlinth.svelte';

	let {
		geometry,
		scene = null,
		textureScope = null,
		textureRevision = 0,
		treatment = undefined,
		plinth = true,
		doorFrames = true,
		hiddenWallIds = [],
		liftedRoomIds = [],
		liftedRegionIds = [],
		cutawayWallIds = [],
		onIdentity,
		onFinishOutcome
	}: {
		geometry: CompiledLayoutGeometry;
		scene?: RuntimeScene | null;
		textureScope?: TextureLoadScope | null;
		/** Bumped by a host's targeted image Retry; failed surface images load again. */
		textureRevision?: number;
		/** The World's resolve-time Treatment for default floors, ceilings and walls. */
		treatment?: SceneTreatment;
		/**
		 * The visitor's dark ground plinth. A host with its own ground surface (the
		 * editor Stage's mat) turns it off, so the two grounds never overlap.
		 */
		plinth?: boolean;
		doorFrames?: boolean;
		/** A display-only overlay (the unfold sheet) owns these Wall bodies. */
		hiddenWallIds?: readonly string[];
		/**
		 * A display-only session overlay: the Rooms whose generated lids a Lift
		 * reading has lifted. Never authored, never persisted, and never passed by
		 * Preview — its Canvas draws the same world as built.
		 */
		liftedRoomIds?: readonly string[];
		/** Authored slabs the same Lift reading has lifted. */
		liftedRegionIds?: readonly string[];
		/**
		 * The display-only cutaway overlay: the Walls drawn through the cutaway twin
		 * material. Never authored, never persisted, and never passed by Preview — its
		 * Canvas draws the same world as built.
		 */
		cutawayWallIds?: readonly string[];
		/**
		 * Receives the shell's identity index once, on mount: id → the object that draws
		 * it. The host resolves picks and selection through it instead of searching the
		 * subtree by name. Returns the host's unregister function.
		 */
		onIdentity?: (index: LayoutIdentityIndex) => (() => void) | void;
		/** Optional Stage-only sink for sampled Finish view outcomes. */
		onFinishOutcome?: FinishOutcomeSink;
	} = $props();

	/**
	 * One indexed subject base for the shell: a door's Opening lifts from its own
	 * host Wall's base, never the document's, and ML11b's `baseOffset` reaches it
	 * without editing this component. A Wall's vertical extent is its own compiled
	 * `height`.
	 */
	const baseOf = $derived(subjectBaseReader(geometry));

	/**
	 * The Canvas's one resource owner.
	 *
	 * The Canvas host (`StageCanvas`, `VisitorPreviewSurface`) owns the stores;
	 * this shell and the Scene entities, its sibling, lease from the same ones.
	 * Walls, Layout objects and Rooms acquire from the one factory; no
	 * representation constructs a material.
	 */
	const resources = useRenderResources();
	const materials = resources.materials;
	const { invalidate } = useThrelte();
	const rendererState = tryUseCanvasRendererState();
	const viewGeneration = rendererState === null ? undefined : () => rendererState.viewGeneration;
	const resolveSurfaceLook: SceneSurfaceLookResolver = (surface) => {
		if (scene === null) return null;
		const carrierScope = textureScope as ProjectTextureScope | null;
		const channelsOf =
			carrierScope === null || typeof carrierScope.carrierChannelsOf !== 'function'
				? undefined
				: carrierChannelsForScene(scene, (assetId) => carrierScope.carrierChannelsOf(assetId));
		return resolveSceneSurfaceLook(scene, surface, treatment, channelsOf, geometry);
	};

	/**
	 * The retained Wall representation: one imperative subtree for every compiled
	 * physical Wall, reconciled in place. It rebuilds only the Walls whose own
	 * `cacheKey` or whose Junction end geometry moved and releases a superseded
	 * buffer in the same update.
	 */
	const reflections = useWorldReflections();
	let seenSurfaceRevision = textureRevision;
	const walls = createWallRepresentation(
		materials,
		untrack(() => treatment),
		untrack(() => scene),
		untrack(() => textureScope),
		() => invalidate(),
		resolveSurfaceLook,
		viewGeneration,
		(outcome) => onFinishOutcome?.(outcome),
		reflections?.forSurface
	);

	/**
	 * The retained Layout object representation: one mesh per
	 * compiled object, reconciled in place. The compiled object's own `cacheKey` is
	 * the retention proof.
	 */
	const objects = createObjectRepresentation(materials, resources.geometry);

	/**
	 * The retained Room representation: one group per compiled Room, keyed
	 * by the Room's `cacheKey`, two triangulations and a shared floor buffer, and
	 * three materials for every Room. The shell mounts its root once — there is no
	 * per-Room component, geometry component or material component left.
	 */
	const rooms = createRoomRepresentation(
		materials,
		untrack(() => treatment),
		untrack(() => scene),
		untrack(() => textureScope),
		() => invalidate(),
		resolveSurfaceLook,
		viewGeneration,
		(outcome) => onFinishOutcome?.(outcome),
		reflections?.forSurface
	);
	const regions = createRegionRepresentation(
		materials,
		untrack(() => textureScope),
		() => invalidate(),
		resolveSurfaceLook,
		untrack(() => treatment),
		viewGeneration,
		(outcome) => onFinishOutcome?.(outcome),
		reflections?.forSurface
	);

	// A Treatment is a resolve-time choice: swapping it re-leases the default
	// surfaces, never rewrites the document. Both representations answer whether a
	// material moved so the on-demand Stage draws exactly one frame.
	// Propagate treatment and scene/scope before updating geometry so newly
	// mounted or rebuilt surfaces never resolve `/project-assets/...` unscoped.
	$effect(() => {
		if (walls.setTreatment(treatment)) {
			invalidate();
			reflections?.markWorldChanged();
		}
	});
	/**
	 * A sky edit leaves every surface as it is. The Treatment, the one member of the
	 * environment that surfaces read, arrives on its own above.
	 */
	let heldScene: RuntimeScene | null = null;
	const surfaceScene = $derived.by(() => {
		if (heldScene === null || scene === null || !samePhysicalScene(heldScene, scene))
			heldScene = scene;
		return heldScene;
	});
	$effect(() => {
		// A verified carrier fact is a new resolve input, and a same-scope Scene
		// edit re-resolves through retained looks.
		if (walls.setScene(surfaceScene, textureScope, textureRevision)) {
			invalidate();
			reflections?.markWorldChanged();
		}
	});
	$effect(() => {
		if (rooms.setTreatment(treatment)) {
			invalidate();
			reflections?.markWorldChanged();
		}
	});
	$effect(() => {
		if (rooms.setScene(surfaceScene, textureScope, textureRevision)) {
			invalidate();
			reflections?.markWorldChanged();
		}
	});
	$effect(() => {
		if (regions.setScene(surfaceScene, textureScope, textureRevision)) {
			invalidate();
			reflections?.markWorldChanged();
		}
	});
	$effect(() => {
		if (regions.setTreatment(treatment)) {
			invalidate();
			reflections?.markWorldChanged();
		}
	});

	// A resolved Finish or artwork texture arrived: the optical bytes are new, so
	// the next capture belongs to a new epoch even if no layout moved.
	$effect(() => {
		const next = textureRevision;
		if (next === seenSurfaceRevision) return;
		seenSurfaceRevision = next;
		reflections?.markWorldChanged();
	});

	/**
	 * The retained Layout roots are capture-visible shell. A rebuilt Room, Wall,
	 * Region or object stays under the same root, so registration is by root and
	 * happens once per shell.
	 */
	$effect(() => {
		const releases = [rooms, regions, walls, objects].map((representation) =>
			reflections?.registerCaptureRoot(representation.object3d, 'shell'),
		);
		return () => {
			for (const release of releases) release?.();
		};
	});

	// Update and teardown are separate effects on purpose: Svelte runs a
	// returned cleanup before each re-run of the same effect, and `geometry`
	// changes identity on every compile, so a combined effect would dispose the
	// representation immediately before every update.
	$effect(() => {
		walls.update(geometry);
	});
	// Hiding is its own effect: a change of the hidden set must not re-run the
	// compile reconciliation, and a recompile must not re-walk the hidden set (the
	// representation remembers it and applies it to whatever it rebuilds).
	$effect(() => {
		walls.setHidden(new Set(hiddenWallIds));
	});
	// The cutaway is a material swap, not a visibility write: a cut Wall still
	// casts exactly the shadow it did as built, and a Whole/hold mask costs one
	// uniform write through the clip instead of a second swap.
	$effect(() => {
		if (walls.setCutaway(new Set(cutawayWallIds))) invalidate();
	});
	$effect(() => {
		objects.update(geometry);
	});
	$effect(() => { if (regions.update(geometry)) invalidate(); });
	$effect(() => {
		rooms.update(geometry);
	});

	// The producer can choose the local Room after these surfaces were built.
	// A selection change re-resolves their materials; a capture install does not
	// (the binding updates its texture in place). The first run is the build
	// itself, not a selection change, so it must not schedule a second frame.
	let seenSelection: number | null | undefined;
	$effect(() => {
		const revision = reflections?.selectionRevision ?? null;
		if (seenSelection === undefined) {
			seenSelection = revision;
			return;
		}
		if (seenSelection === revision) return;
		seenSelection = revision;
		untrack(() => {
			const changed =
				walls.refreshReflection?.() === true ||
				rooms.refreshReflection?.() === true ||
				regions.refreshReflection?.() === true;
			if (changed) invalidate();
		});
	});

	/** The revision already applied; mounting asks for every image by itself. */
	let seenTextureRevision: number | null = null;
	$effect(() => {
		const revision = textureRevision;
		const seen = seenTextureRevision;
		seenTextureRevision = revision;
		if (seen === null || seen === revision) return;
		untrack(() => {
			walls.reloadTextures();
			rooms.reloadTextures();
			regions.reloadTextures();
		});
	});

	/**
	 * A layer change on a retained mesh is not a Threlte prop change, and the Stage
	 * renders on demand, so a lift or a put-back must ask for its own frame or the
	 * lid stays drawn (or stays gone) until something unrelated does. The
	 * representation answers whether a mesh actually moved, so a repeated set and
	 * Preview's default empty one cost no frame.
	 */
	$effect(() => {
		if (rooms.setLifted(new Set(liftedRoomIds))) invalidate();
	});
	// The solve of the World's light knows every lid. The Sun that is drawn must not pass through one.
	const lidsBlockLight = $derived(isGeographicSky(scene?.environment?.sky));
	$effect(() => {
		const roomsChanged = rooms.setLidsBlockLight(lidsBlockLight);
		if (walls.setShaded(lidsBlockLight) || roomsChanged) invalidate();
	});
	$effect(() => {
		if (regions.setLifted(new Set(liftedRegionIds))) invalidate();
	});

	/** Every owned id → the object that draws it. Floors resolve through the Rooms. */
	const identity: LayoutIdentityIndex = {
		regionMeshes: regions.meshes,
		objectOf(kind, id) {
			if (kind === 'wall') return walls.objectOf(id);
			if (kind === 'region') return regions.objectOf(id);
			if (kind === 'object') return objects.objectOf(id);
			return rooms.objectOf(id);
		}
	};
	$effect(() => onIdentity?.(identity));

	// One teardown, in dependency order: representations release their buffers and
	// material leases. The Canvas host owns the stores and disposes whatever is
	// left; a release after that disposal is a no-op in both stores.
	$effect(
		() => () => {
			rooms.dispose();
			regions.dispose();
			walls.dispose();
			objects.dispose();
		}
	);

	/** A straight frame only fits a rectangular door; an arch keeps its bare reveal. */
	function isFramedDoor(opening: { kind: string; profile: string }): boolean {
		return doorFrames && opening.kind === 'door' && opening.profile === 'rectangular';
	}

	/** The visitor plinth sits under the lowest Level, not the origin. */
	const groundY = $derived.by(() => {
		const lowest = lowestFloorDatum(geometry);
		return Number.isFinite(lowest) ? lowest : 0;
	});
</script>

<T.Group name="VisitorLayoutShell">
	{#if plinth}
		<GroundPlinth y={groundY} />
	{/if}
	<!--
		The retained Room subtree. Mounted once; `update` patches rooms inside it
		rather than the shell re-creating a component per Room.
	-->
	<T is={rooms.object3d} />
	<T is={rooms.shades} />
	<T is={regions.object3d} />
	<!--
		The retained physical-Wall subtree. It is one object for the shell's whole
		lifetime; `update` patches meshes inside it rather than the shell re-creating
		a component per Wall.
	-->
	<T is={walls.object3d} />
	<T is={walls.shades} />
	{#each geometry.walls ?? [] as wall (wall.wallId)}
		{#each wall.openings.filter(isFramedDoor) as opening (opening.openingId)}
			<RoomPortal
				position={[opening.center.point[0], baseOf(wall) + opening.sillHeight, opening.center.point[1]]}
				rotation={[0, opening.center.yaw, 0]}
				width={opening.width}
				height={opening.height}
				wallThickness={wall.thickness}
				color={neutralVisitorRoomPresentation.accentColor}
			/>
		{/each}
	{/each}
	<!--
		The retained Layout object subtree. It is one object
		for the shell's lifetime; `update` patches meshes inside it. The neutral
		object surface it uses matches the editor layoutBox tone `#e7e4dd` by value;
		the editor palette module stays outside the visitor closure.
	-->
	<T is={objects.object3d} />
</T.Group>
