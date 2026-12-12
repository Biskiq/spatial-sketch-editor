<script lang="ts">
	/**
	 * D8c.1 probe surface — requalification revision.
	 *
	 * The real product rendering path: `CanvasHost` (the one r187 WebGPU/WebGL2
	 * renderer), the Canvas's material/geometry/light owner, the retained Layout
	 * shell and the retained Scene entity + light representations. Only the
	 * scenario is test-owned: two reference Worlds built through the real Layout
	 * planner, a model entity whose bytes are a probe GLB, and one ordinary
	 * Scene light.
	 */
	import { onMount } from 'svelte';
	import { T } from '@threlte/core';
	import type { PerspectiveCamera } from 'three';
	import {
		createEmptyUnitEnvelope,
		createEmptyUnitSceneDocument,
		prepareUnitRuntime,
		type UnitRuntimeReady
	} from '@portfolio/project-model/units';
	import { createEmptyWallFirstLayoutDocument, planWallChain } from '@portfolio/layout-core/wall';
	import { surfaceKey } from '@portfolio/layout-core/plan';
	import { shippedModelResourceEntry } from '@portfolio/project-model/scene-planning';
	import type { SceneEntity, SceneLightEntity, SceneSurfaceFinish } from '@portfolio/project-model/scene';
	import CanvasHost from '$lib/render/CanvasHost.svelte';
	import WorldEnvironment from '$lib/render/WorldEnvironment.svelte';
	import WorldReflectionScope from '$lib/render/WorldReflectionScope.svelte';
	import VisitorLayoutShell from '$lib/visitor/VisitorLayoutShell.svelte';
	import VisitorEntityGroups from '$lib/visitor/VisitorEntityGroups.svelte';
	import { provideRenderResources } from '$lib/render/resources/render-resources';
	import { sceneModelSupport } from '$lib/render/models/scene-model-support';
	import { getShippedModelByAssetId } from '$lib/visitor/shipped-static-registry';
	import Reporter from './Reporter.svelte';
	import { cameraFor, ceilingPanel, floorSlab, LIGHT_COLOR, modelEntity, p6PatchPoints, p6Receiver, poses, readScenario } from './config';
	import { markFailed, markModelDrawn, probe } from './probe-state';

	const resources = provideRenderResources();
	const search = new URLSearchParams(window.location.search);
	const scenario = readScenario(search);
	const pose = poses(scenario);
	const camera = cameraFor(scenario, pose);
	const patchPoints = scenario.p6 ? p6PatchPoints(scenario.world, pose.mount) : null;
	const bodyId = `probe-body-${scenario.candidate.id}`;
	const lightId = `probe-light-${scenario.candidate.id}`;
	// `source=shipped` exercises the actual visitor resolution path: the catalogue
	// asset id becomes the checked-in production URL. The default keeps Stage Q's
	// retained copy (the identical bytes) independent of the static tree.
	const shipped =
		scenario.source === 'shipped' && scenario.candidate.shippedAssetId !== undefined
			? getShippedModelByAssetId(scenario.candidate.shippedAssetId)
			: undefined;
	if (scenario.source === 'shipped' && !shipped?.productionFile) {
		throw new Error(`no shipped production file for ${scenario.candidate.id}`);
	}
	const modelUrl =
		shipped?.productionFile ??
		`/probe-models/${scenario.candidate.slug}/probe-${scenario.variant}.glb`;
	// P6: a shipped fixture is a catalogue entity, so its asset id is the one the
	// pinned draw-role manifest names. The retained D8 copies keep the probe id.
	const modelAssetId = shipped?.assetId ?? `probe-${scenario.candidate.slug}`;
	const modelUrls = new Map([[modelAssetId, modelUrl]]);
	probe.scenario = {
		candidate: scenario.candidate.id,
		world: scenario.world.id,
		variant: scenario.variant,
		source: scenario.source,
		modelUrl,
		state: scenario.state,
		view: scenario.view,
		anchor: scenario.anchorName,
		anchorNudge: scenario.anchorNudge,
		aim: scenario.aim,
		light: scenario.light,
		sky: scenario.sky.preset,
		ceiling: scenario.ceiling,
		floor: scenario.floor,
		paint: scenario.paint,
		bodyShadow: scenario.bodyShadow,
		shadowNear: scenario.shadowNear,
		noCast: scenario.noCast,
		mask: scenario.mask,
		mount: pose.mount,
		anchorWorld: pose.anchor,
		anchorLocal: pose.anchorLocal,
		bodyPosition: pose.bodyPosition,
		bodyRotation: pose.bodyRotation,
		camera
	};

	let runtime = $state.raw<UnitRuntimeReady | null>(null);
	let failure = $state<string | null>(null);
	let backend = $state<string | null>(null);
	let cameraRef = $state<PerspectiveCamera | undefined>(undefined);

	/** Every compiled Room and physical Wall id, collected from the runtime geometry. */
	function surfaceIds(geometry: unknown): { rooms: Set<string>; walls: Set<string> } {
		const rooms = new Set<string>();
		const walls = new Set<string>();
		const visit = (value: unknown, depth: number) => {
			if (depth > 6 || value === null || typeof value !== 'object') return;
			if (Array.isArray(value)) {
				for (const item of value) visit(item, depth + 1);
				return;
			}
			const record = value as Record<string, unknown>;
			if (typeof record.roomId === 'string' && Array.isArray(record.floorPolygon)) rooms.add(record.roomId);
			if (typeof record.wallId === 'string' && Array.isArray(record.sections)) walls.add(record.wallId);
			for (const child of Object.values(record)) visit(child, depth + 1);
		};
		visit(geometry, 0);
		return { rooms, walls };
	}

	function paintFinishes(geometry: unknown): SceneSurfaceFinish[] {
		const { rooms, walls } = surfaceIds(geometry);
		const finishes: SceneSurfaceFinish[] = [];
		for (const wallId of walls) {
			for (const side of ['left', 'right'] as const) {
				finishes.push({ surface: { kind: 'wall-side', wallId, side }, finish: { materialId: 'plaster-painted' } });
			}
		}
		for (const roomId of rooms) {
			finishes.push({ surface: { kind: 'room-lid', roomId }, finish: { materialId: 'plaster-painted' } });
			finishes.push({ surface: { kind: 'room-floor', roomId }, finish: { materialId: 'wood-oak-planks' } });
		}
		if (walls.size === 0 || rooms.size === 0) throw new Error('paint: no walls or rooms found in the geometry');
		// The codec admits only the normal order: sorted by surface identity.
		return finishes.sort((a, b) => {
			const left = surfaceKey(a.surface);
			const right = surfaceKey(b.surface);
			return left < right ? -1 : left > right ? 1 : 0;
		});
	}

	function lightEntity(): SceneLightEntity {
		const base = {
			kind: 'light' as const,
			id: lightId,
			name: `${scenario.candidate.label} emitter`,
			color: LIGHT_COLOR,
			intensity: scenario.state === 'off' ? 0 : scenario.light.intensity,
			...(scenario.light.range === null ? {} : { range: scenario.light.range }),
			castShadow: scenario.light.castShadow,
			position: [...pose.anchor] as [number, number, number],
			rotation: [...pose.lightRotation] as [number, number, number]
		};
		if (scenario.light.kind === 'spot') {
			return { ...base, light: 'spot', angle: scenario.light.angle, penumbra: scenario.light.penumbra };
		}
		return { ...base, light: 'point' };
	}

	onMount(() => {
		void (async () => {
			try {
				probe.status = 'preparing';
				const baseline = createEmptyWallFirstLayoutDocument();
				const planned = planWallChain({
					baseline,
					points: scenario.world.points,
					close: true,
					height: scenario.world.height,
					thickness: scenario.world.wallThickness,
					capture: { nonce: `d8c-${scenario.world.id}` },
					levelId: baseline.levels[0]!.id
				});
				if (planned.kind !== 'success') {
					throw new Error(`the ${scenario.world.label} World was refused: ${planned.rejection.code}`);
				}
				const fixtureGlow =
					shipped !== undefined && scenario.light.kind === 'point' && scenario.glow
						? { emitterId: lightId }
						: undefined;
				const resourcesUnit =
					shipped === undefined
						? undefined
						: { formatVersion: 10 as const, resources: [shippedModelResourceEntry(shipped.assetId)] };
				const clusters =
					fixtureGlow === undefined
						? []
						: [
								{
									id: `probe-cluster-${scenario.candidate.id}`,
									name: `${scenario.candidate.label} group`,
									memberIds: [bodyId, lightId]
								}
							];
				const scene = createEmptyUnitSceneDocument();
				const entities: SceneEntity[] = [
					...scenario.world.context,
					...(scenario.ceiling === 'panel' ? [ceilingPanel(scenario.world)] : []),
					...(scenario.floor === 'slab' ? [floorSlab(scenario.world)] : []),
					...(scenario.p6 ? [p6Receiver(scenario.world, pose.mount)] : []),
					modelEntity(scenario, pose, modelAssetId, fixtureGlow),
					lightEntity()
				];
				const projectId = `d8c-probe-${scenario.candidate.id}-${scenario.world.id}`;
				const envelope = await createEmptyUnitEnvelope({
					id: projectId,
					name: `D8c probe ${scenario.candidate.label}`,
					acceptedRevision: { projectId, revisionId: 'd8c-probe-1' },
					layout: planned.document,
					scene: { ...scene, entities, clusters },
					...(resourcesUnit === undefined ? {} : { resources: resourcesUnit })
				});
				let prepared = prepareUnitRuntime(envelope);
				if (prepared.kind !== 'ready') {
					throw new Error(`runtime refused: ${prepared.issues[0]?.message ?? prepared.reason}`);
				}
				if (scenario.paint) {
					const surfaceFinishes = paintFinishes(prepared.geometry);
					probe.scenario = { ...probe.scenario, paintedSurfaces: surfaceFinishes.length };
					const painted = await createEmptyUnitEnvelope({
						id: projectId,
						name: `D8c probe ${scenario.candidate.label}`,
						acceptedRevision: { projectId, revisionId: 'd8c-probe-1' },
						layout: planned.document,
						scene: { ...scene, entities, clusters, surfaceFinishes },
						...(resourcesUnit === undefined ? {} : { resources: resourcesUnit })
					});
					prepared = prepareUnitRuntime(painted);
					if (prepared.kind !== 'ready') {
						throw new Error(`painted runtime refused: ${prepared.issues[0]?.message ?? prepared.reason}`);
					}
				}
				runtime = prepared;
				probe.status = 'rendering';
			} catch (error) {
				failure = error instanceof Error ? error.message : String(error);
				markFailed(failure);
			}
		})();
	});

	$effect(() => {
		if (cameraRef === undefined) return;
		cameraRef.position.set(camera.position[0], camera.position[1], camera.position[2]);
		cameraRef.lookAt(camera.target[0], camera.target[1], camera.target[2]);
		cameraRef.fov = camera.fov;
		cameraRef.updateProjectionMatrix();
	});

	onMount(() => () => resources.dispose());
