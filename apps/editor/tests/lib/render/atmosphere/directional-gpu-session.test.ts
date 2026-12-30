/** WS9 A2 · when the sky worker turns to the GPU, and when it stops doing so. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDirectionalSolver, NO_DEVICE_NOW } from '$lib/render/atmosphere/gpu/session';
import { TOO_LARGE } from '$lib/render/atmosphere/gpu/solve';
import type { ColumnTable } from '$lib/render/atmosphere/spectral/columns';
import type { SpectralMedium } from '$lib/render/atmosphere/spectral/medium';
import type { MsBandSolution } from '$lib/render/atmosphere/spectral/ms-chords';

const medium = {} as SpectralMedium;
const columns = {} as ColumnTable;
const blocks = [] as MsBandSolution[];

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function machine(
	answers: (MsBandSolution[] | null | 'stuck' | typeof TOO_LARGE)[],
	lost = () => false,
) {
	const close = vi.fn();
	const open = vi.fn(async () => ({
		solve: () => {
			const answer = answers.shift() ?? null;
			return answer === 'stuck' ? new Promise<null>(() => {}) : Promise.resolve(answer);
		},
		close,
		lost,
	}));
	return { open, close, solve: createDirectionalSolver({ open, idleMs: 100, limitMs: 50 }) };
}

it('keeps the device between recipes and closes it when none comes', async () => {
	const { open, close, solve } = machine([blocks, blocks, blocks]);
	expect(await solve(medium, columns)).toBe(blocks);
	await vi.advanceTimersByTimeAsync(80);
	expect(await solve(medium, columns)).toBe(blocks);
	await vi.advanceTimersByTimeAsync(80);
	expect(close).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(40);
	expect(close).toHaveBeenCalledTimes(1);
	expect(await solve(medium, columns)).toBe(blocks);
	expect(open).toHaveBeenCalledTimes(2);
});

it('asks once on a machine without WebGPU', async () => {
	const open = vi.fn(async () => null);
	const solve = createDirectionalSolver({ open });
	expect(await solve(medium, columns)).toBeNull();
	expect(await solve(medium, columns)).toBeNull();
	expect(open).toHaveBeenCalledTimes(1);
});

it('starts again with a new device after a failure, and gives up after two in a row', async () => {
	const { open, close, solve } = machine([null, blocks, null, null, blocks]);
	expect(await solve(medium, columns)).toBeNull();
	expect(await solve(medium, columns)).toBe(blocks);
	expect(await solve(medium, columns)).toBeNull();
	expect(await solve(medium, columns)).toBeNull();
	expect(await solve(medium, columns)).toBeNull();
	expect(open).toHaveBeenCalledTimes(3);
	expect(close).toHaveBeenCalledTimes(3);
});

it('does not wait for a device that is stuck', async () => {
	const { close, solve } = machine(['stuck']);
	const answer = solve(medium, columns);
	await vi.advanceTimersByTimeAsync(60);
	expect(await answer).toBeNull();
	expect(close).toHaveBeenCalledTimes(1);
});

it('keeps a device that has no room for a recipe', async () => {
	const { open, close, solve } = machine([TOO_LARGE, TOO_LARGE, TOO_LARGE, blocks]);
	for (let i = 0; i < 3; i += 1) expect(await solve(medium, columns)).toBeNull();
	expect(await solve(medium, columns)).toBe(blocks);
	expect(open).toHaveBeenCalledTimes(1);
	expect(close).not.toHaveBeenCalled();
});

it('asks again after a time without a Canvas, and after one that closed', async () => {
	let canvas = false;
	const { open, close, solve } = machine([null, null, null, blocks], () => open.mock.calls.length < 7);
	const first = createDirectionalSolver({
		open: async () => {
			if (!canvas) throw new Error(NO_DEVICE_NOW);
			return open();
		},
	});
	for (let i = 0; i < 3; i += 1) expect(await first(medium, columns)).toBeNull();
	expect(open).not.toHaveBeenCalled();
	canvas = true;
	for (let i = 0; i < 3; i += 1) expect(await first(medium, columns)).toBeNull();
	expect(close).toHaveBeenCalledTimes(3);
	expect(await first(medium, columns)).toBe(blocks);
	void solve;
});
