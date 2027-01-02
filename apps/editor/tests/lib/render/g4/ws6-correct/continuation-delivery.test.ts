/**
 * WS6-correct · single-continuation milestone protocol through the scene host,
 * worker client and caustic controller.
 *
 * Exercises (a) the controller's first-light 8 × 512 publication followed by
 * one WS6 delivery transaction with reachable first/refining/settled labels,
 * withheld/cancel/fallback paths, and (b) the real worker recipe with a tiny
 * canonical-aligned plan so no-retrace stepping, resident generation install,
 * protocol refusal and continuation release are exercised end to end.
 */
import { solveTurn, type LockManagerLike, type SolveTurn } from '$lib/render/optics/site-locks';
import { describe, expect, it } from 'vitest';
import { Group, Mesh, MeshStandardMaterial, PlaneGeometry } from 'three';
import { createOpticalCapture } from '$lib/render/optics/capture';
import type {
	BoundedWorkerResponse,
	InstallSnapshot,
	ProductResponse,
	RequestProduct,
} from '$lib/render/optics/bounded-protocol';
import { decodePayload, encodePackedPayload, encodeReferencePayload } from '$lib/render/optics/payload';
import { createSceneHost } from '$lib/render/optics/scene-host';
import {
	SCENE_MANIFEST_VERSION,
	SCENE_PAGE_RANGE,
	SCENE_RECIPES,
} from '$lib/render/optics/scene-recipes';
import type { Epoch } from '$lib/render/optics/types';
import {
	createCausticController,
	type CausticControllerClient,
	type CausticControllerEvent,
} from '$lib/render/g4/caustic-controller';
import type {
	CausticAllocationReport,
	CausticJob,
	CausticOutcome,
	CausticReport,
} from '$lib/render/g4/caustic-producer';
import { buildWs6CoverageReport } from '$lib/render/g4/ws6-coverage-accounting';
import type { CausticResidentPublished } from '$lib/render/g4/resident-generation';
import type { D1Settled } from '$lib/render/skylight/bounce-d1';
import {
	createWs6ProductionPlan,
	ws6PlanKey,
	type Ws6ProductionPlan,
} from '$lib/render/g4/ws6-allocation';
import {
	WS6_ALLOCATION_REPLY_CONTRACT,
	WS6_MILESTONE_REPLY_CONTRACT,
	WS6_MILESTONE_REQUEST_CONTRACT,
	ws6BaseRequest,
	ws6ExtendedPlan,
	type Ws6AllocationReply,
	type Ws6BaseIds,
	type Ws6MilestoneReply,
	type Ws6MilestoneRequest,
	createWs6DeliveryTransaction,
} from '$lib/render/g4/ws6-delivery';
import { mirrorScene } from '../stage-6a-fixtures';
import { setup, until as untilHarness } from '../stage-6a-worker-harness';

const EPOCH: Epoch = { project: 'ws6-test', source: 1, assets: 0, acceptance: 1 };
const epochKeyOf = (epoch: Epoch) =>
	`${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`;

function cumulativeRanges(plan: Ws6ProductionPlan, step: number) {
	return plan.milestones
		.slice(0, step + 1)
		.flatMap((milestone) => milestone.ranges.map((range) => ({ ...range })));
}

function publicationReply(
	request: Ws6MilestoneRequest,
	plan: Ws6ProductionPlan,
	candidate = residentPublished(EPOCH),
): Ws6MilestoneReply<CausticResidentPublished> {
	const walked = request.extendsPlanKey === undefined ? plan : ws6ExtendedPlan(plan);
	const milestone = walked.milestones[request.step]!;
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
		captureKey: request.captureKey,
		step: request.step,
		finalSeal: request.finalSeal,
		sealedRanges: cumulativeRanges(walked, request.step),
		sealedBySource,
		outcome: 'publication',
		candidate,
	};
}

function canonicalPlan(exponent = 1, sourceIds = ['sun']): Ws6ProductionPlan {
	const targetRoots = 32768 * 2 ** exponent;
	const created = createWs6ProductionPlan({
		sources: sourceIds.map((sourceId) => ({ sourceId, targetRoots, exponent })),
		replicateCount: 8,
	});
	if (!created.ok) throw new Error(created.message);
	return created.plan;
}

function tinyPlan(steps = 2, replicateCount = 2, sourceIds = ['sun']): Ws6ProductionPlan {
	const perStep = 256;
	const targetPerReplicate = perStep * steps;
	const targetRoots = targetPerReplicate * replicateCount;
	const sources = sourceIds.map((sourceId) => ({
		sourceId,
		targetRoots,
		targetPerReplicate,
		capRoots: targetRoots,
		exponent: steps - 1,
		sparse: false,
		unresolvedFlags: [],
		planReasons: [],
		milestones: Array.from({ length: steps }, (_, step) => ({
			sourceId,
			step,
			cumulativeRootsTotal: perStep * (step + 1) * replicateCount,
			cumulativePerReplicate: perStep * (step + 1),
			appendTotal: perStep * replicateCount,
			appendPerReplicate: perStep,
		})),
	}));
	const milestones = Array.from({ length: steps }, (_, step) => ({
		step,
		sources: sources.map((source) => ({ ...source.milestones[step]! })),
		ranges: sources.flatMap((source) =>
			Array.from({ length: replicateCount }, (_, replicateIndex) => ({
				sourceId: source.sourceId,
				replicateIndex,
				firstOrdinal: perStep * step,
				count: perStep,
			})),
		),
	}));
	const plan = {
		contract: 'g4-ws6-production-plan/v1',
		replicateCount,
		sources,
		workRoots: targetRoots * sourceIds.length,
		milestones,
		unresolvedFlags: [],
		planReasons: [],
		deterministicZeroSources: [],
	} as unknown as Ws6ProductionPlan;
	return { ...plan, planKey: ws6PlanKey(plan) };
}

function allocationFor(plan: Ws6ProductionPlan): CausticAllocationReport {
	return {
		status: 'allocated',
		reason: null,
		planKey: plan.planKey,
		pilotReplicates: 1,
		pilotRootsPerReplicate: 32,
		sources: plan.sources.map((source) => ({
			sourceId: source.sourceId,
			allocatedRoots: source.targetRoots,
			actualRootsPerReplicate: source.targetPerReplicate,
			budgetCapped: false,
			sparse: source.sparse,
			unresolvedFlags: [...source.unresolvedFlags],
		})),
		unresolvedFlags: [],
		budgetCapped: false,
		receiver: { leaves: 256, bytes: 256 * 1440 },
	};
}

function fakeReport(labels: string[]): CausticReport {
	return {
		version: 'g4-caustic-producer/1',
		route: 'd1-coupled',
		spectral: {} as never,
		dispersiveReplay: {} as never,
		receiverFamilies: [],
		lifecycle: {} as never,
		modes: {} as never,
		casters: ['mirror-material'],
		casterAdmission: [],
		transmissionFallback: null,
		coarserAreas: [],
		sources: ['sun'],
		untransported: [],
		cellSizeM: 0.5,
		roots: 512,
		rootRanges: [],
		gathered: [],
		slices: 1,
		timingsMs: {},
		memory: null,
		variability: null,
		reconstruction: null,
		allocation: null,
		guideKey: null,
		labels,
		detail: null,
	};
}

let generationSerial = 0;
function residentPublished(
	epoch: Epoch,
	labels: string[] = [],
	cellSizeM = 0.5,
): CausticResidentPublished {
	generationSerial += 1;
	return {
		status: 'published',
		epoch,
		sourcesKey: 'sun',
		generation: {
			contract: 'g4-caustic-generation/v1',
			generationId: `gen-${generationSerial}`,
			epochKey: epochKeyOf(epoch),
			patchKeysDigest: 'digest',
			residentBytes: 1024,
			readback: {} as never,
			reflectance: [['mat', { rho: [0.5, 0.5, 0.5] }]],
			providerAvailable: false,
		},
		identity: {
			snapshotKey: 'snapshot',
			partitionGeneration: 'partition',
			coverageRevision: 'coverage',
			contactRevision: 'contact',
			basisKey: 'basis',
		},
		casterKey: 'mirror-material',
		maxCasterRoughness: 0,
		report: { ...fakeReport(labels), cellSizeM },
	};
}

