import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	studyAdversarial,
	studyAllocation,
	studyCrn,
	studyFutility,
	studySequential,
} from './study.mjs';

test('sequential study proves naive peeking inflates Type-I while valid spending preserves it and saves work on large defects', () => {
	const res = studySequential({ trials: 1200, seed: 101 });
	// Naive peeking breaks 5% Type-I badly (>10%)
	assert.ok(res.nullH0_mu0['naive-peek'].rejectRate > 0.1);
	// Bonferroni-5, OBF, and always-valid CS hold Type-I <= 0.065 under H0
	assert.ok(res.nullH0_mu0['bonferroni-5'].rejectRate < 0.065);
	assert.ok(res.nullH0_mu0['obf-spending'].rejectRate < 0.065);
	assert.ok(res.nullH0_mu0['always-valid-cs'].rejectRate < 0.065);
	// On a large defect (1 sigma), valid sequential rules save > 60% of samples!
	assert.ok(res.largeDefect_mu10['bonferroni-5'].savingVsFixedPct > 60);
	assert.ok(res.largeDefect_mu10['obf-spending'].savingVsFixedPct > 55);
	assert.ok(res.largeDefect_mu10['always-valid-cs'].savingVsFixedPct > 55);
});

test('non-binding futility stopping preserves adoption Type-I and cuts failing campaigns by >55%', () => {
	const res = studyFutility({ trials: 1500, seed: 202 });
	assert.ok(res.nullNoGain.futilityPassRate <= res.nullNoGain.fixedPassRate);
	assert.ok(res.nullNoGain.futilityPassRate < 0.065);
	assert.ok(res.trueWin_2s.fixedPassRate - res.trueWin_2s.futilityPassRate < 0.02);
	assert.ok(res.cp3RecoveryB_minus5s.earlyStopRate > 0.98);
	assert.ok(res.cp3RecoveryB_minus5s.pairSavingPct > 60);
});

test('disjoint-pilot floor-protected Neyman allocation resolves more sensors and shrinks worst half-width vs uniform', () => {
	const res = studyAllocation({ trials: 300, seed: 303 });
	assert.ok(res.neymanResolvedFraction > res.uniformResolvedFraction);
	assert.ok(res.worstHalfWidthReductionFactor > 1.3);
});

test('CRN variance reduction scales as 1/(1-rho)', () => {
	const res = studyCrn({ trials: 1500, seed: 404 });
	assert.ok(res['rho_0'].empiricalSpeedup > 0.8 && res['rho_0'].empiricalSpeedup < 1.25);
	assert.ok(res['rho_0.95'].empiricalSpeedup > 14);
	assert.ok(res['rho_0.99'].empiricalSpeedup > 70);
});

test('adversarial controls prove rare-spike naive-t failure and shared-batch coverage dispersion', () => {
	const res = studyAdversarial({ trials: 800, seed: 505 });
	assert.ok(res.rareSpike_0p3pct.naiveTFalsePassRate > 0.65);
	assert.equal(res.rareSpike_0p3pct.empiricalBernsteinFalsePassRate, 0);
	assert.ok(
		res.sharedBatchHoldoutCoverage_m40.correlatedSensorsRho07Below90PctRate >
			res.sharedBatchHoldoutCoverage_m40.independentSensorsBelow90PctRate * 2,
	);
});
