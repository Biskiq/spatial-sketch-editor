// @vitest-environment jsdom
import { Group, Mesh, MeshStandardMaterial, BoxGeometry, Scene, Texture } from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import { SCENE_GEOGRAPHIC_NATURAL_ATMOSPHERE, geographicSkyFrom, type SceneSkySource } from '@portfolio/project-model/units';

const { captureStarts, currentEpochRef, solved } = vi.hoisted(() => ({
	/** The World's solved light, where a test needs one. */
	solved: { light: null as null | { follows: boolean; settled: boolean } },
	captureStarts: [] as Array<{
		readonly key: string;
		readonly contentKey: string;
		readonly signal: AbortSignal;
		readonly startEpoch: number;
		resolve(): void;
	}>,
	currentEpochRef: { read: (() => 0) as () => number },
}));

vi.mock('@threlte/core', async () => {
	const { Scene } = await import('three');
	return {
		useThrelte: () => ({
			invalidate: vi.fn(),
			scene: new Scene(),
			camera: { current: null },
		}),
		useTask: vi.fn(),
	};
});

vi.mock('$lib/render/skylight/world-skylight.svelte', () => ({
	provideSpatialSkylight: () => {
		const { light } = solved;
		if (light === null) return null;
		const known: Record<string, unknown> = {
			followsEdits: () => light.follows,
			blocksReflectionCapture: () => !light.settled,
		};
		return new Proxy(known, { get: (own, name) => own[name as string] ?? (() => null) });
	},
}));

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

vi.mock('$lib/render/materials/world-reflection-pmrem', async () => {
	const { Texture } = await import('three');
	return {
		worldReflectionRequest: (_renderer: unknown, source: { key: string }, acceptedKey?: string) => ({
			key: source.key,
			acceptedKey,
			async realize() {
				return { texture: new Texture(), dispose: vi.fn() };
			},
		}),
	};
});

vi.mock('$lib/render/resources/local-reflection-capture', async () => {
	const { Texture } = await import('three');
	return {
		localCaptureFar: () => 12,
		localReflectionLiveProducts: () => 0,
		createLocalReflectionCapture: (deps: { epoch: () => number }) => {
			currentEpochRef.read = deps.epoch;
			return {
				request(plan: { key: string; contentKey: string; box: unknown; origin: [number, number, number] }) {
					return {
						key: plan.key,
						realize(signal: AbortSignal) {
							const startEpoch = deps.epoch();
							return new Promise((resolve, reject) => {
								const onAbort = () => {
									const err = new Error('aborted');
									err.name = 'AbortError';
									reject(err);
								};
								if (signal.aborted) {
									onAbort();
									return;
								}
								signal.addEventListener('abort', onAbort, { once: true });
								captureStarts.push({
									key: plan.key,
									contentKey: plan.contentKey,
									signal,
									startEpoch,
									resolve: () => {
										signal.removeEventListener('abort', onAbort);
										resolve({
											texture: new Texture(),
											local: {
												kind: 'local' as const,
												box: plan.box,
												origin: plan.origin,
												contentKey: plan.contentKey,
											},
											dispose: vi.fn(),
										});
									},
								});
							});
						},
					};
				},
				stats: () => ({ captures: captureStarts.length }),
				dispose: vi.fn(),
			};
		},
	};
});

import { flushSync, mount, unmount } from 'svelte';
import {
	installGeographicOpticalProduct,
	resolveGeographicOpticalProduct,
} from '$lib/render/geographic-environment';
import WorldReflectionScope from '$lib/render/WorldReflectionScope.svelte';
import { useWorldReflections } from '$lib/render/world-reflection-context.svelte';

const TORONTO = { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 } as const;
const BASE_UTC = Math.floor(Date.UTC(2025, 5, 21, 16, 0, 0) / 1000);

function makeLayout(): CompiledLayoutGeometry {
	return {
		rooms: [
			{
				roomId: 'room-1',
				floorId: 'floor-1',
				overhead: 'closed',
				cover: 'closed',
				openSides: [],
				floorElevation: 0,
				ceilingElevation: 3,
				floorPolygon: [
					[-3, -3],
					[3, -3],
					[3, 3],
					[-3, 3],
				],
				ceilingPolygon: [
					[-3, -3],
					[3, -3],
					[3, 3],
					[-3, 3],
				],
				bounds2: { min: [-3, -3], max: [3, 3] },
				walls: [],
			},
		],
		walls: [],
		regions: [],
	} as unknown as CompiledLayoutGeometry;
}

