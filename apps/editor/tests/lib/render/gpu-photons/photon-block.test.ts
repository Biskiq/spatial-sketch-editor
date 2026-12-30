/** G4 WS9 · blocks made from what the GPU writes down of its paths. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { ForwardBlock, ForwardBlockTracer } from '$lib/render/g4/forward-blocks';
import { traceForwardRoot } from '$lib/render/g4/forward-transport';
import { recordedPilotSteps } from '$lib/render/g4/photon-block';
import {
	DEPOSIT,
	DEPOSIT_WORDS,
	NO_CASTER,
	ROOT,
	ROOT_STATE,
	ROOT_WORDS,
	type PhotonRecords,
} from '$lib/render/g4/photon-records';
import { discoverPlanarWords } from '$lib/render/g4/planar-words';
import { launchDimension } from '$lib/render/g4/random-coordinates';
import {
	allocateCausticProductionPlan,
	openForwardTracer,
} from '$lib/render/g4/ws6-caustic-continuation';
import { ws6RootScore, type PilotRoot } from '$lib/render/g4/ws6-pilots';
import { askPaths, noteGridOf, sourceRefusal } from '$lib/render/gpu-photons/photon-pack';
import { packScene } from '$lib/render/gpu-view/scene-pack';
import { drainSteps } from '$lib/render/optics/cooperative';
import { hashed } from '$lib/render/transport/random';
import { mirrorScene } from '../g4/stage-6a-fixtures';

type Opened = { tracer: ForwardBlockTracer; sourceId: string; records: () => PhotonRecords };
let opened: Opened;
const range = () => ({ sourceId: opened.sourceId, replicateId: 'r0', firstOrdinal: 0, count: 1024 });

beforeAll(async () => {
	const fixture = await mirrorScene({ dielectric: true });
	const { scene } = fixture.world;
	expect((await fixture.host.run(1, fixture.epoch(), fixture.d1Job())).status).toBe('published');
	const epoch = fixture.epoch();
	const job = fixture.causticJob({
		rootsPerReplicate: 4096,
		cellSizeM: 0.5,
		maxLeaves: 4096,
		pathBudgets: true,
	});
	const planned = await allocateCausticProductionPlan({
		scene,
		d1: fixture.host,
		epoch,
		job,
		stopped: () => false,
		id: 2,
	});
	if (!planned.ok) throw new Error(JSON.stringify(planned));
	const tracer = await openForwardTracer(scene, {
		epoch,
		job,
		plan: planned.plan,
		continuationId: 'photons',
		physicalKey: 'physical',
		realizationKey: 'realization',
		epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
		captureKey: 'capture',
	});
	const packed = packScene(scene);
	const { sourceId } = planned.plan.sources[0]!;
	/** The CPU's own paths, in the words of the GPU. */
	const records = (): PhotonRecords => {
		const { replicateId, count } = range();
		const roots = new Uint32Array(count * ROOT_WORDS);
		const sums = new Float32Array(roots.buffer);
		const rows: Uint32Array[] = [];
		const binding = tracer.bindingOf(range());
		for (let i = 0; i < count; i++) {
			const root = traceForwardRoot(tracer.transportOf(sourceId), replicateId, i, binding);
			const { exclusiveBreakdown: power, stats } = root;
			const at = i * ROOT_WORDS;
			sums.set(
				[
					power.launchPower,
					power.diffuseTerminatedPower,
					power.absorbedPower,
					power.escapedPower,
					power.interceptedPower,
					power.omittedMassBound,
					power.rouletteResidual,
				],
				at,
			);
			roots[at + ROOT.state] =
				ROOT_STATE.settled | (root.closedRoot!.isAllMiss ? ROOT_STATE.missed : 0);
			const caster = root.firstCasterOccurrencePath;
			roots[at + ROOT.caster] = caster === undefined ? NO_CASTER : packed.paths.indexOf(caster);
			roots[at + ROOT.queries] = stats.queries;
			roots[at + ROOT.counts] =
				stats.coincident | (stats.rouletteKills << 8) | (stats.deposits << 16);
			for (const { address, payload, incomingDirection } of root.closedRoot!.deposits) {
				if (payload.kind !== 'spectral-bundle') throw new Error('Not a bundle.');
				const row = new Uint32Array(DEPOSIT_WORDS);
				const floats = new Float32Array(row.buffer);
				floats.set(address.position, DEPOSIT.position);
				row[DEPOSIT.root] = i;
				floats.set(incomingDirection, DEPOSIT.incoming);
				const entry = packed.entries.findIndex(({ path }) => path === address.occurrencePath);
				row[DEPOSIT.entry] = entry | (address.side === 'front' ? 0x80000000 : 0);
				floats.set(address.shadingNormal, DEPOSIT.normal);
				row[DEPOSIT.node] = payload.firstNode | (payload.weights.length << 16);
				floats.set(payload.weights, DEPOSIT.weights);
				rows.push(row);
			}
		}
		const deposits = new Uint32Array(rows.length * DEPOSIT_WORDS);
		for (const [i, row] of rows.entries()) deposits.set(row, i * DEPOSIT_WORDS);
		const { entries, paths, sourceTriangles } = packed;
		return { roots, deposits, entries, paths, sourceTriangles, labels: [] };
	};
	opened = { tracer, sourceId, records };
}, 60_000);

