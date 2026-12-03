/**
 * P9 — Use as Finish reads the verified original shelf image.
 *
 * The hanging may carry a Trim; the Finish must name the same immutable P20
 * asset, digest and orientated dimensions as the shelf entry. The crop is a
 * display rectangle on the Artwork, never another upload or a second file.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/render/artwork/artwork-decode', () => ({ verifyArtworkDecode: vi.fn(async () => {}) }));

import type { ArtworkLibraryEntry } from '@portfolio/project-model/artwork';
import type { CameraFreeSceneDocument, ProjectEnvelope } from '@portfolio/project-model/units';
import {
	UNIT_SOURCE_KIND,
	UNIT_SOURCE_VERSION,
	SCENE_UNIT_FORMAT_VERSION,
} from '@portfolio/project-model/units';
import {
	readArtworkForFinish,
	type ImportedProjectImage,
} from '$lib/authoring/artwork/project-artwork';
import { createImageFinishRegistration } from '$lib/authoring/look/finish-image-registration';
import type { ImageWriteContext } from '$lib/authoring/look/finish-authoring-contract';
import { ProjectPersistenceError, type ProjectApi } from '$lib/platform/project-persistence';
import { imageSha256 } from '$lib/render/artwork/image-digest';
import { attachUnitStageSource } from '$lib/authoring/stage/unit-stage-source';
import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import type { StageReadSnapshot } from '$lib/authoring/stage/accepted-read';

const ORIGINAL = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000a2';
const PNG = Uint8Array.from(
	atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='),
	(char) => char.charCodeAt(0)
);
const ENTRY: ArtworkLibraryEntry = {
	assetId: ORIGINAL,
	name: 'EXIF 6.jpg',
	pixelWidth: 1,
	pixelHeight: 1,
};
const TRIM = { center: [0.5, 0.5] as const, size: [0.5, 0.75] as const, angle: 0.15 };

async function digest(): Promise<string> {
	return `sha256-${await imageSha256(PNG)}`;
}

function row(assetId: string, sha256: string, mime = 'image/png') {
	return {
		id: assetId,
		projectId: 'project',
		name: 'EXIF 6.jpg',
		kind: 'texture' as const,
		storageKind: 'r2' as const,
		sourceKind: 'upload' as const,
		sourceRef: null,
		mime,
		byteSize: PNG.length,
		sha256,
		importState: 'ready' as const,
		createdAt: '2026-12-03T00:00:00.000Z',
		updatedAt: '2026-12-03T00:00:00.000Z'
	};
}

function api(rows: ReturnType<typeof row>[]) {
	const loadAssetContent = vi.fn(async (_projectId: string, _assetId: string) => ({
		bytes: PNG,
		mime: 'image/png' as const
	}));
	return {
		api: {
			listAssets: vi.fn(async () => rows),
			loadAssetContent
		} as unknown as ProjectApi,
		loadAssetContent
	};
}

function scene(): CameraFreeSceneDocument {
	return {
		formatVersion: SCENE_UNIT_FORMAT_VERSION,
		textures: [],
		materials: [],
		artworkLibrary: [ENTRY],
		entities: [
			{
				kind: 'artwork',
				id: 'artwork-exif',
				name: 'EXIF 6.jpg',
				position: [0, 1.5, 2],
				rotation: [0, 0, 0],
				widthMeters: 1,
				source: { kind: 'image', ...ENTRY },
				trim: { center: [...TRIM.center], size: [...TRIM.size], angle: TRIM.angle }
			}
		]
	};
}

/** The Stage source a live Stage reports, without a renderer. */
function servicesFor(api: ProjectApi): StageAdapterServices {
	const data = scene();
	const envelope = {
		units: {
			scene: { data },
			resources: { data: { resources: [] } }
		}
	} as unknown as ProjectEnvelope;
	const snapshot = attachUnitStageSource(
		{
			acceptedRevision: { projectId: 'project', revisionId: 'revision-1' },
			sourceKind: UNIT_SOURCE_KIND,
			sourceVersion: UNIT_SOURCE_VERSION,
			domain: { scene: { entities: data.entities, materials: [], artworkLibrary: data.artworkLibrary } }
		} as unknown as StageReadSnapshot,
		envelope
	);
	return {
		stage: {
			snapshot: () => snapshot,
			openContributedTask: vi.fn()
		}
	} as unknown as StageAdapterServices;
}

