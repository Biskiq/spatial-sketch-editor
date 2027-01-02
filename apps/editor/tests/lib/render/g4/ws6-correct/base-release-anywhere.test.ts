/**
 * WS6 · a base that is on screen is let go at any point of what follows it: while its plan is still
 * awaited, while its appended roots are on the GPU and at any time that the solve asks whether to go on,
 * from the plan's admission to the light that is put together. Nothing may be published, charged, kept or traced afterwards.
 */
import { describe, expect, it } from 'vitest';
import { lateField } from '$lib/render/g4/packed-field';
import { ws6ExtendedPlan } from '$lib/render/g4/ws6-delivery';
import { open } from './continuation-fixture';

const resident = { stays: true, solves: true } as const;
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

type Outcome = Awaited<ReturnType<Awaited<ReturnType<typeof open>>['base']>>;
/** Who is given light hands its field back, as the host does. */
const handBack = (outcome: Outcome) => {
	if (outcome.status === 'published') lateField(outcome.candidate.field)?.letGo();
};

/** Lets the base go at the `at`th time that the solve asks whether to go on, once the base is shown. */
async function run(at: number) {
	let armed = false;
	let asked = 0;
	let phase = 'none';
	let base = 0;
	let let_go = () => {};
	const own = await open(
		resident,
		() => {
			if (armed && ++asked === at) let_go();
			return false;
		},
		'base',
	);
	const shown = await own.base();
	expect(shown.status).toBe('published');
	handBack(shown);
	base = own.gpu.asked.length;
	let entered: 'admission' | 'final' = 'admission';
	let_go = () => {
		phase = entered === 'final' ? 'final' : own.gpu.asked.length > base ? 'appending' : 'admission';
		own.continuation.release('superseded');
	};
	armed = true;
	const refused = await own.extend(() => false);
	let final: string | null = null;
	if (!refused) {
		entered = 'final';
		const plan = ws6ExtendedPlan(own.whole);
		const outcome = await own.continuation.runStep({
			step: 1,
			ranges: plan.milestones[1]!.ranges,
			finalSeal: true,
		});
		handBack(outcome);
		final = outcome.status;
	}
	own.continuation.release('disposed');
	await own.continuation.drain?.();
	await settle();
	return { own, asked, phase, refused, final };
}

function leavesNothing({ own }: Awaited<ReturnType<typeof run>>) {
	expect(own.capacity.stats().used).toMatchObject({ cpu: 0, gpu: 0 });
	const { ended, tracing, kept } = own.gpu.state;
	expect({ ended, tracing, kept }).toEqual({ ended: 1, tracing: 0, kept: 0 });
}

describe('a base let go', () => {
	it('while its plan is awaited takes no plan and traces nothing more', async () => {
		const own = await open(resident, undefined, 'base');
		const shown = await own.base();
		expect(shown.status).toBe('published');
		handBack(shown);
		const asked = own.gpu.asked.length;
		own.continuation.release('superseded');
		expect(await own.extend(() => false)).toMatchObject({ reason: 'ws6-extension-out-of-turn' });
		await settle();
		expect(own.gpu.asked).toHaveLength(asked);
		expect(own.capacity.stats().used).toMatchObject({ cpu: 0, gpu: 0 });
		expect(own.gpu.state).toMatchObject({ ended: 1, tracing: 0, kept: 0 });
	}, 60_000);

	it.each([1, 2])('while appended trace %i is on the GPU stops it and keeps nothing of it', async (nth) => {
		let appended = 0;
		let inFlight = 0;
		const own: Awaited<ReturnType<typeof open>> = await open(
			{
				...resident,
				onAsk: ({ firstOrdinal }) => {
					if (firstOrdinal === 0 || ++appended !== nth) return;
					setTimeout(() => {
						inFlight = own.gpu.state.tracing;
						own.continuation.release('superseded');
					}, 1);
				},
			},
			undefined,
			'base',
		);
		const shown = await own.base();
		handBack(shown);
		expect(await own.extend(() => false)).toBeNull();
		const plan = ws6ExtendedPlan(own.whole);
		const outcome = await own.continuation.runStep({
			step: 1,
			ranges: plan.milestones[1]!.ranges,
			finalSeal: true,
		});
		handBack(outcome);
		await own.continuation.drain?.();
		await settle();
		expect(inFlight).toBe(1);
		expect(outcome.status).not.toBe('published');
		// Nothing was traced after the one that was on the way.
		expect(appended).toBe(nth);
		expect(own.capacity.stats().used).toMatchObject({ cpu: 0, gpu: 0 });
		expect(own.gpu.state).toMatchObject({ ended: 1, tracing: 0, kept: 0 });
	}, 60_000);

	it('at any later point publishes nothing and leaves nothing behind', async () => {
		const whole = await run(Infinity);
		expect(whole.refused).toBeNull();
		expect(whole.final).toBe('published');
		leavesNothing(whole);
		const phases = new Set<string>();
		const step = Math.max(1, Math.floor(whole.asked / 24));
		const points = new Set([1, 2, 3, 4, whole.asked - 1, whole.asked]);
		for (let at = 5; at < whole.asked; at += step) points.add(at);
		for (const at of points) {
			const stopped = await run(at);
			if (stopped.phase === 'none') continue;
			phases.add(stopped.phase);
			// The last times it asks may come after the light is out.
			if (at < whole.asked - 1)
				expect(stopped.final, `let go at ${at} of ${whole.asked}, ${stopped.phase}`).not.toBe('published');
			leavesNothing(stopped);
		}
		expect([...phases].sort()).toEqual(expect.arrayContaining(['admission', 'final']));
	}, 600_000);
});
