/**
 * The World reflection scope: the accepted optical participants, the P5
 * analytic choices, and LF3's receiver-selected local capture.
 *
 * LF2's independence is the rule here. The display reproduction recipe and the
 * World light sample cross this module unchanged: the local producer decides
 * *which* reflection a receiver carries; the captured radiance is the only field
 * a local receiver's environment contribution supplies. No global scene
 * environment, no authored light, no camera state and no Session overlay ever
 * enters the cube.
 *
 * What the scope owns per Canvas generation:
 *
 * 1. Three stable selections (P5 interior, P5 exterior and the local Room).
 * 2. The accepted-content epoch. Layout identity, Sky identity, arrived texture
 *    bytes and Scene content identity bump it; a capture that spans an epoch is
 *    cancelled instead of installed.
 * 3. The local selection: qualified Room, occupied-content clearance at the
 *    camera origin, and one bounded capture. The analytic interior field is
 *    requested first, so an admitted metal is never left without the reflection
 *    it had before the capture arrives.
 * 4. The inspection transfer, activated only by the editor Stage.
 */
import { useThrelte } from '@threlte/core';
import { getContext, onDestroy, setContext, untrack } from 'svelte';
import type { Object3D, Scene } from 'three';
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { LayoutSurfaceRef } from '@portfolio/layout-core/plan';
import type { SceneExposureHold, SceneSkySource } from '@portfolio/project-model/units';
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
	publishLocalReflectionDiagnostics,
	type LocalReflectionTransfer,
} from './resources/local-reflection-transfer';
import type { LocalBounds3 } from './reflection-bindings';
import { tryUseCanvasRendererState } from './renderer-context';
import { setLocalProjectionEnabled } from './resources/reflection-material';
import { scanReceivers, type ReceiverScan } from './reflection/receiver-scan';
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
import {
	reflectionAt,
	reflectionForSurface,
	reflectionRoomForSurface,
	worldReflectionSources,
	type ReflectionAnchor,
} from './world-reflection';

const KEY = Symbol('World reflections');
const ORIGIN_CLEARANCE = 0.02;
const FALLBACK_WAIT_MS = 1_000;

export type CaptureRole = 'shell' | 'content';

type Registration = {
	readonly object: Object3D;
	readonly role: CaptureRole;
};

type SelectedLocal = {
	readonly room: LocalReflectionRoom;
	readonly plan: LocalCapturePlan;
};

function rounded(value: number): string {
	return String(Math.round(value * 1e4) / 1e4);
}

function awaitWithAbort(promise: Promise<void>, signal: AbortSignal): Promise<boolean> {
	if (signal.aborted) return Promise.resolve(false);
	return new Promise<boolean>((resolve, reject) => {
		const onAbort = () => {
			signal.removeEventListener('abort', onAbort);
			resolve(false);
		};
		signal.addEventListener('abort', onAbort, { once: true });
		promise.then(
			() => {
				signal.removeEventListener('abort', onAbort);
				resolve(!signal.aborted);
			},
			(error) => {
				signal.removeEventListener('abort', onAbort);
				reject(error);
			},
		);
	});
}

