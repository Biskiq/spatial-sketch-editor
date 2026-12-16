/**
 * G4 Stage 1b · Fast-lane qualification contract suite.
 *
 * Keeps fast-lane execution sub-second by verifying:
 *  1. Committed Python 3 FP64 reference comparison integrity (37/37 passed across W1–W8)
 *     and SHA-256 binding to committed candidate observations.
 *  2. Committed discriminating mutation evidence (18/18 killed, 0 survivors).
 *  3. Live negative controls across L0 world geometry (`drop-lid`), rect emitter
 *     winding reversal, reverse-cut `SQTQ` exchange break, and ABA currency refusal.
 *
 * Full 4-scene L0 F2 + 97,655-word live bit-for-bit parity runs in
 * `tests/lib/render/g4/g4-stage-1b-parity.heavy.test.ts` (`npm run test:heavy`).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { emitterNormal, type RectEmitter } from '$lib/render/emitters/sampling';
import { evaluatePathWordCut, parseUniformPathWord } from '$lib/render/g4/reverse-cut';
import { sameSnapshotContentDigests, sameSnapshotCurrency } from '$lib/render/g4/snapshot';
import { makeSnapshot } from '../../lib/render/g4/g4-fixtures';
import { evaluateStage1bScene, STAGE1B_SCENES, type Stage1bManifestSummary } from './manifests';
import type { MutationRunReport } from './mutations';

const here = path.dirname(fileURLToPath(import.meta.url));
const evidenceDir = path.join(here, 'evidence');

type ReferenceComparisonReport = {
	readonly version: string;
	readonly pythonVersion: string;
	readonly candidateSha256: string;
	readonly totalChecks: number;
	readonly passedChecks: number;
	readonly failedCheckIds: readonly string[];
	readonly allPassed: boolean;
	readonly checks: readonly {
		readonly id: string;
		readonly witness: string;
		readonly passed: boolean;
	}[];
};

describe('G4 Stage 1b · Independent physical qualification contract (fast)', () => {
	it('verifies committed Python 3 FP64 reference evidence covers W1–W8 with 37/37 checks passed', () => {
		const manifests = JSON.parse(
			readFileSync(path.join(evidenceDir, 'l0-manifests.json'), 'utf8'),
		) as Stage1bManifestSummary;
		expect(manifests.scenes.length).toBe(4);
		for (const scene of manifests.scenes) {
			expect(scene.replayIssues).toEqual([]);
			expect(scene.triangleCount).toBeGreaterThan(0);
		}

		const candidateRaw = readFileSync(path.join(evidenceDir, 'candidate-observations.json'), 'utf8');
		const candidateSha = createHash('sha256').update(candidateRaw).digest('hex');
		const refReport = JSON.parse(
			readFileSync(path.join(evidenceDir, 'reference-comparison.json'), 'utf8'),
		) as ReferenceComparisonReport;
		expect(refReport.candidateSha256).toBe(candidateSha);
		expect(refReport.allPassed).toBe(true);
		expect(refReport.passedChecks).toBe(refReport.totalChecks);
		expect(refReport.totalChecks).toBe(37);
		expect(refReport.failedCheckIds).toEqual([]);

		const witnesses = new Set(refReport.checks.map((c) => c.witness));
		for (const w of ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8']) {
			expect(witnesses.has(w), `Missing witness ${w}`).toBe(true);
		}
	});

	it('records 19/19 killed discriminating mutation controls with explicit 3-way mutation taxonomy', () => {
		const mutReport = JSON.parse(
			readFileSync(path.join(evidenceDir, 'mutation-evidence.json'), 'utf8'),
		) as MutationRunReport;
		expect(mutReport.allKilled).toBe(true);
		expect(mutReport.totalMutants).toBe(19);
		expect(mutReport.killedMutants).toBe(19);
		expect(mutReport.survivingMutants).toBe(0);
		expect(mutReport.taxonomy.observationPayload).toEqual({ total: 17, killed: 17 });
		expect(mutReport.taxonomy.geometryExport).toEqual({ total: 2, killed: 2 });
		expect(mutReport.taxonomy.runtimeSource.countInStage1bPackage).toBe(0);
		expect(mutReport.taxonomy.runtimeSource.coordinatorStage1aPackageCount).toBe(12);
		expect(mutReport.taxonomy.runtimeSource.coordinatorCustody).toBe(true);
		for (const res of mutReport.results) {
			expect(res.killed, `Mutant ${res.id} survived`).toBe(true);
			expect(res.failedCheckIds).toContain(res.expectedFailedCheck);
		}
	});

	it('discriminates live negative controls across geometry, emitters, cuts and ABA currency', async () => {
		// 1. L0 drop-lid removes ceiling triangles on sealed-room
		const sealedSpec = STAGE1B_SCENES.find((s) => s.id === 'sealed-room')!;
		const cleanSealed = await evaluateStage1bScene(sealedSpec);
		const droppedLid = await evaluateStage1bScene(sealedSpec, { exportFault: 'drop-lid' });
		expect(droppedLid.exported.triangles.count).toBeLessThan(cleanSealed.exported.triangles.count);

		// 2. Rect emitter winding swap flips normal sign
		const rectA: RectEmitter = { kind: 'rect', center: [0, 1, 0], u: [1, 0, 0], v: [0, 0, 1] };
		const rectB: RectEmitter = { kind: 'rect', center: [0, 1, 0], u: [0, 0, 1], v: [1, 0, 0] };
		const nA = emitterNormal(rectA);
		const nB = emitterNormal(rectB);
		expect(nA[0] * nB[0] + nA[1] * nB[1] + nA[2] * nB[2]).toBeCloseTo(-1, 12);

		// 3. Exchange-breaking sheet T on SQTQ splits maximal Q run vs exchange-preserving T
		const cutBreak = evaluatePathWordCut(parseUniformPathWord('SQTQ', true));
		const cutPres = evaluatePathWordCut(parseUniformPathWord('SQTQ', false));
		expect(cutBreak.reverseScoredLightIndices.q).toEqual([3, 1]);
		expect(cutPres.reverseScoredLightIndices.q).toEqual([3]);

		// 4. ABA content-digest equality never confers install currency
		const snapA1 = makeSnapshot({
			epoch: { project: 'p', source: 1, assets: 1, acceptance: 1 },
			acceptedRevision: { projectId: 'p', revisionId: 'rev-1' },
			contentDigests: [{ key: 'world', digest: 'sha256:same' }],
		});
		const snapA2 = makeSnapshot({
			epoch: { project: 'p', source: 3, assets: 1, acceptance: 3 },
			acceptedRevision: { projectId: 'p', revisionId: 'rev-3' },
			contentDigests: [{ key: 'world', digest: 'sha256:same' }],
		});
		expect(sameSnapshotContentDigests(snapA1, snapA2)).toBe(true);
		expect(sameSnapshotCurrency(snapA1, snapA2)).toBe(false);
	});
});
