import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/render/artwork/artwork-decode', () => ({ verifyArtworkDecode: vi.fn(async () => {}) }));

import {
	FINISH_IMAGE_POLICY,
	importProjectImage,
	verifyArtworkLibrary,
	verifyProjectImageClosure
} from '$lib/authoring/artwork/project-artwork';
import { createVerifiedProjectImageCache } from '$lib/authoring/artwork/project-image-cache';
import { finishImageLabel, finishImageWarning } from '$lib/authoring/look/finish-image.svelte';
import { artworkSelectionGeometry } from '$lib/authoring/artwork/artwork-overlay';
import {
	ARTWORK_TRIM_DISPLAY_EDGE,
	ARTWORK_TRIM_SOURCE_EDGE,
	artworkTrimDisplayBox,
	artworkTrimSourceScale
} from '$lib/authoring/artwork/artwork-trim-display';
import { verifyArtworkDecode } from '$lib/render/artwork/artwork-decode';
import { imageSha256 } from '$lib/render/artwork/image-digest';
import { ProjectPersistenceError, type ProjectApi, type ProjectAssetMetadata } from '$lib/platform/project-persistence';
import type { CameraFreeSceneDocument, ProjectEnvelope, TypedResource } from '@portfolio/project-model/units';

const PNG = Uint8Array.from(
	atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='),
	(char) => char.charCodeAt(0)
);
const PLACED = '00000000-0000-4000-8000-000000000001';
const UNPLACED = '00000000-0000-4000-8000-000000000002';
const FINISH = '00000000-0000-4000-8000-000000000003';
const image = { pixelWidth: 1, pixelHeight: 1 };

function row(assetId: string, sha256: string): ProjectAssetMetadata {
	return {
		id: assetId,
		projectId: 'project',
		name: assetId,
		kind: 'texture',
		storageKind: 'r2',
		sourceKind: 'upload',
		sourceRef: null,
		mime: 'image/png',
		byteSize: PNG.length,
		sha256,
		importState: 'ready',
		createdAt: '2026-11-11T00:00:00.000Z',
		updatedAt: '2026-11-11T00:00:00.000Z'
	};
}

function scene(): CameraFreeSceneDocument {
	return {
		formatVersion: 27,
		textures: [],
		materials: [],
		artworkLibrary: [
			{ assetId: PLACED, name: 'Placed', ...image },
			{ assetId: UNPLACED, name: 'Shelf only', ...image }
		],
		entities: [{
			kind: 'artwork', id: 'artwork-1', name: 'Placed', position: [0, 1, 0],
			rotation: [0, 0, 0], widthMeters: 1, source: { kind: 'image', assetId: PLACED, ...image }
		}]
	};
}

function api(rows: ProjectAssetMetadata[], bytes: Uint8Array = PNG) {
	const loadAssetContent = vi.fn(async (_projectId: string, _assetId: string) => ({
		bytes,
		mime: 'image/png' as const
	}));
	const listAssets = vi.fn(async () => rows);
	return {
		api: { listAssets, loadAssetContent } as unknown as ProjectApi,
		listAssets,
		loadAssetContent
	};
}

function finishScene(): CameraFreeSceneDocument {
	return {
		formatVersion: 27,
		textures: [{ id: FINISH, name: 'Brick', uri: `/project-assets/${FINISH}` }],
		materials: [{ id: 'finish', name: 'Finish', base: { catalogue: 'plaster-warm' }, overrides: { color: '#ffffff', maps: { color: { image: { textureId: FINISH } } } } }],
		entities: [],
		artworkLibrary: []
	};
}

function envelopeOf(sceneDocument: CameraFreeSceneDocument, resources: TypedResource[]): ProjectEnvelope {
	return {
		units: {
			scene: { data: sceneDocument },
			resources: { data: { resources } }
		}
	} as unknown as ProjectEnvelope;
}

function finishResource(sha256: string): TypedResource {
	return {
		kind: 'texture', id: FINISH, contentRevision: sha256, unresolved: null,
		pin: { hash: sha256, mime: 'image/png', size: PNG.length, locator: `/project-assets/${FINISH}` }
	};
}

