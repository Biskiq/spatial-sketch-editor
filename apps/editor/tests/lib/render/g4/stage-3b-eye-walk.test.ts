/** G4 Stage 3b · state-gated eye walk, W3 word sweep and explicit route selection. */
import { diffuseResponseFamily } from '$lib/render/g4/response-eval';
import { describe, expect, it } from 'vitest';
import {
	evaluateEyeWalkWord,
	resolveEyeDiffuseRoute,
	resolveEyeEstimatorAvailability,
	sheetTransmissionAdmittedByExchange,
	sheetTransmissionSetsExchangeGap,
	stepEyeWalk,
	tokensLightToEyeFromWord,
	validateEyeWalkVertex,
	validateEyeWordOptions,
} from '$lib/render/g4/eye-walk';
import {
	evaluatePathWordCut,
	parseUniformPathWord,
	INITIAL_EYE_WALK_STATE,
} from '$lib/render/g4/reverse-cut';
import {
	BLACK_SHADING,
	CHARLIE_SHADING,
	COUPLED_SHADING,
	LAMBERT_SHADING,
} from './stage-3b-fixtures';

const W3_WORDS = [
	'SQ',
	'SQQ',
	'SQS',
	'SQSQ',
	'SQSQS',
	'SQSQQ',
	'SQSQSQ',
	'SUQ',
	'SQU',
	'SUU',
	'SQTQ',
	'QSQ',
	'S',
	'T',
	'TT',
] as const;

