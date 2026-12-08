import { perfMarksEnabled, perfResult } from '$lib/platform/perf-marks';
import type { Object3D } from 'three';
import type { CanvasRendererState } from '../renderer-context';
import type { GeographicOpticalProduct } from '../geographic-environment';
import { createGpuRetirement } from '../resources/reflection-retirement';
import type { AtlasResult, Site } from './atlas';
import type { OpticalAtlasRequest } from './atlas.worker';
import { runOpticalWorker } from './optical-worker';
import type { SurfaceLight } from './surface-field';
import { createSurfaceEpoch } from './surface-epoch';
import {
	COARSE_SITES,
	MAX_SITES,
	DIRECTION_COUNT,
	IRRADIANCE_SIZE,
	MOMENT_SIZE,
	siteGrid,
	type SiteGrid,
} from './sampling';
import { captureSite } from './site-capture';
import { createVisibilityCapture, VISIBILITY_TARGET_BYTES } from './visibility-capture';
import { createVisibilityScene } from './visibility-scene';
import { coverageKey, participants } from './participants';
import type { createSkylightReceiver } from './receiver';

type Tier = { grid: SiteGrid; sites: Site[] };
type Level = 'coarse' | 'settled';

function illuminationKey(product: GeographicOpticalProduct | null): string | undefined {
	return product === null
		? undefined
		: ['lf5-sparse/v1', product.opticalKey, ...product.groundRadiance].join('|');
}

function pack(
	tier: Tier,
	product: GeographicOpticalProduct,
	surface: OpticalAtlasRequest['surface'],
	signal: AbortSignal,
) {
	const { sample: _sample, ...field } = product.field;
	return runOpticalWorker<OpticalAtlasRequest, AtlasResult & { surface?: SurfaceLight }>(
		new Worker(new URL('./atlas.worker.ts', import.meta.url), { type: 'module' }),
		{ ...tier, surface, sky: { field, ground: product.groundRadiance } },
		signal,
	);
}

function newStats() {
	return {
		faces: 0,
		faceCpuMs: 0,
		maxFaceCpuMs: 0,
		captureMs: 0,
		integrationMs: 0,
		firstMs: 0,
		settledMs: 0,
		publications: 0,
		cancellations: 0,
		atlasBytes: 0,
		peakAtlasBytes: 0,
		scratchBytes: VISIBILITY_TARGET_BYTES,
		residentAtlasBytes: 0,
	};
}

async function captureTier(
	tier: Tier,
	level: Level,
	capture: ReturnType<typeof createVisibilityCapture>,
	visibility: ReturnType<typeof createVisibilityScene>,
	owner: CanvasRendererState,
	signal: AbortSignal,
	stats: ReturnType<typeof newStats>,
) {
	for (let site = tier.sites.length; site < tier.grid.count; site += 1) {
		const start = performance.now();
		const result = await captureSite(
			tier.grid,
			site,
			(origin) =>
				capture.capture(origin, tier.grid.far, {
					owner,
					visibility,
					signal,
					yieldChunk: () => new Promise((resolve) => setTimeout(resolve, 0)),
					onFace(ms) {
						stats.faces += 1;
						stats.faceCpuMs += ms;
						stats.maxFaceCpuMs = Math.max(stats.maxFaceCpuMs, ms);
					},
				}),
			level === 'settled',
		);
		stats.captureMs += performance.now() - start;
		signal.throwIfAborted();
		tier.sites.push(result);
	}
}

function tierStats(tiers: Record<Level, Tier> | null) {
	if (tiers === null) return null;
	return Object.fromEntries(
		Object.entries(tiers).map(([key, tier]) => [
			key,
			{
				grid: tier.grid,
				captured: tier.sites.length,
				active: tier.sites.filter((site) => site.active).length,
				bytes: tier.sites.reduce(
					(total, site) => total + site.depth.byteLength + site.hit.byteLength,
					0,
				),
			},
		]),
	);
}

function recordPublication(
	stats: ReturnType<typeof newStats>,
	tier: Tier,
	atlas: AtlasResult,
	timing: {
		level: Level;
		backend: CanvasRendererState['backend'];
		elapsed: number;
		first: boolean;
	},
) {
	const bytes =
		atlas.irradiance.byteLength +
		atlas.moments.byteLength +
		atlas.depth.byteLength +
		atlas.sites.byteLength;
	stats.peakAtlasBytes = Math.max(stats.peakAtlasBytes, stats.atlasBytes + bytes);
	stats.atlasBytes = bytes;
	stats.residentAtlasBytes =
		MAX_SITES *
		(4 * DIRECTION_COUNT + 16 + 8 * (IRRADIANCE_SIZE + 2) ** 2 + 4 * (MOMENT_SIZE + 2) ** 2);
	if (timing.first) stats.firstMs = timing.elapsed;
	if (timing.level === 'settled') stats.settledMs = timing.elapsed;
	stats.publications += 1;
	if (perfMarksEnabled())
		perfResult(`skylight:${timing.level}`, {
			backend: timing.backend,
			sites: tier.sites.length,
			faces: stats.faces,
		});
}

function makeTiers(
	bounds: ReturnType<typeof createVisibilityScene>['occupied'],
): Record<Level, Tier> | null {
	if (bounds === null) return null;
	return {
		coarse: { grid: siteGrid(bounds, COARSE_SITES), sites: [] },
		settled: { grid: siteGrid(bounds, MAX_SITES - COARSE_SITES), sites: [] },
	};
}