describe('Use as Finish from an original Artwork source', () => {
	beforeEach(() => vi.clearAllMocks());

	it('registers the shelf image id and digest while the hanging keeps its crop', async () => {
		const sha = await digest();
		const harness = api([row(ORIGINAL, sha)]);
		const services = servicesFor(harness.api);
		const accept = vi.fn(async (_input: unknown, _context: ImageWriteContext) => ({
			kind: 'accepted' as const
		}));
		const activate = vi.fn();
		const noteUsed = vi.fn();
		const onNotice = vi.fn();
		const armPaint = vi.fn();
		const registration = createImageFinishRegistration({
			servicesNow: () => services,
			accept,
			activate,
			noteUsed,
			host: {
				api: () => harness.api,
				projectId: () => 'project',
				onNotice,
				armPaint
			},
			isBusy: () => false,
			setBusy: vi.fn()
		});

		await registration.useArtworkAsFinish(ENTRY);

		expect(onNotice).not.toHaveBeenCalled();
		expect(harness.loadAssetContent).toHaveBeenCalledWith('project', ORIGINAL, expect.anything());
		expect(accept).toHaveBeenCalledTimes(1);
		const intent = accept.mock.calls[0]![0] as {
			kind: string;
			payload: {
				texture: { assetId: string; pin: Record<string, unknown> };
				entityIds: readonly string[];
			};
		};
		expect(intent.kind).toBe('scene-finish-from-image');
		expect(intent.payload.texture.assetId).toBe(ORIGINAL);
		expect(intent.payload.texture.pin).toEqual({
			hash: sha,
			mime: 'image/png',
			size: PNG.length,
			locator: `/project-assets/${ORIGINAL}`
		});
		expect(intent.payload.entityIds).toEqual([]);
		expect(JSON.stringify(intent.payload)).not.toContain('trim');
		expect(activate).toHaveBeenCalledTimes(1);
		expect(armPaint).toHaveBeenCalledWith({ kind: 'paint' });
		expect(noteUsed).not.toHaveBeenCalled();
	});

	it('refuses a saved pin, a foreign MIME and changed dimensions before registering', async () => {
		const sha = await digest();
		const signal = new AbortController().signal;
		await expect(
			readArtworkForFinish(
				api([row(ORIGINAL, sha)]).api,
				'project',
				ENTRY,
				signal,
				{ hash: `sha256-${'0'.repeat(64)}`, mime: 'image/png', size: PNG.length }
			)
		).rejects.toThrow('differs from the saved source');
		await expect(
			readArtworkForFinish(
				api([row(ORIGINAL, sha, 'image/gif')]).api,
				'project',
				ENTRY,
				signal
			)
		).rejects.toThrow('unavailable');
		await expect(
			readArtworkForFinish(api([row(ORIGINAL, sha)]).api, 'project', { ...ENTRY, pixelWidth: 2 }, signal)
		).rejects.toThrow('do not match the saved project');
	});

	it('returns the original orientated size, not the crop', async () => {
		const sha = await digest();
		const image: ImportedProjectImage = await readArtworkForFinish(
			api([row(ORIGINAL, sha)]).api,
			'project',
			ENTRY,
			new AbortController().signal
		);
		expect(image).toMatchObject({
			assetId: ORIGINAL,
			pixelWidth: 1,
			pixelHeight: 1,
			mime: 'image/png',
			byteSize: PNG.length,
			sha256: sha
		});
		expect(OTHER).not.toBe(image.assetId);
	});

	it('keeps a transient read failure typed for the caller', async () => {
		const failing = {
			listAssets: vi.fn(async () => [row(ORIGINAL, await digest())]),
			loadAssetContent: vi.fn(async () => {
				throw new ProjectPersistenceError('network', 'Cloud request failed');
			})
		} as unknown as ProjectApi;
		await expect(
			readArtworkForFinish(failing, 'project', ENTRY, new AbortController().signal)
		).rejects.toThrow('Cloud request failed');
	});
});
