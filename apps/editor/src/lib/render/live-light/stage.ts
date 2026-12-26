/**
 * The light on screen while lamps change.
 *
 * Once a solve is shown, its kit is brought to the device that draws the World. From then on a lamp
 * that moves, dims or changes colour is answered in the next frame, over the settled light and in its
 * own textures. The solve goes on as before and takes over when it is done. Anything else that
 * changes, such as a surface or the sky, ends it: then only a solve knows the light.
 */
import type { WebGPURenderer } from 'three/webgpu';
import type { Texture } from 'three';
import type { DisplayProduct } from '../diffuse/display';
import type { LiveKitOutcome, LiveKitRequest } from '../diffuse/host';
import type { DiffuseSources } from '../diffuse/types';
import { type GpuDevice, type GpuEncoder, hasRoom } from '../gpu-view/device';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import { SURFACE_COLUMNS } from '../skylight/surface-layout';
import {
	compileLiveKernels,
	createLiveEngine,
	liveBytes,
	type LiveEngine,
	type LiveKernels,
	type ShownBank,
} from './engine';
import { kitBytes } from './kit';
import { liveLamps, type LiveLamp } from './lamps';

const OWNER = 'live-light';

type Target = { readonly texture: Texture; readonly row: number };
export type LiveReceiver = {
	displayTargets(): { readonly sites: Target; readonly charts: Target | null } | null;
	decodeDisplay(sites: number | undefined, charts: number | undefined): void;
};
/** The solve on screen. `world` names all of it but its lamps. */
export type LiveBasis = {
	readonly world: string;
	/** Names the places that the display has light for. */
	readonly layout: string;
	readonly sources: DiffuseSources;
	readonly request: Omit<LiveKitRequest, 'sources' | 'fog'>;
	readonly display: DisplayProduct;
};
export type LiveStats = {
	/** Why the light of the last solve cannot be followed, or `null`. */
	readonly refused: string | null;
	readonly ready: boolean;
	readonly frames: number;
	/** From the solve on screen until lamps can be followed. */
	readonly readyMs: number;
	readonly bytes: number;
};
type Copy = GpuEncoder & {
	copyBufferToTexture(from: object, to: object, size: object): void;
};

export type LiveLight = ReturnType<typeof createLiveLight>;