const light = (block: ForwardBlock) => {
	if (!block.prepared.ok) throw new Error(block.prepared.message);
	const { names, place, sums } = block.prepared.value.leaves;
	return { leaves: [...place].map((i) => names[i]!), sums: [...sums] };
};

describe('a worker that only traces', () => {
	it('leaves the same light to exact integration as the solve that it traces for', () => {
		const { source, scene, ownedPlanarWords = [] } = opened.tracer.transportOf(opened.sourceId);
		// Its blocks would carry another plan otherwise, and the solve would trace them all again.
		const words = discoverPlanarWords(scene, [source]).bySource.get(opened.sourceId) ?? [];
		expect(words.length).toBeGreaterThan(0);
		expect(ownedPlanarWords).toEqual(
			words.map(({ sheet, solid }) => ({
				sheetPath: sheet?.path ?? null,
				solidPath: solid.occurrencePath,
			})),
		);
	});
});

describe('blocks of recorded paths', () => {
	it('hold the light, the ledger and the casters of the paths themselves', () => {
		const { tracer, records } = opened;
		const own = drainSteps(tracer.steps(range()));
		const made = drainSteps(tracer.recordedSteps(range(), records()));
		const [a, b] = [light(own), light(made)];
		expect(a.leaves.length).toBeGreaterThan(5);
		expect(b.leaves).toEqual(a.leaves);
		for (const [i, sum] of a.sums.entries())
			expect(Math.abs(b.sums[i]! - sum)).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(sum)));
		expect(made.casters.paths).toEqual(own.casters.paths);
		expect([...made.casters.path]).toEqual([...own.casters.path]);
		expect([...made.casters.root]).toEqual([...own.casters.root]);
		expect(made.stats.deposits).toBe(own.stats.deposits);
		const launched = own.stats.exclusiveBreakdown.launchPower;
		expect(made.stats.exclusiveBreakdown.launchPower / launched).toBeCloseTo(1, 6);
		expect(made.planId).toBe(own.planId);
		const again = drainSteps(tracer.recordedSteps(range(), records()));
		expect(again.prepared).toEqual(made.prepared);
	});

	it('are an earlier block as it was where no root is stale, and add up to it where one is', () => {
		const { tracer, records } = opened;
		const block = drainSteps(tracer.recordedSteps(range(), records()));
		const nothing = { ...records(), roots: new Uint32Array(0), deposits: new Uint32Array(0) };
		const stale = new Uint8Array(1024);
		const whole = drainSteps(tracer.recordedSteps(range(), nothing, { block, stale }));
		expect(whole).toEqual(block);
		stale[7] = 1;
		expect(drainSteps(tracer.recordedSteps(range(), records(), { block, stale }))).toEqual(whole);
	});

	it('are the CPU’s own where nothing was settled', () => {
		const { tracer, records } = opened;
		const lost = { ...records(), roots: new Uint32Array(1024 * ROOT_WORDS) };
		const { roots, ...made } = drainSteps(tracer.recordedSteps(range(), lost));
		expect(made).toEqual(drainSteps(tracer.steps(range())));
		// The CPU leaves no notes, so whatever changes, these are traced again.
		for (let i = 0; i < 1024; i++)
			expect([...roots!.words.subarray(i * ROOT_WORDS + ROOT.note, i * ROOT_WORDS + ROOT.note + 2)]).toEqual([2 ** 32 - 1, 2 ** 32 - 1]);
	});
});

