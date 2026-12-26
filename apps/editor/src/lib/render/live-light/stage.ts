/**
 * The light on screen while a World is edited.
 *
 * Once a solve is shown, its kit is brought to the device that draws the World. From then on lamps
 * that move, dim or change colour, another hour or sky, other paint and objects that are moved,
 * turned or scaled are answered in the next frame, in the textures of the settled light. The solve goes on as before and
 * takes over when it is done. Surfaces of another shape end it: then only a solve knows the light.
 */
import type { WebGPURenderer } from 'three/webgpu';
import type { Texture } from 'three';
import type { DisplayProduct } from '../diffuse/display';
import type { LiveKitOutcome, LiveKitRequest } from '../diffuse/host';
import type { DiffuseSources } from '../diffuse/types';
import { type GpuDevice, type GpuEncoder, hasRoom } from '../gpu-view/device';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import { SURFACE_COLUMNS } from '../skylight/surface-layout';
import type { CarriedSurface } from '../skylight/surface-receiver';
import {
	compileLiveKernels,
	createLiveEngine,
	liveBytes,
	type LiveEngine,
	type LiveWorld,
	type LiveKernels,
	type ShownBank,
} from './engine';
import {
	CAUSTIC_DECODE,
	compileCausticKernels,
	createLiveCaustics,
	type CausticKernels,
	type LiveCaustics,
	type LiveView,
} from './caustics';
import { kitBytes } from './kit';
import { liveLamps } from './lamps';
import { changesOf, sameSurfaces, type Surfaces } from './surfaces';

const OWNER = 'live-light';

type Target = { readonly texture: Texture; readonly row: number };
export type LiveReceiver = {
	displayTargets(): {
		readonly sites: Target;
		readonly charts: Target | null;
		/** Where that is which is hidden of area lamps. */
		readonly veil: { readonly sites: Target; readonly charts: Target | null };
	} | null;
	decodeDisplay(sites: number | undefined, charts: number | undefined): void;
	decodeVeil(sites: number, charts: number | undefined): void;
	carrySurfaces(carried: readonly CarriedSurface[]): void;
	/** Whether the settled caustic light is on screen, so that none has to be found here. */
	hasCaustics(): boolean;
	showsReturn(): boolean;
	/** The picture of caustic light that this view reads, or none. */
	causticView(view: CausticView | null): Texture | null;
};
/** How long a view stands still before light is found for it ahead of time (ms). */
const REST_MS = 300;

