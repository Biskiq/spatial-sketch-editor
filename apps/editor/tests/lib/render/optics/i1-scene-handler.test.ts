import { describe, expect, it } from 'vitest';
import type { Request, Response } from '$lib/render/optics/protocol';
import { createSceneWorkerHandler } from '$lib/render/optics/scene-handler';
import type { MeshBytes, Update } from '$lib/render/optics/types';

function mesh(key: string): MeshBytes {
	return {
		key,
		position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
		index: new Uint32Array([0, 1, 2]),
		ranges: [{ start: 0, count: 3, materialIndex: 0, groupIndex: -1 }],
		attributes: {},
	};
}

function update(acceptance: number): Update {
	return {
		epoch: { project: 'world:worker-test', source: acceptance, assets: 0, acceptance },
		meshes: [],
		materials: [],
		changed: [],
		moved: [],
		removed: [],
		unqualified: [],
	};
}

describe('production scene worker staging contract', () => {
	it('keeps staged meshes on unrelated job cancellation and discards them on matching upload cancellation', () => {
		const responses: Response[] = [];
		const handle = createSceneWorkerHandler((response) => responses.push(response));
		const first = mesh('mesh-a');
		const second = mesh('mesh-b');
		const third = mesh('mesh-c');

		handle({
			kind: 'upload-meshes',
			id: 1,
			uploadId: 10,
			epoch: update(1).epoch,
			meshes: [first],
		} as Request);
		expect(responses.at(-1)).toMatchObject({ kind: 'upload-meshes', id: 1, uploadId: 10, ok: true });

		// A job cancellation without an uploadId must not clear an in-progress upload.
		handle({ kind: 'cancel', id: 99 });
		handle({
			kind: 'upload-meshes',
			id: 2,
			uploadId: 10,
			epoch: update(1).epoch,
			meshes: [second],
		} as Request);
		expect(responses.at(-1)).toMatchObject({ kind: 'upload-meshes', id: 2, uploadId: 10, ok: true });

		handle({
			kind: 'install',
			id: 3,
			update: update(1),
			stagedMeshKeys: [first.key, second.key],
		});
		const installed = responses.at(-1);
		expect(installed).toMatchObject({ kind: 'install', id: 3 });
		if (installed?.kind !== 'install' || installed.result.status !== 'installed') {
			throw new Error('expected installed snapshot');
		}
		expect(installed.result.work.meshInstalls).toBe(2);

		handle({
			kind: 'upload-meshes',
			id: 4,
			uploadId: 11,
			epoch: update(2).epoch,
			meshes: [third],
		} as Request);
		expect(responses.at(-1)).toMatchObject({ kind: 'upload-meshes', id: 4, uploadId: 11, ok: true });
		// The matching upload cancellation discards the staged mesh before install.
		handle({ kind: 'cancel', id: 5, uploadId: 11 });
		handle({
			kind: 'install',
			id: 6,
			update: update(2),
			stagedMeshKeys: [third.key],
		});
		expect(responses.at(-1)).toMatchObject({
			kind: 'install',
			id: 6,
			result: { status: 'refused', reason: 'missing-staged-mesh' },
		});
	});

	it('sends cancel-ack immediately only when no job is active', () => {
		const responses: Response[] = [];
		const handle = createSceneWorkerHandler((response) => responses.push(response));
		handle({ kind: 'cancel', id: 99 });
		expect(responses).toEqual([{ kind: 'cancel-ack', id: 99 }]);
	});

	it('delays cancel-ack until the cancelled async job settles', async () => {
		const order: string[] = [];
		const responses: Response[] = [];
		const handle = createSceneWorkerHandler(
			(response) => {
				responses.push(response);
				if (response.kind === 'cancel-ack') order.push(`ack:${response.id}`);
			},
			{
				onJobStart: (id) => order.push(`start:${id}`),
				onCancel: (id, active) => order.push(`cancel:${id}:${active}`),
				onJobSettled: (id, _kind, cancelled) => order.push(`settled:${id}:${cancelled}`),
			},
		);
		handle({
			kind: 'solid-table',
			id: 7,
			epoch: update(1).epoch,
			mesh: 'mesh-a',
			medium: {},
			materialIndices: [],
		} as unknown as Request);
		expect(order).toEqual(['start:7']);
		handle({ kind: 'cancel', id: 7 });
		// The running job has not settled yet: no acknowledgement is sent.
		expect(order).toEqual(['start:7', 'cancel:7:true']);
		expect(responses.some((response) => response.kind === 'cancel-ack')).toBe(false);
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(order).toEqual(['start:7', 'cancel:7:true', 'settled:7:true', 'ack:7']);
		expect(responses.some((response) => response.kind === 'cancel-ack' && response.id === 7)).toBe(true);
		// Cancelling the already-settled id acknowledges immediately.
		handle({ kind: 'cancel', id: 7 });
		expect(responses.at(-1)).toEqual({ kind: 'cancel-ack', id: 7 });
	});
});
