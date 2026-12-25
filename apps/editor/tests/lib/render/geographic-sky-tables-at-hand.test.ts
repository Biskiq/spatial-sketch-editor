/**
 * WS9 A1 · the evaluation worker reads a table that is at hand before its first
 * picture: no preview, one read for a recipe, and none for another hour or gain.
 */
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { geographicSkyFrom, type SceneGeographicSky } from '@portfolio/project-model/units';
import { DEFAULT_SKY_SITE } from '$lib/render/geographic-environment';
import type { GeographicSkyWorkerResponse } from '$lib/render/geographic-sky.worker';

it('evaluates the default Sky with the shipped table, and reads it once', { timeout: 60_000 }, async () => {
	const bytes = readFileSync('src/lib/render/atmosphere/spectral/default-directional.bin');
	const fetched = vi.fn(async () => new Response(new Uint8Array(bytes)));
	vi.stubGlobal('fetch', fetched);
	const scope = globalThis as unknown as {
		onmessage: ((event: { data: unknown }) => void) | null;
		postMessage: unknown;
	};
	const replies: GeographicSkyWorkerResponse[] = [];
	const before = scope.postMessage;
	scope.postMessage = (message: GeographicSkyWorkerResponse) => replies.push(message);
	try {
		await import('$lib/render/geographic-sky.worker');
		let id = 0;
		const evaluate = async (sky: SceneGeographicSky) => {
			id += 1;
			scope.onmessage!({ data: { id, sky, quality: 'coarse' } });
			await vi.waitFor(() => expect(replies.some((r) => 'id' in r && r.id === id)).toBe(true), {
				timeout: 30_000,
			});
			const reply = replies.find((r) => 'id' in r && r.id === id)!;
			if (!('product' in reply)) throw new Error('no product');
			return reply.product;
		};
		const sky = geographicSkyFrom({
			site: { ...DEFAULT_SKY_SITE },
			instant: { utcSeconds: 1_750_514_400, offsetMinutes: -240 },
		});
		expect((await evaluate(sky)).validity.transport).toBe('directional');
		expect(replies.map((r) => r.kind ?? 'evaluated')).toEqual(['held', 'evaluated']);

		const later = { ...sky, instant: { ...sky.instant, utcSeconds: sky.instant.utcSeconds + 3_600 } };
		expect((await evaluate(later)).validity.transport).toBe('directional');
		const brighter = { ...sky, artistic: { skyTint: [2, 2, 2] as [number, number, number] } };
		expect((await evaluate(brighter)).validity.transport).toBe('directional');
		expect(fetched).toHaveBeenCalledTimes(1);

		const hazy = { ...sky, atmosphere: { ...sky.atmosphere, aerosolOpticalDepth: 0.2 } };
		expect((await evaluate(hazy)).validity.transport).toBe('preview');
		expect(replies.filter((r) => r.kind === 'held')).toHaveLength(1);
	} finally {
		scope.postMessage = before;
		scope.onmessage = null;
		vi.unstubAllGlobals();
	}
});