</script>

<section class="probe">
	<CanvasHost
		surface="preview"
		renderMode="always"
		onBackend={(value, generation) => {
			backend = value;
			probe.backend = value;
			probe.generation = generation;
		}}
	>
		{#snippet children()}
			<T.PerspectiveCamera bind:ref={cameraRef} makeDefault fov={camera.fov} near={0.03} far={200} />
			{#if runtime}
				<WorldReflectionScope layout={runtime.geometry} sky={scenario.sky}>
					<WorldEnvironment sky={scenario.sky} bounds={runtime.geometry.bounds ?? null} groundY={0} />
					<VisitorLayoutShell
						geometry={runtime.geometry}
						scene={scenario.paint ? runtime.runtimeScene : null}
						plinth={false}
						doorFrames={false}
					/>
					<VisitorEntityGroups
						scene={runtime.runtimeScene}
						modelSupport={sceneModelSupport}
						{modelUrls}
						includeLights={scenario.state === 'on'}
						onModelDrawn={markModelDrawn}
						onArtworkError={(message) => markFailed(message)}
					/>
					<Reporter
						{bodyId}
						{lightId}
						mount={scenario.candidate.mount}
						mountPoint={pose.mount}
						wallNormal={scenario.world.wallNormal}
						anchorWorld={pose.anchor}
						anchorLocal={pose.anchorLocal}
						mask={scenario.mask}
						bodyShadow={scenario.bodyShadow}
						shadowNear={scenario.shadowNear}
						noCast={scenario.noCast}
						{patchPoints}
					/>
				</WorldReflectionScope>
			{/if}
		{/snippet}
	</CanvasHost>
	{#if scenario.hud}
		<div class="hud">
			<strong>{scenario.candidate.label}</strong>
			<span>{scenario.world.label} · {scenario.state} · {scenario.variant} · {scenario.view}</span>
			<span>{backend ?? 'backend pending'}</span>
		</div>
	{/if}
	{#if failure}
		<div class="booting"><p>{failure}</p></div>
	{/if}
</section>

<style>
	.probe {
		position: relative;
		width: 100vw;
		height: 100vh;
		overflow: hidden;
		background: #000;
	}
	.hud {
		position: absolute;
		top: 10px;
		left: 10px;
		display: grid;
		gap: 1px;
		padding: 8px 11px;
		border-radius: 7px;
		background: rgb(255 255 255 / 82%);
		color: #11291f;
		font: 500 12px/1.35 system-ui, sans-serif;
	}
	.booting {
		position: absolute;
		inset: 0;
		display: grid;
		place-content: center;
		color: #fff;
		font: 500 13px/1.4 system-ui, sans-serif;
	}
</style>
