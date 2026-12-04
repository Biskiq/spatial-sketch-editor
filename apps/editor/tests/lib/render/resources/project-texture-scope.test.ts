/**
 * T2.S4b — the authenticated project texture scope.
 *
 * A Finish image is creator bytes, so the scope loads it through the API,
 * verifies the Scene's pinned sha256/MIME/size before decoding, and revokes its
 * object URL. These tests pin the refusals as well as the happy path.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('three', async () => {
	const actual = await vi.importActual<typeof import('three')>('three');
	class MockTextureLoader {
		async loadAsync(url: string) {
			return {
				uuid: `texture:${url}`,
				image: { complete: true, naturalWidth: 1, naturalHeight: 1 },
				needsUpdate: false,
				colorSpace: '',
				wrapS: 0,
				wrapT: 0,
				repeat: { set() {}, x: 1, y: 1 },
				rotation: 0,
				center: { set() {} },
				dispose: vi.fn()
			};
		}
	}
	return { ...actual, TextureLoader: MockTextureLoader };
});

import { Texture } from 'three';
import { acquireFinishViews, resetFinishViewsForTests } from '$lib/render/resources/finish-views';
import { createProjectTextureScope, type ProjectTexturePin } from '$lib/render/resources/project-texture-scope';
import {
	loadFinishTexture,
	loadSourceTexture,
	resetTextureCachesForTests
} from '$lib/render/resources/texture-store';
import { imageSha256 } from '$lib/render/artwork/image-digest';

const PNG = Uint8Array.from(
	atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='),
	(char) => char.charCodeAt(0)
);
const ASSET = '00000000-0000-4000-8000-0000000000aa';
const URI = `/project-assets/${ASSET}`;
const FAILURE_URI = '/textures/broken.png';

let digest = '';
let pins: Map<string, ProjectTexturePin>;
let loadedBytes: Uint8Array;
let loadedMime: 'image/png' | 'image/jpeg' | 'image/webp';
let onFailure: ReturnType<typeof vi.fn>;
let onSuccess: ReturnType<typeof vi.fn>;

function scope() {
	return createProjectTextureScope({
		scopeId: 'project:finish-test',
		load: async () => ({ bytes: loadedBytes, mime: loadedMime }),
		pins: () => pins,
		onFailure,
		onSuccess
	});
}

afterEach(() => {
	resetFinishViewsForTests();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

beforeEach(async () => {
	resetTextureCachesForTests();
	digest = `sha256-${await imageSha256(PNG)}`;
	pins = new Map([[ASSET, { hash: digest, mime: 'image/png', size: PNG.length }]]);
	loadedBytes = PNG;
	loadedMime = 'image/png';
	onFailure = vi.fn();
	onSuccess = vi.fn();
});

describe('project texture scope', () => {
	it('verifies the pinned bytes, records the decoded size and revokes the object URL', async () => {
		const revoke = vi.spyOn(URL, 'revokeObjectURL');
		const texture = await scope().loader(URI, 'map');
		expect(texture.uuid).toMatch(/^texture:blob:/);
		expect(onSuccess).toHaveBeenCalledWith(URI);
		expect(onFailure).not.toHaveBeenCalled();
		expect(revoke).toHaveBeenCalledTimes(1);
		expect(revoke.mock.calls[0]![0]).toMatch(/^blob:/);

		const product = scope();
		await product.loader(URI, 'map');
		expect(product.dimensionsOf(ASSET)).toEqual({ width: 1, height: 1 });
		expect(product.aspectOf(ASSET)).toBe(1);
		// CSS previews need a URL the editor origin can actually read; the
		// authenticated Scene URI itself would 404 there.
		const preview = product.previewUriOf(ASSET);
		expect(preview).toMatch(/^blob:/);
		expect(product.previewUriOf('missing')).toBeNull();
		const revokePreview = vi.spyOn(URL, 'revokeObjectURL');
		product.dispose();
		expect(revokePreview).toHaveBeenCalledWith(preview);
		expect(product.dimensionsOf('missing')).toBeNull();
		expect(product.aspectOf('missing')).toBeNull();
	});

	it('publishes one carrier fact across colour and raw decodes until Retry forgets it', async () => {
		vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1, height: 1, close: vi.fn() })));
		const onCarrierVerified = vi.fn();
		const product = createProjectTextureScope({
			scopeId: 'project:carrier-fact',
			load: async () => ({ bytes: PNG, mime: 'image/png' }),
			pins: () => pins,
			onCarrierVerified
		});
		try {
			await product.prepare([URI]);
			await loadFinishTexture(URI, 'normal', product);
			expect(createImageBitmap).toHaveBeenCalledOnce();
			expect(product.carrierChannelsOf(ASSET)).not.toBeNull();
			expect(onCarrierVerified).toHaveBeenCalledExactlyOnceWith(URI);

			product.retry(URI);
			await loadSourceTexture(URI, 'map', product);
			expect(onCarrierVerified.mock.calls).toEqual([[URI], [URI]]);
		} finally {
			product.dispose();
		}
	});

	it('refuses changed bytes, a changed MIME and a changed size before decoding', async () => {
		const changed = scope();
		pins.set(ASSET, { hash: `sha256-${'0'.repeat(64)}`, mime: 'image/png', size: PNG.length });
		await expect(changed.loader(URI, 'map')).rejects.toThrow('do not match the saved project');
		expect(onFailure).toHaveBeenCalledWith(URI, 'The image bytes do not match the saved project.');

		loadedMime = 'image/jpeg';
		await expect(scope().loader(URI, 'map')).rejects.toThrow('do not match the saved project');

		loadedMime = 'image/png';
		pins.set(ASSET, { hash: digest, mime: 'image/png', size: PNG.length + 1 });
		await expect(scope().loader(URI, 'map')).rejects.toThrow('do not match the saved project');
	});

	it('refuses an unpinned project URI without asking the API for bytes', async () => {
		const load = vi.fn(async () => ({ bytes: PNG, mime: 'image/png' as const }));
		const unpinned = createProjectTextureScope({
			scopeId: 'project:unpinned',
			load,
			pins: () => new Map()
		});
		await expect(unpinned.loader(URI, 'map')).rejects.toThrow('not registered in this project');
		expect(load).not.toHaveBeenCalled();
	});

	it('passes catalogue URIs to the static texture loader', async () => {
		const product = scope();
		const texture = await product.loader('/textures/plaster.png', 'map');
		expect(texture.uuid).toBe('texture:/textures/plaster.png');
		expect(product.dimensionsOf(ASSET)).toBeNull();
	});

	it('retry drops the cached failure and prepares only that URI again', async () => {
		const product = scope();
		pins.set(ASSET, { hash: `sha256-${'0'.repeat(64)}`, mime: 'image/png', size: PNG.length });
		await product.prepare([URI]);
		await expect(loadSourceTexture(URI, 'map', product)).rejects.toThrow('Failed to load texture');
		expect(onFailure).toHaveBeenCalledTimes(1);

		pins.set(ASSET, { hash: digest, mime: 'image/png', size: PNG.length });
		product.retry(URI);
		await expect(loadSourceTexture(URI, 'map', product)).resolves.toBeTruthy();
		expect(product.dimensionsOf(ASSET)).toEqual({ width: 1, height: 1 });
	});

	it('re-prepares when the pin changes under the same URI', async () => {
		const product = scope();
		await product.prepare([URI]);
		expect(onSuccess).toHaveBeenCalledTimes(1);

		pins.set(ASSET, { hash: `sha256-${'0'.repeat(64)}`, mime: 'image/png', size: PNG.length });
		await product.prepare([URI]);
		expect(onFailure).toHaveBeenCalledWith(URI, 'The image bytes do not match the saved project.');
	});

	it('stops preparing after disposal so a later URI is not cached as a failure', async () => {
		const assetB = '00000000-0000-4000-8000-0000000000bb';
		const uriB = `/project-assets/${assetB}`;
		pins.set(assetB, { hash: digest, mime: 'image/png', size: PNG.length });
		let finishA!: (value: { bytes: Uint8Array; mime: 'image/png' }) => void;
		const load = vi.fn((assetId: string) => {
			if (assetId === ASSET) {
				return new Promise<{ bytes: Uint8Array; mime: 'image/png' }>((resolve) => (finishA = resolve));
			}
			return Promise.resolve({ bytes: PNG, mime: 'image/png' as const });
		});
		const first = createProjectTextureScope({
			scopeId: 'project:dispose-mid-prepare',
			load,
			pins: () => pins,
			onFailure
		});
		const preparing = first.prepare([URI, uriB]);
		await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
		first.dispose();
		finishA({ bytes: PNG, mime: 'image/png' });
		await preparing;

		const second = createProjectTextureScope({
			scopeId: 'project:dispose-mid-prepare',
			load,
			pins: () => pins,
			onSuccess
		});
		await second.prepare([uriB]);
		expect(onSuccess).toHaveBeenCalledWith(uriB);
		expect(second.dimensionsOf(assetB)).toEqual({ width: 1, height: 1 });
		second.dispose();
	});

	it('drops cached failures on dispose so the next scope with the same id loads again', async () => {
		let calls = 0;
		const load = vi.fn(async () => {
			calls += 1;
			return calls === 1
				? { bytes: Uint8Array.from([1, 2]), mime: 'image/png' as const }
				: { bytes: PNG, mime: 'image/png' as const };
		});
		const first = createProjectTextureScope({
			scopeId: 'project:reused-id',
			load,
			pins: () => pins,
			onFailure
		});
		await first.prepare([URI]);
		expect(onFailure).toHaveBeenCalledTimes(1);
		first.dispose();

		const second = createProjectTextureScope({
			scopeId: 'project:reused-id',
			load,
			pins: () => pins,
			onSuccess
		});
		await second.prepare([URI]);
		expect(load).toHaveBeenCalledTimes(2);
		expect(onSuccess).toHaveBeenCalledWith(URI);
		expect(second.dimensionsOf(ASSET)).toEqual({ width: 1, height: 1 });
		second.dispose();
	});

	it('does not let a late failure poison a retried load', async () => {
		let finishFirst!: (value: { bytes: Uint8Array; mime: 'image/png' }) => void;
		let calls = 0;
		const load = vi.fn(() => {
			calls += 1;
			if (calls === 1) return new Promise<{ bytes: Uint8Array; mime: 'image/png' }>((resolve) => (finishFirst = resolve));
			return Promise.resolve({ bytes: PNG, mime: 'image/png' as const });
		});
		const product = createProjectTextureScope({
			scopeId: 'project:late-failure',
			load,
			pins: () => pins,
			onFailure,
			onSuccess
		});
		const first = product.prepare([URI]);
		await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
		product.retry(URI);
		await vi.waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));

		finishFirst({ bytes: Uint8Array.from([1, 2]), mime: 'image/png' });
		await first;
		await Promise.resolve();
		expect(onFailure).not.toHaveBeenCalled();
		await expect(loadSourceTexture(URI, 'map', product)).resolves.toBeTruthy();
		expect(product.dimensionsOf(ASSET)).toEqual({ width: 1, height: 1 });
		product.dispose();
	});

	it('decodes a raw role with identity orientation and no colour conversion', async () => {
		const bitmap = { width: 1, height: 1, close: vi.fn() };
		const decode = vi.fn(async () => bitmap);
		vi.stubGlobal('createImageBitmap', decode);
		const product = scope();

		await loadSourceTexture(URI, 'normalMap', product);

		expect(decode).toHaveBeenCalledTimes(1);
		expect(decode).toHaveBeenCalledWith(expect.any(Blob), {
			imageOrientation: 'none',
			premultiplyAlpha: 'none',
			colorSpaceConversion: 'none'
		});
		product.dispose();
	});

	it('joins an eager prepare and a sampled load of the same URI', async () => {
		const product = scope();
		const prepared = product.prepare([URI]);
		const sampled = loadFinishTexture(URI, 'color', product);
		await Promise.all([prepared, sampled]);

		// Prepare uses the legacy upload policy, the Finish uses top-first rows:
		// different cache keys, but the same verified read. Neither may supersede
		// the other's project-loader generation.
		expect(onFailure).not.toHaveBeenCalled();
		expect(onSuccess).toHaveBeenCalledTimes(2);
		expect(product.dimensionsOf(ASSET)).toEqual({ width: 1, height: 1 });
		product.dispose();
	});

	it('dispose aborts loads and drops loaded textures and dimensions', async () => {
		const product = scope();
		const texture = await loadSourceTexture(URI, 'map', product);
		const dispose = vi.spyOn(texture as unknown as { dispose: () => void }, 'dispose');
		product.dispose();
		expect(dispose).toHaveBeenCalledTimes(1);
		expect(product.dimensionsOf(ASSET)).toBeNull();
		// A disposed scope refuses to hand out a live texture.
		const late = createProjectTextureScope({
			scopeId: 'project:disposed',
			load: async () => ({ bytes: PNG, mime: 'image/png' }),
			pins: () => pins
		});
		late.dispose();
		await expect(late.loader(URI, 'map')).rejects.toThrow(/aborted|closed/);
	});

	describe('with Finish views', () => {
		const rough = [{ view: 'rough', uri: URI, role: 'roughness' as const }];
		const disposed = new Map<Texture, number>();
		const disposalsOf = (texture: Texture) => disposed.get(texture) ?? 0;

		beforeEach(() => {
			disposed.clear();
			vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close: vi.fn() }));
			const dispose = Texture.prototype.dispose;
			vi.spyOn(Texture.prototype, 'dispose').mockImplementation(function (this: Texture) {
				disposed.set(this, (disposed.get(this) ?? 0) + 1);
				dispose.call(this);
			});
		});

		it.each(['retry', 'pin change'] as const)('a %s keeps a leased texture until its release', async (cause) => {
			const product = scope();
			await product.prepare([URI]);
			const old = await acquireFinishViews(rough, product);
			const texture = old.views.rough!;
			if (cause === 'retry') product.retry(URI);
			else {
				pins.set(ASSET, { hash: `sha256-${'0'.repeat(64)}`, mime: 'image/png', size: PNG.length });
				await product.prepare([URI]);
			}
			expect(disposalsOf(texture)).toBe(0);
			old.release();
			expect(disposalsOf(texture)).toBe(1);
			product.dispose();
			expect(disposalsOf(texture)).toBe(1);
		});

		it('a changed pin is not served the previous view', async () => {
			const product = scope();
			await product.prepare([URI]);
			(await acquireFinishViews(rough, product)).release();
			pins.set(ASSET, { hash: `sha256-${'0'.repeat(64)}`, mime: 'image/png', size: PNG.length });
			await product.prepare([URI]);
			vi.spyOn(console, 'warn').mockImplementation(() => {});
			expect((await acquireFinishViews(rough, product)).issues[0]?.code).toBe('image-load-failed');
			product.dispose();
		});

		it('drops every changed pin before the first image of a prepare loads', async () => {
			const assetB = '00000000-0000-4000-8000-0000000000bb';
			const uriB = `/project-assets/${assetB}`;
			pins.set(assetB, { hash: digest, mime: 'image/png', size: PNG.length });
			const product = scope();
			await product.prepare([URI, uriB]);
			const roughB = [{ view: 'rough-b', uri: uriB, role: 'roughness' as const }];
			(await acquireFinishViews(roughB, product)).release();
			const changed = { hash: `sha256-${'0'.repeat(64)}`, mime: 'image/png', size: PNG.length } as const;
			pins.set(ASSET, changed);
			pins.set(assetB, changed);
			vi.spyOn(console, 'warn').mockImplementation(() => {});
			const preparing = product.prepare([URI, uriB]);
			expect((await acquireFinishViews(roughB, product)).issues[0]?.code).toBe('image-load-failed');
			await preparing;
			product.dispose();
		});

		it.each([0, 1, 2, 3, 4])('closes a bitmap superseded %i microtasks after its decode', async (ticks) => {
			const uri = '/textures/raw.png';
			const bitmap = { width: 1, height: 1, close: vi.fn() };
			let decoded!: () => void;
			const decode = new Promise<void>((resolve) => (decoded = resolve));
			vi.stubGlobal('fetch', async () => new Response(PNG, { headers: { 'content-type': 'image/png' } }));
			vi.stubGlobal('createImageBitmap', async () => {
				decoded();
				return bitmap;
			});
			vi.spyOn(console, 'warn').mockImplementation(() => {});
			const product = scope();
			const loading = loadFinishTexture(uri, 'roughness', product).catch(() => null);
			await decode;
			for (let i = 0; i < ticks; i += 1) await Promise.resolve();
			product.retry(uri);
			await loading;
			product.dispose();
			expect(bitmap.close).toHaveBeenCalledTimes(1);
		});

		for (const action of ['retry', 'dispose'] as const) {
			it.each([0, 1, 2, 3, 4, 5, 6, 8, 12])(
				`${action} %i microtasks after the decode never leases a disposed texture`,
				async (ticks) => {
					let decoded!: () => void;
					const decode = new Promise<void>((resolve) => (decoded = resolve));
					onSuccess.mockImplementationOnce(() => decoded());
					const product = scope();
					const pending = acquireFinishViews(rough, product);
					await decode;
					for (let i = 0; i < ticks; i += 1) await Promise.resolve();
					if (action === 'retry') product.retry(URI);
					else product.dispose();
					const lease = await pending;
					const texture = lease.views.rough;
					if (action === 'retry') expect(lease.issues).toEqual([]);
					if (texture !== undefined) expect(disposalsOf(texture)).toBe(0);
					else expect(lease.issues[0]?.code).toBe('cancelled');
					lease.release();
					product.dispose();
					expect([...disposed.values()].filter((count) => count !== 1)).toEqual([]);
				}
			);
		}
	});
});