describe('pilots of recorded paths', () => {
	const pilots = (records: PhotonRecords) => {
		const { tracer, sourceId } = opened;
		const roots: PilotRoot[] = [];
		const input = { ctx: tracer.transportOf(sourceId), binding: tracer.bindingOf(range()) };
		drainSteps(
			recordedPilotSteps({
				...input,
				range: range(),
				records,
				onRoot: (root, index) => {
					expect(index).toBe(roots.length);
					roots.push(root);
				},
			}),
		);
		return roots;
	};
	const own = () => {
		const { tracer, sourceId } = opened;
		const binding = tracer.bindingOf(range());
		return Array.from({ length: 1024 }, (_, i) =>
			traceForwardRoot(tracer.transportOf(sourceId), 'r0', i, binding),
		);
	};

	it('see the casters, the cells and the light of the paths themselves', () => {
		const made = pilots(opened.records());
		const paths = own();
		expect(made.length).toBe(paths.length);
		expect(made.filter((root) => ws6RootScore(root) > 0).length).toBeGreaterThan(5);
		for (const [i, path] of paths.entries()) {
			const root = made[i]!;
			expect(root.firstCasterOccurrencePath).toBe(path.firstCasterOccurrencePath);
			expect(root.closedRoot!.deposits.map((d) => d.leafId)).toEqual(
				path.closedRoot!.deposits.map((d) => d.leafId),
			);
			expect(root.stats.queries).toBe(path.stats.queries);
			const score = ws6RootScore(path);
			expect(Math.abs(ws6RootScore(root) - score)).toBeLessThanOrEqual(1e-6 * Math.max(1, score));
		}
	});

	it('are the CPU’s own where nothing was settled', () => {
		const lost = { ...opened.records(), roots: new Uint32Array(1024 * ROOT_WORDS) };
		expect(pilots(lost)).toEqual(own());
	});
});

describe('what the GPU is asked', () => {
	it('draws the numbers of the CPU', () => {
		const { tracer, sourceId } = opened;
		const ctx = tracer.transportOf(sourceId);
		expect(sourceRefusal(ctx)).toBeNull();
		const { asked, places } = askPaths(ctx, range(), 7);
		expect(places.length).toBeGreaterThan(0);
		const binding = tracer.bindingOf(range());
		for (const at of [0, places.length - 1]) {
			const [a, b, , row] = asked.subarray(4 * at, 4 * at + 4) as unknown as number[];
			expect(row).toBe(7);
			const word = hashed(a! ^ hashed(b! ^ hashed(launchDimension('wavelength') + 0x2545f491)));
			const root = traceForwardRoot(ctx, 'r0', places[at]!, binding);
			const deposit = root.closedRoot!.deposits[0];
			if (deposit?.payload.kind === 'spectral-bundle')
				expect(deposit.payload.firstNode).toBe(Math.floor(((word >>> 0) / 2 ** 32) * 800) % 100);
		}
	});

	it('leaves to the CPU what the kernels do not know', () => {
		const ctx = opened.tracer.transportOf(opened.sourceId);
		const { pathBudget: _, ...plain } = ctx;
		expect(sourceRefusal(plain)).toBe('no-path-budget');
		// Fog and clouds they know: see `gpu-photons/wgsl/air.ts`.
		expect(sourceRefusal({ ...ctx, fog: [{}] as never })).toBeNull();
	});

	it('cuts any World into at most 64 cells for path notes', () => {
		for (const max of [
			[4, 3, 4],
			[60, 3, 9],
			[1, 1, 0],
		] as const) {
			const { cells, scale } = noteGridOf([0, 0, 0], max);
			expect(cells[0] * cells[1] * cells[2]).toBe(64);
			expect(scale.every(Number.isFinite)).toBe(true);
		}
	});
});
