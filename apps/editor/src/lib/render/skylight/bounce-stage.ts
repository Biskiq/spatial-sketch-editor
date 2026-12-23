/**
 * LF6 lifecycle: one diffuse bounce over the installed settled LF5 epoch.
 *
 * The stage runs inside the LF5 producer's job, after LF5 settles, so it
 * shares that job's cancellation. Its publication key is the LF5 key, the
 * geometry revision and the reflected-radiance key; an accepted change to any
 * of them detaches the bounce at once (display falls back to valid LF5 direct
 * sky) and a fresh job recomputes it. Nothing it publishes is ever read by its
 * own captures.
 */
import { perfMarksEnabled, perfResult } from '$lib/platform/perf-marks';
import type { Material, Mesh, Object3D, Scene } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import type { CanvasRendererState } from '../renderer-context';
import type { GeographicOpticalProduct } from '../geographic-environment';
import type { Site } from './atlas';
import type { BounceRequest, BounceResult } from './bounce';
import {
	BOUNCE_TARGET_BYTES,
	createBounceCapture,
	type BounceCaptureOptions,
	type BounceParticipant,
} from './bounce-capture';
import {
	createHitShader,
	HIT_TARGET_BYTES,
	type HitRadiance,
	type HitShadingInput,
	type HitShadingStats,
} from './bounce-hits';
import { bounceKey } from './bounce-key';
import { exactSurfaceOf, type SurfaceProxy } from '../resources/exact-surface-material';
import { createBlackCapture } from './bounce-material';
import { runOpticalWorker } from './optical-worker';
import { participants } from './participants';
import type { createSkylightReceiver } from './receiver';
import type { SiteGrid } from './sampling';
import type { SurfaceVisibility } from './surface-field';
import type { SurfaceSources, SurfaceTriangle } from './surface-meshes';

type Entries = ReturnType<typeof participants>;

function integrate(request: BounceRequest, signal: AbortSignal) {
	return runOpticalWorker<BounceRequest, BounceResult>(
		new Worker(new URL('./bounce.worker.ts', import.meta.url), { type: 'module' }),
		request,
		signal,
	);
}

function newStats() {
	return {
		sites: 0,
		faces: 0,
		faceCpuMs: 0,
		maxFaceCpuMs: 0,
		captureMs: 0,
		integrationMs: 0,
		settledMs: 0,
		publications: 0,
		cancellations: 0,
		superseded: 0,
		/** The backend is unqualified for LF6; the display shows LF5 only. */
		withheld: false,
		participants: 0,
		unsupportedParticipants: 0,
		siteHits: 0,
		chartHits: 0,
		/** Chart hits shaded at the hit by their own primitive (bounce-hits). */
		shaded: 0,
		hitShading: null as HitShadingStats | null,
		hitMs: 0,
		resolved: 0,
		filled: 0,
		unresolvedSamples: 0,
		radianceBytes: 0,
		scratchBytes: BOUNCE_TARGET_BYTES + HIT_TARGET_BYTES,
		/** GPU bytes LF6 adds: the display banks of both receivers. */
		displayBytes: 0,
		/** Main-thread chart visibility the bounce reads: escape bits, hit
		 * distances and hit-plane normals (retained with LF5's surface epoch). */
		visibilityBytes: 0,
		/** Peak transient bytes of one bounce: site radiance, the worker's
		 * structured clone of the visibility and the CPU display payload. */
		peakTransientBytes: 0,
	};
}

export type BounceStageOptions = {
	readonly owner: CanvasRendererState;
	readonly renderer: WebGPURenderer;
	readonly receiver: ReturnType<typeof createSkylightReceiver>;
	readonly roots: () => readonly Object3D[];
	readonly scene: () => Scene | null;
	readonly surface: () => SurfaceVisibility | undefined;
	/** The traced triangles behind `surface`'s hits and what each one is. */
	readonly primitives: () => {
		readonly sources: SurfaceSources;
		readonly triangles: readonly SurfaceTriangle[];
	} | null;
	/** Whether this LF5 key is still the installed settled epoch. */
	readonly current: (direct: string) => boolean;
	readonly acceptedAt: () => number;
	readonly publish: () => void;
	readonly request: () => void;
};

type Stats = ReturnType<typeof newStats>;

