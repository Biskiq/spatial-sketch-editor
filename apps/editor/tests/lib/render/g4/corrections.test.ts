import { describe, expect, it } from 'vitest';

import {
	advanceForwardPhoton,
	initialForwardState,
	mixedSpecularContinuationFactor,
	reverseMixedReceiverEligibility,
	stepEyeWalk,
	walkEyeLetters,
} from '$lib/render/g4/path';
import {
	planInvalidation,
	validateDependencyProof,
	type DependencyProof,
} from '$lib/render/g4/lifetime';
import {
	admitRootTransaction,
	admitRootTransactions,
	validateRootTransaction,
	type RootDescendant,
	type RootTransaction,
} from '$lib/render/g4/source';
import {
	evaluateUReceiver,
	uReceiverSupport,
	validateUReceiverQuery,
	validateUReceiverStore,
	type UExactEvent,
	type UReceiverQuery,
	type UReceiverStore,
	type UReceiverSupport,
} from '$lib/render/g4/u-receiver';
import {
	CPU_MEMORY_CEILING_BYTES,
	GPU_MEMORY_CEILING_BYTES,
	MIB,
	admitSimultaneousAllocation,
	evaluateAllocationPlan,
	validateAllocationPlan,
	validateSharedHeadroom,
	type AllocationEntry,
	type AllocationPlan,
} from '$lib/render/g4/allocation';
import {
	copyBytes,
	createBytePayload,
	readBytePayload,
	sameBytePayload,
	validateBytePayload,
} from '$lib/render/g4/payload';
import { freezeContract } from '$lib/render/g4/contract';
import {
	fullCoverage,
	radianceUnits,
	rgbSpectral,
	surfaceAddress,
} from './g4-test-fixtures';

describe('G4 correction: mixed receiver continuation and identity connector C', () => {
	it('scores focused illumination once and independently redirects specular transport', () => {
		let state = initialForwardState('history-focus');
		const incomingS = advanceForwardPhoton(state, { kind: 'pure-specular' });
		expect(incomingS.ok).toBe(true);
		if (!incomingS.ok) return;
		state = incomingS.value.state;
		expect(state).toMatchObject({ hasSpecular: true, bounce: 1, alive: true });

		const mixed = advanceForwardPhoton(state, {
			kind: 'mixed-arrival',
			eventId: 'ev-focused',
			selected: 'S',
			incidentScore: 2.5,
			measure: 'mass',
		});
		expect(mixed.ok).toBe(true);
		if (!mixed.ok) return;
		expect(mixed.value.deposits).toEqual([
			{
				historyId: 'history-focus',
				eventId: 'ev-focused',
				kind: 'incident-power',
				incidentScore: 2.5,
				measure: 'mass',
			},
		]);
		expect(mixed.value.state).toMatchObject({
			alive: true,
			hasSpecular: true,
			bounce: 2,
			endReason: null,
			scoredEventIds: ['ev-focused'],
		});
		state = mixed.value.state;

		// The selected S lobe continues toward a second receiver without rescoring the first event.
		const redirect = advanceForwardPhoton(state, { kind: 'pure-specular' });
		expect(redirect.ok).toBe(true);
		if (!redirect.ok) return;
		expect(redirect.value.deposits).toEqual([]);
		expect(redirect.value.state.bounce).toBe(3);
		const second = advanceForwardPhoton(redirect.value.state, {
			kind: 'receiver-arrival',
			eventId: 'ev-redirected',
			incidentScore: 1.25,
			measure: 'mass',
		});
		expect(second.ok).toBe(true);
		if (!second.ok) return;
		expect(second.value.deposits).toEqual([
			{
				historyId: 'history-focus#after:ev-focused',
				eventId: 'ev-redirected',
				kind: 'incident-power',
				incidentScore: 1.25,
				measure: 'mass',
			},
		]);
		expect(second.value.state).toMatchObject({
			alive: false,
			endReason: 'scored-arrival',
			bounce: 4,
			scoredEventIds: ['ev-focused', 'ev-redirected'],
		});
		// Exclusive accounting: only the selected S branch continues; duplicates are rejected.
		const duplicate = advanceForwardPhoton(state, {
			kind: 'mixed-arrival',
			eventId: 'ev-focused',
			selected: 'S',
			incidentScore: 2.5,
			measure: 'mass',
		});
		expect(duplicate.ok).toBe(false);
		if (!duplicate.ok) expect(duplicate.issues.map((e) => e.code)).toContain('duplicate-event-scoring');
		const nonS = advanceForwardPhoton(state, {
			kind: 'mixed-arrival',
			eventId: 'ev-ended',
			selected: 'Q',
			incidentScore: 0.75,
			measure: 'density',
		});
		expect(nonS.ok).toBe(true);
		if (nonS.ok) {
			expect(nonS.value.deposits).toHaveLength(1);
			expect(nonS.value.state).toMatchObject({ alive: false, endReason: 'scored-arrival' });
		}
	});

	it('preserves proposal weighting denominators and C connector reverse eye state', () => {
		expect(mixedSpecularContinuationFactor(0.4, 0.5, { kind: 's-only-proposal', qS: 0.2 })).toEqual({
			ok: true,
			value: 1,
		});
		expect(mixedSpecularContinuationFactor(0.4, 0.5, { kind: 'full-mixture', q: 0.4 })).toEqual({
			ok: true,
			value: 0.5,
		});
		expect(
			mixedSpecularContinuationFactor(0.4, 0.5, {
				kind: 'label-after-direction',
				q: 0.4,
				pS: 0.5,
			}),
		).toEqual({ ok: true, value: 1 });
		expect(
			mixedSpecularContinuationFactor(0.4, 0.5, { kind: 'resample-until-S' } as never).ok,
		).toBe(false);

		const closed = { allowQ: false, gap: true } as const;
		expect(stepEyeWalk(closed, 'C')).toEqual({
			state: { allowQ: false, gap: true },
			scoreQ: false,
			scoreU: false,
		});
		expect(walkEyeLetters(['Q', 'C', 'Q']).steps.map((s) => s.scoreQ)).toEqual([true, false, false]);
		expect(walkEyeLetters(['Q', 'C', 'S']).state).toEqual({ allowQ: true, gap: false });
		expect(reverseMixedReceiverEligibility(['Q', 'C']).mixedQScored).toBe(false);
		expect(reverseMixedReceiverEligibility(['T', 'C']).mixedQScored).toBe(true);
	});
});

