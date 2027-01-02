/**
 * WS6 · a base and what follows it under a ledger that has no room, at each reservation in turn. A
 * refusal ends in one of the ways that the controller already answers: no base is made, a step is
 * withheld by name, or the solve does without what was refused. Nothing stays charged.
 */
import { describe, expect, it } from 'vitest';
import { lateField } from '$lib/render/g4/packed-field';
import { ws6ExtendedPlan } from '$lib/render/g4/ws6-delivery';
import { tryOpen } from './continuation-fixture';

const resident = { stays: true, solves: true } as const;

/** Opens a base, shows it, extends it and ends it, and says how far each came. */
async function run(refuses: (call: number) => boolean) {
	let owner: string | null = null;
	const own = await tryOpen(
		{ ...resident, refuseAt: (call, name) => refuses(call) && !!(owner ??= name) },
		() => false,
		'base',
	);
	const came: string[] = [];
	const step = (name: string, outcome: { status: string; reason?: string; candidate?: unknown }) => {
		came.push(`${name}:${outcome.reason ?? outcome.status}`);
		// Who is given light hands its field back, as the host does.
		const field = (outcome.candidate as { field?: Parameters<typeof lateField>[0] } | undefined)
			?.field;
		if (outcome.status === 'published') lateField(field)?.letGo();
		return outcome.status === 'published';
	};
	if (!own.ok) came.push(`open:${(own.outcome as { reason?: string }).reason}`);
	else {
		// Where the look found no room, what is opened in its stead is no base.
		if (!own.adopted) came.push('no-base');
		else if (step('base', await own.base())) {
			const refused = await own.extend(() => false);
			if (refused) came.push(`extend:${refused.reason}`);
			else
				step(
					'final',
					await own.continuation.runStep({
						step: 1,
						ranges: ws6ExtendedPlan(own.whole).milestones[1]!.ranges,
						finalSeal: true,
					}),
				);
		}
		own.continuation.release('disposed');
		await own.continuation.drain?.();
	}
	expect(own.capacity.stats().used).toMatchObject({ cpu: 0, gpu: 0 });
	expect(own.gpu.state).toMatchObject({ tracing: 0, kept: 0 });
	return { owner, came: came.join(' '), calls: own.calls() };
}

const WHOLE = 'base:published final:published';

describe('a base under a ledger with no room', () => {
	it('answers each single refusal by name or does without, and keeps nothing', async () => {
		const whole = await run(() => false);
		expect(whole.came).toBe(WHOLE);
		const seen: string[] = [];
		for (let at = 1; at <= whole.calls; at++) {
			const { owner, came } = await run((call) => call === at);
			seen.push(`${owner} → ${came}`);
		}
		expect(seen).toEqual([
			'g4-receiver-geometry → no-base',
			'g4-receiver-geometry → no-base',
			'g4-light-copy → base:studio-light-lost',
			'g4-operator-topology → base:published final:published',
			'g4-light-copy → base:published final:studio-light-lost',
		]);
	}, 60_000);

	it('does the same where no room is left from some reservation on', async () => {
		const whole = await run(() => false);
		const seen: string[] = [];
		for (let at = 1; at <= whole.calls; at++) {
			const { owner, came } = await run((call) => call >= at);
			seen.push(`${owner} → ${came}`);
		}
		expect(seen).toEqual([
			'g4-receiver-geometry → open:capacity-admission-refused',
			'g4-receiver-geometry → open:capacity-admission-refused',
			'g4-light-copy → base:studio-light-lost',
			'g4-operator-topology → base:published final:studio-light-lost',
			'g4-light-copy → base:published final:studio-light-lost',
		]);
	}, 60_000);
});
