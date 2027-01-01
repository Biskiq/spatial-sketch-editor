<script lang="ts">
	/**
	 * G4 Stage 6b WS5 · mounted qualification World.
	 *
	 * Identical to WS0's `MountedExhibition.svelte`, plus a `metalCaustic`
	 * variant that removes artificial `range: 10` reach-cutoff on the gallery
	 * fixtures so G4 actively traces, reconstructs, solves coupled D1 and
	 * publishes on the real booted Stage and Preview canvases.
	 */
	import { physicalGroundDatum } from '@portfolio/layout-core/geometry';
	import type { LayoutBounds3 } from '@portfolio/layout-core/geometry';
	import {
		createEmptyWallFirstLayoutDocument,
		planWallChain,
		type LayoutDocument,
	} from '@portfolio/layout-core/wall';
	import { admitSource } from '$lib/authoring/stage/source-admission';
	import { createScenePickSource } from '$lib/authoring/scene/scene-pick-source';
	import StageCanvas from '$lib/authoring/stage/shell/StageCanvas.svelte';
	import VisitorPreviewSurface from '$lib/visitor/VisitorPreviewSurface.svelte';
	import {
		prepareUnitRuntime,
		type ProjectEnvelope,
		type SceneSkySource,
	} from '@portfolio/project-model/units';
	import type { NavigationGraph, RuntimeScene } from '@portfolio/project-model/scene';
	import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
	import type { ViewportEvaluation } from '@portfolio/camera-core/viewport';
	import {
		EXHIBITION_POSES,
		exhibitionEnvelope,
		exhibitionEvaluation,
		type ExhibitionVariant,
	} from '../g4-stage-6b/exhibition';

	const PANE = { width: 960, height: 600 } as const;

	type Ws5Variant = ExhibitionVariant | 'metalCaustic';
	type LoadOptions = {
		readonly variant?: Ws5Variant;
		readonly localHour?: number;
		readonly revisionId?: string;
	};
	type PoseSpec = {
		readonly eye: readonly [number, number, number];
		readonly target: readonly [number, number, number];
		readonly fov: number;
	};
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
	let preparedSwaps: Source[] = [];
	let evaluation = $state.raw<ViewportEvaluation | null>(null);
	let pose = $state.raw<PoseSpec>(EXHIBITION_POSES.gallery);
	let evaluationGeneration = 0;
	let loadCount = 0;
	let lastError = $state<string | null>(null);
	const scenePick = createScenePickSource();
	const resolveTexture = () => null;

	const boundsRect = $derived.by(() => {
		const bounds: LayoutBounds3 | null = source?.geometry.bounds ?? null;
		if (bounds === null) return null;
		return {
			minX: bounds.min[0],
			maxX: bounds.max[0],
			minZ: bounds.min[2],
			maxZ: bounds.max[2],
		};
	});

	async function buildWs5Envelope(options: LoadOptions): Promise<ProjectEnvelope> {
		const baseVariant: ExhibitionVariant =
			options.variant === 'metalCaustic' ? 'noDielectric' : (options.variant ?? 'full');
		const envelope = await exhibitionEnvelope({
			variant: baseVariant,
			localHour: options.localHour,
			revisionId: options.revisionId ?? `g4-ws5-mount-${loadCount}`,
		});
		if (options.variant !== 'metalCaustic') return envelope;
		// Build a clean single-room gallery layout (no interior T-junctions or
		// openings) + free-standing polished metal mirror + studio area panel light
		// (`studio-no-d1` route) so G4 traces, reconstructs, swaps via `installAtomic`,
		// and publishes (`published > 0`, `generationId !== null`).
		const levelId = 'level-ws5-studio';
		const shell = planWallChain({
			baseline: {
				...createEmptyWallFirstLayoutDocument(),
				levels: [{ id: levelId, name: 'Ground', elevation: 0 }],
			},
			levelId,
			points: [
				[0, 0],
				[14, 0],
				[14, 9],
				[0, 9],
			],
			height: 3.6,
			close: true,
			capture: {
				nonce: 'ws5-shell',
			},
		});
		if (shell.kind !== 'success')
			throw new Error(`ws5 shell refused: ${shell.kind}`);
		const singleRoomLayout: LayoutDocument = {
			...shell.document,
			regions: [
				{
					id: 'ws5-floor',
					levelId,
					role: 'floor',
					elevation: 0,
					thickness: 0.3,
					footprint: {
						kind: 'polygon',
						points: [
							[0, 0],
							[14, 0],
							[14, 9],
							[0, 9],
						],
					},
					form: { kind: 'flat' },
					intendedGaps: [],
				},
			],
		};
		const layoutUnit = envelope.units.layout;
		const sceneUnit = envelope.units.scene;
		const hourOffset = (options.localHour ?? 13) - 13;
		const mirrorEntities = sceneUnit.data.entities
			.filter((e) => e.id === 'exhibit-mirror-panel')
			.map((e) => ({
				...e,
				position: [7.0, 1.4, 3.0] as [number, number, number],
				// Physical geometry edit per swap so production reuse does not shortcut to gain-only relight.
				rotation: [0, 0.15 + hourOffset * 0.08, 0] as [number, number, number],
			}));
		const studioLight = {
			kind: 'light' as const,
			light: 'area' as const,
			id: 'ws5-studio-key',
			name: 'WS5 gallery area panel',
			color: '#fff4e0',
			width: 1.6,
			height: 0.8,
			flux: { unit: 'lm' as const, value: Math.round(4800 + hourOffset * 400) },
			castShadow: true,
			position: [7.0, 2.6, 5.0] as [number, number, number],
			rotation: [-Math.PI / 2, 0, 0] as [number, number, number],
		};
		return {
			...envelope,
			units: {
				...envelope.units,
				layout: {
					...layoutUnit,
					data: singleRoomLayout,
				},
				scene: {
					...sceneUnit,
					data: {
						...sceneUnit.data,
						environment: {},
						entities: [...mirrorEntities, studioLight],
					},
				},
			},
		};
	}

	export async function load(options: LoadOptions = {}): Promise<unknown> {
		try {
			loadCount += 1;
			const envelope = await buildWs5Envelope(options);
			const admitted = await admitSource(envelope, {
				sessionEpoch: 'g4-stage-6b-ws5',
				acceptedRevision: envelope.acceptedRevision,
			});
			if (admitted.kind !== 'admitted') {
				throw new Error(`admission ${admitted.kind}: ${JSON.stringify(admitted).slice(0, 700)}`);
			}
			const runtime = prepareUnitRuntime(envelope);
			if (runtime.kind !== 'ready') {
				throw new Error(`runtime ${runtime.kind}: ${JSON.stringify(runtime).slice(0, 700)}`);
			}
			const sky = runtime.runtimeScene.environment?.sky ?? null;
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
			evaluationGeneration += 1;
			evaluation = exhibitionEvaluation(pose, PANE, evaluationGeneration);
			lastError = null;
			return info();
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
			throw error;
		}
	}

	export function setPose(next: PoseSpec): unknown {
		pose = next;
		if (source === null) return null;
		evaluationGeneration += 1;
		evaluation = exhibitionEvaluation(next, PANE, evaluationGeneration);
		return { generation: evaluationGeneration };
	}

	export function setNamedPose(name: keyof typeof EXHIBITION_POSES): unknown {
		const next = EXHIBITION_POSES[name];
		if (!next) throw new Error(`unknown pose: ${String(name)}`);
		return setPose(next);
	}

	export async function prepareSwaps(hours: readonly number[] = [11, 12, 13, 14, 15, 16]): Promise<number> {
		preparedSwaps = [];
		for (let i = 0; i < hours.length; i++) {
			const envelope = await buildWs5Envelope({
				variant: 'metalCaustic',
				localHour: hours[i],
				revisionId: `ws5-swap-${i}-${Date.now()}`,
			});
			const admitted = await admitSource(envelope, {
				sessionEpoch: 'g4-stage-6b-ws5',
				acceptedRevision: envelope.acceptedRevision,
			});
			if (admitted.kind !== 'admitted') continue;
			const runtime = prepareUnitRuntime(envelope);
			if (runtime.kind !== 'ready') continue;
			preparedSwaps.push({
				envelope,
				runtime,
				sourceContentId: admitted.snapshot.sourceContentId,
				generationId: admitted.snapshot.compileGeneration ?? runtime.generationId,
				revisionId: envelope.acceptedRevision.revisionId,
				geometry: runtime.geometry,
				scene: runtime.runtimeScene,
				graph: runtime.graph,
				sky: runtime.runtimeScene.environment?.sky ?? null,
			});
		}
		return preparedSwaps.length;
	}

	export function swapPrepared(index: number): boolean {
		const next = preparedSwaps[index % Math.max(1, preparedSwaps.length)];
		if (!next) return false;
		source = next;
		evaluationGeneration += 1;
		evaluation = exhibitionEvaluation(pose, PANE, evaluationGeneration);
		return true;
	}

	export function info(): unknown {
		return {
			loaded: source !== null,
			loadCount,
			revisionId: source?.revisionId ?? null,
			sourceContentId: source?.sourceContentId ?? null,
			generationId: source?.generationId ?? null,
			evaluationGeneration,
			pose,
			lastError,
		};
	}
