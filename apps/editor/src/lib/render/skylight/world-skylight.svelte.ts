import { weatherScenes } from '../weather/playback';
import { isGeographicSky, type SceneSkySource } from '@portfolio/project-model/units';
import { useTask, useThrelte } from '@threlte/core';
import { onDestroy, untrack } from 'svelte';
import { Matrix4, Vector3, type Object3D, type Scene } from 'three';
import {
	cachedGeographicOpticalProduct,
	type GeographicOpticalProduct,
} from '../geographic-environment';
import { tryUseCanvasRendererState } from '../renderer-context';
import { tryUseRenderResources } from '../resources/render-resources';
import type { DiffuseClient } from './bounce-d1';
import type { IlluminationField } from '../illumination/field';
import type { LiveView } from '../live-light/caustics';
import { createSpatialSkylight } from './producer';
import { residencyView } from './surface-residency';
import { provideG3Stage } from '../transport/world-g3.svelte';
import type { TraceClient } from '../transport/stage';
import type { TracePass } from '../transport/host';
import { createTransportShadingMemo } from '../transport/shading';
import type { Epoch } from '../optics/types';
import { solveTurn } from '../optics/site-locks';
import type { CausticStageSource } from '../g4/publication-binding';
import { createCausticController, type CausticControllerClient } from '../g4/caustic-controller';
import {
	createCausticNavigationStage,
	type CausticNavigationClient,
	type CausticNavigationStage,
} from '../g4/navigation-controller';
import { nonGeoRouteAvailable, resolveNonGeoLighting } from '../transport/non-geo-lighting';
import {
	attachSkylight,
	provideSkylightPublication,
	type SkylightPublication,
} from './publication.svelte';

/** Camera rest before fine surface pages are replanned (ms). */
const VIEW_SETTLE_MS = 300;

