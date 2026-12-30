<script lang="ts">
	/**
	 * G4 Stage 6b WS0 · mounted exhibition World.
	 *
	 * Mounts the real production Stage surface (`StageCanvas`) and detached
	 * Preview surface (`VisitorPreviewSurface`, no-Experience public path)
	 * side by side. Each surface owns its own `<CanvasHost>`, renderer
	 * generation and World reflection scope; this component supplies only the
	 * admitted source and the Stage's ViewportEvaluation.
	 *
	 * Poses and source replacement are driven through exports so the runner
	 * exercises accepted-source swaps on the same mounted surfaces (the real
	 * wrong-epoch journey) rather than remounting.
	 */
	import { physicalGroundDatum } from '@portfolio/layout-core/geometry';
	import {
		createLayoutDocumentCompileSession,
		type LayoutBounds3,
	} from '@portfolio/layout-core/geometry';
	import { admitSource } from '$lib/authoring/stage/source-admission';
	import { createScenePickSource } from '$lib/authoring/scene/scene-pick-source';
	import StageCanvas from '$lib/authoring/stage/shell/StageCanvas.svelte';
	import VisitorPreviewSurface from '$lib/visitor/VisitorPreviewSurface.svelte';
	import {
		prepareUnitRuntime,
		prepareValidatedUnitRuntime,
		validateProjectEnvelope,
		type ProjectEnvelope,
		type SceneSkySource,
	} from '@portfolio/project-model/units';
	import type { NavigationGraph, RuntimeScene } from '@portfolio/project-model/scene';
	import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
	import type { ViewportEvaluation } from '@portfolio/camera-core/viewport';
	import { createArtworkScope } from '$lib/render/artwork/artwork-scope';
	import {
		EXHIBITION_ARTWORK,
		EXHIBITION_POSES,
		exhibitionEnvelope,
		exhibitionEvaluation,
		exhibitionInstant,
		type ExhibitionWorldOptions,
	} from './exhibition';

	const PANE = { width: 960, height: 600 } as const;

	type LoadOptions = ExhibitionWorldOptions & {
		/** An accepted edit of the source on screen, as the Stage's own host admits it. */
		readonly edit?: boolean;
	};
	const compileSession = createLayoutDocumentCompileSession();
	type PoseSpec = { readonly eye: readonly [number, number, number]; readonly target: readonly [number, number, number]; readonly fov: number };
	type Source = {
		readonly envelope: ProjectEnvelope;
		readonly runtime: ReturnType<typeof prepareUnitRuntime> & { kind: 'ready' };
		readonly sourceContentId: string;
		readonly generationId: string;
		readonly revisionId: string;
		readonly geometry: CompiledLayoutGeometry;
		readonly scene: RuntimeScene;
		readonly graph: NavigationGraph;
		readonly sky: SceneSkySource | null;
	};

	let source = $state.raw<Source | null>(null);
	let evaluation = $state.raw<ViewportEvaluation | null>(null);
	let pose = $state.raw<PoseSpec>(EXHIBITION_POSES.gallery);
	let evaluationGeneration = 0;
	let loadCount = 0;
	let preview = $state(true);
	/** One view at a time, as in the product: the Stage unmounts and the Preview pauses. */
	let turn = $state<'both' | 'stage' | 'preview'>('both');
	let lastError = $state<string | null>(null);
	const scenePick = createScenePickSource();
	const resolveTexture = () => null;

	const artworkBytes = Uint8Array.from(atob(EXHIBITION_ARTWORK.base64), (char) => char.charCodeAt(0));
	const artworkScope = () =>
		createArtworkScope(async () => ({ bytes: artworkBytes, mime: EXHIBITION_ARTWORK.mime }));
	const stageArtwork = artworkScope();
	const previewArtwork = artworkScope();
	// Decode once before the first mount, so the image never arrives as a second epoch.
	const artworkReady = Promise.all(
		[stageArtwork, previewArtwork].map((scope) => scope.acquire(EXHIBITION_ARTWORK.source).ready),
	);

	const boundsRect = $derived.by(() => {
		const bounds: LayoutBounds3 | null = source?.geometry.bounds ?? null;
		if (bounds === null) return null;
		return { minX: bounds.min[0], maxX: bounds.max[0], minZ: bounds.min[2], maxZ: bounds.max[2] };
	});

	export async function load(options: LoadOptions = {}): Promise<unknown> {
		try {
			loadCount += 1;
			await artworkReady;
			const envelope = await exhibitionEnvelope({
				...options,
				revisionId: options.revisionId ?? `g4-stage-6b-mount-${loadCount}`,
				compact:
					options.compact ??
					(options.variant === 'ws2' ||
						options.variant === 'matteCourt' ||
						options.variant === 'ws8U' ||
						options.variant === 'ws8Dielectric'),
			});
			const previous = options.edit && source !== null ? source.runtime : null;
			const admitted = await admitSource(
				envelope,
				{ sessionEpoch: 'g4-stage-6b', acceptedRevision: envelope.acceptedRevision },
				{ compileSession, ...(previous ? { previousRuntime: previous } : {}) },
			);
			if (admitted.kind !== 'admitted') {
				throw new Error(`admission ${admitted.kind}: ${JSON.stringify(admitted).slice(0, 700)}`);
			}
			const validated = validateProjectEnvelope(envelope);
			if (!validated.success) throw new Error('runtime rejected: invalid-envelope');
			const runtime = previous
				? prepareValidatedUnitRuntime(validated, {}, compileSession, previous)
				: prepareUnitRuntime(envelope);
			if (runtime.kind !== 'ready') {
				throw new Error(`runtime ${runtime.kind}: ${JSON.stringify(runtime).slice(0, 700)}`);
			}
			const sky = runtime.runtimeScene.environment?.sky ?? null;
			preview = options.preview !== false;
			source = {
				envelope,
				runtime,
				sourceContentId: admitted.snapshot.sourceContentId,
				generationId: admitted.snapshot.compileGeneration ?? runtime.generationId,
				revisionId: envelope.acceptedRevision.revisionId,
				geometry: runtime.geometry,
				scene: runtime.runtimeScene,
				graph: runtime.graph,
				sky,
			};
			if (options.variant === 'ws2') pose = EXHIBITION_POSES.ws2;
			else if (options.variant === 'ws8U') pose = EXHIBITION_POSES.ws8U;
			else if (options.variant === 'ws8Dielectric') pose = EXHIBITION_POSES.ws8Dielectric;
			else if (options.variant === 'dynamic') { if (!options.edit) pose = EXHIBITION_POSES.dynamic; }
			else if (options.variant === 'matteCourt') pose = EXHIBITION_POSES.matteCourt;
			evaluationGeneration += 1;
			evaluation = exhibitionEvaluation(pose, PANE, evaluationGeneration);
			lastError = null;
			return info();
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
			throw error;
		}
	}

	export function setTurn(next: typeof turn): void {
		turn = next;
		if (next === 'preview') preview = true;
	}

	/** A pointer that the Stage has captured, as while something is dragged. */
	let held = $state(false);
	/** The Sky while its hour is dragged; the accepted one stays what it is. */
	let draft = $state.raw<SceneSkySource | null>(null);
	export function hold(next: boolean): void {
		held = next;
	}
	export function draftHour(localHour: number | null): void {
		const sky = source?.sky;
		draft =
			localHour === null || !sky || !('instant' in sky)
				? null
				: { ...sky, instant: exhibitionInstant(localHour) };
	}

	export function setPose(next: PoseSpec): unknown {
		pose = next;
		if (source === null) return null;
		evaluationGeneration += 1;
		evaluation = exhibitionEvaluation(next, PANE, evaluationGeneration);
		return { generation: evaluationGeneration };
	}

	export function setNamedPose(name: keyof typeof EXHIBITION_POSES): unknown {
		return setPose(EXHIBITION_POSES[name]);
	}

	export function info(): unknown {
		return {
			loaded: source !== null,
			loadCount,
			lastError,
			revisionId: source?.revisionId ?? null,
			sourceContentId: source?.sourceContentId ?? null,
			generationId: source?.generationId ?? null,
			entityIds: source ? source.scene.entities.map((entity) => entity.id) : [],
			geometry: source
				? {
						rooms: source.geometry.rooms.length,
						walls: source.geometry.walls.length,
						bounds: source.geometry.bounds,
					}
				: null,
			sky: source?.sky
				? {
						kind: 'site' in source.sky ? 'geographic' : 'preset',
						key: 'site' in source.sky ? JSON.stringify(source.sky.instant) : null,
					}
				: null,
			pose,
			evaluationGeneration,
		};
	}