describe('G4 correction: lifetime withholding and owner delegation', () => {
	it('withholds material-dependent artifacts until verified proof and delegates ordinary owners', () => {
		for (const change of ['roughness', 'ior', 'beer-absorption', 'lobe-composition'] as const) {
			const plan = planInvalidation(change);
			expect(plan.withheld.length).toBeGreaterThan(0);
			expect(plan.reusable).not.toContain('g4-field');
			expect(plan.invalidated).not.toContain('ordinary-render');
			const fieldDecision = plan.decisions.find((entry) => entry.artifact === 'g4-field')!;
			expect(fieldDecision.action).toBe('reuse-conditional');
			expect(fieldDecision.outcome).toBe('withheld');
			const ordinary = plan.decisions.filter((entry) => entry.artifact.startsWith('ordinary-'));
			expect(ordinary).toHaveLength(3);
			expect(ordinary.every((entry) => entry.outcome === 'delegated' && Boolean(entry.delegateTo))).toBe(true);
		}
		const base: DependencyProof = {
			change: 'roughness',
			artifact: 'g4-field',
			dependency: 'roughness-invariant-field-history',
			editId: 'edit-1',
			artifactKey: 'field-a',
			currentArtifactKey: 'field-a',
			verified: true,
		};
		expect(validateDependencyProof(base)).toEqual([]);
		const context = { editId: 'edit-1', artifactKeys: { 'g4-field': 'field-a' as const }, proofs: [base] };
		expect(planInvalidation('roughness', context).reusable).toContain('g4-field');
		// Same stored key but a different roughness edit cannot reuse the proof.
		expect(
			planInvalidation('roughness', { ...context, editId: 'edit-2' }).withheld,
		).toContain('g4-field');
		expect(
			planInvalidation('roughness', { artifactKeys: { 'g4-field': 'field-b' }, proofs: [base] }).withheld,
		).toContain('g4-field');
		expect(
			planInvalidation('roughness', {
				artifactKeys: { 'g4-field': 'field-a' },
				proofs: [{ ...base, verified: false as never }],
			}).withheld,
		).toContain('g4-field');
		expect(
			planInvalidation('roughness', {
				artifactKeys: { 'g4-field': 'field-a' },
				proofs: [{ ...base, change: 'ior' }],
			}).withheld,
		).toContain('g4-field');
		expect(
			planInvalidation('roughness', {
				artifactKeys: { 'g4-field': 'field-a' },
				proofs: [{ ...base, dependency: 'unrelated' }],
			}).withheld,
		).toContain('g4-field');
		// Unconditional reuse still exists only where independent of the material state.
		expect(planInvalidation('camera-or-exposure').reusable).toContain('g4-field');
		expect(planInvalidation('camera-or-exposure').invalidated).toContain('g4-u');
		expect(planInvalidation('gain-only').reusable).not.toContain('g4-u');
		expect(planInvalidation('gain-only').withheld).toContain('g4-u');
		expect(
			planInvalidation('gain-only', { ...context, artifactKeys: { 'g4-u': 'u-a' }, proofs: [{ ...base, 			artifact: 'g4-u', change: 'gain-only', dependency: 'existing-positive-u-channel', artifactKey: 'u-a', currentArtifactKey: 'u-a' }] }).reusable,
		).toContain('g4-u');
		// Ordinary owners receive geometry invalidation instead of G4 preserving them.
		const geometry = planInvalidation('geometry');
		expect(geometry.reusable).not.toContain('ordinary-render');
		expect(geometry.delegated).toEqual(
			expect.arrayContaining(['ordinary-render', 'ordinary-shadow', 'ordinary-cache']),
		);
	});
});

