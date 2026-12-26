import { expect, it } from 'vitest';
import { tiled } from '$lib/render/gpu-view/tile-gpu';

it('orders pixels by small squares and keeps every one, at any width', () => {
	const width = 13;
	const pixels = Array.from({ length: width * 11 }, (_, i) => i).filter((i) => i % 5 !== 2);
	const order = [...tiled(pixels.toReversed(), width)];
	expect(order.toSorted((a, b) => a - b)).toEqual(pixels);
	const squares = order.map((i) => (Math.floor(i / width) >> 3) * 2 + ((i % width) >> 3));
	expect(squares).toEqual(squares.toSorted((a, b) => a - b));
	expect(tiled([], width)).toHaveLength(0);
});
