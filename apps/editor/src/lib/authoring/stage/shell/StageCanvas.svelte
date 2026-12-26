<script lang="ts">
	import CanvasHost from '$lib/render/CanvasHost.svelte';
	import { perfMark } from '$lib/platform/perf-marks';
	/**
	 * The **one persistent Stage Canvas**.
	 *
	 * There is a single Threlte `<Canvas>` for every reading (Plan and 3D) and every
	 * lens: a reading flip or a lens change re-evaluates the camera, it never
	 * launches a second renderer or scene. Canonical Layout and the existing Scene
	 * render through the same runtime-safe adapters the visitor runtime uses (the
	 * Junction-aware wall mesh builders and the scene entity/material resolution),
	 * so editor and visitor geometry cannot drift.
	 *
	 * The shadow-map type is selected **explicitly** as the landed r186 upgrade does
	 * (`PCFShadowMap`); the removed PCFSoft filtering path is never reachable through
	 * a boolean `shadows`. Tone mapping is named for the same reason: Threlte would
	 * otherwise apply `AgXToneMapping`, and Gate A accepted `NoToneMapping`.
	 */
	import { T } from '@threlte/core';
	import WorldReflectionScope from '$lib/render/WorldReflectionScope.svelte';
	import type { Object3D, Plane } from 'three';
	import {
		createStageClip,
		setStageClip
	} from '$lib/authoring/stage/slice/stage-clip';
	import type { ResolvedSlice } from '$lib/authoring/stage/slice/slice-cut';
	import type { SectionInput } from '$lib/authoring/stage/slice/mesh-plane-section';
	import StageSliceLayer from './StageSliceLayer.svelte';
	import StageSectionSheet from './StageSectionSheet.svelte';
	import StageCutawayLayer from '../cutaway/StageCutawayLayer.svelte';
	import StageClipPlanes from './StageClipPlanes.svelte';
	import { onDestroy } from 'svelte';
	import { provideRenderResources } from '$lib/render/resources/render-resources';
	import { physicalGroundDatum } from '@portfolio/layout-core/geometry';
	import type { CompiledLayoutGeometry, OverheadSource } from '@portfolio/layout-core/geometry';
	import type { PlanEvaluation } from '@portfolio/layout-core/world';
import type { PaperVoid } from '../paper-plan';
	import type { RuntimeScene } from '@portfolio/project-model/scene';
	import type { ViewportEvaluation } from '@portfolio/camera-core/viewport';
	import { stageDisplayResponse, stageLensSample, worldPresentation } from '$lib/render/presentation/lens-camera';
	import VisitorLayoutShell from '$lib/visitor/VisitorLayoutShell.svelte';
	import type { ScenePickSource } from '$lib/authoring/scene/scene-pick-source';
	import type { StageGhostMesh } from '$lib/authoring/stage/stage-facade';
	import type { StageSelectionEntry } from '$lib/authoring/stage/semantic-selection';
	import { planSceneDrawn, planSceneFootprintsFor } from '$lib/authoring/scene/plan-scene-footprint';
import { liftRoomIdOf } from '../lift-room-id';
import { paperStageComposition, PAPER_GROUND_INK, STAGE_OVERLAY_LAYER } from '../paper-plan';
	import type { SceneReproduction } from '@portfolio/project-model/units';
