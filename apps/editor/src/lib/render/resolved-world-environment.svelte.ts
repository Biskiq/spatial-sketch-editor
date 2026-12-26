import {
	isGeographicSky,
	type SceneExposureHold,
	type SceneSkySource,
} from '@portfolio/project-model/units';
import {
	attachGeographicPresentation,
	geographicSkySourceKey,
	type GeographicOpticalProduct,
} from './geographic-environment';
import { untrack } from 'svelte';
import { createSkylightPublication, type SkylightPublication } from './skylight/publication.svelte';
import {
	createGeographicSkyScheduler,
	type GeographicSkyScheduler,
} from './geographic-sky-scheduler';
import {
	decorateGeographicLook,
	worldEnvironmentLook,
	type WorldEnvironmentLook,
} from './world-environment';

/**
 * The one resolved World environment a surface draws.
 *
 * Every consumer of the environment (the ground disc, the Stage's workspace plate,
 * the background, the bodies, the lights and the presenter's view gain) reads this
 * `look`, so they always describe the same optical product under the same
 * exposure. While a geographic product is being evaluated the previous product
 * stays resolved (`pending`), rather than each consumer falling back on its own;
 * with a skylight publication attached it also stays until LF5 presents the new
 * product.
 * Nothing here polls the optical cache: the scheduler delivers products, and an
 * exposure-only edit re-attaches presentation to the product already held.
 */
export type ResolvedWorldEnvironment = {
	readonly look: WorldEnvironmentLook | null;
	/** A geographic source is being evaluated; `look` is the retained product. */
	readonly pending: boolean;
	/** The product on screen while the Sky is dragged; null once it is accepted. */
	readonly draft: GeographicOpticalProduct | null;
	/** The hand-off a World reflection scope attaches its skylight to. */
	readonly publication: SkylightPublication;
};

export function createResolvedWorldEnvironment(
	read: {
		readonly sky: () => SceneSkySource | null | undefined;
		readonly exposureHold: () => SceneExposureHold | undefined;
		/** Continuous dial scrubbing: coarse, latest-only evaluation. */
		readonly previewing: () => boolean;
	},
	options?: {
		readonly scheduler?: GeographicSkyScheduler;
		/** The surface's LF5/LF6 hand-off; absent, a new one a scope can attach to. */
		readonly publication?: SkylightPublication | null;
	},
): ResolvedWorldEnvironment {
	const scheduler = options?.scheduler ?? createGeographicSkyScheduler();
	const publication = options?.publication ?? createSkylightPublication();
	/** The latest product delivered for the current Sky. */
	let delivered = $state.raw<GeographicOpticalProduct | null>(null);
	/** The product shown: `delivered` once the skylight presents it, else the previous. */
	let product = $state.raw<GeographicOpticalProduct | null>(null);

	$effect(() => {
		const sky = read.sky();
		const quality = read.previewing() ? 'coarse' : 'full';
		if (sky == null || !isGeographicSky(sky)) {
			scheduler.cancel();
			delivered = null;
			product = null;
			return;
		}
		scheduler.request(sky, quality, (next) => {
			delivered = next;
		});
	});
	// The hand-off: a first product, and a live preview's, show at once; an
	// accepted one waits until the spatial skylight presents it, so receivers and
	// World stay one generation.
	$effect(() => {
		const next = delivered;
		if (next === null || next === untrack(() => product)) return;
		if (untrack(() => product) === null || read.previewing() || publication.admits(next)) {
			product = next;
		}
	});
	// Released with the owning component (or effect root).
	$effect(() => () => scheduler.dispose());

	const look = $derived.by((): WorldEnvironmentLook | null => {
		const sky = read.sky();
		const hold = read.exposureHold();
		if (sky == null || !isGeographicSky(sky)) return worldEnvironmentLook(sky, hold);
		return product === null
			? null
			: decorateGeographicLook(attachGeographicPresentation(product, hold));
	});
	const pending = $derived.by(() => {
		const sky = read.sky();
		if (sky == null || !isGeographicSky(sky)) return false;
		return (
			product === null || geographicSkySourceKey(product.source) !== geographicSkySourceKey(sky)
		);
	});

	return {
		get look() {
			return look;
		},
		get pending() {
			return pending;
		},
		get draft() {
			return read.previewing() ? product : null;
		},
		publication,
	};
}
