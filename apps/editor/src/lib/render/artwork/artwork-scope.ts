import { SRGBColorSpace, TextureLoader, type Texture } from 'three';
import { probeArtworkImage, type ArtworkImage } from '@portfolio/project-model/artwork';

import { createArtworkAlphaCache, type ArtworkAlphaResult } from './artwork-alpha';

export type ArtworkBytes = { bytes: Uint8Array; mime: string };

export const ARTWORK_PICKING_UNAVAILABLE =
	'Artwork image transparency could not be read for picking.';

export type ArtworkScopeOptions = {
	/**
	 * The first terminal alpha-sampling failure of one decoded source, reported
	 * so the owning Artwork can be retried through its image lease.
	 */
	readonly onPickingUnavailable?: (image: ArtworkImage, message: string) => void;
};

type Loaded = {
	texture: Texture;
	transparent: boolean;
	alpha?: { hit(u: number, v: number): ArtworkAlphaResult; release(): void };
};
type Entry = { references: number; loaded: Loaded | null; ready: Promise<Loaded> };

export type ArtworkScope = {
	acquire(image: ArtworkImage): { ready: Promise<Loaded>; release(): void };
	dispose(): void;
};

function artworkMayBeTransparent(decoded: HTMLImageElement): boolean {
	const canvas = document.createElement('canvas');
	try {
		canvas.width = decoded.naturalWidth;
		canvas.height = decoded.naturalHeight;
		const context = canvas.getContext('2d', { willReadFrequently: true });
		if (context === null) return true;
		context.drawImage(decoded, 0, 0);
		const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
		for (let i = 3; i < rgba.length; i += 4) {
			if (rgba[i] !== 255) return true;
		}
		return false;
	} catch {
		// A failed opacity proof leaves the image eligible for exact tile sampling.
		return true;
	} finally {
		canvas.width = canvas.height = 0;
	}
}

/** One lifecycle per Stage, Preview or release. Raw source stays outside renderer state. */
export function createArtworkScope(
	resolve: (image: ArtworkImage, signal: AbortSignal) => Promise<ArtworkBytes>,
	picking = false,
	options: ArtworkScopeOptions = {},
): ArtworkScope {
	const alpha = picking ? createArtworkAlphaCache() : null;
	const entries = new Map<string, Entry>();
	const abort = new AbortController();
	const loader = new TextureLoader();
	async function load(image: ArtworkImage): Promise<Loaded> {
		const { bytes, mime } = await resolve(image, abort.signal);
		abort.signal.throwIfAborted();
		const probed = probeArtworkImage(bytes);
		if (
			probed.mime !== mime ||
			probed.pixelWidth !== image.pixelWidth ||
			probed.pixelHeight !== image.pixelHeight
		) {
			throw new Error('Artwork image differs from the saved source.');
		}
		const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: mime }));
		try {
			const texture = await loader.loadAsync(url);
			try {
				abort.signal.throwIfAborted();
				const decoded = texture.image as HTMLImageElement;
				if (
					decoded.naturalWidth !== image.pixelWidth ||
					decoded.naturalHeight !== image.pixelHeight
				) {
					throw new Error('Artwork decoded dimensions differ from the saved source.');
				}
				texture.colorSpace = SRGBColorSpace;
				const transparent = mime !== 'image/jpeg' && artworkMayBeTransparent(decoded);
				const source =
					transparent && alpha !== null
						? alpha.source(decoded, () =>
								options.onPickingUnavailable?.(image, ARTWORK_PICKING_UNAVAILABLE),
							)
						: null;
				return {
					texture,
					transparent,
					...(source === null ? {} : { alpha: source }),
				};
			} catch (error) {
				texture.dispose();
				throw error;
			}
		} finally {
			URL.revokeObjectURL(url);
		}
	}

	function releaseLoaded(loaded: Loaded | null) {
		loaded?.alpha?.release();
		loaded?.texture.dispose();
	}
	function retire(key: string, entry: Entry) {
		if (entries.get(key) !== entry) return;
		entries.delete(key);
		releaseLoaded(entry.loaded);
	}
	return {
		acquire(image) {
			const key = `${image.assetId}/${image.pixelWidth}/${image.pixelHeight}`;
			let entry = entries.get(key);
			if (!entry) {
				const pending: Entry = {
					references: 0,
					loaded: null,
					ready: load(image).then((loaded) => {
						if (entries.get(key) === pending) pending.loaded = loaded;
						else releaseLoaded(loaded);
						return loaded;
					}),
				};
				entries.set(key, pending);
				entry = pending;
			}
			const leased = entry;
			leased.references++;
			let released = false;
			return {
				ready: leased.ready,
				release() {
					if (released) return;
					released = true;
					if (--leased.references === 0) retire(key, leased);
				},
			};
		},
		dispose() {
			abort.abort();
			for (const [key, entry] of entries) retire(key, entry);
			alpha?.dispose();
		},
	};
}
