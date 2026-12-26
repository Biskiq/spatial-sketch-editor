// @vitest-environment jsdom
/**
 * X1 · bounded, cancellable presentation probe lifecycle.
 *
 * Mounts the real World reflection scope with only the optical worker client
 * stubbed. Demand, hidden Preview cancellation/resume, terminal failure with
 * one bounded restart, dependency invalidation and disposal are all observed
 * through the scope and its DEV diagnostics.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Group } from 'three';
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { SceneSkySource } from '@portfolio/project-model/units';

type ProbeInputStub = {
	readonly roots: readonly unknown[];
	readonly generation: number;
	readonly signal: AbortSignal;
	readonly sky: unknown;
	readonly reuse?: unknown;
};

const harness = vi.hoisted(() => ({
	calls: [] as ProbeInputStub[],
	pending: [] as Array<{
		readonly input: ProbeInputStub;
		readonly resolve: (value: unknown) => void;
		readonly reject: (reason: unknown) => void;
	}>,
	auto: null as null | ((input: ProbeInputStub) => unknown),
}));

vi.mock('$lib/render/illumination/probe', () => ({
	solvePresentationProbe: (input: ProbeInputStub) => {
		harness.calls.push(input);
		const auto = harness.auto?.(input);
		if (auto !== undefined) return Promise.resolve(auto);
		return new Promise((resolve, reject) => {
			harness.pending.push({ input, resolve, reject });
		});
	},
}));

vi.mock('@threlte/core', async () => {
	const { Scene } = await import('three');
	return {
		useThrelte: () => ({
			invalidate: vi.fn(),
			scene: new Scene(),
		}),
		useTask: () => ({ start: vi.fn(), stop: vi.fn() }),
	};
});

vi.mock('$lib/render/renderer-context', async () => {
	const { createWorldShelf } = await import('$lib/render/optics/world-shelf');
	return {
		tryUseCanvasRendererState: () => ({
			renderer: { init: async () => undefined },
			backend: 'webgpu',
		}),
		pageWorldShelf: () => createWorldShelf(),
	};
});

vi.mock('$lib/render/resources/render-resources', () => ({
	tryUseRenderResources: () => undefined,
}));

vi.mock('$lib/render/materials/world-reflection-pmrem', async () => {
	const { Texture } = await import('three');
	return {
		worldReflectionRequest: () => ({
			key: 'test',
			realize: async () => ({ texture: new Texture(), dispose: vi.fn() }),
		}),
	};
});

vi.mock('$lib/render/resources/local-reflection-capture', () => ({
	localCaptureFar: () => 12,
	localReflectionLiveProducts: () => 0,
	createLocalReflectionCapture: () => ({
		request: (plan: { key: string }) => ({
			key: plan.key,
			realize: async () => ({ texture: null, dispose: vi.fn() }),
		}),
		stats: () => ({ captures: 0 }),
		dispose: () => Promise.resolve(),
	}),
}));

import { flushSync, mount, unmount } from 'svelte';
import WorldReflectionScope from '$lib/render/WorldReflectionScope.svelte';
import { useWorldReflections } from '$lib/render/world-reflection-context.svelte';

type Scope = NonNullable<ReturnType<typeof useWorldReflections>>;

function fieldOutcome(input: { readonly generation: number }) {
	return {
		status: 'published',
		field: {
			key: 'probe-key',
			generation: input.generation,
			source: 'd1-presentation-probe',
			qualified: false,
			sample: () => ({
				sky: [0, 0, 0],
				direct: [1, 1, 1],
				firstDiffuse: [0, 0, 0],
				higherDiffuse: [0, 0, 0],
				named: {},
			}),
		},
	};
}

function mountScope() {
	const props = $state({
		layout: {} as CompiledLayoutGeometry,
		sky: null as SceneSkySource | null,
		previewing: false,
	});
	let scope: Scope | undefined;
	const target = document.createElement('div');
	const mounted = mount(WorldReflectionScope, {
		target,
		props: {
			get layout() {
				return props.layout;
			},
			get sky() {
				return props.sky;
			},
			get previewing() {
				return props.previewing;
			},
			children: (() => {
				scope = useWorldReflections();
			}) as unknown as import('svelte').Snippet,
		},
	});
	flushSync();
	if (scope === undefined) throw new Error('scope not provided');
	return {
		scope,
		props,
		dispose: () => unmount(mounted),
	};
}

let visibility: DocumentVisibilityState = 'visible';

function setVisibility(next: DocumentVisibilityState): void {
	visibility = next;
	document.dispatchEvent(new Event('visibilitychange'));
	flushSync();
}

function studioSky(): SceneSkySource {
	return {
		preset: 'studio',
		time: 12,
		heading: 0,
		arcHeight: 45,
		haze: 0.1,
		exposure: 0,
		softness: 0.5,
		sunShadows: true,
		moon: { color: '#ffffff', strength: 0.1 },
		skyColor: '#87ceeb',
		groundColor: '#808080',
	};
}

const illuminationState = () =>
	(
		window as Window & {
			__biskiqIlluminationControl?: { state: () => Record<string, unknown> };
		}
	).__biskiqIlluminationControl?.state() ?? null;

async function advance(ms: number): Promise<void> {
	await vi.advanceTimersByTimeAsync(ms);
	flushSync();
	await Promise.resolve();
	flushSync();
}

async function settlePublished(upToCall = harness.calls.length - 1): Promise<void> {
	const call = harness.calls[upToCall];
	const index = harness.pending.findIndex((pending) => pending.input === call);
	const pending = index >= 0 ? harness.pending[index] : undefined;
	if (pending === undefined) throw new Error(`no pending probe for call ${upToCall}`);
	harness.pending.splice(index, 1);
	pending.resolve(fieldOutcome(pending.input));
	await Promise.resolve();
	await Promise.resolve();
	flushSync();
}

describe('X1 · bounded presentation probe lifecycle', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		harness.calls.length = 0;
		harness.pending.length = 0;
		harness.auto = null;
		visibility = 'visible';
		Object.defineProperty(document, 'visibilityState', {
			configurable: true,
			get: () => visibility,
		});
	});
	afterEach(() => {
		vi.useRealTimers();
		Reflect.deleteProperty(document, 'visibilityState');
		delete (window as Window & { __biskiqIlluminationControl?: unknown })
			.__biskiqIlluminationControl;
	});

	it('bounds failure to one restart and waits for a meaningful dependency change', async () => {
		harness.auto = () => ({ status: 'failed', reason: 'solver-failed' });
		const view = mountScope();
		const unregister = view.scope.registerCaptureRoot(new Group(), 'content');
		const release = view.scope.acquireIllumination();
		flushSync();
		expect(harness.calls).toHaveLength(0);
		await advance(25);
		expect(harness.calls).toHaveLength(1);
		await advance(300);
		expect(harness.calls).toHaveLength(2);
		await advance(2000);
		expect(harness.calls).toHaveLength(2);
		expect(illuminationState()?.failures).toBe(2);
		expect(illuminationState()?.phase).toBe('failed');

		// A world edit is a meaningful dependency change: it retries once more.
		view.scope.markWorldChanged('source');
		flushSync();
		await advance(25);
		expect(harness.calls).toHaveLength(3);
		await advance(300);
		expect(harness.calls).toHaveLength(4);
		await advance(2000);
		expect(harness.calls).toHaveLength(4);

		release();
		unregister();
		view.dispose();
	});

	it('cancels on hidden Preview and demand release, and resumes only while active', async () => {
		const view = mountScope();
		const unregister = view.scope.registerCaptureRoot(new Group(), 'content');
		// Hidden Preview: presentation demand alone starts no optical work.
		view.props.previewing = true;
		flushSync();
		const release = view.scope.acquireIllumination();
		await advance(500);
		expect(harness.calls).toHaveLength(0);

		// Unhide: work starts once.
		view.props.previewing = false;
		flushSync();
		await advance(25);
		expect(harness.calls).toHaveLength(1);
		const first = harness.calls[0]!;
		expect(first.signal.aborted).toBe(false);

		// Hide again: the in-flight probe is cancelled and no timer retries.
		view.props.previewing = true;
		flushSync();
		expect(first.signal.aborted).toBe(true);
		await advance(1000);
		expect(harness.calls).toHaveLength(1);
		expect(illuminationState()?.cancellations).toBeGreaterThanOrEqual(1);

		// Unhide resumes; a published field is cached across demand release/reacquire.
		view.props.previewing = false;
		flushSync();
		await advance(25);
		expect(harness.calls).toHaveLength(2);
		await settlePublished();
		expect(view.scope.illumination?.generation).toBe(1);
		expect(illuminationState()?.probes).toBe(1);

		release();
		flushSync();
		expect(illuminationState()?.wanted).toBe(0);
		await advance(500);
		expect(harness.calls).toHaveLength(2);

		const again = view.scope.acquireIllumination();
		await advance(500);
		expect(harness.calls).toHaveLength(2);
		expect(view.scope.illumination?.generation).toBe(1);

		// A dependency edit clears the cached field immediately; with demand
		// released it starts no work, and the next demand starts a new generation.
		again();
		view.scope.markWorldChanged('source');
		flushSync();
		expect(view.scope.illumination).toBeNull();
		await advance(500);
		expect(harness.calls).toHaveLength(2);

		const pending = view.scope.acquireIllumination();
		await advance(25);
		expect(harness.calls).toHaveLength(3);
		const inflight = harness.calls[2]!;
		expect(inflight.signal.aborted).toBe(false);
		// A second consumer's acquisition does not start a second probe.
		const duplicate = view.scope.acquireIllumination();
		await advance(500);
		expect(harness.calls).toHaveLength(3);
		await settlePublished();
		expect(view.scope.illumination?.generation).toBe(2);

		pending();
		duplicate();
		flushSync();
		await advance(500);
		expect(harness.calls).toHaveLength(3);
		unregister();
		view.dispose();
	});

	it('keeps an effect-held demand stable when a field publishes', async () => {
		const view = mountScope();
		const unregister = view.scope.registerCaptureRoot(new Group(), 'content');
		let release: (() => void) | null = null;
		const stop = $effect.root(() => {
			$effect(() => {
				release = view.scope.acquireIllumination();
				return () => release?.();
			});
		});
		flushSync();
		const before = illuminationState();
		expect(before?.demand).toBe(1);
		expect(before?.demandRevision).toBe(1);
		await advance(25);
		expect(harness.calls).toHaveLength(1);
		await settlePublished();
		expect(view.scope.illumination?.generation).toBe(1);
		const after = illuminationState();
		expect(after?.demand).toBe(1);
		expect(after?.demandRevision).toBe(1);
		expect(after?.dependencyRevision).toBe(before?.dependencyRevision);
		expect(after?.cancellations).toBe(before?.cancellations);
		expect(after?.probes).toBe(1);
		await advance(500);
		expect(harness.calls).toHaveLength(1);
		stop();
		unregister();
		view.dispose();
	});

	it('verifies a suspected optical change and reuses the field when the dependency is unchanged', async () => {
		const view = mountScope();
		const unregister = view.scope.registerCaptureRoot(new Group(), 'content');
		const release = view.scope.acquireIllumination();
		await advance(25);
		expect(harness.calls).toHaveLength(1);
		await settlePublished();
		expect(view.scope.illumination?.generation).toBe(1);
		const before = illuminationState();
		expect(before?.probes).toBe(1);
		expect(before?.demandRevision).toBe(1);

		harness.auto = (input) =>
			input.reuse ? { status: 'reused', field: input.reuse } : undefined;
		// A presentation edit can republish scene objects; the field stays hidden
		// only until the capture dependency confirms the input key is unchanged.
		view.scope.markWorldChanged('source');
		flushSync();
		expect(view.scope.illumination).toBeNull();
		await advance(25);
		expect(harness.calls).toHaveLength(2);
		const reused = illuminationState();
		expect(reused?.reuses).toBe(1);
		expect(reused?.probes).toBe(1);
		expect(reused?.demandRevision).toBe(before?.demandRevision);
		expect(reused?.phase).toBe('idle');
		expect(view.scope.illumination?.generation).toBe(1);

		// An actual change publishes a new generation and increments the solve count.
		harness.auto = (input) => {
			if (!input.reuse) return undefined;
			return {
				status: 'published',
				field: {
					...fieldOutcome({ generation: input.generation }).field,
					key: 'probe-key-2'
				}
			};
		};
		view.scope.markWorldChanged('source');
		flushSync();
		expect(view.scope.illumination).toBeNull();
		await advance(25);
		expect(harness.calls).toHaveLength(3);
		expect(illuminationState()?.probes).toBe(2);
		expect(view.scope.illumination?.key).toBe('probe-key-2');
		expect(view.scope.illumination?.generation).toBe(2);
		release();
		unregister();
		view.dispose();
	});

	it('keeps a pending probe when an equivalent sky object is republished', async () => {
		const view = mountScope();
		const unregister = view.scope.registerCaptureRoot(new Group(), 'content');
		view.props.sky = studioSky();
		flushSync();
		const release = view.scope.acquireIllumination();
		flushSync();
		expect(harness.calls).toHaveLength(0);
		// Same sky content in a new object: the dependency revision is unchanged.
		const republished = studioSky();
		view.props.sky = republished;
		flushSync();
		await advance(25);
		expect(harness.calls).toHaveLength(1);
		expect(JSON.stringify(harness.calls[0]!.sky)).toBe(JSON.stringify(republished));
		await settlePublished();
		expect(view.scope.illumination?.generation).toBe(1);
		await advance(500);
		expect(harness.calls).toHaveLength(1);
		release();
		unregister();
		view.dispose();
	});

	it('cancels a pending probe on document hide and starts it once on show', async () => {
		const view = mountScope();
		const unregister = view.scope.registerCaptureRoot(new Group(), 'content');
		const release = view.scope.acquireIllumination();
		flushSync();
		expect(view.props.previewing).toBe(false);
		expect(harness.calls).toHaveLength(0);
		setVisibility('hidden');
		await advance(500);
		expect(harness.calls).toHaveLength(0);
		setVisibility('visible');
		await advance(25);
		expect(harness.calls).toHaveLength(1);
		await settlePublished();
		expect(view.scope.illumination?.generation).toBe(1);
		release();
		unregister();
		view.dispose();
	});

	it('recovers an in-flight probe cancelled by document hide and show without Preview suspension', async () => {
		const view = mountScope();
		const unregister = view.scope.registerCaptureRoot(new Group(), 'content');
		const release = view.scope.acquireIllumination();
		flushSync();
		await advance(25);
		expect(harness.calls).toHaveLength(1);
		const inFlight = harness.calls[0]!;
		expect(view.props.previewing).toBe(false);
		setVisibility('hidden');
		expect(inFlight.signal.aborted).toBe(true);
		// The optical client reports the hidden cancellation; it must not pin the signature.
		const pendingIndex = harness.pending.findIndex((pending) => pending.input === inFlight);
		if (pendingIndex >= 0) {
			const [pending] = harness.pending.splice(pendingIndex, 1);
			pending!.resolve({ status: 'cancelled', reason: 'hidden' });
		}
		await Promise.resolve();
		flushSync();
		await advance(500);
		expect(harness.calls).toHaveLength(1);
		setVisibility('visible');
		await advance(25);
		expect(harness.calls).toHaveLength(2);
		await settlePublished();
		expect(view.scope.illumination?.generation).toBe(1);
		// A verified cached field needs no second solve after another hide/show.
		setVisibility('hidden');
		setVisibility('visible');
		await advance(500);
		expect(harness.calls).toHaveLength(2);
		release();
		unregister();
		view.dispose();
	});

	it('does not start work while hidden and resumes demand and dependency changes on show', async () => {
		const view = mountScope();
		const unregister = view.scope.registerCaptureRoot(new Group(), 'content');
		setVisibility('hidden');
		const release = view.scope.acquireIllumination();
		flushSync();
		await advance(500);
		expect(harness.calls).toHaveLength(0);
		setVisibility('visible');
		await advance(25);
		expect(harness.calls).toHaveLength(1);
		await settlePublished();
		expect(view.scope.illumination?.generation).toBe(1);
		// A dependency change while hidden masks the field and waits for show.
		setVisibility('hidden');
		view.scope.markWorldChanged('source');
		flushSync();
		expect(view.scope.illumination).toBeNull();
		await advance(500);
		expect(harness.calls).toHaveLength(1);
		setVisibility('visible');
		await advance(25);
		expect(harness.calls).toHaveLength(2);
		await settlePublished();
		expect(view.scope.illumination?.generation).toBe(2);
		await advance(500);
		expect(harness.calls).toHaveLength(2);
		release();
		unregister();
		view.dispose();
	});

	it('cancels pending work on release and aborts on disposal without publishing late results', async () => {
		const view = mountScope();
		const unregister = view.scope.registerCaptureRoot(new Group(), 'content');
		const release = view.scope.acquireIllumination();
		await advance(25);
		expect(harness.calls).toHaveLength(1);
		const first = harness.calls[0]!;
		release();
		flushSync();
		expect(first.signal.aborted).toBe(true);
		await advance(500);
		expect(harness.calls).toHaveLength(1);

		const releaseAgain = view.scope.acquireIllumination();
		await advance(25);
		expect(harness.calls).toHaveLength(2);
		const second = harness.calls[1]!;
		const pending = harness.pending[0]!;
		harness.pending.length = 0;
		view.dispose();
		expect(second.signal.aborted).toBe(true);
		pending.resolve(fieldOutcome(pending.input));
		await Promise.resolve();
		await Promise.resolve();
		expect(illuminationState()?.probes).toBe(0);
		releaseAgain();
		unregister();
	});
});
