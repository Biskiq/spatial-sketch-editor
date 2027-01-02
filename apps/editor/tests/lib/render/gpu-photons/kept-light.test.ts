import { describe, expect, it } from 'vitest';
import { NO_PLACE, type PageTable } from '$lib/render/g4/resident-pages';
import type { KeptLight } from '$lib/render/g4/solve-help';
import {
	bytesFreedBy,
	keepWhole,
	lightBytes,
	openPageEdit,
	pagesAtOnce,
	pageStepOf,
	type LightKeeper,
	type PageOutcome,
} from '$lib/render/gpu-photons/kept-light';
import type { ResidentFieldGpuOps } from '$lib/render/gpu-photons/resident-field-gpu';
import { closeTables } from '$lib/render/gpu-view/shared-tables';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { fakeDevice } from '../gpu-view/fake-device';

const CELLS = 4;
/** Two pages of two cells each. */
const world = (): PageTable => ({
	pages: [0, 1].map((pageId) => ({
		pageId,
		leafStart: 2 * pageId,
		leafEnd: 2 * pageId + 2,
	})) as never,
	pageCount: 2,
	pageLeaves: Uint32Array.of(0, 1, 2, 3),
	leafToPage: Uint32Array.of(0, 0, 1, 1),
	leafCount: CELLS,
});
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

function setup(gpu = 2 ** 20) {
	const fake = fakeDevice();
	const capacity = createOpticalCapacity({ gpu, cpu: 2 ** 20 });
	const told = {
		/** Rows of cells and of moments that the fields hold. */
		counts: [2, 1],
		sure: true,
		packs: true,
		ended: false,
		rest: 0,
	};
	const ops = {
		device: fake.device,
		scope: () => ops,
		sure: async () => told.sure,
		countRows: async () => told.counts,
		packRows: async () => told.packs,
		replacePages: async () => true,
		async bringRest() {
			told.rest++;
			told.counts = [2, 1];
			return true;
		},
	} as unknown as ResidentFieldGpuOps;
	const keeper: LightKeeper = {
		ops,
		capacity,
		replicates: 1,
		cells: CELLS,
		leafQ: 1,
		momentQ: 1,
		ended: () => told.ended,
	};
	const buffer = () => ({ name: 'field' }) as never;
	const fields = { leaf: buffer(), moment: buffer() };
	/** The light after an edit that leaves `counts` rows in the pages that it changed. */
	const editOf = async (
		light: KeptLight,
		then: PageTable,
		now: PageTable,
		counts: number[],
		before?: () => void,
	) => {
		const outcomes: PageOutcome[] = [];
		const step = pageStepOf(then, now, () => Uint32Array.of(0, 1, 2, 3));
		const edit = await openPageEdit(keeper, light, { before: then, step }, fields, (o) => outcomes.push(o));
		if (!edit) return { kept: null, outcomes };
		try {
			await edit.replace(fields, { buffer: fields.leaf, word: 0 });
			told.counts = counts;
			before?.();
			return { kept: await edit.keep(fields), outcomes };
		} finally {
			edit.release();
		}
	};
	return { ...fake, capacity, told, keeper, fields, editOf };
}

