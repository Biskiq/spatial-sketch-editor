/**
 * WS9 A1 · tables by recipe: the shipped table is the solver's own result, a kept
 * table comes back bit for bit, and nothing is ever read as the table of another recipe.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { buildColumnTable } from '$lib/render/atmosphere/spectral/columns';
import {
	createSpectralMedium,
	type EarthRecipe,
	type SpectralMedium,
} from '$lib/render/atmosphere/spectral/medium';
import type { MsBandSolution } from '$lib/render/atmosphere/spectral/ms-chords';
import {
	directionalBlocks,
	directionalTableKey,
	solveDirectionalBlock,
} from '$lib/render/atmosphere/spectral/ms-recipe';
import {
	decodeDirectionalTable,
	encodeDirectionalTable,
} from '$lib/render/atmosphere/spectral/ms-table-file';
import { worldBasis } from '$lib/render/atmosphere/spectral/world';
import { defaultSkyRecipe } from '$lib/render/geographic-environment';
import {
	createDirectionalTables,
	KEPT_TABLES,
} from '$lib/render/directional-tables';

const shippedFile = (): ArrayBuffer => {
	const file = readFileSync('src/lib/render/atmosphere/spectral/default-directional.bin');
	return new Uint8Array(file).buffer;
};
const mediumOf = (change: Partial<EarthRecipe> = {}) =>
	createSpectralMedium({ ...defaultSkyRecipe(), ...change }, worldBasis());

/** Cache Storage as far as the store uses it, in insertion order as the browser's. */
function fakeStorage() {
	const files = new Map<string, Response>();
	return {
		files,
		open: async () =>
			({
				match: async (url: string) => files.get(url)?.clone(),
				put: async (url: string, response: Response) => void files.set(url, response),
				keys: async () => [...files.keys()],
				delete: async (url: string) => files.delete(url),
			}) as unknown as Cache,
	};
}
const nothingShipped = async () => {
	throw new Error('offline');
};

describe('the shipped directional table', () => {
	let shipped: MsBandSolution;
	const medium = mediumOf();
	beforeAll(() => {
		shipped = decodeDirectionalTable(medium, shippedFile())!;
	});

	it('is the table of the default Sky, all bands converged', () => {
		expect(shipped).not.toBeNull();
		expect(shipped.bands).toHaveLength(12);
		for (const d of shipped.diagnostics) expect(d.stop).not.toBe('limit');
	});

	// The other bands are compared in `directional-shipped.heavy.test.ts`.
	it('has the bits this solver gives today', { timeout: 30_000 }, () => {
		const bands = directionalBlocks(medium)[1]!.slice(0, 1);
		const solved = solveDirectionalBlock(medium, buildColumnTable(medium), bands);
		const size = solved.moments.length;
		const at = bands[0]! * size;
		expect(shipped.moments.subarray(at, at + size)).toEqual(solved.moments);
		expect(shipped.diagnostics[bands[0]!]).toEqual(solved.diagnostics[0]);
	});
});

describe('a table as a file', () => {
	const medium = mediumOf();

	it('comes back bit for bit from blocks in any order', () => {
		const whole = decodeDirectionalTable(medium, shippedFile())!;
		const size = whole.moments.length / 12;
		const part = (bands: number[]): MsBandSolution => ({
			bands,
			moments: Float32Array.from(
				bands.flatMap((b) => [...whole.moments.subarray(b * size, (b + 1) * size)]),
			),
			groundIrradiance: Float64Array.from(
				bands.flatMap((b) => [...whole.groundIrradiance.subarray(b * 40, (b + 1) * 40)]),
			),
			diagnostics: bands.map((b) => whole.diagnostics[b]!),
		});
		const file = encodeDirectionalTable(medium, [
			part([9, 10, 11]),
			part([0, 1, 2, 3, 4]),
			part([5, 6, 7, 8]),
		]);
		expect(Buffer.compare(file, new Uint8Array(shippedFile()))).toBe(0);
		expect(() => encodeDirectionalTable(medium, [part([0, 1])])).toThrow(/missing/);
	});

	it('is nothing under another recipe, cut short or changed', () => {
		const others: Partial<EarthRecipe>[] = [
			{ siteElevationMeters: 77 },
			{ aerosolOpticalDepth: 0.0078 },
			{ aerosolAsymmetry: 0.81 },
			{ ozoneColumnDobson: 301 },
			{ groundAlbedo: [0.2, 0.2, 0.21] },
			{ scatteringScale: 1.01 },
		];
		for (const change of others)
			expect(decodeDirectionalTable(mediumOf(change), shippedFile())).toBeNull();
		expect(decodeDirectionalTable(medium, shippedFile(), { degree: 10 })).toBeNull();
		expect(decodeDirectionalTable(medium, new ArrayBuffer(0))).toBeNull();
		expect(decodeDirectionalTable(medium, shippedFile().slice(0, -4))).toBeNull();
		for (const at of [5, 9, 40, 5_000, 2_000_000]) {
			const damaged = shippedFile();
			new Uint8Array(damaged)[at]! ^= 1;
			expect(decodeDirectionalTable(medium, damaged)).toBeNull();
		}
	});
});