export function createLiveLight(options: {
	readonly renderer: WebGPURenderer;
	readonly receiver: LiveReceiver;
	readonly kit: (request: LiveKitRequest, signal: AbortSignal) => Promise<LiveKitOutcome>;
	readonly capacity: () => OpticalCapacity;
	readonly invalidate: () => void;
}) {
	const { renderer, receiver, capacity, invalidate } = options;
	const three = renderer as unknown as {
		readonly backend: {
			readonly device?: GpuDevice;
			get(texture: Texture): { readonly texture?: unknown };
		};
		initTexture(texture: Texture): void;
	};
	const device = three.backend.device ?? null;
	let kernels: Promise<LiveKernels> | null = null;
	let work: AbortController | null = null;
	type Targets = NonNullable<ReturnType<LiveReceiver['displayTargets']>>;
	const sameTarget = (a: Target | null, b: Target | null) =>
		a?.texture === b?.texture && a?.row === b?.row;
	/** Where the solve on screen was put. Another place has another display. */
	let home: Targets | null = null;
	let live: {
		readonly world: string;
		readonly layout: string;
		readonly engine: LiveEngine;
		readonly lease: CapacityLease | null;
	} | null = null;
	/** Versions of the textures that hold the last frame; another version is another upload. */
	const written = new Map<Texture, number>();
	let stats: LiveStats = { refused: null, ready: false, frames: 0, readyMs: 0, bytes: 0 };

	function drop(): void {
		work?.abort();
		work = null;
		written.clear();
		live?.engine.end();
		if (live?.lease && !live.lease.released()) live.lease.release();
		live = null;
		stats = { ...stats, ready: false, bytes: 0 };
	}

	const banksOf = (display: DisplayProduct) => ({
		sites: { values: display.irradiance, decode: 2 ** -display.exponent },
		charts: display.surface,
	});

	async function open(basis: LiveBasis, lamps: readonly LiveLamp[], signal: AbortSignal) {
		const started = performance.now();
		const { sources, display } = basis;
		const [made, outcome] = await Promise.all([
			(kernels ??= compileLiveKernels(device!)),
			options.kit(
				{
					...basis.request,
					sources: sources.key,
					fog: !!sources.fog?.length || !!sources.sky?.field.weather,
				},
				signal,
			),
		]);
		if (signal.aborted) return;
		if (outcome.status !== 'published') {
			stats = { ...stats, refused: outcome.reason };
			return;
		}
		const { kit } = outcome;
		const banks = banksOf(display);
		const gpu = liveBytes(kit, banks);
		const lease = capacity().reserve(OWNER, { gpu, cpu: kitBytes(kit) }, 'reproducible-cache');
		if (!lease) {
			stats = { ...stats, refused: 'optical-budget' };
			return;
		}
		let engine: LiveEngine | null = null;
		const room = await hasRoom(device!, () => {
			engine = createLiveEngine(device!, made, kit, banks, lamps);
		});
		if (signal.aborted || !room) {
			(engine as LiveEngine | null)?.end();
			lease.release();
			if (!room) stats = { ...stats, refused: 'out-of-memory' };
			return;
		}
		// The device has its own copy of the kit now.
		lease.resize({ gpu, cpu: 0 });
		live = { world: basis.world, layout: basis.layout, engine: engine!, lease };
		stats = { ...stats, ready: true, readyMs: performance.now() - started, bytes: gpu };
	}

	/** Puts a frame into the texture that surfaces read. */
	function put(
		encoder: GpuEncoder,
		{ buffer, rows }: ShownBank,
		{ texture, row }: Target,
	): boolean {
		// What was installed on the CPU has to go first, or it would go over the frame.
		three.initTexture(texture);
		const to = three.backend.get(texture).texture;
		if (!to) return false;
		(encoder as Copy).copyBufferToTexture(
			{ buffer, bytesPerRow: SURFACE_COLUMNS * 8, rowsPerImage: rows },
			{ texture: to, origin: [0, row, 0] },
			{ width: SURFACE_COLUMNS, height: rows },
		);
		written.set(texture, texture.version);
		return true;
	}

	return {
		/** A solve is on screen: get ready to follow its lamps. */
		settled(basis: LiveBasis): void {
			const lamps = liveLamps(basis.sources.lights);
			home = receiver.displayTargets();
			// Moving a lamp leaves everything as it was that its light is worked out with.
			if (
				live?.world === basis.world &&
				live.layout === basis.layout &&
				typeof lamps !== 'string' &&
				live.engine.rebase(banksOf(basis.display), lamps)
			) {
				written.clear();
				return;
			}
			drop();
			stats = { ...stats, refused: null };
			if (!device) return;
			if (typeof lamps === 'string') {
				stats = { ...stats, refused: lamps };
				return;
			}
			const own = (work = new AbortController());
			open(basis, lamps, own.signal).catch((error: unknown) => {
				if (own.signal.aborted) return;
				stats = { ...stats, refused: error instanceof Error ? error.message : String(error) };
			});
		},
		/** The lamps are now these, and nothing else is another; false when only a solve can tell. */
		follow(world: string, lights: DiffuseSources['lights']): boolean {
			const lamps = live?.world === world ? liveLamps(lights) : 'another-world';
			if (typeof lamps === 'string' || !live!.engine.follow(lamps)) return false;
			invalidate();
			return true;
		},
		/** Before each picture: brings the light up to date. */
		frame(): void {
			if (!live) return;
			const targets = receiver.displayTargets();
			if (
				!targets ||
				!home ||
				!sameTarget(targets.sites, home.sites) ||
				!sameTarget(targets.charts, home.charts)
			) {
				drop();
				return;
			}
			const { engine } = live;
			const lost = [...written].some(([texture, version]) => texture.version !== version);
			if (!engine.pending() && !lost) return;
			const encoder = device!.createCommandEncoder();
			engine.encode(encoder);
			const { sites, charts } = engine.shown;
			const [siteDone, chartsDone] = [
				sites && put(encoder, sites, targets.sites),
				charts && targets.charts && put(encoder, charts, targets.charts),
			];
			device!.queue.submit([encoder.finish()]);
			receiver.decodeDisplay(
				siteDone ? sites!.decode : undefined,
				chartsDone ? charts!.decode : undefined,
			);
			stats = { ...stats, frames: stats.frames + 1 };
			if (engine.pending()) invalidate();
		},
		/** Whether what is on screen follows lamps away from the solve. */
		following: () => live !== null && (live.engine.apart() || live.engine.pending()),
		drop,
		stats: () => stats,
	};
}
