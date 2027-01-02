/**
 * CP09D · Regression guard for `scene-host.ts` extension-refusal retirement.
 *
 * When `continuation.extend()` returns a non-cancellation refusal (e.g.
 * `capacity-admission-refused` during deferred scoring) while background
 * `traceAhead` work is already in flight, `causticMilestoneProduct` must drain
 * the abandoned continuation before returning the refusal and before the
 * fallback sealed solve begins, leaving zero leaked `job-scratch` bytes.
 */
import { describe, expect, it, vi } from 'vitest';
import type { CausticOutcome } from '$lib/render/g4/caustic-producer';
import type { CausticResidentPublished } from '$lib/render/g4/resident-generation';
import { createWs6ProductionPlan, type Ws6ProductionPlan } from '$lib/render/g4/ws6-allocation';
import type {
	CausticContinuation,
	OpenCausticContinuationInput,
} from '$lib/render/g4/ws6-caustic-continuation';
import {
	WS6_ALLOCATION_REPLY_CONTRACT,
	WS6_MILESTONE_REQUEST_CONTRACT,
	type Ws6AllocationReply,
	type Ws6MilestoneReply,
} from '$lib/render/g4/ws6-delivery';
import type {
	BoundedWorkerResponse,
	InstallSnapshot,
	ProductResponse,
	RequestProduct,
} from '$lib/render/optics/bounded-protocol';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { decodePayload, encodePackedPayload, encodeReferencePayload } from '$lib/render/optics/payload';
import { createSceneHost } from '$lib/render/optics/scene-host';
import {
	SCENE_MANIFEST_VERSION,
	SCENE_PAGE_RANGE,
	SCENE_RECIPES,
} from '$lib/render/optics/scene-recipes';
import { mirrorScene } from '../stage-6a-fixtures';

const traceState = vi.hoisted(() => ({
	inFlight: false,
	drained: false,
	fallbackSawInFlight: false,
	releasedReason: null as string | null,
}));

vi.mock('$lib/render/g4/ws6-caustic-continuation', async (importOriginal) => {
	const actual =
		await importOriginal<typeof import('$lib/render/g4/ws6-caustic-continuation')>();

	const makePublished = (epoch: OpenCausticContinuationInput['epoch']): CausticOutcome =>
		({
			status: 'published',
			epoch,
			sourcesKey: 'sun',
			identity: {
				sceneKey: 'scene',
				geometryKey: 'geom',
				shadingKey: 'shade',
				sourcesKey: 'sun',
				partitionGeneration: 'part',
				epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
			},
			casterKey: 'caster',
			maxCasterRoughness: 0.05,
			reflectance: [],
			candidate: {
				mesh: { estimatedBytes: 64 },
				bindings: [],
				readback: {
					domain: 'd1',
					qualified: false,
					causticStatus: 'provisional',
					withholdReason: null,
					provenance: {},
					caustic: { patches: null },
				},
				field: {
					status: 'provisional',
					basisKey: 'rgb',
					leaves: [],
					cellIds: [],
					values: new Float32Array(),
					power: new Float32Array(),
					basisDimension: 3,
				},
				uStore: null,
			},
			report: {
				status: 'published',
				labels: ['ws6-base'],
				reason: null,
				allocation: null,
				terminal: null,
				accuracy: null,
			},
		}) as unknown as CausticOutcome;

	return {
		...actual,
		async allocateCausticProductionPlan(
			input: Parameters<typeof actual.allocateCausticProductionPlan>[0],
		) {
			const baseCreated = createWs6ProductionPlan({
				replicateCount: 8,
				sources: [{ sourceId: 'sun', targetRoots: 8 * 4096, exponent: 0 }],
			});
			if (!baseCreated.ok) throw new Error(baseCreated.message);
			const basePlan = baseCreated.plan;
			const wholeCreated = createWs6ProductionPlan({
				replicateCount: 8,
				sources: [{ sourceId: 'sun', targetRoots: 8 * 8192, exponent: 1 }],
			});
			if (!wholeCreated.ok) throw new Error(wholeCreated.message);
			const wholePlan = wholeCreated.plan;
			input.observers?.beginLook?.(basePlan);
			return {
				ok: true as const,
				plan: wholePlan,
				allocation: {
					status: 'allocated' as const,
					reason: null,
					planKey: wholePlan.planKey,
					pilotReplicates: 8,
					pilotRootsPerReplicate: 2048,
					sources: [
						{
							sourceId: 'sun',
							allocatedRoots: 65536,
							actualRootsPerReplicate: 8192,
							budgetCapped: false,
							sparse: false,
							unresolvedFlags: [],
						},
					],
					unresolvedFlags: [],
					budgetCapped: false,
					receiver: { leaves: 16, bytes: 16 * 1440 },
				},
				guideKey: null,
				labels: ['ws6-allocation'],
			};
		},
		beginCausticLook(input: Parameters<typeof actual.beginCausticLook>[0]) {
			return {
				epoch: input.epoch,
				async adopt(opening: OpenCausticContinuationInput) {
					let released = false;
					let aheadDone: Promise<void> = Promise.resolve();
					const continuation: CausticContinuation = {
						continuationId: opening.continuationId,
						planKey: opening.plan.planKey,
						physicalKey: opening.physicalKey,
						realizationKey: opening.realizationKey,
						epochKey: opening.epochKey,
						captureKey: opening.captureKey,
						get sealedRanges() {
							return opening.plan.milestones[0]!.ranges;
						},
						get sealedBySource() {
							return { sun: new Array<number>(8).fill(4096) };
						},
						get released() {
							return released;
						},
						async extend(next) {
							// Simulate `traceAhead` starting GPU/CPU work before scoring capacity refusal.
							const lease = next.observers?.capacity?.reserve(
								'g4-resident-ahead',
								{ gpu: 4096, cpu: 2048 },
								'job-scratch',
							);
							traceState.inFlight = true;
							traceState.drained = false;
							aheadDone = new Promise<void>((resolve) => {
								setTimeout(() => {
									lease?.release();
									traceState.inFlight = false;
									traceState.drained = true;
									resolve();
								}, 40);
							});
							return {
								status: 'withheld',
								epoch: next.epoch,
								reason: 'capacity-admission-refused',
								detail: 'ws6-extension-scoring',
								report: {
									status: 'withheld',
									labels: ['capacity-admission-refused'],
									reason: 'capacity-admission-refused',
									allocation: null,
									terminal: null,
									accuracy: null,
								},
							} as unknown as Exclude<CausticOutcome, { status: 'published' }>;
						},
						async runStep() {
							return makePublished(opening.epoch);
						},
						release(reason: string) {
							released = true;
							traceState.releasedReason = reason;
						},
						drain() {
							return aheadDone;
						},
					};
					return { ok: true as const, continuation };
				},
				async end() {},
			};
		},
		async openCausticContinuation(opening: OpenCausticContinuationInput) {
			// Fallback sealed route enters here; verify abandoned traceAhead already drained.
			traceState.fallbackSawInFlight = traceState.inFlight;
			let released = false;
			const continuation: CausticContinuation = {
				continuationId: opening.continuationId,
				planKey: opening.plan.planKey,
				physicalKey: opening.physicalKey,
				realizationKey: opening.realizationKey,
				epochKey: opening.epochKey,
				captureKey: opening.captureKey,
				get sealedRanges() {
					return opening.plan.milestones.flatMap((m) => m.ranges);
				},
				get sealedBySource() {
					return { sun: new Array<number>(8).fill(8192) };
				},
				get released() {
					return released;
				},
				async extend() {
					return null;
				},
				async runStep() {
					return makePublished(opening.epoch);
				},
				release() {
					released = true;
				},
				drain() {
					return Promise.resolve();
				},
			};
			return { ok: true as const, continuation };
		},
	};
});