</script>

<div class="exhibition-harness">
	<div class="pane pane-stage" data-pane="stage" data-ready={source !== null && evaluation !== null}>
		{#if source !== null && evaluation !== null && turn !== 'preview'}
			<StageCanvas
				geometry={source.geometry}
				layoutRevision={source.generationId}
				sourceContentId={source.sourceContentId}
				scene={source.scene}
				evaluation={evaluation}
				{scenePick}
				sky={draft ?? source.sky}
				acceptedSky={source.sky}
				capturedPointers={() => (held ? [1] : [])}
				snapshotBounds={source.geometry.bounds}
				contentBounds={boundsRect}
				datumMeters={physicalGroundDatum(source.geometry)}
				artworkScope={stageArtwork}
			/>
		{:else}
			<p class="waiting">Stage idle</p>
		{/if}
	</div>
	<div class="pane pane-preview" data-pane="preview" data-ready={source !== null && preview}>
		{#if source !== null && preview}
			<VisitorPreviewSurface
				scene={source.scene}
				sky={source.sky}
				geometry={source.geometry}
				graph={source.graph}
				{resolveTexture}
				artworkScope={previewArtwork}
				mode="preview"
				startMode="free"
				active={turn !== 'stage'}
				program={null}
			/>
		{:else}
			<p class="waiting">Preview idle</p>
		{/if}
	</div>
</div>

<style>
	:global(html),
	:global(body) {
		width: 100%;
		height: 100%;
		margin: 0;
		overflow: hidden;
		background: #14181c;
		font: 12px system-ui, sans-serif;
	}
	:global(#mount-root) {
		width: 100%;
		height: 100%;
	}
	.exhibition-harness {
		display: flex;
		width: 1920px;
		height: 600px;
	}
	.pane {
		position: relative;
		width: 960px;
		height: 600px;
		flex: 0 0 960px;
		overflow: hidden;
		background: #1c2228;
	}
	.waiting {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		margin: 0;
		color: #9aa6b2;
	}
</style>