/** The diffuse product lives under the same registered World scope as LF3. */
export function provideSpatialSkylight(
	readSky: () => SceneSkySource | null,
	readPaused: () => boolean,
	roots: () => readonly Object3D[],
	invalidate: () => void,
	notifyOpticalChange: () => void,
	given?: SkylightPublication,
	optical?: DiffuseClient &
		TraceClient &
		Partial<CausticControllerClient> &
		Partial<CausticNavigationClient>,
	onIllumination?: (field: IlluminationField | null) => void,
	caustic?: CausticStageSource,
	telemetry?: {
		readonly onG3Pass?: (pass: TracePass, epoch: Epoch) => void;
		readonly onControls?: (controls: {
			readonly g3: ReturnType<typeof provideG3Stage> | null;
			readonly caustic: ReturnType<typeof createCausticController> | null;
			readonly causticNavigation?: CausticNavigationStage | null;
		}) => void;
		/** Optional qualification gate; absent means the production caustic product is always read. */
		readonly causticGate?: () => boolean;
		/** True when DEV pass capture requires full CPU radiance/channel readbacks. */
		readonly wantsReadback?: () => boolean;
	},
	/** What a gesture shows before it is accepted. */
	gesture?: {
		/** Its marks lie where the traced picture would cover them. */
		readonly drawnOnly?: () => boolean;
		/** The product on screen while the Sky is dragged; `readSky` stays the accepted one. */
		readonly draft?: () => GeographicOpticalProduct | null;
	},
) {
	// Published even without a skylight, so the World below shows every product at once.
	const publication = provideSkylightPublication(given);
	const owner = tryUseCanvasRendererState();
	const resources = tryUseRenderResources();
	if (!owner || !resources?.skylight) return null;
	const { scene: world, camera, size } = useThrelte();
	const scene = (): Scene => world;
	function local(product: GeographicOpticalProduct | null) {
		const fog = weatherScenes.get(world)?.volumes;
		if (!product || !fog?.length) return product;
		return {
			...product,
			opticalKey: product.opticalKey + '|fog=' + JSON.stringify(fog),
			field: { ...product.field, fog },
		};
	}
	// Bumped on every publication or detach, so `presents` is reactive.
	let publications = $state(0);
	let producer: ReturnType<typeof createSpatialSkylight> = null;
	const bump = () => {
		publications = untrack(() => publications) + 1;
		onIllumination?.(producer?.illumination() ?? null);
	};
	producer = createSpatialSkylight(
		owner,
		resources.skylight,
		roots,
		scene,
		invalidate,
		() => {
			bump();
			notifyOpticalChange();
		},
		optical,
	);
	if (producer === null) return null;
	// G4 Stage 6a: the production caustic product rides the same optical client
	// and D1 settlement; an explicit source (a qualification harness) replaces it.
	// DEV-only mounted qualification override: tests may cap the caustic budget
	// (e.g. for a bounded browser class P run) without changing production defaults.
	const qualificationBudget = import.meta.env.DEV
		? (globalThis as { __biskiqCausticBudget?: Record<string, number> }).__biskiqCausticBudget
		: undefined;
	// DEV-only mounted qualification override: bounded qualification budgets may
	// opt out of progressive first-valid stages and run the settled budget once.
	const qualificationProgressive = import.meta.env.DEV
		? (globalThis as { __biskiqCausticProgressive?: boolean }).__biskiqCausticProgressive
		: undefined;
	// DEV-only mounted qualification override: explicit WS8 dispersive eye-suffix
	// replay payload. Read per controller read so setting or clearing it starts a
	// new dependency-keyed update; production leaves it absent (replay-required).
	const qualificationDispersiveReplay = import.meta.env.DEV
		? () =>
				(
					globalThis as {
						__biskiqCausticDispersiveReplay?:
							| import('../g4/eye-transport').EyeDispersiveReplayInput
							| null;
					}
				).__biskiqCausticDispersiveReplay ?? null
		: undefined;
	const settledDiffuse = producer.settledDiffuse;
	let g3: ReturnType<typeof provideG3Stage> | null = null;
	const shadingMemo = createTransportShadingMemo();
	const causticController =
		optical && !caustic && optical.caustic && optical.dependencyKey
			? createCausticController({
					client: optical as CausticControllerClient,
					settled: settledDiffuse,
					studio: () => {
						if (!nonGeoRouteAvailable(readSky())) return null;
						return resolveNonGeoLighting(scene(), roots());
					},
					roots,
					invalidate,
					shadingMemo,
					progressive: qualificationProgressive ?? true,
					sustainedLatencyBreach: () => owner.opticalCoordinator?.sustainedLatencyBreach() ?? false,
					backend: () => owner.backend,
					picturing: () => g3?.picturing() ?? null,
					turn: solveTurn(globalThis.navigator?.locks),
					...(qualificationBudget ? { budget: qualificationBudget } : {}),
					...(qualificationDispersiveReplay
						? { dispersiveReplay: qualificationDispersiveReplay }
						: {}),
				})
			: null;
	// WS2 · the raster navigation term reads the verified generation over the
	// installed D1 display layout; it never schedules on camera motion.
	const navigationRequest = optical?.causticNavigation;
	const causticNavigation =
		causticController && optical && navigationRequest
			? createCausticNavigationStage({
					client: {
						causticNavigation: (request, signal) => navigationRequest(request, signal),
						residencyKey: () => optical.residencyKey?.() ?? null,
					},
					receiver: resources.skylight,
					display: () => producer!.displayLayout(),
					invalidate,
				})
			: null;
	// G3 composes exclusively with D1's settled level, or punctual non-geo sources.
	const causticSource =
		caustic ??
		(causticController
			? {
					read: () => ((telemetry?.causticGate?.() ?? true) ? causticController.read() : null),
					updating: () => (telemetry?.causticGate?.() ?? true) && causticController.updating(),
					onPublished: (outcome) => causticController.publishOutcome(outcome),
				}
			: undefined);
	g3 = optical
		? provideG3Stage(
				optical,
				() => {
					// DEV-only mounted qualification control: hold G3 tracing while the
					// initial LF6 fine-page replan settles, then release without a reload.
					const hold = import.meta.env.DEV
						? (globalThis as { __biskiqHoldG3?: boolean }).__biskiqHoldG3 === true
						: false;
					return hold ? null : settledDiffuse();
				},
				roots,
				readPaused,
				invalidate,
				readSky,
				causticSource,
				telemetry?.onG3Pass,
				shadingMemo,
				causticNavigation ? (request) => causticNavigation.observe(request) : undefined,
				gesture?.drawnOnly,
				telemetry?.wantsReadback,
			)
		: null;
	if (g3 === null) causticNavigation?.dispose();
	telemetry?.onControls?.({ g3, caustic: causticController, causticNavigation });
	const casters = resources.casters;
	const release = casters.subscribe(() => {
		producer.setAnimating(casters.playing() > 0);
		producer.geometryChanged();
		bump();
	});
	let wasPaused = false;
	$effect(() => {
		const sky = readSky();
		const paused = readPaused();
		if (wasPaused && !paused) causticController?.resume();
		wasPaused = paused;
		const geographic = sky !== null && isGeographicSky(sky);
		const draft = geographic ? (gesture?.draft?.() ?? null) : null;
		producer.source(
			geographic,
			geographic ? local(draft ?? cachedGeographicOpticalProduct(sky) ?? null) : null,
			paused,
			draft !== null,
		);
		bump();
	});
	// I2: once the camera rests, fine surface pages are replanned for the new view.
	// Only rendered frames compare the pose; a settled camera schedules nothing.
	// World matrix, projection and viewport height, compared without allocation.
	const pose = new Float64Array(33).fill(Number.NaN);
	let settle: ReturnType<typeof setTimeout> | null = null;
	const { renderer } = useThrelte();
	const full = new Matrix4();
	const eye = new Vector3();
	/** The camera of the coming picture; one without perspective has no caustic light of its own. */
	const viewNow = (): LiveView | null => {
		const current = camera.current;
		current.updateWorldMatrix(true, false);
		full.copy(current.matrixWorld).invert().premultiply(current.projectionMatrix);
		if (current.projectionMatrix.elements[11] !== -1) return null;
		const ratio = renderer.getPixelRatio();
		return {
			projection: current.projectionMatrix.elements,
			full: full.elements,
			world: current.matrixWorld.elements,
			eye: current.getWorldPosition(eye).toArray(),
			width: size.current.width * ratio,
			height: size.current.height * ratio,
		};
	};
	useTask(() => producer.frame(viewNow()), { autoInvalidate: false });
	useTask(
		() => {
			const current = camera.current;
			const world = current.matrixWorld.elements;
			const projection = current.projectionMatrix.elements;
			const height = size.current.height;
			let moved = pose[32] !== height;
			for (let i = 0; i < 16 && !moved; i++)
				moved = pose[i] !== world[i] || pose[16 + i] !== projection[i];
			if (!moved) return;
			pose.set(world, 0);
			pose.set(projection, 16);
			pose[32] = height;
			if (settle !== null) clearTimeout(settle);
			settle = setTimeout(() => {
				settle = null;
				const viewProjection = new Matrix4().multiplyMatrices(
					current.projectionMatrix,
					current.matrixWorldInverse,
				);
				const position = current.getWorldPosition(new Vector3()).toArray();
				producer.viewChanged(
					residencyView(
						position,
						current.projectionMatrix.elements,
						viewProjection.elements,
						size.current.height,
					),
				);
			}, VIEW_SETTLE_MS);
		},
		{ autoInvalidate: false },
	);
	onDestroy(() => {
		if (settle !== null) clearTimeout(settle);
		release();
		causticNavigation?.dispose();
		causticController?.dispose();
		void producer.dispose();
	});
	attachSkylight(publication, readSky, (product: GeographicOpticalProduct) => {
		void publications;
		return producer.presents(local(product)!);
	});
	return {
		...producer,
		/** The tab is shown again. */
		resume() {
			producer.resume();
			causticController?.resume();
		},
	};
}
