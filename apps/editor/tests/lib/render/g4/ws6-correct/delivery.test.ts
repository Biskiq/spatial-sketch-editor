/**
 * WS6-correct Slice 5 · unified milestone delivery transaction.
 *
 * Covers the one-continuation lifecycle: first/refining/settled/limited
 * labels, capacity refusal preserving the incumbent, atomic install refusal,
 * stale reply discard, cancellation during dispatch, withheld disposition,
 * sealed-prefix verification and terminal-barrier enforcement.
 */
import { describe, expect, it } from 'vitest';
import { createWs6ProductionPlan } from '$lib/render/g4/ws6-allocation';
import {
	createWs6DeliveryTransaction,
	WS6_MILESTONE_REPLY_CONTRACT,
	WS6_MILESTONE_REQUEST_CONTRACT,
	type Ws6DeliveryConfig,
	type Ws6DeliveryHooks,
	type Ws6MilestoneReply,
	type Ws6MilestoneRequest,
} from '$lib/render/g4/ws6-delivery';

type Candidate = { readonly id: string; readonly released?: () => void };

function makePlan(exponent = 1, targetRoots = 65536) {
	const result = createWs6ProductionPlan({
		sources: [{ sourceId: 'sun', targetRoots, exponent }],
		replicateCount: 1,
	});
	if (!result.ok) throw new Error(result.message);
	expect(result.ok).toBe(true);
	return result.plan;
}

const CONFIG_BASE = {
	tokenId: 7,
	physicalKey: 'physical-key-1',
	realizationKey: 'realization-key-1',
	epochKey: 'epoch-key-1',
	captureKey: 'capture-key-1',
} as const;

function configFor(exponent = 1, targetRoots = 65536): Ws6DeliveryConfig {
	return { ...CONFIG_BASE, plan: makePlan(exponent, targetRoots) };
}

function cumulativeRanges(plan: ReturnType<typeof makePlan>, step: number) {
	return plan.milestones
		.slice(0, step + 1)
		.flatMap((milestone) => milestone.ranges.map((range) => ({ ...range })));
}

function replyFor(
	request: Ws6MilestoneRequest,
	plan: ReturnType<typeof makePlan>,
	overrides: Partial<Ws6MilestoneReply<Candidate>> = {},
): Ws6MilestoneReply<Candidate> {
	const milestone = plan.milestones[request.step]!;
	const sealedBySource: Record<string, number[]> = {};
	for (const source of plan.sources) {
		const entry = milestone.sources.find((s) => s.sourceId === source.sourceId);
		sealedBySource[source.sourceId] = new Array(plan.replicateCount).fill(
			entry?.cumulativePerReplicate ?? 0,
		);
	}
	return {
		contract: WS6_MILESTONE_REPLY_CONTRACT,
		continuationId: request.continuationId,
		tokenId: request.tokenId,
		physicalKey: request.physicalKey,
		realizationKey: request.realizationKey,
		planKey: request.planKey,
		epochKey: request.epochKey,
		captureKey: CONFIG_BASE.captureKey,
		step: request.step,
		finalSeal: request.finalSeal,
		sealedRanges: cumulativeRanges(plan, request.step),
		sealedBySource,
		outcome: 'publication',
		candidate: { id: `candidate-${request.step}` },
		...overrides,
	};
}

