import { describe, expect, it } from 'vitest';

import { worldTermMask } from '$lib/render/g4/coverage';
import {
	ALPHA_NEVER_IMPLIES_COMPLETENESS,
	coverageMaskKey,
	gainVectorKey,
	publicationBindingKey,
	compositePixel,
	isG4WorldTermEnabled,
	premultipliedComposite,
	publishedPixelIsComplete,
	readCompositionPolicy,
	readFieldDescriptor,
	readPixelOwnership,
	validateCompositionFieldValues,
	validateCompositionPolicy,
	validateFieldDescriptor,
	validateFieldValues,
	validatePixelOwnership,
	type CompositionPolicy,
	type FieldDescriptor,
	type PixelOwnership,
	type PublicationBinding,
} from '$lib/render/g4/publication';
import {
	G4_LIFECYCLE_TRANSITIONS,
	G4_MESSAGE_FAMILIES,
	G4_WORKER_RETRY_RULE,
	acceptLifecycleCompletion,
	advanceTokenLedger,
	checkProductToken,
	decideWorkerRetry,
	readProductMessage,
	revokeTokenForCancel,
	transitionLifecycleRecord,
	validateInstallBarrier,
	validateLifecycleRecord,
	validateLifecycleTransition,
	validateProductMessage,
	validateProductToken,
	type G4InstallBarrier,
	type G4ProductToken,
	type LifecycleRecord,
	type TokenLedger,
	type WorkerFailureKind,
} from '$lib/render/g4/protocol';
import {
	CHANGE_CLASSES,
	G4_LIFETIME_MATRIX,
	lifetimeRow,
	planInvalidation,
	validateDependencyProof,
	validateLifetimeMatrix,
	validateLifetimeRow,
} from '$lib/render/g4/lifetime';
import {
	STAGE_2C_EXPERIMENTS,
	STAGE_3C_EXPERIMENTS,
	createFeasibilityManifest,
	experimentsForStage,
	readFeasibilityManifest,
	validateFeasibilityManifest,
} from '$lib/render/g4/experiments';
import { fullCoverage } from './g4-test-fixtures';

function fieldDescriptor(overrides: Partial<FieldDescriptor> = {}): FieldDescriptor {
	return {
		descriptorVersion: 1,
		name: 'world-total',
		valueKind: 'publishable-total',
		space: 'world-radiance',
		channels: 3,
		encoding: 'linear-f16',
		width: 2,
		height: 2,
		nonnegative: true,
		generation: 'gen-1',
		...overrides,
	};
}

function publicationBinding(overrides: Partial<PublicationBinding> = {}): PublicationBinding {
	const gains = overrides.gains ?? { s1: 2, s2: 0 };
	return {
		product: 'world',
		snapshotKey: 'snap-1',
		fieldGeneration: 'field-1',
		responseGeneration: 'resp-1',
		applicableSolutionKey: null,
		solution: null,
		compositionMode: 'complete-replacement',
		worldTermMask: worldTermMask(['ordinary-direct', 'g4-local-q', 'g4-local-u']),
		suffixOwner: 'explicit-estimator',
		spectralConversionKey: 'spec-rgb',
		gains,
		gainKey: gainVectorKey(gains),
		quality: 'physical',
		coverageKey: coverageMaskKey(fullCoverage()),
		passId: 'pass-1',
		purpose: 'stage',
		operatorLeaseKey: 'lease-1',
		requestToken: 'req-1',
		...overrides,
	} as PublicationBinding;
}

function compositionPolicy(overrides: Partial<CompositionPolicy> = {}): CompositionPolicy {
	const purpose = overrides.purpose ?? 'stage';
	const quality = overrides.quality ?? 'physical';
	const operatorLeaseKey =
		overrides.operatorLeaseKey === undefined ? 'lease-1' : overrides.operatorLeaseKey;
	const requestToken = overrides.requestToken ?? 'req-1';
	const mask =
		overrides.worldTermMask ?? worldTermMask(['ordinary-direct', 'g4-local-q', 'g4-local-u']);
	const suffixOwner = overrides.suffixOwner ?? 'explicit-estimator';
	const spectralConversionKey = overrides.spectralConversionKey ?? 'spec-rgb';
	const compositionMode = overrides.compositionMode ?? 'complete-replacement';
	const gains = overrides.gains ?? { s1: 2, s2: 0 };
	const pathCoverage = overrides.pathCoverage ?? fullCoverage();
	return {
		identityVersion: 1,
		policyVersion: 1,
		purpose,
		suffixOwner,
		compositionMode,
		worldTermMask: mask,
		pathCoverage,
		gains,
		quality,
		operatorLeaseKey,
		solution: null,
		requestToken,
		binding: publicationBinding({
			purpose,
			quality,
			operatorLeaseKey,
			requestToken,
			worldTermMask: mask,
			suffixOwner,
			spectralConversionKey,
			compositionMode,
			gains,
			coverageKey: coverageMaskKey(pathCoverage),
		}),
		spectralConversionKey,
		...overrides,
	};
}