function controllerHarness(options: {
	readonly canonical?: boolean;
	readonly withAllocate?: boolean;
	readonly allocationReply?: () => Ws6AllocationReply | null;
	readonly sustainedLatencyBreach?: () => boolean;
	readonly picturing?: () => 'waiting' | 'tracing' | null;
	readonly turn?: SolveTurn;
	readonly firstLight?: () => CausticResidentPublished | CausticOutcome;
	/** The base that the worker traces while it plans, sent before the plan. */
	readonly base?: Ws6ProductionPlan;
	/** The page has no room for any step. */
	readonly noRoom?: boolean;
	/** The plan that follows a base is answered only after this. */
	readonly planHeld?: Promise<void>;
	readonly onMilestone?: (
		request: Ws6MilestoneRequest,
		plan: Ws6ProductionPlan,
		context: { readonly epoch: Epoch },
	) => Promise<Ws6MilestoneReply<CausticResidentPublished> | null>;
}) {
	const root = new Group();
	const mirrorMat = new MeshStandardMaterial({ metalness: 1, roughness: 0 });
	root.add(new Mesh(new PlaneGeometry(1, 1), mirrorMat));
	const settled: D1Settled = {
		serial: 1,
		sources: {
			sky: null,
			lights: [
				{
					kind: 'distant',
					key: 'sun',
					direction: [0, 1, 0],
					irradiance: [10, 10, 10],
				},
			],
			key: 'sun',
		} as unknown as D1Settled['sources'],
		reflectance: [[mirrorMat.uuid, { rho: [0, 0, 0], labels: [] }]],
		labels: [],
	};
	const causticCalls: {
		readonly job: CausticJob;
		readonly purpose?: string;
		readonly next?: { readonly key: string; readonly job: CausticJob };
	}[] = [];
	const allocateCalls: { readonly job: CausticJob }[] = [];
	const milestoneCalls: {
		readonly job: CausticJob;
		readonly request: Ws6MilestoneRequest;
		readonly plan: Ws6ProductionPlan;
		readonly purpose?: string;
	}[] = [];
	const releasedContinuations: string[] = [];
	const releasedGenerations: string[] = [];
	const baseIds: Ws6BaseIds[] = [];
	/** What a move to another view takes along: settled light only. */
	const handedOver: unknown[] = [];
	let handOver = () => {};
	const client: CausticControllerClient = {
		keep: (_name, product) => {
			handedOver.push(product);
			return true;
		},
		onHandOver: (hand) => {
			handOver = hand;
			return () => {};
		},
		epoch: () => EPOCH,
		dependencyKey: () => 'dep-1',
		residencyKey: () => 'realm:1:snap:1',
		caustic: async (job, _dependency, _signal, callOptions) => {
			causticCalls.push({ job, purpose: callOptions?.purpose, next: callOptions?.next });
			if (options.firstLight) return options.firstLight() as CausticResidentPublished;
			return residentPublished(EPOCH, ['ws6-launch-guide']);
		},
		...(options.withAllocate === false
			? {}
			: {
					causticAllocate: async (job, _dependency, _signal, requester) => {
						allocateCalls.push({ job });
						if (options.base && requester) {
							baseIds.push(requester.ids);
							requester.deliver({
								plan: options.base,
								reply: publicationReply(
									ws6BaseRequest(requester.ids, options.base),
									options.base,
								),
							});
							await (options.planHeld ?? new Promise((resolve) => setTimeout(resolve, 5)));
						}
						if (options.allocationReply) return options.allocationReply();
						const plan = canonicalPlan(1, ['sun']);
						return {
							contract: WS6_ALLOCATION_REPLY_CONTRACT,
							ok: true,
							plan,
							allocation: allocationFor(plan),
							guideKey: 'guide',
							labels: ['ws6-allocation'],
						};
					},
				}),
		causticMilestone: async (job, request, plan, _dependency, _signal, callOptions) => {
			milestoneCalls.push({ job, request, plan, purpose: callOptions?.purpose });
			if (options.onMilestone) return options.onMilestone(request, plan, { epoch: EPOCH });
			return publicationReply(request, plan, residentPublished(EPOCH, [], 0.125));
		},
		releaseCausticContinuation: async (continuationId) => {
			releasedContinuations.push(continuationId);
			return { acknowledged: true, released: true };
		},
		releaseCausticGeneration: async (generationId) => {
			releasedGenerations.push(generationId);
			return true;
		},
	};
	const events: CausticControllerEvent[] = [];
	const controller = createCausticController({
		client,
		settled: () => settled,
		roots: () => [root],
		invalidate: () => {},
		budget: options.canonical === false
			? { replicates: 2, rootsPerReplicate: 128, cellSizeM: 0.25 }
			: { replicates: 8, rootsPerReplicate: 8192, cellSizeM: 0.25 },
		...(options.sustainedLatencyBreach
			? { sustainedLatencyBreach: options.sustainedLatencyBreach }
			: {}),
		...(options.picturing ? { picturing: options.picturing } : {}),
		...(options.turn ? { turn: options.turn } : {}),
		...(options.noRoom
			? {
					capacity: {
						admitTimeline: () => ({
							ok: false,
							refusal: { domain: 'cpu', deficitBytes: 1 },
						}),
					} as unknown as NonNullable<
						Parameters<typeof createCausticController>[0]['capacity']
					>,
				}
			: {}),
	});
	controller.observe((event) => events.push(event));
	return {
		controller,
		events,
		settled,
		causticCalls,
		allocateCalls,
		milestoneCalls,
		releasedContinuations,
		releasedGenerations,
		baseIds,
		/** As the view does when it moves, and says what went with it. */
		handOver: () => {
			handOver();
			return handedOver;
		},
	};
}