describe('cold-load project image closure', () => {
	beforeEach(() => vi.clearAllMocks());

	it('verifies a Finish-only image against its authored pin and rents the bytes to the load scope', async () => {
		const digest = `sha256-${await imageSha256(PNG)}`;
		const harness = api([row(FINISH, digest)]);
		const cache = createVerifiedProjectImageCache();
		const requirements = await verifyProjectImageClosure(
			harness.api,
			'project',
			envelopeOf(finishScene(), [finishResource(digest)]),
			new AbortController().signal,
			{ savedBaseToken: 'saved-base:base', cache }
		);
		expect(requirements.map((requirement) => requirement.assetId)).toEqual([FINISH]);
		expect(harness.listAssets).toHaveBeenCalledTimes(1);
		expect(harness.loadAssetContent).toHaveBeenCalledTimes(1);
		expect(vi.mocked(verifyArtworkDecode)).not.toHaveBeenCalled();
		expect(cache.take('project', FINISH)).toMatchObject({ bytes: PNG, mime: 'image/png' });
		expect(cache.take('project', FINISH)).toBeNull();
	});

	it('names a missing row, corrupt bytes and a changed pin as distinct source refusals', async () => {
		const digest = `sha256-${await imageSha256(PNG)}`;
		const signal = new AbortController().signal;
		const source = envelopeOf(finishScene(), [finishResource(digest)]);

		await expect(verifyProjectImageClosure(api([]).api, 'project', source, signal)).rejects.toMatchObject({
			diagnostic: {
				code: 'image-missing', projectId: 'project', savedBase: null, assetId: FINISH,
				expectedPin: { hash: digest },
				paths: [
					'$.units.scene.data.textures[0].uri',
					'$.units.scene.data.materials[0].overrides.maps.color.image.textureId'
				]
			}
		});

		const corrupt = api([row(FINISH, digest)], Uint8Array.from(PNG, (value, index) => index === PNG.length - 1 ? value ^ 1 : value));
		await expect(verifyProjectImageClosure(corrupt.api, 'project', source, signal)).rejects.toMatchObject({
			diagnostic: { code: 'image-corrupt', assetId: FINISH }
		});

		const changed = api([row(FINISH, `sha256-${'0'.repeat(64)}`)]);
		await expect(verifyProjectImageClosure(changed.api, 'project', source, signal)).rejects.toMatchObject({
			diagnostic: { code: 'image-pin-changed', assetId: FINISH }
		});
	});

	it('refuses a texture with no authored pin before fetching any bytes', async () => {
		const harness = api([]);
		await expect(
			verifyProjectImageClosure(
				harness.api, 'project', envelopeOf(finishScene(), []), new AbortController().signal,
				{ savedBaseToken: 'saved-base:base' }
			)
		).rejects.toMatchObject({
			diagnostic: {
				code: 'image-requirement-invalid',
				savedBase: 'saved-base:base',
				paths: ['$.units.resources.data.resources']
			}
		});
		expect(harness.listAssets).not.toHaveBeenCalled();
		expect(harness.loadAssetContent).not.toHaveBeenCalled();
	});

	it('refuses a permission failure as its own diagnostic', async () => {
		const digest = `sha256-${await imageSha256(PNG)}`;
		const forbidden = {
			listAssets: vi.fn(async () => { throw new ProjectPersistenceError('auth', 'sign in'); }),
			loadAssetContent: vi.fn()
		} as unknown as ProjectApi;
		await expect(
			verifyProjectImageClosure(forbidden, 'project', envelopeOf(finishScene(), [finishResource(digest)]), new AbortController().signal)
		).rejects.toMatchObject({ diagnostic: { code: 'image-forbidden' } });
	});
});

describe('verified project image loading cache', () => {
	it('is bounded, evicts the oldest entry and clears one project', () => {
		const cache = createVerifiedProjectImageCache({ maxBytes: 10 });
		cache.put('project', 'a', { bytes: new Uint8Array(6), mime: 'image/png' });
		cache.put('project', 'b', { bytes: new Uint8Array(6), mime: 'image/png' });
		expect(cache.size).toBe(1);
		expect(cache.take('project', 'a')).toBeNull();
		expect(cache.take('project', 'b')).not.toBeNull();
		cache.put('project', 'c', { bytes: new Uint8Array(4), mime: 'image/png' });
		cache.put('other', 'd', { bytes: new Uint8Array(4), mime: 'image/png' });
		cache.clear('project');
		expect(cache.size).toBe(1);
		expect(cache.take('other', 'd')).not.toBeNull();
	});
});