export function createSpatialSkylight(
	owner: CanvasRendererState,
	receiver: ReturnType<typeof createSkylightReceiver>,
	roots: () => readonly Object3D[],
	invalidate: () => void,
	notifyOpticalChange: () => void,
) {
	const readyRenderer = owner.renderer;
	if (readyRenderer === null) return null;
	const renderer = readyRenderer;
	const retire = createGpuRetirement(renderer);
	let scratch: ReturnType<typeof createVisibilityCapture> | null = null;
	let visibility: ReturnType<typeof createVisibilityScene> | null = null;
	let tiers: Record<Level, Tier> | null = null;
	const surfaces = createSurfaceEpoch();
	let input: GeographicOpticalProduct | null = null;
	let active = false;
	let suspended = false;
	let disposed = false;
	let revision = 0;
	let builtRevision = -1;
	let lastCoverage: string | null = null;
	let pendingGeometryCheck = false;
	let animating = false;
	let job: AbortController | null = null;
	let requested = false;
	let running: Promise<void> | null = null;
	let installed: { level: Level; key: string } | null = null;
	let failed: string | null = null;
	let acceptedAt = performance.now();
	const stats = newStats();
	function detach(): void {
		if (installed === null) return;
		receiver.detach();
		stats.atlasBytes = 0;
		installed = null;
		notifyOpticalChange();
		invalidate();
	}

	function request(): void {
		if (disposed) return;
		requested = true;
		running ??= Promise.resolve().then(drain);
	}

	async function drain(): Promise<void> {
		try {
			while (requested && !disposed) {
				requested = false;
				if (!active || suspended || animating || input === null) continue;
				const controller = new AbortController();
				job = controller;
				try {
					await build(input, controller.signal);
				} catch (error) {
					if (controller.signal.aborted) stats.cancellations += 1;
					else {
						failed = error instanceof Error ? error.message : String(error);
						notifyOpticalChange();
					}
				} finally {
					job = null;
				}
			}
		} finally {
			running = null;
		}
	}

	async function build(product: GeographicOpticalProduct, signal: AbortSignal): Promise<void> {
		const key = illuminationKey(product)!;
		signal.throwIfAborted();
		if (builtRevision !== revision) {
			const previous = visibility;
			visibility = null;
			if (previous !== null) {
				retire.retire(() => previous.dispose());
				await retire.settled();
				signal.throwIfAborted();
			}
			visibility = createVisibilityScene(roots());
			receiver.setSurfaceCandidates(visibility.surfaceCandidates);
			builtRevision = revision;
			tiers = makeTiers(visibility.occupied);
			surfaces.reset();
		}
		if (!tiers || !visibility || (installed?.key === key && installed.level === 'settled')) return;
		failed = null;
		scratch ??= createVisibilityCapture(renderer);
		const levels: readonly Level[] =
			tiers.settled.grid.count === tiers.settled.sites.length ? ['settled'] : ['coarse', 'settled'];
		for (const level of levels) {
			const tier = tiers[level];
			if (installed?.key === key && installed.level === level) continue;
			const work = await Promise.allSettled([
				captureTier(tier, level, scratch, visibility, owner, signal, stats),
				level === 'settled' ? surfaces.prepare(roots(), signal) : undefined,
			]);
			for (const result of work) if (result.status === 'rejected') throw result.reason;
			const start = performance.now();
			const atlas = await pack(
				tier,
				product,
				level === 'settled' ? surfaces.visibility() : undefined,
				signal,
			);
			stats.integrationMs += performance.now() - start;
			signal.throwIfAborted();
			receiver.install(tier.grid, atlas, surfaces.publication(atlas.surface));
			installed = { level, key };
			recordPublication(stats, tier, atlas, {
				level,
				backend: owner.backend,
				elapsed: performance.now() - acceptedAt,
				first: level === 'coarse' || levels.length === 1,
			});
			notifyOpticalChange();
			invalidate();
		}
	}

	function checkGeometry() {
		if (disposed || pendingGeometryCheck) return;
		pendingGeometryCheck = true;
		queueMicrotask(() => {
			pendingGeometryCheck = false;
			if (disposed || !active || suspended || animating) return;
			const key = coverageKey(participants(roots()));
			if (key === lastCoverage) return;
			lastCoverage = key;
			revision += 1;
			acceptedAt = performance.now();
			detach();
			job?.abort();
			request();
		});
	}

	return {
		source(nextActive: boolean, product: GeographicOpticalProduct | null, paused: boolean) {
			const key = illuminationKey(product);
			const sourceChanged = key !== illuminationKey(input);
			if (nextActive === active && !sourceChanged && paused === suspended) return;
			active = nextActive;
			suspended = paused;
			input = product;
			receiver.setGeographic(active);
			if (active && !paused) checkGeometry();
			if (sourceChanged) acceptedAt = performance.now();
			if (!active || (!paused && (product === null || key !== installed?.key))) detach();
			job?.abort();
			request();
		},
		geometryChanged: checkGeometry,
		setAnimating(playing: boolean) {
			if (playing === animating) return;
			animating = playing;
			if (playing) {
				lastCoverage = null;
				detach();
				job?.abort();
			} else {
				checkGeometry();
			}
		},
		blocksReflectionCapture: () =>
			active && !animating && failed === null && installed?.level !== 'settled',
		stats() {
			return {
				...stats,
				installed,
				failed,
				provisional:
					suspended ||
					animating ||
					(visibility?.uncertainParticipants ?? 0) > 0 ||
					surfaces.isProvisional(),
				uncertainParticipants: visibility?.uncertainParticipants ?? 0,
				retiring: retire.pending(),
				work: running !== null,
				tiers: tierStats(tiers),
				surface: surfaces.stats(),
			};
		},
		async dispose() {
			disposed = true;
			job?.abort();
			detach();
			await running;
			retire.retire(() => {
				visibility?.dispose();
				scratch?.dispose();
			});
			await retire.settled();
			tiers = null;
			surfaces.reset();
		},
	};
}