describe('G4 correction: root ancestry and closure negative controls', () => {
	const descendant = (overrides: Partial<RootDescendant> = {}): RootDescendant => {
		const event = overrides.event ?? 'launch';
		const specularEvent =
			event === 'specular' || event === 'transmission' || event === 'sheet-reflection';
		return {
			historyId: 'h-launch',
			parentHistoryId: null,
			lane: 0,
			splitAncestry: [],
			expectedChildCount: 0,
			bounce: 0,
			event: 'launch',
			measure: 'mass',
			mediumStack: [],
			throughput: [1, 1, 1],
			prefixFlags: {
				hasSpecular: specularEvent,
				hasDiffuse: event === 'diffuse',
				exchangeGap: false,
			},
			status: 'continuing',
			outcome: null,
			...overrides,
		};
	};
	const root = (overrides: Partial<RootTransaction> = {}): RootTransaction => ({
		identityVersion: 1,
		sourceId: 's1',
		replicateId: 'r1',
		designEpoch: 'design-1',
		randomizationId: 'rand-r1',
		ordinal: 0,
		proposalId: 'prop-1',
		snapshotKey: 'snap-1',
		sequenceId: 'seq-1',
		status: 'complete',
		complete: true,
		descendants: [
			descendant({ expectedChildCount: 1 }),
			descendant({
				historyId: 'h-leaf',
				parentHistoryId: 'h-launch',
				lane: 1,
				splitAncestry: [0],
				bounce: 1,
				event: 'specular',
				status: 'terminal',
				outcome: 'miss',
			}),
		],
		sink: [{ eventId: 'ev-miss', kind: 'miss', historyId: 'h-leaf', spectral: { kind: 'rgb' }, scoreWeight: 0 }],
		...overrides,
	});

	it('rejects closed-parent children, wrong continuing sinks and keeps incident multiplicities distinct', () => {
		const childOfTerminal = root({
			descendants: [
				descendant({ expectedChildCount: 1 }),
				descendant({
					historyId: 'h-leaf',
					parentHistoryId: 'h-launch',
					lane: 1,
					splitAncestry: [0],
					bounce: 1,
					event: 'specular',
					status: 'terminal',
					outcome: 'miss',
				}),
				descendant({
					historyId: 'h-late',
					parentHistoryId: 'h-leaf',
					lane: 2,
					splitAncestry: [0, 0],
					bounce: 2,
					event: 'specular',
					status: 'terminal',
					outcome: 'miss',
				}),
			],
			sink: [
				{ eventId: 'ev-miss', kind: 'miss', historyId: 'h-leaf', spectral: { kind: 'rgb' }, scoreWeight: 0 },
				{ eventId: 'ev-late', kind: 'miss', historyId: 'h-late', spectral: { kind: 'rgb' }, scoreWeight: 0 },
			],
		});
		expect(validateRootTransaction(childOfTerminal).map((e) => e.code)).toContain('parent-not-continuing');
		const continuingMiss = root({
			descendants: [
				descendant({ expectedChildCount: 1 }),
				descendant({
					historyId: 'h-leaf',
					parentHistoryId: 'h-launch',
					lane: 1,
					splitAncestry: [0],
					bounce: 1,
					event: 'specular',
					status: 'terminal',
					outcome: 'miss',
				}),
			],
			sink: [
				{ eventId: 'ev-launch', kind: 'miss', historyId: 'h-launch', spectral: { kind: 'rgb' }, scoreWeight: 0 },
				{ eventId: 'ev-miss', kind: 'miss', historyId: 'h-leaf', spectral: { kind: 'rgb' }, scoreWeight: 0 },
			],
		});
		expect(validateRootTransaction(continuingMiss).map((e) => e.code)).toContain('continuing-terminal-sink');

		const multipleIncidents = root({
			descendants: [
				descendant({ expectedChildCount: 1 }),
				descendant({
					historyId: 'h-mixed',
					parentHistoryId: 'h-launch',
					lane: 1,
					splitAncestry: [0],
					expectedChildCount: 1,
					bounce: 1,
					event: 'specular',
					status: 'continuing',
				}),
				descendant({
					historyId: 'h-end',
					parentHistoryId: 'h-mixed',
					lane: 2,
					splitAncestry: [0, 0],
					bounce: 2,
					event: 'specular',
					status: 'terminal',
					outcome: 'incident',
				}),
			],
			sink: [
				{
					eventId: 'ev-one',
					kind: 'incident',
					historyId: 'h-mixed',
					address: surfaceAddress(),
					incomingDirection: [0, 0, 1],
					spectral: { kind: 'rgb' },
					scoreWeight: 1,
				},
				{
					eventId: 'ev-two',
					kind: 'incident',
					historyId: 'h-end',
					address: surfaceAddress(),
					incomingDirection: [0, 0, 1],
					spectral: { kind: 'rgb' },
					scoreWeight: 1,
				},
			],
		});
		expect(validateRootTransaction(multipleIncidents)).toEqual([]);
		expect(admitRootTransaction(multipleIncidents)).toMatchObject({ admitted: true });
		const duplicateScoring = { ...multipleIncidents, sink: [...multipleIncidents.sink, { ...multipleIncidents.sink[0]!, eventId: 'ev-other' }] };
		expect(validateRootTransaction(duplicateScoring).map((e) => e.code)).toContain('multiple-incident-sinks');
		const duplicateEventId = { ...multipleIncidents, sink: [multipleIncidents.sink[0]!, { ...multipleIncidents.sink[1]!, eventId: 'ev-one' }] };
		expect(validateRootTransaction(duplicateEventId).map((e) => e.code)).toContain('duplicate-event-id');
		// Cancelled and incomplete roots never enter normalization; duplicates admit once.
		const cancelled = root({
			status: 'cancelled',
			complete: false,
			descendants: [
				descendant({ expectedChildCount: 1 }),
				descendant({
					historyId: 'h-cancel',
					parentHistoryId: 'h-launch',
					lane: 1,
					splitAncestry: [0],
					bounce: 1,
					event: 'terminated',
					status: 'cancelled',
					outcome: 'cancelled',
				}),
			],
			sink: [{ eventId: 'ev-cancel', kind: 'cancelled', historyId: 'h-cancel', spectral: { kind: 'rgb' }, scoreWeight: 0 }],
		});
		expect(validateRootTransaction(cancelled)).toEqual([]);
		const incomplete = root({ ordinal: 1, status: 'incomplete', complete: false, descendants: [descendant()], sink: [] });
		const admitted = admitRootTransactions([root(), root(), cancelled, incomplete]);
		expect(admitted.admitted).toHaveLength(1);
		expect(admitted.normalizationCounts).toEqual([
			{
				sourceId: 's1',
				replicateId: 'r1',
				snapshotKey: 'snap-1',
				designEpoch: 'design-1',
				randomizationId: 'rand-r1',
				sequenceId: 'seq-1',
				roots: 1,
				misses: 1,
			},
		]);
		expect('normalizationDenominator' in admitted).toBe(false);
	});

	it('rejects ordinary diffuse and straight-sheet prefixes while admitting sheet reflection', () => {
		const incidentSink = (historyId: string) => ({
			eventId: `ev-${historyId}`,
			kind: 'incident' as const,
			historyId,
			address: surfaceAddress(),
			incomingDirection: [0, 0, 1] as const,
			spectral: { kind: 'rgb' as const },
			scoreWeight: 1,
		});
		const ordinaryDiffuse = root({
			descendants: [
				descendant({ expectedChildCount: 1 }),
				descendant({
					historyId: 'h-diffuse',
					parentHistoryId: 'h-launch',
					lane: 1,
					splitAncestry: [0],
					expectedChildCount: 1,
					bounce: 1,
					event: 'diffuse',
					prefixFlags: { hasSpecular: false, hasDiffuse: true, exchangeGap: false },
					status: 'continuing',
				}),
				descendant({
					historyId: 'h-specular',
					parentHistoryId: 'h-diffuse',
					lane: 2,
					splitAncestry: [0, 0],
					expectedChildCount: 1,
					bounce: 2,
					event: 'specular',
					prefixFlags: { hasSpecular: true, hasDiffuse: true, exchangeGap: false },
					status: 'continuing',
				}),
				descendant({
					historyId: 'h-end',
					parentHistoryId: 'h-specular',
					lane: 3,
					splitAncestry: [0, 0, 0],
					bounce: 3,
					event: 'diffuse',
					prefixFlags: { hasSpecular: true, hasDiffuse: true, exchangeGap: false },
					status: 'terminal',
					outcome: 'incident',
				}),
			],
			sink: [incidentSink('h-end')],
		});
		expect(validateRootTransaction(ordinaryDiffuse).map((e) => e.code)).toContain(
			'incident-after-diffuse-prefix',
		);
		expect(admitRootTransaction(ordinaryDiffuse)).toMatchObject({ admitted: false });

		const straightSheet = root({
			descendants: [
				descendant({ expectedChildCount: 1 }),
				descendant({
					historyId: 'h-specular',
					parentHistoryId: 'h-launch',
					lane: 1,
					splitAncestry: [0],
					expectedChildCount: 1,
					bounce: 1,
					event: 'specular',
					prefixFlags: { hasSpecular: true, hasDiffuse: false, exchangeGap: false },
					status: 'continuing',
				}),
				descendant({
					historyId: 'h-sheet',
					parentHistoryId: 'h-specular',
					lane: 2,
					splitAncestry: [0, 0],
					bounce: 2,
					event: 'sheet-transmission',
					prefixFlags: { hasSpecular: true, hasDiffuse: false, exchangeGap: true },
					status: 'terminal',
					outcome: 'incident',
				}),
			],
			sink: [incidentSink('h-sheet')],
		});
		// S -> T -> incident (STQ / STU) is a valid first-arrival caustic deposit.
		expect(validateRootTransaction(straightSheet)).toEqual([]);
		expect(admitRootTransaction(straightSheet).admitted).toBe(true);

		// T -> incident without any prior S is ordinary, not caustic.
		const sheetOnly = root({
			descendants: [
				descendant({ expectedChildCount: 1 }),
				descendant({
					historyId: 'h-sheet',
					parentHistoryId: 'h-launch',
					lane: 1,
					splitAncestry: [0],
					bounce: 1,
					event: 'sheet-transmission',
					prefixFlags: { hasSpecular: false, hasDiffuse: false, exchangeGap: true },
					status: 'terminal',
					outcome: 'incident',
				}),
			],
			sink: [incidentSink('h-sheet')],
		});
		expect(validateRootTransaction(sheetOnly).map((e) => e.code)).toContain(
			'incident-without-specular-prefix',
		);

		const sheetReflection = root({
			descendants: [
				descendant({ expectedChildCount: 1 }),
				descendant({
					historyId: 'h-sheet',
					parentHistoryId: 'h-launch',
					lane: 1,
					splitAncestry: [0],
					bounce: 1,
					event: 'sheet-reflection',
					prefixFlags: { hasSpecular: true, hasDiffuse: false, exchangeGap: false },
					status: 'terminal',
					outcome: 'incident',
				}),
			],
			sink: [incidentSink('h-sheet')],
		});
		expect(validateRootTransaction(sheetReflection)).toEqual([]);
		expect(admitRootTransaction(sheetReflection)).toMatchObject({ admitted: true });
	});

	it('requires medium stacks, launch events, malformed refusal and expected split closure', () => {
		const missingStack = root({
			descendants: [
				descendant({ expectedChildCount: 1, mediumStack: undefined as never }),
				descendant({
					historyId: 'h-leaf',
					parentHistoryId: 'h-launch',
					lane: 1,
					splitAncestry: [0],
					bounce: 1,
					event: 'specular',
					status: 'terminal',
					outcome: 'miss',
				}),
			],
		});
		expect(validateRootTransaction(missingStack).map((e) => e.code)).toContain('missing-medium-stack');

		const launchSpecular = root({
			descendants: [
				descendant({ expectedChildCount: 1, event: 'specular' }),
				descendant({
					historyId: 'h-leaf',
					parentHistoryId: 'h-launch',
					lane: 1,
					splitAncestry: [0],
					bounce: 1,
					event: 'specular',
					status: 'terminal',
					outcome: 'miss',
				}),
			],
		});
		expect(validateRootTransaction(launchSpecular).map((e) => e.code)).toContain(
			'launch-event-mismatch',
		);
		const nonLaunchLaunch = root({
			descendants: [
				descendant({ expectedChildCount: 1 }),
				descendant({
					historyId: 'h-leaf',
					parentHistoryId: 'h-launch',
					lane: 1,
					splitAncestry: [0],
					bounce: 1,
					event: 'launch',
					status: 'terminal',
					outcome: 'miss',
				}),
			],
		});
		expect(validateRootTransaction(nonLaunchLaunch).map((e) => e.code)).toContain(
			'unexpected-launch-event',
		);

		const nullDescendant = { ...root(), descendants: [null] } as unknown as RootTransaction;
		expect(() => validateRootTransaction(nullDescendant)).not.toThrow();
		expect(validateRootTransaction(nullDescendant).map((e) => e.code)).toContain(
			'invalid-descendant',
		);
		const nullSink = { ...root(), sink: [null] } as unknown as RootTransaction;
		expect(() => validateRootTransaction(nullSink)).not.toThrow();
		expect(validateRootTransaction(nullSink).map((e) => e.code)).toContain('invalid-sink-event');
		const primitiveSink = { ...root(), sink: [42] } as unknown as RootTransaction;
		expect(() => validateRootTransaction(primitiveSink)).not.toThrow();
		expect(validateRootTransaction(primitiveSink).map((e) => e.code)).toContain(
			'invalid-sink-event',
		);
		expect(validateRootTransaction([]).map((e) => e.code)).toContain('missing-root-transaction');

		const omittedSplit = root({
			descendants: [
				descendant({ expectedChildCount: 2 }),
				descendant({
					historyId: 'h-leaf',
					parentHistoryId: 'h-launch',
					lane: 1,
					splitAncestry: [0],
					bounce: 1,
					event: 'specular',
					status: 'terminal',
					outcome: 'miss',
				}),
			],
		});
		const omittedCodes = validateRootTransaction(omittedSplit).map((e) => e.code);
		expect(omittedCodes).toEqual(
			expect.arrayContaining(['expected-child-count-mismatch', 'split-child-index-mismatch']),
		);
		const duplicateIndex = root({
			descendants: [
				descendant({ expectedChildCount: 2 }),
				descendant({
					historyId: 'h-a',
					parentHistoryId: 'h-launch',
					lane: 1,
					splitAncestry: [0],
					bounce: 1,
					event: 'specular',
					status: 'terminal',
					outcome: 'miss',
				}),
				descendant({
					historyId: 'h-b',
					parentHistoryId: 'h-launch',
					lane: 2,
					splitAncestry: [0],
					bounce: 1,
					event: 'diffuse',
					status: 'terminal',
					outcome: 'miss',
				}),
			],
			sink: [
				{ eventId: 'ev-a', kind: 'miss', historyId: 'h-a', spectral: { kind: 'rgb' }, scoreWeight: 0 },
				{ eventId: 'ev-b', kind: 'miss', historyId: 'h-b', spectral: { kind: 'rgb' }, scoreWeight: 0 },
			],
		});
		expect(validateRootTransaction(duplicateIndex).map((e) => e.code)).toContain(
			'split-child-index-mismatch',
		);
		const completeSplit = root({
			descendants: [
				descendant({ expectedChildCount: 2 }),
				descendant({
					historyId: 'h-a',
					parentHistoryId: 'h-launch',
					lane: 1,
					splitAncestry: [0],
					bounce: 1,
					event: 'specular',
					status: 'terminal',
					outcome: 'miss',
				}),
				descendant({
					historyId: 'h-b',
					parentHistoryId: 'h-launch',
					lane: 2,
					splitAncestry: [1],
					bounce: 1,
					event: 'diffuse',
					status: 'terminal',
					outcome: 'miss',
				}),
			],
			sink: [
				{ eventId: 'ev-a', kind: 'miss', historyId: 'h-a', spectral: { kind: 'rgb' }, scoreWeight: 0 },
				{ eventId: 'ev-b', kind: 'miss', historyId: 'h-b', spectral: { kind: 'rgb' }, scoreWeight: 0 },
			],
		});
		expect(validateRootTransaction(completeSplit)).toEqual([]);
		const closedExpectation = root({
			descendants: [
				descendant({ expectedChildCount: 1 }),
				descendant({
					historyId: 'h-leaf',
					parentHistoryId: 'h-launch',
					lane: 1,
					splitAncestry: [0],
					expectedChildCount: 1,
					bounce: 1,
					event: 'specular',
					status: 'terminal',
					outcome: 'miss',
				}),
			],
		});
		expect(validateRootTransaction(closedExpectation).map((e) => e.code)).toContain(
			'closed-child-expectation',
		);
	});
});

