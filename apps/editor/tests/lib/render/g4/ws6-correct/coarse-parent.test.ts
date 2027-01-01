/**
 * The first look on the way that production takes: what the worker keeps of it, what the Stage is
 * given and what it draws stay as they were, to the bit, while the fine look is solved and replaces it.
 * The real controller, client, scene host and publication binding.
 */
import { expect, it } from 'vitest';
import { setup, until } from '../stage-6a-worker-harness';

/** Every number and name that is reached from here, and where each array of them lives. */
function told(root: unknown) {
	const seen = new Map<object, number>();
	const arrays: ArrayBufferLike[] = [];
	const parts: string[] = [];
	const walk = (value: unknown): void => {
		if (typeof value !== 'object' || value === null) {
			parts.push(typeof value === 'function' ? 'f' : String(value));
			return;
		}
		if (seen.has(value)) {
			parts.push(`@${seen.get(value)}`);
			return;
		}
		seen.set(value, seen.size);
		if (ArrayBuffer.isView(value)) {
			arrays.push(value.buffer);
			let hash = 0x811c9dc5;
			const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
			for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193);
			parts.push(`${value.constructor.name}:${value.byteLength}:${hash >>> 0}`);
		} else if (value instanceof Map || value instanceof Set) for (const own of value) walk(own);
		else
			for (const key of Object.keys(value)) {
				parts.push(key);
				walk((value as Record<string, unknown>)[key]);
			}
	};
	walk(root);
	return { text: parts.join(), arrays: new Set(arrays) };
}

it('hands on a first look that the fine one neither writes to nor shares memory with', async () => {
	const state = setup(
		{ replicates: 8, rootsPerReplicate: 8192, cellSizeM: 0.5, maxLeaves: 2048 },
		{ allocationPlanExponent: 1, deterministicMaterials: true, glossyFloor: true, diffuseWall: true },
	);
	try {
		const { controller } = state;
		await state.settle();
		state.frame();
		await until(() => controller.stats().ws6FirstLightMs !== null, 'the first look', 60_000);
		expect(controller.stats().running).toBe(true);
		const first = controller.stats().generationId!;
		const resident = state.worker().inspectGeneration(first)!;
		const given = controller.read()!;
		// It is drawn as complete light: direct, and what surfaces send on.
		expect(state.frame().state).toBe('valid');
		const shown = state.installs.length;
		const { readback } = resident.payload;
		expect(readback.provenance).toMatchObject({
			route: 'd1-coupled',
			d1Certificate: { kind: 'd1-physical', status: 'converged', quality: 'qualified' },
		});
		const returned = [readback.ordinary.patches.bounce, readback.combined.patches.bounce];
		for (const bounce of returned) expect(bounce.some((value) => value > 0)).toBe(true);
		const before = { resident: told(resident.payload), given: told(given.candidate) };
		expect(before.resident.arrays.size).toBeGreaterThan(0);

		await until(() => !controller.stats().running, 'the fine look', 230_000);
		const last = controller.stats().generationId!;
		expect(last).not.toBe(first);
		const fine = state.worker().inspectGeneration(last)!;
		expect(told(resident.payload).text).toBe(before.resident.text);
		expect(told(given.candidate).text).toBe(before.given.text);
		expect(told(fine.payload).text).not.toBe(before.resident.text);
		// The worker has let go of the first look, and only then.
		expect(state.worker().inspectGeneration(first)).toBeNull();
		expect(state.frame().state).toBe('valid');
		expect(state.installs.length).toBe(shown + 1);
		const events = state.generationEvents();
		const at = (kind: string, id: string) =>
			events.findIndex(({ event, generationId }) => event === kind && generationId === id);
		expect(at('installed', first)).toBeGreaterThan(-1);
		// It is let go of only once the light that replaces it is in.
		const next = events.filter(({ event }) => event === 'installed')[1]!.generationId;
		expect(at('released', first)).toBeGreaterThan(at('installed', next));
		expect(at('released', next)).toBe(next === last ? -1 : at('installed', last) + 1);
	} finally {
		state.dispose();
	}
}, 240_000);
