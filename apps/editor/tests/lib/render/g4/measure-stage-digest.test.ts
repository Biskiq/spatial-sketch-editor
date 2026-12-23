import { describe, expect, it } from 'vitest';
import {
	encodeCanonicalElement,
	encodeCanonicalStringElement,
	encodeCanonicalTuple,
	joinCanonicalTuple,
} from '$lib/render/g4/contract';
import {
	CLOSED_ROOT_DIGEST_PREFIX,
	checkIntervalConflict,
	compactRootDigest,
	compactRootDigestFromText,
	createPlanKeyDigestContext,
	digestCanonicalTablesSteps,
	hashString128,
} from '$lib/render/g4/measure-stage';
import type { ReplicateState } from '$lib/render/g4/measure-types';
import type { RangeReservationHandle } from '$lib/render/g4/ownership';

type RootLike = { canonicalDigest: string; launchKey: string; planKey: string };

function makeRoot(launchKey: string, planKey: string, tail: unknown = 'p0'): RootLike {
	const canonicalDigest = joinCanonicalTuple([
		encodeCanonicalElement('g4-closed-root-digest/v1'),
		encodeCanonicalElement(launchKey),
		encodeCanonicalStringElement(planKey),
		encodeCanonicalElement(tail),
		encodeCanonicalElement([['d', 1, 2.5]]),
		encodeCanonicalElement([['s', 'miss']]),
	]);
	return { canonicalDigest, launchKey, planKey };
}

const fastPath = (root: RootLike): string =>
	compactRootDigest(root, createPlanKeyDigestContext(root.planKey));