async function until(check: () => boolean, timeoutMs = 5000): Promise<void> {
	const started = performance.now();
	while (!check()) {
		if (performance.now() - started > timeoutMs) throw new Error('timeout');
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
}

describe('WS6 controller single-continuation protocol', () => {
	it('publishes first light, then refines and settles one continuation with reachable labels', async () => {
		const harness = controllerHarness({ canonical: true });
		try {
			expect(harness.controller.read()).toBeNull();
			await until(
				() => harness.milestoneCalls.length === 2 && !harness.controller.stats().running,
			);
			expect(harness.causticCalls).toHaveLength(1);
			const firstLight = harness.causticCalls[0]!;
			expect(firstLight.purpose).toBe('first-valid');
			expect(firstLight.job.designEpochTag).toBe('first-light');
			expect(firstLight.job.budget).toMatchObject({ replicates: 8, rootsPerReplicate: 512 });
			// A large scene gets a coarser first picture; a small one keeps its full resolution.
			expect(firstLight.job.budget?.coarsenAbove).toBeLessThanOrEqual(16_384);
			expect(harness.allocateCalls).toHaveLength(1);
			expect(harness.allocateCalls[0]!.job.budget).toMatchObject({
				replicates: 8,
				rootsPerReplicate: 8192,
			});
			expect(harness.milestoneCalls.map((call) => call.request.step)).toEqual([0, 1]);
			expect(harness.milestoneCalls.map((call) => call.purpose)).toEqual([
				'first-valid',
				'settled',
			]);
			for (const call of harness.milestoneCalls) {
				expect(call.job.designEpochTag).toBeUndefined();
				expect(call.request.contract).toBe(WS6_MILESTONE_REQUEST_CONTRACT);
				expect(call.request.expectedContinuationId).toBe(
					call.request.step === 0 ? undefined : call.request.continuationId,
				);
									expect(call.request.finalSeal).toBe(call.request.step === 1);
				expect(call.plan.planKey).toBe(canonicalPlan(1).planKey);
				expect(call.job.ws6Allocation?.status).toBe('allocated');
				expect(call.job.ws6Allocation?.planKey).toBe(call.plan.planKey);
				expect(call.job.ws6Allocation?.pilotReplicates).toBe(1);
			}
			const publishedReasons = harness.events
				.filter((event) => event.event === 'published')
				.map((event) => event.reason ?? '');
			expect(publishedReasons).toHaveLength(3);
			expect(publishedReasons[0]!.split(',')).toContain('first');
			expect(publishedReasons[1]!.split(',')).toContain('refining');
			expect(publishedReasons[2]!.split(',')).toContain('settled');
			const stats = harness.controller.stats();
			expect(stats.starts).toBe(1);
			expect(stats.published).toBe(1);
			expect(stats.running).toBe(false);
			expect(stats.lastStatus).toBe('published');
			expect(stats.lastReason).toBeNull();
			expect(stats.ws6Milestones).toBe(2);
			expect(stats.ws6Progress?.state).toBe('settled');
			expect(stats.ws6FirstLightMs).not.toBeNull();
			expect(stats.retainedKey).toBeTruthy();
			expect(stats.generationId).toBe(`gen-${generationSerial}`);
			expect(harness.releasedContinuations).toHaveLength(1);
			expect(harness.controller.read()).not.toBeNull();
		} finally {
			harness.controller.dispose();
		}
	});

	it('plans the solve once the view has its first picture, and does not wait for one that never rests', async () => {
		let picturing: 'waiting' | 'tracing' | null = 'waiting';
		const h = controllerHarness({ picturing: () => picturing });
		h.controller.read();
		await until(() => h.causticCalls.length === 1);
		const [first] = h.causticCalls;
		expect(first!.next?.job.designEpochTag).toBeUndefined();
		await new Promise((resolve) => setTimeout(resolve, 200));
		picturing = 'tracing';
		await new Promise((resolve) => setTimeout(resolve, 1800));
		expect(h.allocateCalls).toHaveLength(0);
		picturing = null;
		await until(() => h.allocateCalls.length === 1, 500);
		expect(first!.next?.job).toEqual(h.allocateCalls[0]!.job);
		h.controller.dispose();

		const restless = controllerHarness({ picturing: () => 'waiting' });
		restless.controller.read();
		await until(() => restless.allocateCalls.length === 1, 3000);
		restless.controller.dispose();
	});

	it('solves one world of the site in full at a time, and passes the turn on however it ends', async () => {
		/** Locks as a browser keeps them for all tabs and workers of a site. */
		let last: Promise<unknown> = Promise.resolve();
		const locks: LockManagerLike = {
			request: (_name, { signal }, run) => {
				const before = last;
				const mine = new Promise((resolve, reject) => {
					signal.addEventListener('abort', () => reject(signal.reason));
					void before.catch(() => {}).then(() => resolve(signal.aborted ? null : run()));
				});
				last = Promise.allSettled([before, mine]);
				return mine;
			},
		};
		const turn = solveTurn(locks);
		let finish: () => void = () => {};
		const held = new Promise<null>((resolve) => (finish = () => resolve(null)));
		const first = controllerHarness({ turn, onMilestone: () => held });
		first.controller.read();
		await until(() => first.milestoneCalls.length === 1);
		// The second has its first light at once, and only then waits.
		const second = controllerHarness({ turn });
		second.controller.read();
		await until(() => second.events.some((event) => event.event === 'published'));
		// A third gives up while it waits, and holds nobody up.
		const third = controllerHarness({ turn });
		third.controller.read();
		await until(() => third.events.some((event) => event.event === 'published'));
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(second.allocateCalls).toHaveLength(0);
		expect(second.controller.stats().running).toBe(true);
		third.controller.dispose();
		// The first is stopped in the middle of its solve.
		first.controller.dispose();
		await until(() => second.milestoneCalls.length === 2 && !second.controller.stats().running);
		expect(third.milestoneCalls).toHaveLength(0);
		// The second has ended by itself, so the turn is free again.
		const fourth = controllerHarness({ turn });
		fourth.controller.read();
		await until(() => fourth.milestoneCalls.length === 2 && !fourth.controller.stats().running);
		finish();
		second.controller.dispose();
		fourth.controller.dispose();
	});

	it('asks the worker for nothing more once it was stopped while it waited for its turn', async () => {
		const turn: SolveTurn = (signal) =>
			new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
		const h = controllerHarness({ turn });
		h.controller.read();
		await until(() => h.events.some((event) => event.event === 'published'));
		(h.settled as { serial: number }).serial = 2;
		(h.settled.sources as { key: string }).key = 'sun-edited';
		h.controller.read();
		await until(() => h.causticCalls.length === 2);
		await new Promise((resolve) => setTimeout(resolve, 20));
		// Such a request would take the place of the one the new update makes.
		expect(h.allocateCalls).toHaveLength(0);
		expect(h.events.filter((event) => event.event === 'stale-rejected')).toHaveLength(1);
		h.controller.dispose();
	});

	it('takes a turn when retained light was to answer but a fresh plan came', async () => {
		const answered = () => {
			const plan = canonicalPlan(1, ['sun']);
			return { plan, allocation: allocationFor(plan) };
		};
		const run = async (retained: boolean) => {
			let give: () => void = () => {};
			let asked = 0;
			const h = controllerHarness({
				turn: () => {
					asked++;
					return new Promise((resolve) => (give = () => resolve(() => {})));
				},
				firstLight: () =>
					({ status: 'cancelled', reason: 'relight-ready', epoch: EPOCH }) as CausticOutcome,
				allocationReply: () => {
					const { plan, allocation } = answered();
					return {
						contract: WS6_ALLOCATION_REPLY_CONTRACT,
						ok: true,
						plan,
						allocation: retained
							? {
									...allocation,
									reason: 'relight-reused',
									pilotReplicates: 0,
									pilotRootsPerReplicate: 0,
								}
							: allocation,
						guideKey: null,
						labels: [],
					};
				},
			});
			h.controller.read();
			await until(() => (retained ? h.milestoneCalls.length === 2 : asked === 1));
			await new Promise((resolve) => setTimeout(resolve, 20));
			const before = { asked, milestones: h.milestoneCalls.length };
			give();
			await until(() => h.milestoneCalls.length === 2 && !h.controller.stats().running);
			h.controller.dispose();
			return before;
		};
		expect(await run(false)).toEqual({ asked: 1, milestones: 0 });
		expect(await run(true)).toEqual({ asked: 0, milestones: 2 });
	});

	it('starts again what the absence of the view cancelled, but only once it is back', async () => {
		let away = true;
		const h = controllerHarness({ allocationReply: () => (away ? null : allocated()) });
		const allocated = (): Ws6AllocationReply => {
			const plan = canonicalPlan(1, ['sun']);
			return {
				contract: WS6_ALLOCATION_REPLY_CONTRACT,
				ok: true,
				plan,
				allocation: allocationFor(plan),
				guideKey: null,
				labels: [],
			};
		};
		h.controller.read();
		await until(() => h.controller.stats().cancelled === 1);
		away = false;
		h.controller.read();
		expect(h.controller.stats().starts).toBe(1);
		h.controller.resume();
		h.controller.read();
		expect(h.controller.stats().starts).toBe(2);
		await until(() => h.milestoneCalls.length === 2 && !h.controller.stats().running);
		expect(h.controller.stats().lastStatus).toBe('published');
		h.controller.dispose();
	});

	it('keeps one scene identity when milestones refine the first light cells', async () => {
		const harness = controllerHarness({ canonical: true });
		const seen: unknown[] = [];
		try {
			harness.controller.observe((event) => {
				if (event.event === 'published')
					queueMicrotask(() => seen.push(harness.controller.read()?.identity.dependencies));
			});
			harness.controller.read();
			await until(
				() => harness.milestoneCalls.length === 2 && !harness.controller.stats().running,
			);
			await until(() => seen.length === 3);
			// A changed dependency within one scene revision reads as an edit and hides the light.
			expect(seen[0]).toBeTruthy();
			expect(seen[1]).toEqual(seen[0]);
			expect(seen[2]).toEqual(seen[0]);
			expect(harness.controller.stats().lastReport?.cellSizeM).toBe(0.125);
		} finally {
			harness.controller.dispose();
		}
	});

	it('releases the first-light incumbent and surfaces a withheld continuation refusal', async () => {
		const harness = controllerHarness({
			canonical: true,
						onMilestone: async (request, plan) => {
				// Truthful refusal: nothing sealed, zero committed roots.
				const sealedBySource: Record<string, number[]> = {};
				for (const source of plan.sources) {
					sealedBySource[source.sourceId] = new Array(plan.replicateCount).fill(0);
				}
				return {
					contract: WS6_MILESTONE_REPLY_CONTRACT,
					continuationId: request.continuationId,
					tokenId: request.tokenId,
					physicalKey: request.physicalKey,
					realizationKey: request.realizationKey,
					planKey: request.planKey,
					epochKey: request.epochKey,
					captureKey: request.captureKey,
					step: request.step,
					finalSeal: request.finalSeal,
					sealedRanges: [],
					sealedBySource,
					outcome: 'withheld',
					flags: { invalidSolver: true },
					reason: 'ws6-reconstruction-invalid-solver',
				};
			},
		});
		try {
			harness.controller.read();
			await until(() => harness.controller.stats().withheld === 1);
			const stats = harness.controller.stats();
			expect(stats.published).toBe(1);
			expect(stats.withheld).toBe(1);
			expect(stats.running).toBe(false);
			expect(stats.lastStatus).toBe('withheld');
			expect(stats.lastReason).toBe('ws6-reconstruction-invalid-solver');
			expect(stats.retainedOutcome).toBe('withheld');
			expect(stats.retainedKey).toBeNull();
			expect(harness.releasedGenerations).toHaveLength(1);
			expect(harness.controller.read()).toBeNull();
			expect(harness.releasedContinuations).toHaveLength(1);
			expect(harness.events.some((event) => event.event === 'withheld')).toBe(true);
		} finally {
			harness.controller.dispose();
		}
	});

	it('keeps the first look, says so and solves the next edit when the final look breaks', async () => {
		const harness = controllerHarness({
			canonical: true,
			onMilestone: async (request, plan) =>
				request.step === 0
					? publicationReply(request, plan)
					: {
							...publicationReply(request, plan),
							sealedRanges: [],
							sealedBySource: Object.fromEntries(
								plan.sources.map(({ sourceId }) => [sourceId, new Array(plan.replicateCount).fill(0)]),
							),
							outcome: 'withheld' as const,
							candidate: undefined,
							reason: 'worker-caustic-error',
							detail: 'the scorer ran out of room',
						},
		});
		try {
			harness.controller.read();
			await until(() => harness.controller.stats().withheld === 1);
			const { generationId, ...stats } = harness.controller.stats();
			expect(stats).toMatchObject({ lastStatus: 'published', lastReason: 'worker-caustic-error: the scorer ran out of room', running: false });
			expect(stats.lastReport?.labels).toContain('refinement-failed');
			expect(stats.ws6Milestones).toBe(1);
			for (let i = 0; i < 5; i++) {
				expect(harness.controller.read()).not.toBeNull();
				expect(harness.controller.stats()).toMatchObject({ starts: 1, generationId });
			}
			expect(harness.releasedGenerations).not.toContain(generationId);
			expect(harness.releasedContinuations).toHaveLength(1);
			(harness.settled.sources as { key: string }).key = 'edited';
			expect(harness.controller.read()).toBeNull();
			expect(harness.releasedGenerations).toContain(generationId);
			await until(() => harness.controller.stats().starts === 2);
		} finally {
			harness.controller.dispose();
		}
	});

	it('releases the first-light incumbent when allocation returns terminal withheld or absent', async () => {
		for (const status of ['withheld', 'absent'] as const) {
			const harness = controllerHarness({
				canonical: true,
				allocationReply: () =>
					({
						contract: WS6_ALLOCATION_REPLY_CONTRACT,
						ok: false,
						outcome: {
							status,
							epoch: EPOCH,
							reason: status === 'withheld' ? 'failed-physical-law' : 'no-transported-source',
							report: fakeReport([status === 'withheld' ? 'failed-physical-law' : 'no-transported-source']),
						},
					}) as unknown as Ws6AllocationReply,
			});
			try {
				harness.controller.read();
				await until(
					() => harness.controller.stats()[status === 'withheld' ? 'withheld' : 'absent'] === 1,
				);
				const stats = harness.controller.stats();
				expect(stats.retainedKey).toBeNull();
				expect(stats.generationId).toBeNull();
				expect(harness.releasedGenerations).toHaveLength(1);
				expect(harness.controller.read()).toBeNull();
			} finally {
				harness.controller.dispose();
			}
		}
	});

	it('keeps first light as a limited result when allocation is refused for capacity', async () => {
		const harness = controllerHarness({
			canonical: true,
			allocationReply: () =>
				({
					contract: WS6_ALLOCATION_REPLY_CONTRACT,
					ok: false,
					outcome: {
						status: 'withheld',
						epoch: EPOCH,
						reason: 'capacity-admission-refused',
						report: fakeReport(['capacity-admission-refused']),
					},
				}) as unknown as Ws6AllocationReply,
		});
		try {
			harness.controller.read();
			await until(() => harness.controller.stats().withheld === 1);
			for (let i = 0; i < 5; i++) {
				expect(harness.controller.read()).not.toBeNull();
				await new Promise((resolve) => setTimeout(resolve, 0));
			}
			const stats = harness.controller.stats();
			expect(stats.starts).toBe(1);
			expect(stats.running).toBe(false);
			expect(stats.generationId).not.toBeNull();
			expect(stats.lastReason).toBe('capacity-admission-refused');
			expect(stats.ws6FirstLightMs).not.toBeNull();
			expect(harness.allocateCalls).toHaveLength(1);
			expect(harness.milestoneCalls).toHaveLength(0);
			expect(harness.releasedGenerations).toHaveLength(0);
		} finally {
			harness.controller.dispose();
		}
	});

	it('retries a cancelled transaction after D1 resettles instead of reusing provisional first light', async () => {
		let milestoneAttempts = 0;
		const harness = controllerHarness({
			canonical: true,
			onMilestone: async (request, plan) => {
				milestoneAttempts += 1;
				if (milestoneAttempts === 1) return null;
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
					captureKey: request.captureKey,
					step: request.step,
					finalSeal: request.finalSeal,
					sealedRanges: cumulativeRanges(plan, request.step),
					sealedBySource,
					outcome: 'publication',
					candidate: residentPublished(EPOCH),
				};
			},
		});
		try {
			harness.controller.read();
			await until(
				() =>
					harness.controller.stats().cancelled === 1 &&
					!harness.controller.stats().running,
			);
			expect(harness.controller.stats().retainedKey).toBeTruthy();
			expect(harness.causticCalls).toHaveLength(1);
			// Same D1 serial: no hot retry and the provisional first light may display.
			expect(harness.controller.read()).not.toBeNull();
			expect(harness.causticCalls).toHaveLength(1);
			// D1 resettles: the provisional product must not short-circuit the retry.
			(harness.settled as { serial: number }).serial = 2;
			harness.controller.read();
			await until(
				() =>
					harness.controller.stats().ws6Milestones >= 2 &&
					!harness.controller.stats().running,
			);
			expect(harness.causticCalls).toHaveLength(2);
			expect(harness.controller.stats().lastStatus).toBe('published');
			expect(harness.controller.stats().ws6Progress?.state).toBe('settled');
		} finally {
			harness.controller.dispose();
		}
	});

	it('reuses a provisional product while the WS6 job is still running', async () => {
		const deferred: {
			readonly request: Ws6MilestoneRequest;
			readonly plan: Ws6ProductionPlan;
			readonly resolve: (reply: Ws6MilestoneReply<CausticResidentPublished>) => void;
		}[] = [];
		const harness = controllerHarness({
			canonical: true,
			onMilestone: (request, plan) =>
				new Promise((resolve) => {
					deferred.push({ request, plan, resolve });
				}),
		});
		try {
			expect(harness.controller.read()).toBeNull();
			await until(() => deferred.length === 1);
			const started = harness.controller.stats();
			expect(started.running).toBe(true);
			expect(started.starts).toBe(1);
			expect(started.published).toBe(1);
			expect(started.generationId).not.toBeNull();
			expect(started.retainedKey).toBeTruthy();

			// A frame read while milestone 0 is pending must reuse the provisional
			// first light, not release it or restart the transaction.
			expect(harness.controller.read()).not.toBeNull();
			const whileStep0 = harness.controller.stats();
			expect(whileStep0.starts).toBe(1);
			expect(whileStep0.published).toBe(1);
			expect(whileStep0.generationId).toBe(started.generationId);
			expect(whileStep0.running).toBe(true);
			expect(harness.causticCalls).toHaveLength(1);
			expect(harness.allocateCalls).toHaveLength(1);
			expect(harness.milestoneCalls).toHaveLength(1);
			expect(harness.releasedContinuations).toHaveLength(0);
			expect(harness.releasedGenerations).toHaveLength(0);

			deferred[0]!.resolve(publicationReply(deferred[0]!.request, deferred[0]!.plan));
			await until(() => deferred.length === 2);
			// After milestone 0 installs, the product is still provisional and the
			// final milestone is pending: a frame read must still not restart.
			expect(harness.controller.read()).not.toBeNull();
			const whileStep1 = harness.controller.stats();
			expect(whileStep1.starts).toBe(1);
			expect(whileStep1.generationId).not.toBeNull();
			expect(whileStep1.generationId).not.toBe(started.generationId);
			expect(whileStep1.running).toBe(true);
			expect(harness.causticCalls).toHaveLength(1);
			expect(harness.milestoneCalls).toHaveLength(2);
			expect(harness.releasedContinuations).toHaveLength(0);
			expect(harness.releasedGenerations).toHaveLength(0);

			deferred[1]!.resolve(publicationReply(deferred[1]!.request, deferred[1]!.plan));
			await until(() => !harness.controller.stats().running);
			const settled = harness.controller.stats();
			expect(settled.starts).toBe(1);
			expect(settled.published).toBe(1);
			expect(settled.ws6Milestones).toBe(2);
			expect(settled.ws6Progress?.state).toBe('settled');
			expect(settled.lastStatus).toBe('published');
			expect(harness.releasedContinuations).toHaveLength(1);
			expect(harness.controller.read()).not.toBeNull();
		} finally {
			harness.controller.dispose();
		}
	});

	it('releases a provisional product and restarts after a withholding stop clears', async () => {
		let breached = false;
		const deferred: {
			readonly request: Ws6MilestoneRequest;
			readonly plan: Ws6ProductionPlan;
			readonly resolve: (reply: Ws6MilestoneReply<CausticResidentPublished> | null) => void;
		}[] = [];
		const harness = controllerHarness({
			canonical: true,
			sustainedLatencyBreach: () => breached,
			onMilestone: (request, plan) =>
				new Promise((resolve) => {
					deferred.push({ request, plan, resolve });
				}),
		});
		try {
			harness.controller.read();
			await until(() => deferred.length === 1);
			const started = harness.controller.stats();
			expect(started.running).toBe(true);
			expect(started.generationId).not.toBeNull();
			// WS5/C15: L5 + sustained latency breach withholds and stops the job.
			for (let level = 0; level < 5; level++) harness.controller.stepDownDegradation();
			breached = true;
			expect(harness.controller.read()).toBeNull();
			const withheld = harness.controller.stats();
			expect(withheld.lastStatus).toBe('withheld');
			expect(withheld.lastReason).toBe('g4-withheld-latency');
			expect(withheld.running).toBe(false);
			expect(withheld.starts).toBe(1);
			expect(harness.releasedContinuations).toHaveLength(1);
			deferred[0]!.resolve(null);
			// While the trigger persists, no new job starts.
			expect(harness.controller.read()).toBeNull();
			expect(harness.controller.stats().starts).toBe(1);
			// Clearing the trigger must release the provisional product and restart.
			breached = false;
			harness.controller.resetDegradation();
			expect(harness.controller.read()).toBeNull();
			await until(() => deferred.length === 2);
			const restarted = harness.controller.stats();
			expect(restarted.starts).toBe(2);
			expect(restarted.running).toBe(true);
			expect(harness.releasedGenerations).toContain(started.generationId);
			deferred[1]!.resolve(publicationReply(deferred[1]!.request, deferred[1]!.plan));
			await until(() => deferred.length === 3);
			deferred[2]!.resolve(publicationReply(deferred[2]!.request, deferred[2]!.plan));
			await until(() => !harness.controller.stats().running);
			const settled = harness.controller.stats();
			expect(settled.starts).toBe(2);
			expect(settled.published).toBe(2);
			expect(settled.ws6Milestones).toBe(2);
			expect(settled.ws6Progress?.state).toBe('settled');
			expect(settled.lastStatus).toBe('published');
			expect(harness.releasedContinuations).toHaveLength(2);
		} finally {
			harness.controller.dispose();
		}
	});

	it('restarts after withholding stops an in-flight first light', async () => {
		let breached = false;
		const harness = controllerHarness({
			canonical: true,
			sustainedLatencyBreach: () => breached,
		});
		try {
			// Start first light, then trigger withholding before it can publish.
			expect(harness.controller.read()).toBeNull();
			for (let level = 0; level < 5; level++) harness.controller.stepDownDegradation();
			breached = true;
			expect(harness.controller.read()).toBeNull();
			expect(harness.controller.stats().running).toBe(false);
			expect(harness.controller.stats().published).toBe(0);
			breached = false;
			harness.controller.resetDegradation();
			expect(harness.controller.read()).toBeNull();
			await until(
				() => harness.milestoneCalls.length === 2 && !harness.controller.stats().running,
			);
			const stats = harness.controller.stats();
			expect(stats.starts).toBe(2);
			expect(stats.published).toBe(1);
			expect(stats.ws6Milestones).toBe(2);
			expect(stats.ws6Progress?.state).toBe('settled');
			expect(stats.lastStatus).toBe('published');
			expect(harness.releasedGenerations.length).toBeGreaterThanOrEqual(1);
		} finally {
			harness.controller.dispose();
		}
	});

	it('reports light as drawn only from the consumer of the very generation at hand', async () => {
		const coverage = buildWs6CoverageReport({
			outcome: 'published',
			published: true,
			readbackQualified: true,
			d1Labels: [],
			labels: [],
			untransported: [],
			casterAdmission: [],
			transmissionFallback: null,
			fogCount: 0,
			weatherBodies: 0,
			gathered: [],
			planar: [],
			allocationSources: [],
			dispersiveReplay: { required: false, admitted: false, reason: null },
		});
		let second!: () => void;
		const waits = new Promise<void>((resolve) => (second = resolve));
		const h = controllerHarness({
			onMilestone: async (request, plan) => {
				if (request.step > 0) await waits;
				const light = residentPublished(EPOCH);
				return publicationReply(request, plan, {
					...light,
					report: { ...light.report, coverage },
				});
			},
		});
		const reported = () => h.controller.stats().lastReport!.coverage!;
		h.controller.read();
		await until(() => h.controller.stats().ws6Milestones === 1);
		const early = h.controller.read()!;
		expect(reported()).toMatchObject({ drawn: false, publication: null });
		h.controller.consumed({
			status: 'drawn',
			candidate: early.candidate,
			version: 'v1',
			labels: [],
		});
		const drawn = reported();
		expect(drawn).toMatchObject({ drawn: true, publication: { outcome: 'drawn' } });

		// Finer light arrives. That the light before it was drawn says nothing of it.
		second();
		await until(() => h.controller.stats().ws6Milestones === 2);
		expect(reported()).toMatchObject({ drawn: false, publication: null });
		h.controller.consumed({
			status: 'drawn',
			candidate: early.candidate,
			version: 'v1',
			labels: [],
		});
		expect(reported()).toMatchObject({ drawn: false, publication: null });
		const { candidate } = h.controller.read()!;
		h.controller.consumed({ status: 'refused', candidate, reason: 'worker-realm-lost', labels: [] });
		expect(reported()).toMatchObject({
			drawn: false,
			outcomeReason: 'worker-realm-lost',
			publication: { outcome: 'refused' },
		});
		h.controller.consumed({ status: 'drawn', candidate, version: 'v2', labels: [] });
		expect(reported().drawn).toBe(true);
		expect(reported().publication!.generationId).not.toBe(drawn.publication!.generationId);
		h.controller.dispose();
	});

	it('cancels a pending continuation on dispose and releases the late candidate', async () => {
		let releaseReply!: (reply: Ws6MilestoneReply<CausticResidentPublished> | null) => void;
		let capturedRequest: Ws6MilestoneRequest | null = null;
		const harness = controllerHarness({
			canonical: true,
			onMilestone: (request, plan) =>
				new Promise((resolve) => {
					capturedRequest = request;
					releaseReply = resolve;
					expect(plan.planKey).toBeTruthy();
				}),
		});
		try {
			harness.controller.read();
			await until(() => capturedRequest !== null);
			harness.controller.dispose();
			expect(harness.releasedContinuations).toHaveLength(1);
			const request = capturedRequest!;
			const milestone = canonicalPlan(1).milestones[request.step]!;
			const late = residentPublished(EPOCH, ['late']);
			releaseReply({
				contract: WS6_MILESTONE_REPLY_CONTRACT,
				continuationId: request.continuationId,
				tokenId: request.tokenId,
				physicalKey: request.physicalKey,
				realizationKey: request.realizationKey,
				planKey: request.planKey,
				epochKey: request.epochKey,
				captureKey: request.captureKey,
				step: request.step,
				finalSeal: request.finalSeal,
									sealedRanges: cumulativeRanges(canonicalPlan(1), request.step),
					sealedBySource: {
						[request.ranges[0]!.sourceId]: new Array(8).fill(
							milestone.sources[0]!.cumulativePerReplicate,
						),
					},
				outcome: 'publication',
				candidate: late,
			});
			await until(() => harness.releasedGenerations.includes(late.generation.generationId));
			expect(harness.controller.stats().generationId).toBeNull();
			expect(harness.events.filter((event) => event.event === 'published')).toHaveLength(1);
		} finally {
			harness.controller.dispose();
		}
	});

	it.each(['relight-ready', 'design-ready'])(
		'counts one publication and no first light when %s answers without a first look',
		async (reason) => {
			const harness = controllerHarness({
				firstLight: () => ({ status: 'cancelled', reason, epoch: EPOCH }) as CausticOutcome,
			});
			try {
				harness.controller.read();
				await until(
					() => harness.milestoneCalls.length === 2 && !harness.controller.stats().running,
				);
				const stats = harness.controller.stats();
				expect(stats.published).toBe(1);
				expect(stats.ws6Milestones).toBe(2);
				expect(stats.ws6FirstLightMs).toBeNull();
				expect(stats.lastStatus).toBe('published');
			} finally {
				harness.controller.dispose();
			}
		},
	);

	it('keeps the legacy path for a canonical client without causticAllocate', async () => {
		const harness = controllerHarness({ canonical: true, withAllocate: false });
		try {
			harness.controller.read();
			await until(
				() => harness.causticCalls.length === 2 && !harness.controller.stats().running,
			);
			expect(harness.allocateCalls).toHaveLength(0);
			expect(harness.milestoneCalls).toHaveLength(0);
			expect(harness.controller.stats().ws6Milestones).toBe(0);
			expect(harness.controller.stats().lastStatus).toBe('published');
		} finally {
			harness.controller.dispose();
		}
	});

	it('fails closed on a malformed allocation reply without starting a continuation', async () => {
		const harness = controllerHarness({
			canonical: true,
			allocationReply: () =>
				({
					contract: WS6_ALLOCATION_REPLY_CONTRACT,
					ok: true,
					plan: canonicalPlan(1, ['sun']),
					guideKey: null,
					labels: [],
				}) as unknown as Ws6AllocationReply,
		});
		try {
			harness.controller.read();
			await until(() => harness.controller.stats().failed === 1);
			const stats = harness.controller.stats();
			expect(stats.running).toBe(false);
			expect(stats.lastReason).toBe('ws6-allocation-shape');
			expect(harness.milestoneCalls).toHaveLength(0);
			expect(harness.causticCalls).toHaveLength(1);
		} finally {
			harness.controller.dispose();
		}
	});

	it('cancels without a uniform-plan fallback when allocation returns null', async () => {
		const harness = controllerHarness({ canonical: true, allocationReply: () => null });
		try {
			harness.controller.read();
			await until(() => harness.controller.stats().cancelled === 1);
			const stats = harness.controller.stats();
			expect(stats.running).toBe(false);
			expect(stats.lastReason).toBe('allocation-cancelled');
			expect(harness.milestoneCalls).toHaveLength(0);
			expect(harness.causticCalls).toHaveLength(1);
		} finally {
			harness.controller.dispose();
		}
	});

	it('falls back to the legacy path when the client lacks milestone support or the budget is non-canonical', async () => {
		const noMilestoneHarness = controllerHarness({ canonical: false });
		try {
			noMilestoneHarness.controller.read();
			await until(() => noMilestoneHarness.controller.stats().published === 1);
							expect(noMilestoneHarness.milestoneCalls).toHaveLength(0);
			expect(noMilestoneHarness.allocateCalls).toHaveLength(0);
			expect(noMilestoneHarness.causticCalls).toHaveLength(1);
			expect(noMilestoneHarness.causticCalls[0]!.job.designEpochTag).toBeUndefined();
			expect(noMilestoneHarness.controller.stats().ws6Milestones).toBe(0);
		} finally {
			noMilestoneHarness.controller.dispose();
		}
	});
});