function requestProduct(
	id: number,
	epoch: OpenCausticContinuationInput['epoch'],
	snapshotId: string,
	recipe: string,
	value: unknown,
): RequestProduct {
	const encoded = encodePackedPayload(value, 8 << 20);
	return {
		family: 'request-product',
		realm: 1,
		snapshotId,
		token: {
			id,
			project: epoch.project,
			epoch,
			acceptedRevision: `rev-${epoch.acceptance}`,
			dependencySignature: 'v1-scene',
			producer: recipe,
			producerVersion: '1',
			purpose: 'accepted',
			deviceGeneration: 1,
		},
		recipe: {
			name: recipe,
			version: '1',
			sourceMask: [],
			pathMask: [],
			pageRange: SCENE_PAGE_RANGE,
			resolution: 1,
			seedRange: [0, 0],
		},
		input: encoded.schema,
		inputBuffers: encoded.buffers,
	};
}

describe('WS6 scene-host extension refusal retirement', () => {
	it('drains in-flight traceAhead and releases job-scratch before returning refusal and starting fallback', async () => {
		const fixture = await mirrorScene();
		const epoch = fixture.epoch();
		const epochKey = `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`;
		const snapshotId = 'snap-drain';
		const prepared = await createOpticalCapture()([fixture.floor, fixture.mirror], epoch, null);
		const update = { ...prepared.update, meshes: [] };
		const encoded = encodeReferencePayload({ update, meshes: prepared.update.meshes });
		const installMessage: InstallSnapshot = {
			family: 'install-snapshot',
			requestId: 1,
			realm: 1,
			deviceGeneration: 1,
			epoch,
			acceptedRevision: `rev-${epoch.acceptance}`,
			dependencySignature: 'v1-scene',
			snapshotId,
			manifest: {
				version: SCENE_MANIFEST_VERSION,
				hash: epochKey,
				geometryHash: '',
				coverageHash: '',
				textureHash: '',
				byteLength: encoded.buffers.reduce((sum, bytes) => sum + bytes.byteLength, 0),
			},
			changed: encoded.buffers.map((bytes, index) => ({
				name: `c${index}`,
				bytes,
				byteLength: bytes.byteLength,
			})),
			content: encoded.schema,
			released: [],
		};
		const created = createSceneHost();
		const host = created.host();
		const responses: BoundedWorkerResponse[] = [];
		const receive = (message: unknown) => host.receive(message, (r) => responses.push(r));
		const product = async <T,>(
			id: number,
			recipe: string,
			value: unknown,
		): Promise<{ final: T; pages: T[] }> => {
			await receive(requestProduct(id, epoch, snapshotId, recipe, value));
			const msgs = responses.filter(
				(r): r is ProductResponse => r.family === 'product' && r.tokenId === id,
			);
			const finalPage = msgs.at(-1)?.page;
			if (!finalPage?.payload)
				throw new Error(
					`no product payload for ${recipe}: ${JSON.stringify(
						responses.map((r) => {
							const o = r as unknown as Record<string, unknown>;
							return { family: o.family, tokenId: o.tokenId, ok: o.ok, reason: o.reason, error: o.error };
						}),
					)}`,
				);
			const decodedPages = msgs
				.slice(0, -1)
				.filter((m) => m.page?.payload)
				.map((m) => decodePayload<T>(m.page!.payload!, [m.page!.bytes]));
			return {
				final: decodePayload<T>(finalPage.payload, [finalPage.bytes]),
				pages: decodedPages,
			};
		};
		try {
			await receive(installMessage);
			const job = fixture.causticJob({
				replicates: 8,
				rootsPerReplicate: 4096,
				cellSizeM: 0.5,
				maxLeaves: 2048,
			});
			const baseIds = {
				continuationId: 'cont-base-drain',
				tokenId: 10,
				physicalKey: 'phys-drain',
				realizationKey: 'real-drain',
				epochKey,
				captureKey: 'cap-drain',
			};
			const allocated = await product<{
				reply: Ws6AllocationReply | null;
				base?: {
					plan: Ws6ProductionPlan;
					reply: Ws6MilestoneReply<CausticResidentPublished>;
				};
			}>(10, SCENE_RECIPES.causticAllocate.name, {
				epoch,
				job,
				key: 'phys-drain',
				base: baseIds,
			});
			expect(allocated.final.reply?.ok).toBe(true);
			if (!allocated.final.reply?.ok) return;
			expect(allocated.final.reply.contract).toBe(WS6_ALLOCATION_REPLY_CONTRACT);
			expect(allocated.final.reply.labels).toEqual(['ws6-allocation']);
			const basePage = allocated.pages.find((p) => p.base)?.base;
			expect(basePage?.reply.outcome).toBe('publication');
			expect(created.causticContinuationCount()).toBe(1);

			const wholePlan = allocated.final.reply.plan;
			const refused = await product<{
				reply: Ws6MilestoneReply<CausticResidentPublished> | null;
			}>(11, SCENE_RECIPES.causticMilestone.name, {
				epoch,
				job,
				plan: wholePlan,
				request: {
					contract: WS6_MILESTONE_REQUEST_CONTRACT,
					...baseIds,
					tokenId: 11,
					planKey: wholePlan.planKey,
					step: 1,
					expectedContinuationId: baseIds.continuationId,
					extendsPlanKey: basePage!.plan.planKey,
					ranges: wholePlan.milestones[1]!.ranges,
					finalSeal: true,
				},
			});

			// At the exact moment the refused milestone returns, abandoned traceAhead must
			// already be drained and its job-scratch leases released.
			expect(refused.final.reply?.outcome).toBe('withheld');
			expect(refused.final.reply?.reason).toBe('capacity-admission-refused');
			expect(traceState.releasedReason).toBe('capacity-admission-refused');
			expect(traceState.drained).toBe(true);
			expect(traceState.inFlight).toBe(false);
			expect(created.causticContinuationCount()).toBe(0);
			expect(created.capacity.stats().byClass['job-scratch']).toEqual({ gpu: 0, cpu: 0 });

			// Fallback sealed route proceeds with zero overlap against abandoned traceAhead.
			const fallback = await product<{
				reply: Ws6MilestoneReply<CausticResidentPublished> | null;
			}>(12, SCENE_RECIPES.causticMilestone.name, {
				epoch,
				job,
				plan: wholePlan,
				request: {
					contract: WS6_MILESTONE_REQUEST_CONTRACT,
					continuationId: 'cont-fallback-sealed',
					tokenId: 12,
					physicalKey: 'phys-drain',
					realizationKey: 'real-fallback',
					planKey: wholePlan.planKey,
					epochKey,
					captureKey: 'cap-drain',
					step: 0,
					ranges: wholePlan.milestones[0]!.ranges,
					finalSeal: false,
				},
			});
			expect(fallback.final.reply?.outcome).toBe('publication');
			expect(traceState.fallbackSawInFlight).toBe(false);
			expect(created.capacity.stats().byClass['job-scratch']).toEqual({ gpu: 0, cpu: 0 });
		} finally {
			host.dispose();
		}
	});
});
