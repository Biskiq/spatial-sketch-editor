import { describe, expect, it } from 'vitest';
import type {
	BoundedWorkerResponse,
	InstallSnapshot,
	ProductResponse,
	RequestProduct,
} from '$lib/render/optics/bounded-protocol';
import { decodePayload, encodePackedPayload, encodeReferencePayload } from '$lib/render/optics/payload';
import { createSceneHost } from '$lib/render/optics/scene-host';
import {
	type CausticWorkerStatus,
	SCENE_MANIFEST_VERSION,
	SCENE_PAGE_RANGE,
	SCENE_RECIPES,
} from '$lib/render/optics/scene-recipes';
import type { Epoch, MeshBytes, Update } from '$lib/render/optics/types';
import { MAX_OPTICAL_UPLOAD_MESHES } from '$lib/render/optics/upload-batches';
import { yieldCooperative } from '$lib/render/optics/yield';

const REALM = 1;
const DEVICE = 1;

function mesh(key: string): MeshBytes {
	return {
		key,
		position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
		index: new Uint32Array([0, 1, 2]),
		ranges: [{ start: 0, count: 3, materialIndex: 0, groupIndex: -1 }],
		attributes: {},
	};
}

function epochOf(acceptance: number): Epoch {
	return { project: 'world:host-test', source: acceptance, assets: 0, acceptance };
}

function update(epoch: Epoch, keys: string[]): Update {
	return {
		epoch,
		meshes: [],
		materials: [],
		changed: keys.map((key, index) => ({
			path: `p/${key}`,
			identity: null,
			mesh: key,
			world: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, index * 2, 0, 0, 1],
			materials: [null],
		})),
		moved: [],
		removed: [],
		unqualified: [],
	};
}

function install(requestId: number, epoch: Epoch, meshes: MeshBytes[], version = SCENE_MANIFEST_VERSION): InstallSnapshot {
	const encoded = encodeReferencePayload({ update: update(epoch, meshes.map((m) => m.key)), meshes });
	return {
		family: 'install-snapshot',
		requestId,
		realm: REALM,
		deviceGeneration: DEVICE,
		epoch,
		acceptedRevision: `rev-${epoch.acceptance}`,
		dependencySignature: 'v1-scene',
		snapshotId: `snap-${epoch.acceptance}`,
		manifest: {
			version,
			hash: JSON.stringify(epoch),
			geometryHash: '',
			coverageHash: '',
			textureHash: '',
			byteLength: encoded.buffers.reduce((sum, bytes) => sum + bytes.byteLength, 0),
		},
		changed: encoded.buffers.map((bytes, index) => ({ name: `c${index}`, bytes, byteLength: bytes.byteLength })),
		content: encoded.schema,
		released: [],
	};
}

function product(id: number, epoch: Epoch, recipe: string, value: unknown): RequestProduct {
	const encoded = encodePackedPayload(value, 8 << 20);
	return {
		family: 'request-product',
		realm: REALM,
		snapshotId: `snap-${epoch.acceptance}`,
		token: {
			id,
			project: epoch.project,
			epoch,
			acceptedRevision: `rev-${epoch.acceptance}`,
			dependencySignature: 'v1-scene',
			producer: recipe,
			producerVersion: '1',
			purpose: 'accepted',
			deviceGeneration: DEVICE,
		},
		recipe: {
			name: recipe,
			version: '1',
			sourceMask: [],
			pathMask: [],
			pageRange: SCENE_PAGE_RANGE,
			resolution: 1,
			seedRange: [0, 0],
		},
		input: encoded.schema,
		inputBuffers: encoded.buffers,
	};
}

function harness(observers: Parameters<typeof createSceneHost>[0] = {}) {
	const created = createSceneHost(observers);
	const host = created.host();
	const responses: BoundedWorkerResponse[] = [];
	const send = (response: BoundedWorkerResponse) => {
		responses.push(response);
	};
	return {
		host,
		scene: created.scene,
		responses,
		receive: (message: unknown) => host.receive(message, send),
		acks: () => responses.filter((r) => r.family === 'install-snapshot-ack'),
	};
}