function ownershipFixture(overrides: Partial<PixelOwnership> = {}): PixelOwnership {
	const claim = (x: number, y: number, extra: Partial<PixelOwnership['claims'][number]> = {}) => ({
		x,
		y,
		ownerId: 'owner-1',
		layerId: 'layer-1',
		passId: 'pass-1',
		requestToken: 'req-1',
		bindingKey: 'binding-1',
		valid: true,
		...extra,
	});
	return {
		ownershipVersion: 1,
		width: 2,
		height: 2,
		bindingKey: 'binding-1',
		passId: 'pass-1',
		requestToken: 'req-1',
		domain: 'full-frame',
		claims: [
			claim(0, 0),
			claim(1, 0, {
				layerId: 'layer-0',
				valid: false,
				reason: 'deferred-progressive',
			}),
			claim(0, 1),
			claim(1, 1),
		],
		...overrides,
	};
}

function token(overrides: Partial<G4ProductToken> = {}): G4ProductToken {
	return {
		requestId: 'req-1',
		sessionEpoch: 1,
		generation: 0,
		leaseId: 'lease-1',
		token: 'tok-1',
		...overrides,
	};
}

function ledger(overrides: Partial<TokenLedger> = {}): TokenLedger {
	return {
		sessionEpoch: 1,
		generation: 0,
		leaseId: 'lease-1',
		requestId: 'req-1',
		token: 'tok-1',
		retiredLeaseIds: [],
		expectedInstall: {
			requestId: 'req-2',
			barrierId: 'barrier-1',
			snapshotKey: 'snap-1',
			assetKeys: ['mesh-1', 'mat-1'],
			targetGeneration: 1,
		},
		revoked: false,
		...overrides,
	};
}

function barrier(overrides: Partial<G4InstallBarrier> = {}): G4InstallBarrier {
	return {
		barrierId: 'barrier-1',
		baseGeneration: 0,
		targetGeneration: 1,
		assetKeys: ['mesh-1', 'mat-1'],
		snapshotKey: 'snap-1',
		ready: true,
		...overrides,
	};
}