function baseHooks(
	plan: ReturnType<typeof makePlan>,
	replyForRequest: (request: Ws6MilestoneRequest) => Ws6MilestoneReply<Candidate> | null,
	overrides: Partial<Ws6DeliveryHooks<Candidate>> = {},
): Ws6DeliveryHooks<Candidate> & {
	requests: Ws6MilestoneRequest[];
	installed: { id: string; step: number; state: string }[];
	releasedCandidates: { id: string; reason: string }[];
	releasedContinuations: { id: string; reason: string }[];
} {
	const requests: Ws6MilestoneRequest[] = [];
	const installed: { id: string; step: number; state: string }[] = [];
	const releasedCandidates: { id: string; reason: string }[] = [];
	const releasedContinuations: { id: string; reason: string }[] = [];
	let clock = 1000;
	const hooks: Ws6DeliveryHooks<Candidate> & {
		requests: Ws6MilestoneRequest[];
		installed: { id: string; step: number; state: string }[];
		releasedCandidates: { id: string; reason: string }[];
		releasedContinuations: { id: string; reason: string }[];
	} = {
		requests,
		installed,
		releasedCandidates,
		releasedContinuations,
		now: () => (clock += 10),
		estimateBytes: ({ step }) => (step + 1) * 1024,
		admit: () => ({ ok: true }),
		dispatch: async (request) => {
			requests.push(request);
			return replyForRequest(request);
		},
		installAtomic: (candidate, meta) => {
			installed.push({ id: candidate.id, step: meta.step, state: meta.progress.state });
			return { ok: true };
		},
		releaseCandidate: (candidate, reason) => {
			releasedCandidates.push({ id: candidate.id, reason });
			candidate.released?.();
		},
		releaseContinuation: (id, reason) => {
			releasedContinuations.push({ id, reason });
		},
		...overrides,
	};
	return hooks;
}

