/** G4 WS10 · which paths outlive an edit. The GPU parity run compares the light that they bring. */
import { describe, expect, it } from 'vitest';
import type { ForwardBlock } from '$lib/render/g4/forward-blocks';
import type { ForwardTransportContext } from '$lib/render/g4/forward-transport';
import { ROOT, ROOT_WORDS } from '$lib/render/g4/photon-records';
import { createKeptPaths, noteOfBox } from '$lib/render/gpu-photons/kept-paths';
import { noteGridOf } from '$lib/render/gpu-photons/photon-pack';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import type { OpticalScene } from '$lib/render/optics/scene';

const COUNT = 4;
const grid = noteGridOf([0, 0, 0], [4, 4, 4]);
type Box = readonly [number, number, number];

/** A World of unit boxes, by name. */
function sceneOf(boxes: Record<string, Box>, mesh = 'box'): OpticalScene {
	const occurrences = new Map(
		Object.entries(boxes).map(([path, at]) => [
			path,
			{
				record: { mesh, world: [...at] },
				materials: [null],
				bounds: { min: { toArray: () => at }, max: { toArray: () => at.map((v) => v + 0.5) } },
			},
		]),
	);
	return { occurrences } as unknown as OpticalScene;
}

const LEAVES = ['floor', 'wall', 'v1-cell-a', 'v1-cell-b:r0'];
function contextOf(leaves = LEAVES, over: object = {}): ForwardTransportContext {
	return {
		source: {
			sourceId: 'lamp',
			kind: 'point',
			light: { position: [1, 1, 1], intensity: [1, 1, 1] },
		},
		aperture: { center: [2, 2, 2], radius: 4, launchDistance: 8 },
		plan: { getSpec: () => ({ units: { kind: 'relative' } }) },
		launchGuide: { boxes: [] },
		pathBudget: { stream: 's', cycle: 4, general: 4, aimed: [] },
		shading: new Map(),
		domain: { listLeafIds: () => leaves, listDomainKeys: () => ['all'] },
		limits: { maxBounces: 8 },
		...over,
	} as unknown as ForwardTransportContext;
}

const range = { sourceId: 'lamp', replicateId: 'r0', firstOrdinal: 0, count: COUNT };
/** A block whose roots came near these points and left light in these cells. */
function blockOf(near: readonly Box[], cells: readonly string[] = LEAVES): ForwardBlock {
	const words = new Uint32Array(COUNT * ROOT_WORDS);
	for (const [i, at] of near.entries()) words.set(noteOfBox(grid, at, at), i * ROOT_WORDS + ROOT.note);
	const one = () => new Float64Array(COUNT);
	const light = (names: readonly string[], place: readonly number[]) => ({
		names,
		place: Uint32Array.from(place),
		sums: one(),
		ends: Uint32Array.of(1, 2, 3, 4),
	});
	return {
		range,
		prepared: { ok: true, value: { leaves: light(cells, [0, 1, 2, 3]), domains: light(['all'], [0, 0, 0, 0]) } },
		deposits: { names: [], place: new Uint32Array(0), light: new Float64Array(0) },
		casters: { paths: [], path: new Uint16Array(0), root: new Uint16Array(0), score: new Float64Array(0) },
		roots: { words, paths: [], labels: [], depositEnds: new Uint32Array(COUNT), sensorPower: one(), score: one() },
	} as unknown as ForwardBlock;
}

const CORNERS: readonly Box[] = [[0.2, 0.2, 0.2], [3.8, 0.2, 0.2], [0.2, 3.8, 0.2], [3.8, 3.8, 3.8]];
const before = { a: [0.1, 0.1, 0.1], b: [3.3, 3.3, 3.3] } as const;
const kept = (boxes: Record<string, Box> = before, block = blockOf(CORNERS), leaves?: string[]) => {
	const paths = createKeptPaths();
	paths.open({ scene: sceneOf(boxes), contexts: [contextOf(leaves)], grid }).keep(range, block);
	return (now: Record<string, Box>, context = contextOf(), mesh?: string) =>
		paths.open({ scene: sceneOf(now, mesh), contexts: [context], grid }).find(range)?.stale.join('');
};

describe('kept paths', () => {
	it('are stale where an object was, where it is now, and nowhere else', () => {
		const find = kept();
		expect(find(before)).toBe('0000');
		expect(find({ ...before, a: [3.3, 0.1, 0.1] })).toBe('1100');
		expect(find({ ...before, c: [0.1, 3.3, 0.1] })).toBe('0010');
		expect(find({ a: before.a })).toBe('0001');
		expect(find(before, undefined, 'another shape')).toBe('1001');
	});

	it('are stale where a cell that has their light is gone or may be another', () => {
		const find = kept();
		expect(find(before, contextOf(['floor', 'v1-cell-a', 'v1-cell-b:r0']))).toBe('0100');
		expect(find(before, contextOf([...LEAVES, 'v1-cell-b.1:r0', 'v1-cell-a.1']))).toBe('0010');
		expect(kept(before, blockOf(CORNERS, ['floor', 'wall', 'v1-cell-a', 'v1-cell-b.1:r0']))(before, contextOf([...LEAVES, 'v1-cell-b.1:r0']))).toBe('0001');
	});

	it('are of no use to other lights, aims or limits', () => {
		const find = kept();
		for (const over of [
			{ limits: { maxBounces: 9 } },
			{ pathBudget: { stream: 't', cycle: 4, general: 4, aimed: [] } },
			{ gatheredSheets: ['a'] },
			{ source: { sourceId: 'lamp', kind: 'point', light: { position: [1, 1, 2], intensity: [1, 1, 1] } } },
		])
			expect(find(before, contextOf(LEAVES, over))).toBeUndefined();
	});

	it('are charged, give way, and are not kept where there is no room', () => {
		const roomy = createOpticalCapacity();
		const paths = createKeptPaths(roomy);
		const open = () => paths.open({ scene: sceneOf(before), contexts: [contextOf()], grid });
		open().keep(range, blockOf(CORNERS));
		expect(roomy.stats().used.cpu).toBeGreaterThanOrEqual(paths.bytes());
		expect(paths.bytes()).toBeGreaterThan(0);
		paths.release();
		expect(roomy.stats().used.cpu).toBe(0);
		expect(open().find(range)).toBeNull();

		const full = createOpticalCapacity({ cpu: 2 ** 20, gpu: 2 ** 20 });
		const none = createKeptPaths(full);
		const session = none.open({ scene: sceneOf(before), contexts: [contextOf()], grid });
		session.keep(range, blockOf(CORNERS));
		expect([none.bytes(), full.stats().used.cpu, session.find(range)]).toEqual([0, 0, null]);
	});
});
