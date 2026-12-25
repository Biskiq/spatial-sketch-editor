/**
 * Where a solved directional table comes from before anyone solves it: the one
 * shipped with the app for the default Sky, or one this browser solved earlier.
 *
 * Tables are found by the full name of what they hold (`ms-table-file.ts`), so an
 * edited recipe, a new solver version or a damaged file is never read as another.
 * They lie on disk, at most `KEPT_TABLES` of 2.8 MB, the oldest leaving first.
 * Everything here is optional: without storage or network a table is solved.
 */

import { geographicSkyFrom } from '@portfolio/project-model/units';
import { worldBasis } from './atmosphere/spectral/world';
import { createSpectralMedium, type SpectralMedium } from './atmosphere/spectral/medium';
import type { MsBandSolution } from './atmosphere/spectral/ms-chords';
import { directionalTableKey } from './atmosphere/spectral/ms-recipe';
import {
	decodeDirectionalTable,
	encodeDirectionalTable,
} from './atmosphere/spectral/ms-table-file';
import { DEFAULT_SKY_SITE, earthRecipeOf } from './geographic-environment';
import shippedUrl from './atmosphere/spectral/default-directional.bin?url';

export const KEPT_TABLES = 12;
const STORE = 'biskiq-directional-tables';
/** A picture never waits longer than this for a table that may not come. */
const FIND_TIMEOUT_MS = 2_000;

/** The recipe of a Sky that nobody has edited yet: the shipped table is for this one. */
export function defaultSkyRecipe() {
	return earthRecipeOf(
		geographicSkyFrom({ site: DEFAULT_SKY_SITE, instant: { utcSeconds: 0, offsetMinutes: 0 } }),
	);
}

type Storage = Pick<CacheStorage, 'open'>;

export type DirectionalTables = {
	/** The table of this medium, if it is at hand. */
	find(medium: SpectralMedium): Promise<MsBandSolution | null>;
	/** Keeps a table that was just solved, also the default one when its file could not be read. */
	keep(medium: SpectralMedium, blocks: readonly MsBandSolution[]): Promise<void>;
};

export function createDirectionalTables(
	options: {
		readonly storage?: Storage | null;
		readonly fetchShipped?: (signal: AbortSignal) => Promise<ArrayBuffer>;
		readonly origin?: string;
	} = {},
): DirectionalTables {
	const storage =
		options.storage !== undefined
			? options.storage
			: ((globalThis as { caches?: Storage }).caches ?? null);
	const origin = options.origin ?? (globalThis as { location?: Location }).location?.origin;
	const fetchShipped =
		options.fetchShipped ??
		(async (signal: AbortSignal) => {
			const response = await fetch(shippedUrl, { signal });
			if (!response.ok) throw new Error(`directional table: ${response.status}`);
			return response.arrayBuffer();
		});
	const shippedKey = directionalTableKey(createSpectralMedium(defaultSkyRecipe(), worldBasis()));
	/** Tables looked for in vain: a scrubbed dial asks for each of them many times. */
	const absent = new Set<string>();
	const address = (key: string) => `${origin}/__directional-tables/${encodeURIComponent(key)}`;

	async function read(medium: SpectralMedium, key: string, signal: AbortSignal) {
		if (key === shippedKey) {
			const found = decodeDirectionalTable(medium, await fetchShipped(signal));
			if (found) return found;
		}
		if (!storage || !origin) return null;
		const store = await storage.open(STORE);
		const kept = await store.match(address(key));
		return kept ? decodeDirectionalTable(medium, await kept.arrayBuffer()) : null;
	}

	return {
		async find(medium) {
			const key = directionalTableKey(medium);
			if (absent.has(key)) return null;
			const stop = new AbortController();
			let timer: ReturnType<typeof setTimeout> | undefined;
			const late = new Promise<null>((resolve) => {
				timer = setTimeout(() => {
					stop.abort();
					resolve(null);
				}, FIND_TIMEOUT_MS);
			});
			const found = await Promise.race([read(medium, key, stop.signal).catch(() => null), late]);
			clearTimeout(timer);
			if (!found) absent.add(key);
			return found;
		},
		async keep(medium, blocks) {
			const key = directionalTableKey(medium);
			absent.delete(key);
			if (!storage || !origin) return;
			try {
				const bytes = encodeDirectionalTable(medium, blocks);
				const store = await storage.open(STORE);
				await store.put(address(key), new Response(bytes as BodyInit));
				const kept = await store.keys();
				for (const old of kept.slice(0, Math.max(0, kept.length - KEPT_TABLES)))
					await store.delete(old);
			} catch {
				// No room on disk: the table is solved again next time.
			}
		},
	};
}
