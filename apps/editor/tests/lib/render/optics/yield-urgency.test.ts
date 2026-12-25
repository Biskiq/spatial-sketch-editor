import { expect, it } from 'vitest';
import { hurry, URGENCY, yieldBehind } from '$lib/render/optics/yield';

/** Turns that two works on one thread have had when the more urgent one ends. */
async function race(urgency: 1 | 2, other: 0 | 1): Promise<{ urgent: number; rest: number }> {
	const done = hurry(urgency);
	let rest = 0;
	let over = false;
	const behind = (async () => {
		while (!over) {
			rest++;
			await yieldBehind(other);
		}
	})();
	let turns = 0;
	for (; turns < 40; turns++) await yieldBehind(urgency);
	const seen = rest;
	over = true;
	done();
	done();
	await behind;
	return { urgent: turns, rest: seen };
}

it('gives most turns to the more urgent work and never stops the rest', async () => {
	for (const [first, second] of [[URGENCY.firstLight, URGENCY.display], [URGENCY.display, URGENCY.solve]] as const) {
		const { urgent, rest } = await race(first, second);
		expect(rest).toBeGreaterThan(urgent / 8);
		expect(rest).toBeLessThan(urgent / 2);
	}
	// Nothing is hurried any more.
	let turns = 0;
	let over = false;
	const other = (async () => {
		while (!over) {
			turns++;
			await yieldBehind(URGENCY.firstLight);
		}
	})();
	for (let i = 0; i < 40; i++) await yieldBehind();
	over = true;
	await other;
	expect(turns).toBeLessThan(45);
});