/** Each participant with its capture twin per slot; unqualified slots draw black. */
function captureParticipants(
	entries: Entries,
	receiver: BounceStageOptions['receiver'],
	blackFor: (source: Material) => Material,
	stats: Stats,
): BounceParticipant[] {
	stats.participants = entries.length;
	stats.unsupportedParticipants = 0;
	return entries.map(({ mesh, source, uncertain }) => {
		const twins = source.map((material) => (uncertain ? null : receiver.captureVariant(material)));
		if (twins.some((twin) => twin === null)) stats.unsupportedParticipants += 1;
		return { mesh, variants: twins.map((twin, slot) => twin ?? blackFor(source[slot]!)) };
	});
}

function recordBytes(stats: Stats, surface: SurfaceVisibility | undefined, result: BounceResult) {
	stats.visibilityBytes = surface
		? surface.escaped.byteLength +
			surface.hits.byteLength +
			surface.facings.byteLength +
			surface.primitives.byteLength
		: 0;
	stats.peakTransientBytes = Math.max(
		stats.peakTransientBytes,
		stats.radianceBytes +
			stats.visibilityBytes +
			(stats.hitShading?.peakBytes ?? 0) +
			result.irradiance.byteLength +
			(result.surface?.values.byteLength ?? 0),
	);
}

/** The hit shader's view of the LF5 visibility and the display materials. */
function hitInput(
	receiver: BounceStageOptions['receiver'],
	primitives: NonNullable<ReturnType<BounceStageOptions['primitives']>>,
	visibility: SurfaceVisibility,
): HitShadingInput {
	return {
		visibility,
		...primitives,
		variant(mesh: Mesh, slot: number) {
			const material = Array.isArray(mesh.material) ? mesh.material[slot] : mesh.material;
			return material ? receiver.hitVariant(material) : null;
		},
		range: (mesh: Mesh) => receiver.surfaceRange(mesh),
	};
}