describe('G4 publication value kinds, composition and pixel ownership', () => {
	it('requires nonnegative published totals and explicit signed intermediates', () => {
		const descriptor = fieldDescriptor();
		expect(validateFieldDescriptor(descriptor)).toEqual([]);
		expect(readFieldDescriptor(descriptor).ok).toBe(true);
		expect(validateFieldValues(descriptor, new Array(12).fill(0.5))).toEqual([]);
		expect(
			validateFieldValues(descriptor, [0.5, -0.1, ...new Array(10).fill(0)]).map((e) => e.code),
		).toContain('negative-physical-value');
		const signed = fieldDescriptor({ valueKind: 'signed-intermediate', nonnegative: false });
		expect(validateFieldDescriptor(signed)).toEqual([]);
		expect(validateFieldValues(signed, [0.5, -0.1, ...new Array(10).fill(0)])).toEqual([]);
		expect(
			validateFieldDescriptor({ ...signed, nonnegative: true }).map((e) => e.code),
		).toContain('signed-kind-marked-nonnegative');
		expect(
			validateFieldDescriptor({ ...descriptor, nonnegative: false }).map((e) => e.code),
		).toContain('signed-publishable-total');
		expect(
			validateFieldDescriptor({ ...descriptor, valueKind: 'physical-measurement', nonnegative: false }).map(
				(e) => e.code,
			),
		).toContain('negative-physical-measurement');
		expect(
			validateFieldDescriptor({ ...descriptor, space: 'gpu-binding' }).map((e) => e.code),
		).toContain('gpu-binding-published');
		expect(validateFieldValues(descriptor, [1, 2]).map((e) => e.code)).toContain(
			'field-length-mismatch',
		);
		expect(
			validateFieldValues(descriptor, [Number.NaN, ...new Array(11).fill(0)]).map((e) => e.code),
		).toContain('non-finite-field-value');
	});

	it('composes purpose masks, path coverage, gains, quality, lease and request token', () => {
		const policy = compositionPolicy();
		expect(validateCompositionPolicy(policy)).toEqual([]);
		expect(readCompositionPolicy(policy).ok).toBe(true);
		expect(isG4WorldTermEnabled(policy, 'g4-local-q')).toBe(true);
		expect(isG4WorldTermEnabled(policy, 'g4-reflection-playback')).toBe(false);
		expect(
			validateCompositionPolicy({ ...policy, gains: { s1: -1 } }).map((e) => e.code),
		).toContain('invalid-gain');
		expect(
			validateCompositionPolicy({ ...policy, requestToken: '' }).map((e) => e.code),
		).toContain('invalid-request-token');
		const capturePolicy = compositionPolicy({
			purpose: 'capture',
			worldTermMask: worldTermMask(['ordinary-direct']),
		});
		expect(validateCompositionPolicy(capturePolicy)).toEqual([]);
		expect(
			validateCompositionPolicy({
				...capturePolicy,
				worldTermMask: worldTermMask(['ordinary-direct', 'g4-local-q']),
			}).map((e) => e.code),
		).toContain('forbidden-purpose-term');
		const descriptor = fieldDescriptor();
		const values = new Array(12).fill(0.25);
		expect(validateCompositionFieldValues(policy, descriptor, values)).toEqual([]);
		expect(
			validateCompositionFieldValues(policy, descriptor, [0.25, -0.5, ...new Array(10).fill(0)]).map(
				(e) => e.code,
			),
		).toContain('negative-physical-value');
		// Conflicting suffix ownership and double-additive composition are refused.
		expect(
			validateCompositionPolicy(
				compositionPolicy({
					suffixOwner: 'playback',
					worldTermMask: worldTermMask(['ordinary-direct', 'g4-local-q']),
				}),
			).map((e) => e.code),
		).toContain('double-g4-suffix');
		expect(
			validateCompositionPolicy(
				compositionPolicy({
					compositionMode: 'residual-addition',
					worldTermMask: worldTermMask(['ordinary-direct', 'g4-reflection-playback']),
				}),
			).map((e) => e.code),
		).toContain('playback-residual-addition');
		expect(
			validateCompositionPolicy(
				compositionPolicy({
					worldTermMask: worldTermMask(['ordinary-direct', 'g4-propagated-q']),
					operatorLeaseKey: null,
				}),
			).map((e) => e.code),
		).toContain('missing-operator-lease');
		const provisionalCoverage = fullCoverage();
		const provisionalPolicy = compositionPolicy({
			quality: 'physical',
			pathCoverage: {
				...provisionalCoverage,
				terms: {
					...provisionalCoverage.terms,
					'local-q': { term: 'local-q', status: 'provisional', pathMask: 2, reason: 'provisional-test' },
				},
			},
		});
		expect(validateCompositionPolicy(provisionalPolicy).map((e) => e.code)).toContain('provisional-term-promoted');
		expect(
			validateCompositionPolicy(
				compositionPolicy({ binding: publicationBinding({ purpose: 'capture' }) }),
			).map((e) => e.code),
		).toContain('binding-purpose-mismatch');
		// Binding authority must match the actual gains, mode, coverage and solution.
		const changedGains = { s1: 1, s2: 0 };
		expect(
			validateCompositionPolicy(
				compositionPolicy({
					binding: publicationBinding({ gains: changedGains, gainKey: gainVectorKey(changedGains) }),
				}),
			).map((e) => e.code),
		).toContain('binding-gain-mismatch');
		expect(
			validateCompositionPolicy(
				compositionPolicy({ binding: publicationBinding({ compositionMode: 'residual-addition' }) }),
			).map((e) => e.code),
		).toContain('binding-composition-mode-mismatch');
		expect(
			validateCompositionPolicy(
				compositionPolicy({ binding: publicationBinding({ coverageKey: 'coverage-other' }) }),
			).map((e) => e.code),
		).toContain('binding-coverage-mismatch');
		expect(
			validateCompositionPolicy(
				compositionPolicy({ worldTermMask: worldTermMask(['ordinary-direct', 'g4-propagated-q']) }),
			).map((e) => e.code),
		).toContain('missing-propagated-solution');
		// A world binding key differs from a view binding key for the same field.
		expect(publicationBindingKey(publicationBinding({ product: 'view', projectionKey: 'proj-1', viewportKey: 'vp-1' } as Partial<PublicationBinding>))).not.toBe(
			publicationBindingKey(publicationBinding()),
		);
	});

	it('keeps one owner and validity record per pixel, never inferring completeness from alpha', () => {
		const ownership = ownershipFixture();
		expect(validatePixelOwnership(ownership)).toEqual([]);
		expect(readPixelOwnership(ownership).ok).toBe(true);
		expect(
			validatePixelOwnership({
				...ownership,
				claims: [
					ownership.claims[0]!,
					{ ...ownership.claims[0]!, ownerId: 'owner-2' },
				],
			}).map((e) => e.code),
		).toContain('duplicate-pixel-owner');
		expect(
			validatePixelOwnership({
				...ownership,
				claims: [{ ...ownership.claims[0]!, x: 9 }],
			}).map((e) => e.code),
		).toContain('invalid-pixel-x');
		expect(
			validatePixelOwnership({
				...ownership,
				claims: [{ ...ownership.claims[1]!, reason: undefined }],
			}).map((e) => e.code),
		).toContain('invalid-pixel-needs-reason');
		expect(validatePixelOwnership({ ...ownership, claims: [] }).map((e) => e.code)).toContain(
			'empty-pixel-claims',
		);
		expect(
			validatePixelOwnership({ ...ownership, claims: [ownership.claims[0]!] }).map((e) => e.code),
		).toContain('incomplete-full-frame-claims');
		expect(
			validatePixelOwnership({
				...ownership,
				claims: [{ ...ownership.claims[0]!, bindingKey: 'binding-2' }, ...ownership.claims.slice(1)],
			}).map((e) => e.code),
		).toContain('pixel-binding-mismatch');
		expect(
			validatePixelOwnership({
				...ownership,
				claims: [{ ...ownership.claims[0]!, passId: 'pass-2' }, ...ownership.claims.slice(1)],
			}).map((e) => e.code),
		).toContain('pixel-pass-mismatch');
		expect(
			validatePixelOwnership({
				...ownership,
				claims: [{ ...ownership.claims[0]!, requestToken: 'req-2' }, ...ownership.claims.slice(1)],
			}).map((e) => e.code),
		).toContain('pixel-token-mismatch');
		const sparse = ownershipFixture({
			domain: 'sparse',
			claims: [ownership.claims[0]!],
			fallback: { kind: 'ordinary-raster', reason: 'uncovered-pixels' },
		});
		expect(validatePixelOwnership(sparse)).toEqual([]);
		expect(validatePixelOwnership({ ...sparse, fallback: undefined }).map((e) => e.code)).toContain(
			'missing-sparse-fallback',
		);
		expect(ALPHA_NEVER_IMPLIES_COMPLETENESS).toBe(true);
		expect(
			publishedPixelIsComplete({ valid: true, coverageComplete: false, alpha: 1 }),
		).toBe(false);
		expect(
			publishedPixelIsComplete({ valid: false, coverageComplete: true, alpha: 0.5 }),
		).toBe(false);
		expect(
			publishedPixelIsComplete({ valid: true, coverageComplete: true, alpha: 0 }),
		).toBe(true);
	});

	it('matches the fixture composite algebra at alpha 0, 0.25 and 1', () => {
		const signal = 0.37;
		for (const alpha of [0, 0.25, 1]) {
			const result = premultipliedComposite({
				rasterTotal: [signal, signal, signal],
				tileOrdered: [signal, signal, signal],
				tileCaustic: [0, 0, 0],
				alpha,
			});
			expect(result[0]).toBeCloseTo(signal, 12);
			expect(result[1]).toBeCloseTo(signal, 12);
			expect(result[2]).toBeCloseTo(signal, 12);
		}
		// A primary present only in raster loses fraction a.
		const rasterOnly = premultipliedComposite({
			rasterTotal: [signal, signal, signal],
			tileOrdered: [0, 0, 0],
			tileCaustic: [0, 0, 0],
			alpha: 0.25,
		});
		expect(rasterOnly[0]).toBeLessThan(signal);
		expect(rasterOnly[0]).toBeCloseTo(0.75 * signal, 12);
		// Tile ordered and caustic terms sum before the single premultiply.
		const combined = compositePixel([0, 0, 0], {
			ordered: [0.2, 0.2, 0.2],
			caustic: [0.3, 0.3, 0.3],
			alpha: 0.5,
		});
		expect(combined[0]).toBeCloseTo(0.25, 12);
		// Adding a resolved primary again on top would inflate it.
		expect(signal + 0.25 * signal).toBeGreaterThan(signal);
		expect(() =>
			premultipliedComposite({
				rasterTotal: [0, 0, 0],
				tileOrdered: [0, 0, 0],
				tileCaustic: [0, 0, 0],
				alpha: 1.5,
			}),
		).toThrow();
	});
});