export function provideWorldReflections(
	layout: () => CompiledLayoutGeometry,
	sky: () => SceneSkySource | null,
	options: {
		readonly transfer?: () => boolean;
		readonly exposureHold?: () => SceneExposureHold | undefined;
	} = {},
) {
	const { invalidate, scene } = useThrelte();
	const rendererState = tryUseCanvasRendererState();
	const acceptedSky = $derived(sky());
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
	const geometry = $derived(layout());

	let revision = $state(0);
	let localPhase = $state<'none' | 'fallback' | 'local'>('none');
	let localStats = $state<LocalCaptureStats | null>(null);
	let epoch = 0;
	let layoutIdentity: CompiledLayoutGeometry | null = null;
	let skyIdentity: SceneSkySource | null | undefined;
	let holdIdentity: SceneExposureHold | undefined;
	const registrations: Registration[] = [];
	let selection: SelectedLocal | null = null;
	/** Bumped only when the selected Room (and therefore receiver membership) changes. */
	let selectionRevision = $state(0);
	let pendingPlan: LocalCapturePlan | null = null;
	let captureRequestedKey: string | null = null;
	let installedLocal: InstalledReflection | null = null;
	let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
	let refreshQueued = false;
	/** DEV evidence switch: keep the local binding but compare its analytic fallback. */
	let localEnabled = true;
	let disposed = false;
	const stageLifetime = new AbortController();

	const store = createReflectionStore(() => {
		revision = untrack(() => revision) + 1;
		invalidate();
		publish();
	});
	const handles = {
		interior: store.createHandle('analytic'),
		exterior: store.createHandle('analytic'),
		local: store.createHandle('local'),
	};

	const capture = createLocalReflectionCapture({
		renderer: () => rendererState?.renderer ?? null,
		backend: () => rendererState?.backend ?? 'webgpu',
		scene: () => scene as Scene | null,
		captureRoots: () => registrations.map((registration) => registration.object),
		epoch: () => epoch,
		captureScope: () => rendererState,
		onStats: (stats) => {
			localStats = stats;
			publish();
		},
	});

	/** The room owner of a surface, when the compiled identity names one. */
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

	/** Describe the World in which the next capture would be made. */
	function contentKey(room: LocalReflectionRoom, origin: LocalVec3, far: number): string {
		return [
			boxKey(room.box),
			`epoch=${epoch}`,
			`origin=${origin.map(rounded).join(',')}`,
			`far=${rounded(far)}`,
			`sky=${sources?.interior.key ?? 'none'}`,
		].join('|');
	}

	function readReceivers(rooms: readonly LocalReflectionRoom[]): ReceiverScan {
		return scanReceivers(registrations, rooms);
	}

	function clearFallbackTimer(): void {
		if (fallbackTimer === null) return;
		clearTimeout(fallbackTimer);
		fallbackTimer = null;
	}

	/** Start the capture once the accepted fallback is installed (or has waited long enough). */
	function requestCapture(): void {
		if (disposed || pendingPlan === null || captureRequestedKey === pendingPlan.key) return;
		if (installedLocal !== null && installedLocal.local !== undefined) return;
		captureRequestedKey = pendingPlan.key;
		clearFallbackTimer();
		handles.local.request(capture.request(pendingPlan));
	}

	/** The local binding's installs drive the fallback-then-capture sequence. */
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

	/** The local handle always holds P5's accepted interior field until a cube is installed. */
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
		if (disposed) return;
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
		const receiverScan = rooms.length === 0 ? null : readReceivers(rooms);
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
		selection = { room, plan };
		// Surfaces and scene models that already hold an analytic binding must
		// re-evaluate their owner when the local Room is first selected or moves.
		selectionRevision += 1;
		pendingPlan = plan;
		captureRequestedKey = null;
		localPhase = 'fallback';
		// The fallback is requested first and the capture follows its install, so an
		// already-admitted metal keeps P5's field instead of blinking to none.
		requestFallback();
		// If the fallback was already the accepted payload, the capture can start
		// now; otherwise its install (or the bounded wait) starts it.
		if (installedLocal !== null && installedLocal.local === undefined) requestCapture();
		clearFallbackTimer();
		fallbackTimer = setTimeout(() => {
			fallbackTimer = null;
			requestCapture();
		}, FALLBACK_WAIT_MS);
		invalidate();
		publish();
	}

	// Accepted layout and Sky identity are the optical source identity. Both bump
	// the epoch before the next refresh, so a capture in flight cannot publish
	// into the world that replaced it.
	$effect(() => {
		const next = geometry;
		if (layoutIdentity === next) return;
		layoutIdentity = next;
		epoch += 1;
		scheduleRefresh();
	});
	$effect(() => {
		const next = acceptedSky;
		if (skyIdentity === next) return;
		skyIdentity = next;
		epoch += 1;
		scheduleRefresh();
	});
	$effect(() => {
		const next = sources;
		const key = next === null ? undefined : JSON.stringify(acceptedSky);
		for (const choice of ['interior', 'exterior'] as const) {
			handles[choice].request(
				next === null || rendererState?.renderer === null
					? null
					: worldReflectionRequest(rendererState!.renderer, next[choice], key),
			);
		}
		// P5's interior field is the local handle's accepted fallback everywhere a
		// qualified receiver may draw, whether or not a capture is selected yet.
		if (next !== null) requestFallback();
	});

	const reflections = {
		forSurface(surface: LayoutSurfaceRef, compiled = geometry) {
			const owner = localSurfaceOwner(compiled, surface);
			// Only the selected Room carries the one local capture. Another
			// qualified Room keeps P5's declared analytic specular field.
			if (owner !== null && selection?.room.roomId === owner) return handles.local.binding;
			const category = reflectionForSurface(compiled, surface);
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
			return category === null ? null : handles[category].binding;
		},
		/** Register a world root whose meshes the capture camera may see. */
		registerCaptureRoot(object: Object3D, role: CaptureRole) {
			const registration = { object, role };
			registrations.push(registration);
			scheduleRefresh();
			return () => {
				const index = registrations.indexOf(registration);
				if (index >= 0) registrations.splice(index, 1);
				scheduleRefresh();
			};
		},
		/** An accepted content or texture arrival: a new capture source identity. */
		markWorldChanged() {
			epoch += 1;
			scheduleRefresh();
		},
		refresh: refreshLocal,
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
		settled: store.settled,
		stats: store.stats,
	};

	if (import.meta.env.DEV) {
		(
			window as Window & {
				__biskiqLocalReflectionControl?: {
					setEnabled(enabled: boolean): void;
					setProjectionEnabled(enabled: boolean): void;
					settled(): Promise<void>;
					state(): unknown;
					faces(): Promise<unknown>;
					facePixels(face: number): Promise<number[] | null>;
					disposeLocal(): Promise<void>;
				};
			}
		).__biskiqLocalReflectionControl = {
			setEnabled(enabled) {
				localEnabled = enabled;
				epoch += 1;
				scheduleRefresh();
			},
			setProjectionEnabled(enabled) {
				setLocalProjectionEnabled(enabled);
				invalidate();
			},
			async disposeLocal() {
				await capture.dispose();
			},
			async facePixels(face) {
				await store.settled();
				const installed = installedLocal;
				if (installed === null || installed.readFaces === undefined) return null;
				const faces = await installed.readFaces(new AbortController().signal);
				return faces === null ? null : Array.from(faces.faces[face] ?? []);
			},
			async faces() {
				await store.settled();
				const installed = installedLocal;
				if (installed === null || installed.readFaces === undefined) return null;
				const faces = await installed.readFaces(new AbortController().signal);
				if (faces === null) return null;
				return {
					size: faces.size,
					backend: faces.backend,
					contentKey: faces.contentKey,
					origin: faces.origin,
					box: faces.box,
					perFace: faces.faces.map((face) => {
						let max = 0;
						let sum = 0;
						const rgb = [0, 0, 0];
						let finite = true;
						for (let index = 0; index < face.length; index += 4) {
							const value = Math.max(face[index]!, face[index + 1]!, face[index + 2]!);
							if (!Number.isFinite(value)) finite = false;
							max = Math.max(max, value);
							sum += value;
							rgb[0] += face[index]!;
							rgb[1] += face[index + 1]!;
							rgb[2] += face[index + 2]!;
						}
						const pixels = face.length / 4;
						const centre = Math.floor(faces.size / 2);
						const centreOffset = (centre * faces.size + centre) * 4;
						return {
							max: +max.toFixed(4),
							mean: +(sum / pixels).toFixed(5),
							meanRgb: rgb.map((channel) => +(channel / pixels).toFixed(5)),
							centreRgb: [face[centreOffset]!, face[centreOffset + 1]!, face[centreOffset + 2]!],
							finite,
						};
					}),
				};
			},
			settled: store.settled,
			state: () => ({
				store: store.stats(),
				local: capture.stats(),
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
		};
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
				const settled = await awaitWithAbort(store.settled(), combined);
				if (
					!settled ||
					combined.aborted ||
					epoch !== requestedEpoch ||
					selection?.plan.key !== requestedKey ||
					selection?.plan.contentKey !== expectedContent
				)
					return null;
				// Capture the exact installed product synchronously. Its own read lease
				// keeps the cube alive until the CPU copy completes; a newer install
				// cannot turn this reply into a mix of two accepted worlds.
				const installed = installedLocal;
				if (
					installed === null ||
					installed.local === undefined ||
					installed.local.contentKey !== expectedContent ||
					installed.readFaces === undefined
				)
					return null;
				const faces = await installed.readFaces(combined);
				if (
					combined.aborted ||
					epoch !== requestedEpoch ||
					selection?.plan.key !== requestedKey ||
					selection?.plan.contentKey !== expectedContent ||
					faces?.key !== requestedKey ||
					faces.contentKey !== expectedContent
				)
					return null;
				return faces;
			},
		};
		const release = activateLocalReflectionTransfer(owner, transfer);
		onDestroy(release);
	}

	onDestroy(() => {
		disposed = true;
		stageLifetime.abort();
		clearFallbackTimer();
		unsubscribeLocal();
		store.dispose();
		capture.dispose();
	});
	return setContext(KEY, reflections);
}

export function useWorldReflections() {
	return getContext<ReturnType<typeof provideWorldReflections> | undefined>(KEY);
}
