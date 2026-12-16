/**
 * The World reflection scope: accepted optical participants, P5 analytic
 * choices, and LF3's receiver-selected local capture per Canvas generation.
 *
 * Display reproduction and exposure never enter optical keys or capture inputs;
 * only layout, accepted sky, arrived textures and Scene content bump the epoch.
 */
import { useTask, useThrelte } from '@threlte/core';
import { getContext, onDestroy, setContext, untrack } from 'svelte';
import type { Object3D, Scene } from 'three';
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { LayoutSurfaceRef } from '@portfolio/layout-core/plan';
import { isGeographicSky, type SceneSkySource } from '@portfolio/project-model/units';
import { solvePresentationProbe } from './illumination/probe';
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
import { tryUseCanvasRendererState } from './renderer-context';
import { tryUseRenderResources } from './resources/render-resources';
import { createWorldOpticalQueries } from './optics/client';
import { createOpticalCoordinator } from './optics/coordinator';
import { waitForGpuSubmission } from './optics/gpu-completion';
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
import { faceSummary } from './reflection/face-summary';
const KEY = Symbol('World reflections');
const ORIGIN_CLEARANCE = 0.02;
const FALLBACK_WAIT_MS = 1_000;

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
	const sources = $derived.by(() => {
		void geographicProductRevision;
		return worldReflectionSources(acceptedSky, undefined, { allowSyncGeographic: false });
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
	const casters = tryUseRenderResources()?.casters;
	let opticalQueriesRef: ReturnType<typeof createWorldOpticalQueries> | null = null;
	const opticalCoordinator = createOpticalCoordinator({
		interactionTargetMs: 24,
		idleResumeMs: 80,
		workerPoolLimit: 1,
		gpuCompletion: () => waitForGpuSubmission(rendererState?.renderer ?? null),
		onDeviceRetire: (generation) => {
			opticalQueriesRef?.setDeviceGeneration(generation);
		},
	});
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
	useTask(() => solidNavigation.frame(), { autoInvalidate: false });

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
	);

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
	const skyContentIdentity = (sky: SceneSkySource | null): string | null =>
		sky === null ? null : JSON.stringify(sky);
	const probeSignature = () => `${opticalDependencyRevision}|${illuminationDemandRevision}`;
	const probePhase = () =>
		probeController !== null
			? 'running'
			: probeTimer !== null
				? 'scheduled'
				: probeFailureSignature !== null
					? 'failed'
					: 'idle';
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

	function localAdmission() {
		const accepted = opticalQueries.epoch();
		const acceptedRevision = `${accepted.source}:${accepted.assets}:${accepted.acceptance}`;
		const dependencySignature = [
			accepted.project,
			acceptedRevision,
			sources?.interior.key ?? 'none',
			pendingPlan?.contentKey ?? selection?.plan.contentKey ?? 'none',
		].join('|');
		opticalCoordinator.bindAccepted({
			project: accepted.project,
			epoch: accepted,
			acceptedRevision,
		});
		opticalCoordinator.setDependency('local-reflection', dependencySignature);
		return {
			project: accepted.project,
			epoch: accepted,
			acceptedRevision,
			dependencySignature,
			deviceGeneration: opticalCoordinator.stats().deviceGeneration,
		};
	}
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

	function requestCapture(retry = false): void {
		if (
			disposed ||
			captureSuspended ||
			skylight?.blocksReflectionCapture() ||
			pendingPlan === null ||
			captureRequestedKey === pendingPlan.key
		)
			return;
		if (installedLocal !== null && installedLocal.local !== undefined) return;
		captureRequestedKey = pendingPlan.key;
		clearFallbackTimer();
		const request = capture.request(pendingPlan);
		handles.local.request(retry ? { ...request, retry: true } : request);
	}

	const unsubscribeLocal = handles.local.binding.subscribe((installed) => {
		installedLocal = installed;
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
		localPhase = 'fallback';
		// The fallback is requested first and the capture follows its install, so an
		// already-admitted metal keeps P5's field instead of blinking to none.
		requestFallback();
		if (installedLocal !== null && installedLocal.local === undefined) requestCapture();
		clearFallbackTimer();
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
		if (pendingPlan !== null && installedLocal?.local === undefined) {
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
		opticalQueries.invalidate();
		if (suspended) {
			cancelProbe();
			clearFallbackTimer();
			if (installedLocal?.local === undefined) {
				epoch += 1;
				pendingPlan = null;
				captureRequestedKey = null;
				if (sources !== null && rendererState?.renderer !== null) requestFallback();
			}
		} else {
			scheduleProbe();
			if (installedLocal?.local === undefined) scheduleRefresh();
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
		opticalQueries.invalidate();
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
			requestFallback();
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
				opticalQueries.invalidate();
				skylight?.geometryChanged();
				markOpticalDependencyChanged();
				scheduleRefresh();
			};
		},
		markWorldChanged(kind: 'source' | 'assets' = 'source') {
			if (kind === 'source') receiversMoved();
			opticalQueries.invalidate(kind);
			skylight?.geometryChanged();
			markOpticalDependencyChanged();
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