describe('WS6-correct unified milestone delivery', () => {
	it('advances one continuation across milestones and settles at the final barrier', async () => {
		const config = configFor(1);
		const hooks = baseHooks(config.plan, (request) => replyFor(request, config.plan));
		const tx = createWs6DeliveryTransaction(config, hooks);
		const result = await tx.start();
		expect(result.status).toBe('settled');
		expect(result.labels).toEqual(['refining', 'settled']);
		expect(result.publications).toBe(2);
		expect(result.reasons).toEqual([]);
		expect(result.firstLightMs).not.toBeNull();
		expect(result.firstLightMs!).toBeGreaterThan(0);
		expect(hooks.requests.map((r) => r.step)).toEqual([0, 1]);
		expect(hooks.requests[0]!.expectedContinuationId).toBeUndefined();
		expect(hooks.requests[1]!.expectedContinuationId).toBe(hooks.requests[0]!.continuationId);
		expect(hooks.requests[0]!.finalSeal).toBe(false);
		expect(hooks.requests[1]!.finalSeal).toBe(true);
		expect(hooks.requests.every((r) => r.contract === WS6_MILESTONE_REQUEST_CONTRACT)).toBe(true);
		expect(hooks.installed.map((i) => [i.step, i.state])).toEqual([
			[0, 'refining'],
			[1, 'settled'],
		]);
		expect(hooks.releasedContinuations).toEqual([
			{ id: tx.continuationId, reason: 'sealed' },
		]);
		expect(result.lastProgress?.completeRoots).toEqual([65536]);
	});

	it('reports limited only at the final barrier when frozen flags remain', async () => {
		const config: Ws6DeliveryConfig = {
			...configFor(0, 32768),
			flags: { unresolvedDiscovery: true },
		};
		const hooks = baseHooks(config.plan, (request) =>
			replyFor(request, config.plan, { outcome: 'publication' }),
		);
		const tx = createWs6DeliveryTransaction(config, hooks);
		const result = await tx.start();
		expect(result.status).toBe('limited');
		expect(result.labels).toEqual(['limited']);
		expect(result.reasons).toEqual(['unresolved-discovery']);
		expect(result.publications).toBe(1);
	});

	it('capacity refusal preserves the last verified publication and drops the continuation', async () => {
		const config = configFor(1);
		const hooks = baseHooks(
			config.plan,
			(request) => replyFor(request, config.plan),
			{
				admit: ({ step }) =>
					step === 1 ? { ok: false, reason: 'capacity-denied' } : { ok: true },
			},
		);
		const tx = createWs6DeliveryTransaction(config, hooks);
		const result = await tx.start();
		expect(result.status).toBe('capacity-limited');
		expect(result.reason).toBe('capacity-denied');
		expect(result.publications).toBe(1);
		expect(result.labels).toEqual(['refining']);
		expect(result.incumbentRetained).toBe(true);
		expect(result.lastProgress?.state).toBe('refining');
		expect(result.firstLightMs).not.toBeNull();
		expect(hooks.requests).toHaveLength(1);
		expect(hooks.installed).toHaveLength(1);
		expect(hooks.releasedContinuations[0]?.reason).toBe('capacity-denied');
	});

	it('ends as failed, and lets the continuation go, when a hook throws', async () => {
		const config = configFor(1);
		const hooks = baseHooks(config.plan, (request) => replyFor(request, config.plan), {
			admit: ({ step }) => {
				if (step === 1) throw new Error('no ledger');
				return { ok: true };
			},
		});
		const result = await createWs6DeliveryTransaction(config, hooks).start();
		expect(result).toMatchObject({
			status: 'failed',
			reason: 'delivery-error: no ledger',
			publications: 1,
		});
		expect(hooks.releasedContinuations.map(({ reason }) => reason)).toEqual(['delivery-error']);
	});

	it('an install rejection releases the candidate and never destroys the incumbent', async () => {
		const config = configFor(1);
		const hooks = baseHooks(
			config.plan,
			(request) => replyFor(request, config.plan),
			{
				installAtomic: (candidate, meta) => {
					hooks.installed.push({ id: candidate.id, step: meta.step, state: meta.progress.state });
					return meta.step === 1
						? { ok: false, reason: 'binding-mismatch' }
						: { ok: true };
				},
			},
		);
		const tx = createWs6DeliveryTransaction(config, hooks);
		const result = await tx.start();
		expect(result.status).toBe('install-rejected');
		expect(result.reason).toBe('binding-mismatch');
		expect(result.publications).toBe(1);
		expect(result.lastProgress?.state).toBe('refining');
		expect(result.incumbentRetained).toBe(true);
		expect(hooks.releasedCandidates).toContainEqual({
			id: 'candidate-1',
			reason: 'install-rejected',
		});
		expect(hooks.releasedContinuations[0]?.reason).toBe('install-rejected');
	});

	it('discards stale replies without installing or accepting their prefix', async () => {
		const config = configFor(1);
		const hooks = baseHooks(config.plan, (request) =>
			replyFor(request, config.plan, {
				step: request.step + 5,
				candidate: { id: 'stale-candidate' },
			}),
		);
		const tx = createWs6DeliveryTransaction(config, hooks);
		const result = await tx.start();
		expect(result.status).toBe('stale-discarded');
		expect(result.publications).toBe(0);
		expect(result.lastProgress).toBeNull();
		expect(result.incumbentRetained).toBe(false);
		expect(hooks.installed).toHaveLength(0);
		expect(hooks.releasedCandidates).toContainEqual({
			id: 'stale-candidate',
			reason: 'stale-reply',
		});
	});

	it('discards a reply whose sealed prefix does not match the requested milestone', async () => {
		const config = configFor(1);
		const hooks = baseHooks(config.plan, (request) =>
			replyFor(request, config.plan, { sealedRanges: [] }),
		);
		const tx = createWs6DeliveryTransaction(config, hooks);
		const result = await tx.start();
		expect(result.status).toBe('protocol-violation');
		expect(result.reason).toBe('sealed-prefix-mismatch');
		expect(hooks.installed).toHaveLength(0);
		expect(hooks.releasedContinuations[0]?.reason).toBe('sealed-prefix-mismatch');
	});

	it('requires cumulative sealedRanges on a later milestone, not step-k ranges', async () => {
		const config = configFor(1);
		const hooks = baseHooks(config.plan, (request) =>
			replyFor(request, config.plan, {
				...(request.step === 1
					? { sealedRanges: config.plan.milestones[1]!.ranges }
					: {}),
			}),
		);
		const result = await createWs6DeliveryTransaction(config, hooks).start();
		expect(result.status).toBe('protocol-violation');
		expect(result.reason).toBe('sealed-prefix-mismatch');
		expect(result.publications).toBe(1);
		expect(hooks.installed.map((install) => install.step)).toEqual([0]);
		expect(hooks.releasedContinuations[0]?.reason).toBe('sealed-prefix-mismatch');
	});

	it('cancellation during dispatch releases the in-flight candidate and drops the mutable prefix', async () => {
		const config = configFor(1);
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		const hooks = baseHooks(config.plan, () => null, {
			dispatch: async (request) => {
				hooks.requests.push(request);
				await gate;
				return replyFor(request, config.plan, { candidate: { id: 'late-candidate' } });
			},
		});
		const tx = createWs6DeliveryTransaction(config, hooks);
		const running = tx.start();
		await Promise.resolve();
		expect(hooks.requests).toHaveLength(1);
		tx.cancel('navigation');
		release();
		const result = await running;
		expect(result.status).toBe('cancelled');
		expect(result.reason).toBe('navigation');
		expect(result.publications).toBe(0);
		expect(hooks.installed).toHaveLength(0);
		expect(hooks.releasedCandidates).toContainEqual({
			id: 'late-candidate',
			reason: 'cancelled',
		});
		expect(hooks.releasedContinuations[0]?.reason).toBe('navigation');
		expect(tx.getStatus().cancelled).toBe(true);
	});

	it('reports cancelled when an in-flight dispatch rejects after cancel()', async () => {
		const config = configFor(1);
		let rejectDispatch!: (error: Error) => void;
		const hooks = baseHooks(config.plan, () => null, {
			dispatch: (request) => {
				hooks.requests.push(request);
				return new Promise<Ws6MilestoneReply<Candidate> | null>((_resolve, reject) => {
					rejectDispatch = reject;
				});
			},
		});
		const tx = createWs6DeliveryTransaction(config, hooks);
		const running = tx.start();
		await Promise.resolve();
		expect(hooks.requests).toHaveLength(1);
		tx.cancel('dispose');
		rejectDispatch(new Error('worker lost'));
		const result = await running;
		expect(result.status).toBe('cancelled');
		expect(result.reason).toBe('dispose');
		expect(result.publications).toBe(0);
		expect(result.incumbentRetained).toBe(false);
		expect(hooks.installed).toHaveLength(0);
		expect(hooks.releasedCandidates).toHaveLength(0);
		expect(hooks.releasedContinuations).toEqual([{ id: tx.continuationId, reason: 'dispose' }]);
		expect(tx.getStatus().cancelled).toBe(true);
	});

	it('keeps the incumbent when a later milestone dispatch rejects after cancel()', async () => {
		const config = configFor(1);
		let rejectStepOne: ((error: Error) => void) | null = null;
		const hooks = baseHooks(config.plan, (request) => replyFor(request, config.plan), {
			dispatch: (request) => {
				hooks.requests.push(request);
				if (request.step === 0) return Promise.resolve(replyFor(request, config.plan));
				return new Promise<Ws6MilestoneReply<Candidate> | null>((_resolve, reject) => {
					rejectStepOne = reject;
				});
			},
		});
		const tx = createWs6DeliveryTransaction(config, hooks);
		const running = tx.start();
		for (let attempt = 0; attempt < 20 && rejectStepOne === null; attempt++) {
			await Promise.resolve();
		}
		expect(rejectStepOne).not.toBeNull();
		expect(hooks.installed).toHaveLength(1);
		expect(hooks.requests.map((request) => request.step)).toEqual([0, 1]);
		tx.cancel('epoch');
		rejectStepOne!(new Error('worker lost'));
		const result = await running;
		expect(result.status).toBe('cancelled');
		expect(result.reason).toBe('epoch');
		expect(result.publications).toBe(1);
		expect(result.labels).toEqual(['refining']);
		expect(result.lastProgress?.state).toBe('refining');
		expect(result.incumbentRetained).toBe(true);
		expect(hooks.installed).toHaveLength(1);
		expect(hooks.releasedCandidates).toHaveLength(0);
		expect(hooks.releasedContinuations).toEqual([{ id: tx.continuationId, reason: 'epoch' }]);
	});

	it('withheld C15 disposition releases the candidate and never overwrites the label', async () => {
		const config = configFor(1);
		const hooks = baseHooks(config.plan, (request) =>
			replyFor(request, config.plan, {
				flags: { failedPhysicalLaw: true },
				reason: 'failed-physical-law',
			}),
		);
		const tx = createWs6DeliveryTransaction(config, hooks);
		const result = await tx.start();
		expect(result.status).toBe('withheld');
		expect(result.reasons).toEqual(['failed-physical-law']);
		expect(result.labels).toEqual([]);
		expect(result.publications).toBe(0);
		expect(hooks.releasedCandidates).toContainEqual({
			id: 'candidate-0',
			reason: 'withheld',
		});
	});

	it('rejects a terminal label before the final seal', async () => {
		// Defensive guard against an internally inconsistent plan that reaches target early.
		const plan = makePlan(1);
		const inconsistent = {
			...plan,
			sources: [{ ...plan.sources[0]!, targetRoots: 32768, targetPerReplicate: 32768 }],
			milestones: plan.milestones.map((m, step) => ({
				...m,
				sources: m.sources.map((entry) =>
					step === 0
						? { ...entry, cumulativeRootsTotal: 32768, cumulativePerReplicate: 32768, appendTotal: 32768, appendPerReplicate: 32768 }
						: { ...entry, cumulativeRootsTotal: 32768, cumulativePerReplicate: 32768, appendTotal: 0, appendPerReplicate: 0 },
				),
			})),
		} as ReturnType<typeof makePlan>;
		const config: Ws6DeliveryConfig = { ...CONFIG_BASE, plan: inconsistent };
		const hooks = baseHooks(inconsistent, (request) => replyFor(request, inconsistent));
		const result = await createWs6DeliveryTransaction(config, hooks).start();
		expect(result.status).toBe('protocol-violation');
		expect(result.reason).toBe('terminal-barrier-before-final-seal');
		expect(hooks.installed).toHaveLength(0);
		expect(hooks.releasedCandidates).toContainEqual({
			id: 'candidate-0',
			reason: 'terminal-barrier-before-final-seal',
		});
	});

	it('releases the continuation on a dispatch exception and never advances state', async () => {
		const config = configFor(1);
		const hooks = baseHooks(config.plan, () => null, {
			dispatch: async () => {
				throw new Error('worker lost');
			},
		});
		const result = await createWs6DeliveryTransaction(config, hooks).start();
		expect(result.status).toBe('failed');
		expect(result.reason).toContain('worker lost');
		expect(result.publications).toBe(0);
		expect(result.incumbentRetained).toBe(false);
		expect(hooks.releasedContinuations[0]?.reason).toBe('dispatch-error');
	});

	it('releases the candidate when installAtomic throws and keeps the prior publication', async () => {
		const config = configFor(1);
		const hooks = baseHooks(
			config.plan,
			(request) => replyFor(request, config.plan),
			{
				installAtomic: (candidate, meta) => {
					if (meta.step === 1) throw new Error('swap failed');
					hooks.installed.push({ id: candidate.id, step: meta.step, state: meta.progress.state });
					return { ok: true };
				},
			},
		);
		const result = await createWs6DeliveryTransaction(config, hooks).start();
		expect(result.status).toBe('install-rejected');
		expect(result.reason).toContain('swap failed');
		expect(result.publications).toBe(1);
		expect(result.lastProgress?.state).toBe('refining');
		expect(result.incumbentRetained).toBe(true);
		expect(hooks.releasedCandidates).toContainEqual({ id: 'candidate-1', reason: 'install-rejected' });
		expect(hooks.releasedContinuations[0]?.reason).toBe('install-rejected');
	});

	it('rejects a progress-only reply and never reports retention without a publication', async () => {
		const config = configFor(1);
		const hooks = baseHooks(config.plan, (request) =>
			replyFor(request, config.plan, { outcome: 'progress', candidate: undefined }),
		);
		const result = await createWs6DeliveryTransaction(config, hooks).start();
		expect(result.status).toBe('protocol-violation');
		expect(result.reason).toBe('progress-without-publication');
		expect(result.publications).toBe(0);
		expect(result.lastProgress).toBeNull();
		expect(result.incumbentRetained).toBe(false);
		expect(result.labels).toEqual([]);
	});
});
