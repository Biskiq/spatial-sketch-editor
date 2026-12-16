/**
 * G4 Stage 1b · Heavy-lane live bit-for-bit qualification parity suite.
 *
 * Re-evaluates all 4 L0 F2 scene manifests through production `evaluateWorld`
 * and runs the full W1–W8 candidate bridge (including the 97,655-word exhaustive
 * `{S,Q,U,C,T}` enumeration) to verify zero drift against the committed
 * independent Python 3 FP64 reference evidence.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { collectCandidateObservations, type CandidateObservations } from '../../../e2e/g4-stage-1b/candidate';
import { buildAllStage1bManifests, type Stage1bManifestSummary } from '../../../e2e/g4-stage-1b/manifests';

const here = path.dirname(fileURLToPath(import.meta.url));
const evidenceDir = path.resolve(here, '../../../e2e/g4-stage-1b/evidence');

describe('G4 Stage 1b · Live L0 + W1–W8 parity against independent Python FP64 reference (heavy)', () => {
	it(
		'reproduces all 4 L0 F2 manifests and 97,655-word candidate observations bit-for-bit',
		{ timeout: 120_000 },
		async () => {
			const { summary, scenes } = await buildAllStage1bManifests();
			const committedManifests = JSON.parse(
				readFileSync(path.join(evidenceDir, 'l0-manifests.json'), 'utf8'),
			) as Stage1bManifestSummary;
			const stripWorldJsonHash = (m: Stage1bManifestSummary) => ({
				...m,
				scenes: m.scenes.map(({ worldJsonSha256: _ignored, ...rest }) => rest),
			});
			expect(stripWorldJsonHash(summary)).toEqual(stripWorldJsonHash(committedManifests));

			const liveCandidate = collectCandidateObservations(scenes);
			const committedCandidate = JSON.parse(
				readFileSync(path.join(evidenceDir, 'candidate-observations.json'), 'utf8'),
			) as CandidateObservations;
			expect(liveCandidate).toEqual(committedCandidate);

			const liveSha = createHash('sha256')
				.update(`${JSON.stringify(liveCandidate, null, 2)}\n`)
				.digest('hex');
			const refReport = JSON.parse(
				readFileSync(path.join(evidenceDir, 'reference-comparison.json'), 'utf8'),
			) as { readonly candidateSha256: string; readonly allPassed: boolean };
			expect(refReport.candidateSha256).toBe(liveSha);
			expect(refReport.allPassed).toBe(true);
		},
	);
});
