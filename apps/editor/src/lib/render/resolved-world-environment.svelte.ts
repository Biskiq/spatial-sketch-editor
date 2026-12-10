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
 * stays resolved (`pending`), rather than each consumer falling back on its own.
 * Nothing here polls the optical cache: the scheduler delivers products, and an
 * exposure-only edit re-attaches presentation to the product already held.
 */
export type ResolvedWorldEnvironment = {
	readonly look: WorldEnvironmentLook | null;
	/** A geographic source is being evaluated; `look` is the retained product. */
	readonly pending: boolean;
};

export function createResolvedWorldEnvironment(
	read: {
		readonly sky: () => SceneSkySource | null | undefined;
		readonly exposureHold: () => SceneExposureHold | undefined;
		/** Continuous dial scrubbing: coarse, latest-only evaluation. */
		readonly previewing: () => boolean;
	},
	options?: { readonly scheduler?: GeographicSkyScheduler },
): ResolvedWorldEnvironment {
	const scheduler = options?.scheduler ?? createGeographicSkyScheduler();
	let product = $state.raw<GeographicOpticalProduct | null>(null);

	$effect(() => {
		const sky = read.sky();
		const quality = read.previewing() ? 'coarse' : 'full';
		if (sky == null || !isGeographicSky(sky)) {
			scheduler.cancel();
			product = null;
			return;
		}
		scheduler.request(sky, quality, (next) => {
			product = next;
		});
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
	};
}