describe('G4 correction: U receiver containment, sampled zero and per-source attribution', () => {
	const support = (overrides: Partial<UReceiverSupport> = {}): UReceiverSupport => ({
		leafId: 'leaf-a',
		snapshotKey: 'snap-1',
		fieldGeneration: 'field-1',
		responseGeneration: 'resp-1',
		materialGeneration: 'm1',
		frameGeneration: 'f1',
		coverage: 'supported',
		areaM2: 0.5,
		supportErrorM2: 0.01,
		region: {
			kind: 's1-chart-polygon',
			chartId: 'wall-chart',
			vertices: [
				{ s: 0, t: 0 },
				{ s: 0.5, t: 0 },
				{ s: 0.5, t: 1 },
				{ s: 0, t: 1 },
			],
		},
		...overrides,
	});
	const event = (
		overrides: Partial<UExactEvent> & { incidentScore?: number; wavelengthNm?: number | null } = {},
	): UExactEvent => {
				const { incidentScore, wavelengthNm: _legacyWavelength, ...rest } = overrides;
		const score = incidentScore ?? 2;
		const historyId = rest.historyId ?? 'h1';
		return {
			incomingDirection: [0, 0, 1],
			measure: 'mass',
			incident: { kind: 'linear-rgb', value: [score, 0, 0] },
			spectralWeight: 1,
			normalizationStage: 'per-root-mass',
			sourceId: 's1',
			historyId,
			eventId: `${historyId}:e`,
			rootKey: 'root-1',
			eventFamily: 'lambert-explicit',
			...rest,
		};
	};
	const store = (overrides: Partial<UReceiverStore> = {}): UReceiverStore => ({
		contract: 'g4-explicit-u-receiver/v1',
		version: 1,
		address: surfaceAddress(),
		leafId: 'leaf-a',
		snapshotKey: 'snap-1',
		fieldGeneration: 'field-1',
		responseGeneration: 'resp-1',
		materialGeneration: 'm1',
		frameGeneration: 'f1',
		support: support(),
		spectral: rgbSpectral,
		units: radianceUnits,
		families: ['lambert-explicit'],
		activeSourceIds: ['s1'],
		events: [event()],
		replayManifestKey: 'replay-1',
		jointSheenQualified: false,
		availableMoments: ['incident-rgb', 'incident-power'],
		coverage: fullCoverage(),
		...overrides,
	});
	const query = (overrides: Partial<UReceiverQuery> = {}): UReceiverQuery => ({
		contract: 'g4-explicit-u-receiver/v1',
		version: 1,
		address: surfaceAddress(),
		leafId: 'leaf-a',
		snapshotKey: 'snap-1',
		fieldGeneration: 'field-1',
		responseGeneration: 'resp-1',
		materialGeneration: 'm1',
		frameGeneration: 'f1',
		outgoingDirection: [0, 0, 1],
		spectral: rgbSpectral,
		units: radianceUnits,
		family: 'lambert-explicit',
		sourceFilter: null,
		requiredMoments: ['incident-rgb'],
		...overrides,
	});

	it('requires query containment inside covered support, not just surface identity', () => {
		const inside = surfaceAddress({
			chart: { kind: 's1-chart', chartId: 'wall-chart', u: 0.25, v: 0.75 },
		});
		const outside = surfaceAddress({
			chart: { kind: 's1-chart', chartId: 'wall-chart', u: 0.75, v: 0.75 },
		});
		expect(uReceiverSupport(store(), query({ address: inside })).status).toBe('evaluate');
		expect(uReceiverSupport(store(), query({ address: outside }))).toMatchObject({
			status: 'explicit-fallback',
			reason: 'support-mismatch',
		});
		// S1 chart continuity still allows a query on a different triangle in the same chart.
		expect(uReceiverSupport(store(), query({ address: surfaceAddress({ triangle: 9 }) })).status).toBe(
			'evaluate',
		);
		const baryAddress = surfaceAddress({
			chart: { kind: 'triangle-barycentric', barycentric: [0.2, 0.2, 0.6] },
		});
		const baryRegion = {
			kind: 'triangle-barycentric-polygon' as const,
			activeRange: 0,
			group: 0,
			triangle: 3,
			vertices: [
				{ s: 0, t: 0 },
				{ s: 0.5, t: 0 },
				{ s: 0, t: 0.5 },
			],
		};
		const baryStore = store({ address: baryAddress, support: support({ region: baryRegion }) });
		expect(uReceiverSupport(baryStore, query({ address: baryAddress })).status).toBe('evaluate');
		const crossTriangle = query({
			address: surfaceAddress({
				triangle: 4,
				chart: { kind: 'triangle-barycentric', barycentric: [0.2, 0.2, 0.6] },
			}),
		});
		expect(uReceiverSupport(baryStore, crossTriangle)).toMatchObject({
			status: 'explicit-fallback',
			reason: 'support-mismatch',
		});
		expect(uReceiverSupport(baryStore, query({ address: inside }))).toMatchObject({
			status: 'explicit-fallback',
			reason: 'support-mismatch',
		});
		const wrongRegion = store({ support: support({ region: baryRegion }) });
		expect(validateUReceiverStore(wrongRegion).map((e) => e.code)).toContain(
			'support-region-chart-mismatch',
		);
		expect(uReceiverSupport(wrongRegion, query({ address: inside }))).toMatchObject({
			status: 'withheld',
			reason: 'invalid-u-receiver-contract',
		});
		const wrongTriangle = store({
			address: baryAddress,
			support: support({ region: { ...baryRegion, triangle: 9 } }),
		});
		expect(validateUReceiverStore(wrongTriangle).map((e) => e.code)).toContain(
			'support-region-triangle-mismatch',
		);
		// Snapshot, field/response/material/frame generations and leaf are all binding.
		for (const overrides of [
			{ snapshotKey: 'snap-2' },
			{ fieldGeneration: 'field-2' },
			{ responseGeneration: 'resp-2' },
			{ materialGeneration: 'm2' },
			{ frameGeneration: 'f2' },
		] as Partial<UReceiverQuery>[]) {
			expect(uReceiverSupport(store(), query(overrides))).toMatchObject({
				status: 'explicit-fallback',
				reason: 'identity-mismatch',
			});
		}
		expect(uReceiverSupport(store(), query({ leafId: 'leaf-b' }))).toMatchObject({
			status: 'explicit-fallback',
			reason: 'support-mismatch',
		});
		const mismatchedSupport = store({ support: support({ snapshotKey: 'snap-2' }) });
		expect(validateUReceiverStore(mismatchedSupport).map((e) => e.code)).toContain(
			'support-store-identity-mismatch',
		);
		expect(uReceiverSupport(mismatchedSupport, query())).toMatchObject({
			status: 'withheld',
			reason: 'invalid-u-receiver-contract',
		});
		const baryOutside = query({
			address: surfaceAddress({
				chart: { kind: 'triangle-barycentric', barycentric: [0.4, 0.4, 0.2] },
			}),
		});
		expect(uReceiverSupport(baryStore, baryOutside)).toMatchObject({
			status: 'explicit-fallback',
			reason: 'support-mismatch',
		});
	});

	it('rejects degenerate, self-intersecting, duplicate-vertex and out-of-domain support polygons', () => {
		const polygonStore = (vertices: { s: number; t: number }[]) =>
			store({
				support: support({
					region: { kind: 's1-chart-polygon', chartId: 'wall-chart', vertices },
				}),
			});
		expect(
			validateUReceiverStore(
				polygonStore([
					{ s: 0, t: 0 },
					{ s: 1, t: 1 },
					{ s: 1, t: 0 },
					{ s: 0, t: 1 },
				]),
			).map((e) => e.code),
		).toContain('self-intersecting-support-polygon');
		expect(
			validateUReceiverStore(
				polygonStore([
					{ s: 0, t: 0 },
					{ s: 0.5, t: 0 },
					{ s: 1, t: 0 },
				]),
			).map((e) => e.code),
		).toContain('degenerate-support-polygon');
		expect(
			validateUReceiverStore(
				polygonStore([
					{ s: 0, t: 0 },
					{ s: 0.5, t: 0 },
					{ s: 0, t: 0 },
					{ s: 0, t: 0.5 },
				]),
			).map((e) => e.code),
		).toContain('duplicate-support-vertex');
		expect(
			validateUReceiverStore(
				polygonStore([
					{ s: 0, t: 0 },
					{ s: 1, t: 0 },
					{ s: 0.5, t: 0 },
					{ s: 0, t: 1 },
				]),
			).map((e) => e.code),
		).toContain('self-intersecting-support-polygon');
		const badBarycentric = store({
			address: surfaceAddress({
				triangle: 3,
				chart: { kind: 'triangle-barycentric', barycentric: [0.2, 0.2, 0.6] },
			}),
			support: support({
				region: {
					kind: 'triangle-barycentric-polygon',
					activeRange: 0,
					group: 0,
					triangle: 3,
					vertices: [
						{ s: -0.2, t: 0 },
						{ s: 0.5, t: 0 },
						{ s: 0, t: 0.5 },
					],
				},
			}),
		});
		expect(validateUReceiverStore(badBarycentric).map((e) => e.code)).toContain(
			'invalid-barycentric-support-vertex',
		);
	});

	it('does not turn unsampled source or family evidence into sampled zero', () => {
		const sampledZero = store({
			support: support({ coverage: 'sampled-zero' }),
			events: [event({ sourceId: 's1', historyId: 'h-zero', incidentScore: 0 })],
		});
		expect(uReceiverSupport(sampledZero, query())).toMatchObject({
			status: 'sampled-zero',
			zeroKind: 'sampled-zero',
		});
		expect(uReceiverSupport(sampledZero, query({ sourceFilter: ['s1'] }))).toMatchObject({
			status: 'sampled-zero',
			zeroKind: 'sampled-zero',
		});
		const unsampledSource = query({ sourceFilter: ['s2'] });
		expect(uReceiverSupport(sampledZero, unsampledSource)).toMatchObject({
			status: 'explicit-fallback',
			reason: 'evidence-unavailable',
		});
		expect(uReceiverSupport(sampledZero, query({ sourceFilter: ['s1', 's2'] }))).toMatchObject({
			status: 'explicit-fallback',
			reason: 'evidence-unavailable',
		});
		let missingSourceCalls = 0;
		const missingSourceResult = evaluateUReceiver(sampledZero, unsampledSource, () => {
			missingSourceCalls += 1;
			return { kind: 'rgb', value: [1, 1, 1] };
		});
		expect(missingSourceResult).toMatchObject({
			status: 'explicit-fallback',
			reason: 'evidence-unavailable',
		});
		expect(missingSourceCalls).toBe(0);
		const sampledZeroNoEvidence = store({
			support: support({ coverage: 'sampled-zero' }),
			events: [],
		});
		expect(uReceiverSupport(sampledZeroNoEvidence, query())).toMatchObject({
			status: 'explicit-fallback',
			reason: 'evidence-unavailable',
		});
		const sampledZeroWithFamilies = store({
			support: support({ coverage: 'sampled-zero' }),
			families: ['lambert-explicit', 'coupled-dielectric-diffuse'],
			availableMoments: [
				'incident-rgb',
				'incident-power',
				'coupled-dielectric-incident-factor',
			],
			events: [event({ sourceId: 's1', historyId: 'h-zero', incidentScore: 0 })],
		});
		expect(
			uReceiverSupport(
				sampledZeroWithFamilies,
				query({
					family: 'coupled-dielectric-diffuse',
					requiredMoments: ['incident-rgb', 'coupled-dielectric-incident-factor'],
				}),
			),
		).toMatchObject({ status: 'explicit-fallback', reason: 'evidence-unavailable' });
	});

	it('distinguishes sampled zero from unsupported coverage and evaluates per-source contributions', () => {
		const sampledZero = store({
			support: support({ coverage: 'sampled-zero' }),
			events: [event({ sourceId: 's1', historyId: 'h-zero', incidentScore: 0 })],
		});
		expect(uReceiverSupport(sampledZero, query())).toMatchObject({
			status: 'sampled-zero',
			zeroKind: 'sampled-zero',
		});
		expect(uReceiverSupport(sampledZero, query({ sourceFilter: ['s1'] }))).toMatchObject({
			status: 'sampled-zero',
			zeroKind: 'sampled-zero',
		});
		const missingActiveEvidence = store({
			activeSourceIds: ['s1', 's2'],
			events: [event({ sourceId: 's1', historyId: 'h-one', incidentScore: 1 })],
		});
		expect(uReceiverSupport(missingActiveEvidence, query())).toMatchObject({
			status: 'explicit-fallback',
			reason: 'evidence-unavailable',
		});
		expect(
			uReceiverSupport(missingActiveEvidence, query({ sourceFilter: ['s1'] })),
		).toMatchObject({ status: 'evaluate' });
		let zeroKernelCalls = 0;
		const zeroResult = evaluateUReceiver(sampledZero, query(), () => {
			zeroKernelCalls += 1;
			return { kind: 'rgb', value: [1, 1, 1] };
		});
		expect(zeroResult).toMatchObject({ status: 'sampled-zero', zeroKind: 'sampled-zero', contributions: [] });
		expect(zeroKernelCalls).toBe(0);
		const sampledZeroWithEvidence = store({
			support: support({ coverage: 'sampled-zero' }),
			events: [event({ incidentScore: 1 })],
		});
		expect(validateUReceiverStore(sampledZeroWithEvidence).map((e) => e.code)).toContain(
			'sampled-zero-incident-evidence',
		);
		expect(uReceiverSupport(sampledZeroWithEvidence, query())).toMatchObject({
			status: 'withheld',
			reason: 'invalid-u-receiver-contract',
		});
		const supportedWithoutEvidence = store({ events: [] });
		expect(validateUReceiverStore(supportedWithoutEvidence).map((e) => e.code)).toContain(
			'supported-without-incident-evidence',
		);
		const unavailableWithEvidence = store({
			support: support({ coverage: 'missing-coverage', areaM2: 0, supportErrorM2: 0 }),
		});
		expect(validateUReceiverStore(unavailableWithEvidence).map((e) => e.code)).toContain(
			'unavailable-coverage-with-incident-evidence',
		);
		const missingSupport = store({
			support: support({ coverage: 'missing-coverage', areaM2: 0, supportErrorM2: 0 }),
			events: [],
		});
		expect(uReceiverSupport(missingSupport, query())).toMatchObject({
			status: 'explicit-fallback',
			reason: 'coverage-unavailable',
		});

		const mixedEvidence = store({
			activeSourceIds: ['s1', 's2'],
			events: [
				event({ sourceId: 's1', historyId: 'h-positive', incidentScore: 2 }),
				event({ sourceId: 's2', historyId: 'h-zero', incidentScore: 0 }),
			],
		});
		expect(uReceiverSupport(mixedEvidence, query({ sourceFilter: ['s1'] })).status).toBe(
			'evaluate',
		);
		expect(uReceiverSupport(mixedEvidence, query({ sourceFilter: ['s2'] }))).toMatchObject({
			status: 'sampled-zero',
			zeroKind: 'sampled-zero',
		});
		let zeroSliceCalls = 0;
		const zeroSlice = evaluateUReceiver(mixedEvidence, query({ sourceFilter: ['s2'] }), () => {
			zeroSliceCalls += 1;
			return { kind: 'rgb', value: [1, 1, 1] };
		});
		expect(zeroSlice).toMatchObject({
			status: 'sampled-zero',
			zeroKind: 'sampled-zero',
			contributions: [],
		});
		expect(zeroSliceCalls).toBe(0);
		const missingSource = query({ sourceFilter: ['missing'] });
		expect(uReceiverSupport(mixedEvidence, missingSource)).toMatchObject({
			status: 'explicit-fallback',
			reason: 'evidence-unavailable',
		});
		expect(evaluateUReceiver(mixedEvidence, missingSource, () => ({ kind: 'rgb', value: [1, 1, 1] }))).toMatchObject({
			status: 'explicit-fallback',
			reason: 'evidence-unavailable',
		});
		expect(uReceiverSupport(mixedEvidence, query({ sourceFilter: ['s1', 'missing'] }))).toMatchObject({
			status: 'explicit-fallback',
			reason: 'evidence-unavailable',
		});
		const emptyFilter = query({ sourceFilter: [] });
		expect(validateUReceiverQuery(emptyFilter).map((e) => e.code)).toContain(
			'empty-source-filter',
		);
		expect(uReceiverSupport(store(), emptyFilter)).toMatchObject({
			status: 'withheld',
			reason: 'invalid-u-receiver-contract',
		});
		const familyWithoutEvidence = store({
			families: ['lambert-explicit', 'coupled-dielectric-diffuse'],
			availableMoments: [
				'incident-rgb',
				'incident-power',
				'coupled-dielectric-incident-factor',
			],
		});
		expect(
			uReceiverSupport(
				familyWithoutEvidence,
				query({
					family: 'coupled-dielectric-diffuse',
					requiredMoments: ['incident-rgb', 'coupled-dielectric-incident-factor'],
				}),
			),
		).toMatchObject({ status: 'explicit-fallback', reason: 'evidence-unavailable' });

		const events = [
			event({ sourceId: 's1', historyId: 'h1', incidentScore: 2 }),
			event({ sourceId: 's2', historyId: 'h2', incidentScore: 3 }),
			event({ sourceId: 's1', historyId: 'h3', incidentScore: 4 }),
		];
		const calls: { sourceId: string; scores: number[] }[] = [];
		const result = evaluateUReceiver(
			store({ activeSourceIds: ['s1', 's2'], events }),
			query(),
			(sourceId, sourceEvents) => {
			calls.push({
				sourceId,
				scores: sourceEvents.map((entry) =>
					entry.incident.kind === 'linear-rgb' ? entry.incident.value[0]! : -1,
				),
			});
			expect(sourceEvents.every((entry) => entry.sourceId === sourceId)).toBe(true);
				return { kind: 'rgb', value: sourceId === 's1' ? [6, 0, 0] : [3, 0, 0] };
			},
		);
		expect(calls).toEqual([
			{ sourceId: 's1', scores: [2, 4] },
			{ sourceId: 's2', scores: [3] },
		]);
		expect(result.status).toBe('radiance');
		if (result.status === 'radiance') {
			expect(result).not.toHaveProperty('output');
			expect(result).not.toHaveProperty('tags');
			expect(result.contributions.map((entry) => entry.sourceId)).toEqual(['s1', 's2']);
			expect(result.contributions[0]).toMatchObject({
				sourceId: 's1',
				output: { kind: 'rgb', value: [6, 0, 0] },
				tag: { owner: 'g4-u', sourceId: 's1', family: 'lambert-explicit' },
			});
			expect(result.contributions[1]).toMatchObject({
				sourceId: 's2',
				output: { kind: 'rgb', value: [3, 0, 0] },
			});
		}
		const partialFailure = evaluateUReceiver(
			store({ activeSourceIds: ['s1', 's2'], events }),
			query(),
			(sourceId) => (sourceId === 's1' ? { kind: 'rgb', value: [6, 0, 0] } : null),
		);
		expect(partialFailure).toMatchObject({ status: 'explicit-fallback', reason: 'kernel-unavailable' });
		expect(partialFailure).not.toHaveProperty('contributions');
	});
});