describe('G4 Stage 3b state-gated eye walk', () => {
	it('keeps allowQ/gap transitions aligned with the Stage 1 reverse cut', () => {
		const initial = stepEyeWalk(INITIAL_EYE_WALK_STATE, { kind: 'identity' });
		expect(initial.scoreQ).toBe(false);
		expect(initial.scoreU).toBe(false);
		expect(initial.stateAfter).toEqual({ allowQ: true, gap: false });

		const preserved = stepEyeWalk({ allowQ: false, gap: true }, { kind: 'identity' });
		expect(preserved.stateAfter).toEqual({ allowQ: false, gap: true });

		const sheetBreak = stepEyeWalk(
			{ allowQ: false, gap: false },
			{ kind: 'sheet-transmission', breaksExchange: true },
		);
		expect(sheetBreak.stateAfter).toEqual({ allowQ: false, gap: true });
		const sheetUnit = stepEyeWalk(
			{ allowQ: false, gap: true },
			{ kind: 'sheet-transmission', breaksExchange: false },
		);
		expect(sheetUnit.stateAfter).toEqual({ allowQ: false, gap: true });

		const qScore = stepEyeWalk(
			{ allowQ: false, gap: true },
			{ kind: 'surface', hasQ: true, hasU: false, continuation: 'Q' },
		);
		expect(qScore.scoreQ).toBe(true);
		expect(qScore.stateAfter).toEqual({ allowQ: false, gap: false });
		const qClosed = stepEyeWalk(
			{ allowQ: false, gap: false },
			{ kind: 'surface', hasQ: true, hasU: false, continuation: 'Q' },
		);
		expect(qClosed.scoreQ).toBe(false);

		const sReopens = stepEyeWalk(
			{ allowQ: false, gap: true },
			{ kind: 'surface', hasQ: true, hasU: false, continuation: 'S' },
		);
		expect(sReopens.scoreQ).toBe(true);
		expect(sReopens.stateAfter).toEqual({ allowQ: true, gap: false });

		const uScores = stepEyeWalk(
			{ allowQ: false, gap: false },
			{ kind: 'surface', hasQ: false, hasU: true, continuation: 'U' },
		);
		expect(uScores.scoreU).toBe(true);
		expect(uScores.scoreQ).toBe(false);
		expect(uScores.stateAfter).toEqual({ allowQ: true, gap: false });

		const end = stepEyeWalk(
			{ allowQ: true, gap: true },
			{ kind: 'surface', hasQ: false, hasU: false, continuation: 'end' },
		);
		expect(end.stateAfter).toEqual({ allowQ: false, gap: false });
	});

	it('evaluates the full W3 word sweep identically to the Stage 1 reverse cut', () => {
		for (const word of W3_WORDS) {
			for (const breaksExchange of [true, false]) {
				const eye = evaluateEyeWalkWord(word, { sheetBreaksExchange: breaksExchange });
				const stage1 = evaluatePathWordCut(parseUniformPathWord(word, breaksExchange));
				expect(eye.scoredLightIndices).toEqual(stage1.reverseScoredLightIndices);
			}
		}
		expect(
			evaluateEyeWalkWord('SQTQ', { sheetBreaksExchange: true }).scoredLightIndices,
		).toEqual({ q: [3, 1], u: [] });
		expect(
			evaluateEyeWalkWord('SQTQ', { sheetBreaksExchange: false }).scoredLightIndices,
		).toEqual({ q: [3], u: [] });
		expect(evaluateEyeWalkWord('SUQ').scoredLightIndices).toEqual({ q: [2], u: [1] });
		expect(evaluateEyeWalkWord('SQU').scoredLightIndices).toEqual({ q: [1], u: [2] });
		expect(evaluateEyeWalkWord('SUU').scoredLightIndices).toEqual({ q: [], u: [2, 1] });
		expect(evaluateEyeWalkWord('SQSQSQ').scoredLightIndices).toEqual({
			q: [5, 3, 1],
			u: [],
		});
	});

	it('preserves state and scored positions when C connectors are inserted at every position', () => {
		for (const word of W3_WORDS) {
			const base = evaluateEyeWalkWord(word);
			for (let position = 0; position <= word.length; position++) {
				const connected = `${word.slice(0, position)}C${word.slice(position)}`;
				const result = evaluateEyeWalkWord(connected);
				const mapIndex = (index: number) => (index < position ? index : index + 1);
				expect(result.scoredLightIndices).toEqual({
					q: base.scoredLightIndices.q.map(mapIndex),
					u: base.scoredLightIndices.u.map(mapIndex),
				});
				expect(result.state).toEqual(base.state);
				expect(result.steps).toHaveLength(word.length + 1);
				for (const step of result.steps) {
					if (step.letter === 'C') {
						expect(step.scoreQ).toBe(false);
						expect(step.scoreU).toBe(false);
						expect(step.stateAfter).toEqual(step.stateBefore);
					}
				}
			}
		}
	});

	it('switches exchange link admission and traversal gap through the shared sheet policy predicates', () => {
		for (const policy of ['stage3a-d1-reject-all', 'unit-sheet-admitted'] as const) {
			for (const physicalBreak of [false, true]) {
				const admitted = sheetTransmissionAdmittedByExchange(policy, physicalBreak);
				const gap = sheetTransmissionSetsExchangeGap(policy, physicalBreak);
				expect(gap).toBe(!admitted);
				const tokens = tokensLightToEyeFromWord('T', {
					exchangePolicy: policy,
					unitTransmission: !physicalBreak,
				});
				expect(tokens[0]).toEqual({ letter: 'T', breaksExchange: gap });
				const eye = evaluateEyeWalkWord('T', {
					exchangePolicy: policy,
					unitTransmission: !physicalBreak,
				});
				expect(eye.steps[0]!.stateAfter.gap).toBe(gap);
			}
		}
		expect(sheetTransmissionAdmittedByExchange('stage3a-d1-reject-all', false)).toBe(false);
		expect(sheetTransmissionAdmittedByExchange('unit-sheet-admitted', false)).toBe(true);
		expect(sheetTransmissionAdmittedByExchange('unit-sheet-admitted', true)).toBe(false);
		expect(
			evaluateEyeWalkWord('SQTQ', {
				exchangePolicy: 'unit-sheet-admitted',
				unitTransmission: true,
			}).scoredLightIndices,
		).toEqual({ q: [3], u: [] });
		expect(
			evaluateEyeWalkWord('SQTQ', {
				exchangePolicy: 'unit-sheet-admitted',
				unitTransmission: false,
			}).scoredLightIndices,
		).toEqual({ q: [3, 1], u: [] });
	});

	it('routes lambert to Q when retained and to explicit U with fallback labels, and coupled/charlie to U', () => {
		const routeInput = (
			policy: 'gated-hybrid' | 'full-explicit' | 'g3-only-fallback',
			shading: import('$lib/render/optics/types').SurfaceShading,
			qAvailable: boolean,
			uAvailable: boolean,
			qFailureReason?: string,
		) => ({
			policy,
			shading,
			qAvailable,
			...(qFailureReason ? { qFailureReason } : {}),
			uAvailable: () => uAvailable,
		});
		expect(diffuseResponseFamily(LAMBERT_SHADING)).toBe('lambert-uncoupled');
		expect(diffuseResponseFamily(COUPLED_SHADING)).toBe('coupled-dielectric-diffuse');
		expect(diffuseResponseFamily(CHARLIE_SHADING)).toBe('charlie-sheen-layered');
		expect(diffuseResponseFamily(BLACK_SHADING)).toBeNull();
		// Production cloth: D1 takes its base as black, but its sheen still answers to light.
		expect(diffuseResponseFamily({ ...CHARLIE_SHADING, rho: [0, 0, 0] })).toBe(
			'charlie-sheen-layered',
		);

		expect(resolveEyeDiffuseRoute(routeInput('gated-hybrid', LAMBERT_SHADING, true, true))).toEqual({
			kind: 'Q',
			family: 'lambert-uncoupled',
		});
		expect(
			resolveEyeDiffuseRoute({
				...routeInput('gated-hybrid', LAMBERT_SHADING, true, true),
				qStateEligible: false,
			}),
		).toEqual({
			kind: 'gated-out',
			family: 'lambert-uncoupled',
			reason: 'q-prefix-closed',
		});
		expect(
			resolveEyeDiffuseRoute({
				...routeInput('gated-hybrid', LAMBERT_SHADING, true, false),
				qStateEligible: false,
			}),
		).toEqual({
			kind: 'gated-out',
			family: 'lambert-uncoupled',
			reason: 'q-prefix-closed',
		});
		expect(
			resolveEyeDiffuseRoute(
				routeInput('gated-hybrid', LAMBERT_SHADING, false, true, 'q-readback-off'),
			),
		).toEqual({
			kind: 'U',
			family: 'lambert-uncoupled',
			explicitFallback: true,
			reason: 'q-readback-off',
		});
		expect(
			resolveEyeDiffuseRoute(
				routeInput('gated-hybrid', LAMBERT_SHADING, false, false, 'q-readback-off'),
			),
		).toEqual({
			kind: 'withheld',
			family: 'lambert-uncoupled',
			reason: 'q-readback-off',
		});
		expect(resolveEyeDiffuseRoute(routeInput('gated-hybrid', COUPLED_SHADING, true, true))).toEqual({
			kind: 'U',
			family: 'coupled-dielectric-diffuse',
			explicitFallback: false,
			reason: null,
		});
		expect(
			resolveEyeDiffuseRoute(routeInput('gated-hybrid', CHARLIE_SHADING, true, false)),
		).toEqual({
			kind: 'withheld',
			family: 'charlie-sheen-layered',
			reason: 'u-response-unavailable',
		});
		expect(resolveEyeDiffuseRoute(routeInput('full-explicit', LAMBERT_SHADING, true, true))).toEqual({
			kind: 'U',
			family: 'lambert-uncoupled',
			explicitFallback: true,
			reason: 'full-explicit-mode',
		});
		expect(
			resolveEyeDiffuseRoute(routeInput('full-explicit', LAMBERT_SHADING, true, false)),
		).toEqual({
			kind: 'withheld',
			family: 'lambert-uncoupled',
			reason: 'u-response-unavailable',
		});
		expect(
			resolveEyeDiffuseRoute(routeInput('g3-only-fallback', LAMBERT_SHADING, true, true)),
		).toEqual({
			kind: 'withheld',
			family: 'lambert-uncoupled',
			reason: 'g3-only-fallback',
		});
		expect(resolveEyeDiffuseRoute(routeInput('gated-hybrid', BLACK_SHADING, true, true))).toEqual({
			kind: 'no-diffuse',
		});
		const partialMetal = { ...LAMBERT_SHADING, metalness: 0.6 };
		expect(resolveEyeDiffuseRoute(routeInput('gated-hybrid', partialMetal, true, true))).toEqual({
			kind: 'Q',
			family: 'lambert-uncoupled',
		});
		const invalid = { ...LAMBERT_SHADING, metalness: 1.6 };
		expect(resolveEyeDiffuseRoute(routeInput('gated-hybrid', invalid, true, true))).toEqual({
			kind: 'withheld',
			family: null,
			reason: 'unsupported-response-family',
		});
		expect(
			resolveEyeEstimatorAvailability({ hasQProvider: true, hasUStore: true }),
		).toEqual({ mode: 'gated-hybrid', labels: [], reason: null });
		expect(
			resolveEyeEstimatorAvailability({ hasQProvider: true, hasUStore: false }),
		).toMatchObject({ mode: 'gated-hybrid', labels: ['explicit-u-store-absent'] });
		expect(
			resolveEyeEstimatorAvailability({ hasQProvider: false, hasUStore: true }),
		).toMatchObject({ mode: 'full-explicit', labels: ['explicit-u-only'], reason: 'q-provider-absent' });
		expect(
			resolveEyeEstimatorAvailability({ hasQProvider: false, hasUStore: false }),
		).toMatchObject({
			mode: 'g3-only-fallback',
			labels: ['g3-only-fallback', 'caustic-omitted'],
			reason: 'caustic-input-absent',
		});
	});

	it('validates eye vertices and word options fail-closed', () => {
		const invalidVertex = validateEyeWalkVertex({
			kind: 'surface',
			hasQ: 'yes',
			hasU: false,
			continuation: 'Q',
		});
		expect(invalidVertex.ok).toBe(false);
		if (!invalidVertex.ok)
			expect(invalidVertex.issues.map((entry) => entry.code)).toContain('invalid-q-flag');
		expect(validateEyeWalkVertex({ kind: 'unknown' }).ok).toBe(false);
		expect(validateEyeWalkVertex({ kind: 'sheet-transmission', breaksExchange: 1 }).ok).toBe(false);
		const badPolicy = validateEyeWordOptions({ exchangePolicy: 'bad' as never });
		expect(badPolicy.ok).toBe(false);
		if (!badPolicy.ok)
			expect(badPolicy.issues.map((entry) => entry.code)).toContain('unknown-exchange-policy');
		expect(validateEyeWordOptions({ sheetBreaksExchange: 'yes' as never }).ok).toBe(false);
	});
});