describe('tables at hand', () => {
	const solution = () => decodeDirectionalTable(mediumOf(), shippedFile())!;
	const keepAs = async (
		tables: ReturnType<typeof createDirectionalTables>,
		medium: SpectralMedium,
	) => tables.keep(medium, [solution()]);

	it('reads the shipped file for the default Sky only', async () => {
		const fetchShipped = vi.fn(async () => shippedFile());
		const tables = createDirectionalTables({ storage: null, fetchShipped, origin: 'http://x' });
		expect(await tables.find(mediumOf({ aerosolOpticalDepth: 0.3 }))).toBeNull();
		expect(fetchShipped).not.toHaveBeenCalled();
		expect((await tables.find(mediumOf()))!.moments).toEqual(solution().moments);
	});

	it('finds what it kept, in a later session too, and never for another recipe', async () => {
		const storage = fakeStorage();
		const options = { storage, fetchShipped: nothingShipped, origin: 'http://x' };
		const tables = createDirectionalTables(options);
		const hazy = mediumOf({ aerosolOpticalDepth: 0.3 });
		expect(await tables.find(hazy)).toBeNull();
		await keepAs(tables, hazy);
		for (const session of [tables, createDirectionalTables(options)]) {
			expect((await session.find(hazy))!.moments).toEqual(solution().moments);
			expect(await session.find(mediumOf({ aerosolOpticalDepth: 0.31 }))).toBeNull();
		}
		// A file that lies under the name of another table names itself.
		const [url] = [...storage.files.keys()];
		const other = mediumOf({ aerosolOpticalDepth: 0.4 });
		storage.files.set(
			url!.replace(
				encodeURIComponent(directionalTableKey(hazy)),
				encodeURIComponent(directionalTableKey(other)),
			),
			storage.files.get(url!)!,
		);
		expect(await createDirectionalTables(options).find(other)).toBeNull();
	});

	it('keeps a bounded number, the oldest leaving first', async () => {
		const storage = fakeStorage();
		const tables = createDirectionalTables({
			storage,
			fetchShipped: nothingShipped,
			origin: 'http://x',
		});
		const media = Array.from({ length: KEPT_TABLES + 2 }, (_, i) =>
			mediumOf({ siteElevationMeters: i }),
		);
		for (const medium of media) await keepAs(tables, medium);
		expect(storage.files.size).toBe(KEPT_TABLES);
		expect(await tables.find(media[1]!)).toBeNull();
		expect(await tables.find(media[2]!)).not.toBeNull();
	});

	it('does without storage, and does not wait for a file that never comes', async () => {
		vi.useFakeTimers();
		try {
			let aborted = false;
			const tables = createDirectionalTables({
				storage: { open: async () => Promise.reject(new Error('denied')) },
				origin: 'http://x',
				fetchShipped: (signal) =>
					new Promise(() => {
						signal.addEventListener('abort', () => (aborted = true));
					}),
			});
			await expect(keepAs(tables, mediumOf({ siteElevationMeters: 5 }))).resolves.toBeUndefined();
			const search = tables.find(mediumOf());
			await vi.advanceTimersByTimeAsync(2_000);
			expect(await search).toBeNull();
			expect(aborted).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});
});