describe('G4 correction: simultaneous allocation admission', () => {
	const entry = (
		id: string,
		bytes: number,
		overrides: Partial<AllocationEntry> = {},
	): AllocationEntry => ({
		id,
		domain: 'cpu',
		category: 'field-blocks',
		kind: 'independent',
		bytes,
		generationKey: `gen-${id}`,
		generationState: 'incoming',
		provenance: 'test',
		live: true,
		...overrides,
	});
	const plan = (
		planId: string,
		entries: AllocationEntry[],
		overrides: Partial<AllocationPlan> & { readonly phaseName?: string } = {},
	): AllocationPlan => {
		const { phaseName, ...rest } = overrides;
		return {
			planVersion: 2,
			planId,
			phases: [
				{
					name: phaseName ?? 'peak',
					active: true,
					entryIds: entries.filter((item) => item.live).map((item) => item.id),
				},
			],
			entries,
			ceilings: { cpu: CPU_MEMORY_CEILING_BYTES, gpu: GPU_MEMORY_CEILING_BYTES },
			headroomBytes: 0,
			sharedHeadroomOwner: 'frame',
			streaming: true,
			...rest,
		};
	};

	it('sums independent allocations across overlapping plans instead of trusting per-plan headroom', () => {
		const a = plan('a', [entry('a1', 70 * MIB)]);
		const b = plan('b', [entry('b1', 70 * MIB)]);
		expect(evaluateAllocationPlan(a).ok).toBe(true);
		expect(evaluateAllocationPlan(b).ok).toBe(true);
		const combined = admitSimultaneousAllocation([a, b]);
		expect(combined.ok).toBe(false);
		if (!combined.ok) {
			expect(combined.requiredBytes).toBe(140 * MIB);
			expect(combined.availableBytes).toBe(128 * MIB);
		}
		expect(validateSharedHeadroom([a, b])).toEqual([]);
	});

	it('dedupes shared allocations once per frame and charges transfers and retained generations', () => {
		const sharedA = plan('shared-a', [
			entry('s1', 80 * MIB, {
				kind: 'shared',
				sharedKey: 'field-buffer',
				generationKey: 'gen-shared',
			}),
			entry('i1', 40 * MIB),
		]);
		const sharedB = plan('shared-b', [
			entry('s2', 80 * MIB, {
				kind: 'shared',
				sharedKey: 'field-buffer',
				generationKey: 'gen-shared',
			}),
			entry('i2', 20 * MIB),
		]);
		expect(evaluateAllocationPlan(sharedA).ok).toBe(true);
		expect(evaluateAllocationPlan(sharedB).ok).toBe(true);
		const sharedRefused = admitSimultaneousAllocation([sharedA, sharedB]);
		expect(sharedRefused.ok).toBe(false);
		if (!sharedRefused.ok) expect(sharedRefused.requiredBytes).toBe(140 * MIB);

		const sharedOnlyA = plan('shared-only-a', [
			entry('s1', 80 * MIB, {
				kind: 'shared',
				sharedKey: 'field-buffer',
				generationKey: 'gen-shared',
			}),
		]);
		const sharedOnlyB = plan('shared-only-b', [
			entry('s2', 80 * MIB, {
				kind: 'shared',
				sharedKey: 'field-buffer',
				generationKey: 'gen-shared',
			}),
		]);
		const sharedOk = admitSimultaneousAllocation([sharedOnlyA, sharedOnlyB]);
		expect(sharedOk.ok).toBe(true);
		if (sharedOk.ok) {
			expect(sharedOk.framePeakBytes.cpu).toBe(80 * MIB);
			expect(sharedOk.breakdown.cpu).toEqual({
				sharedBytes: 80 * MIB,
				independentBytes: 0,
				transferBytes: 0,
				retainedBytes: 0,
			});
		}
		// GPU ceiling remains 64 MiB for simultaneous independent allocations.
		const gpuA = plan('gpu-a', [entry('g1', 40 * MIB, { domain: 'gpu' })]);
		const gpuB = plan('gpu-b', [entry('g2', 40 * MIB, { domain: 'gpu' })]);
		const gpuRefused = admitSimultaneousAllocation([gpuA, gpuB]);
		expect(gpuRefused.ok).toBe(false);
		if (!gpuRefused.ok) expect(gpuRefused.domain).toBe('gpu');

		// Transfer requires its source live in the same phase, and both overlap in bytes.
		const missingSource = plan(
			'missing-source',
			[entry('dest', 20 * MIB, { kind: 'transfer', transferOf: 'src' })],
		);
		expect(validateAllocationPlan({ ...missingSource, entries: [missingSource.entries[0]!, entry('src', 10 * MIB)], phases: [{ name: 'peak', active: true, entryIds: ['dest'] }] }).map((e) => e.code)).toContain('transfer-source-not-live-in-phase');
		const transfer = plan('transfer', [
			entry('src', 60 * MIB, { generationKey: 'old', generationState: 'retained' }),
			entry('dest', 20 * MIB, {
				kind: 'transfer',
				transferOf: 'src',
				generationState: 'incoming',
			}),
		]);
		const transferOk = evaluateAllocationPlan(transfer);
		expect(transferOk.ok).toBe(true);
		if (transferOk.ok) {
			expect(transferOk.peakBytes.cpu).toBe(80 * MIB);
			expect(transferOk.breakdown.cpu).toMatchObject({
				independentBytes: 60 * MIB,
				transferBytes: 20 * MIB,
				retainedBytes: 60 * MIB,
			});
		}
		// Retained-but-live generations count toward the peak.
		const retainedRefused = plan('retained-over', [
			entry('old', 100 * MIB, { generationState: 'retained' }),
			entry('new', 30 * MIB),
		]);
		expect(evaluateAllocationPlan(retainedRefused).ok).toBe(false);
		if (!evaluateAllocationPlan(retainedRefused).ok) {
			expect((evaluateAllocationPlan(retainedRefused) as { requiredBytes: number }).requiredBytes).toBe(130 * MIB);
		}
		const retainedOk = plan('retained-ok', [
			entry('old', 40 * MIB, { generationState: 'retained' }),
			entry('new', 80 * MIB),
		]);
		const retainedResult = evaluateAllocationPlan(retainedOk);
		expect(retainedResult.ok).toBe(true);
		if (retainedResult.ok) {
			expect(retainedResult.peakBytes.cpu).toBe(120 * MIB);
			expect(retainedResult.breakdown.cpu.retainedBytes).toBe(40 * MIB);
		}
		const omitted = { ...retainedOk, phases: [{ name: 'peak', active: true, entryIds: ['new'] }] };
		expect(validateAllocationPlan(omitted).map((e) => e.code)).toContain('unreferenced-live-entry');
		const dead = {
			...retainedOk,
			entries: [retainedOk.entries[0]!, retainedOk.entries[1]!].map((item) =>
				item.id === 'old' ? { ...item, live: false } : item,
			),
			phases: [{ name: 'peak', active: true, entryIds: ['new'] }],
		};
		expect(evaluateAllocationPlan(dead).ok).toBe(true);
	});

	it('dedupes only identical physical shared generations and rejects inconsistent declarations', () => {
		const oldGeneration = plan('old-generation', [
			entry('old', 80 * MIB, {
				kind: 'shared',
				sharedKey: 'field-buffer',
				generationKey: 'gen-old',
				generationState: 'retained',
			}),
		]);
		const newGeneration = plan('new-generation', [
			entry('new', 80 * MIB, {
				kind: 'shared',
				sharedKey: 'field-buffer',
				generationKey: 'gen-new',
				generationState: 'incoming',
			}),
		]);
		expect(validateSharedHeadroom([oldGeneration, newGeneration])).toEqual([]);
		const generationRefused = admitSimultaneousAllocation([oldGeneration, newGeneration]);
		expect(generationRefused.ok).toBe(false);
		if (!generationRefused.ok) expect(generationRefused.requiredBytes).toBe(160 * MIB);

		const bothGenerations = plan('both-generations', [
			entry('old', 50 * MIB, {
				kind: 'shared',
				sharedKey: 'field-buffer',
				generationKey: 'gen-old',
				generationState: 'retained',
			}),
			entry('new', 30 * MIB, {
				kind: 'shared',
				sharedKey: 'field-buffer',
				generationKey: 'gen-new',
				generationState: 'incoming',
			}),
		]);
		expect(validateAllocationPlan(bothGenerations)).toEqual([]);
		const bothResult = evaluateAllocationPlan(bothGenerations);
		expect(bothResult.ok).toBe(true);
		if (bothResult.ok) {
			expect(bothResult.peakBytes.cpu).toBe(80 * MIB);
			expect(bothResult.breakdown.cpu).toMatchObject({
				sharedBytes: 80 * MIB,
				retainedBytes: 50 * MIB,
			});
		}
		const duplicatePhysical = plan('duplicate-physical', [
			entry('a', 10 * MIB, {
				kind: 'shared',
				sharedKey: 'field-buffer',
				generationKey: 'gen-same',
			}),
			entry('b', 10 * MIB, {
				kind: 'shared',
				sharedKey: 'field-buffer',
				generationKey: 'gen-same',
			}),
		]);
		expect(validateAllocationPlan(duplicatePhysical).map((e) => e.code)).toContain(
			'duplicate-shared-allocation',
		);

		const declaredIncoming = plan('declared-incoming', [
			entry('a', 20 * MIB, {
				kind: 'shared',
				sharedKey: 'shared',
				generationKey: 'gen-1',
				generationState: 'incoming',
			}),
		]);
		const declaredRetained = plan('declared-retained', [
			entry('b', 20 * MIB, {
				kind: 'shared',
				sharedKey: 'shared',
				generationKey: 'gen-1',
				generationState: 'retained',
			}),
		]);
		expect(validateSharedHeadroom([declaredIncoming, declaredRetained]).map((e) => e.code)).toContain(
			'shared-allocation-mismatch',
		);
		const declaredDead = plan('declared-dead', [
			entry('c', 20 * MIB, {
				kind: 'shared',
				sharedKey: 'shared',
				generationKey: 'gen-1',
				generationState: 'incoming',
				live: false,
			}),
		]);
		expect(validateSharedHeadroom([declaredIncoming, declaredDead]).map((e) => e.code)).toContain(
			'shared-allocation-mismatch',
		);
	});

	it('requires common phase timelines, unique plans and the shared ceiling/headroom limits', () => {
		const first = plan('first', [entry('x', 40 * MIB)], { phaseName: 'p1' });
		const second = plan('second', [entry('y', 40 * MIB)], { phaseName: 'p2' });
		expect(validateSharedHeadroom([first, second]).map((e) => e.code)).toContain(
			'phase-timeline-mismatch',
		);
		expect(admitSimultaneousAllocation([first, second]).ok).toBe(false);
		const lowerCeiling = plan(
			'lower',
			[entry('y', 40 * MIB)],
			{ phaseName: 'p1', ceilings: { cpu: 50 * MIB, gpu: GPU_MEMORY_CEILING_BYTES } },
		);
		const ceilingRefused = admitSimultaneousAllocation([first, lowerCeiling]);
		expect(ceilingRefused.ok).toBe(false);
		if (!ceilingRefused.ok) expect(ceilingRefused.availableBytes).toBe(50 * MIB);
		const withHeadroom = plan('headroom', [entry('h', 70 * MIB)], { headroomBytes: 8 * MIB });
		expect(evaluateAllocationPlan(withHeadroom).ok).toBe(true);
		const overHeadroom = plan('over-headroom', [entry('h', 121 * MIB)], { headroomBytes: 8 * MIB });
		const headroomRefused = evaluateAllocationPlan(overHeadroom);
		expect(headroomRefused.ok).toBe(false);
		if (!headroomRefused.ok) expect(headroomRefused.availableBytes).toBe(120 * MIB);
		expect(validateSharedHeadroom([first, { ...first }]).map((e) => e.code)).toContain('duplicate-plan-id');
	});
});

