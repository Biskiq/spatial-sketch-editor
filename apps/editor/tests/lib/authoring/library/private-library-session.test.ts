/**
 * T2.S8 U7 — the private-library session's save and browse authority.
 *
 * Saving is one G post over the accepted source: no `authoring.accept`, no
 * project history. Browse work is ticket-scoped, and disposal aborts every
 * in-flight read, save and transfer before a callback can reach the Stage.
 */
import { describe, expect, it, vi } from 'vitest';
import {
	createEmptyWallFirstLayoutDocument,
	type LayoutDocumentFields,
} from '@portfolio/layout-core/wall';
import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import type { SceneEntity } from '@portfolio/project-model/scene';
import { attachUnitStageSource } from '$lib/authoring/stage/unit-stage-source';
import { createPrivateLibrarySession } from '$lib/authoring/library/private-library.svelte';
import {
	MaterialLibraryClientError,
	type MaterialLibraryClient,
} from '$lib/authoring/adapters/scene/library/material-client';
import { draftFinishId } from '$lib/authoring/materials/material-set';
import type {
	MaterialLibraryItemSummary,
	MaterialLibraryPayload,
	MaterialLibraryTransfer,
} from '@portfolio/project-model/library';
import { SCENE_UNIT_FORMAT_VERSION } from '@portfolio/project-model/units';
import {
	admitUnitProject,
	createUnitProject,
	unitRevision,
} from '../__fixtures__/unit-envelope-fixtures';

const recipe: MaterialLibraryPayload['recipe'] = {
	profile: 'pbr-metallic-roughness/v1',
	color: '#8a6a4a',
	roughness: 0.42,
	metalness: 0.1,
	occlusionStrength: 1,
	normalScale: 1,
	mapping: { kind: 'target', metric: { tileMeters: [1, 1], rotation: 0, offset: [0, 0] } },
	maps: {},
};

function summaryOf(id: string, name: string): MaterialLibraryItemSummary {
	return {
		id,
		name,
		kind: 'material',
		formatVersion: 1,
		contentId: `sha256-content-${id}`,
		createdAt: '2026-11-24T10:20:30.000Z',
		recipeHash: `sha256-${'a'.repeat(64)}`,
		imageCount: 0,
		hasThumbnail: false,
	};
}

function payloadOf(name: string, color: string): MaterialLibraryPayload {
	if (recipe.profile === 'solid-wood/v1' || recipe.profile === 'craft-surface/v1' || recipe.profile === 'optical-solid/v1') throw new Error('expected 2D PBR fixture');
	return { formatVersion: 1, kind: 'material', name, recipe: { ...recipe, color } };
}

const summary = summaryOf('item-1', 'Lobby oak');

/** One 4 × 3 m Room, enough for a floor-surface target to be present. */
function roomLayout(): LayoutDocumentFields {
	const document = createEmptyWallFirstLayoutDocument();
	document.junctions = [
		{ id: 'j-a', point: [0, 0] },
		{ id: 'j-b', point: [4, 0] },
		{ id: 'j-c', point: [4, 3] },
		{ id: 'j-d', point: [0, 3] },
	];
	document.walls = [
		['wall-a', 'j-a', 'j-b'],
		['wall-b', 'j-b', 'j-c'],
		['wall-c', 'j-c', 'j-d'],
		['wall-d', 'j-d', 'j-a'],
	].map(([id, startJunctionId, endJunctionId]) => ({
		id: id!,
		levelId: 'floor',
		startJunctionId: startJunctionId!,
		endJunctionId: endJunctionId!,
		thickness: 0.2,
		height: 3,
		top: { kind: 'level' as const },
		centerline: { kind: 'line' as const },
	}));
	document.rooms = [
		{
			id: 'room-1',
			name: 'Room 1',
			boundary: document.walls.map((wall) => ({
				wallId: wall.id,
				direction: 'forward' as const,
			})),
			virtualEdges: [],
			overhead: 'closed',
		},
	];
	return document;
}