describe('G4 measure-stage · compact closed-root digest', () => {
	it('derives the prefix from the exact canonical encoding (43 chars, no off-by-one)', () => {
		expect(CLOSED_ROOT_DIGEST_PREFIX).toBe('["arr",[["str","g4-closed-root-digest/v1"],');
		expect(CLOSED_ROOT_DIGEST_PREFIX.length).toBe(43);
		const root = makeRoot('launch-A', 'plan-A');
		expect(root.canonicalDigest.startsWith(CLOSED_ROOT_DIGEST_PREFIX)).toBe(true);
		const launchEl = encodeCanonicalElement('launch-A');
		const planEl = encodeCanonicalStringElement('plan-A');
		const planStart = CLOSED_ROOT_DIGEST_PREFIX.length + launchEl.length + 1;
		expect(root.canonicalDigest.startsWith(planEl, planStart)).toBe(true);
		expect(root.canonicalDigest[planStart + planEl.length]).toBe(',');
	});

	it('fast path is bit-identical to cache-free hashing of the full canonicalDigest', () => {
		const launchKeys = ['', 'l', 'launch-key-with-"quotes"-and-\\slashes', 'x'.repeat(300), 'é☃😀'];
		const planKeys = [
			'p',
			'plan,with,commas]"',
			'q'.repeat(5000),
			'"'.repeat(70) + '\\'.repeat(70),
		];
		for (const launchKey of launchKeys) {
			for (const planKey of planKeys) {
				const root = makeRoot(launchKey, planKey, `proposal-${launchKey.length}`);
				const fast = fastPath(root);
				expect(fast).toBe(compactRootDigestFromText(root.canonicalDigest));
				expect(fast.startsWith('raw:')).toBe(false);
			}
		}
	});

	it('falls back cleanly on non-matching prefix, launch key, plan key or boundary', () => {
		const root = makeRoot('launch', 'plan-key-123');
		const ctx = createPlanKeyDigestContext('plan-key-123');
		// Foreign digest (wrong prefix): hashed whole under a distinct tag.
		const foreign = {
			...root,
			canonicalDigest: `["arr",[["str","other/v2"],${root.canonicalDigest.slice(43)}`,
		};
		expect(compactRootDigest(foreign, ctx)).toBe(`raw:${hashString128(foreign.canonicalDigest)}`);
		// Root bound to a different plan than the cached context: the digest is
		// segmented from its own text instead of trusting the cached plan hash.
		const other = makeRoot('launch', 'another-plan');
		expect(compactRootDigest(other, ctx)).toBe(compactRootDigestFromText(other.canonicalDigest));
		expect(compactRootDigest(other, ctx)).not.toBe(compactRootDigest(root, ctx));
		// Launch key that disagrees with the digest text.
		const liar = { ...root, launchKey: 'launcH' };
		expect(compactRootDigest(liar, ctx)).toBe(compactRootDigestFromText(root.canonicalDigest));
		// Truncated digest never reads past the end.
		const short = {
			...root,
			canonicalDigest: root.canonicalDigest.slice(0, 60),
		};
		expect(compactRootDigest(short, ctx)).toBe(`raw:${hashString128(short.canonicalDigest)}`);
		// Missing plan/tail separator.
		const noComma = {
			...root,
			canonicalDigest: root.canonicalDigest.replace(
				encodeCanonicalStringElement('plan-key-123') + ',',
				encodeCanonicalStringElement('plan-key-123') + ';',
			),
		};
		expect(compactRootDigest(noComma, ctx)).toBe(`raw:${hashString128(noComma.canonicalDigest)}`);
	});

	it('single-character perturbations change the digest and trigger conflict detection', () => {
		const base = makeRoot('launch-0001', 'plan-key-abcdefghij', 'proposal-0001');
		const baseDigest = fastPath(base);
		const perturbed: RootLike[] = [];
		for (let i = 0; i < base.launchKey.length; i++)
			perturbed.push(makeRoot(flip(base.launchKey, i), base.planKey, 'proposal-0001'));
		for (let i = 0; i < base.planKey.length; i++)
			perturbed.push(makeRoot(base.launchKey, flip(base.planKey, i), 'proposal-0001'));
		for (let i = 0; i < 'proposal-0001'.length; i++)
			perturbed.push(makeRoot(base.launchKey, base.planKey, flip('proposal-0001', i)));
		const seen = new Set<string>([baseDigest]);
		for (const root of perturbed) {
			const digest = fastPath(root);
			expect(digest).not.toBe(baseDigest);
			seen.add(digest);
		}
		expect(seen.size).toBe(perturbed.length + 1);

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
					rootDigests: [baseDigest],
				},
			],
		} as unknown as ReplicateState;
		expect(checkIntervalConflict(rep, reservation, [baseDigest])).toBe('idempotent-duplicate');
		for (const root of perturbed)
			expect(checkIntervalConflict(rep, reservation, [fastPath(root)])).toBe(
				'conflicting-duplicate-range',
			);
	});

	it('hashString128 avalanches: one flipped bit moves ~half of the 128 output bits', () => {
		const text = 'g4-closed-root-digest/v1'.repeat(8);
		const bits = (h: string): number[] =>
			h
				.split(':')[1]!
				.split('')
				.flatMap((c) => [8, 4, 2, 1].map((m) => (parseInt(c, 16) & m ? 1 : 0)));
		const a = bits(hashString128(text));
		let total = 0;
		let min = 128;
		for (let i = 0; i < text.length; i++) {
			const b = bits(hashString128(flip(text, i)));
			const d = a.reduce((n, v, k) => n + (v !== b[k] ? 1 : 0), 0);
			total += d;
			min = Math.min(min, d);
		}
		const mean = total / text.length;
		expect(mean).toBeGreaterThan(56);
		expect(mean).toBeLessThan(72);
		expect(min).toBeGreaterThan(32);
		// Length is part of the identity.
		expect(hashString128('a')).not.toBe(hashString128('a\u0000'));
	});

	it('digests rows in small steps exactly as the whole tuple', () => {
		const rows = Array.from({ length: 700 }, (_, i) => [`cell-${i}`, i / 7, null]);
		const head = ['contract/v1', 3, { b: 1, a: [true] }];
		const steps = digestCanonicalTablesSteps(head, [
			{ count: rows.length, row: (i) => rows[i] },
			{ count: 0, row: () => null },
		]);
		let pauses = 0;
		let step = steps.next();
		for (; !step.done; step = steps.next()) pauses += 1;
		expect(step.value).toBe(hashString128(encodeCanonicalTuple([...head, rows, []])));
		expect(pauses).toBeGreaterThan(1);
	});
});

function flip(text: string, index: number): string {
	const ch = text[index]!;
	const replacement = ch === 'z' ? 'y' : String.fromCharCode(ch.charCodeAt(0) ^ 1);
	return text.slice(0, index) + replacement + text.slice(index + 1);
}
