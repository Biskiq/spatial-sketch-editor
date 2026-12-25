/** A row is skipped whole when nothing changed near it; ray by ray must give the same answer. */
import { expect, it } from 'vitest';
import { segmentHits, staleShadows } from '$lib/render/diffuse/retention';
import { shadowEnd } from '$lib/render/diffuse/sources';
it('the box around a row of shadow rays never hides a stale one', () => {
	let seed = 1;
	const r = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 10 - 5;
	let skipped = 0;
	let hit = 0;
	for (let n = 0; n < 4000; n++) {
		const count = 16, c = [r(), r(), r()], e = [r(), r(), r()];
		const start = new Float32Array(48).map((_, i) => c[i % 3]! + r() / 20), end = new Float32Array(48).map((_, i) => e[i % 3]! + r() / 20);
		const row = { count, start, end, value: new Float32Array(48), uncertain: new Uint8Array(16) } as never;
		const light = {} as never;
		const boxes = Array.from({ length: 2 }, () => { const m = [r(), r(), r()]; return { min: m, max: m.map((v) => v + 0.7) }; }) as never;
		const slow: number[] = [];
		for (let k = 0; k < count; k++) {
			const d = [0, 1, 2].map((j) => shadowEnd(row, light, k, j) - start[k * 3 + j]!); const l = Math.hypot(...d);
			if (l > 0 && segmentHits(boxes, start.subarray(k * 3, k * 3 + 3), d.map((v) => v / l), 0, l)) slow.push(k);
		}
		expect(staleShadows(row, light, boxes)).toEqual(slow);
		slow.length ? hit++ : skipped++;
	}
	expect(hit).toBeGreaterThan(50);
	expect(skipped).toBeGreaterThan(50);
});