</script>

<div class="exhibition-harness" data-ws5-exhibition-loaded={source !== null ? '1' : '0'}>
	<div class="pane pane-stage" data-pane="stage" data-ready={source !== null && evaluation !== null}>
		{#if source !== null && evaluation !== null}
			<StageCanvas
				geometry={source.geometry}
				layoutRevision={source.generationId}
				sourceContentId={source.sourceContentId}
				scene={source.scene}
				evaluation={evaluation}
				{scenePick}
				sky={source.sky}
				acceptedSky={source.sky}
				snapshotBounds={source.geometry.bounds}
				contentBounds={boundsRect}
				datumMeters={physicalGroundDatum(source.geometry)}
			/>
		{:else if lastError}
			<pre class="error">{lastError}</pre>
		{/if}
	</div>
	<div class="pane pane-preview" data-pane="preview" data-ready={source !== null}>
		{#if source !== null}
			<VisitorPreviewSurface
				scene={source.scene}
				sky={source.sky}
				geometry={source.geometry}
				graph={source.graph}
				{resolveTexture}
				mode="preview"
				startMode="free"
				active={true}
				program={null}
			/>
		{/if}
	</div>
</div>

<style>
	.exhibition-harness {
		display: flex;
		width: 1920px;
		height: 600px;
		background: #14181c;
	}
	.pane {
		position: relative;
		width: 960px;
		height: 600px;
		flex: 0 0 960px;
		overflow: hidden;
		background: #1c2228;
	}
	.error {
		color: #ffb4a8;
		padding: 16px;
		font-family: ui-monospace, monospace;
		font-size: 12px;
		white-space: pre-wrap;
	}
</style>
