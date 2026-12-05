/**
 * Freeze entry for the ML11a G0 oracle.
 *
 * `tools/fixtures/freeze-ml11a-g0.mjs` copies the corpus, `math-runtime.ts` and
 * this file into a throwaway worktree at the baseline commit, bundles this entry
 * against that worktree's own sources, and runs the bundle on the runtime whose
 * digests are being produced. Nothing here runs on the branch under test: the
 * file is not a test, and the tool refuses a baseline that is the current HEAD.
 */
import { writeFileSync } from 'node:fs';
import { g0DigestOf, inputDigestOf, ml11aG0Corpus } from './ml11a-g0-corpus';
import { mathRuntimeFingerprint } from './math-runtime';

const digests: Record<string, unknown> = {};
const inputs: Record<string, string> = {};
for (const entry of ml11aG0Corpus()) {
	digests[entry.id] = g0DigestOf(entry);
	inputs[entry.id] = inputDigestOf(entry);
}
writeFileSync(
	process.env.G0_OUT ?? 'g0-digests.json',
	JSON.stringify({ runtime: mathRuntimeFingerprint(), digests, inputs }, null, '\t'),
);
