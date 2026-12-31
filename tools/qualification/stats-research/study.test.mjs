import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	studyAdversarial,
	studyAllocation,
	studyCrn,
	studyEquivalenceVsDifference,
	studyFutility,
	studySequentialDifference,
} from './study.mjs';

test('sequential difference study proves valid spending controls Type-I <= 0.05 while naive peeking breaks it', () => {
	const res = studySequentialDifference({ trials: 1500, seed: 101 });
	assert.equal(res.obfUnionAlphaSum, 0.05);
	// Naive peeking breaks 5% Type-I badly (>10%)
	assert.ok(res.nullH0_mu0['naive-peek'].rejectRate > 0.1);
	// Strictly valid union-bound spending & known-sigma CS hold Type-I <= 0.055 under H0
	assert.ok(res.nullH0_mu0['bonferroni-5'].rejectRate < 0.055);
	assert.ok(res.nullH0_mu0['obf-union-5'].rejectRate < 0.055);
	assert.ok(res.nullH0_mu0['known-sigma-cs'].rejectRate < 0.055);
	// Bounded unknown-variance empirical-Bernstein CS holds Type-I strictly <= 0.05 under H0
	assert.ok(res.boundedUnknownVarEbCs_nullP05.rejectRate <= 0.05);
	assert.ok(res.boundedUnknownVarEbCs_shiftP085.rejectRate > 0.95);
	// On a large defect (1 sigma), valid sequential rules save > 60% of samples
	assert.ok(res.largeDefect_mu10['bonferroni-5'].savingVsFixedPct > 60);
	assert.ok(res.largeDefect_mu10['obf-union-5'].savingVsFixedPct > 55);
});

test('equivalence testing distinguishes boundary false-equivalence control from difference testing', () => {
	const res = studyEquivalenceVsDifference({ trials: 1500, seed: 151 });
	assert.ok(res.boundaryH0_muEqTau.spentEquivRate <= 0.06);
	assert.ok(res.boundaryH0_muEqTau.naivePeekEquivRate >= res.boundaryH0_muEqTau.fixedEquivRate);
	assert.ok(res.trueEquiv_mu0.spentEquivRate > 0.95);
	assert.ok(res.trueEquiv_mu0.spentMeanSamples < 128);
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
	assert.match(res.scope, /NOT shared forward photons/);
	assert.ok(res.neymanResolvedFraction > res.uniformResolvedFraction);
	assert.ok(res.worstHalfWidthReductionFactor > 1.3);
});

test('CRN variance reduction scales as 1/(1-rho)', () => {
	const res = studyCrn({ trials: 1500, seed: 404 });
	assert.ok(res.rho_0.empiricalSpeedup > 0.8 && res.rho_0.empiricalSpeedup < 1.25);
	assert.ok(res['rho_0.95'].empiricalSpeedup > 14);
	assert.ok(res['rho_0.99'].empiricalSpeedup > 70);
});

test('adversarial controls prove rare-spike naive-t failure and synthetic shared-batch coverage dispersion', () => {
	const res = studyAdversarial({ trials: 800, seed: 505 });
	assert.ok(res.rareSpike_0p3pct.naiveTFalsePassRate > 0.65);
	assert.equal(res.rareSpike_0p3pct.empiricalBernsteinFalsePassRate, 0);
	assert.ok(
		res.syntheticEquicorrelatedHoldoutModel_m40_rho07.correlatedSensorsBelow90PctRate >
			res.syntheticEquicorrelatedHoldoutModel_m40_rho07.independentSensorsBelow90PctRate * 2,
	);
});