async function services(entities: readonly SceneEntity[] = []): Promise<StageAdapterServices> {
	const project = await createUnitProject({
		id: 'project-library',
		name: 'Library',
		layout: roomLayout(),
		scene: {
			formatVersion: SCENE_UNIT_FORMAT_VERSION,
			textures: [],
			materials: [
				{
					id: 'oak',
					name: 'Lobby oak',
					base: { catalogue: 'wood-oak-veneer' },
					overrides: { roughness: 0.9 },
				},
			],
			entities: [...entities],
			palette: [],
		},
	});
	const admitted = await admitUnitProject(project, unitRevision(project.id));
	if (admitted.kind !== 'admitted') throw new Error('fixture not admitted');
	const snapshot = attachUnitStageSource(admitted.snapshot, project);
	return {
		stage: { snapshot: () => snapshot },
		authoring: { accept: vi.fn(async () => ({ kind: 'installed' })) },
		materialProofs: {
			prepareFinishRegistration: vi.fn(async () => ({ ok: true, hash: 'sha256-transfer' })),
		},
	} as unknown as StageAdapterServices;
}

function fakeClient(overrides: Partial<MaterialLibraryClient> = {}): MaterialLibraryClient {
	return {
		list: vi.fn(async () => []),
		read: vi.fn(),
		save: vi.fn(async (input) => ({ ...summary, name: input.payload.name })),
		remove: vi.fn(async () => undefined),
		thumbnail: vi.fn(async () => new Uint8Array()),
		images: vi.fn(async () => []),
		saveCopy: vi.fn(async (input) => ({ ...summary, name: input.payload.name })),
		putThumbnail: vi.fn(async () => undefined),
		transfer: vi.fn(),
		...overrides,
	} as unknown as MaterialLibraryClient;
}