// ---------------------------------------------------------------------------
// Real scene-host worker recipe with a tiny canonical-aligned plan
// ---------------------------------------------------------------------------

function requestProduct(
	id: number,
	epoch: Epoch,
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

describe('WS6 real controller to scene-host continuation integration', () => {
	it('drives two real milestones to 65,536 roots through the production controller and scene host', async () => {
		const state = setup(
			{ replicates: 8, rootsPerReplicate: 8192, cellSizeM: 0.5, maxLeaves: 2048 },
			{ allocationPlanExponent: 1, deterministicMaterials: true, glossyFloor: true },
		);
		try {
			await state.settle();
			state.frame();
			await untilHarness(
				() => state.controller.stats().ws6Milestones >= 2 && !state.controller.stats().running,
				'two real WS6 milestones',
				230_000,
			);
			const stats = state.controller.stats();
			expect(stats.lastStatus).toBe('published');
			expect(stats.ws6Milestones).toBe(2);
			// Unguided sun roots can bounce off the rough dielectric floor into the mirror. One such
			// root exceeds 1% of a replicate: whether anyone meets it is chance, but without it the
			// mirror still needs more roots than there are.
			// The harness caps the plan at 65,536, so it must finish limited, not settled.
			expect(stats.ws6Progress?.state).toBe('limited');
			expect(stats.ws6Progress?.reason).toEqual(
				expect.arrayContaining([
					'predicted-target-shortfall:sun',
					'terminal-linear-se-missed:flux:chart-component:combined',
				]),
			);
			// The bounced contribution lands on the mirror chart, far above its frozen target.
			const charts = stats.lastReport?.terminal?.groups.find(
				(group) => group.group === 'flux:chart-component',
			);
			expect(charts!.worstSe).toBeGreaterThan(charts!.worstTarget);
			expect(stats.lastReport?.roots).toBe(65_536);
			// Real first light, allocation preflight and both milestones ran on the
			// resident scene host with one producer resident at a time.
			expect(state.worker().causticRequests).toBeGreaterThanOrEqual(1);
			expect(state.frame().state).toBe('valid');
			expect(stats.ws6FirstLightMs).not.toBeNull();
			// Every root of the plan is reported, once.
			const ranges = stats.lastReport!.rootRanges;
			for (let replicate = 0; replicate < 8; replicate++)
				expect(ranges.filter((range) => range.replicateIndex === replicate)).toEqual(
					[0, 4096].map((firstOrdinal) => ({
						sourceId: 'sun',
						replicateIndex: replicate,
						firstOrdinal,
						count: 4096,
					})),
				);

			// The same sun, twice as bright: its finished light answers, so there is no first look.
			const { sources } = state as unknown as {
				sources: { key: string; lights: { irradiance: number[] }[] };
			};
			sources.lights[0]!.irradiance = [20, 20, 20];
			sources.key = 'sun-2';
			await state.settle();
			state.frame();
			await untilHarness(
				() => state.controller.stats().starts === 2 && !state.controller.stats().running,
				'the brighter sun',
				60_000,
			);
			const brighter = state.controller.stats();
			expect(brighter.lastStatus).toBe('published');
			expect(brighter.ws6FirstLightMs).toBeNull();
			expect(brighter.lastReport?.roots).toBe(0);
			expect(brighter.lastReport?.rootRanges).toEqual([]);
			expect(brighter.lastReport?.lifecycle.relight).toMatchObject({
				mode: 'recombined',
				gains: { sun: 2 },
			});
			const flux = (report: typeof stats.lastReport) => report!.variability!.perSource.sun!.flux;
			expect(flux(brighter.lastReport) / flux(stats.lastReport)).toBeCloseTo(2, 9);
		} finally {
			state.dispose();
		}
	}, 240_000);
});

describe('WS6 scene-host continuation recipe (real producer)', () => {
	it('steps one live continuation, installs generations, refuses mismatches and releases on demand', async () => {
		const fixture = await mirrorScene();
		const epoch: Epoch = { project: 'ws6-host', source: 1, assets: 0, acceptance: 1 };
		const snapshotId = `snap-${epoch.acceptance}`;
		const capture = createOpticalCapture();
		const prepared = await capture([fixture.floor, fixture.mirror], epoch, null);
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
				hash: epochKeyOf(epoch),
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
		const product = async <T,>(id: number, recipe: string, value: unknown): Promise<T> => {
			await receive(requestProduct(id, epoch, snapshotId, recipe, value));
			const pages = responses.filter(
				(r): r is ProductResponse => r.family === 'product' && r.tokenId === id,
			);
			const final = pages.at(-1)?.page;
			if (!final?.payload)
				throw new Error(
					`no product payload for ${recipe}: ${JSON.stringify(
						responses.map((r) => {
							const response = r as unknown as Record<string, unknown>;
							return {
								family: response.family,
								tokenId: response.tokenId,
								ok: response.ok,
								reason: response.reason,
								error: response.error,
							};
						}),
					)}`,
				);
			return decodePayload<T>(
				final.payload,
				pages.map((page) => page.page!.bytes),
			);
		};
		try {
			await receive(installMessage);
			const d1 = await product<{ outcome: CausticOutcome }>(
				10,
				SCENE_RECIPES.diffuse.name,
				{ epoch, job: fixture.d1Job() },
			);
			expect(d1.outcome.status).toBe('published');
			const allocationJob = fixture.causticJob({
				replicates: 8,
				rootsPerReplicate: 4096,
				cellSizeM: 0.5,
				maxLeaves: 2048,
			});
			const allocated = await product<{ reply: Ws6AllocationReply | null }>(
				12,
				SCENE_RECIPES.causticAllocate.name,
				{ epoch, job: allocationJob },
			);
			expect(allocated.reply?.ok).toBe(true);
			if (allocated.reply?.ok) {
				expect(allocated.reply.contract).toBe(WS6_ALLOCATION_REPLY_CONTRACT);
				expect(allocated.reply.plan.replicateCount).toBe(8);
				expect(allocated.reply.allocation.status).toBe('allocated');
				expect(allocated.reply.allocation.pilotReplicates).toBe(8);
				// One 16,384-root pilot over eight replicates.
				expect(allocated.reply.allocation.pilotRootsPerReplicate).toBe(2048);
				expect(allocated.reply.allocation.planKey).toBe(allocated.reply.plan.planKey);
				expect(allocated.reply.labels).toContain('ws6-allocation');
			}
			expect(created.causticContinuationCount()).toBe(0);
			expect(created.generations.stats().resident).toBe(0);
			const plan = tinyPlan(2, 2, ['sun']);
			const baseJob = fixture.causticJob({
				replicates: 2,
				rootsPerReplicate: 512,
				cellSizeM: 0.5,
				maxLeaves: 2048,
			});
			const job: CausticJob = {
				...baseJob,
				ws6Allocation: {
					status: 'allocated',
					reason: null,
					planKey: plan.planKey,
					pilotReplicates: 1,
					pilotRootsPerReplicate: 32,
					sources: [
						{
							sourceId: 'sun',
							allocatedRoots: 999,
							actualRootsPerReplicate: 999,
							budgetCapped: false,
							sparse: false,
							unresolvedFlags: [],
						},
					],
					unresolvedFlags: [],
					budgetCapped: false,
					receiver: { leaves: 256, bytes: 256 * 1440 },
				},
			};
			const baseRequest = {
				contract: WS6_MILESTONE_REQUEST_CONTRACT,
				continuationId: 'cont-tiny',
				tokenId: 21,
				physicalKey: 'phys-tiny',
				realizationKey: 'real-tiny',
				planKey: plan.planKey,
				epochKey: epochKeyOf(epoch),
				captureKey: 'cap-tiny',
			};
			const step0 = await product<{
				reply: Ws6MilestoneReply<CausticResidentPublished> | null;
			}>(20, SCENE_RECIPES.causticMilestone.name, {
				epoch,
				job,
				plan,
				request: {
					...baseRequest,
					step: 0,
					ranges: plan.milestones[0]!.ranges,
					finalSeal: false,
				},
			});
			expect(step0.reply?.outcome).toBe('publication');
			if (!step0.reply || step0.reply.outcome !== 'publication') return;
			expect(step0.reply.sealedBySource.sun).toEqual([256, 256]);
			expect(step0.reply.sealedRanges).toHaveLength(2);
			expect(step0.reply.contract).toBe(WS6_MILESTONE_REPLY_CONTRACT);
			expect(step0.reply.candidate!.report.labels).toContain('ws6-allocation-untrusted');
			expect(step0.reply.candidate!.report.labels).toContain('ws6-allocation-frozen');
			expect(step0.reply.candidate!.report.allocation?.pilotReplicates).toBe(0);
			const firstGeneration = step0.reply.candidate!.generation.generationId;
			expect(created.generations.inspect(firstGeneration)).not.toBeNull();
			expect(created.causticContinuationCount()).toBe(1);
			const step1 = await product<{
				reply: Ws6MilestoneReply<CausticResidentPublished> | null;
			}>(22, SCENE_RECIPES.causticMilestone.name, {
				epoch,
				job,
				plan,
				request: {
					...baseRequest,
					tokenId: 23,
					step: 1,
					expectedContinuationId: 'cont-tiny',
					ranges: plan.milestones[1]!.ranges,
					finalSeal: true,
				},
			});
			expect(step1.reply?.outcome).toBe('publication');
			if (!step1.reply || step1.reply.outcome !== 'publication') return;
			expect(step1.reply.sealedBySource.sun).toEqual([512, 512]);
			expect(step1.reply.sealedRanges).toHaveLength(4);
			const secondGeneration = step1.reply.candidate!.generation.generationId;
			expect(secondGeneration).not.toBe(firstGeneration);
			expect(created.generations.inspect(secondGeneration)).not.toBeNull();
			expect(created.generations.inspect(firstGeneration)).toBeNull();
			expect(created.causticContinuationCount()).toBe(0);
			expect(created.capacity.stats().byClass['job-scratch'].cpu).toBe(0);

			// Pre-install error must preserve the incumbent generation and report worker-caustic-error
			// (regression guard for `heldBefore` initialization in `causticMilestoneProduct`).
			const preInstallError = await product<{
				reply: Ws6MilestoneReply<CausticResidentPublished> | null;
			}>(23, SCENE_RECIPES.causticMilestone.name, {
				epoch,
				job: null as unknown as CausticJob,
				plan,
				request: {
					...baseRequest,
					continuationId: 'cont-pre-install-error',
					step: 0,
					ranges: plan.milestones[0]!.ranges,
					finalSeal: false,
				},
			});
			expect(preInstallError.reply?.outcome).toBe('withheld');
			expect(preInstallError.reply?.reason).toBe('worker-caustic-error');
			expect(created.generations.inspect(secondGeneration)).not.toBeNull();
			expect(created.causticContinuationCount()).toBe(0);

			// Protocol refusal: a step-one request without a live continuation.
			const missing = await product<{
				reply: Ws6MilestoneReply<CausticResidentPublished> | null;
			}>(24, SCENE_RECIPES.causticMilestone.name, {
				epoch,
				job,
				plan,
				request: {
					...baseRequest,
					continuationId: 'cont-missing',
					step: 1,
					expectedContinuationId: 'cont-missing',
					ranges: plan.milestones[1]!.ranges,
					finalSeal: true,
				},
			});
			expect(missing.reply?.outcome).toBe('withheld');
			expect(missing.reply?.reason).toMatch(/^ws6-protocol-/);
			expect(created.causticContinuationCount()).toBe(0);

			// Prefix/range mismatch inside a live continuation refuses and releases it.
			await product<{ reply: Ws6MilestoneReply<CausticResidentPublished> | null }>(
				25,
				SCENE_RECIPES.causticMilestone.name,
				{
					epoch,
					job,
					plan,
					request: {
						...baseRequest,
						continuationId: 'cont-bad',
						step: 0,
						ranges: plan.milestones[1]!.ranges,
						finalSeal: false,
					},
				},
			);
			expect(created.causticContinuationCount()).toBe(0);
			expect(created.capacity.stats().byClass['job-scratch'].cpu).toBe(0);

			// Explicit continuation release discards an idle live prefix.
			const live = await product<{ reply: Ws6MilestoneReply<CausticResidentPublished> | null }>(
				26,
				SCENE_RECIPES.causticMilestone.name,
				{
					epoch,
					job,
					plan,
					request: {
						...baseRequest,
						continuationId: 'cont-release',
						step: 0,
						ranges: plan.milestones[0]!.ranges,
						finalSeal: false,
					},
				},
			);
			expect(live.reply?.outcome).toBe('publication');
			expect(created.causticContinuationCount()).toBe(1);
			const released = await product<{
				released: boolean;
				continuationId: string;
			}>(27, SCENE_RECIPES.causticGeneration.name, {
				epoch,
				operation: 'release-continuation',
				continuationId: 'cont-release',
			});
			expect(released).toMatchObject({ released: true, continuationId: 'cont-release' });
			expect(created.causticContinuationCount()).toBe(0);
			expect(created.capacity.stats().byClass['job-scratch'].cpu).toBe(0);
			// Release the installed generation left by the publication.
			await product(28, SCENE_RECIPES.causticGeneration.name, {
				epoch,
				operation: 'release',
				generationId: secondGeneration,
			});
		} finally {
			host.dispose();
		}
	}, 120_000);
});

describe('WS6 base ahead of its plan', () => {
	const finished = (h: ReturnType<typeof controllerHarness>) => () =>
		h.allocateCalls.length === 1 && h.milestoneCalls.length > 0 && !h.controller.stats().running;
	const published = (h: ReturnType<typeof controllerHarness>) =>
		h.events.filter((event) => event.event === 'published').map((event) => event.reason ?? '');

	it('shows the base before the plan and appends the plan to the same continuation', async () => {
		const base = canonicalPlan(0);
		const whole = canonicalPlan(1);
		const h = controllerHarness({ canonical: true, base });
		h.controller.read();
		await until(finished(h));
		// The base is no request of the page: the worker made it for itself.
		expect(h.milestoneCalls.map(({ request }) => request.step)).toEqual([1]);
		const [{ request, plan, job }] = h.milestoneCalls as [(typeof h.milestoneCalls)[number]];
		expect(request).toMatchObject({
			continuationId: h.baseIds[0]!.continuationId,
			planKey: whole.planKey,
			extendsPlanKey: base.planKey,
			finalSeal: true,
		});
		expect(plan.planKey).toBe(whole.planKey);
		// The design that is extended is the one that the base was traced by.
		expect(job.budget).toEqual(h.allocateCalls[0]!.job.budget);
		expect(published(h).map((labels) => labels.split(',').includes('refining'))).toEqual([
			false,
			true,
			false,
		]);
		expect(published(h)[2]!.split(',')).toContain('settled');
		h.controller.dispose();
	});

	it('ends a plan that appends no roots by its checks, never by its base', async () => {
		const base = canonicalPlan(0);
		const h = controllerHarness({
			canonical: true,
			base,
			allocationReply: () => ({
				contract: WS6_ALLOCATION_REPLY_CONTRACT,
				ok: true,
				plan: base,
				allocation: allocationFor(base),
				guideKey: null,
				labels: [],
			}),
		});
		h.controller.read();
		await until(finished(h));
		expect(h.milestoneCalls.map(({ request }) => [request.step, request.ranges.length])).toEqual([
			[1, 0],
		]);
		expect(published(h)[1]!.split(',')).toContain('refining');
		expect(published(h)[2]!.split(',')).toContain('settled');
		h.controller.dispose();
	});

	it('traces the whole plan by the sealed route where the base cannot be extended', async () => {
		const h = controllerHarness({
			canonical: true,
			base: canonicalPlan(0),
			onMilestone: async (request, plan) =>
				request.extendsPlanKey === undefined
					? publicationReply(request, plan)
					: ({
							...publicationReply(request, plan),
							outcome: 'withheld',
							candidate: undefined,
							reason: 'ws6-extension-not-resident',
						} as Ws6MilestoneReply<CausticResidentPublished>),
		});
		h.controller.read();
		await until(() => h.milestoneCalls.length === 3 && !h.controller.stats().running);
		expect(
			h.milestoneCalls.map(({ request }) => [request.step, request.extendsPlanKey !== undefined]),
		).toEqual([
			[1, true],
			[0, false],
			[1, false],
		]);
		const last = published(h).at(-1)!.split(',');
		expect(last).toContain('settled');
		expect(last).toContain('ws6-base-fallback');
		h.controller.dispose();
	});

	it('leaves a base provisional where no plan comes for it, and does not ask again', async () => {
		const h = controllerHarness({
			canonical: true,
			base: canonicalPlan(0),
			allocationReply: () => ({
				contract: WS6_ALLOCATION_REPLY_CONTRACT,
				ok: false,
				outcome: {
					status: 'withheld',
					epoch: EPOCH,
					reason: 'capacity-admission-refused',
					report: fakeReport([]),
				} as CausticOutcome,
			}),
		});
		h.controller.read();
		await until(() => h.controller.stats().lastReason?.startsWith('ws6-base-only') === true);
		expect(h.controller.stats().running).toBe(false);
		expect(h.releasedGenerations).toEqual([]);
		// Shown still, and nothing of it is final.
		expect(h.controller.read()).not.toBeNull();
		expect(h.controller.stats().starts).toBe(1);
		expect(published(h).at(-1)!.split(',')).toContain('refining');
		h.controller.dispose();
	});

	it('takes no step of a plan that arrives after its base was let go', async () => {
		let give = () => {};
		const h = controllerHarness({
			canonical: true,
			base: canonicalPlan(0),
			planHeld: new Promise<void>((resolve) => (give = resolve)),
		});
		h.controller.read();
		await until(() => h.controller.read() !== null);
		expect(h.controller.stats().running).toBe(true);
		h.controller.dispose();
		give();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(h.milestoneCalls).toHaveLength(0);
		expect(published(h).map((labels) => labels.split(',').includes('settled'))).not.toContain(true);
		expect(h.releasedContinuations).toContain(h.baseIds[0]!.continuationId);
	});

	const withheld = (
		request: Ws6MilestoneRequest,
		plan: Ws6ProductionPlan,
		reason: string,
		flags?: Ws6MilestoneReply<CausticResidentPublished>['flags'],
	) =>
		({
			...publicationReply(request, plan),
			outcome: 'withheld',
			candidate: undefined,
			reason,
			...(flags ? { flags } : {}),
		}) as Ws6MilestoneReply<CausticResidentPublished>;
	const idle = (h: ReturnType<typeof controllerHarness>) => () =>
		h.allocateCalls.length === 1 && !h.controller.stats().running;

	it('withdraws a base where the planner finds that the light fails a physical law', async () => {
		const h = controllerHarness({
			canonical: true,
			base: canonicalPlan(0),
			allocationReply: () => ({
				contract: WS6_ALLOCATION_REPLY_CONTRACT,
				ok: false,
				outcome: {
					status: 'withheld',
					epoch: EPOCH,
					reason: 'failed-physical-law',
					report: fakeReport(['failed-physical-law']),
				} as CausticOutcome,
			}),
		});
		h.controller.read();
		await until(idle(h));
		await until(() => h.releasedGenerations.length === 1);
		expect(h.controller.stats()).toMatchObject({
			generationId: null,
			lastStatus: 'withheld',
			lastReason: 'failed-physical-law',
		});
		h.controller.dispose();
	});

	it('withdraws a base whose extension fails a physical law, and traces it no second time', async () => {
		const h = controllerHarness({
			canonical: true,
			base: canonicalPlan(0),
			onMilestone: async (request, plan) =>
				withheld(request, plan, 'ws6-reconstruction-positivity-violation', {
					failedPhysicalLaw: true,
				}),
		});
		h.controller.read();
		await until(() => h.milestoneCalls.length === 1 && !h.controller.stats().running);
		await until(() => h.releasedGenerations.length === 1);
		expect(h.milestoneCalls).toHaveLength(1);
		expect(h.controller.stats()).toMatchObject({ generationId: null, lastStatus: 'withheld' });
		h.controller.dispose();
	});

	it('keeps a base a base where neither its extension nor the sealed route has room', async () => {
		const h = controllerHarness({
			canonical: true,
			base: canonicalPlan(0),
			onMilestone: async (request, plan) => withheld(request, plan, 'capacity-admission-refused'),
		});
		h.controller.read();
		await until(() => h.milestoneCalls.length === 2 && !h.controller.stats().running);
		expect(h.controller.stats().lastReason).toBe('ws6-base-only:capacity-admission-refused');
		expect(h.controller.stats().lastReport?.labels).toContain('ws6-base-only');
		expect(h.controller.stats().lastReport?.labels).not.toContain('capacity-limited');
		expect(h.controller.read()).not.toBeNull();
		expect(h.releasedGenerations).toEqual([]);
		// Not settled: a move to another view does not take it for the finished light.
		expect(h.handOver()).toEqual([]);
		h.controller.dispose();
	});

	it('releases once the light of a base that it has no room to install', async () => {
		const h = controllerHarness({
			canonical: true,
			base: canonicalPlan(0),
			noRoom: true,
			// No first light before the base: what is released can only be the base's.
			firstLight: () => ({ status: 'cancelled', reason: 'design-ready', epoch: EPOCH }),
		});
		h.controller.read();
		await until(idle(h));
		await until(() => h.releasedGenerations.length === 1);
		expect(h.controller.stats().generationId).toBeNull();
		h.controller.dispose();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(h.releasedGenerations).toHaveLength(1);
	});

	it('releases once a received reply of a transaction that never takes its step', async () => {
		const plan = canonicalPlan(0);
		const released: string[] = [];
		const ids = {
			tokenId: 1,
			physicalKey: 'physical',
			realizationKey: 'realization',
			epochKey: 'epoch',
			captureKey: 'capture',
		};
		const tx = createWs6DeliveryTransaction<string>(
			{ plan, ...ids, continuationId: 'base' },
			{
				received: {
					...publicationReply(ws6BaseRequest({ ...ids, continuationId: 'base' }, plan), plan),
					candidate: 'light',
				},
				now: () => 0,
				estimateBytes: () => 0,
				admit: () => ({ ok: true }),
				dispatch: async () => null,
				installAtomic: () => ({ ok: true }),
				releaseCandidate: (candidate) => released.push(candidate),
				releaseContinuation: () => {},
			},
		);
		tx.cancel('superseded');
		expect((await tx.start()).status).toBe('cancelled');
		expect(released).toEqual(['light']);
	});
});