import { workspaceRectFor } from '../stage-grid';
import { STAGE_DRAFTING_DEFAULTS, type StageDraftingState } from '../stage-drafting';
import { wallUnfold } from '$lib/authoring/layout/wall-unfold-store.svelte';
import StageCamera from './StageCamera.svelte';
import StageGrid from './StageGrid.svelte';
import StageMatGround from './StageMatGround.svelte';
	import StageArtworkGhost from './StageArtworkGhost.svelte';
	import type { ArtworkScope } from '$lib/render/artwork/artwork-scope';
	import type { TextureLoadScope } from '$lib/render/resources/texture-store';
	import type { SceneArtworkEntity } from '@portfolio/project-model/scene';
	import StageEntities from './StageEntities.svelte';
	import StyleOverlayBound from '$lib/render/StyleOverlayBound.svelte';
	import StageStudioMute from './StageStudioMute.svelte';
	import StageFormGhost from './StageFormGhost.svelte';
	import StagePrimitiveGhost from './StagePrimitiveGhost.svelte';
	import StagePaper from './StagePaper.svelte';
	import StageLiftLayer from './StageLiftLayer.svelte';
	import StageOpenSideLayer from './StageOpenSideLayer.svelte';
	import StageSelectionLayer from './StageSelectionLayer.svelte';
	import StageRepairLayer from './StageRepairLayer.svelte';
	import type { FinishOutcomeSink } from '$lib/render/resources/finish-outcome-sink';
	import { ghostSubjectOf, selectionBodiesOf } from './stage-selection-source';
	import { subjectWhollyHidden } from '../slice/slice-ghost';
	import StageWallDevelopment from './StageWallDevelopment.svelte';
	import StageRoomUnroll from './StageRoomUnroll.svelte';
	import { roomUnroll } from '$lib/authoring/layout/room-unroll-store.svelte';
	import StageWallPin from './StageWallPin.svelte';
	import StageCelestialDial from './StageCelestialDial.svelte';
	import type { CelestialDialModel } from '../../look/celestial-dial';
	import StageShadowTriggers from './StageShadowTriggers.svelte';
	import StagePerfBridge from './StagePerfBridge.svelte';
	import StageSnapshotRenderer from './StageSnapshotRenderer.svelte';
	import FinishTileRenderer from './FinishTileRenderer.svelte';
	import WorldEnvironment from '$lib/render/WorldEnvironment.svelte';
	import { STAGE_NEUTRAL_AMBIENT_INTENSITY, STAGE_NEUTRAL_DIRECTIONALS } from '$lib/render/stage-neutral-lighting';
	import { sunShadowKey, worldEnvironmentPlate } from '$lib/render/world-environment';
	import { createResolvedWorldEnvironment } from '$lib/render/resolved-world-environment.svelte';
	import { isGeographicSky, type SceneSkySource } from '@portfolio/project-model/units';
	import type { GridRect } from '../stage-grid';
	import {
		LIGHT_PREVIEW_CANDIDATE_ID,
		mergeLightPreview,
		type StageLightPreview
	} from '../stage-light-preview.svelte';
	function _ignoreRaycast(): void {}
	let {
		geometry,
		voids = [],
		sourceContentId,
		layoutRevision,
		scene,
		/** The session-only light preview merged into the rendered entity list. */
		lightPreview = null,
		evaluation,
		ghosts = [],
		modelUrls = null,
		modelPins = null,
		textureScope = null,
		textureRevision = 0,
		artworkScope = null,
		artworkGhost = null,
		artworkTrimPreview = null,
		onArtworkError,
		plan = null,
		planAppearance = 'paper',
		paperInk2d = PAPER_GROUND_INK,
		paperInk3d = PAPER_GROUND_INK,
		/** The one Grid/Snap view state; the grid is display-only. */
		drafting = STAGE_DRAFTING_DEFAULTS,
		/** Layout ∪ Scene datum bounds; Paper's grid draws a bounded sheet. */
		contentBounds = null,
		snapshotBounds = null,
		sky = null,
		acceptedSky = null,
		reproduction = undefined,
		framedViewport = null,
		/** The live candidate's extent; the sheet grows to include it. */
		datumMeters = 0,
		selection = null,
		selectionSet = [],
		hover = null,
		hoverTone = 'hover',
		proposals = [],
		scenePick,
		clusterMembers = () => [],
		/** The Stage's captured pointer ids, read before a renderer generation retires. */
		capturedPointers = null,
		/**
		 * Display-only session overlay: the Rooms a Lift reading has lifted. Preview
		 * is a separate Canvas and never passes it. `VisitorPreviewSurface` does not
		 * even mount this component.
		 */
		liftedRoomIds = [],
		liftedRegionIds = [],
		/** The overheads a Lift reading lifts, as Layout names them (display-only). */
		liftSources = [],
		dial = null,
		/** The live Height Sheet height, or null in Experience. */
		heightMeters = null,
		/** Shown while the Sheet is active (plus its one-second tail). */
		heightPlaneVisible = false,
		unfoldPinHovered = false,
		unfoldPinActive = false,
		unfoldAnchorPin = null,
		resolvedSlice = null,
		presentedSection = null,
		sliceDraft = null,
		cutawayWallIds = [],
		cutawayStubTopY = null,
		alignHiddenWallIds = [],
		onCutawayFailure,
		studio = null,
		onFinishOutcome,
		repairAffectedTargets
	}: {
		geometry: CompiledLayoutGeometry;
		/** ML10 authored openings, compiled to world rings and spans for Paper. */
		voids?: readonly PaperVoid[];
		sourceContentId: string;
		layoutRevision: string;
		scene: RuntimeScene;
		lightPreview?: StageLightPreview | null;
		evaluation: ViewportEvaluation | null;
		/** Adapter-proposed poses, drawn here by the one Canvas. */
		ghosts?: readonly StageGhostMesh[];
		/** Resolved approved creator-model bytes and pin hashes, owned by the route's session. */
		modelUrls?: ReadonlyMap<string, string> | null;
		modelPins?: ReadonlyMap<string, string> | null;
		/** The route's authenticated project texture scope (S4b). */
		textureScope?: TextureLoadScope | null;
		/** Bumped by a targeted texture Retry. */
		textureRevision?: number;
		artworkScope?: ArtworkScope | null;
		artworkGhost?: SceneArtworkEntity | null;
		artworkTrimPreview?: SceneArtworkEntity | null;
		onArtworkError?: (message: string) => void;
		/** The facade's retained Plan: the drawing and the hit path share this object. */
		plan?: PlanEvaluation | null;
		/** PLATE's app preference; Paper is the default. */
		planAppearance?: 'paper' | 'shaded';
		/** The viewer's per-view Paper tones (⚙ view preferences, never authored). */
		paperInk2d?: string;
		paperInk3d?: string;
		/** Grid/Snap view state. It is never a pick source or a Camera mode. */
		drafting?: StageDraftingState;
		/** Layout ∪ Scene datum bounds for Paper's bounded sheet. */
		contentBounds?: GridRect | null;
		/** Layout ∪ Scene world bounds for the snapshot host's depth range. */
		snapshotBounds?: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] } | null;
		/** The Sky the Stage shows; `null` is Paper (and is what editing on Paper passes). */
		sky?: SceneSkySource | null;
		acceptedSky?: SceneSkySource | null;
		/** The display response the World shows now: the accepted recipe or its live preview. */
		reproduction?: SceneReproduction | undefined;
		/** A Look-through capture frame in Stage-local CSS; null draws the whole Stage. */
		framedViewport?: { readonly left: number; readonly top: number; readonly width: number; readonly height: number } | null;
		/** The level datum the mat ground sits at. */
		datumMeters?: number;
		/** Canonical primary selection and pointer hover; ink is Stage-owned. */
		selection?: StageSelectionEntry | null;
		selectionSet?: readonly StageSelectionEntry[];
		hover?: StageSelectionEntry | null;
		/** The armed Eraser draws its winner in red dashes instead of hover. */
		hoverTone?: 'hover' | 'erase' | 'paint';
		/** Finish Card reach proposals, inked in cobalt beside the selection. */
		proposals?: readonly StageSelectionEntry[];
		dial?: CelestialDialModel | null;
		scenePick: ScenePickSource;
		/** A Scene group's own member ids: one group selection marks every member. */
		clusterMembers?: (clusterId: string) => readonly string[];
		capturedPointers?: (() => readonly number[]) | null;
		liftedRoomIds?: readonly string[];
		liftedRegionIds?: readonly string[];
		liftSources?: readonly OverheadSource[];
		heightMeters?: number | null;
		heightPlaneVisible?: boolean;
		/** The sheet pin is hovered or being dragged; the route owns both. */
		unfoldPinHovered?: boolean;
		unfoldPinActive?: boolean;
		/** The idle pin shown on a selected curved Wall, before Unroll. */
		unfoldAnchorPin?: readonly [number, number, number] | null;
		/**
		 * The live Slice reading, or null. The Canvas owns the one clip instance and
		 * applies this to it; Preview is a separate Canvas and never passes it.
		 */
		resolvedSlice?: ResolvedSlice | null;
		/** The presented Section (3d reading); its sheet replaces the Slice ink. */
		presentedSection?: import('../section/section-resolved').PresentedSection | null;
		/** The live drawn proposal, before it commits to the reading. */
		sliceDraft?: { readonly start: readonly [number, number, number]; readonly end: readonly [number, number, number] } | null;
		/**
		 * The effective cut set and stub height. Display-only session state: Preview
		 * is a separate Canvas that never passes them, so a release is as built.
		 */
		cutawayWallIds?: readonly string[];
		cutawayStubTopY?: number | null;
		/**
		 * Wall Align: the Walls in front of the faced side, hidden for the
		 * session so nothing covers the surface being aligned. Display-only, never authored.
		 */
		alignHiddenWallIds?: readonly string[];
		/** Walls whose cap component failed; the route closes them to whole (D12). */
		onCutawayFailure?: (wallIds: readonly string[]) => void;
		/**
		 * Object Studio's display posture, or null. `mat` draws only the scoped root on the
		 * bare mat (the Layout shell and every other entity are unmounted, so they cannot
		 * be hit); `world` keeps the room drawn but quiet. Display only: the pick scope is
		 * set separately on the facade, and nothing here writes source.
		 */
		studio?: { readonly rootId: string | null; readonly context: 'world' | 'mat' } | null;
		/** Optional Stage-only sink for sampled Finish view outcomes. */
		onFinishOutcome?: FinishOutcomeSink;
		/** Union of open appearance issues' affected target keys. */
		repairAffectedTargets?: ReadonlySet<string>;
	} = $props();

	const stageClip = setStageClip(createStageClip());
	const resources = provideRenderResources({
		spatialSkylight: true,
		clippingPlanes: stageClip.planes as Plane[],
		clipMasks: (cutaway) => stageClip.clipMasks(cutaway)
	});
	onDestroy(() => resources.dispose());
	const ghostSubject = $derived.by(() => {
		// A representation rebuild changes the drawn body without changing the object, so
		// the bake follows the revisions as well as the selection. Without these reads the
		// cached subject kept an outdated pose or classification after an edit.
		layoutRevision;
		sceneRootRevision;
		entityRenderRevision;
		if (selection === null || selection === undefined) return null;
		// A Scene group owns its members' bodies: the ghost of a selected group is
		// the union of the member bodies, never a bodyless group id.
		const objects = selectionBodiesOf(scenePick, selection, clusterMembers);
		if (objects.length === 0) return null;
		const subject = ghostSubjectOf(objects);
		return subject === null ? null : { objects, subject };
	});
	/**
	 * Classification only. It reads `ghostSubject` (cached by Svelte against the
	 * selection and the drawn geometry), so a Sheet step re-runs one triangle test over
	 * the already-baked buffers instead of baking the subject again.
	 */
	const sliceGhostSelection = $derived.by((): readonly Object3D[] | null => {
		const cut = resolvedSlice ?? null;
		const subject = ghostSubject;
		if (cut === null || subject === null) return null;
		return subjectWhollyHidden(cut, subject.subject) ? subject.objects : null;
	});
	/** The selected Layout identity, for the section's gold edge (plan test 4). */
	const sliceSelectedIdentity = $derived(
		selection !== null &&
			selection !== undefined &&
			selection.reference.domain === 'layout' &&
			selection.reference.subject.kind !== 'room'
			? `${selection.reference.subject.kind}:${selection.reference.subject.id}`
			: null
	);
	/** The drawn meshes, as the caps section them; a mount or an edit is a new read. */
	const sectionInputs = $derived.by((): readonly SectionInput[] => {
		layoutRevision;
		sceneRootRevision;
		entityRenderRevision;
		return scenePick.sectionSources();
	});

	/** One footprint projection per accepted Scene snapshot, shared with the hit path. */
	const footprints = $derived(planSceneFootprintsFor(scene, scene.modelFootprints));
	/**
	 * The editor shell's one merge point for the session-only light preview: an
	 * overridden light is replaced by its preview value and a placement candidate
	 * is appended under a reserved id. Visitor entities and entity renderers are
	 * unchanged, and the accepted `scene` object is never mutated.
	 */
	const renderScene = $derived(mergeLightPreview(scene, lightPreview));
	// A live Artwork manipulation draws one opaque ghost; the accepted body is
	const entityScene = $derived(
		artworkGhost === null || !renderScene.entities.some((entity) => entity.id === artworkGhost.id)
			? renderScene
			: { ...renderScene, entities: renderScene.entities.filter((entity) => entity.id !== artworkGhost.id) }
	);
	const trimScene = $derived(artworkTrimPreview === null ? entityScene : {
		...entityScene,
		entities: entityScene.entities.map((entry) => entry.id === artworkTrimPreview?.id ? artworkTrimPreview : entry),
	});
	let layoutGroup = $state.raw<Object3D | null>(null);
	const matStudio = $derived(studio?.context === 'mat');
	const drawnScene = $derived(
		matStudio
			? { ...trimScene, entities: trimScene.entities.filter((entity) => entity.id === studio?.rootId) }
			: trimScene
	);
	const paperComposition = $derived(
		paperStageComposition({ evaluation, appearance: planAppearance, framed: framedViewport !== null, hasPlan: plan !== null })
	);
	/** The display sheet owns the canonical body while a Wall is unfolded. */
	const unfoldedWallId = $derived(wallUnfold.state?.wallId ?? null);
	/** The Room strip owns its boundary Walls' canonical bodies while it is open. */
	const roomUnrollWallIds = $derived(roomUnroll.state?.strip.wallIds ?? []);
	/**
	 * A lifted overhead is selected through its Room, so the Lift ink reads the same
	 * subject a floor click selects. No ceiling-specific selection exists in Lift.
	 */
	const liftSelectedRoomId = $derived(liftRoomIdOf(selection));
	const liftHoveredRoomId = $derived(liftRoomIdOf(hover));
	/** The compiled virtual boundaries the open-side ink draws; no authored re-composition. */
	const openSideSources = $derived(
		geometry.rooms
			.filter((room) => (room.openSides?.length ?? 0) > 0)
			.map((room) => ({
				roomId: room.roomId,
				elevation: room.floorElevation,
				edges: room.openSides ?? []
			}))
	);
	const paperReveal = $derived(paperComposition.reveal);
	const paperVisible = $derived(paperComposition.visible);
	const paperCovers = $derived(paperComposition.covers);
	const matVisible = $derived(!paperCovers);
	/** Stable per Plan reading: an inline predicate would rebuild the Paper drawing every frame. */
	const footprintMounted = $derived(planSceneDrawn(plan, geometry, scene, scenePick));
	/**
	 * The quiet cut-plane cue: a neutral sheet at `datum + height`, spanning
	 * the Layout bounds. It is drawn only while the Sheet is active, carries no
	 * depth write and is never a pick root; it is not the future Slice's yellow
	 * inspection or cut-away.
	 */
	const heightPlane = $derived.by(() => {
		if (!heightPlaneVisible || heightMeters === null || geometry.bounds === null) return null;
		const { min, max } = geometry.bounds;
		return {
			center: [
				(min[0] + max[0]) / 2,
				datumMeters + heightMeters,
				(min[2] + max[2]) / 2
			] as [number, number, number],
			size: [Math.max(0.1, max[0] - min[0]), Math.max(0.1, max[2] - min[2])] as [number, number]
		};
	});
	// Both readings and appearances honor the same Grid toggle.
	const gridVisible = $derived(drafting.grid && framedViewport === null);

	// Runs after the accepted props update, before Threlte submits the next frame.
	$effect(() => {
		geometry;
		perfMark('stage:source-ready', { sourceContentId });
	});
	$effect(() => scenePick.setSource(scene));
	let formRenderRevision = $state(0);
	function formRendererReady(): void {
		formRenderRevision += 1;
		entityRenderRevision += 1;
		scenePick.refresh();
	}
	/** A Scene root or lazy body arriving or leaving changes what Paper may draw. */
	let sceneRootRevision = $state(0);
	const environmentShown = $derived(sky !== null && (isGeographicSky(sky) || sky.preset !== 'studio') && !paperCovers); const exposureHold = $derived(scene.environment?.exposureHold);
	/** Its light follows a geographic Sky while the hour is dragged; another preview waits for its acceptance. */
	const skyDragged = $derived(environmentShown && sky !== acceptedSky && isGeographicSky(sky) && isGeographicSky(acceptedSky));
	/** The one resolved environment the ground, plate, background, view gain and snapshots read: one product and one exposure while a geographic edit evaluates. */
	const resolvedEnvironment = createResolvedWorldEnvironment({ sky: () => (environmentShown ? sky : null), exposureHold: () => exposureHold, previewing: () => skyDragged });
	/** Calibrated unless a World is shown and a recipe is chosen. */
	const displayResponse = $derived(stageDisplayResponse(scene, reproduction, environmentShown && studio === null));
	const lensState = $derived({ presentation: worldPresentation(scene, environmentShown && studio === null), lens: stageLensSample(evaluation) });

	const workspace = $derived(workspaceRectFor(contentBounds));
	const shadowBounds = $derived({
		min: [workspace.minX, Math.min(datumMeters, snapshotBounds?.min[1] ?? datumMeters), workspace.minZ] as const,
		max: [workspace.maxX, Math.max(datumMeters, snapshotBounds?.max[1] ?? datumMeters), workspace.maxZ] as const
	});
	let entityRenderRevision = $state(0);
	/** A model/form renderer has mounted geometry for already-registered roots. */
	function entityRendererReady(): void {
		entityRenderRevision += 1;
		scenePick.refresh();
	}
	const registerSceneRoot: typeof scenePick.register = (id, root, acceptHit) => {
		const unregister = scenePick.register(id, root, acceptHit);
		sceneRootRevision += 1;
		// A primitive mounts in the same render as its root; a model's fallback can
		// still mount on the next frame. Ask once more after children settle.
		const frame = requestAnimationFrame(() => {
			sceneRootRevision += 1;
			scenePick.refresh();
		});
		return () => {
			cancelAnimationFrame(frame);
			unregister();
			sceneRootRevision += 1;
		};
	};