describe('G4 product protocol lifecycle, barriers and retries', () => {
	it('enforces the bounded lifecycle, one worker retry and explicit failure/refusal reasons', () => {
		expect(G4_MESSAGE_FAMILIES).toEqual(['install', 'request', 'cancel', 'release', 'response']);
		expect(G4_WORKER_RETRY_RULE.maxRetries).toBe(1);
		expect(validateProductToken(token())).toEqual([]);
		let record: LifecycleRecord = {
			token: token(),
			product: 'field-query',
			status: 'queued',
			retryCount: 0,
			productGeneration: null,
			revoked: false,
		};
		expect(validateLifecycleRecord(record)).toEqual([]);
		for (const status of ['running', 'partial', 'complete', 'released'] as const) {
			const next = transitionLifecycleRecord(record, { status });
			expect(next.ok).toBe(true);
			if (next.ok) record = next.value;
		}
		expect(validateLifecycleTransition('released', 'running').ok).toBe(false);
		expect(transitionLifecycleRecord(record, { status: 'running' }).ok).toBe(false);
		expect(
			transitionLifecycleRecord(
				{ token: token(), product: 'field-query', status: 'queued', retryCount: 0, productGeneration: null, revoked: false },
				{ status: 'cancelled' },
			).ok,
		).toBe(true);
		const cancelled = {
			token: token(),
			product: 'field-query' as const,
			status: 'cancelled' as const,
			retryCount: 0,
			productGeneration: null,
			revoked: true,
		};
		expect(transitionLifecycleRecord(cancelled, { status: 'complete' }).ok).toBe(false);
		expect(
			validateLifecycleRecord({ ...record, status: 'failed' }).map((e) => e.code),
		).toContain('missing-failure-reason');
		expect(
			validateLifecycleRecord({ ...record, status: 'failed', reason: 'worker-crash' }).map(
				(e) => e.code,
			),
		).toEqual([]);
		expect(
			validateLifecycleRecord({ ...record, retryCount: 2 }).map((e) => e.code),
		).toContain('invalid-retry-count');
		expect(
			validateLifecycleRecord({ ...cancelled, revoked: false }).map((e) => e.code),
		).toContain('cancelled-token-not-revoked');
		// A cancelled/superseded attempt cannot present a stale completion as current.
		expect(
			acceptLifecycleCompletion(cancelled, { token: token(), status: 'complete', retryCount: 0 }).ok,
		).toBe(false);
		const live: LifecycleRecord = {
			token: token(),
			product: 'field-query',
			status: 'running',
			retryCount: 0,
			productGeneration: null,
			revoked: false,
		};
		expect(acceptLifecycleCompletion(live, { token: token(), status: 'complete', retryCount: 0 }).ok).toBe(true);
		for (const status of ['queued', 'complete', 'failed', 'refused'] as const) {
			const late = {
				...live,
				status,
				...(status === 'failed' || status === 'refused' ? { reason: 'worker-crash' } : {}),
			};
			expect(
				acceptLifecycleCompletion(late, { token: token(), status: 'complete', retryCount: 0 }).ok,
			).toBe(false);
		}
		const staleCompletion = acceptLifecycleCompletion(live, {
			token: token({ token: 'tok-other' }),
			status: 'complete',
			retryCount: 0,
		});
		expect(staleCompletion.ok).toBe(false);
		if (!staleCompletion.ok) expect(staleCompletion.issues.map((e) => e.code)).toContain('obsolete-attempt-token');
		// Restart consumes the single retry atomically and rotates the attempt token.
		const restarted = transitionLifecycleRecord(live, { status: 'restarting' });
		expect(restarted.ok).toBe(true);
		if (restarted.ok) {
			expect(restarted.value.retryCount).toBe(1);
			expect(restarted.value.token.token).toBe('tok-1#retry:1');
			expect(
				acceptLifecycleCompletion(restarted.value, { token: token(), status: 'complete', retryCount: 0 }).ok,
			).toBe(false);
			// A completion cannot land while the worker is restarting; the attempt
			// must first return to a running state.
			expect(
				acceptLifecycleCompletion(restarted.value, {
					token: restarted.value.token,
					status: 'complete',
					retryCount: 1,
				}).ok,
			).toBe(false);
			const runningAgain = transitionLifecycleRecord(restarted.value, { status: 'running' });
			expect(runningAgain.ok).toBe(true);
			if (runningAgain.ok) {
				const secondRestart = transitionLifecycleRecord(runningAgain.value, { status: 'restarting' });
				expect(secondRestart.ok).toBe(false);
				if (!secondRestart.ok) expect(secondRestart.issues.map((e) => e.code)).toContain('retry-exhausted');
			}
		}
		expect(
			transitionLifecycleRecord(live, { status: 'restarting', retryCount: 0 }).ok,
		).toBe(false);

		expect(decideWorkerRetry(0, 'worker-crash')).toEqual({
			retry: true,
			nextRetryCount: 1,
			reason: 'worker-crash',
		});
		expect(decideWorkerRetry(1, 'worker-crash')).toMatchObject({
			retry: false,
			reason: 'retry-exhausted',
		});
		for (const failure of ['cancelled', 'superseded', 'refused', 'deterministic-failure'] as WorkerFailureKind[]) {
			expect(decideWorkerRetry(0, failure)).toMatchObject({ retry: false, reason: failure });
		}
		expect(G4_LIFECYCLE_TRANSITIONS.queued).toContain('cancelled');
	});

	it('rejects stale, future and ABA tokens and enforces the ready install barrier', () => {
		const current = ledger();
		expect(checkProductToken(current, token())).toEqual({ accepted: true, token: token() });
		expect(checkProductToken(current, token({ sessionEpoch: 2 }))).toMatchObject({
			accepted: false,
			code: 'stale-epoch',
		});
		expect(checkProductToken(current, token({ generation: -1 }))).toMatchObject({
			accepted: false,
			code: 'token-mismatch',
		});
		const nextLedger = ledger({ generation: 1, leaseId: 'lease-2', requestId: 'req-2', token: 'tok-2' });
		expect(checkProductToken(nextLedger, token())).toMatchObject({
			accepted: false,
			code: 'stale-generation',
		});
		expect(checkProductToken(current, token({ generation: 1, requestId: 'req-2' }))).toMatchObject({
			accepted: false,
			code: 'future-generation',
		});
		expect(checkProductToken(current, token({ generation: 1, requestId: 'req-other' }))).toMatchObject({
			accepted: false,
			code: 'install-request-mismatch',
		});
		expect(checkProductToken(current, token({ leaseId: 'lease-9' }))).toMatchObject({
			accepted: false,
			code: 'lease-mismatch',
		});
		expect(checkProductToken(current, token({ requestId: 'req-9' }))).toMatchObject({
			accepted: false,
			code: 'request-mismatch',
		});
		expect(checkProductToken(current, token({ token: 'tok-9' }))).toMatchObject({
			accepted: false,
			code: 'token-mismatch',
		});
		expect(
			checkProductToken(ledger({ retiredLeaseIds: ['lease-1'] }), token()),
		).toMatchObject({ accepted: false, code: 'aba-lease-reuse' });
		expect(checkProductToken(revokeTokenForCancel(current, { targetRequestId: 'req-1' }), token())).toMatchObject({
			accepted: false,
			code: 'revoked',
		});
		expect(checkProductToken(revokeTokenForCancel(current, { targetRequestId: 'req-other' }), token()).accepted).toBe(true);
		// Cancelling the targeted pending install removes its expectation.
		const cancelledInstall = revokeTokenForCancel(current, { targetRequestId: 'req-2' });
		expect(cancelledInstall.expectedInstall).toBeNull();
		expect(
			advanceTokenLedger(
				cancelledInstall,
				token({ generation: 1, leaseId: 'lease-2', requestId: 'req-2', token: 'tok-2' }),
				barrier(),
			).ok,
		).toBe(false);

		expect(validateInstallBarrier(barrier())).toEqual([]);
		const advanced = advanceTokenLedger(
			current,
			token({ generation: 1, leaseId: 'lease-2', requestId: 'req-2', token: 'tok-2' }),
			barrier(),
		);
		expect(advanced.ok).toBe(true);
		if (advanced.ok) {
			expect(advanced.value.generation).toBe(1);
			expect(advanced.value.retiredLeaseIds).toEqual(['lease-1']);
			expect(checkProductToken(advanced.value, token({ generation: 1, leaseId: 'lease-2', requestId: 'req-2', token: 'tok-2' })).accepted).toBe(true);
		}
		expect(
			advanceTokenLedger(
				current,
				token({ generation: 1, leaseId: 'lease-2', requestId: 'req-2', token: 'tok-2' }),
				barrier({ ready: false }),
			).ok,
		).toBe(false);
		expect(
			advanceTokenLedger(
				current,
				token({ generation: 2, leaseId: 'lease-2', requestId: 'req-2', token: 'tok-2' }),
				barrier({ targetGeneration: 2 }),
			).ok,
		).toBe(false);
		expect(
			advanceTokenLedger(
				current,
				token({ generation: 1, leaseId: 'lease-1', requestId: 'req-2', token: 'tok-2' }),
				barrier(),
			).ok,
		).toBe(false);
		// An unrelated or stale installation acknowledgement cannot advance the ledger.
		const staleAck = advanceTokenLedger(
			current,
			token({ generation: 1, leaseId: 'lease-2', requestId: 'req-2', token: 'tok-2' }),
			barrier({ snapshotKey: 'snap-other' }),
		);
		expect(staleAck.ok).toBe(false);
		if (!staleAck.ok) expect(staleAck.issues.map((e) => e.code)).toContain('unexpected-install-snapshot');
		const missingExpected = advanceTokenLedger(
			ledger({ expectedInstall: null }),
			token({ generation: 1, leaseId: 'lease-2', requestId: 'req-2', token: 'tok-2' }),
			barrier(),
		);
		expect(missingExpected.ok).toBe(false);
		if (!missingExpected.ok) expect(missingExpected.issues.map((e) => e.code)).toContain('missing-expected-install');
		expect(
			advanceTokenLedger(
				current,
				token({ generation: 1, leaseId: 'lease-2', requestId: 'req-other', token: 'tok-2' }),
				barrier(),
			).ok,
		).toBe(false);
	});

	it('validates the bounded message families and token/request agreement', () => {
		const request = {
			family: 'request' as const,
			requestId: 'req-1',
			token: token(),
			product: 'field-query' as const,
			payloadKey: 'payload-1',
		};
		expect(validateProductMessage(request)).toEqual([]);
		expect(readProductMessage(request).ok).toBe(true);
		expect(
			validateProductMessage({
				...request,
				requestId: 'req-2',
			}).map((e) => e.code),
		).toContain('request-token-mismatch');
		expect(
			validateProductMessage({ family: 'install', requestId: 'req-1', token: token(), barrier: barrier() }),
		).toEqual([]);
		expect(
			validateProductMessage({
				family: 'cancel',
				requestId: 'req-1',
				token: token(),
				targetRequestId: 'req-0',
				reason: 'gesture',
			}),
		).toEqual([]);
		expect(
			validateProductMessage({
				family: 'release',
				requestId: 'req-1',
				token: token(),
				leaseId: 'lease-1',
			}),
		).toEqual([]);
		expect(
			validateProductMessage({
				family: 'response',
				requestId: 'req-1',
				token: token(),
				status: 'complete',
				productGeneration: 2,
				result: 'value',
				retryCount: 0,
			}),
		).toEqual([]);
		expect(
			validateProductMessage({
				family: 'response',
				requestId: 'req-1',
				token: token(),
				status: 'failed',
				productGeneration: null,
				result: 'none',
				retryCount: 0,
			}).map((e) => e.code),
		).toContain('missing-failure-reason');
		expect(validateProductMessage({ family: 'unknown' }).map((e) => e.code)).toContain(
			'unknown-message-family',
		);
	});
});

