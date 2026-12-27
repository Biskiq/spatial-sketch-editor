/**
 * The World reflection scope: accepted optical participants, P5 analytic
 * choices, and LF3's receiver-selected local capture per Canvas generation.
 *
 * Display reproduction and exposure never enter optical keys or capture inputs;
 * only layout, accepted sky, arrived textures and Scene content bump the epoch.
 */
import { useTask, useThrelte } from '@threlte/core';
import { getContext, onDestroy, setContext, untrack } from 'svelte';
import { DataUtils, type Object3D, type Scene } from 'three';
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { LayoutSurfaceRef } from '@portfolio/layout-core/plan';
import { isGeographicSky, type SceneSkySource } from '@portfolio/project-model/units';
import { solvePresentationProbe } from './illumination/probe';
import { probePhaseOf, skyContentIdentity } from './illumination/probe-schedule';
import { illuminationFieldIdentity, type IlluminationField } from './illumination/field';
import { worldReflectionRequest } from './materials/world-reflection-pmrem';
import { createReflectionStore, type InstalledReflection } from './resources/reflection-store';
import {
	createLocalReflectionCapture,
	localCaptureFar,
	localReflectionLiveProducts,
	type LocalCapturePlan,
	type LocalCaptureStats,
} from './resources/local-reflection-capture';
import {
	activateLocalReflectionTransfer,
	awaitWithAbort,
	publishLocalReflectionDiagnostics,
	type LocalReflectionTransfer,
} from './resources/local-reflection-transfer';
import type { LocalBounds3 } from './reflection-bindings';
import { pageWorldShelf, tryUseCanvasRendererState } from './renderer-context';
import { tryUseRenderResources } from './resources/render-resources';
import { createWorldOpticalQueries } from './optics/client';
import type { GpuDevice } from './gpu-view/device';
import { webgpuDevice } from './renderer-backend';
import { createOpticalCoordinator, type OpticalCoordinatorEvent } from './optics/coordinator';
import type { OpticalCapacityEvent } from './optics/capacity';
import { epochKey, type Epoch } from './optics/types';
import type { TracePass } from './transport/host';
import type { CausticControllerEvent } from './g4/caustic-controller';
import type { provideG3Stage } from './transport/world-g3.svelte';
import type { createCausticController } from './g4/caustic-controller';
import type { createCausticNavigationStage } from './g4/navigation-controller';
import { waitForGpuSubmission } from './optics/gpu-completion';
import { createExactSurfaceAdmission } from './optics/exact-surface-admission';
import {
	createSolidNavigationStage,
	type SolidReflectionScope,
} from './optical/solid-navigation-stage';
import { setLocalProjectionEnabled } from './resources/reflection-material';
import { scanReceivers } from './reflection/receiver-scan';
import {
	boxKey,
	localBoxContains,
	localBoxContainsBounds,
	localCaptureOrigin,
	qualifiedLocalRooms,
	selectedLocalRoom,
	type LocalReflectionBox,
	type LocalReflectionRoom,
	type LocalVec3,
} from './reflection/local-reflection-geometry';
import { onGeographicProductInstalled } from './geographic-environment';
import { provideSpatialSkylight } from './skylight/world-skylight.svelte';
import {
	reflectionAnchorForSurface,
	reflectionAt,
	reflectionForSurface,
	reflectionRoomForSurface,
	worldReflectionSources,
	type ReflectionAnchor,
	type WorldReflectionOptions,
} from './world-reflection';
import { receiverReflections } from './weather/receivers';
import { localReflectionAdmission } from './reflection/local-admission';
import { faceSummary } from './reflection/face-summary';
const KEY = Symbol('World reflections');
const ORIGIN_CLEARANCE = 0.02;
const FALLBACK_WAIT_MS = 1_000;
/** How long an edited World rests before the Room is captured anew for what mirrors it. */
const CAPTURE_REST_MS = 120;
const TELEMETRY_LIMIT = 4_000;

export type WorldTelemetryLog = {
	readonly capacity: OpticalCapacityEvent[];
	readonly coordinator: OpticalCoordinatorEvent[];
	readonly caustic: CausticControllerEvent[];
	readonly dropped: { capacity: number; coordinator: number; caustic: number };
};

export type IlluminationSample = {
	readonly position: readonly [number, number, number];
	readonly normal: readonly [number, number, number];
};

export type G3ReadbackSample = {
	readonly name: string;
	readonly position: readonly [number, number, number];
};

export type CaptureRole = 'shell' | 'content';

type Registration = {
	readonly object: Object3D;
	readonly role: CaptureRole;
	readonly incompleteGeometry?: () => string | null;
};

type SelectedLocal = {
	readonly room: LocalReflectionRoom;
	readonly plan: LocalCapturePlan;
};

const boundsCentre = ({ min, max }: LocalBounds3) =>
	min.map((v, i) => (v + max[i]!) / 2) as unknown as ReflectionAnchor;
const rounded = (value: number) => String(Math.round(value * 1e4) / 1e4);

