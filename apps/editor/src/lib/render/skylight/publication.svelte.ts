import { isGeographicSky, type SceneSkySource } from '@portfolio/project-model/units';
import { getContext, onDestroy, setContext } from 'svelte';
import { geographicSkySourceKey, type GeographicOpticalProduct } from '../geographic-environment';

/**
 * The hand-off between a World's resolved environment and its LF5/LF6
 * publication.
 *
 * A geographic edit delivers a new optical product before the spatial skylight
 * has integrated it. The resolved environment keeps showing the previous product
 * (ground, plate, background, bodies and gain) until the skylight presents the
 * new one: its lattice is installed for that product, or the skylight will not
 * build for it (inactive, preview-suspended, animating, or failed and detached).
 * The skylight in turn keeps its installed lattice until the replacement
 * installs, so the visible World and its receivers are always one generation.
 *
 * With nothing attached (no spatial skylight on this surface) every product is
 * admitted at once. The skylight presents a product when its lattice is
 * installed for it (or the World is confirmed empty: no lattice), or when it
 * will not build for it: inactive, preview-suspended, animating, or its build
 * failed (the read is then detached). A live preview product is admitted by the
 * resolved environment while it previews, never by the gate.
 */
export type SkylightPublication = {
	/** Whether the World may show `product` now. Reactive. */
	admits(product: GeographicOpticalProduct): boolean;
	/** Attach the skylight's judgement; returns the detach. */
	attach(admit: (product: GeographicOpticalProduct) => boolean): () => void;
};

export function createSkylightPublication(): SkylightPublication {
	let admit = $state.raw<((product: GeographicOpticalProduct) => boolean) | null>(null);
	return {
		admits: (product) => admit === null || admit(product),
		attach(next) {
			admit = next;
			return () => {
				if (admit === next) admit = null;
			};
		},
	};
}

const KEY = Symbol('skylight-publication');

/** Publish a World scope's hand-off (its owner's, or a new one) to the World below it. */
export function provideSkylightPublication(given?: SkylightPublication): SkylightPublication {
	return setContext(KEY, given ?? createSkylightPublication());
}

export function useSkylightPublication(): SkylightPublication | undefined {
	return getContext<SkylightPublication | undefined>(KEY);
}

/**
 * The skylight's judgement for the scope's accepted Sky. Only a product of that
 * Sky is admitted, once LF5 presents it. A product of any other Sky is a
 * superseded accepted product (a rapid A→B→C edit's B), never authorization:
 * a live preview is admitted by the resolved environment, which knows it is
 * previewing, not inferred here from a source mismatch.
 */
export function skylightAdmit(
	readSky: () => SceneSkySource | null,
	presents: (product: GeographicOpticalProduct) => boolean,
): (product: GeographicOpticalProduct) => boolean {
	return (product) => {
		const sky = readSky();
		if (sky === null || !isGeographicSky(sky)) return true;
		const own = geographicSkySourceKey(product.source) === geographicSkySourceKey(sky);
		return own && presents(product);
	};
}

/** Attach a spatial skylight for the scope's accepted Sky (see `skylightAdmit`). */
export function attachSkylight(
	publication: SkylightPublication,
	readSky: () => SceneSkySource | null,
	presents: (product: GeographicOpticalProduct) => boolean,
): void {
	onDestroy(publication.attach(skylightAdmit(readSky, presents)));
}