function makeReceiverRoot(): Group {
	const root = new Group();
	const mesh = new Mesh(
		new BoxGeometry(0.4, 0.4, 0.4),
		new MeshStandardMaterial({ metalness: 0.9, roughness: 0.1 }),
	);
	mesh.position.set(1.5, 1, 1.5);
	mesh.updateMatrixWorld(true);
	root.add(mesh);
	return root;
}

async function flushMicrotasks(rounds = 6): Promise<void> {
	for (let i = 0; i < rounds; i += 1) {
		await Promise.resolve();
	}
}

describe('LF3 local reflection capture during geographic dial preview, commit and cancel', { timeout: 30_000 }, () => {
	it.each(['dial', 'cloud phase'])('%s aborts an in-flight capture on preview start, resumes on cancel, preserves installed cube on cancel, and waits for full product on commit', async (edit) => {
		captureStarts.length = 0;
		const clouds = { base: 420, top: 640, originX: 12, originZ: -3, phaseX: 0, phaseZ: 4, seed: 15, coverage: 0.5, opticalDepth: 3, precipitation: 0 };
		const sky1 = geographicSkyFrom({
			...(edit === 'cloud phase' ? { clouds } : {}),
			site: TORONTO,
			instant: { utcSeconds: BASE_UTC + 1111, offsetMinutes: -240 },
		});
		const sky2 = edit === 'cloud phase'
			? geographicSkyFrom({ ...sky1, clouds: { ...clouds, phaseX: 512 } })
			: geographicSkyFrom({
			site: TORONTO,
			instant: { utcSeconds: BASE_UTC + 5555, offsetMinutes: -240 },
			atmosphere: { ...SCENE_GEOGRAPHIC_NATURAL_ATMOSPHERE, aerosolOpticalDepth: 0.05 },
		});
		const product1 = resolveGeographicOpticalProduct(sky1, 'full');
		installGeographicOpticalProduct(product1);

		const layout = makeLayout();
		const props = $state({
			layout,
			sky: sky1 as SceneSkySource | null,
			previewing: false,
		});
		let scope: ReturnType<typeof useWorldReflections>;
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

		try {
			flushSync();
			expect(scope).toBeDefined();
			const reflections = scope!;
			const unregister = reflections.registerCaptureRoot(makeReceiverRoot(), 'content');
			await flushMicrotasks();

			// Subscribe to the local handle so the reflection store activates it.
			const binding = reflections.at([0, 1, 0], layout)!;
			const unsub = binding.subscribe(() => {});
			await flushMicrotasks();

			// 1. An LF3 local capture is now in flight for sky1.
			expect(captureStarts).toHaveLength(1);
			const firstCapture = captureStarts[0]!;
			expect(firstCapture.signal.aborted).toBe(false);
			expect(reflections.localPhase).toBe('fallback');

			// 2. User starts dragging the geographic dial (previewing = true).
			// The in-flight capture must abort immediately so mixed sky1/preview faces cannot publish.
			props.previewing = true;
			flushSync();
			await flushMicrotasks();

			expect(firstCapture.signal.aborted).toBe(true);
			expect(currentEpochRef.read()).toBeGreaterThan(firstCapture.startEpoch);
			expect(reflections.localPhase).toBe('fallback');
			expect(captureStarts).toHaveLength(1);

			// 3. User presses Escape (cancel): previewing returns to false with sky1 still accepted.
			// Because the previous capture was aborted, a clean capture resumes for sky1.
			props.previewing = false;
			flushSync();
			await flushMicrotasks();

			expect(captureStarts).toHaveLength(2);
			const resumedCapture = captureStarts[1]!;
			expect(resumedCapture.signal.aborted).toBe(false);
			resumedCapture.resolve();
			await flushMicrotasks();
			expect(reflections.localPhase).toBe('local');

			// 4. Starting and cancelling another drag when an accepted cube is already installed
			// must preserve the installed cube with zero rebakes.
			props.previewing = true;
			flushSync();
			await flushMicrotasks();
			expect(reflections.localPhase).toBe('local');
			expect(captureStarts).toHaveLength(2);

			props.previewing = false;
			flushSync();
			await flushMicrotasks();
			expect(reflections.localPhase).toBe('local');
			expect(captureStarts).toHaveLength(2);

			// 5. User commits a new geographic sky (sky2) whose full product is not yet cached:
			// local capture detaches and does not start until sky2's full product arrives.
			props.previewing = true;
			flushSync();
			await flushMicrotasks();
			props.sky = sky2;
			props.previewing = false;
			flushSync();
			await flushMicrotasks();

			expect(reflections.localPhase).not.toBe('local');
			expect(captureStarts).toHaveLength(2);

			// Once the worker installs sky2's full optical product, LF3 captures cleanly for sky2.
			const product2 = resolveGeographicOpticalProduct(sky2, 'full');
			installGeographicOpticalProduct(product2);
			flushSync();
			await flushMicrotasks();

			expect(captureStarts).toHaveLength(3);
			const commitCapture = captureStarts[2]!;
			expect(commitCapture.signal.aborted).toBe(false);
			expect(commitCapture.contentKey).not.toBe(resumedCapture.contentKey);
			expect(product2.opticalKey).not.toBe(product1.opticalKey);
			if (edit === 'cloud phase') {
				expect(product2.field.sample([0, 1, 0])).not.toEqual(product1.field.sample([0, 1, 0]));
			}
			commitCapture.resolve();
			await flushMicrotasks();
			expect(reflections.localPhase).toBe('local');

			unsub();
			unregister();
		} finally {
			unmount(mounted);
		}
	});

	it('keeps what metal mirrors when light follows an accepted Sky, until the Room is captured under it', async () => {
		captureStarts.length = 0;
		const light = { follows: true, settled: true };
		solved.light = light;
		vi.useFakeTimers();
		const sky = (seconds: number) =>
			geographicSkyFrom({ site: TORONTO, instant: { utcSeconds: BASE_UTC + seconds, offsetMinutes: -240 } });
		installGeographicOpticalProduct(resolveGeographicOpticalProduct(sky(2222), 'full'));
		const layout = makeLayout();
		const props = $state({ sky: sky(2222) as SceneSkySource });
		let scope: ReturnType<typeof useWorldReflections>;
		const mounted = mount(WorldReflectionScope, {
			target: document.createElement('div'),
			props: {
				layout,
				get sky() {
					return props.sky;
				},
				previewing: false,
				children: (() => {
					scope = useWorldReflections();
				}) as unknown as import('svelte').Snippet,
			},
		});
		try {
			flushSync();
			const reflections = scope!;
			reflections.registerCaptureRoot(makeReceiverRoot(), 'content');
			const phases: string[] = [];
			const unsub = reflections.at([0, 1, 0], layout)!.subscribe(() => phases.push(reflections.localPhase));
			await flushMicrotasks();
			captureStarts.at(-1)!.resolve();
			await flushMicrotasks();
			expect(reflections.localPhase).toBe('local');
			const before = captureStarts.length;
			phases.length = 0;

			props.sky = sky(6666);
			flushSync();
			await vi.advanceTimersByTimeAsync(300);
			expect(reflections.localPhase).toBe('local');
			expect(captureStarts).toHaveLength(before);

			light.settled = false;
			installGeographicOpticalProduct(resolveGeographicOpticalProduct(sky(6666), 'full'));
			flushSync();
			await flushMicrotasks();
			expect(reflections.localPhase).toBe('local');
			await vi.advanceTimersByTimeAsync(300);
			expect(captureStarts).toHaveLength(before + 1);
			expect(captureStarts[before]!.contentKey).not.toBe(captureStarts[before - 1]!.contentKey);
			captureStarts[before]!.resolve();
			await flushMicrotasks();
			expect(reflections.localPhase).toBe('local');
			expect(phases).not.toContain('fallback');
			unsub();
		} finally {
			solved.light = null;
			vi.useRealTimers();
			unmount(mounted);
		}
	});

	it('keeps what metal mirrors while edits are followed, and captures the Room anew once they rest', async () => {
		captureStarts.length = 0;
		const light = { follows: true, settled: true };
		solved.light = light;
		vi.useFakeTimers();
		const sky = geographicSkyFrom({ site: TORONTO, instant: { utcSeconds: BASE_UTC + 1111, offsetMinutes: -240 } });
		installGeographicOpticalProduct(resolveGeographicOpticalProduct(sky, 'full'));
		const layout = makeLayout();
		let scope: ReturnType<typeof useWorldReflections>;
		const mounted = mount(WorldReflectionScope, {
			target: document.createElement('div'),
			props: {
				layout,
				sky,
				previewing: false,
				children: (() => {
					scope = useWorldReflections();
				}) as unknown as import('svelte').Snippet,
			},
		});
		try {
			flushSync();
			const reflections = scope!;
			reflections.registerCaptureRoot(makeReceiverRoot(), 'content');
			const unsub = reflections.at([0, 1, 0], layout)!.subscribe(() => {});
			await flushMicrotasks();
			captureStarts.at(-1)!.resolve();
			await flushMicrotasks();
			expect(reflections.localPhase).toBe('local');
			const before = captureStarts.length;

			// A drag: an edit every 50 ms, and light that is solved only later.
			light.settled = false;
			for (let step = 0; step < 10; step++) {
				reflections.markWorldChanged('source');
				await flushMicrotasks();
				await vi.advanceTimersByTimeAsync(50);
				expect(reflections.localPhase).toBe('local');
			}
			expect(captureStarts).toHaveLength(before);

			// It rests: one capture of the World as it is now, before the solve is done.
			await vi.advanceTimersByTimeAsync(200);
			expect(captureStarts).toHaveLength(before + 1);
			expect(captureStarts[before]!.startEpoch).toBe(currentEpochRef.read());
			captureStarts[before]!.resolve();
			await flushMicrotasks();
			expect(reflections.localPhase).toBe('local');

			// Light that cannot follow an edit leaves nothing of the past in a mirror.
			light.follows = false;
			reflections.markWorldChanged('source');
			await flushMicrotasks();
			await vi.advanceTimersByTimeAsync(10);
			expect(reflections.localPhase).toBe('fallback');
			unsub();
		} finally {
			solved.light = null;
			vi.useRealTimers();
			unmount(mounted);
		}
	});

	it.each(['the page is hidden', 'the view is suspended'])('captures the Room after an edit also when %s meanwhile', async (how) => {
		captureStarts.length = 0;
		solved.light = { follows: true, settled: true };
		vi.useFakeTimers();
		const sky = geographicSkyFrom({ site: TORONTO, instant: { utcSeconds: BASE_UTC + 3333, offsetMinutes: -240 } });
		installGeographicOpticalProduct(resolveGeographicOpticalProduct(sky, 'full'));
		const layout = makeLayout();
		const props = $state({ suspended: false });
		let scope: ReturnType<typeof useWorldReflections>;
		const mounted = mount(WorldReflectionScope, {
			target: document.createElement('div'),
			props: {
				layout, sky,
				get previewing() {
					return props.suspended;
				},
				children: (() => {
					scope = useWorldReflections();
				}) as unknown as import('svelte').Snippet,
			},
		});
		let hidden = false;
		const visibility = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible'));
		const away = async (is: boolean) => {
			if (how === 'the page is hidden') {
				hidden = is;
				document.dispatchEvent(new Event('visibilitychange'));
			} else props.suspended = is;
			flushSync();
			await flushMicrotasks();
			await vi.advanceTimersByTimeAsync(500);
		};
		try {
			flushSync();
			const reflections = scope!;
			reflections.registerCaptureRoot(makeReceiverRoot(), 'content');
			const unsub = reflections.at([0, 1, 0], layout)!.subscribe(() => {});
			await flushMicrotasks();
			captureStarts.at(-1)!.resolve();
			await flushMicrotasks();
			const before = captureStarts.length;
			reflections.markWorldChanged('source');
			await flushMicrotasks();
			await vi.advanceTimersByTimeAsync(20);
			await away(true);
			expect(captureStarts).toHaveLength(before);
			await away(false);
			expect(captureStarts).toHaveLength(before + 1);
			captureStarts[before]!.resolve();
			await flushMicrotasks();
			expect(reflections.localPhase).toBe('local');
			// What is mirrored is the Room as it is, so nothing is captured again.
			await away(true);
			await away(false);
			expect(captureStarts).toHaveLength(before + 1);
			unsub();
		} finally {
			visibility.mockRestore();
			solved.light = null;
			vi.useRealTimers();
			unmount(mounted);
		}
	});
});
