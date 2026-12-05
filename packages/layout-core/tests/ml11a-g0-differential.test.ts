import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { g0DigestOf, ml11aG0Corpus, type G0Digest } from './__fixtures__/ml11a-g0-corpus';

const FROZEN = new URL('./fixtures/ml11a-g0-before.json', import.meta.url);

describe('ML11a G0: every base 0 is byte-identical to the pre-ML11a gate', () => {
	const corpus = ml11aG0Corpus();
	const actual: Record<string, G0Digest> = {};
	for (const entry of corpus) actual[entry.id] = g0DigestOf(entry);

	if (process.env.ML11A_G0_WRITE === '1') {
		writeFileSync(FROZEN, `${JSON.stringify(actual, null, '\t')}\n`);
	}
	const frozen = JSON.parse(readFileSync(FROZEN, 'utf8')) as Record<string, G0Digest>;

	it('covers the whole frozen corpus', () => {
		expect(Object.keys(actual).sort()).toEqual(Object.keys(frozen).sort());
	});

	for (const entry of corpus) {
		it(`${entry.id}: validator, extraction, reconciliation and planner outputs`, () => {
			expect(actual[entry.id]).toEqual(frozen[entry.id]);
		});
	}
});