describe('G4 lifetime/invalidation matrix', () => {
	it('distinguishes reuse, proven conditional reuse, invalidation and ordinary-owner delegation', () => {
		expect(validateLifetimeMatrix()).toEqual([]);
		expect(G4_LIFETIME_MATRIX).toHaveLength(CHANGE_CLASSES.length);
		for (const row of G4_LIFETIME_MATRIX) {
			expect(validateLifetimeRow(row)).toEqual([]);
			expect(lifetimeRow(row.change)).toBe(row);
		}
		const camera = planInvalidation('camera-or-exposure');
		expect(camera.invalidated).toEqual(
			expect.arrayContaining(['g4-u', 'g4-publication', 'pending-publication']),
		);
		expect(camera.reusable).toEqual(
			expect.arrayContaining(['g4-field', 'g4-response', 'g4-operator', 'g4-replay']),
		);
		expect(camera.delegated).toEqual(
			expect.arrayContaining(['ordinary-render', 'ordinary-shadow', 'ordinary-cache']),
		);
		expect(camera.withheld).toEqual([]);
		expect(camera.retrace).toBe('none');
		const gain = planInvalidation('gain-only');
		expect(gain.retrace).toBe('none');
		expect(gain.reusable).not.toContain('g4-field');
		expect(gain.reusable).not.toContain('g4-u');
		expect(gain.withheld).toEqual(expect.arrayContaining(['g4-field', 'g4-u', 'g4-operator']));
		expect(gain.invalidated).toEqual(expect.arrayContaining(['g4-publication', 'pending-publication']));
		// Material changes never claim unconditional field/U reuse.
		for (const change of ['roughness', 'ior', 'beer-absorption', 'lobe-composition'] as const) {
			const plan = planInvalidation(change);
			expect(plan.invalidated).toEqual(expect.arrayContaining(['g4-response', 'g4-publication']));
			expect(plan.withheld).toEqual(expect.arrayContaining(['g4-field', 'g4-operator', 'g4-replay']));
			expect(plan.reusable).not.toContain('g4-field');
			expect(plan.delegated).toEqual(
				expect.arrayContaining(['ordinary-render', 'ordinary-shadow', 'ordinary-cache']),
			);
			const decisions = plan.decisions.filter((entry) => entry.artifact.startsWith('ordinary-'));
			expect(decisions.every((entry) => entry.action === 'delegate' && entry.outcome === 'delegated')).toBe(true);
		}
		expect(planInvalidation('roughness').invalidated).toContain('g4-u');
		expect(planInvalidation('ior').invalidated).toContain('g4-u');
		const proof = {
			change: 'roughness' as const,
			artifact: 'g4-field' as const,
			dependency: 'roughness-invariant-field-history',
			editId: 'edit-1',
			artifactKey: 'field-gen-1',
			currentArtifactKey: 'field-gen-1',
			verified: true as const,
		};
		expect(validateDependencyProof(proof)).toEqual([]);
		expect(validateDependencyProof({ ...proof, verified: false as never }).map((e) => e.code)).toContain('unverified-proof');
		expect(
			validateDependencyProof({ ...proof, currentArtifactKey: 'field-gen-2' }).map((e) => e.code),
		).toContain('stale-proof');
		const proven = planInvalidation('roughness', {
			editId: 'edit-1',
			artifactKeys: { 'g4-field': 'field-gen-1' },
			proofs: [proof],
		});
		expect(proven.reusable).toContain('g4-field');
		expect(proven.withheld).not.toContain('g4-field');
		// A proof from another edit cannot be reused for the same stored artifact key.
		expect(
			planInvalidation('roughness', {
				editId: 'edit-2',
				artifactKeys: { 'g4-field': 'field-gen-1' },
				proofs: [proof],
			}).withheld,
		).toContain('g4-field');
		// Missing, stale, unverified or unknown-key proofs default to withholding.
		expect(planInvalidation('roughness', { editId: 'edit-1', proofs: [proof] }).withheld).toContain('g4-field');
		expect(
			planInvalidation('roughness', {
				artifactKeys: { 'g4-field': 'field-gen-2' },
				proofs: [proof],
			}).withheld,
		).toContain('g4-field');
		expect(
			planInvalidation('roughness', {
				artifactKeys: { 'g4-field': 'field-gen-1' },
				proofs: [{ ...proof, verified: false as never }],
			}).withheld,
		).toContain('g4-field');
		const geometry = planInvalidation('geometry');
		expect(geometry.retrace).toBe('full');
		expect(geometry.delegated).toContain('ordinary-render');
		const save = planInvalidation('save');
		expect(save.invalidated).toEqual([]);
		expect(save.reusable).toEqual(expect.arrayContaining(['g4-field', 'g4-operator', 'g4-publication']));
		expect(save.delegated).toEqual(expect.arrayContaining(['ordinary-render', 'ordinary-cache']));
		const reset = planInvalidation('new-project');
		expect(reset.reusable).toEqual([]);
		expect(reset.delegated).toEqual([]);
		expect(reset.invalidated).toEqual(expect.arrayContaining(['ordinary-render', 'ordinary-shadow', 'ordinary-cache', 'g4-field']));
		expect(reset.retrace).toBe('full');
		expect(reset.wholeWorldRestart).toBe(true);
		expect(lifetimeRow('gesture').retrace).toBe('none');
		expect(planInvalidation('escape').reusable).toContain('g4-response');
		expect(planInvalidation('escape').invalidated).toEqual(expect.arrayContaining(['g4-publication', 'pending-publication']));
		expect(planInvalidation('undo').invalidated).toEqual(
			expect.arrayContaining(['g4-field', 'g4-operator', 'g4-publication']),
		);
	});
});