export type CausticView = {
	readonly width: number;
	readonly height: number;
	readonly full: ArrayLike<number>;
	readonly eye: readonly [number, number, number];
	readonly decode: number;
};
/** All that light comes from, and `air`, which names what lies between the surfaces. */
export type LiveScene = {
	readonly air: string;
	readonly surfaces: Surfaces | null;
	readonly lights: DiffuseSources['lights'];
	readonly sky: DiffuseSources['sky'];
	readonly reflectance: LiveWorld['reflectance'];
};
/** The solve on screen. */
export type LiveBasis = {
	readonly scene: LiveScene;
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
	/** Frames of photons behind the caustic light that this view shows. */
	readonly thrown?: number;
	/** Why no such light is found, or `null`. */
	readonly unthrown?: string | null;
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
	let kernels: Promise<readonly [LiveKernels, CausticKernels]> | null = null;
	let work: AbortController | null = null;
	type Targets = NonNullable<ReturnType<LiveReceiver['displayTargets']>>;
	const sameTarget = (a: Target | null, b: Target | null) =>
		a?.texture === b?.texture && a?.row === b?.row;
	/** Where the solve on screen was put. Another place has another display. */
	let home: Targets | null = null;
	type Live = {
		readonly scene: LiveScene;
		readonly layout: string;
		readonly engine: LiveEngine;
		readonly caustics: LiveCaustics;
		readonly lease: CapacityLease;
		readonly readyMs: number;
	};
	let live: Live | null = null;
	/** Whether no picture has been drawn with the light of `live` yet. */
	let unsent = false;
	/** Whether surfaces show the light that `live` throws. */
	let showing = false;
	function hideThrown(): void {
		receiver.causticView(null);
		showing = false;
	}
	/** That of a solve which is not on screen yet, while the one before it still follows edits. */
	let next: { readonly basis: LiveBasis; readonly made: Live } | null = null;
	/** Versions of the textures that hold the last frame; another version is another upload. */
	const written = new Map<Texture, number>();
	let stats: LiveStats = { refused: null, ready: false, frames: 0, readyMs: 0, bytes: 0 };
	/** Why what glass and metal throw is not shown, or `null`. */
	let unthrown: string | null = null;

	/** The view that was drawn last, and since when it has stood still. */
	let stood = { key: '', since: 0 };
	let rest: ReturnType<typeof setTimeout> | null = null;

	function end(made: Live | undefined | null): void {
		made?.engine.end();
		made?.caustics.end();
		if (made && !made.lease.released()) made.lease.release();
	}
	function forgetNext(): void {
		end(next?.made);
		next = null;
	}
	function drop(): void {
		work?.abort();
		work = null;
		if (rest !== null) clearTimeout(rest);
		rest = null;
		written.clear();
		forgetNext();
		end(live);
		if (live) hideThrown();
		live = null;
		stats = { ...stats, ready: false };
	}

	const banksOf = (display: DisplayProduct) => ({
		sites: { values: display.irradiance, decode: 2 ** -display.exponent },
		charts: display.surface,
	});

	/** The World as the engine reads it beside the solved one, or why its light cannot be followed. */
	function worldOf(scene: LiveScene, solved: LiveScene): LiveWorld | string {
		const { lights, sky, reflectance, surfaces } = scene;
		if (sky?.field.weather) return 'weather';
		if (scene.air !== solved.air) return 'other-air';
		if (!surfaces || !solved.surfaces) return 'surface-names';
		const changes = changesOf(solved.surfaces, surfaces, reflectance);
		if (typeof changes === 'string') return changes;
		const lamps = liveLamps(lights);
		return typeof lamps === 'string' ? lamps : { lamps, sky, ...changes };
	}
	/** Surfaces keep the charts that they were solved with, wherever they stand. */
	function carry({ surfaces: now }: LiveScene, { moves }: LiveWorld): void {
		const ways = new Map(moves.map(({ path, way }) => [path, way]));
		const carried = [...live!.scene.surfaces!].flatMap(([path, { mesh: solved }]) => {
			const { mesh } = now!.get(path)!;
			const way = ways.get(path) ?? null;
			return way || mesh !== solved ? [{ mesh, solved, way }] : [];
		});
		receiver.carrySurfaces(carried);
	}

	/** What follows this solve, or why nothing can. */
	async function make(
		basis: LiveBasis,
		world: LiveWorld,
		signal: AbortSignal,
	): Promise<Live | string> {
		const started = performance.now();
		const { sources, display } = basis;
		kernels ??= Promise.all([compileLiveKernels(device!), compileCausticKernels(device!)]);
		// A compilation that failed is tried again for the next solve.
		kernels.catch(() => (kernels = null));
		const [made, outcome] = await Promise.all([
			kernels,
			options.kit(
				{
					...basis.request,
					sources: sources.key,
					fog: !!sources.fog?.length || !!sources.sky?.field.weather,
				},
				signal,
			),
		]);
		if (signal.aborted) return 'aborted';
		if (outcome.status !== 'published') return outcome.reason;
		const { kit } = outcome;
		const banks = banksOf(display);
		const gpu = liveBytes(kit, banks);
		const lease = capacity().reserve(OWNER, { gpu, cpu: kitBytes(kit) }, 'reproducible-cache');
		if (!lease) return 'optical-budget';
		let engine: LiveEngine | null = null;
		let caustics: LiveCaustics | null = null;
		const giveUp = () => {
			engine?.end();
			caustics?.end();
			lease.release();
		};
		try {
			const room = await hasRoom(device!, () => {
				engine = createLiveEngine(device!, made[0], kit, banks, world);
			});
			if (signal.aborted || !room) {
				giveUp();
				return room ? 'aborted' : 'out-of-memory';
			}
			// The device has its own copy of the kit now.
			lease.resize({ gpu, cpu: 0 });
			const { scene, layout } = basis;
			const gloss = new Map(
				[...scene.surfaces!.values()].flatMap(({ drawables, gloss: own }) =>
					drawables.flatMap((id, slot) => (own[slot] ? [[id, own[slot]] as const] : [])),
				),
			);
			caustics = createLiveCaustics(device!, made[1], kit, engine!, gloss, (bytes, must) =>
				lease[must ? 'commit' : 'resize']({ gpu: gpu + bytes, cpu: 0 }),
			);
			caustics.follow(world);
			const readyMs = performance.now() - started;
			return { scene, layout, engine: engine!, caustics, lease, readyMs };
		} catch (error) {
			giveUp();
			throw error;
		}
	}
	function take(made: Live): void {
		live = made;
		unsent = true;
		stats = { ...stats, refused: null, ready: true, readyMs: made.readyMs };
	}
	/** Moving a lamp leaves everything as it was that its light is worked out with. */
	const sameKit = ({ scene, layout }: LiveBasis): boolean =>
		!!live?.scene.surfaces &&
		!!scene.surfaces &&
		live.scene.air === scene.air &&
		sameSurfaces(live.scene.surfaces, scene.surfaces) &&
		live.layout === layout;

	/**
	 * Until the settled caustic light is there, what glass and metal throw is found for this view.
	 * Once it is there, some is found all the same when the view rests, for the next edit.
	 */
	function throwLight(caustics: LiveCaustics, view: LiveView | null): void {
		if (!view || !caustics.any()) {
			hideThrown();
			return;
		}
		const ahead = receiver.hasCaustics();
		if (ahead) {
			hideThrown();
			const key = Array.from(view.full, (v) => v.toPrecision(7)).join();
			if (key !== stood.key) stood = { key, since: performance.now() };
			const wait = REST_MS - (performance.now() - stood.since);
			if (wait > 0) {
				rest ??= setTimeout(() => {
					rest = null;
					invalidate();
				}, wait);
				return;
			}
		}
		// Light may be ready before it is wanted: what is not on screen yet is shown all the same.
		if (!caustics.pending(view, ahead) && (ahead || showing)) return;
		const size = caustics.fit(view);
		unthrown = size ? null : 'optical-budget';
		if (!size) {
			hideThrown();
			return;
		}
		const { width, height } = size;
		const { full, eye } = view;
		const encoder = device!.createCommandEncoder();
		const { shown } = caustics.encode(encoder, view);
		if (!ahead) {
			const texture = receiver.causticView({ width, height, full, eye, decode: CAUSTIC_DECODE });
			showing = true;
			if (texture) three.initTexture(texture);
			const to = texture && three.backend.get(texture).texture;
			if (to)
				(encoder as Copy).copyBufferToTexture(
					{ buffer: shown, bytesPerRow: width * 8, rowsPerImage: height },
					{ texture: to },
					{ width, height },
				);
		}
		device!.queue.submit([encoder.finish()]);
		if (!ahead && caustics.better()) live?.engine.thrownAnew();
		if (caustics.pending(view, ahead) || live?.engine.pending()) invalidate();
	}

	/** Brings the light that surfaces send each other up to date. */
	function bounceLight(engine: LiveEngine): void {
		const targets = receiver.displayTargets();
		if (
			!targets ||
			!home ||
			!sameTarget(targets.sites, home.sites) ||
			!sameTarget(targets.charts, home.charts)
		) {
			drop();
			stats = { ...stats, refused: 'other-textures' };
			return;
		}
		const lost = [...written].some(([texture, version]) => texture.version !== version);
		if (!engine.pending() && !lost) return;
		const encoder = device!.createCommandEncoder();
		engine.encode(encoder);
		const { sites, charts } = engine.shown;
		const [siteDone, chartsDone] = [
			sites && put(encoder, sites, targets.sites),
			charts && targets.charts && put(encoder, charts, targets.charts),
		];
		const veil = engine.veil();
		if (veil?.sites && put(encoder, veil.sites, targets.veil.sites)) {
			const { charts } = targets.veil;
			const done = veil.charts && charts && put(encoder, veil.charts, charts);
			receiver.decodeVeil(veil.sites.decode, done ? veil.charts!.decode : undefined);
		}
		device!.queue.submit([encoder.finish()]);
		receiver.decodeDisplay(
			siteDone ? sites!.decode : undefined,
			chartsDone ? charts!.decode : undefined,
		);
		stats = { ...stats, frames: stats.frames + 1 };
		if (engine.pending()) invalidate();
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
		/**
		 * Gets ready for a solve that is not on screen yet, so that no edit falls between the light
		 * that is followed now and this one. Without room for both it is left to `settled`.
		 */
		async prepare(basis: LiveBasis, signal: AbortSignal): Promise<void> {
			forgetNext();
			const world = worldOf(basis.scene, basis.scene);
			if (!live || typeof world === 'string' || sameKit(basis)) return;
			const made = await make(basis, world, signal).catch(() => 'failed');
			if (typeof made === 'string') return;
			if (signal.aborted) {
				end(made);
				return;
			}
			next = { basis, made };
			signal.addEventListener('abort', () => next?.made === made && forgetNext(), { once: true });
		},
		/** A solve is on screen: get ready to follow its lamps. */
		settled(basis: LiveBasis): void {
			const world = worldOf(basis.scene, basis.scene);
			home = receiver.displayTargets();
			if (
				sameKit(basis) &&
				typeof world !== 'string' &&
				live!.engine.rebase(banksOf(basis.display), world)
			) {
				live!.caustics.follow(world);
				written.clear();
				return;
			}
			const ready = next?.basis === basis ? next.made : null;
			if (ready) next = null;
			if (live) ready?.caustics.adopt(live.caustics);
			drop();
			if (ready) {
				take(ready);
				return;
			}
			stats = { ...stats, refused: null };
			if (!device) return;
			if (typeof world === 'string') {
				stats = { ...stats, refused: world };
				return;
			}
			const own = (work = new AbortController());
			make(basis, world, own.signal).then(
				(made) => {
					if (typeof made !== 'string') {
						if (own.signal.aborted) end(made);
						else take(made);
					} else if (!own.signal.aborted) stats = { ...stats, refused: made };
				},
				(error: unknown) => {
					if (own.signal.aborted) return;
					stats = { ...stats, refused: error instanceof Error ? error.message : String(error) };
				},
			);
		},
		/** The World is now this one; false when only a solve can tell its light. */
		follow(scene: LiveScene): boolean {
			const world = live ? worldOf(scene, live.scene) : 'not-ready';
			const refused =
				typeof world === 'string' ? world : live!.engine.follow(world) ? null : 'other-surfaces';
			if (refused !== null) {
				stats = { ...stats, refused };
				return false;
			}
			carry(scene, world as LiveWorld);
			live!.caustics.follow(world as LiveWorld);
			invalidate();
			return true;
		},
		/** Before each picture: brings the light up to date, and that which `view` sees thrown. */
		frame(view: LiveView | null): void {
			if (live) {
				// The settled light has its own share of this.
				live.engine.sendThrown(
					view !== null && live.caustics.any() && !receiver.hasCaustics() && receiver.showsReturn(),
				);
				// The first picture of a solve, or of quite another Sun, sends on what its own photons find.
				if (live.caustics.jumped()) unsent = true;
				// Photons fly past surfaces where they stand now, so those are put there first.
				if (unsent && live.engine.misplaced()) bounceLight(live.engine);
				if (unsent && live) throwLight(live.caustics, view);
				if (live) bounceLight(live.engine);
			}
			// Photons fly past the surfaces as the engine has just moved them.
			if (live && !unsent) throwLight(live.caustics, view);
			unsent = false;
		},
		/** Whether what is on screen follows an edit away from the solve. */
		following: () => live !== null && (live.engine.apart() || live.engine.pending()),
		drop,
		stats: (): LiveStats => ({
			...stats,
			bytes: live?.lease.bytes().gpu ?? 0,
			thrown: live?.caustics.frames() ?? 0,
			unthrown,
		}),
	};
}
