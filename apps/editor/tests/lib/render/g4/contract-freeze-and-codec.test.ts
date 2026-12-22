import { describe, expect, it } from 'vitest';
import { encodeCanonicalTuple, freezeContract } from '$lib/render/g4/contract';

/** The codec's definition: tag every value, then serialize the tagged tree. */
function tagged(value: unknown): unknown {
	if (value === null) return ['null'];
	if (value === undefined) return ['undef'];
	if (typeof value === 'boolean') return ['bool', value];
	if (typeof value === 'number')
		return Number.isFinite(value)
			? ['num', Object.is(value, -0) ? 0 : value]
			: ['nonfinite', String(value)];
	if (typeof value === 'string') return ['str', value];
	if (Array.isArray(value)) return ['arr', value.map(tagged)];
	const record = value as Record<string, unknown>;
	return [
		'obj',
		Object.keys(record)
			.sort()
			.map((key) => [key, tagged(record[key])]),
	];
}

function random(seed: number): () => number {
	let state = seed;
	return () => {
		state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9;
		return (state >>> 0) / 2 ** 32;
	};
}

const LEAVES = [
	null,
	undefined,
	true,
	false,
	0,
	-0,
	1e21,
	5e-324,
	-1.25,
	Number.NaN,
	Number.POSITIVE_INFINITY,
	'',
	'a"b\\c\n',
	'\ud800',
	'\u2028é',
	'null',
];

function tree(next: () => number, depth: number): unknown {
	const pick = next();
	if (depth === 0 || pick < 0.5) return LEAVES[Math.floor(next() * LEAVES.length)];
	const size = Math.floor(next() * 5);
	if (pick < 0.75) return Array.from({ length: size }, () => tree(next, depth - 1));
	return Object.fromEntries(
		Array.from({ length: size }, () => [
			['b', 'a', '10', '9', 'é"', '__proto__'][Math.floor(next() * 6)],
			tree(next, depth - 1),
		]),
	);
}

describe('G4 contract primitives', () => {
	it('encodes the tagged tuple definition byte for byte', () => {
		const next = random(7);
		for (let i = 0; i < 2000; i++) {
			const value = [tree(next, 4), tree(next, 4)];
			expect(encodeCanonicalTuple(value)).toBe(JSON.stringify(tagged(value)));
		}
		// biome-ignore lint/suspicious/noSparseArray: the hole is the case under test.
		expect(encodeCanonicalTuple([1, , 2])).toBe('["arr",[["num",1],null,["num",2]]]');
	});

	it('refuses circular, accessor and non-plain tuples', () => {
		const loop: unknown[] = [];
		loop.push(loop);
		expect(() => encodeCanonicalTuple(loop)).toThrow(/circular/);
		expect(() =>
			encodeCanonicalTuple([
				{
					get a() {
						return 1;
					},
				},
			]),
		).toThrow(/getter\/setter property "a"/);
		expect(() => encodeCanonicalTuple([new Map()])).toThrow(/plain objects/);
		expect(() => encodeCanonicalTuple([() => 0])).toThrow(/unsupported value type/);
	});

	it('clones caller data deeply and leaves the caller mutable', () => {
		const source = { list: [{ x: 1 }], shared: [1, 2] };
		const frozen = freezeContract(source);
		expect(frozen).toEqual(source);
		expect(frozen).not.toBe(source);
		expect(Object.isFrozen(frozen.list[0])).toBe(true);
		source.list[0]!.x = 2;
		source.shared.push(3);
		expect(frozen).toEqual({ list: [{ x: 1 }], shared: [1, 2] });
	});

	it('reuses its own frozen trees and never a caller-frozen one', () => {
		const own = freezeContract({ inner: { x: 1 } });
		expect(freezeContract(own)).toBe(own);
		expect(freezeContract({ own }).own).toBe(own);
		const inner = { x: 1 };
		const foreign = Object.freeze({ inner });
		const adopted = freezeContract(foreign);
		inner.x = 2;
		expect(adopted.inner.x).toBe(1);
	});

	it('names the exact path of every refused value', () => {
		const loop: Record<string, unknown> = {};
		loop.self = loop;
		const accessor = Object.defineProperty([0, 1], 1, { get: () => 1, enumerable: true });
		class Box {
			x = 1;
		}
		for (const [value, message] of [
			[{ a: [{ f: () => 0 }] }, /non-data value at \$\.a\[0\]\.f \(function\)/],
			[{ a: { big: 1n } }, /non-data value at \$\.a\.big \(bigint\)/],
			[{ a: new Float32Array(1) }, /borrowed buffers.* at \$\.a/],
			[{ a: new Map() }, /mutable collections at \$\.a/],
			[{ a: new Box() }, /non-plain object instance at \$\.a/],
			[loop, /circular reference at \$\.self/],
			[{ a: accessor }, /accessor element at \$\.a\[1\]/],
		] as const)
			expect(() => freezeContract(value)).toThrow(message);
	});

	it('drops symbol keys and accepts repeated acyclic references', () => {
		const shared = { x: 1 };
		const frozen = freezeContract({ a: shared, b: shared, [Symbol('hidden')]: 1 });
		expect(frozen.a).toEqual(frozen.b);
		expect(Object.getOwnPropertySymbols(frozen)).toEqual([]);
	});
});
