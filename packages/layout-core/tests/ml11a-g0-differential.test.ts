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
	inputDigestOf,
	ml11aG0Corpus,
	type G0Digest,
} from './__fixtures__/ml11a-g0-corpus';

/**
 * The ML11a G0 oracle: single-level documents at base 0, frozen from the `main`
 * commit ML11a was based on and never from ML11a itself.
 *
 * The digests cover the whole result of each run, planner and reconciliation
 * results included, so they carry the candidate document those results embed. An
 * additive upstream Layout bump therefore moves them with no behaviour change:
 * ML10 added `voids: []`, the empty `identity.voids` bucket and format 14; ML11b
 * added format 15 and SP3 adds format 16. The corpus digest projects **only** the
 * schema version for those known additive versions, in objects and embedded
 * canonical JSON strings, so every other byte is still exact and no re-freeze is
 * needed. An unknown version is not projected and fails.
 *
 * Re-freeze only when the baseline behaviour itself changes, not for an additive
 * version bump:
 *
 *   node tools/fixtures/freeze-ml11a-g0.mjs --base <main commit>
 *   node tools/fixtures/freeze-ml11a-g0.mjs --base <main commit> \
 *     --image node:22.23.5 --platform linux/amd64
 *
 * The tool reads that commit in a throwaway worktree, refuses a baseline that is
 * the branch under test, and records the corpus inputs beside the digests so a
 * fixture that moved upstream is reported as an input change, not as a behaviour
 * change. One set is stored per math runtime because arc sampling and angles
 * carry the runtime's last-bit `Math` results.
 */
type FrozenG0 = {
	source: string;
	runtimes: Record<
		string,
		{ runtime: string; digests: Record<string, G0Digest>; inputs: Record<string, string> }
	>;
};
const FROZEN = new URL('./fixtures/ml11a-g0-before.json', import.meta.url);

describe('ML11a G0: every base 0 is byte-identical to the pre-ML11a gate apart from the projected schema version', () => {
	const corpus = ml11aG0Corpus();
	const actual: Record<string, G0Digest> = {};
	for (const entry of corpus) actual[entry.id] = g0DigestOf(entry);

	const frozen = JSON.parse(readFileSync(FROZEN, 'utf8')) as FrozenG0;
	const runtime = mathRuntimeFingerprint();
	const set = frozen.runtimes[runtime.key];
	const oracle = set?.digests ?? {};

	it('has the pre-ML11a digests for this math runtime', () => {
		expect(
			set,
			`no pre-ML11a digests for math runtime ${runtime.key} (${runtime.description}); freeze them from ${frozen.source} with tools/fixtures/freeze-ml11a-g0.mjs`,
		).toBeDefined();
	});

	it('covers the whole frozen corpus', () => {
		expect(Object.keys(actual).sort()).toEqual(Object.keys(oracle).sort());
	});

	it('projects only the known additive schema versions', () => {
		expect(digest({ formatVersion: 15 })).toBe(digest({ formatVersion: 14 }));
		expect(digest({ formatVersion: 16 })).toBe(digest({ formatVersion: 14 }));
		expect(digest({ formatVersion: 13 })).not.toBe(digest({ formatVersion: 14 }));
		expect(digest({ documentJson: '{"formatVersion": 16}' })).toBe(
			digest({ documentJson: '{"formatVersion": 14}' }),
		);
		expect(digest({ documentJson: '{"formatVersion": 13}' })).not.toBe(
			digest({ documentJson: '{"formatVersion": 14}' }),
		);
	});

	it('runs the corpus the oracle was frozen over', () => {
		const moved = corpus
			.filter((entry) => inputDigestOf(entry) !== set?.inputs?.[entry.id])
			.map((entry) => entry.id);
		expect(
			moved,
			`the corpus inputs moved upstream, which is not a version-only change; restore the fixture or re-freeze from ${frozen.source} deliberately`,
		).toEqual([]);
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
