import { describe, expect, it } from 'vitest';
import { encodeCanonicalTuple } from '$lib/render/g4/contract';
import {
	checkIntervalConflict,
	createOrderedDigestChain,
	digestCanonicalTablesSteps,
	hashString128,
} from '$lib/render/g4/measure-stage';
import type { ReplicateState } from '$lib/render/g4/measure-types';
import type { RangeReservationHandle } from '$lib/render/g4/ownership';
import { ValueHasher } from '$lib/render/g4/value-hasher';

const words = (value: unknown): string => {
	const hasher = new ValueHasher();
	hasher.value(value);
	return hasher.digest();
};
const bitsOf = (hex: string): number[] =>
	hex.split('').flatMap((c) => [8, 4, 2, 1].map((m) => (parseInt(c, 16) & m ? 1 : 0)));
const expectAvalanche = (
	digest: (value: string) => string,
	texts: readonly [string, readonly string[]],
) => {
	const [text, neighbours] = texts;
	const a = bitsOf(digest(text));
	const moved = neighbours.map((other) =>
		bitsOf(digest(other)).reduce((n, v, k) => n + (v !== a[k] ? 1 : 0), 0),
	);
	const mean = moved.reduce((n, v) => n + v, 0) / moved.length;
	expect(mean).toBeGreaterThan(56);
	expect(mean).toBeLessThan(72);
	expect(Math.min(...moved)).toBeGreaterThan(32);
};

describe('G4 value fingerprint', () => {
	it('separates every pair of different values', () => {
		const values: unknown[] = [
			null,
			undefined,
			true,
			false,
			0,
			1,
			-1,
			Number.MIN_VALUE,
			1 + Number.EPSILON,
			Number.NaN,
			Number.POSITIVE_INFINITY,
			'',
			'0',
			'1',
			'null',
			'ab',
			'a\u0000',
			'a',
			[],
			{},
			[[]],
			['ab'],
			['a', 'b'],
			['a|b', 'c'],
			['a', 'b|c'],
			[1, 2],
			[[1], 2],
			[1, [2]],
			{ a: 1 },
			{ a: 1, b: undefined },
			{ b: 1 },
			['a', 1],
		];
		expect(new Set(values.map(words)).size).toBe(values.length);
	});

	it('ignores key order and the sign of zero', () => {
		expect(words({ b: 2, a: 1 })).toBe(words({ a: 1, b: 2 }));
		expect(words(-0)).toBe(words(0));
	});

	it('reads a string in even parts as the whole, and continues a fork independently', () => {
		const text = 'proposal"\\é😀-'.repeat(9);
		const parts = new ValueHasher();
		parts.beginText(text.length);
		for (let at = 0; at < text.length; at += 10) parts.textPart(text.slice(at, at + 10));
		expect(parts.digest()).toBe(words(text));
		const fork = parts.fork();
		fork.number(1);
		expect(parts.digest()).toBe(words(text));
		expect(fork.digest()).not.toBe(parts.digest());
	});

	it('avalanches: one flipped bit of a string or number moves about half of the output', () => {
		const text = 'g4-closed-root-digest/v3'.repeat(8);
		expectAvalanche(words, [text, [...text].map((_, i) => flip(text, i))]);
		const bits = new BigUint64Array([0n]);
		const float = new Float64Array(bits.buffer);
		float[0] = 1.7;
		const origin = bits[0]!;
		expectAvalanche(
			(value) => {
				bits[0] = BigInt(value);
				return words(float[0]);
			},
			[
				String(origin),
				// The exponent's top bits lead to infinities; the mantissa and sign do not.
				Array.from({ length: 52 }, (_, i) => String(origin ^ (1n << BigInt(i)))),
			],
		);
	});

	it('rejects what is not plain data', () => {
		expect(() => words(() => 0)).toThrow('unsupported type');
	});
});

describe('G4 measure-stage digests', () => {
	it('chains a block by identity, root digest and order', () => {
		const chain = (id: string, first: number, digests: readonly string[]) => {
			const state = createOrderedDigestChain(id, first, digests.length);
			for (const digest of digests) state.text(digest);
			return state.digest();
		};
		const base = chain('seq', 0, ['v3:a', 'v3:b']);
		expect(chain('seq', 0, ['v3:a', 'v3:b'])).toBe(base);
		expect(chain('seq', 0, ['v3:b', 'v3:a'])).not.toBe(base);
		expect(chain('seq', 256, ['v3:a', 'v3:b'])).not.toBe(base);
		expect(chain('seqq', 0, ['v3:a', 'v3:b'])).not.toBe(base);
	});

	it('tells an idempotent range from a conflicting one', () => {
		const reservation = {
			sequenceId: 'seq',
			firstOrdinal: 0,
			count: 1,
		} as RangeReservationHandle;
		const rep = {
			intervals: [
				{
					sequenceId: 'seq',
					firstOrdinal: 0,
					count: 1,
					samplingLaw: 'x',
					rootDigests: ['v3:one'],
				},
			],
		} as unknown as ReplicateState;
		expect(checkIntervalConflict(rep, reservation, ['v3:one'])).toBe('idempotent-duplicate');
		expect(checkIntervalConflict(rep, reservation, ['v3:two'])).toBe('conflicting-duplicate-range');
	});

	it('hashString128 avalanches: one flipped bit moves ~half of the 128 output bits', () => {
		const text = 'g4-closed-root-digest/v1'.repeat(8);
		expectAvalanche(
			(value) => hashString128(value).split(':')[1]!,
			[text, [...text].map((_, i) => flip(text, i))],
		);
		// Length is part of the identity.
		expect(hashString128('a')).not.toBe(hashString128('a\u0000'));
	});

	it('digests tables in small steps, and tells every cell, kind and boundary apart', () => {
		type Rows = (string | number)[][];
		const pauses: number[] = [];
		const digest = (head: readonly unknown[], ...tables: Rows[]) => {
			const steps = digestCanonicalTablesSteps(
				head,
				tables.map((rows) => ({ count: rows.length, row: (i) => rows[i]! })),
			);
			let paused = 0;
			let step = steps.next();
			for (; !step.done; step = steps.next()) paused += 1;
			pauses.push(paused);
			return step.value;
		};
		const rows: Rows = Array.from({ length: 2100 }, (_, i) => [`cell-${i}`, i / 7]);
		const head = ['contract/v1', 3, { b: 1, a: [true] }];
		expect(digest(head, rows, [])).toBe(digest(head, rows, []));
		expect(pauses[0]).toBeGreaterThan(1);
		const last = (...row: (string | number)[]) => [...rows.slice(0, -1), row];
		const all = [
			digest(head, rows, []),
			digest(head, rows),
			digest(head, [], rows),
			digest(['contract/v2', 3], rows, []),
			digest(head, last('cell-2099', 2099 / 7 + 1e-13), []),
			digest(head, last('cell-2099', String(2099 / 7)), []),
			digest(head, last('cell-209', '9', 2099 / 7), []),
			digest(head, rows.slice(0, -1), rows.slice(-1)),
		];
		expect(new Set(all).size).toBe(all.length);
	});
});

function flip(text: string, index: number): string {
	const ch = text[index]!;
	const replacement = ch === 'z' ? 'y' : String.fromCharCode(ch.charCodeAt(0) ^ 1);
	return text.slice(0, index) + replacement + text.slice(index + 1);
}
