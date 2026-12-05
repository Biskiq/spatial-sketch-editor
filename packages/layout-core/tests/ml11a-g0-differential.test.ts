import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractBoundaryCandidateFaces } from '@portfolio/layout-core/geometry';
import { setWorkObserver } from '@portfolio/layout-core/kernel';
import { validateWallFirstTopology } from '@portfolio/layout-core/topology';
import { mathRuntimeFingerprint } from './__fixtures__/math-runtime';
import {
	digest,
	g0DigestOf,
	identityReconciliation,
	ml11aG0Corpus,
	type G0Digest,
} from './__fixtures__/ml11a-g0-corpus';

/**
 * The pre-ML11a digests, one set per math runtime (see `math-runtime.ts`). Every
 * set is produced by the frozen tree `c7701179a`, never by ML11a code: check it
 * out, run its copy of this test with `ML11A_G0_WRITE=1`, and file the written
 * digests under the key `math-runtime.ts` prints for that runtime.
 */
type FrozenG0 = {
	source: string;
	runtimes: Record<string, { runtime: string; digests: Record<string, G0Digest> }>;
};
const FROZEN = new URL('./fixtures/ml11a-g0-before.json', import.meta.url);

describe('ML11a G0: every base 0 is byte-identical to the pre-ML11a gate', () => {
	const corpus = ml11aG0Corpus();
	const actual: Record<string, G0Digest> = {};
	for (const entry of corpus) actual[entry.id] = g0DigestOf(entry);

	const frozen = JSON.parse(readFileSync(FROZEN, 'utf8')) as FrozenG0;
	const runtime = mathRuntimeFingerprint();
	const oracle = frozen.runtimes[runtime.key]?.digests ?? {};

	it('has the pre-ML11a digests for this math runtime', () => {
		expect(
			frozen.runtimes[runtime.key],
			`no pre-ML11a digests for math runtime ${runtime.key} (${runtime.description}); generate them from ${frozen.source}`,
		).toBeDefined();
	});

	it('covers the whole frozen corpus', () => {
		expect(Object.keys(actual).sort()).toEqual(Object.keys(oracle).sort());
	});

	for (const entry of corpus) {
		it(`${entry.id}: validator, extraction, reconciliation and planner outputs`, () => {
			expect(actual[entry.id]).toEqual(oracle[entry.id]);
		});
	}
});

describe('ML11a G0: one class on any base is the same planar problem', () => {
	const ML11A_COUNTERS = [
		'pairs:wall-wall:cross-class',
		'faces:base-class',
		'reconcile:base-class',
		'reconcile:base-class-carried',
	];

	it('a one-class corpus never enters a cross-class stage', () => {
		const counts = new Map<string, number>();
		const previous = setWorkObserver({
			span() {},
			count(name, amount) {
				counts.set(name, (counts.get(name) ?? 0) + amount);
			},
		});
		try {
			for (const entry of ml11aG0Corpus()) g0DigestOf(entry);
		} finally {
			setWorkObserver(previous);
		}
		for (const name of ML11A_COUNTERS) expect(counts.get(name) ?? 0).toBe(0);
	}, 60_000);

	/** Reconciliation output without the Wall records, which carry the base itself. */
	const roomsOf = (result: unknown) => {
		if (!result || typeof result !== 'object' || !('document' in result)) return result;
		const { document, ...rest } = result as { document: { walls: unknown } };
		const { walls: _walls, ...withoutWalls } = document;
		return { ...rest, document: withoutWalls };
	};

	for (const entry of ml11aG0Corpus()) {
		it(`${entry.id}: raising every Wall to one base changes no verdict, face or Room`, () => {
			const raised = {
				...entry.document,
				walls: entry.document.walls.map((wall) => ({ ...wall, baseOffset: 1.25 })),
			};
			expect(digest(validateWallFirstTopology(raised) ?? null)).toBe(
				digest(validateWallFirstTopology(entry.document) ?? null),
			);
			expect(digest(extractBoundaryCandidateFaces(raised))).toBe(
				digest(extractBoundaryCandidateFaces(entry.document)),
			);
			expect(digest(roomsOf(identityReconciliation(raised)))).toBe(
				digest(roomsOf(identityReconciliation(entry.document))),
			);
		});
	}
});