export function createBounceStage(options: BounceStageOptions) {
	const { owner, receiver, roots, scene } = options;
	let capture: ReturnType<typeof createBounceCapture> | null = null;
	let hits: ReturnType<typeof createHitShader> | null = null;
	/** Black twins by the exact surface they draw; null is the ordinary mesh. */
	const blacks = new Map<SurfaceProxy | null, Material>();
	const blackFor = (source: Material): Material => {
		const exact = exactSurfaceOf(source);
		const black = blacks.get(exact) ?? createBlackCapture(exact);
		blacks.set(exact, black);
		return black;
	};
	let aborted = false;
	let installed: string | null = null;
	let failed: string | null = null;
	let lastRadiance: string | null = null;
	let running = false;
	const stats = newStats();
	/**
	 * LF6 qualifies on WebGPU only. WebGL2 captures light sealed interiors at
	 * some sites, so the bounce is withheld there and the display keeps LF5.
	 */
	const qualified = () => owner.backend === 'webgpu';

	function radianceKey(entries: Entries = participants(roots())): string | null {
		const world = scene();
		return world === null ? null : bounceKey(entries, world, receiver.contentKey);
	}

	const yieldChunk = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

	/** Every chart hit with a primitive, shaded by that primitive's own lobe. */
	async function shadeHits(
		world: Scene,
		grid: SiteGrid,
		drawn: readonly BounceParticipant[],
		surface: SurfaceVisibility,
		signal: AbortSignal,
	): Promise<HitRadiance | undefined> {
		const primitives = options.primitives();
		if (primitives === null || surface.primitives === undefined) return undefined;
		hits ??= createHitShader(options.renderer);
		const start = performance.now();
		const shaded = await hits.shade(
			hitInput(receiver, primitives, surface),
			captureOptions(world, drawn, signal, () => {}),
			grid.origin,
		);
		stats.hitMs = performance.now() - start;
		stats.hitShading = shaded.stats;
		return shaded.radiance;
	}

	function captureOptions(
		world: Scene,
		participants: readonly BounceParticipant[],
		signal: AbortSignal,
		onFace: (ms: number) => void,
	): BounceCaptureOptions {
		return { owner, scene: world, roots: roots(), participants, signal, yieldChunk, onFace };
	}

	async function captureSites(
		world: Scene,
		tier: { grid: SiteGrid; sites: readonly Site[] },
		drawn: readonly BounceParticipant[],
		signal: AbortSignal,
	) {
		capture ??= createBounceCapture(options.renderer);
		const start = performance.now();
		const radiance: (Float32Array | null)[] = [];
		for (const site of tier.sites) {
			if (!site.active) {
				radiance.push(null);
				continue;
			}
			radiance.push(
				await capture.capture(
					site.origin,
					tier.grid.far,
					captureOptions(world, drawn, signal, (ms) => {
						stats.faces += 1;
						stats.faceCpuMs += ms;
						stats.maxFaceCpuMs = Math.max(stats.maxFaceCpuMs, ms);
					}),
				),
			);
		}
		stats.captureMs += performance.now() - start;
		stats.sites = radiance.filter(Boolean).length;
		stats.radianceBytes = radiance.reduce((sum, item) => sum + (item?.byteLength ?? 0), 0);
		return radiance;
	}

	function record(result: BounceResult) {
		Object.assign(stats, result.stats, {
			settledMs: performance.now() - options.acceptedAt(),
			publications: stats.publications + 1,
			displayBytes: receiver.displayBytes(),
		});
		if (perfMarksEnabled())
			perfResult('skylight:bounce', { backend: owner.backend, sites: stats.sites });
	}

	return {
		async run(
			direct: string,
			revision: number | string,
			tier: { grid: SiteGrid; sites: readonly Site[] },
			product: GeographicOpticalProduct,
			signal: AbortSignal,
		): Promise<void> {
			const world = scene();
			if (world === null || !options.current(direct)) return;
			if (!qualified()) {
				stats.withheld = true;
				return;
			}
			const entries = participants(roots());
			const radiance = radianceKey(entries)!;
			const key = `${direct}#${revision}#${radiance}`;
			if (installed === key) return;
			running = true;
			failed = null;
			lastRadiance = radiance;
			try {
				const drawn = captureParticipants(entries, receiver, blackFor, stats);
				const captured = await captureSites(world, tier, drawn, signal);
				const surface = options.surface();
				const hitRadiance = surface && (await shadeHits(world, tier.grid, drawn, surface, signal));
				const start = performance.now();
				const { sample: _sample, ...field } = product.field;
				const result = await integrate(
					{
						grid: tier.grid,
						sites: tier.sites,
						radiance: captured,
						sky: { field },
						surface,
						hitRadiance,
					},
					signal,
				);
				recordBytes(stats, surface, result);
				stats.integrationMs += performance.now() - start;
				signal.throwIfAborted();
				// An edit accepted during the work supersedes it; the next job recomputes.
				if (radianceKey() !== radiance || !options.current(direct)) {
					stats.superseded += 1;
					options.request();
					return;
				}
				receiver.installDisplay(result);
				installed = key;
				record(result);
				options.publish();
			} catch (error) {
				if (signal.aborted) {
					stats.cancellations += 1;
					aborted = true;
					throw error;
				}
				// LF5 stays valid; LF3 may proceed on it.
				failed = error instanceof Error ? error.message : String(error);
				options.publish();
			} finally {
				running = false;
			}
		},
		/** Diffuse response or a punctual source changed; true when it did. The
		 * display falls back to valid LF5 direct sky, so no stale bounce shows. */
		radianceChanged(entries: Entries): boolean {
			const radiance = radianceKey(entries);
			if (radiance === null || radiance === lastRadiance) return false;
			lastRadiance = radiance;
			if (installed !== null) {
				installed = null;
				receiver.installDisplay(null);
				options.publish();
			}
			return true;
		},
		/** LF6's raster capture publishes no D1 solve for G3 to close on. */
		settled: () => null,
		/** LF5 replaced or withdrew the display bank. */
		forget() {
			installed = null;
		},
		running: () => running,
		/** Whether the job's last abort landed in the bounce, not in LF5; clears it. */
		takeAborted() {
			const value = aborted;
			aborted = false;
			return value;
		},
		/** LF3 waits for this: the only arrow is diffuse to specular. */
		pending: () => qualified() && installed === null && failed === null && scene() !== null,
		stats: () => ({ ...stats, installed: installed !== null, failed }),
		dispose() {
			capture?.dispose();
			hits?.dispose();
			for (const black of blacks.values()) black.dispose();
			blacks.clear();
		},
	};
}