function deferred<T>(): {
	readonly promise: Promise<T>;
	resolve(value: T): void;
} {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

describe('T2.S8 U7 — private-library session', () => {
	it('saves a project Finish through G without a project write', async () => {
		const stage = await services();
		const client = fakeClient();
		const session = createPrivateLibrarySession({
			services: () => stage,
			onNotice: vi.fn(),
			onInserted: vi.fn(),
			client,
		});
		const outcome = await session.saveFinish({
			finishKey: 'project:oak',
			name: 'Lobby oak',
			tileSource: null,
		});
		expect(outcome.ok).toBe(true);
		expect((stage.authoring.accept as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
		expect(client.save).toHaveBeenCalledWith(
			expect.objectContaining({
				payload: expect.objectContaining({ name: 'Lobby oak', kind: 'material' }),
			}),
			expect.any(AbortSignal),
		);
		expect(session.entries()[0]).toMatchObject({
			key: 'mine:item-1',
			source: 'mine',
			name: 'Lobby oak',
		});
	});

	it('keeps an offline list idle until the creator retries', async () => {
		const list = vi.fn()
			.mockRejectedValueOnce(new MaterialLibraryClientError('network', 'offline'))
			.mockResolvedValueOnce([]);
		const client = fakeClient({ list });
		const session = createPrivateLibrarySession({
			services: () => null,
			onNotice: vi.fn(),
			onInserted: vi.fn(),
			client,
		});
		session.ensureLoaded();
		await Promise.resolve();
		expect(session.status).toBe('offline');
		expect(session.error).toMatch(/offline/);
		expect(session.entries()).toEqual([]);

		session.ensureLoaded();
		expect(list).toHaveBeenCalledTimes(1);
		await session.load(true);
		expect(list).toHaveBeenCalledTimes(2);
		expect(session.status).toBe('ready');
	});

	it('hydrates a cold list with the saved recipe and its facts', async () => {
		const client = fakeClient({
			list: vi.fn(async () => [summary]),
			read: vi.fn(async () => ({
				payload: payloadOf('Lobby oak', '#8a6a4a'),
				contentId: summary.contentId,
				recipeHash: summary.recipeHash,
			})),
		});
		const session = createPrivateLibrarySession({
			services: () => null,
			onNotice: vi.fn(),
			onInserted: vi.fn(),
			client,
		});
		await session.load();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(client.read).toHaveBeenCalledWith(summary, expect.any(AbortSignal));
		expect(session.entries()[0]).toMatchObject({
			name: 'Lobby oak',
			color: '#8a6a4a',
			sheen: 0.42,
			metalness: 0.1,
			libraryItem: { id: 'item-1', imageCount: 0 },
		});
	});

	it('does not let an older hydration overwrite a newer list', async () => {
		const oldSummary = summaryOf('old', 'Old oak');
		const newSummary = summaryOf('new', 'New oak');
		const oldRead = deferred<Awaited<ReturnType<MaterialLibraryClient['read']>>>();
		const list = vi
			.fn<MaterialLibraryClient['list']>()
			.mockResolvedValueOnce([oldSummary])
			.mockResolvedValueOnce([newSummary]);
		const read = vi.fn<MaterialLibraryClient['read']>((item) =>
			item.id === 'old'
				? oldRead.promise
				: Promise.resolve({
						payload: payloadOf('New oak', '#111111'),
						contentId: newSummary.contentId,
						recipeHash: newSummary.recipeHash,
					}),
		);
		const session = createPrivateLibrarySession({
			services: () => null,
			onNotice: vi.fn(),
			onInserted: vi.fn(),
			client: fakeClient({ list, read }),
		});
		await session.load();
		await session.load(true);
		await new Promise((resolve) => setTimeout(resolve, 0));
		oldRead.resolve({
			payload: payloadOf('Old oak', '#222222'),
			contentId: oldSummary.contentId,
			recipeHash: oldSummary.recipeHash,
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(session.entries().map((entry) => entry.name)).toEqual(['New oak']);
		expect(session.entries()[0]?.color).toBe('#111111');
	});

	it('aborts a pending list on disposal and leaves no live state', async () => {
		const listing = deferred<MaterialLibraryItemSummary[]>();
		const seenSignals: AbortSignal[] = [];
		const list = vi.fn<MaterialLibraryClient['list']>((signal) => {
			if (signal !== undefined) seenSignals.push(signal);
			return listing.promise;
		});
		const session = createPrivateLibrarySession({
			services: () => null,
			onNotice: vi.fn(),
			onInserted: vi.fn(),
			client: fakeClient({ list }),
		});
		const pending = session.load();
		session.dispose();
		expect(seenSignals[0]?.aborted).toBe(true);
		listing.resolve([summary]);
		await pending;
		expect(session.status).toBe('idle');
		expect(session.entries()).toEqual([]);
	});

	it('returns the key of the newly registered Finish for Paint', async () => {
		const stage = await services();
		const session = createPrivateLibrarySession({
			services: () => stage,
			onNotice: vi.fn(),
			onInserted: vi.fn(),
			client: fakeClient({
				list: vi.fn(async () => [summary]),
				transfer: vi.fn(async (_item, _destination, operationId) => ({
					itemId: summary.id,
					contentId: summary.contentId,
					finishId: draftFinishId(operationId),
					name: summary.name,
					recipe,
					recipeHash: 'sha256-transfer',
					images: [],
					savedBase: null,
				})),
			}),
		});
		await session.load();

		const outcome = await session.insert('mine:item-1', null);

		expect(outcome).toMatchObject({ ok: true, finishKey: expect.stringMatching(/^project:finish-/) });
	});

	it('registers a surface apply with an exact qualified Layout reference', async () => {
		const stage = await services();
		const client = fakeClient({
			list: vi.fn(async () => [summary]),
			transfer: vi.fn(async (_item, _destination, operationId) => ({
				itemId: summary.id,
				contentId: summary.contentId,
				finishId: draftFinishId(operationId),
				name: summary.name,
				recipe,
				recipeHash: 'sha256-transfer',
				images: [],
				savedBase: null,
			})),
		});
		const session = createPrivateLibrarySession({
			services: () => stage,
			onNotice: vi.fn(),
			onInserted: vi.fn(),
			client,
		});
		await session.load();

		const outcome = await session.applyDraft({
			itemId: summary.id,
			contentId: summary.contentId,
			recipeHash: summary.recipeHash,
			name: summary.name,
			recipe,
			targets: { entityIds: [], surfaces: [{ kind: 'room-floor', roomId: 'room-1' }] },
		});

		expect(outcome.ok).toBe(true);
		const intent = (stage.authoring.accept as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as {
			readonly targets: readonly unknown[];
		};
		expect(intent.targets).toEqual([
			{
				version: 1,
				domain: 'layout',
				revision: { kind: 'exact', contentRevision: expect.anything() },
				subject: { kind: 'room', id: 'room-1' },
				instancePath: [],
				location: { kind: 'layout-location', levelId: 'floor', structureInstancePath: [] },
				componentId: 'floor',
				capabilityId: null,
			},
		]);
	});

	it('ignores an obsolete transfer completion after disposal', async () => {
		const stage = await services();
		const transfer = deferred<MaterialLibraryTransfer>();
		let operationId = '';
		const client = fakeClient({
			list: vi.fn(async () => [summary]),
			transfer: vi.fn((_item, _destination, id) => {
				operationId = id;
				return transfer.promise;
			}),
		});
		const onInserted = vi.fn();
		const session = createPrivateLibrarySession({
			services: () => stage,
			onNotice: vi.fn(),
			onInserted,
			client,
		});
		await session.load();
		await new Promise((resolve) => setTimeout(resolve, 0));
		const pending = session.insert('mine:item-1', null);
		await vi.waitFor(() => expect(client.transfer).toHaveBeenCalled());
		session.dispose();
		transfer.resolve({
			itemId: summary.id,
			contentId: summary.contentId,
			finishId: draftFinishId(operationId),
			name: summary.name,
			recipe,
			recipeHash: 'sha256-transfer',
			images: [],
			savedBase: null,
		});
		const outcome = await pending;
		expect(outcome.ok).toBe(false);
		expect(outcome.message).toMatch(/closed before the insert finished/);
		expect(onInserted).not.toHaveBeenCalled();
	});

	it('supersedes an older Customise read without changing the project revision', async () => {
		const oldSummary = summaryOf('old', 'Old oak');
		const newSummary = summaryOf('new', 'New oak');
		const oldRead = deferred<Awaited<ReturnType<MaterialLibraryClient['read']>>>();
		const newRead = deferred<Awaited<ReturnType<MaterialLibraryClient['read']>>>();
		const ready = vi.fn((_draft: { readonly itemId: string }) => true);
		const session = createPrivateLibrarySession({
			services: () => null,
			onNotice: vi.fn(),
			onInserted: vi.fn(),
			onDraftReady: ready,
			client: fakeClient({
				list: vi.fn(async () => [oldSummary, newSummary]),
				read: vi.fn((item) => (item.id === 'old' ? oldRead.promise : newRead.promise)),
			}),
		});
		await session.load();
		const older = session.customise('mine:old');
		const newer = session.customise('mine:new');
		newRead.resolve({
			payload: payloadOf('New oak', '#111111'),
			contentId: newSummary.contentId,
			recipeHash: newSummary.recipeHash,
		});
		expect(await newer).toMatchObject({ ok: true });
		oldRead.resolve({
			payload: payloadOf('Old oak', '#222222'),
			contentId: oldSummary.contentId,
			recipeHash: oldSummary.recipeHash,
		});
		expect(await older).toEqual({ ok: false, message: 'Cancelled.', superseded: true });
		expect(ready).toHaveBeenCalledTimes(1);
		expect(ready.mock.calls[0]![0]).toMatchObject({ itemId: 'new' });
	});

	it('cancels a Customise read before it can hand a draft to the editor', async () => {
		const read = deferred<Awaited<ReturnType<MaterialLibraryClient['read']>>>();
		const ready = vi.fn(() => true);
		const session = createPrivateLibrarySession({
			services: () => null,
			onNotice: vi.fn(),
			onInserted: vi.fn(),
			onDraftReady: ready,
			client: fakeClient({
				list: vi.fn(async () => [summary]),
				read: vi.fn(() => read.promise),
			}),
		});
		await session.load();
		const pending = session.customise('mine:item-1');
		session.cancelDraftRequest();
		read.resolve({
			payload: payloadOf('Lobby oak', '#8a6a4a'),
			contentId: summary.contentId,
			recipeHash: summary.recipeHash,
		});
		expect(await pending).toEqual({ ok: false, message: 'Cancelled.', superseded: true });
		expect(ready).not.toHaveBeenCalled();
	});

	it('refuses acceptance when the draft changed while the transfer was in flight', async () => {
		const entity: SceneEntity = {
			kind: 'primitive',
			id: 'a',
			name: 'a',
			position: [0, 0, 0],
			rotation: [0, 0, 0],
			primitive: 'box',
			dimensions: { width: 1, height: 1, depth: 1 },
			materialId: 'wood-oak-veneer',
			castShadow: true,
			receiveShadow: true,
		} as SceneEntity;
		const stage = await services([entity]);
		const transfer = deferred<MaterialLibraryTransfer>();
		const client = fakeClient({
			list: vi.fn(async () => [summary]),
			read: vi.fn(async () => ({
				payload: payloadOf('Lobby oak', '#8a6a4a'),
				contentId: summary.contentId,
				recipeHash: summary.recipeHash,
			})),
			transfer: vi.fn(() => transfer.promise),
		});
		const session = createPrivateLibrarySession({
			services: () => stage,
			onNotice: vi.fn(),
			onInserted: vi.fn(),
			onDraftReady: () => true,
			client,
		});
		await session.load();
		expect(await session.customise('mine:item-1')).toMatchObject({ ok: true });
		let stale = false;
		const pending = session.applyDraft({
			itemId: summary.id,
			contentId: summary.contentId,
			recipeHash: summary.recipeHash,
			name: 'Lobby oak',
			recipe,
			targets: { entityIds: ['a'], surfaces: [] },
			stale: () => stale,
		});
		await vi.waitFor(() => expect(client.transfer).toHaveBeenCalled());
		stale = true;
		transfer.resolve({
			itemId: summary.id,
			contentId: summary.contentId,
			finishId: draftFinishId('operation-id'),
			name: 'Lobby oak',
			recipe,
			recipeHash: 'sha256-transfer',
			images: [],
			savedBase: null,
		});
		expect(await pending).toMatchObject({ ok: false });
		expect(stage.authoring.accept).not.toHaveBeenCalled();
	});

	it('generates a Save-as-new thumbnail from the draft picture host', async () => {
		const saveCopy = vi.fn(async (input: { payload: MaterialLibraryPayload }) => ({
			...summaryOf('new-item', input.payload.name),
			hasThumbnail: false,
		}));
		const putThumbnail = vi.fn(async () => undefined);
		const thumbnailBytes = vi.fn(async () => new Blob([new Uint8Array([1, 2, 3])]));
		const session = createPrivateLibrarySession({
			services: () => null,
			onNotice: vi.fn(),
			onInserted: vi.fn(),
			thumbnailBytes,
			client: fakeClient({ saveCopy, putThumbnail }),
		});
		const outcome = await session.saveDraftCopy({
			itemId: summary.id,
			contentId: summary.contentId,
			payload: payloadOf('New oak', '#111111'),
			tileSource: { kind: 'catalogue', id: 'wood-oak-veneer' },
		});
		expect(outcome).toMatchObject({ ok: true });
		expect(thumbnailBytes).toHaveBeenCalledWith({ kind: 'catalogue', id: 'wood-oak-veneer' });
		await vi.waitFor(() => expect(putThumbnail).toHaveBeenCalledTimes(1));
	});

});
