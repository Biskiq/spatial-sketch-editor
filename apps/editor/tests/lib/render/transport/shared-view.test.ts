/** G4 Stage 6b WS8 · a traced view does not depend on who traced which part of it. */
import { expect, it } from 'vitest';
import { createDiffuseHost } from '$lib/render/diffuse/host';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createTraceHost, type TraceOutcome } from '$lib/render/transport/host';
import { createTileHelpers, type TileHelpers } from '$lib/render/transport/tile-helpers';
import {
	buildCabinetWorld,
	cabinetCamera,
	loadStage3cWitness,
	STAGE3C_EPOCH,
	traceViewOf,
	witnessPublication,
} from '../g4/stage-3c-fixtures';
import { lateWorker } from '../g4/late-worker';

it('a view with caustic light is the same whoever helps', async () => {
	const witness = await loadStage3cWitness();
	const cabinet = await buildCabinetWorld(witness);
	const diffuse = createDiffuseHost(cabinet.scene);
	const sources: DiffuseSources = {
		sky: null,
		lights: [{ kind: 'point', key: 'p', position: [1.2, 2.2, 1], intensity: [10, 10, 10] }],
		key: 'point',
	};
	const solved = await diffuse.run(1, STAGE3C_EPOCH, {
		options: { patch: 0.5, rays: 32, maxRays: 32, tolerance: 1e-6, maxSweeps: 1000, solver: 'cg' },
		reflectance: cabinet.shading.map(([id, { rho }]) => [id, { rho: [...rho], labels: [] }]),
		sources,
		receivers: [],
		gatherRays: 0,
	});
	expect(solved.status).toBe('published');
	const [width, height] = [96, 72];
	const { trace: caustic } = witnessPublication(witness, { view: { key: 'shared', width, height } });
	const run = async (helpers?: TileHelpers) => {
		const host = createTraceHost(cabinet.scene, (epoch, key) => diffuse.closure(epoch, key), {
			...(helpers ? { helpers } : {}),
		});
		const seen: TraceOutcome[] = [];
		const view = traceViewOf(cabinetCamera('primary'), 'shared', width, height);
		const job = { view, sources, shading: cabinet.shading, passes: [1, 12], caustic };
		seen.push(await host.run(2, STAGE3C_EPOCH, job, (pass) => seen.push(pass)));
		return seen.map((outcome) => {
			if (outcome.status !== 'pass') throw new Error(outcome.reason);
			// Where bounces aim is kept by whoever traced them, so the bytes held here differ.
			return { ...outcome.pass, milliseconds: 0, bytes: 0 };
		});
	};
	const alone = await run();
	expect(alone).toHaveLength(2);
	expect(alone[1]!.closure).toBe('d1');
	expect(alone[1]!.g4!.ownedPixels).toBeGreaterThan(0);

	const asked = new Map<string, number>();
	const capacity = createOpticalCapacity();
	const pool = createTileHelpers({
		capacity,
		spawn: () =>
			lateWorker(
				({ kind }) => asked.set(kind, (asked.get(kind) ?? 0) + 1),
				() => asked.size % 3,
			),
	});
	// The first time they are ready late; the second time they still have most of the world.
	for (let round = 0; round < 2; round++) expect(await run(pool)).toEqual(alone);
	for (const kind of ['ownership-block', 'patch-block', 'path-block', 'block'])
		expect(asked.get(kind), kind).toBeGreaterThan(0);
	pool.release();
	expect(capacity.stats().used.cpu).toBe(0);
}, 120_000);