describe('light that is kept by pages', () => {
	it('stays in the buffers that it was in, charged once, until the last World lets go', async () => {
		const { keeper, fields, editOf, capacity, alive, device } = setup();
		const [one, two] = [world(), world()];
		const first = (await keepWhole(keeper, fields))!;
		const alone = capacity.held().gpu;
		const { kept, outcomes } = await editOf(first, one, two, [1, 0]);
		expect(kept!.base).toBe(first.base);
		expect(outcomes).toEqual([
			{ pages: 2, replaced: 0, sharedBytes: first.base.bytes, newBytes: expect.any(Number) },
		]);
		await settled();
		closeTables(device);
		const both = capacity.held().gpu;
		expect(both).toBeLessThan(2 * alone);
		expect(lightBytes([first, kept!])).toBe(kept!.bytes);
		// The old World goes, and nothing of what the new one reads.
		first.letGo();
		await settled();
		expect(capacity.held().gpu).toBe(both);
		kept!.letGo();
		await settled();
		expect(capacity.held()).toEqual({ gpu: 0, cpu: 0 });
		expect(alive.size).toBe(0);
	});

	it('replaces the second run by the next, never the first, and has two at most', async () => {
		const { keeper, fields, editOf, capacity, device } = setup();
		const worlds = [world(), world(), world()] as const;
		const first = (await keepWhole(keeper, fields))!;
		const second = (await editOf(first, worlds[0], worlds[1], [1, 0])).kept!;
		const third = (await editOf(second, worlds[1], worlds[2], [1, 0])).kept!;
		expect(third.base).toBe(first.base);
		expect(third.replaced!.run).not.toBe(second.replaced!.run);
		expect(third.replaced!.places.leafCount).toBe(CELLS);
		for (const light of [first, second, third]) light.letGo();
		await settled();
		closeTables(device);
		await settled();
		expect(capacity.held()).toEqual({ gpu: 0, cpu: 0 });
	});

	it('is a parent that no finer light writes to, and that outlives the World it was made for', async () => {
		const { keeper, fields, editOf, told, alive, log, device } = setup();
		const worlds = [world(), world(), world()] as const;
		const parent = (await keepWhole(keeper, fields))!;
		const { leafRows, momentRows } = parent.base;
		const names = [leafRows, momentRows]
			.flatMap(({ index, data }) => [index, data])
			.map((buffer) => (buffer as unknown as { name: string }).name);
		log.length = 0;
		const second = (await editOf(parent, worlds[0], worlds[1], [1, 0])).kept!;
		parent.letGo();
		const third = (await editOf(second, worlds[1], worlds[2], [1, 0])).kept!;
		second.letGo();
		// One that fails late takes nothing of it along.
		const failed = await editOf(third, worlds[2], world(), [1, 0], () => (told.sure = false));
		expect(failed.kept).toBeNull();
		await settled();
		expect(third.base).toBe(parent.base);
		expect(names.every((name) => alive.has(name))).toBe(true);
		const written = log.flatMap((line) =>
			[...line.matchAll(/(?:write |clear |copy \S+ )(buffer\d+)/g)].map(([, name]) => name),
		);
		expect(written.length).toBeGreaterThan(0);
		expect(written.filter((name) => names.includes(name!))).toEqual([]);
		third.letGo();
		await settled();
		closeTables(device);
		await settled();
		expect(alive.size).toBe(0);
	});

	it('is packed whole when hardly any of the first run would be read', async () => {
		const { keeper, fields, editOf, told } = setup();
		const first = (await keepWhole(keeper, fields))!;
		const { kept, outcomes } = await editOf(first, world(), world(), [2, 1]);
		expect(told.rest).toBe(1);
		expect(kept!.replaced).toBeNull();
		expect(kept!.base).not.toBe(first.base);
		expect(outcomes[0]).toMatchObject({ sharedBytes: 0, replaced: 2 });
	});

	it.each(['cancelled', 'not packed', 'refused by the device', 'without room'])(
		'leaves the light before as it was when the next is %s',
		async (how) => {
			const { keeper, fields, editOf, told, capacity, alive, device } = setup();
			const first = (await keepWhole(keeper, fields))!;
			await settled();
			const held = capacity.held();
			const buffers = alive.size;
			let taken: ReturnType<typeof capacity.reserve> = null;
			const { kept } = await editOf(first, world(), world(), [1, 0], () => {
				if (how === 'cancelled') told.ended = true;
				else if (how === 'not packed') told.packs = false;
				else if (how === 'refused by the device') told.sure = false;
				else {
					const { gpu } = capacity.held();
					taken = capacity.reserve('else', { gpu: 2 ** 20 - gpu, cpu: 0 }, 'pinned-structural');
					expect(taken).not.toBeNull();
				}
			});
			expect(kept).toBeNull();
			(taken as { release(): void } | null)?.release();
			await settled();
			closeTables(device);
			await settled();
			expect(capacity.held()).toEqual(held);
			expect(alive.size).toBe(buffers);
			expect(first.holders()).toBe(1);
			expect(first.base.holders()).toBe(1);
		},
	);

	it('says what evicting a World gives back, others that read the same light considered', async () => {
		const { keeper, fields, editOf } = setup();
		const first = (await keepWhole(keeper, fields))!;
		const { kept } = await editOf(first, world(), world(), [1, 0]);
		const light = kept!;
		const own = light.bytes - first.base.bytes;
		expect(bytesFreedBy([first])).toBe(0);
		expect(bytesFreedBy([light])).toBe(own);
		expect(bytesFreedBy([first, light])).toBe(light.bytes);
		light.hold();
		expect(bytesFreedBy([light])).toBe(0);
		expect(bytesFreedBy([light, light])).toBe(own);
	});

	it('takes along every page that was replaced before or has other cells now', () => {
		const step = { places: { words: new Uint32Array(), leafCount: 0 }, same: Uint32Array.of(1, NO_PLACE, 0) };
		const light = (pages: number[] | null) =>
			({ replaced: pages && { pages: Uint32Array.from(pages) } }) as unknown as KeptLight;
		expect([...pagesAtOnce(step, light(null))]).toEqual([0, 1, 0]);
		expect([...pagesAtOnce(step, light([0, 1]))]).toEqual([1, 1, 0]);
	});
});