describe('Artwork reopen verification', () => {
	beforeEach(() => vi.clearAllMocks());

	it('hashes every shelf entry and decodes only a placed image', async () => {
		const digest = `sha256-${await imageSha256(PNG)}`;
		const harness = api([row(PLACED, digest), row(UNPLACED, digest)]);
		const signal = new AbortController().signal;
		await verifyArtworkLibrary(harness.api, 'project', scene(), signal);
		expect(harness.listAssets).toHaveBeenCalledTimes(1);
		expect(harness.loadAssetContent).toHaveBeenCalledTimes(2);
		expect(vi.mocked(verifyArtworkDecode)).toHaveBeenCalledTimes(1);
		expect(vi.mocked(verifyArtworkDecode)).toHaveBeenCalledWith(
			PNG,
			'image/png',
			expect.objectContaining({ assetId: PLACED, ...image })
		);
	});

	it('refuses changed unplaced bytes without decoding them', async () => {
		const digest = `sha256-${await imageSha256(PNG)}`;
		const harness = api([row(PLACED, `sha256-${'0'.repeat(64)}`), row(UNPLACED, digest)]);
		await expect(
			verifyArtworkLibrary(harness.api, 'project', { ...scene(), entities: [] }, new AbortController().signal)
		).rejects.toThrow('do not match the saved project');
		expect(harness.loadAssetContent).toHaveBeenCalledTimes(1);
		expect(vi.mocked(verifyArtworkDecode)).not.toHaveBeenCalled();
	});
});

describe('Finish images through the shared project importer (D3)', () => {
	const digest = async () => `sha256-${await imageSha256(PNG)}`;

	function importHarness() {
		let rows: ProjectAssetMetadata[] = [];
		const listAssets = vi.fn(async () => rows);
		const registerAsset = vi.fn(async (_projectId: string, _name: string, _signal?: AbortSignal) => row('imported-finish', await digest()));
		const uploadAsset = vi.fn(async (_projectId: string, assetId: string, _bytes: Uint8Array, _signal?: AbortSignal) => {
			const uploaded = { ...row(assetId, await digest()), name: 'Brick wall.png' };
			rows = [uploaded];
			return uploaded;
		});
		const api = {
			listAssets,
			registerAsset,
			uploadAsset,
			loadAssetContent: vi.fn(async () => ({ bytes: PNG, mime: 'image/png' as const }))
		} as unknown as ProjectApi;
		return { api, listAssets, registerAsset, uploadAsset };
	}

	function file(name = 'Brick wall.png'): File {
		return new File([PNG], name, { type: 'image/png' });
	}

	it('imports once, then reuses the same bytes without a second upload', async () => {
		const harness = importHarness();
		const signal = new AbortController().signal;
		const first = await importProjectImage(harness.api, 'project', file(), signal, FINISH_IMAGE_POLICY);
		expect(first).toMatchObject({
			assetId: 'imported-finish',
			name: 'Brick wall.png',
			pixelWidth: 1,
			pixelHeight: 1,
			mime: 'image/png',
			byteSize: PNG.length
		});
		expect(harness.registerAsset).toHaveBeenCalledTimes(1);
		expect(harness.uploadAsset).toHaveBeenCalledTimes(1);

		const second = await importProjectImage(harness.api, 'project', file(), signal, FINISH_IMAGE_POLICY);
		expect(second.assetId).toBe(first.assetId);
		expect(second.sha256).toBe(first.sha256);
		expect(harness.registerAsset).toHaveBeenCalledTimes(1);
		expect(harness.uploadAsset).toHaveBeenCalledTimes(1);
		expect(vi.mocked(verifyArtworkDecode)).toHaveBeenCalledTimes(2);
	});

	it('reserves and uploads identical in-flight bytes once (T2.S8 E5)', async () => {
		const harness = importHarness();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		const upload = harness.uploadAsset.getMockImplementation()!;
		harness.uploadAsset.mockImplementation(async (...args) => {
			await gate;
			return upload(...args);
		});
		const signal = new AbortController().signal;
		const both = Promise.all([
			importProjectImage(harness.api, 'project', file('Steel_ORM.png'), signal, FINISH_IMAGE_POLICY),
			importProjectImage(harness.api, 'project', file('steel orm copy.png'), signal, FINISH_IMAGE_POLICY)
		]);
		await new Promise((resolve) => setTimeout(resolve, 0));
		release();
		const [left, right] = await both;
		expect(left.assetId).toBe('imported-finish');
		expect(right.assetId).toBe(left.assetId);
		expect(harness.registerAsset).toHaveBeenCalledTimes(1);
		expect(harness.uploadAsset).toHaveBeenCalledTimes(1);
	});

	it('prefers an already referenced ready row, else the lexically first, among identical bytes', async () => {
		const sha = await digest();
		const rows = [row('c-row', sha), row('a-row', sha), row('b-row', sha)];
		const listed = { ...importHarness(), rows };
		listed.listAssets.mockImplementation(async () => rows);
		const signal = new AbortController().signal;
		const lexical = await importProjectImage(listed.api, 'project', file(), signal, FINISH_IMAGE_POLICY);
		expect(lexical.assetId).toBe('a-row');
		const referenced = await importProjectImage(listed.api, 'project', file(), signal, FINISH_IMAGE_POLICY, {
			preferAssetIds: new Set(['c-row'])
		});
		expect(referenced.assetId).toBe('c-row');
		expect(listed.registerAsset).not.toHaveBeenCalled();
		expect(listed.uploadAsset).not.toHaveBeenCalled();
	});

	it('refuses past the Artwork byte cap before reading the file', async () => {
		const harness = importHarness();
		const oversized = {
			name: 'Huge.png',
			size: FINISH_IMAGE_POLICY.maxBytes + 1,
			arrayBuffer: vi.fn(async () => PNG.buffer)
		} as unknown as File;
		await expect(
			importProjectImage(harness.api, 'project', oversized, new AbortController().signal, FINISH_IMAGE_POLICY)
		).rejects.toThrow('Finish images must be 25 MiB or smaller.');
		expect(oversized.arrayBuffer).not.toHaveBeenCalled();
		expect(harness.listAssets).not.toHaveBeenCalled();
	});

	it('names the policy in a probe refusal and never downscales', async () => {
		const harness = importHarness();
		const notAnImage = new File([new Uint8Array([1, 2, 3])], 'notes.png', { type: 'image/png' });
		await expect(
			importProjectImage(harness.api, 'project', notAnImage, new AbortController().signal, FINISH_IMAGE_POLICY)
		).rejects.toThrow('Finish requires');
		// The successful import above already proved 1 × 1 stays 1 × 1; the
		// warning states the consequence rather than resizing.
		expect(finishImageWarning(1, 1)).toContain('Low resolution');
		expect(finishImageWarning(256, 256)).toBeNull();
		expect(finishImageLabel('Brick wall.png')).toBe('Brick wall');
		expect(finishImageLabel('.png')).toBe('Image');
	});
});