</script>

<CanvasHost surface="stage" {capturedPointers} response={displayResponse} inkLayer={STAGE_OVERLAY_LAYER} presentation={lensState.presentation} lens={lensState.lens}>
	{#snippet children()}
	<WorldReflectionScope layout={geometry} sky={environmentShown && studio === null ? acceptedSky : null} {exposureHold} publication={resolvedEnvironment.publication} previewing={(sky !== acceptedSky && !skyDragged) || artworkGhost !== null || artworkTrimPreview !== null} drawnOnly={ghosts.length > 0} draftSky={resolvedEnvironment.draft} transfer>
	<StagePerfBridge />
	<!-- The one writer of the shared planes, and the frame request that follows. -->
	<StageClipPlanes clip={stageClip} reading={resolvedSlice ?? null} />
	<!--
		PLATE's two Paper materials: the light vellum while Paper draws, the dark cutting
		mat for the model, applied by the Camera's appearance realizer. No fog: the mat is
		a measured ground, not an atmospheric room.
	-->
	{#if environmentShown}
		<!-- The World's environment replaces the neutral lights, and the mat outside the plate. -->
		<WorldEnvironment {sky} fog={scene.fog} {exposureHold} environment={resolvedEnvironment} bounds={snapshotBounds} {shadowBounds} groundY={physicalGroundDatum(geometry)} flatGround />
	{:else}
		<T.AmbientLight intensity={STAGE_NEUTRAL_AMBIENT_INTENSITY} />
		<!-- Neutral illumination only: a cast shadow comes from an authored light. -->
		{#each STAGE_NEUTRAL_DIRECTIONALS as neutral (neutral.position.join(','))}
			<T.DirectionalLight position={[...neutral.position]} intensity={neutral.intensity} />
		{/each}
	{/if}
	<StageCamera {evaluation} paperVisible={paperCovers} paperInk={paperInk2d} frameViewport={framedViewport} worldOnly={framedViewport !== null} environmentSky={environmentShown} />
	{#if evaluation !== null && matVisible}
		<!--
			The mat ground and its per-pixel grid: world-anchored, occluded by walls,
			never a registered pick root. Under an environment the bounded plate and
			its grid stay; the environment's ground and horizon replace the mat around it.
		-->
		<StageMatGround
			{evaluation}
			datumMeters={physicalGroundDatum(geometry)}
			{gridVisible}
			{contentBounds}
			plateInk={paperInk3d}
			litPlate={environmentShown ? worldEnvironmentPlate(resolvedEnvironment.look, { bounds: snapshotBounds, shadowBounds, groundY: physicalGroundDatum(geometry), flatGround: true }) : null}
		/>
	{/if}
	{#if heightPlane !== null && !paperVisible && framedViewport === null && resolvedSlice === null}
		<!-- A quiet neutral tint at the cut, never yellow or gold and never picked. -->
		<T.Mesh
			position={heightPlane.center}
			rotation={[-Math.PI / 2, 0, 0]}
			renderOrder={1}
		>
			<T.PlaneGeometry args={heightPlane.size} />
			<T.MeshBasicMaterial fog={false} color={0xf3f4ee} transparent opacity={0.12} depthWrite={false} />
		</T.Mesh>
	{/if}
	<!--
		The Stage's shadow maps are rendered when their own
		dependencies change, not on every frame. Mounted inside this one Canvas
		because it owns this renderer's shadow map; see the component for the full
		trigger contract.
	-->
	<!-- The preview projection is a shadow trigger too: an overridden or candidate
		light must move its cast shadow with its illumination. -->
	{#if dial}<StageCelestialDial {dial} />{/if}
	<StageShadowTriggers sunKey={sunShadowKey(resolvedEnvironment.look, { bounds: snapshotBounds, shadowBounds, groundY: physicalGroundDatum(geometry), flatGround: true })} {geometry} {scene} {lightPreview} {modelUrls} {formRenderRevision} />
	{#if !matStudio}
	<T.Group oncreate={(group) => {
		layoutGroup = group;
		const release = scenePick.registerLayout(group);
		return () => { if (layoutGroup === group) layoutGroup = null; release?.(); };
	}}>
		<!-- The mat is the Stage's ground; the visitor plinth would show through it. -->
		<VisitorLayoutShell {geometry} {scene} textureScope={textureScope} plinth={false} doorFrames={false}
			{textureRevision}
			treatment={scene.environment?.treatment}
			hiddenWallIds={[
				...(unfoldedWallId === null ? [] : [unfoldedWallId]),
				...roomUnrollWallIds,
				...alignHiddenWallIds
			]}
			{liftedRoomIds}
			{liftedRegionIds}
			{cutawayWallIds}
			{onFinishOutcome}
			onIdentity={scenePick.registerLayoutIdentity} />
	</T.Group>
	{/if}
	<StyleOverlayBound {geometry} {scene} {modelUrls} {modelPins} surface="stage" />
	<!-- The unfolded Wall's body: a Canvas child, never a pick root. -->
	<StageWallDevelopment {geometry} {datumMeters} {layoutRevision}
		selected={selection?.reference.domain === 'layout' && selection.reference.subject.kind === 'wall' &&
			selection.reference.subject.id === unfoldedWallId}
		pinHovered={unfoldPinHovered}
		pinActive={unfoldPinActive} />
	<!-- The Room strip: one developed band for a Space's boundary Walls. It is a
		Canvas child, not a second scene, and never a registered pick root. -->
	<StageRoomUnroll {geometry}
		selectedWallId={selection?.reference.domain === 'layout' && selection.reference.subject.kind === 'wall'
			? selection.reference.subject.id
			: null} />
	{#if unfoldedWallId === null && unfoldAnchorPin !== null}
		<StageWallPin position={unfoldAnchorPin} hovered={unfoldPinHovered} active={unfoldPinActive} />
	{/if}
	{#if artworkGhost !== null}
		<StageArtworkGhost entity={artworkGhost} scope={artworkScope} onError={onArtworkError} />
	{/if}
	{#if studio?.context === 'world'}
		<StageStudioMute
			{scenePick}
			entityIds={entityScene.entities.map((entity) => entity.id)}
			scopedId={studio.rootId}
			contextRoots={layoutGroup === null ? [] : [layoutGroup]}
			revision={`${layoutRevision}:${sceneRootRevision + entityRenderRevision}`}
		/>
	{/if}
	<StageEntities
		{textureScope}
		{textureRevision}
		{artworkScope}
		{onArtworkError}
		{scenePick}
		scene={drawnScene}
		{modelUrls}
		{onFinishOutcome}
		includeLights={sky !== null}
		onFormRendererReady={formRendererReady}
		onEntityRenderable={entityRendererReady}
		onEntityRoot={(id, root, acceptHit) =>
			id === LIGHT_PREVIEW_CANDIDATE_ID ? () => {} : registerSceneRoot(id, root, (hit) => artworkTrimPreview?.id !== id && (acceptHit?.(hit) ?? true))}
	/>
	{#if paperReveal !== null && gridVisible}
		<StageGrid {evaluation} {datumMeters} {contentBounds} fade={paperReveal.sheet} />
	{/if}
	{#if framedViewport === null && paperReveal !== null && plan !== null && evaluation !== null}
		<!-- Paper's drawing shares the same Plan and Scene footprints as the pick providers. -->
		<StagePaper
			{plan}
			compiled={geometry}
			{voids}
			{footprints}
			width={evaluation.rect.width}
			height={evaluation.rect.height}
			reveal={paperReveal}
			isFootprintMounted={footprintMounted}
			{resolvedSlice}
			{datumMeters}
			{selection}
			{selectionSet}
			{hover}
			{hoverTone}
			{clusterMembers}
			revision={sceneRootRevision + entityRenderRevision}
		/>
	{/if}
	{#if !paperVisible}
		{#if framedViewport === null}
		<!--
			Selection and hover ink on the mat: the same accepted meshes, gold for the
			selected identity and quiet neutral for hover. It is a Canvas child, never a
			pick root, and lives on the Stage overlay layer so raycasting cannot hit it.
			Paper re-strokes the same identity on the drawing instead; the two never run
			together, and neither writes `Object3D.visible` for appearance.
		-->
		<StageSelectionLayer
			eye={evaluation ? [evaluation.inverseViewMatrix[12]!, evaluation.inverseViewMatrix[13]!, evaluation.inverseViewMatrix[14]!] : [0, 10, 10]}
			{cutawayWallIds}
			{selection}
			{selectionSet}
			{hover}
			{hoverTone}
			{proposals}
			{geometry}
			{scenePick}
			{clusterMembers}
			width={evaluation?.rect.width ?? 1}
			height={evaluation?.rect.height ?? 1}
			fade={1 - (paperReveal?.sheet ?? 0)}
			unclippedSelection={sliceGhostSelection !== null}
		/>
		{#if repairAffectedTargets && repairAffectedTargets.size > 0}
			<StageRepairLayer
				affectedTargets={repairAffectedTargets}
				{scenePick}
				revision={`${layoutRevision}:${sceneRootRevision + entityRenderRevision}`}
			/>
		{/if}
		{/if}
	{/if}
	{#if !paperVisible && framedViewport === null}
		{#if presentedSection === null}
			<StageSliceLayer
				resolved={resolvedSlice ?? null}
				inputs={sectionInputs}
				bounds={geometry.bounds ?? null}
				revision={`${layoutRevision}:${sceneRootRevision + entityRenderRevision}`}
				ghostSelection={sliceGhostSelection}
				selectedIdentity={sliceSelectedIdentity}
				width={evaluation?.rect.width ?? 0}
				height={evaluation?.rect.height ?? 0}
				draft={sliceDraft}
			/>
		{:else}
			<!-- The Section's own sheet: opaque vellum, Paper ink and its marks. -->
			<StageSectionSheet
				presented={presentedSection}
				{selection}
				{hover}
				width={evaluation?.rect.width ?? 0}
				height={evaluation?.rect.height ?? 0}
			/>
		{/if}
		<!-- Cutaway ink: stub top and paper caps; overlay layer, never a pick root. -->
		<StageCutawayLayer
			wallIds={cutawayWallIds}
			stubTopY={cutawayStubTopY}
			junctions={geometry.junctions ?? []}
			walls={geometry.walls ?? []}
			floors={geometry.floors}
			inputs={sectionInputs}
			revision={`${layoutRevision}:${sceneRootRevision + entityRenderRevision}`}
			sliceCutY={resolvedSlice?.kind === 'level' ? resolvedSlice.cutY : null}
			width={evaluation?.rect.width ?? 0}
			height={evaluation?.rect.height ?? 0}
			onFailure={onCutawayFailure}
		/>
	{/if}
	{#if framedViewport === null && evaluation !== null}
		<!-- Lifted overheads' dashed outlines and the selected ghost; overlay ink. -->
		<StageLiftLayer
			sources={liftSources}
			selectedRoomId={liftSelectedRoomId}
			hoveredRoomId={liftHoveredRoomId}
			width={evaluation.rect.width}
			height={evaluation.rect.height}
			reading={evaluation.renderedReading}
		/>
		<!--
			Open sides are dashed in Plan and, in 3D, only for the selected Space.
			They are virtual boundaries: editor ink, never a pick root.
		-->
		<StageOpenSideLayer
			sources={openSideSources}
			selectedRoomId={liftSelectedRoomId}
			width={evaluation.rect.width}
			height={evaluation.rect.height}
			reading={evaluation.renderedReading}
		/>
	{/if}
	<!-- Proposed-pose ghosts: one more child of the same Canvas, never a second scene. -->
	{#if framedViewport === null && !paperVisible}
		{#each ghosts as ghost (ghost.id)}
			{#if ghost.shape.kind === 'form'}
				<StageFormGhost
					metersPerCssPixel={evaluation?.targetPlaneMetersPerCssPixel ?? 0.01}
					form={ghost.shape.form}
					position={ghost.center}
					yaw={ghost.yaw} rotation={ghost.rotation}
					treatment={ghost.treatment}
				/>
			{:else}
				<StagePrimitiveGhost metersPerCssPixel={evaluation?.targetPlaneMetersPerCssPixel ?? 0.01} ghost={{ ...ghost, shape: ghost.shape }} />
			{/if}
		{/each}
	{/if}
	<!-- The Experience snapshot host: the same renderer, an offscreen target and the Camera-evaluated View pose; it draws only when a visible slot asks. -->
	<StageSnapshotRenderer
		revision={sceneRootRevision + entityRenderRevision}
		bounds={snapshotBounds}
		environment={environmentShown && sky ? JSON.stringify(sky) : 'paper'}
		response={displayResponse} viewGain={resolvedEnvironment.look?.kind === 'geographic' ? resolvedEnvironment.look.gain : 1}
	/>
	<!-- The Finish picture host: the inspection host on this renderer, drawing only when a shelf asks. -->
	<FinishTileRenderer />
	</WorldReflectionScope>
	{/snippet}
</CanvasHost>