describe('production scene host over the bounded families', () => {
	it('stages a structured snapshot in bounded batches and acknowledges the install result', async () => {
		const batches: number[] = [];
		const state = harness({ onStageBatch: (meshes) => batches.push(meshes) });
		const meshes = Array.from({ length: MAX_OPTICAL_UPLOAD_MESHES * 2 + 1 }, (_, i) => mesh(`m${i}`));
		await state.receive(install(1, epochOf(1), meshes));
		const ack = state.acks().at(-1)!;
		expect(ack).toMatchObject({ ok: true, snapshotId: 'snap-1' });
		expect((ack as { detail?: { status: string } }).detail?.status).toBe('installed');
		expect(batches.length).toBe(3);
		expect(Math.max(...batches)).toBeLessThanOrEqual(MAX_OPTICAL_UPLOAD_MESHES);
		expect(state.scene.current(epochOf(1))).toBe(true);
	});

	it('refuses another manifest version without replacing the installed scene', async () => {
		const state = harness();
		await state.receive(install(1, epochOf(1), [mesh('a')]));
		await state.receive(install(2, epochOf(2), [mesh('b')], 'v1-scene/1'));
		expect(state.acks().at(-1)).toMatchObject({ ok: false, reason: 'unsupported-manifest-version' });
		expect(state.scene.current(epochOf(1))).toBe(true);
	});

	it('abandons an install between staged batches and keeps the previous scene', async () => {
		const state = harness();
		await state.receive(install(1, epochOf(1), [mesh('a')]));
		const meshes = Array.from({ length: MAX_OPTICAL_UPLOAD_MESHES * 3 }, (_, i) => mesh(`n${i}`));
		const pending = state.receive(install(2, epochOf(2), meshes));
		await state.receive({ family: 'cancel', realm: REALM, installRequestId: 2 });
		await pending;
		expect(state.acks().at(-1)).toMatchObject({ requestId: 2, ok: false, reason: 'cancelled' });
		expect(state.scene.current(epochOf(1))).toBe(true);
		// A job cancellation for an unrelated token never abandons a later install.
		const next = state.receive(install(3, epochOf(3), [mesh('c')]));
		await state.receive({ family: 'cancel', realm: REALM, tokenId: 99 });
		await next;
		expect(state.acks().at(-1)).toMatchObject({ requestId: 3, ok: true });
	});

	it('answers a query product with one decodable final payload', async () => {
		const state = harness();
		await state.receive(install(1, epochOf(1), [mesh('a')]));
		await state.receive(
			product(7, epochOf(1), SCENE_RECIPES.query.name, {
				epoch: epochOf(1),
				queries: [{ kind: 'nearest', ray: { origin: [0.2, 0.2, 5], direction: [0, 0, -1], mip: 0 } }],
			}),
		);
		const pages = state.responses.filter((r): r is ProductResponse => r.family === 'product');
		const final = pages.at(-1)!.page!;
		expect(final.final).toBe(true);
		const decoded = decodePayload<{ results: { status: string }[] }>(
			final.payload!,
			pages.map((r) => r.page!.bytes),
		);
		expect(decoded.results).toHaveLength(1);
	});

	it('answers the caustic status recipe with an idle worker status', async () => {
		const created = createSceneHost();
		const host = created.host();
		const responses: BoundedWorkerResponse[] = [];
		await host.receive(install(1, epochOf(1), [mesh('a')]), (r) => responses.push(r));
		await host.receive(
			product(9, epochOf(1), SCENE_RECIPES.causticStatus.name, { epoch: epochOf(1) }),
			(r) => responses.push(r),
		);
		const pages = responses.filter((r): r is ProductResponse => r.family === 'product');
		const final = pages.at(-1)!.page!;
		expect(final.final).toBe(true);
		const { status } = decodePayload<{ status: CausticWorkerStatus }>(
			final.payload!,
			pages.map((r) => r.page!.bytes),
		);
		expect(status.active).toBeNull();
		expect(status.jobScratch).toEqual({ gpu: 0, cpu: 0 });
		expect(status.lastExit).toBeNull();
		expect(status.recentExits).toEqual([]);
		expect(status.exits).toBe(0);
		expect(status.sampledAtMs).toBeGreaterThan(performance.timeOrigin);
		expect(created.causticStatus()).toMatchObject({ active: null, exits: 0 });
	});

	it('fails a live product whose payload cannot be emitted, freeing its slot', async () => {
		const state = harness();
		await state.receive(install(1, epochOf(1), [mesh('a')]));
		const request = product(9, epochOf(1), SCENE_RECIPES.query.name, {
			epoch: epochOf(1),
			queries: [{ kind: 'nearest', ray: { origin: [0.2, 0.2, 5], direction: [0, 0, -1], mip: 0 } }],
		});
		// A page range the payload's first page lies outside: emitPayload returns false.
		const [, last] = request.recipe.pageRange;
		await state.receive({ ...request, recipe: { ...request.recipe, pageRange: [last, last] } });
		const replies = state.responses.filter((r): r is ProductResponse => r.family === 'product');
		expect(replies.at(-1)?.error).toBeDefined();
		expect(state.host.stats()).toMatchObject({ activeRequests: 0 });
	});

	it('answers Cancel only after the cancelled product settles', async () => {
		const events: string[] = [];
		const state = harness({
			onJobStart: (id) => events.push(`start:${id}`),
			onJobSettled: (id, _recipe, cancelled) => events.push(`settled:${id}:${cancelled}`),
		});
		await state.receive(install(1, epochOf(1), [mesh('a')]));
		const queries = Array.from({ length: 4096 }, () => ({
			kind: 'nearest',
			ray: { origin: [0.2, 0.2, 5], direction: [0, 0, -1], mip: 0 },
		}));
		const running = state.receive(product(8, epochOf(1), SCENE_RECIPES.query.name, { epoch: epochOf(1), queries }));
		// Interleave on the same MessageChannel turn as cooperative batches (mirrors worker postMessage).
		await yieldCooperative();
		await state.receive({ family: 'cancel', realm: REALM, tokenId: 8 });
		const cancelledReply = () =>
			state.responses.some((r) => r.family === 'product' && r.tokenId === 8 && r.cancelled === true);
		expect(events).toContain('start:8');
		expect(cancelledReply()).toBe(events.includes('settled:8:true'));
		await running;
		expect(events).toContain('settled:8:true');
		expect(cancelledReply()).toBe(true);
		const order = state.responses.findIndex((r) => r.family === 'product' && r.cancelled === true);
		expect(order).toBe(state.responses.length - 1);
		expect(state.host.stats()).toMatchObject({ activeRequests: 0, liveLeases: 0, cancelled: 1 });
	});
});