describe('G4 bounded interactive feasibility experiments', () => {
	it('defines finite 2c/3c experiments with behavioural assertions and no benchmark/CI gate', () => {
		const manifest = createFeasibilityManifest();
		expect(validateFeasibilityManifest(manifest)).toEqual([]);
		expect(readFeasibilityManifest(manifest).ok).toBe(true);
		expect(manifest.policy.scheduledCiGate).toBe(false);
		expect(manifest.policy.wallClockThresholdIsCorrectnessGate).toBe(false);
		expect(manifest.policy.suspendedComprehensiveBenchmark).toBe(true);
		expect(STAGE_2C_EXPERIMENTS.length).toBeGreaterThanOrEqual(4);
		expect(STAGE_3C_EXPERIMENTS.length).toBeGreaterThanOrEqual(4);
		const stage2StopPoints = new Set(experimentsForStage('2c').map((e) => e.stopPoint));
		for (const stop of [
			'after-pilot-chunk',
			'after-split',
			'after-rebin',
			'after-solve',
			'after-transfer',
			'before-install',
		]) {
			expect(stage2StopPoints.has(stop as never)).toBe(true);
		}
		const slice = experimentsForStage('3c').find((e) => e.id === '3c-vertical-slice-webgpu')!;
		expect(slice.assertions).toEqual(
			expect.arrayContaining([
				'pixel-replacement-visible',
				'captures-shadows-artwork-marks-protected',
				'exclusive-vs-duplicate-negative-control',
			]),
		);
		expect(manifest.experiments.some((e) => e.domains.includes('webgl2'))).toBe(true);
		expect(manifest.experiments.some((e) => e.domains.includes('webgpu'))).toBe(true);
		const kinds = new Set<string>();
		for (const experiment of manifest.experiments) {
			expect(experiment.viewport.width).toBeLessThanOrEqual(320);
			expect(experiment.viewport.height).toBeLessThanOrEqual(320);
			expect(experiment.caps.maxRoots).toBeLessThanOrEqual(2048);
			expect(experiment.caps.maxMemoryMiB).toBeLessThanOrEqual(64);
			expect(experiment.notAComprehensiveBenchmark).toBe(true);
			expect(experiment.measurements.length).toBeGreaterThan(0);
			for (const measurement of experiment.measurements) {
				expect(measurement.correctnessGate).toBe(false);
				expect(measurement.startMarker.length).toBeGreaterThan(0);
				expect(measurement.endMarker.length).toBeGreaterThan(0);
				expect(experiment.caps[measurement.capKey]).toBeGreaterThan(0);
				kinds.add(measurement.kind);
			}
		}
		expect([...kinds].sort()).toEqual([
			'accepted-edit-recovery',
			'concurrent-d1-g3-contention',
			'first-useful-illumination',
			'settling',
		]);
		const gateMeasurement = {
			...manifest.experiments[0]!,
			measurements: [{ ...manifest.experiments[0]!.measurements[0]!, correctnessGate: true as never }],
		};
		expect(
			validateFeasibilityManifest({ ...manifest, experiments: [gateMeasurement, ...manifest.experiments.slice(1)] }).map(
				(e) => e.code,
			),
		).toContain('correctness-gate-claim');
		const withoutSettling = manifest.experiments.map((experiment) => ({
			...experiment,
			measurements: experiment.measurements.filter((entry) => entry.kind !== 'settling'),
		}));
		expect(
			validateFeasibilityManifest({ ...manifest, experiments: withoutSettling }).map((e) => e.code),
		).toContain('missing-measurement-kind');
		const performanceClaim = {
			...manifest.experiments[0]!,
			measurements: [{ ...manifest.experiments[0]!.measurements[0]!, performanceGate: true }],
		};
		expect(
			validateFeasibilityManifest({ ...manifest, experiments: [performanceClaim, ...manifest.experiments.slice(1)] }).map(
				(e) => e.code,
			),
		).toContain('performance-gate-claim');
		expect(
			validateFeasibilityManifest({
				...manifest,
				policy: { ...manifest.policy, scheduledCiGate: true },
			}).map((e) => e.code),
		).toContain('scheduled-perf-gate');
		expect(
			validateFeasibilityManifest({
				...manifest,
				experiments: manifest.experiments.filter((e) => e.stage !== '3c'),
			}).map((e) => e.code),
		).toContain('missing-stage');
		expect(
			validateFeasibilityManifest({
				...manifest,
				experiments: [
					{ ...manifest.experiments[0]!, viewport: { width: 400, height: 90 } },
					...manifest.experiments.slice(1),
				],
			}).map((e) => e.code),
		).toContain('viewport-out-of-bound');
		expect(
			validateFeasibilityManifest({
				...manifest,
				experiments: [
					{
						...manifest.experiments[0]!,
						caps: { ...manifest.experiments[0]!.caps, maxRoots: 99999 },
					},
					...manifest.experiments.slice(1),
				],
			}).map((e) => e.code),
		).toContain('cap-out-of-bound');
	});
});