describe('Artwork selection polygon', () => {
	const square = [
		{ x: 100, y: 100 },
		{ x: 100, y: 200 },
		{ x: 200, y: 200 },
		{ x: 200, y: 100 }
	];
	const sizes = { imageWidthCm: 180, imageHeightCm: 101.3, framedWidthCm: 191.6, framedHeightCm: 113.2 };

	it('pushes every corner outward and keeps image-size tags, adding the framed reading only during a drag', () => {
		const selected = artworkSelectionGeometry(square, sizes, false);
		expect(selected.corners).toHaveLength(4);
		expect(selected.corners[0]!.x).toBeCloseTo(100 - 6 / Math.SQRT2, 6);
		expect(selected.corners[2]!.x).toBeCloseTo(200 + 6 / Math.SQRT2, 6);
		expect(selected.tags.map((tag) => tag.id)).toEqual(['bottom', 'right']);
		expect(selected.tags[0]).toMatchObject({ text: '180.0 cm' });
		expect(selected.tags[1]).toMatchObject({ text: '101.3 cm' });

		const dragging = artworkSelectionGeometry(square, sizes, true);
		expect(dragging.tags).toHaveLength(1);
		expect(dragging.tags[0]!.text).toBe('180.0 × 101.3 cm · framed 191.6 × 113.2');
	});

	it('draws a stand-off polygon but no tags when fewer than four corners project', () => {
		const partial = artworkSelectionGeometry(square.slice(0, 2), sizes, false);
		expect(partial.tags).toEqual([]);
		expect(partial.polygon.length).toBeGreaterThan(0);
	});
});

describe('Crop and Straighten source display', () => {
	it('fills the long edge and preserves the source aspect in both orientations', () => {
		for (const aspect of [0.25, 0.5, 1, 2, 3]) {
			const box = artworkTrimDisplayBox(aspect);
			expect(Math.max(box.width, box.height)).toBe(ARTWORK_TRIM_DISPLAY_EDGE);
			expect(box.width / box.height).toBeCloseTo(aspect, 10);
		}
	});

	it('bounds the transient display decode and never upscales it', () => {
		expect(artworkTrimSourceScale(4096, 2731)).toBeCloseTo(ARTWORK_TRIM_SOURCE_EDGE / 4096, 12);
		expect(artworkTrimSourceScale(130, 90)).toBe(1);
		expect(artworkTrimSourceScale(0.1, 0.1)).toBe(1);
	});
});