export function provideWorldReflections(
	layout: () => CompiledLayoutGeometry,
	sky: () => SceneSkySource | null,
	options: WorldReflectionOptions = {},
) {
	const { invalidate, scene, camera } = useThrelte();
	const rendererState = tryUseCanvasRendererState();
	const acceptedSky = $derived(sky());
	const captureSuspended = $derived(options.previewing?.() === true);
	let geographicProductRevision = $state(0);
	$effect(() =>
		onGeographicProductInstalled(() => {
			geographicProductRevision += 1;
		}),
	);
	const resolvedSources = $derived.by(() => {
		void geographicProductRevision;
		return worldReflectionSources(acceptedSky, undefined, { allowSyncGeographic: false });
	});
	const skyPending = $derived(
		resolvedSources === null && acceptedSky !== null && isGeographicSky(acceptedSky),
	);
	/** Set once there is a skylight; read when the Sky changes. */
	let lightFollows = (): boolean => false;
	let lastSources: ReturnType<typeof worldReflectionSources> = null;
	/** While an accepted Sky is worked out, light that will follow it shows the one before, and so do mirrors. */
	const sources = $derived.by(() => {
		if (!skyPending || !lightFollows()) lastSources = resolvedSources;
		return lastSources;
	});
	// E2 clouds make the exterior field depend on the receiver's footprint.
	const weathered = $derived(
		sources?.exterior.recipe === 'exterior-sky/2' && sources.exterior.field.weather !== undefined,
	);
	const geometry = $derived(layout());

	let revision = $state(0);
	let localPhase = $state<'none' | 'fallback' | 'local'>('none');
	let localStats = $state<LocalCaptureStats | null>(null);
	let epoch = 0;
	let layoutIdentity: string | CompiledLayoutGeometry | null = null;
	let skyIdentity: string | null | undefined;
	let appliedSourcesKey: string | null | undefined;
	let receiverMode = false;
	const registrations: Registration[] = [];
	let selection: SelectedLocal | null = null;
	let selectionRevision = $state(0);
	let pendingPlan: LocalCapturePlan | null = null;
	let captureRequestedKey: string | null = null;
	let installedLocal: InstalledReflection | null = null;
	let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
	let refreshQueued = false;
	let localEnabled = true;
	let disposed = false;
	let documentHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
	const stageLifetime = new AbortController();

	const installed = () => {
		revision = untrack(() => revision) + 1;
		invalidate();
		publish();
	};
	const store = createReflectionStore(installed);
	const handles = {
		interior: store.createHandle('analytic'),
		exterior: store.createHandle('analytic'),
		local: store.createHandle('local'),
	};
	const receivers = receiverReflections({
		sky: () => acceptedSky,
		renderer: () => rendererState?.renderer ?? null,
		onInstall: installed,
	});
	/** Moved receivers re-resolve their footprint binding; materials only. */
	const receiversMoved = () => receivers.regenerate() && (selectionRevision += 1);
	function exterior(anchor: ReflectionAnchor | null) {
		return weathered && anchor !== null ? receivers.bindingAt(anchor) : handles.exterior.binding;
	}
	const roots = () => registrations.map(({ object }) => object);
	const renderResources = tryUseRenderResources();
	const casters = renderResources?.casters;
	let opticalQueriesRef: ReturnType<typeof createWorldOpticalQueries> | null = null;
	let g3Stage: ReturnType<typeof provideG3Stage> | null = null;
	let causticController: ReturnType<typeof createCausticController> | null = null;
	let causticNavigation: ReturnType<typeof createCausticNavigationStage> | null = null;
	let capturePasses = false;
	let causticQualificationEnabled = true;
	let lastG3Pass: {
		readonly pass: TracePass;
		readonly epoch: Epoch;
		readonly at: number;
		readonly camera: {
			readonly world: readonly number[];
			readonly inverse: readonly number[];
			readonly projection: readonly number[];
		};
	} | null = null;
	let telemetryLog: WorldTelemetryLog | null = null;
	let reattachCausticTelemetry: (() => void) | null = null;
	let stopCapacityObserver: (() => void) | null = null;
	let stopCoordinatorObserver: (() => void) | null = null;
	let stopCausticObserver: (() => void) | null = null;
	const opticalCoordinator = createOpticalCoordinator({
		interactionTargetMs: 24,
		idleResumeMs: 80,
		workerPoolLimit: 1,
		gpuCompletion: () => waitForGpuSubmission(rendererState?.renderer ?? null),
		onDeviceRetire: (generation) => {
			opticalQueriesRef?.setDeviceGeneration(generation);
		},
	});
	/** The device of this Canvas once its renderer stands; `null` without WebGPU. */
	async function canvasDevice(): Promise<GpuDevice | null> {
		while (!rendererState?.renderer) {
			if (rendererState === null || disposed) return null;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		return webgpuDevice(rendererState.renderer) as GpuDevice | null;
	}
	if (rendererState !== null) {
		opticalCoordinator.setDeviceGeneration(rendererState.generation);
		rendererState.opticalCoordinator = opticalCoordinator;
	}
	const opticalQueries = createWorldOpticalQueries(
		roots,
		() => captureSuspended || (casters?.playing() ?? 0) > 0,
		() =>
			registrations.map(({ incompleteGeometry }) => incompleteGeometry?.()).find(Boolean) ??
			(registrations.length === 0 ? 'roots-not-registered' : null),
		opticalCoordinator,
		undefined,
		rendererState?.opticalCapacity,
		pageWorldShelf(),
		canvasDevice,
	);
	opticalQueriesRef = opticalQueries;
	let skylightIllumination = $state.raw<IlluminationField | null>(null);
	let probeIllumination = $state.raw<IlluminationField | null>(null);
	let illuminationDemand = $state(0);
	let illuminationDemandRevision = 0;
	let illuminationProductions = 0;
	let illuminationProbes = 0;
	let illuminationReuses = 0;
	let illuminationInvalidations = 0;
	let illuminationAttempts = 0;
	let illuminationFailures = 0;
	let illuminationCancellations = 0;
	/** Incremented on every change to optical inputs; never on suspend/resume. */
	let opticalDependencyRevision = 0;
	const releaseOpticalAssets = casters?.subscribe(() => {
		opticalQueries.invalidate('assets');
		illuminationInvalidations += 1;
		markOpticalDependencyChanged();
	});

	// The navigation stage is registered before the settled G3 stage so its
	// material restoration runs before G3's refused-solid fallback swap. It
	// receives the reflection scope after that scope is constructed below.
	let reflectionsRef: SolidReflectionScope | null = null;
	const solidNavigation = createSolidNavigationStage({
		client: opticalQueries,
		scene: () => scene as Scene | null,
		camera: () => camera.current,
		roots,
		reflections: () => reflectionsRef,
		layout: () => geometry,
		invalidate,
	});
	// V1's admission of exact surfaces runs before anything reads a surface this frame. A
	// change rebinds the material and reports an edit, which supersedes every product and
	// capture of the prior representation. G4's WebGPU path is the only one qualified.
	const exactSurfaces = createExactSurfaceAdmission(() => rendererState?.backend === 'webgpu');
	useTask(
		() => {
			exactSurfaces.sync(roots());
			solidNavigation.frame();
		},
		{ autoInvalidate: false },
	);

	/** Only a comparison hides the traced picture. */
	let tracedHidden = false;
	const skylight = provideSpatialSkylight(
		() => (void geographicProductRevision, acceptedSky),
		() => captureSuspended,
		roots,
		invalidate,
		() => {
			epoch += 1;
			scheduleRefresh();
		},
		options.publication,
		opticalQueries,
		(field) => {
			if (
				(skylightIllumination === null) !== (field === null) ||
				(skylightIllumination !== null &&
					field !== null &&
					illuminationFieldIdentity(skylightIllumination) !== illuminationFieldIdentity(field))
			) {
				illuminationProductions += 1;
			}
			skylightIllumination = field;
		},
		options.caustic,
		// Qualification callbacks are DEV-only: production attaches no telemetry
		// object and always reads the production caustic product.
		import.meta.env.DEV
			? {
					onG3Pass(pass, passEpoch) {
						if (!capturePasses) return;
						const lens = camera.current;
						if (!lens) return;
						lens.updateMatrixWorld();
						lastG3Pass = {
							pass,
							epoch: passEpoch,
							at: performance.now(),
							camera: {
								world: Array.from(lens.matrixWorld.elements),
								inverse: Array.from(lens.matrixWorldInverse.elements),
								projection: Array.from(lens.projectionMatrix.elements),
							},
						};
					},
					onControls(controls) {
						g3Stage = controls.g3;
						causticController = controls.caustic;
						causticNavigation = controls.causticNavigation ?? null;
						reattachCausticTelemetry?.();
					},
					causticGate: () => causticQualificationEnabled,
					wantsReadback: () => capturePasses,
				}
			: undefined,
		{
			drawnOnly: () => tracedHidden || options.drawnOnly?.() === true,
			...(options.draftSky ? { draft: options.draftSky } : {}),
		},
	);
	lightFollows = () => skylight?.followsEdits() === true;

	/**
	 * Bounded, cancellable probe lifecycle. One probe job at a time, keyed by
	 * the current optical dependency and demand revisions. A failed probe gets
	 * one restart, then stays passive until a dependency or demand change. The
	 * optical client's own epoch/cancellation still guards actual worker work.
	 */
	const PROBE_FIRST_DELAY_MS = 20;
	const PROBE_RETRY_DELAY_MS = 250;
	const PROBE_MAX_ATTEMPTS = 2;
	let probeTimer: ReturnType<typeof setTimeout> | null = null;
	let probeController: AbortController | null = null;
	let probeToken = 0;
	let probeAttempts = 0;
	let probeGeneration = 0;
	let probeFieldRevision = -1;
	/** False while a suspected optical change awaits dependency verification. */
	let probeFieldCurrent = $state(false);
	let probeFailureSignature: string | null = null;
	let probeFailureReason: string | null = null;
	let probeRunningSignature: string | null = null;
	const probeSignature = () => `${opticalDependencyRevision}|${illuminationDemandRevision}`;
	const probePhase = () => probePhaseOf(probeController, probeTimer, probeFailureSignature);
	function clearProbeTimer(): void {
		if (probeTimer !== null) clearTimeout(probeTimer);
		probeTimer = null;
	}
	function cancelProbe(): void {
		if (probeTimer !== null || probeController !== null) illuminationCancellations += 1;
		clearProbeTimer();
		probeController?.abort();
		probeController = null;
		probeAttempts = 0;
		probeRunningSignature = null;
		probeToken += 1;
	}
	function clearProbeField(): void {
		if (untrack(() => probeIllumination) === null) {
			probeFieldCurrent = false;
			return;
		}
		probeIllumination = null;
		probeFieldCurrent = false;
		probeFieldRevision = -1;
		invalidate();
	}
	function markOpticalDependencyChanged(): void {
		opticalDependencyRevision += 1;
		probeFailureSignature = null;
		probeFailureReason = null;
		probeAttempts = 0;
		// A cached field from unverified inputs is never exposed to presentation;
		// the verification attempt reuses it only if the capture dependency and
		// stable probe key are unchanged (for example a presentation edit).
		if (untrack(() => probeIllumination) !== null && untrack(() => probeFieldCurrent)) {
			probeFieldCurrent = false;
			invalidate();
		}
		untrack(() => scheduleProbe());
	}
	function armProbe(sky: SceneSkySource | null, delay: number): void {
		clearProbeTimer();
		const signature = probeSignature();
		const skyKey = skyContentIdentity(sky);
		probeRunningSignature = signature;
		probeTimer = setTimeout(() => {
			probeTimer = null;
			if (disposed || probeRunningSignature !== signature) return;
			if (
				untrack(() => illuminationDemand) === 0 ||
				untrack(() => captureSuspended) ||
				documentHidden
			) {
				probeRunningSignature = null;
				return;
			}
			const currentSky = untrack(() => acceptedSky);
			// Sky identity is content, not object reference: an equivalent
			// republication keeps the same dependency revision and may start.
			if (probeSignature() !== signature || skyContentIdentity(currentSky) !== skyKey) {
				probeRunningSignature = null;
				scheduleProbe(currentSky);
				return;
			}
			if (currentSky !== null && isGeographicSky(currentSky)) {
				probeRunningSignature = null;
				scheduleProbe(currentSky);
				return;
			}
			probeAttempts += 1;
			runProbeAttempt(currentSky, signature);
		}, delay);
	}
	function runProbeAttempt(sky: SceneSkySource | null, signature: string): void {
		const controller = new AbortController();
		const token = ++probeToken;
		probeController = controller;
		const generation = probeGeneration + 1;
		illuminationAttempts += 1;
		void solvePresentationProbe({
			client: opticalQueries,
			scene,
			roots: roots(),
			sky,
			signal: controller.signal,
			generation,
			reuse: untrack(() => probeIllumination),
		})
			.catch(() => ({ status: 'failed' as const, reason: 'probe-error' }))
			.then((outcome) => {
				if (token !== probeToken || controller.signal.aborted || disposed) return;
				probeController = null;
				probeRunningSignature = null;
				if (probeSignature() !== signature) {
					scheduleProbe();
					return;
				}
				if (outcome.status === 'published' || outcome.status === 'reused') {
					probeFieldRevision = opticalDependencyRevision;
					probeAttempts = 0;
					probeFailureSignature = null;
					probeFailureReason = null;
					if (outcome.status === 'published') {
						probeGeneration = generation;
						illuminationProbes += 1;
					} else {
						illuminationReuses += 1;
					}
					probeIllumination = outcome.field;
					probeFieldCurrent = true;
					invalidate();
					return;
				}
				if (outcome.status === 'cancelled') {
					illuminationCancellations += 1;
					probeFailureSignature = signature;
					probeFailureReason = outcome.reason;
					return;
				}
				if (outcome.status === 'superseded') {
					// Wait for the acceptance/dependency change that resolves refusal or
					// incomplete assets; do not poll.
					probeFailureSignature = signature;
					probeFailureReason = outcome.reason;
					return;
				}
				illuminationFailures += 1;
				probeFailureReason = outcome.reason;
				if (probeAttempts < PROBE_MAX_ATTEMPTS) {
					armProbe(sky, PROBE_RETRY_DELAY_MS);
					return;
				}
				// Terminal failure never leaves an old field exposed; a later
				// dependency or demand change starts a fresh generation.
				if (untrack(() => probeIllumination) !== null) clearProbeField();
				probeFailureSignature = signature;
			});
	}
	function scheduleProbe(
		sky: SceneSkySource | null = untrack(() => acceptedSky),
		currentGeometry: CompiledLayoutGeometry = untrack(() => geometry),
	): void {
		void currentGeometry;
		if (disposed) return;
		if (untrack(() => illuminationDemand) === 0) {
			cancelProbe();
			return;
		}
		// A hidden document or previewing surface does no optical work; its
		// resume effect or visibility event schedules the probe again when active.
		if (untrack(() => captureSuspended) || documentHidden) {
			cancelProbe();
			return;
		}
		if (sky !== null && isGeographicSky(sky)) {
			cancelProbe();
			probeFailureSignature = null;
			probeFailureReason = null;
			clearProbeField();
			return;
		}
		if (
			untrack(() => probeIllumination) !== null &&
			probeFieldRevision !== opticalDependencyRevision &&
			untrack(() => probeFieldCurrent)
		) {
			probeFieldCurrent = false;
		}
		const signature = probeSignature();
		if (probeFailureSignature !== null && probeFailureSignature !== signature) {
			probeFailureSignature = null;
			probeFailureReason = null;
			probeAttempts = 0;
		}
		// Terminal or blocked until a meaningful dependency or demand change.
		if (probeFailureSignature === signature) return;
		// A verified cached field for these inputs needs no solve on resume/reacquire.
		if (
			untrack(() => probeIllumination) !== null &&
			probeFieldRevision === opticalDependencyRevision &&
			untrack(() => probeFieldCurrent)
		)
			return;
		if (roots().length === 0) return;
		if (probeRunningSignature === signature) {
			// A live timer or attempt owns this signature. A stale signature with
			// neither is stranded and must be re-armed instead of ignored.
			if (probeTimer !== null || probeController !== null) return;
			probeRunningSignature = null;
		}
		cancelProbe();
		armProbe(sky, PROBE_FIRST_DELAY_MS);
	}

	const localAdmission = () =>
		localReflectionAdmission(opticalQueries, opticalCoordinator, sources, pendingPlan, selection);
	const capture = createLocalReflectionCapture({
		renderer: () => rendererState?.renderer ?? null,
		backend: () => rendererState?.backend ?? 'webgpu',
		scene: () => scene as Scene | null,
		captureRoots: roots,
		epoch: () => epoch,
		captureScope: () => rendererState,
		coordinator: opticalCoordinator,
		admission: localAdmission,
		onStats: (stats) => {
			localStats = stats;
			publish();
		},
	});

	function localSurfaceOwner(
		geometry: CompiledLayoutGeometry,
		surface: LayoutSurfaceRef,
	): string | null {
		const reading = reflectionRoomForSurface(geometry, surface);
		return reading?.category === 'interior' ? reading.roomId : null;
	}

	function publish(): void {
		if (!import.meta.env.DEV) return;
		publishLocalReflectionDiagnostics({
			store: store.stats(),
			local: capture.stats(),
			selection: {
				key: selection?.plan.key ?? null,
				roomId: selection?.room.roomId ?? null,
				originChoice: selection?.plan.originChoice ?? null,
				phase: localPhase,
			},
		});
	}

	function scheduleRefresh(): void {
		if (disposed || refreshQueued) return;
		refreshQueued = true;
		queueMicrotask(() => {
			refreshQueued = false;
			refreshLocal();
		});
	}

	function contentKey(room: LocalReflectionRoom, origin: LocalVec3, far: number): string {
		return [
			boxKey(room.box),
			`epoch=${epoch}`,
			`origin=${origin.map(rounded).join(',')}`,
			`far=${rounded(far)}`,
			`sky=${sources?.interior.key ?? 'none'}`,
		].join('|');
	}

	function clearFallbackTimer(): void {
		if (fallbackTimer === null) return;
		clearTimeout(fallbackTimer);
		fallbackTimer = null;
	}

	/** Whether metal mirrors the Room of a moment ago until it is captured as it is now. */
	let keepsCapture = false;
	function requestCapture(retry = false): void {
		if (
			disposed ||
			captureSuspended ||
			pendingPlan === null ||
			captureRequestedKey === pendingPlan.key
		)
			return;
		const follows = lightFollows();
		if (skylight?.blocksReflectionCapture() && !follows) {
			// The light no longer follows, so what is mirrored has become the past.
			if (keepsCapture) requestFallback();
			keepsCapture = false;
			return;
		}
		if (installedLocal !== null && installedLocal.local !== undefined && !keepsCapture) return;
		captureRequestedKey = pendingPlan.key;
		clearFallbackTimer();
		const request = capture.request(pendingPlan);
		handles.local.request(retry ? { ...request, retry: true } : request);
	}

	const unsubscribeLocal = handles.local.binding.subscribe((installed) => {
		installedLocal = installed;
		if (installed?.local?.contentKey === pendingPlan?.contentKey) keepsCapture = false;
		if (installed !== null && installed.local !== undefined) {
			localPhase = 'local';
		} else {
			localPhase = installed === null ? 'none' : 'fallback';
		}
		if (localPhase === 'fallback') requestCapture();
		publish();
	});

	function requestFallback(): void {
		const renderer = rendererState?.renderer ?? null;
		const currentSources = sources;
		if (renderer === null || currentSources === null) {
			handles.local.request(null);
			return;
		}
		handles.local.request(
			worldReflectionRequest(
				renderer,
				currentSources.interior,
				`local-fallback:${currentSources.interior.key}`,
			),
		);
	}

	function detachLocal(): void {
		clearFallbackTimer();
		pendingPlan = null;
		captureRequestedKey = null;
		if (selection !== null) selectionRevision += 1;
		selection = null;
		if (installedLocal?.local !== undefined) localPhase = 'fallback';
		requestFallback();
		publish();
	}

	function refreshLocal(): void {
		if (disposed || captureSuspended) return;
		if (skyPending && sources !== null && installedLocal?.local !== undefined) return;
		if (!localEnabled) {
			detachLocal();
			return;
		}
		const renderer = rendererState?.renderer ?? null;
		const currentSources = sources;
		if (renderer === null || currentSources === null) {
			detachLocal();
			return;
		}
		const rooms = qualifiedLocalRooms(geometry);
		const receiverScan = rooms.length === 0 ? null : scanReceivers(registrations, rooms);
		const room = receiverScan === null ? null : selectedLocalRoom(rooms, receiverScan.areas);
		const origin =
			room === null || receiverScan === null
				? null
				: localCaptureOrigin(room.box, receiverScan.occupiedBounds, ORIGIN_CLEARANCE);
		if (room === null || origin === null || receiverScan === null) {
			detachLocal();
			return;
		}
		const far = localCaptureFar(origin.origin, receiverScan.bounds);
		const nextKey = contentKey(room, origin.origin, far);
		if (pendingPlan !== null && pendingPlan.contentKey === nextKey) return;
		const plan: LocalCapturePlan = {
			key: `local:${nextKey}`,
			contentKey: nextKey,
			box: room.box,
			origin: origin.origin,
			far,
			originChoice: origin.choice,
		};
		const previousRoom = selection?.room ?? null;
		const roomChanged =
			previousRoom === null ||
			previousRoom.roomId !== room.roomId ||
			boxKey(previousRoom.box) !== boxKey(room.box);
		selection = { room, plan };
		// Surfaces and scene models that already hold an analytic binding must
		// re-evaluate their owner when the local Room is first selected or moves.
		if (roomChanged) selectionRevision += 1;
		pendingPlan = plan;
		captureRequestedKey = null;
		clearFallbackTimer();
		const mirrored = installedLocal?.local;
		keepsCapture =
			mirrored !== undefined &&
			!roomChanged &&
			boxKey(mirrored.box) === boxKey(room.box) &&
			lightFollows();
		if (keepsCapture) {
			fallbackTimer = setTimeout(() => {
				fallbackTimer = null;
				requestCapture();
			}, CAPTURE_REST_MS);
			invalidate();
			publish();
			return;
		}
		localPhase = 'fallback';
		// The fallback is requested first and the capture follows its install, so an
		// already-admitted metal keeps P5's field instead of blinking to none.
		requestFallback();
		if (installedLocal !== null && installedLocal.local === undefined) requestCapture();
		fallbackTimer = setTimeout(() => {
			fallbackTimer = null;
			requestCapture();
		}, FALLBACK_WAIT_MS);
		invalidate();
		publish();
	}

	$effect(() => {
		opticalCoordinator.setSuspended(captureSuspended);
	});
	const onVisibility = () => {
		if (typeof document === 'undefined') return;
		const hidden = document.visibilityState === 'hidden';
		documentHidden = hidden;
		opticalCoordinator.setHidden(hidden);
		if (hidden) {
			// Hiding aborts the in-flight probe and local capture token; clear the
			// request gate so a visibility return can retry the same accepted key once.
			cancelProbe();
			clearFallbackTimer();
			captureRequestedKey = null;
			return;
		}
		skylight?.resume();
		scheduleProbe();
		if (pendingPlan !== null && (installedLocal?.local === undefined || keepsCapture)) {
			clearFallbackTimer();
			requestCapture(true);
		}
	};
	if (typeof document !== 'undefined') {
		onVisibility();
		document.addEventListener('visibilitychange', onVisibility);
	}
	let wasSuspended = false;
	$effect(() => {
		const suspended = captureSuspended;
		if (suspended === wasSuspended) return;
		wasSuspended = suspended;
		if (!suspended || !opticalQueries.handOver()) opticalQueries.invalidate();
		if (suspended) {
			cancelProbe();
			clearFallbackTimer();
			const waits = installedLocal?.local === undefined;
			if (waits || keepsCapture) {
				epoch += 1;
				pendingPlan = null;
				captureRequestedKey = null;
				if (waits && sources !== null && rendererState?.renderer !== null) requestFallback();
			}
		} else {
			scheduleProbe();
			if (installedLocal?.local === undefined || keepsCapture) scheduleRefresh();
		}
	});

	$effect(() => {
		const next = geometry;
		// A layout geometry object is republished on unrelated document updates;
		// its surface revision names the actual geometry content.
		const identity = next.surfaceRevision ?? next;
		if (layoutIdentity === identity) return;
		layoutIdentity = identity;
		opticalQueries.invalidate();
		skylight?.geometryChanged();
		markOpticalDependencyChanged();
		untrack(receiversMoved);
		epoch += 1;
		scheduleRefresh();
	});
	$effect(() => {
		const next = acceptedSky;
		// A presentation edit can republish an equal sky object; compare content.
		const identity = skyContentIdentity(next);
		if (skyIdentity === identity) return;
		skyIdentity = identity;
		// The captured world holds surfaces only. What was solved in it for the old sky is
		// told apart by its sources, and a rescaled sky may answer from there.
		markOpticalDependencyChanged();
		epoch += 1;
		scheduleRefresh();
	});
	$effect(() => {
		const next = sources;
		const renderer = rendererState?.renderer ?? null;
		const nextSourcesKey =
			next === null || renderer === null ? null : `${next.interior.key}|${next.exterior.key}`;
		if (appliedSourcesKey === nextSourcesKey) return;
		appliedSourcesKey = nextSourcesKey;
		// Receivers resolved before the weather arrived re-resolve onto their footprint.
		if (receiverMode !== (receiverMode = untrack(() => weathered))) selectionRevision += 1;
		void (receiverMode ? receivers.refresh() : receivers.clear());
		const key = next === null ? undefined : JSON.stringify(acceptedSky);
		for (const choice of ['interior', 'exterior'] as const) {
			handles[choice].request(
				next === null || renderer === null
					? null
					: worldReflectionRequest(renderer, next[choice], key),
			);
		}
		if (next !== null && renderer !== null) {
			// Where light follows the new Sky, what is mirrored stays until it is captured anew.
			if (installedLocal?.local === undefined || !lightFollows()) requestFallback();
			epoch += 1;
			scheduleRefresh();
		} else {
			detachLocal();
		}
	});

	const reflections = {
		opticalQueries,
		solidNavigation,
		forSurface(surface: LayoutSurfaceRef, compiled = geometry) {
			const owner = localSurfaceOwner(compiled, surface);
			// Only the selected Room carries the one local capture. Another
			// qualified Room keeps P5's declared analytic specular field.
			if (owner !== null && selection?.room.roomId === owner) return handles.local.binding;
			const category = reflectionForSurface(compiled, surface);
			if (category === 'exterior') return exterior(reflectionAnchorForSurface(compiled, surface));
			return category === null ? null : handles[category].binding;
		},
		at(anchor: ReflectionAnchor, compiled = geometry, bounds?: LocalBounds3) {
			const room = selection?.room;
			const inside =
				room !== undefined &&
				(bounds === undefined
					? localBoxContains(room.box, anchor)
					: localBoxContainsBounds(room.box, bounds));
			if (inside) return handles.local.binding;
			const category = reflectionAt(compiled, anchor);
			if (category === 'exterior') return exterior(bounds ? boundsCentre(bounds) : anchor);
			return category === null ? null : handles[category].binding;
		},
		registerCaptureRoot(
			object: Object3D,
			role: CaptureRole,
			incompleteGeometry?: Registration['incompleteGeometry'],
		) {
			const registration = { object, role, incompleteGeometry };
			registrations.push(registration);
			opticalQueries.invalidate();
			skylight?.geometryChanged();
			markOpticalDependencyChanged();
			scheduleRefresh();
			return () => {
				const index = registrations.indexOf(registration);
				if (index >= 0) registrations.splice(index, 1);
				// A view that closes takes its roots away first: the world is still whole here.
				if (!opticalQueries.handOver()) opticalQueries.invalidate();
				skylight?.geometryChanged();
				markOpticalDependencyChanged();
				scheduleRefresh();
			};
		},
		/**
		 * The captured world holds surfaces, not `lights`: those are solved again in the same
		 * world. `reflections` is only what surfaces mirror, which no solved light depends on.
		 */
		markWorldChanged(kind: 'source' | 'assets' | 'lights' | 'reflections' = 'source') {
			if (kind === 'source') receiversMoved();
			if (kind === 'source' || kind === 'assets') opticalQueries.invalidate(kind);
			if (kind !== 'reflections') {
				skylight?.geometryChanged();
				markOpticalDependencyChanged();
			}
			epoch += 1;
			scheduleRefresh();
		},
		/**
		 * Presentation acquires its read-only illumination field lazily. The returned
		 * release is idempotent; releasing all demand cancels pending or in-flight
		 * optical work while keeping a field already published for reuse.
		 */
		acquireIllumination(): () => void {
			const before = untrack(() => illuminationDemand);
			illuminationDemand = before + 1;
			// Only the 0 -> 1 transition is a meaningful demand change; another
			// consumer (for example a second styled surface) must not restart work.
			if (before === 0) {
				illuminationDemandRevision += 1;
				probeFailureSignature = null;
				probeFailureReason = null;
				probeAttempts = 0;
			}
			untrack(() => scheduleProbe());
			let released = false;
			return () => {
				if (released) return;
				released = true;
				illuminationDemand = Math.max(0, untrack(() => illuminationDemand) - 1);
				if (untrack(() => illuminationDemand) === 0) {
					illuminationDemandRevision += 1;
					cancelProbe();
				} else untrack(() => scheduleProbe());
			};
		},
		get illumination() {
			return skylightIllumination ?? (probeFieldCurrent ? probeIllumination : null);
		},
		refresh: refreshLocal,
		get spatialSkylight() {
			return skylight !== null && acceptedSky !== null;
		},
		skylightStats: () => skylight?.stats(),
		cancelSpeculative: () => opticalCoordinator.cancelSpeculative(),
		coordinatorStats: () => opticalCoordinator.stats(),
		opticalEpoch: () => opticalQueries.epoch(),
		g3Stats: () => g3Stage?.stats() ?? null,
		causticStats: () => causticController?.stats() ?? null,
		causticNavigationStats: () => causticNavigation?.status() ?? null,
		get revision() {
			return revision;
		},
		get localRevision() {
			return localPhase === 'local' ? revision : localPhase === 'fallback' ? -1 : 0;
		},
		/** Receiver-membership identity: a changed local Room, not a capture install. */
		get selectionRevision() {
			return selectionRevision;
		},
		get localPhase() {
			return localPhase;
		},
		localStats: () => localStats,
		readLayout: layout,
		settled: () => Promise.all([store.settled(), receivers.settled()]).then(() => undefined),
		stats: store.stats,
		receiverStats: receivers.stats,
	};
	reflectionsRef = reflections;

	// The stage was registered before G3's task; its disposal is registered
	// after G3's so G3 restores any material it still holds first.
	onDestroy(() => solidNavigation.dispose());

	if (import.meta.env.DEV) {
		Object.assign(window, {
			__biskiqSolidNavigation: solidNavigation.stats,
			__biskiqExactSurfaces: exactSurfaces.stats,
			__biskiqLocalReflectionControl: {
				setEnabled(enabled: boolean) {
					localEnabled = enabled;
					epoch += 1;
					scheduleRefresh();
				},
				setProjectionEnabled(enabled: boolean) {
					setLocalProjectionEnabled(enabled);
					invalidate();
				},
				async disposeLocal() {
					await capture.dispose();
				},
				async facePixels(face: number) {
					await store.settled();
					const faces = await installedLocal?.readFaces?.(new AbortController().signal);
					return faces == null ? null : Array.from(faces.faces[face] ?? []);
				},
				async faces() {
					await store.settled();
					const faces = await installedLocal?.readFaces?.(new AbortController().signal);
					if (faces == null) return null;
					const { size, backend, contentKey, origin, box } = faces;
					return {
						size,
						backend,
						contentKey,
						origin,
						box,
						perFace: faces.faces.map((face) => faceSummary(face, size)),
					};
				},
				settled: store.settled,
				state: () => ({
					store: store.stats(),
					local: capture.stats(),
					coordinator: opticalCoordinator.stats(),
					phase: localPhase,
					installed:
						installedLocal === null
							? null
							: installedLocal.local === undefined
								? 'analytic'
								: 'local',
					installedKey: installedLocal?.local?.contentKey ?? null,
					key: selection?.plan.key ?? null,
					originChoice: selection?.plan.originChoice ?? null,
					roomId: selection?.room.roomId ?? null,
					globalLiveProducts: localReflectionLiveProducts(),
					roots: registrations.map((registration) => {
						let tagged = 0;
						registration.object.traverse((object) => {
							if (object.layers.isEnabled(1)) tagged += 1;
						});
						return {
							role: registration.role,
							name: registration.object.name,
							children: registration.object.children.length,
							tagged,
						};
					}),
				}),
			},
		});
	}

	if (import.meta.env.DEV) {
		Object.assign(window, {
			__biskiqIlluminationControl: {
				state: () => ({
					revision,
					wanted: illuminationDemand,
					demand: illuminationDemand,
					demandRevision: illuminationDemandRevision,
					dependencyRevision: opticalDependencyRevision,
					productions: illuminationProductions,
					probes: illuminationProbes,
					reuses: illuminationReuses,
					attempts: illuminationAttempts,
					failures: illuminationFailures,
					cancellations: illuminationCancellations,
					phase: probePhase(),
					failure: probeFailureReason,
					invalidations: illuminationInvalidations,
					skylight:
						skylightIllumination === null
							? null
							: {
									key: skylightIllumination.key,
									generation: skylightIllumination.generation,
									source: skylightIllumination.source,
									qualified: skylightIllumination.qualified,
								},
					probe:
						probeIllumination === null
							? null
							: {
									key: probeIllumination.key,
									generation: probeIllumination.generation,
									source: probeIllumination.source,
									qualified: probeIllumination.qualified,
								},
				}),
			},
		});
	}

	if (import.meta.env.DEV) {
		// Durable WS0 qualification hook: one read-only inspector per Canvas surface.
		// It reports the production objects' own stats and only records optional
		// event logs / last-pass readback while a qualification run asks for them.
		const surfaceName = rendererState?.surface ?? 'unscoped';
		let telemetryLimit = TELEMETRY_LIMIT;
		const activeField = () =>
			skylightIllumination ?? (probeFieldCurrent ? probeIllumination : null);
		const fieldMeta = () => {
			const field = activeField();
			return field === null
				? null
				: {
						key: field.key,
						generation: field.generation,
						source: field.source,
						qualified: field.qualified,
					};
		};

		function pushTelemetry(
			channel: 'capacity' | 'coordinator' | 'caustic',
			event: OpticalCapacityEvent | OpticalCoordinatorEvent | CausticControllerEvent,
		): void {
			if (telemetryLog === null) return;
			const list = telemetryLog[channel] as unknown[];
			if (list.length >= telemetryLimit) {
				list.shift();
				(telemetryLog.dropped as Record<string, number>)[channel] =
					((telemetryLog.dropped as Record<string, number>)[channel] ?? 0) + 1;
			}
			list.push(event);
		}

		function attachCausticObserver(): void {
			stopCausticObserver?.();
			stopCausticObserver = null;
			if (telemetryLog === null || causticController === null) return;
			stopCausticObserver = causticController.observe((event) => pushTelemetry('caustic', event));
		}
		reattachCausticTelemetry = attachCausticObserver;

		function stopTelemetry(): void {
			stopCapacityObserver?.();
			stopCoordinatorObserver?.();
			stopCausticObserver?.();
			stopCapacityObserver = null;
			stopCoordinatorObserver = null;
			stopCausticObserver = null;
		}

		function startTelemetry(limit = TELEMETRY_LIMIT): unknown {
			stopTelemetry();
			telemetryLimit = Math.max(16, Math.min(20_000, Math.floor(limit)));
			const log: WorldTelemetryLog = {
				capacity: [],
				coordinator: [],
				caustic: [],
				dropped: { capacity: 0, coordinator: 0, caustic: 0 },
			};
			telemetryLog = log;
			stopCapacityObserver =
				rendererState?.opticalCapacity.observe((event) => pushTelemetry('capacity', event)) ?? null;
			stopCoordinatorObserver = opticalCoordinator.observe((event) =>
				pushTelemetry('coordinator', event),
			);
			attachCausticObserver();
			return {
				installed: true,
				capacity: stopCapacityObserver !== null,
				coordinator: true,
				caustic: stopCausticObserver !== null,
				limit: telemetryLimit,
				at: performance.now(),
			};
		}

		function telemetrySnapshot(): unknown {
			if (telemetryLog === null) return { events: null, dropped: null };
			return {
				events: {
					capacity: [...telemetryLog.capacity],
					coordinator: [...telemetryLog.coordinator],
					caustic: [...telemetryLog.caustic],
				},
				dropped: { ...telemetryLog.dropped },
				limit: telemetryLimit,
			};
		}

		function sampleIllumination(samples: readonly IlluminationSample[]): unknown {
			const field = activeField();
			if (field === null) return { field: null, samples: samples.map(() => null) };
			return {
				field: fieldMeta(),
				samples: samples.map((sample) => {
					const terms = field.sample(sample.position, sample.normal);
					return {
						sky: [...terms.sky],
						direct: [...terms.direct],
						firstDiffuse: [...terms.firstDiffuse],
						higherDiffuse: [...terms.higherDiffuse],
						named: { ...terms.named },
					};
				}),
			};
		}

		function projectForPass(
			point: readonly [number, number, number],
			cameraMatrices: {
				readonly inverse: readonly number[];
				readonly projection: readonly number[];
			},
			width: number,
			height: number,
		) {
			const mul = (m: readonly number[], x: number, y: number, z: number, w: number) => [
				m[0]! * x + m[4]! * y + m[8]! * z + m[12]! * w,
				m[1]! * x + m[5]! * y + m[9]! * z + m[13]! * w,
				m[2]! * x + m[6]! * y + m[10]! * z + m[14]! * w,
				m[3]! * x + m[7]! * y + m[11]! * z + m[15]! * w,
			];
			const eye = mul(cameraMatrices.inverse, point[0], point[1], point[2], 1);
			const clip = mul(cameraMatrices.projection, eye[0]!, eye[1]!, eye[2]!, eye[3]!);
			const w = clip[3]!;
			const ndcX = w !== 0 ? clip[0]! / w : Number.NaN;
			const ndcY = w !== 0 ? clip[1]! / w : Number.NaN;
			const px = Math.floor(((ndcX + 1) / 2) * width);
			const py = Math.floor(((1 - ndcY) / 2) * height);
			// Right-handed view space looks down -Z; affine view matrices keep eye[3] = 1.
			const inFront = eye[2]! < 0 && clip[3]! > 0;
			const inside =
				Number.isFinite(ndcX) &&
				Number.isFinite(ndcY) &&
				inFront &&
				px >= 0 &&
				px < width &&
				py >= 0 &&
				py < height;
			return {
				ndc: [ndcX, ndcY] as [number, number],
				pixel: [Math.min(width - 1, Math.max(0, px)), Math.min(height - 1, Math.max(0, py))] as [
					number,
					number,
				],
				inside,
			};
		}

		function pngFromPixels(
			width: number,
			height: number,
			write: (pixel: number, data: Uint8ClampedArray, offset: number) => void,
		): string | null {
			const canvas = document.createElement('canvas');
			canvas.width = width;
			canvas.height = height;
			const context = canvas.getContext('2d');
			if (context === null) return null;
			const image = context.createImageData(width, height);
			for (let p = 0; p < width * height; p += 1) {
				const offset = p * 4;
				write(p, image.data, offset);
				image.data[offset + 3] = 255;
			}
			context.putImageData(image, 0, 0);
			return canvas.toDataURL('image/png');
		}

		// Diagnostic PNG previews use the same sRGB transfer as display output;
		// this local copy keeps the optical World context free of presentation imports.
		const encodeByte = (value: number) => {
			const c = Math.min(1, Math.max(0, value));
			const encoded = c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
			return Math.round(encoded * 255);
		};

		function g3Readback(
			samples: readonly G3ReadbackSample[] = [],
			pixels: readonly (readonly [number, number])[] = [],
			/** Also hand over the pass's own arrays, for a comparison inside the page. */
			withPlanes = false,
		): unknown {
			if (lastG3Pass === null)
				return {
					available: false,
					reason: capturePasses ? 'no-final-pass-yet' : 'pass-capture-disabled',
				};
			const { pass, epoch: passEpoch, at, camera: cameraMatrices } = lastG3Pass;
			const width = pass.width;
			const height = pass.height;
			const count = width * height;
			const radiance = pass.radiance;
			let sumLuminance = 0;
			let maxLuminance = 0;
			let ownedByAlpha = 0;
			let finite = true;
			const luminances = new Float32Array(count);
			const ownedLuminances: number[] = [];
			for (let p = 0; p < count; p += 1) {
				const i = p * 4;
				const r = radiance[i]!;
				const g = radiance[i + 1]!;
				const b = radiance[i + 2]!;
				const a = radiance[i + 3]!;
				if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
					finite = false;
					continue;
				}
				const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
				if (a > 0) {
					ownedByAlpha += 1;
					ownedLuminances.push(lum);
				}
				luminances[p] = lum;
				sumLuminance += lum;
				maxLuminance = Math.max(maxLuminance, lum);
			}
			const sorted = Array.from(luminances).sort((a, b) => a - b);
			// Diagnostic preview exposure uses owned pixels only: unowned pixels
			// are zero-filled and would otherwise force p95 to 0 and gain to 1e6.
			const ownedSorted = ownedLuminances.sort((a, b) => a - b);
			const p95 =
				ownedSorted.length > 0
					? (ownedSorted[Math.min(ownedSorted.length - 1, Math.floor(ownedSorted.length * 0.95))] ??
						0)
					: 0;
			const previewGain = p95 > 0 ? 1 / p95 : 1;
			const images: Record<string, string | null> = {
				radiance: pngFromPixels(width, height, (p, data, offset) => {
					const i = p * 4;
					data[offset] = encodeByte(radiance[i]! * previewGain);
					data[offset + 1] = encodeByte(radiance[i + 1]! * previewGain);
					data[offset + 2] = encodeByte(radiance[i + 2]! * previewGain);
				}),
			};
			let g4Summary: unknown = null;
			if (pass.g4) {
				const channels = pass.g4.channels;
				const names = ['ordinary', 'retainedQ', 'explicitU', 'combined'] as const;
				const channelStats: Record<
					string,
					{ sum: number; max: number; nonzero: number; nonFinite: number }
				> = {};
				for (const name of names) {
					const array = channels[name];
					let sum = 0;
					let max = 0;
					let nonzero = 0;
					let nonFinite = 0;
					for (let i = 0; i < array.length; i += 1) {
						const value = array[i]!;
						if (!Number.isFinite(value)) {
							nonFinite += 1;
							continue;
						}
						sum += value;
						if (value > max) max = value;
						if (value > 0) nonzero += 1;
					}
					channelStats[name] = { sum, max, nonzero, nonFinite };
				}
				let recomputedMaxAdditiveError = 0;
				for (let p = 0; p < count; p += 1) {
					const k = p * 3;
					for (let c = 0; c < 3; c += 1) {
						const sum =
							channels.ordinary[k + c]! + channels.retainedQ[k + c]! + channels.explicitU[k + c]!;
						const error = Math.abs(channels.combined[k + c]! - sum);
						if (Number.isFinite(error) && error > recomputedMaxAdditiveError)
							recomputedMaxAdditiveError = error;
					}
				}
				g4Summary = {
					publicationVersion: pass.g4.publicationVersion,
					qualified: pass.g4.qualified,
					diagnostic: pass.g4.diagnostic,
					labels: [...pass.g4.labels],
					additiveTolerance: pass.g4.additiveTolerance,
					maxAdditiveError: pass.g4.maxAdditiveError,
					recomputedMaxAdditiveError,
					additiveOk: pass.g4.additiveOk,
					ownedPixels: pass.g4.ownedPixels,
					qualifiedPixels: pass.g4.qualifiedPixels,
					provisionalPixels: pass.g4.provisionalPixels,
					refusedPixels: pass.g4.refusedPixels,
					dispersivePixels: pass.g4.dispersivePixels,
					coverage: { ...pass.g4.coverage },
					fractional: pass.g4.fractional === undefined ? null : { ...pass.g4.fractional },
					channels: channelStats,
				};
				for (const name of ['retainedQ', 'explicitU', 'combined'] as const) {
					const array = channels[name];
					const gain = 1 / Math.max(1e-9, channelStats[name]!.max);
					images[name] = pngFromPixels(width, height, (p, data, offset) => {
						const k = p * 3;
						data[offset] = encodeByte(array[k]! * gain);
						data[offset + 1] = encodeByte(array[k + 1]! * gain);
						data[offset + 2] = encodeByte(array[k + 2]! * gain);
					});
				}
			}
			const projectedSamples = samples.map((sample) => {
				const projected = projectForPass(sample.position, cameraMatrices, width, height);
				if (!projected.inside)
					return {
						name: sample.name,
						ndc: projected.ndc,
						pixel: projected.pixel,
						inside: false,
						radiance: null,
						channels: null,
					};
				const [px, py] = projected.pixel;
				const p = py * width + px;
				const i = p * 4;
				const k = p * 3;
				return {
					name: sample.name,
					ndc: projected.ndc,
					pixel: projected.pixel,
					inside: true,
					radiance: [radiance[i]!, radiance[i + 1]!, radiance[i + 2]!, radiance[i + 3]!],
					channels: pass.g4
						? {
								ordinary: [
									pass.g4.channels.ordinary[k]!,
									pass.g4.channels.ordinary[k + 1]!,
									pass.g4.channels.ordinary[k + 2]!,
								],
								retainedQ: [
									pass.g4.channels.retainedQ[k]!,
									pass.g4.channels.retainedQ[k + 1]!,
									pass.g4.channels.retainedQ[k + 2]!,
								],
								explicitU: [
									pass.g4.channels.explicitU[k]!,
									pass.g4.channels.explicitU[k + 1]!,
									pass.g4.channels.explicitU[k + 2]!,
								],
								combined: [
									pass.g4.channels.combined[k]!,
									pass.g4.channels.combined[k + 1]!,
									pass.g4.channels.combined[k + 2]!,
								],
							}
						: null,
				};
			});
			const rawPixels = pixels.map(([x, y]) => {
				const px = Math.min(width - 1, Math.max(0, Math.floor(x)));
				const py = Math.min(height - 1, Math.max(0, Math.floor(y)));
				const i = (py * width + px) * 4;
				return {
					pixel: [px, py] as [number, number],
					radiance: [radiance[i]!, radiance[i + 1]!, radiance[i + 2]!, radiance[i + 3]!],
				};
			});
			return {
				available: true,
				epoch: epochKey(passEpoch),
				currentEpoch: epochKey(opticalQueries.epoch()),
				epochCurrent: epochKey(passEpoch) === epochKey(opticalQueries.epoch()),
				at,
				ageMs: performance.now() - at,
				shown: g3Stage?.stats().shown ?? null,
				width,
				height,
				spp: pass.spp,
				owned: pass.owned,
				ownedByAlpha,
				unresolved: pass.unresolved,
				final: pass.final,
				closure: pass.closure,
				labels: [...pass.labels],
				milliseconds: pass.milliseconds,
				bytes: pass.bytes,
				stats: pass.stats,
				finite,
				radianceStats: {
					minLuminance: sorted[0] ?? 0,
					maxLuminance,
					meanLuminance: sumLuminance / count,
					p95Luminance: p95,
					previewGain,
				},
				g4: g4Summary,
				samples: projectedSamples,
				pixels: rawPixels,
				images,
				...(withPlanes
					? { planes: { width, height, radiance, channels: pass.g4?.channels ?? null } }
					: {}),
			};
		}

		const qualification = {
			snapshot(): unknown {
				return {
					surface: surfaceName,
					epoch: opticalQueries.epoch(),
					epochKey: epochKey(opticalQueries.epoch()),
					dependencyKey: opticalQueries.dependencyKey(),
					illumination: fieldMeta(),
					illuminationDemand,
					localPhase,
					localStats,
					revision,
					localRevision: localPhase === 'local' ? revision : localPhase === 'fallback' ? -1 : 0,
					selectionRevision,
					skylight: skylight?.stats() ?? null,
					g3: g3Stage?.stats() ?? null,
					caustic: causticController?.stats() ?? null,
					causticNavigation: causticNavigation?.status() ?? null,
					capacity: rendererState?.opticalCapacity.stats() ?? null,
					coordinator: opticalCoordinator.stats(),
					optical: opticalQueries.stats(),
					device: opticalQueries.deviceStats(),
					solidNavigation: solidNavigation.stats(),
					store: store.stats(),
					receivers: receivers.stats(),
					capturePasses,
					causticQualificationEnabled,
					lastPass:
						lastG3Pass === null
							? null
							: {
									at: lastG3Pass.at,
									epoch: epochKey(lastG3Pass.epoch),
									epochCurrent: epochKey(lastG3Pass.epoch) === epochKey(opticalQueries.epoch()),
									width: lastG3Pass.pass.width,
									height: lastG3Pass.pass.height,
									spp: lastG3Pass.pass.spp,
									owned: lastG3Pass.pass.owned,
									final: lastG3Pass.pass.final,
									labels: [...lastG3Pass.pass.labels],
									hasG4: lastG3Pass.pass.g4 !== undefined,
									g4Labels:
										lastG3Pass.pass.g4 === undefined ? null : [...lastG3Pass.pass.g4.labels],
									g4AdditiveOk: lastG3Pass.pass.g4?.additiveOk ?? null,
									g4MaxAdditiveError: lastG3Pass.pass.g4?.maxAdditiveError ?? null,
									g4RetainedQSum:
										lastG3Pass.pass.g4?.channels.retainedQ.reduce((a, b) => a + b, 0) ?? null,
								},
				};
			},
			sampleIllumination,
			/** Which places the display on screen has light for. */
			displayLayout: () => skylight?.displayLayout() ?? null,
			setPassCapture(enabled: boolean): unknown {
				capturePasses = enabled;
				if (!enabled) lastG3Pass = null;
				return { capturePasses };
			},
			/** Worker-side `produceCaustic` lifecycle and `job-scratch` residency (WS5 qualification). */
			causticWorkerStatus: () => opticalQueries.causticWorkerStatus(),
			setCausticEnabled(enabled: boolean): unknown {
				causticQualificationEnabled = enabled;
				invalidate();
				return { causticQualificationEnabled };
			},
			faultInjectStaleDraw(): unknown {
				const hook = (
					g3Stage as unknown as {
						qualification?: { injectStaleDrawFault?: () => unknown };
					} | null
				)?.qualification;
				return typeof hook?.injectStaleDrawFault === 'function'
					? hook.injectStaleDrawFault()
					: { armed: false, reason: 'g3-qualification-hook-unavailable' };
			},
			clearInjectedStaleDrawRecord(): unknown {
				const hook = (
					g3Stage as unknown as {
						qualification?: { clearInjectedStaleDrawRecord?: () => unknown };
					} | null
				)?.qualification;
				return typeof hook?.clearInjectedStaleDrawRecord === 'function'
					? hook.clearInjectedStaleDrawRecord()
					: { cleared: false, reason: 'g3-qualification-hook-unavailable' };
			},
			startTelemetry,
			stopTelemetry,
			telemetry: telemetrySnapshot,
			g3Readback,
			/** DEV-only fixture setup: retunes the craft ceramic caster for a high-index interface. */
			retuneQualificationCaster(patch: {
				readonly ior?: number;
				readonly metalness?: number;
				readonly specularIntensity?: number;
			}): unknown {
				let updated = 0;
				const materials: Record<string, unknown>[] = [];
				scene.traverse((object) => {
					const mesh = object as Object3D & { isMesh?: boolean; material?: unknown };
					if (!mesh.isMesh || !mesh.material) return;
					const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
					for (const value of list) {
						const material = value as {
							userData?: { craftSubstrate?: unknown };
							ior?: number;
							metalness?: number;
							specularIntensity?: number;
							roughness?: number;
							name?: string;
							type?: string;
							needsUpdate?: boolean;
						};
						if (material.userData?.craftSubstrate !== 'ceramic') continue;
						if (patch.ior !== undefined) material.ior = patch.ior;
						if (patch.metalness !== undefined) material.metalness = patch.metalness;
						if (patch.specularIntensity !== undefined)
							material.specularIntensity = patch.specularIntensity;
						material.needsUpdate = true;
						updated += 1;
						materials.push({
							name: material.name ?? null,
							type: material.type ?? null,
							ior: material.ior ?? null,
							metalness: material.metalness ?? null,
							roughness: material.roughness ?? null,
						});
					}
				});
				invalidate();
				opticalQueries.invalidate();
				return { updated, materials };
			},
			/** DEV-only live-pixel A/B gate for the raster navigation term. */
			setCausticNavigationPresentation(enabled: boolean, returned = enabled): unknown {
				const changed =
					renderResources?.skylight?.setCausticNavigationPresentation?.(enabled, returned) ?? null;
				invalidate();
				return { enabled: changed, inspect: this.causticNavigationInspection?.() ?? null };
			},
			/** DEV-only: the traced picture steps aside, so what is drawn can be compared by itself. */
			setTracedPresentation(enabled: boolean): void {
				tracedHidden = !enabled;
				invalidate();
			},
			/** DEV-only read-only summary of the receiver's caustic navigation banks. */
			causticNavigationInspection(): unknown {
				const inspect = renderResources?.skylight?.inspectCausticNavigation?.() ?? null;
				if (inspect === null) return null;
				const summarize = (values: Uint16Array, decode: number) => {
					let nonzero = 0;
					let peak = 0;
					let sum = 0;
					for (const half of values) {
						const value = DataUtils.fromHalfFloat(half) * decode;
						if (!(value > 0)) continue;
						nonzero += 1;
						sum += value;
						if (value > peak) peak = value;
					}
					return { count: values.length, nonzero, peak, sum };
				};
				const surfaces = inspect.surfaces;
				return {
					rawEnabled: inspect.rawEnabled,
					returnEnabled: inspect.returnEnabled,
					siteAllocated: inspect.siteAllocated,
					siteVersion: inspect.siteVersion,
					site: summarize(inspect.site, inspect.siteDecode),
					raw: surfaces
						? {
								decode: surfaces.raw.decode,
								...summarize(surfaces.raw.values, surfaces.raw.decode),
							}
						: null,
					ret: surfaces
						? {
								decode: surfaces.ret.decode,
								...summarize(surfaces.ret.values, surfaces.ret.decode),
							}
						: null,
					surfaceVersion: surfaces?.version ?? null,
				};
			},
		};
		const registry = ((
			window as { __biskiqWorldQualification?: Record<string, unknown> }
		).__biskiqWorldQualification ??= {});
		registry[surfaceName] = qualification;
		onDestroy(() => {
			stopTelemetry();
			if (registry[surfaceName] === qualification) delete registry[surfaceName];
		});
	}

	if (options.transfer?.() === true) {
		const owner = Symbol('local-reflection-transfer');
		const transfer: LocalReflectionTransfer = {
			get key() {
				return selection?.plan.key ?? '';
			},
			get box(): LocalReflectionBox | null {
				return selection?.room.box ?? null;
			},
			get origin(): LocalVec3 | null {
				return selection?.plan.origin ?? null;
			},
			contains(point, bounds) {
				if (selection === null) return false;
				return bounds === undefined
					? localBoxContains(selection.room.box, point)
					: localBoxContainsBounds(selection.room.box, bounds);
			},
			async faces(requestedKey, signal) {
				const combined = AbortSignal.any([signal, stageLifetime.signal]);
				const requestedEpoch = epoch;
				const expectedContent = selection?.plan.contentKey ?? null;
				if (expectedContent === null || selection?.plan.key !== requestedKey) return null;
				const current = () =>
					!combined.aborted &&
					epoch === requestedEpoch &&
					selection?.plan.key === requestedKey &&
					selection?.plan.contentKey === expectedContent;
				const settled = await awaitWithAbort(store.settled(), combined);
				if (!settled || !current()) return null;
				const installed = installedLocal;
				if (installed?.local?.contentKey !== expectedContent || !installed.readFaces) return null;
				const faces = await installed.readFaces(combined);
				if (!current() || faces?.key !== requestedKey || faces.contentKey !== expectedContent) {
					return null;
				}
				return faces;
			},
		};
		const release = activateLocalReflectionTransfer(owner, transfer);
		onDestroy(release);
	}

	onDestroy(() => {
		disposed = true;
		stopCapacityObserver?.();
		stopCoordinatorObserver?.();
		stopCausticObserver?.();
		cancelProbe();
		stageLifetime.abort();
		releaseOpticalAssets?.();
		if (typeof document !== 'undefined') {
			document.removeEventListener('visibilitychange', onVisibility);
		}
		if (rendererState?.opticalCoordinator === opticalCoordinator) {
			rendererState.opticalCoordinator = null;
		}
		opticalQueries.dispose();
		opticalCoordinator.dispose();
		clearFallbackTimer();
		unsubscribeLocal();
		store.dispose();
		receivers.dispose();
		capture.dispose();
	});
	return setContext(KEY, reflections);
}

export function useWorldReflections() {
	return getContext<ReturnType<typeof provideWorldReflections> | undefined>(KEY);
}