describe('G4 correction: owned byte payloads and freezeContract guard', () => {
	it('copies bytes privately on both sides and rejects borrowed or plain mutable payloads', () => {
		const source = new Uint8Array([1, 2, 3, 4]);
		const payload = createBytePayload('f32', source);
		expect(validateBytePayload(payload)).toEqual([]);
		expect(readBytePayload(payload).ok).toBe(true);
		expect(Object.isFrozen(payload)).toBe(true);
		// Mutating the source after creation does not change the owned bytes.
		source[0] = 99;
		expect([...copyBytes(payload)]).toEqual([1, 2, 3, 4]);
		// Mutating a returned copy does not change the owned bytes.
		const copy = copyBytes(payload);
		copy[1] = 88;
		expect([...copyBytes(payload)]).toEqual([1, 2, 3, 4]);
		expect(sameBytePayload(payload, payload)).toBe(true);
		const second = createBytePayload('f32', new Uint8Array([1, 2, 3, 4]));
		expect(sameBytePayload(payload, second)).toBe(false);
		expect(validateBytePayload(source).map((e) => e.code)).toContain('borrowed-byte-payload');
		expect(validateBytePayload(source.buffer).map((e) => e.code)).toContain('borrowed-byte-payload');
		expect(
			validateBytePayload({ contract: 'g4-owned-byte-payload/v1', format: 'f32', byteLength: 4, elementCount: 1 }).map((e) => e.code),
		).toContain('unregistered-byte-payload');
		expect(validateBytePayload(null).map((e) => e.code)).toContain('missing-byte-payload');
		// DataView slicing copies only the viewed byte range.
		const backing = new Uint8Array([9, 8, 7, 6]);
		const sliced = createBytePayload('u16', new DataView(backing.buffer, 1, 2));
		expect([...copyBytes(sliced)]).toEqual([8, 7]);
		expect(() => createBytePayload('f32', new Uint8Array([1, 2, 3]))).toThrow();
		expect(() => createBytePayload('bogus' as never, source)).toThrow();
	});

	it('freezeContract refuses raw buffers and typed-array views instead of pretending to freeze them', () => {
		expect(() => freezeContract(new Uint8Array([1, 2]))).toThrow();
		expect(() => freezeContract({ nested: new Float32Array([1, 2]) })).toThrow();
		expect(() => freezeContract(new DataView(new ArrayBuffer(4)))).toThrow();
		const plain = freezeContract({ a: [1, 2], b: { c: 3 } });
		expect(Object.isFrozen(plain)).toBe(true);
		expect(Object.isFrozen(plain.a)).toBe(true);
	});
});
