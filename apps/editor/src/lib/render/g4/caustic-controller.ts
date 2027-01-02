/**
 * G4 Stage 6a/6b WS4a · the main-thread side of the production caustic product.
 *
 * It owns no solver and no worker: it asks the one optical client for a
 * caustic update when the update's dependencies change, and hands the last
 * matching result to the G3 stage's publication binding through `read()`.
 *
 * Dependencies are exactly what the physical result depends on: the accepted
 * epoch and capture, the explicit route, the settled source key (sky, time,
 * weather/fog, punctual lights and gains) and the surface response table
 * (reflectance and specular parameters). The camera, view, grading, D1 serial
 * and D1 settle state are not physical dependencies: orbiting never starts a
 * solve, and a D1 display-page replan or camera rest keeps the verified
 * product while presentation fails closed. A result is installed only while
 * its dependency proof is current; any other result is counted and dropped
 * (stale rejection). Capture loss or an epoch change invalidates and drops the
 * retained product.
 *
 * WS3 resident generations are tracked as logical tokens: the worker keeps the
 * full payload and main references it by ID. Supersession, supersession on a
 * realm/snapshot residency change, invalidation and disposal release the token
 * and request the worker release explicitly.
 */
import { encodeCanonicalTuple } from './contract';
import { ws6MostRoots } from './ws6-field-targets';
import { momentEntryBytes, touchedMomentEntries } from './forward-executor';
import { rootNodeLimit } from './forward-surface-address';
import { fieldBoundBytes } from './packed-field';
import type { Object3D } from 'three';
import type { D1Settled } from '../skylight/bounce-d1';
import { participants } from '../skylight/participants';
import { createTransportShadingMemo, type TransportShadingMemo } from '../transport/shading';
import type { Epoch } from '../optics/types';
import type { OpticalCapacity } from '../optics/capacity';
import type { SolveTurn } from '../optics/site-locks';
import type { DiffuseSources } from '../diffuse/types';
import {
	CAUSTIC_BASIS,
	DEFAULT_CAUSTIC_BUDGET,
	firstLightLeaves,
	validReceiverSize,
	progressiveRootStages,
	type CausticAllocationReport,
	type CausticBudget,
	type CausticJob,
	type CausticOutcome,
	type CausticReport,
} from './caustic-producer';
import {
	verifyWs6PlanForm,
	WS6_REPLICATE_COUNT,
	type Ws6MilestoneRange,
	type Ws6ProductionPlan,
	type Ws6Progress,
} from './ws6-allocation';
import {
	createWs6DeliveryTransaction,
	WS6_ALLOCATION_REPLY_CONTRACT,
	WS6_CONTINUATION_CONTRACT,
	type Ws6BaseDelivery,
	type Ws6BaseIds,
	type Ws6BaseRequester,
	type Ws6AllocationReply,
	type Ws6DeliveryTransaction,
	type Ws6MilestoneReply,
	type Ws6MilestoneRequest,
} from './ws6-delivery';
import type {
	CausticReleaseAck,
	CausticResidentOutcome,
	CausticResidentPublished,
} from './resident-generation';
import { PRODUCTION_DIFFUSE_OPTIONS } from '../skylight/bounce-d1';
import {
	degradationSpec,
	evaluateWithholdingTrigger,
	nextDegradationLevel,
	type DegradationLevel,
} from '../optics/resource-policy';
import type { CausticConsumerOutcome, CausticStageRequest } from './publication-binding';
import { applyWs6ConsumerPublication } from './ws6-coverage-accounting';
import type { EyeDispersiveReplayInput } from './eye-transport';
import {
	bindCausticOutcomeDependencies,
	bindCausticProductDependencies,
	causticTransportKey,
	classifyLifecycleTransition,
	proveCausticProductReuse,
	type CausticRoute,
	type CausticTransportDependencies,
	type DependencyProof,
} from './lifecycle-dependencies';

/** Why an update gave no light; a fault in the worker says what it was. */
function reasonOf(outcome: object): string | null {
	const { reason, detail } = outcome as {
		readonly reason?: string | null;
		readonly detail?: string | null;
	};
	return reason && detail ? `${reason}: ${detail}` : (reason ?? null);
}

export type CausticControllerClient = {
	caustic(
		job: CausticJob,
		dependency: string,
		signal?: AbortSignal,
		options?: {
			readonly purpose?: 'first-valid' | 'refinement' | 'settled';
			/** The update whose plan is asked for next. */
			readonly next?: { readonly key: string; readonly job: CausticJob };
		},
	): Promise<CausticOutcome | CausticResidentOutcome>;
	/** WS6 validation-pilot allocation preflight (absent in legacy mocks). */
	causticAllocate?(
		job: CausticJob,
		dependency: string,
		signal?: AbortSignal,
		base?: Ws6BaseRequester<CausticResidentPublished>,
	): Promise<Ws6AllocationReply | null>;
	/** WS6 single-continuation milestone dispatch (absent in legacy mocks). */
	causticMilestone?(
		job: CausticJob,
		request: Ws6MilestoneRequest,
		plan: Ws6ProductionPlan,
		dependency: string,
		signal?: AbortSignal,
		options?: { readonly purpose?: 'first-valid' | 'refinement' | 'settled' },
	): Promise<Ws6MilestoneReply<CausticResidentPublished> | null>;
	/** WS6 release of a live producer continuation (optional in mocks). */
	releaseCausticContinuation?(
		continuationId: string,
		epoch?: Epoch,
	): Promise<boolean | CausticReleaseAck> | boolean | CausticReleaseAck | void;
	epoch(): Epoch;
	dependencyKey(): string | null;
	/** WS3 explicit release of a worker-resident generation by ID (optional in mocks). */
	releaseCausticGeneration?(
		generationId: string,
		epoch?: Epoch,
	): Promise<boolean | CausticReleaseAck> | boolean | CausticReleaseAck | void;
	/** Worker realm/snapshot residency identity; null when residency is lost. */
	residencyKey?(): string | null;
	/** The materials that the accepted capture shows, by drawable. */
	drawables?(): ReadonlySet<string> | null;
	/** What goes along when another view takes the World over (`optics/world-shelf.ts`). */
	onHandOver?(keep: () => void): () => void;
	/** Called when the worker got another relay to the same device (`optics/relay-recovery.ts`). */
	onRelayReplaced?(tell: () => void): () => void;
	/** True while no other relay is tried for the accepted World. */
	relayFailed?(): boolean;
	keep?(name: string, value: unknown): boolean;
	takeKept?(name: string): unknown;
};

/** Explicit non-geographic lighting for the studio/no-D1 route. */
export type StudioCausticLighting = {
	readonly sources: DiffuseSources;
	readonly reflectance: D1Settled['reflectance'];
	readonly labels?: readonly string[];
};

export type CausticGenerationSummary = {
	readonly generationId: string | null;
	readonly spectralFirst: boolean;
	readonly uExpectedIdentity: CausticStageRequest['identity']['uExpectedIdentity'] | null;
	readonly hasDispersiveReplay: boolean;
	readonly replayDigest: string | null;
};

export type CausticControllerStats = {
	readonly starts: number;
	readonly published: number;
	readonly absent: number;
	readonly withheld: number;
	readonly cancelled: number;
	readonly superseded: number;
	readonly failed: number;
	readonly staleRejected: number;
	/** Reads that returned a verified retained product across derived-only transitions. */
	readonly reused: number;
	/** Refusal outcomes retained by dependency key across derived-only transitions. */
	readonly outcomeReused: number;
	readonly retainedOutcome: 'absent' | 'withheld' | null;
	readonly running: boolean;
	readonly key: string | null;
	/** Key of the verified retained product while presentation is withheld. */
	readonly retainedKey: string | null;
	readonly route: CausticRoute | null;
	readonly lastStatus: string | null;
	readonly lastReason: string | null;
	readonly lastReport: CausticReport | null;
	/** WS8 summary of the retained published generation and its admitted replay. */
	readonly lastGeneration: CausticGenerationSummary | null;
	/**
	 * WS1c/A11 labelled raster-only transmission fallback: presentation only,
	 * never a D1 input. Present while G4 has no current published result for a
	 * dielectric caster (pending or withheld) or a dielectric caster was refused.
	 */
	readonly transmissionFallback: 'preview-approx-transmission' | null;
	readonly lastDependencyProof: DependencyProof | null;
	/** Logically current resident generation token on main; null after release even before worker ack. */
	readonly generationId: string | null;
	/** Bytes of the logically current token; 0 after invalidation while the worker ack is pending. */
	readonly residentBytes: number;
	/** Logical main-side invalidations of a resident generation token. */
	readonly releasedGenerations: number;
	/** Worker-acknowledged release recipes (released now or confirmed absent). */
	readonly acknowledgedReleases: number;
	/** Release delivery attempts that were not acknowledged. */
	readonly releaseFailures: number;
	/** Release IDs queued for retry until the worker acknowledges them. */
	readonly pendingReleases: number;
	readonly releaseRequests: number;
	readonly releaseAttempts: number;
	readonly shadingMemo: ReturnType<TransportShadingMemo['stats']>;
	/** WS5/C13 current degradation ladder rung (0..6). */
	readonly degradationLevel: DegradationLevel;
	/** WS6 production progress descriptor from the latest accepted milestone. */
	readonly ws6Progress: Ws6Progress | null;
	/** WS6 time from the request to its first-light solve; null when kept light or a kept design answered instead. */
	readonly ws6FirstLightMs: number | null;
	/** WS6 milestones accepted by this controller. */
	readonly ws6Milestones: number;
};

export type CausticControllerEventKind =
	| 'start'
	| 'published'
	| 'reused'
	| 'released'
	| 'absent'
	| 'withheld'
	| 'cancelled'
	| 'superseded'
	| 'failed'
	| 'stale-rejected';

export type CausticControllerEvent = {
	readonly at: number;
	readonly event: CausticControllerEventKind;
	readonly key: string;
	readonly epoch: string;
	readonly reason: string | null;
	/** Present on resident published/released lifecycle events (WS3 evidence). */
	readonly generationId?: string | null;
	readonly residentBytes?: number;
};

type Published =
	| Extract<CausticOutcome, { status: 'published' }>
	| Extract<CausticResidentOutcome, { status: 'published' }>;

type ResidentToken = {
	readonly id: string;
	readonly epoch: Epoch;
	readonly bytes: number;
	live: boolean;
	reason: string | null;
	/** Residency as the view sees it that has the World now. */
	residency: () => string | null | undefined;
};

type PendingRelease = {
	readonly generationId: string;
	readonly epoch: Epoch;
	inFlight: boolean;
};

type RetainedProduct = {
	readonly key: string;
	readonly request: CausticStageRequest;
	readonly generation: CausticGenerationSummary;
	/** Digest of the explicit replay carried into this publication (empty when none). */
	readonly replayDigest: string;
	readonly token: ResidentToken | null;
	/** Residency identity observed when this outcome published (optional in mocks). */
	readonly residency: string | null | undefined;
	readonly dependencies: CausticTransportDependencies;
	readonly route: CausticRoute;
	/** Last D1 scheduling serial the product was served on (derived state only). */
	serial: number;
	/** First-light/in-flight refinement product; never a settled proof for reuse. */
	provisional: boolean;
	/** A base: not the whole population of its plan, so it is never settled, not even as limited. */
	readonly partial?: boolean;
};

/** A settled product on its way to another view. */
type HandedProduct = {
	readonly product: RetainedProduct;
	readonly report: CausticReport | null;
	readonly progress: Ws6Progress | null;
};
const HANDED_PRODUCT = 'caustic';

const epochKey = (epoch: Epoch) =>
	`${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`;

/** Stable digest for an explicit dispersive replay payload (controller scheduling only). */
function replayDigestOf(replay: EyeDispersiveReplayInput | null | undefined): string {
	if (!replay) return '';
	let a = 0x811c9dc5;
	let b = 0x9e3779b9;
	let text: string;
	try {
		text = JSON.stringify(replay);
	} catch {
		text = String(replay);
	}
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		a = Math.imul(a ^ code, 0x01000193);
		b = Math.imul(b ^ code, 0x85ebca6b);
	}
	return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}

/** True when any root mesh carries a dielectric optical-solid material. */
function rootsHaveDielectricCaster(roots: readonly Object3D[]): boolean {
	const stack: Object3D[] = [...roots];
	while (stack.length) {
		const node = stack.pop()!;
		const material = (node as unknown as { material?: unknown }).material;
		const materials = Array.isArray(material) ? material : [material];
		for (const item of materials) {
			if (!item || typeof item !== 'object') continue;
			const userData = (item as { userData?: Record<string, unknown> }).userData;
			if (userData && userData.biskiqOpticalSolid) return true;
		}
		const children = (node as unknown as { children?: readonly Object3D[] }).children;
		if (children) for (const child of children) stack.push(child);
	}
	return false;
}

/** Refusals about room, never about physics, solver validity or identity. */
const CAPACITY_REFUSAL =
	/^(capacity-|budget-|receiver-leaf-budget-exceeded|forward-reservation-refused)/;
/** A look that broke before it was installed: the worker still holds the one before it. */
const REFINEMENT_FAULT = /^worker-caustic-error$/;
/** The light itself failed a check. What was shown of it before is withdrawn, and not traced again. */
const PHYSICAL_FAILURE = new Set([
	'failed-physical-law',
	'invalid-solver',
	'inadmissible-generation',
]);

const PICTURE_POLL_MS = 50;
/** A view that has not come to rest by then gets its picture later. */
const PICTURE_WAIT_MS = 1500;

/** The worker does one thing at a time, so a solve lets the first picture of its light go ahead. */
async function afterPicture(
	picturing: () => 'waiting' | 'tracing' | null,
	stopped: () => boolean,
): Promise<void> {
	let waited = 0;
	let asked = performance.now();
	do {
		await new Promise((resolve) => setTimeout(resolve, PICTURE_POLL_MS));
		const now = performance.now();
		if (picturing() === 'waiting') waited += now - asked;
		asked = now;
	} while (!stopped() && picturing() !== null && waited < PICTURE_WAIT_MS);
}

export function createCausticController(options: {
	readonly client: CausticControllerClient;
	readonly settled: () => D1Settled | null;
	readonly roots: () => readonly Object3D[];
	readonly invalidate: () => void;
	readonly budget?: Partial<CausticBudget>;
	/** Explicit studio/no-D1 route inputs; null when the World needs D1. */
	readonly studio?: () => StudioCausticLighting | null;
	readonly shadingMemo?: TransportShadingMemo;
	/** Enable WS5 progressive first-valid → refinement stages (default: true when targetRoots >= 1024). */
	readonly progressive?: boolean;
	/** WS5/C15 sustained presentation latency breach reader (from per-Canvas OpticalCoordinator). */
	readonly sustainedLatencyBreach?: () => boolean;
	/** Observed renderer backend; G4 refuses to run unless this is `webgpu`. */
	readonly backend?: () => string | null;
	/** WS8 spectral policy; production default is spectral-first, RGB is the labelled control. */
	readonly spectral?: CausticJob['spectral'];
	/** WS8 explicit dispersive eye-suffix replay provider; omitted keeps the labelled required boundary. */
	readonly dispersiveReplay?: () => EyeDispersiveReplayInput | null | undefined;
	/** Optional shared optical capacity ledger for delivery admission accounting. */
	readonly capacity?: OpticalCapacity;
	/** Whether a view waits for a picture of the light there is, or is getting one. */
	readonly picturing?: () => 'waiting' | 'tracing' | null;
	/** Waits until no other world of the site is solved in full. */
	readonly turn?: SolveTurn;
}) {
	const shadingMemo = options.shadingMemo ?? createTransportShadingMemo();
	let disposed = false;
	let backendRefusal = false;
	let key: string | null = null;
	let running: AbortController | null = null;
	let current: RetainedProduct | null = null;
	/** After a D1-superseded, failed, cancelled or rejected update, wait for D1 to settle anew (no hot retry). */
	let retryAfter: {
		readonly serial: number;
		readonly key: string;
		readonly resumes: number;
	} | null = null;
	/** Times the view came back. An update that its absence ended may start again. */
	let resumes = 0;
	/** True after a transient loss of physical inputs while a product was retained. */
	let sawUnsettled = false;
	let starts = 0;
	let published = 0;
	let absent = 0;
	let withheld = 0;
	let cancelled = 0;
	let superseded = 0;
	let failed = 0;
	let staleRejected = 0;
	let reused = 0;
	let outcomeReused = 0;
	/** Dependency key of a retained deterministic refusal (absent/withheld). */
	let outcomeKey: string | null = null;
	let outcomeStatus: 'absent' | 'withheld' | null = null;
	let outcomeDependencies: CausticTransportDependencies | null = null;
	let outcomeSawUnsettled = false;
	let lastStatus: string | null = null;
	let lastReason: string | null = null;
	let lastReport: CausticReport | null = null;
	/** Latest outcome of the presentation publication binding, if any was reported. */
	/** What a consumer made of the product at hand; one of an earlier product says nothing of it. */
	let consumed: CausticConsumerOutcome | null = null;
	let lastRoute: CausticRoute | null = null;
	let lastDependencyProof: DependencyProof | null = null;
	let releasedGenerations = 0;
	let releaseRequests = 0;
	let releaseAttempts = 0;
	let acknowledgedReleases = 0;
	let releaseFailures = 0;
	let degradationLevel: DegradationLevel = 0;
	let ws6Progress: Ws6Progress | null = null;
	let ws6FirstLightMs: number | null = null;
	let ws6Milestones = 0;
	let ws6TokenSerial = 0;
	let activeTransaction: { readonly tx: Ws6DeliveryTransaction; readonly key: string } | null =
		null;
	const pendingReleases = new Map<string, PendingRelease>();
	let lastResidency: string | null | undefined = undefined;
	const observers = new Set<(event: CausticControllerEvent) => void>();

	function emit(
		event: CausticControllerEventKind,
		eventKey: string,
		reason: string | null = null,
		detail?: { readonly generationId?: string | null; readonly residentBytes?: number },
	): void {
		if (observers.size === 0) return;
		const at = performance.now();
		const epoch = epochKey(options.client.epoch());
		for (const observer of observers) {
			try {
				observer({ at, event, key: eventKey, epoch, reason, ...detail });
			} catch {
				// Observation must not change controller state or reject its job promise.
			}
		}
	}

	const releaseErrorReason = (error: unknown): string =>
		error instanceof Error && error.message ? error.message : 'release-failed';

	function normalizeReleaseAck(value: boolean | CausticReleaseAck | void): CausticReleaseAck {
		if (value === true) return { acknowledged: true, released: true };
		if (value === false) return { acknowledged: false, reason: 'release-not-acknowledged' };
		if (value && typeof value === 'object' && 'acknowledged' in value) {
			return value.acknowledged
				? { acknowledged: true, released: value.released === true }
				: { acknowledged: false, reason: value.reason };
		}
		// A mock that releases without a result has no worker acknowledgement to wait for.
		return { acknowledged: true, released: false };
	}

	function attemptRelease(entry: PendingRelease): void {
		if (entry.inFlight) return;
		const release = options.client.releaseCausticGeneration;
		if (!release) {
			pendingReleases.delete(entry.generationId);
			return;
		}
		entry.inFlight = true;
		releaseAttempts++;
		const settle = (ack: CausticReleaseAck): void => {
			entry.inFlight = false;
			if (pendingReleases.get(entry.generationId) !== entry) return;
			if (ack.acknowledged) {
				pendingReleases.delete(entry.generationId);
				acknowledgedReleases++;
			} else {
				releaseFailures++;
			}
		};
		let result: boolean | CausticReleaseAck | Promise<boolean | CausticReleaseAck> | void;
		try {
			result = release.call(options.client, entry.generationId, entry.epoch);
		} catch (error) {
			settle({ acknowledged: false, reason: releaseErrorReason(error) });
			return;
		}
		void Promise.resolve(result).then(
			(value) => settle(normalizeReleaseAck(value)),
			(error) => settle({ acknowledged: false, reason: releaseErrorReason(error) }),
		);
	}

	function retryPendingReleases(): void {
		if (pendingReleases.size === 0) return;
		// When residency is lost the transport cannot take the release recipe yet;
		// retry once the worker realm and accepted snapshot are back.
		if (options.client.residencyKey?.() === null) return;
		for (const entry of pendingReleases.values()) if (!entry.inFlight) attemptRelease(entry);
	}

	function requestRelease(generationId: string, epoch: Epoch): void {
		const release = options.client.releaseCausticGeneration;
		if (!release) return;
		let entry = pendingReleases.get(generationId);
		if (!entry) {
			entry = { generationId, epoch, inFlight: false };
			pendingReleases.set(generationId, entry);
			releaseRequests++;
		}
		attemptRelease(entry);
	}

	function releaseCurrent(reason: string): void {
		const entry = current;
		current = null;
		if (!entry?.token || !entry.token.live) return;
		entry.token.live = false;
		entry.token.reason = reason;
		releasedGenerations++;
		emit('released', entry.key, reason, {
			generationId: entry.token.id,
			residentBytes: entry.token.bytes,
		});
		requestRelease(entry.token.id, entry.token.epoch);
	}

	/** A settled product goes to the next view with its World instead of being released. */
	function handOver(): void {
		if (!options.client.keep || running || !current?.token?.live || current.provisional) return;
		const taken = options.client.keep(HANDED_PRODUCT, {
			product: current,
			report: lastReport,
			progress: ws6Progress,
		} satisfies HandedProduct);
		if (!taken) return;
		current = null;
		key = null;
	}
	const stopHandingOver = options.client.onHandOver?.(handOver);
	/** The light of the relay that failed is gone, and so is the work under way: begin it again. */
	const stopRelay = options.client.onRelayReplaced?.(() => {
		if (disposed) return;
		stop();
		releaseCurrent('relay-replaced');
		key = null;
		retryAfter = null;
		clearOutcome();
		options.invalidate();
	});

	/** Take what came with the World. It is used only once its dependencies prove equal. */
	function takeHanded(): void {
		const handed = options.client.takeKept?.(HANDED_PRODUCT) as HandedProduct | undefined;
		if (!handed?.product.token) return;
		current = handed.product;
		handed.product.token.residency = () => options.client.residencyKey?.();
		lastReport = handed.report;
		ws6Progress = handed.progress;
		lastStatus = 'published';
		lastReason = null;
	}

	type Shading = Pick<ReturnType<TransportShadingMemo>, 'table' | 'key'>;
	let shown: { readonly of: Shading; readonly by: object; readonly shading: Shading } | null = null;
	/** The surfaces that light can meet: a view may have materials that nothing shows. */
	function shownShading(shading: Shading): Shading {
		const by = options.client.drawables?.();
		if (!by) return shading;
		if (shown?.of !== shading || shown.by !== by) {
			const table = shading.table.filter(([id]) => by.has(id));
			shown = { of: shading, by, shading: { table, key: JSON.stringify(table) } };
		}
		return shown.shading;
	}

	function releaseProvisionalFor(targetKey: string, reason: string): void {
		if (current?.key === targetKey && current.provisional) releaseCurrent(reason);
	}

	function markProvisionalFor(targetKey: string): void {
		if (current?.key === targetKey) current.provisional = true;
	}

	/**
	 * A capacity refusal or a fault ends refinement, not the light already on screen: the
	 * published generation is still valid for this key, so it stays as the
	 * explicitly limited result. Returns false when there is nothing to keep.
	 */
	function keepAsLimited(targetKey: string, reason: string, told = reason): boolean {
		const fault = REFINEMENT_FAULT.test(reason);
		if (current?.key !== targetKey || current.partial || !(fault || CAPACITY_REFUSAL.test(reason)))
			return false;
		current.provisional = false;
		withheld++;
		lastStatus = 'published';
		lastReason = told;
		if (lastReport)
			lastReport = {
				...lastReport,
				labels: [
					...new Set([...lastReport.labels, fault ? 'refinement-failed' : 'capacity-limited']),
				].sort(),
			};
		emit('withheld', targetKey, told);
		return true;
	}

	function releaseUninstalled(outcome: Published, reason: string): void {
		if (!('generation' in outcome)) return;
		releasedGenerations++;
		emit('released', key ?? '', reason, {
			generationId: outcome.generation.generationId,
			residentBytes: outcome.generation.residentBytes,
		});
		requestRelease(outcome.generation.generationId, outcome.epoch);
	}

	function stop(): void {
		if (activeTransaction) {
			const active = activeTransaction;
			activeTransaction = null;
			active.tx.cancel('superseded');
		}
		running?.abort('superseded');
		running = null;
	}

	function clearOutcome(): void {
		outcomeKey = null;
		outcomeStatus = null;
		outcomeDependencies = null;
		outcomeSawUnsettled = false;
	}

	function requestOf(
		outcome: Published,
		sceneRevision: string,
		residency: string | null | undefined,
		replay: EyeDispersiveReplayInput | null | undefined,
		replayDigest: string,
	): {
		request: CausticStageRequest;
		token: ResidentToken | null;
		generation: CausticGenerationSummary;
	} {
		const reflectance =
			'generation' in outcome ? outcome.generation.reflectance : outcome.reflectance;
		const outcomeSpectralFirst =
			outcome.spectralFirst === true ||
			('generation' in outcome && outcome.generation.spectralFirst === true);
		const expectedU =
			'generation' in outcome
				? (outcome.generation.uExpectedIdentity ?? null)
				: (outcome.candidate.uExpectedIdentity ?? outcome.candidate.uStore?.identity ?? null);
		// Only the replay payload the producer admitted enters the published trace;
		// an omitted or withheld replay keeps the labelled replay-required boundary.
		const admittedReplay =
			replay && outcome.report.dispersiveReplay?.admitted === true ? replay : undefined;
		const admittedDigest = admittedReplay ? replayDigest : '';
		const identity: CausticStageRequest['identity'] = {
			sceneRevision,
			...(outcomeSpectralFirst ? { spectralFirst: true } : {}),
			...(expectedU ? { uExpectedIdentity: expectedU } : {}),
			dependencies: {
				lensPresent: true,
				roughness: outcome.maxCasterRoughness,
				// The caster set and its geometry are in `casterKey` and the scene revision. The
				// receiver cell size is not a scene dependency: milestones refine it on purpose.
				sizeM: 1,
				spectrumKey: outcome.sourcesKey,
				casterKey: outcome.casterKey,
			},
			expected: outcome.identity,
			reflectance: new Map(reflectance),
		};
		if ('generation' in outcome) {
			const token: ResidentToken = {
				id: outcome.generation.generationId,
				epoch: outcome.epoch,
				bytes: outcome.generation.residentBytes,
				live: true,
				reason: null,
				residency: () => options.client.residencyKey?.(),
			};
			const expectedResidency = residency;
			return {
				request: {
					candidate: {
						generation: outcome.generation,
						...(admittedReplay ? { dispersiveReplay: admittedReplay } : {}),
						isLive: () => {
							if (!token.live) return { live: false, reason: token.reason ?? 'resident-released' };
							if (expectedResidency !== undefined && token.residency() !== expectedResidency)
								return { live: false, reason: 'worker-realm-lost' };
							return { live: true };
						},
					},
					identity,
				},
				token,
				generation: {
					generationId: outcome.generation.generationId,
					spectralFirst: outcomeSpectralFirst,
					uExpectedIdentity: expectedU,
					hasDispersiveReplay: Boolean(admittedReplay),
					replayDigest: admittedDigest || null,
				},
			};
		}
		return {
			request: {
				candidate: {
					readback: outcome.candidate.readback,
					field: outcome.candidate.field,
					mesh: outcome.candidate.mesh,
					bindings: outcome.candidate.bindings,
					...(outcome.candidate.uStore ? { uStore: outcome.candidate.uStore } : {}),
					...(outcomeSpectralFirst ? { spectralFirst: true } : {}),
					...(admittedReplay ? { dispersiveReplay: admittedReplay } : {}),
				},
				identity,
			},
			token: null,
			generation: {
				generationId: null,
				spectralFirst: outcomeSpectralFirst,
				uExpectedIdentity: expectedU,
				hasDispersiveReplay: Boolean(admittedReplay),
				replayDigest: admittedDigest || null,
			},
		};
	}

	function stepDownDegradationInternal(): DegradationLevel {
		degradationLevel = nextDegradationLevel(degradationLevel);
		return degradationLevel;
	}

	function applyDegradationBudget(base?: Partial<CausticBudget>): Partial<CausticBudget> {
		const spec = degradationSpec(degradationLevel);
		const targetRoots = base?.rootsPerReplicate ?? DEFAULT_CAUSTIC_BUDGET.rootsPerReplicate;
		const targetLeaves = base?.maxLeaves ?? DEFAULT_CAUSTIC_BUDGET.maxLeaves;
		const rootScale = spec.level >= 5 ? 0.5 : 1;
		const maxLeaves =
			spec.level >= 5
				? Math.min(targetLeaves, 2048)
				: spec.level >= 4
					? Math.min(targetLeaves, 4096)
					: targetLeaves;
		return {
			...base,
			rootsPerReplicate: Math.max(32, Math.round(targetRoots * rootScale)),
			maxLeaves,
		};
	}

	function isCanonicalWs6Budget(budget: Partial<CausticBudget>): boolean {
		const replicates = budget.replicates ?? DEFAULT_CAUSTIC_BUDGET.replicates;
		if (replicates !== WS6_REPLICATE_COUNT) return false;
		const rootsPerReplicate = budget.rootsPerReplicate ?? DEFAULT_CAUSTIC_BUDGET.rootsPerReplicate;
		const targetRoots = replicates * rootsPerReplicate;
		if (!Number.isSafeInteger(targetRoots) || targetRoots < 32768 || targetRoots > 2 ** 24)
			return false;
		return rootsPerReplicate % 256 === 0;
	}

	function isCanonicalWs6TargetRoots(targetRoots: number): boolean {
		if (!Number.isSafeInteger(targetRoots) || targetRoots < 32768 || targetRoots > 2 ** 24)
			return false;
		const exponent = Math.round(Math.log2(targetRoots / 32768));
		return (
			Number.isInteger(exponent) &&
			exponent >= 0 &&
			exponent <= 9 &&
			32768 * 2 ** exponent === targetRoots
		);
	}

	function validateWs6AllocationReply(
		reply: Extract<Ws6AllocationReply, { ok: true }>,
		budget: Partial<CausticBudget>,
	): string | null {
		if (!reply || typeof reply !== 'object' || reply.contract !== WS6_ALLOCATION_REPLY_CONTRACT)
			return 'ws6-allocation-contract';
		const plan = reply.plan as Ws6ProductionPlan | undefined;
		const allocation = reply.allocation as CausticAllocationReport | undefined;
		if (
			!plan ||
			typeof plan !== 'object' ||
			typeof plan.planKey !== 'string' ||
			!Array.isArray(plan.sources) ||
			!allocation ||
			typeof allocation !== 'object' ||
			typeof allocation.planKey !== 'string' ||
			!Array.isArray(allocation.sources) ||
			!Array.isArray(allocation.unresolvedFlags) ||
			typeof allocation.budgetCapped !== 'boolean' ||
			!validReceiverSize(allocation.receiver) ||
			typeof allocation.status !== 'string'
		)
			return 'ws6-allocation-shape';
		// Whoever solves by it verifies the bytes of its targets, off this thread.
		const verified = verifyWs6PlanForm(plan);
		if (!verified.ok) return `ws6-allocation-plan-invalid:${verified.issues[0] ?? 'unknown'}`;
		if (plan.planKey !== allocation.planKey) return 'ws6-allocation-plan-key-mismatch';
		if (plan.replicateCount !== WS6_REPLICATE_COUNT) return 'ws6-allocation-replicates';
		if (allocation.status !== 'allocated') return `ws6-allocation-${allocation.status}`;
		const pilotBypassedByRelight = allocation.reason === 'relight-reused';
		if (
			!Number.isSafeInteger(allocation.pilotReplicates) ||
			(pilotBypassedByRelight
				? allocation.pilotReplicates !== 0
				: allocation.pilotReplicates < 1) ||
			!Number.isSafeInteger(allocation.pilotRootsPerReplicate) ||
			(pilotBypassedByRelight
				? allocation.pilotRootsPerReplicate !== 0
				: allocation.pilotRootsPerReplicate < 2)
		)
			return 'ws6-allocation-pilot-missing';
		const replicates = budget.replicates ?? DEFAULT_CAUSTIC_BUDGET.replicates;
		const rootsPerReplicate = budget.rootsPerReplicate ?? DEFAULT_CAUSTIC_BUDGET.rootsPerReplicate;
		const cap = ws6MostRoots({ replicates, rootsPerReplicate });
		if (plan.sources.length === 0) return 'ws6-allocation-empty-plan';
		for (const source of plan.sources) {
			if (typeof source.sourceId !== 'string' || !isCanonicalWs6TargetRoots(source.targetRoots))
				return `ws6-allocation-target:${source.sourceId}`;
			if (source.targetRoots > cap) return `ws6-allocation-cap:${source.sourceId}`;
			if (source.targetRoots % replicates !== 0) return `ws6-allocation-target:${source.sourceId}`;
			const allocated = allocation.sources.find((entry) => entry.sourceId === source.sourceId);
			if (!allocated) return `ws6-allocation-source-missing:${source.sourceId}`;
			if (allocated.actualRootsPerReplicate !== source.targetPerReplicate)
				return `ws6-allocation-target-mismatch:${source.sourceId}`;
		}
		for (const allocated of allocation.sources) {
			if (!plan.sources.some((source) => source.sourceId === allocated.sourceId))
				return `ws6-allocation-source-extra:${allocated.sourceId}`;
		}
		return null;
	}

	/** Ways to end the turn of an update that solves in full. */
	const turns = new WeakMap<AbortController, () => void>();
	function endTurn(controller: AbortController): void {
		turns.get(controller)?.();
		turns.delete(controller);
	}

	/** The stage traces its full budget only once no update runs, so it must see this. */
	function finishRunning(controller: AbortController): void {
		endTurn(controller);
		if (running !== controller) return;
		running = null;
		options.invalidate();
	}

	function startWs6Transaction(
		nextKey: string,
		job: CausticJob,
		serial: number,
		route: CausticRoute,
		dependencies: CausticTransportDependencies,
		sceneRevision: string,
		degradedBudget: Partial<CausticBudget>,
		replayDigest: string,
	): void {
		const controller = new AbortController();
		running = controller;
		const since = resumes;
		ws6Progress = null;
		ws6FirstLightMs = null;
		const requestedAtMs = performance.now();
		const tokenId = ++ws6TokenSerial;
		const firstLightJob: CausticJob = {
			...job,
			designEpochTag: 'first-light',
			budget: {
				...degradedBudget,
				replicates: WS6_REPLICATE_COUNT,
				rootsPerReplicate: 512,
				coarsenAbove: firstLightLeaves(degradedBudget.maxLeaves),
			},
		};
		type Allocated = Extract<Ws6AllocationReply, { ok: true }>;
		type Refusal = Extract<Ws6AllocationReply, { ok: false }>['outcome'];
		/** The one job that a plan is asked for by, and that a base is traced by. */
		const allocateJob: CausticJob = { ...job, budget: degradedBudget };
		/** Why this update went back to the sealed route, if it did. */
		let fellBack: string | null = null;
		const beginTransaction = (
			plan: Ws6ProductionPlan,
			allocation: CausticAllocationReport | null,
			base?: {
				readonly ids: Ws6BaseIds;
				readonly reply: Ws6MilestoneReply<CausticResidentPublished>;
				/** The whole plan, or `null` where none came that can be used. */
				readonly whole: Promise<Allocated | null>;
				/** What the planner answered, where it answered with no plan. */
				readonly refusal: () => Refusal | null;
			},
		): void => {
			if (disposed || controller.signal.aborted || key !== nextKey) return;
			const basisDimension = CAUSTIC_BASIS.dimension;
			const maxBounces = Math.max(
				0,
				Math.floor(degradedBudget.maxBounces ?? DEFAULT_CAUSTIC_BUDGET.maxBounces),
			);
			const nodes = rootNodeLimit(maxBounces);
			const perRootBytes =
				384 + nodes * 704 + 4 * maxBounces * nodes + 640 + nodes * 448 + 384 + 256;
			const sliceRoots = Math.min(256, Math.max(1, Math.floor(degradedBudget.sliceRoots ?? 256)));
			/** The plan that is being walked, and what it was allocated by: a base has neither yet. */
			let walked = plan;
			let allocated = allocation;
			// The design measured the receivers. Statistics grow with the cells that receive light,
			// so this counts what one block can add to a replicate; the worker charges the rest.
			const estimateMilestoneBytes = (ranges: readonly Ws6MilestoneRange[]): number => {
				// The worker admitted the base before it traced it.
				if (!allocated) return 0;
				const { leaves, bytes: receiverBytes } = allocated.receiver;
				const storeBytes =
					touchedMomentEntries({ count: 256, maxBounces, leafCount: leaves, domainCount: leaves }) *
					momentEntryBytes(basisDimension);
				const fieldBytes = fieldBoundBytes(leaves, basisDimension, walked.sources.length);
				return (
					receiverBytes +
					storeBytes +
					fieldBytes +
					(ranges.length > 0 ? sliceRoots * perRootBytes : 0)
				);
			};
			const targetPerReplicate = Math.max(
				...plan.sources.map((source) => source.targetPerReplicate),
			);
			let stageJob: CausticJob = base
				? allocateJob
				: {
						...job,
						...(allocation ? { ws6Allocation: allocation } : {}),
						budget: {
							...degradedBudget,
							replicates: plan.replicateCount,
							rootsPerReplicate: targetPerReplicate,
						},
					};
			const epoch = options.client.epoch();
			const realizationKey = base?.ids.realizationKey ?? `ws6:${nextKey}:${route}:${plan.planKey}`;
			const tx = createWs6DeliveryTransaction<CausticResidentPublished>(
				{
					plan,
					tokenId: base?.ids.tokenId ?? tokenId,
					physicalKey: nextKey,
					realizationKey,
					epochKey: epochKey(epoch),
					captureKey: dependencies.capture,
					...(base ? { continuationId: base.ids.continuationId } : {}),
				},
				{
					...(base
						? {
								// The base was traced while its plan was made; its reply is here.
								received: base.reply,
								extend: async () => {
									const reply = await base.whole;
									if (!reply) return null;
									walked = reply.plan;
									allocated = reply.allocation;
									stageJob = { ...allocateJob, ws6Allocation: reply.allocation };
									return walked;
								},
							}
						: {}),
					now: () => performance.now(),
					estimateBytes: ({ ranges }) => estimateMilestoneBytes(ranges),
					admit: ({ step, ranges, estimateBytes }) => {
						if (options.capacity) {
							const admission = options.capacity.admitTimeline(
								'g4-caustic-delivery',
								[
									{
										name: `milestone-${step}`,
										bytes: { gpu: 0, cpu: estimateBytes },
										residencyClass: 'job-scratch',
									},
								],
								{ allowEviction: false },
							);
							if (!admission.ok) {
								return {
									ok: false,
									reason: `capacity-denied:${admission.refusal.domain}:${admission.refusal.deficitBytes}`,
								};
							}
							admission.lease.release();
						}
						// Unless the job states a limit, only the ledger of the worker knows what there is room for.
						const ceiling = degradedBudget.cpuBytes ?? Number.POSITIVE_INFINITY;
						const residentBytes = current?.token?.bytes ?? 0;
						const required = estimateMilestoneBytes(ranges);
						if (!options.capacity && residentBytes + required > ceiling)
							return {
								ok: false,
								reason: `budget-denied:cpu:${Math.round(residentBytes + required - ceiling)}`,
							};
						return { ok: true };
					},
					dispatch: async (request) => {
						if (!options.client.causticMilestone) return null;
						const purpose = request.finalSeal
							? 'settled'
							: request.step === 0
								? 'first-valid'
								: 'refinement';
						return options.client.causticMilestone(
							stageJob,
							request,
							walked,
							nextKey,
							controller.signal,
							{ purpose },
						);
					},
					installAtomic: (candidate, meta) => {
						if (disposed || controller.signal.aborted || key !== nextKey)
							return { ok: false, reason: 'stale' };
						// Retained light or a retained design answers without a first look. Its first
						// milestone is then this key's one publication, but never its first light:
						// `ws6FirstLightMs` times only the first-light solve and stays null here.
						const alreadyPublishedForKey = current?.key === nextKey;
						const labels = [
							...new Set([
								...candidate.report.labels,
								meta.progress.state,
								...(fellBack ? ['ws6-base-fallback'] : []),
							]),
						].sort();
						const labeled: CausticResidentPublished = {
							...candidate,
							report: { ...candidate.report, labels },
						};
						const residency = options.client.residencyKey?.();
						const built = requestOf(
							labeled,
							sceneRevision,
							residency,
							job.dispersiveReplay,
							replayDigest,
						);
						if (current?.token) {
							current.token.live = false;
							current.token.reason = 'superseded';
						}
						current = {
							key: nextKey,
							residency,
							request: built.request,
							token: built.token,
							generation: built.generation,
							replayDigest: built.generation.replayDigest ?? '',
							dependencies,
							route,
							serial,
							provisional: !meta.final,
							...(base && meta.step === 0 ? { partial: true } : {}),
						};
						lastDependencyProof = bindCausticProductDependencies(dependencies);
						sawUnsettled = false;
						clearOutcome();
						lastStatus = 'published';
						lastReason = null;
						lastReport = labeled.report;
						ws6Progress = meta.progress;
						ws6Milestones += 1;
						if (!alreadyPublishedForKey) published += 1;
						emit(
							'published',
							nextKey,
							labels.join(','),
							built.token
								? {
										generationId: built.token.id,
										residentBytes: built.token.bytes,
									}
								: undefined,
						);
						options.invalidate();
						return { ok: true };
					},
					releaseCandidate: (candidate, reason) => {
						releaseUninstalled(candidate as Published, reason);
					},
					releaseContinuation: (continuationId) => {
						void options.client.releaseCausticContinuation?.(
							continuationId,
							options.client.epoch(),
						);
					},
					onMilestone: (meta) => {
						ws6Progress = meta.progress;
					},
				},
			);
			activeTransaction = { tx, key: nextKey };
			void tx.start().then(async (result) => {
				if (activeTransaction?.tx === tx) activeTransaction = null;
				if (
					base &&
					result.status !== 'settled' &&
					result.status !== 'limited' &&
					result.status !== 'cancelled' &&
					![result.reason ?? '', ...result.reasons].some((why) => PHYSICAL_FAILURE.has(why)) &&
					!stale()
				) {
					const why = reasonOf(result) ?? result.reason ?? result.status;
					const whole = await base.whole;
					if (stale()) return;
					if (whole) {
						// What could not be appended is traced whole, by the same plan, and said so.
						fellBack = why;
						lastReason = `ws6-base-fallback:${why}`;
						beginTransaction(whole.plan, whole.allocation);
						return;
					}
					const refused = base.refusal();
					if (refused) settleRefusal(refused);
					else keepBaseProvisional(why);
					return;
				}
				endTurn(controller);
				if (disposed || controller.signal.aborted || key !== nextKey) {
					staleRejected++;
					emit('stale-rejected', nextKey, result.status);
					return;
				}
				finishRunning(controller);
				ws6Progress = result.lastProgress ?? ws6Progress;
				if (result.status === 'settled' || result.status === 'limited') {
					if (current?.key === nextKey) current.provisional = false;
					lastStatus = 'published';
					lastReason = result.status === 'limited' ? result.reason : null;
				} else if (
					(result.status === 'withheld' || result.status === 'capacity-limited') &&
					holdsBase(reasonOf(result) ?? result.reason ?? '')
				) {
					keepBaseProvisional(reasonOf(result) ?? result.reason ?? 'withheld');
				} else if (
					(result.status === 'withheld' || result.status === 'capacity-limited') &&
					keepAsLimited(nextKey, result.reason ?? '', reasonOf(result) ?? undefined)
				) {
					// The installed milestone stays; nothing else to settle.
				} else if (result.status === 'withheld' || result.status === 'capacity-limited') {
					withheld++;
					releaseProvisionalFor(nextKey, result.reason ?? 'withheld');
					outcomeKey = nextKey;
					outcomeStatus = 'withheld';
					outcomeDependencies = dependencies;
					lastDependencyProof = bindCausticOutcomeDependencies(dependencies);
					lastStatus = 'withheld';
					lastReason = reasonOf(result) ?? result.reasons[0] ?? 'withheld';
					emit('withheld', nextKey, lastReason);
				} else if (result.status === 'cancelled') {
					markProvisionalFor(nextKey);
					cancelled++;
					emit('cancelled', nextKey, result.reason ?? 'cancelled');
					retryAfter = { serial, key: nextKey, resumes: since };
					key = null;
				} else if (result.status === 'stale-discarded') {
					markProvisionalFor(nextKey);
					staleRejected++;
					emit('stale-rejected', nextKey, result.reason ?? 'stale');
					retryAfter = { serial, key: nextKey, resumes: since };
					key = null;
				} else {
					markProvisionalFor(nextKey);
					failed++;
					stepDownDegradationInternal();
					lastStatus = 'failed';
					lastReason = result.reason ?? result.status;
					emit('failed', nextKey, lastReason);
					retryAfter = { serial, key: nextKey, resumes: since };
					key = null;
				}
			});
		};
		/** Settle an update that was stopped or replaced; it must not do anything more. */
		const stale = (): boolean => {
			if (!disposed && !controller.signal.aborted && key === nextKey) return false;
			finishRunning(controller);
			staleRejected++;
			emit('stale-rejected', nextKey, 'stale');
			return true;
		};
		/** Wait until no other world of the site is solved in full, and keep the turn to the end. */
		const takeTurn = async (): Promise<void> => {
			const { signal } = controller;
			if (!options.turn || turns.has(controller) || signal.aborted) return;
			try {
				const release = await options.turn(signal);
				if (signal.aborted) return release();
				turns.set(controller, release);
				signal.addEventListener('abort', () => endTurn(controller), { once: true });
			} catch {
				// The wait was ended with the update.
			}
		};
		const requestAllocation = (): void => {
			const allocate = options.client.causticAllocate;
			if (!allocate) {
				finishRunning(controller);
				markProvisionalFor(nextKey);
				stepDownDegradationInternal();
				failed++;
				lastStatus = 'failed';
				lastReason = 'ws6-allocation-unavailable';
				emit('failed', nextKey, lastReason);
				retryAfter = { serial, key: nextKey, resumes: since };
				key = null;
				return;
			}
			const realizationKey = `ws6:${nextKey}:${route}:base`;
			const epochOfBase = epochKey(options.client.epoch());
			const ids: Ws6BaseIds = {
				continuationId: encodeCanonicalTuple([
					WS6_CONTINUATION_CONTRACT,
					tokenId,
					nextKey,
					realizationKey,
					epochOfBase,
					dependencies.capture,
					'base',
				]),
				tokenId,
				physicalKey: nextKey,
				realizationKey,
				epochKey: epochOfBase,
				captureKey: dependencies.capture,
			};
			/** Where the light of a base came first, its transaction waits here for the plan. */
			let settleWhole: ((reply: Allocated | null) => void) | null = null;
			let refusal: Refusal | null = null;
			const deliver = ({ plan, reply }: Ws6BaseDelivery<CausticResidentPublished>): void => {
				const usable =
					!stale() &&
					verifyWs6PlanForm(plan).ok &&
					plan.replicateCount === WS6_REPLICATE_COUNT &&
					plan.milestones.length === 1;
				if (!usable) {
					if (reply.candidate) releaseUninstalled(reply.candidate, 'stale');
					return;
				}
				const whole = new Promise<Allocated | null>((resolve) => (settleWhole = resolve));
				beginTransaction(plan, null, { ids, reply, whole, refusal: () => refusal });
			};
			void allocate(allocateJob, nextKey, controller.signal, { ids, deliver }).then(
				async (reply) => {
					if (settleWhole) {
						let usable = false;
						try {
							usable = !!reply?.ok && !validateWs6AllocationReply(reply, degradedBudget);
						} catch {
							// As if no plan came.
						}
						if (reply && !reply.ok) refusal = reply.outcome;
						settleWhole(usable ? (reply as Allocated) : null);
						return;
					}
					if (stale()) return;
					if (!reply) {
						finishRunning(controller);
						markProvisionalFor(nextKey);
						cancelled++;
						lastStatus = 'cancelled';
						lastReason = 'allocation-cancelled';
						emit('cancelled', nextKey, lastReason);
						retryAfter = { serial, key: nextKey, resumes: since };
						key = null;
						return;
					}
					if (!reply.ok) {
						settleRefusal(reply.outcome);
						return;
					}
					let invalid: string | null;
					try {
						invalid = validateWs6AllocationReply(reply, degradedBudget);
					} catch (error) {
						invalid = `ws6-allocation-invalid-reply:${error instanceof Error ? error.message : String(error)}`;
					}
					if (invalid) {
						finishRunning(controller);
						markProvisionalFor(nextKey);
						stepDownDegradationInternal();
						failed++;
						lastStatus = 'failed';
						lastReason = invalid;
						emit('failed', nextKey, invalid);
						retryAfter = { serial, key: nextKey, resumes: since };
						key = null;
						return;
					}
					// Retained light was to answer, but what came is a plan that has to be traced.
					if (reply.allocation.reason !== 'relight-reused') await takeTurn();
					if (stale()) return;
					try {
						beginTransaction(reply.plan, reply.allocation);
					} catch (error) {
						finishRunning(controller);
						markProvisionalFor(nextKey);
						stepDownDegradationInternal();
						failed++;
						const reason = `ws6-allocation-start-failed:${error instanceof Error ? error.message : String(error)}`;
						lastStatus = 'failed';
						lastReason = reason;
						emit('failed', nextKey, reason);
						retryAfter = { serial, key: nextKey, resumes: since };
						key = null;
					}
				},
				() => {
					if (settleWhole) return settleWhole(null);
					finishRunning(controller);
					if (disposed || controller.signal.aborted || key !== nextKey) {
						staleRejected++;
						emit('stale-rejected', nextKey, 'rejected');
						return;
					}
					markProvisionalFor(nextKey);
					stepDownDegradationInternal();
					cancelled++;
					lastStatus = 'cancelled';
					lastReason = 'transport-rejected';
					emit('cancelled', nextKey, lastReason);
					retryAfter = { serial, key: nextKey, resumes: since };
					key = null;
				},
			);
		};
		/** Whether a refusal for `reason` leaves a base on screen, which stays a base. */
		const holdsBase = (reason: string): boolean =>
			current?.key === nextKey &&
			current.partial === true &&
			(CAPACITY_REFUSAL.test(reason) || REFINEMENT_FAULT.test(reason));
		/** What follows from a planner that answered with no plan, for whatever is on screen. */
		const settleRefusal = (outcome: Refusal): void => {
			finishRunning(controller);
			const reason = reasonOf(outcome);
			lastStatus = outcome.status;
			lastReason = reason;
			if (outcome.status === 'absent') {
				absent++;
				releaseProvisionalFor(nextKey, reason ?? 'ws6-allocation-absent');
				outcomeKey = nextKey;
				outcomeStatus = 'absent';
				outcomeDependencies = dependencies;
				lastDependencyProof = bindCausticOutcomeDependencies(dependencies);
				emit('absent', nextKey, reason ?? 'ws6-allocation-absent');
			} else if (outcome.status === 'withheld' && holdsBase(reason ?? '')) {
				keepBaseProvisional(reason ?? 'ws6-allocation-withheld');
			} else if (outcome.status === 'withheld' && keepAsLimited(nextKey, reason ?? '')) {
				// First light stays; the design it lacked room for is not retried.
			} else if (outcome.status === 'withheld') {
				withheld++;
				releaseProvisionalFor(nextKey, reason ?? 'ws6-allocation-withheld');
				outcomeKey = nextKey;
				outcomeStatus = 'withheld';
				outcomeDependencies = dependencies;
				lastDependencyProof = bindCausticOutcomeDependencies(dependencies);
				emit('withheld', nextKey, reason ?? 'ws6-allocation-withheld');
			} else if (outcome.status === 'cancelled') {
				markProvisionalFor(nextKey);
				cancelled++;
				emit('cancelled', nextKey, reason ?? 'ws6-allocation-cancelled');
				retryAfter = { serial, key: nextKey, resumes: since };
				key = null;
			} else if (outcome.status === 'superseded') {
				markProvisionalFor(nextKey);
				superseded++;
				emit('superseded', nextKey, reason ?? 'ws6-allocation-superseded');
				retryAfter = { serial, key: nextKey, resumes: since };
				key = null;
			} else {
				markProvisionalFor(nextKey);
				stepDownDegradationInternal();
				failed++;
				emit('failed', nextKey, reason ?? 'ws6-allocation-failed');
				retryAfter = { serial, key: nextKey, resumes: since };
				key = null;
			}
		};
		/**
		 * The base is shown and nothing can follow it. It stays what it is, a base, which nothing reads
		 * as settled; the update is asked again when something changes.
		 */
		const keepBaseProvisional = (why: string): void => {
			finishRunning(controller);
			markProvisionalFor(nextKey);
			withheld++;
			// A base that was refused its installation left nothing on screen.
			lastStatus = current?.key === nextKey ? 'published' : 'withheld';
			lastReason = `ws6-base-only:${why}`;
			if (lastReport)
				lastReport = {
					...lastReport,
					labels: [...new Set([...lastReport.labels, 'ws6-base-only'])].sort(),
				};
			emit('withheld', nextKey, lastReason);
			retryAfter = { serial, key: nextKey, resumes: since };
			key = null;
		};
		/** First light is on the screen; the rest waits until no other world is solved in full. */
		const allocateInTurn = async (): Promise<void> => {
			await takeTurn();
			// An update that ended meanwhile must not reach the worker: its request would take the
			// place of the one that replaced it.
			if (!stale()) requestAllocation();
		};
		// First-light publication is deliberately separate from the production
		// estimator: an independent design epoch at 8 × 512 roots per source.
		// The validation-pilot allocator then derives the canonical plan.
		void options.client
			.caustic(firstLightJob, nextKey, controller.signal, {
				purpose: 'first-valid',
				next: { key: nextKey, job: { ...job, budget: degradedBudget } },
			})
			.then(
				(outcome) => {
					if (disposed || controller.signal.aborted || key !== nextKey) {
						finishRunning(controller);
						staleRejected++;
						emit('stale-rejected', nextKey, 'stale');
						if (outcome.status === 'published') releaseUninstalled(outcome, 'stale');
						return;
					}
					if (
						outcome.status === 'cancelled' &&
						(outcome.reason === 'relight-ready' || outcome.reason === 'design-ready')
					) {
						// A base is a full solve, so its turn is taken before the plan is asked for.
						// Retained light traces none, and waits for nobody.
						if (outcome.reason === 'design-ready') void allocateInTurn();
						else requestAllocation();
						return;
					}
					lastStatus = outcome.status;
					lastReason = reasonOf(outcome);
					// A refusal keeps its report, so diagnostics can say why light is withheld.
					if ('report' in outcome) lastReport = outcome.report;
					if (outcome.status === 'published') {
						const existingLabels = Array.isArray(outcome.report.labels)
							? outcome.report.labels
							: [];
						const labels = [...new Set([...existingLabels, 'first'])].sort();
						const labeledOutcome = {
							...outcome,
							report: { ...outcome.report, labels },
						} as Published;
						lastReport = labeledOutcome.report;
						ws6FirstLightMs = performance.now() - requestedAtMs;
						published++;
						const residency = options.client.residencyKey?.();
						const built = requestOf(
							labeledOutcome,
							sceneRevision,
							residency,
							job.dispersiveReplay,
							replayDigest,
						);
						if (current?.token) {
							current.token.live = false;
							current.token.reason = 'superseded';
						}
						current = {
							key: nextKey,
							residency,
							request: built.request,
							token: built.token,
							generation: built.generation,
							replayDigest: built.generation.replayDigest ?? '',
							dependencies,
							route,
							serial,
							provisional: true,
						};
						lastDependencyProof = bindCausticProductDependencies(dependencies);
						sawUnsettled = false;
						clearOutcome();
						emit(
							'published',
							nextKey,
							labels.join(','),
							built.token
								? { generationId: built.token.id, residentBytes: built.token.bytes }
								: undefined,
						);
						options.invalidate();
						if (!options.picturing) void allocateInTurn();
						else
							void afterPicture(options.picturing, () => controller.signal.aborted).then(
								allocateInTurn,
							);
						return;
					}
					finishRunning(controller);
					if (outcome.status === 'absent') {
						absent++;
						outcomeKey = nextKey;
						outcomeStatus = 'absent';
						outcomeDependencies = dependencies;
						lastDependencyProof = bindCausticOutcomeDependencies(dependencies);
						emit('absent', nextKey, lastReason);
					} else if (outcome.status === 'withheld') {
						withheld++;
						outcomeKey = nextKey;
						outcomeStatus = 'withheld';
						outcomeDependencies = dependencies;
						lastDependencyProof = bindCausticOutcomeDependencies(dependencies);
						emit('withheld', nextKey, lastReason);
					} else if (outcome.status === 'cancelled') {
						cancelled++;
						emit('cancelled', nextKey, lastReason);
						retryAfter = { serial, key: nextKey, resumes: since };
						key = null;
					} else if (outcome.status === 'failed') {
						stepDownDegradationInternal();
						failed++;
						emit('failed', nextKey, lastReason);
						retryAfter = { serial, key: nextKey, resumes: since };
						key = null;
					} else {
						superseded++;
						emit('superseded', nextKey, lastReason);
						retryAfter = { serial, key: nextKey, resumes: since };
						key = null;
					}
				},
				() => {
					finishRunning(controller);
					if (disposed || controller.signal.aborted || key !== nextKey) {
						staleRejected++;
						emit('stale-rejected', nextKey, 'rejected');
						return;
					}
					stepDownDegradationInternal();
					cancelled++;
					emit('cancelled', nextKey, 'transport-rejected');
					retryAfter = { serial, key: nextKey, resumes: since };
					key = null;
				},
			);
	}

	function start(
		nextKey: string,
		job: CausticJob,
		serial: number,
		route: CausticRoute,
		dependencies: CausticTransportDependencies,
		replayDigest: string,
	): void {
		stop();
		clearOutcome();
		const controller = new AbortController();
		running = controller;
		const since = resumes;
		starts++;
		emit('start', nextKey);
		// The update's whole key is its revision: a source, gain, albedo or route edit keeps or
		// changes the optics dependency but is a new update, which the binding must see as a new
		// revision rather than as a dependency edit under the old one (fail-closed).
		const sceneRevision = nextKey;
		const degradedBudget = applyDegradationBudget(job.budget);
		if (
			options.client.causticMilestone &&
			options.client.causticAllocate &&
			isCanonicalWs6Budget(degradedBudget)
		) {
			running = null;
			startWs6Transaction(
				nextKey,
				job,
				serial,
				route,
				dependencies,
				sceneRevision,
				degradedBudget,
				replayDigest,
			);
			return;
		}
		const targetRoots =
			degradedBudget.rootsPerReplicate ?? DEFAULT_CAUSTIC_BUDGET.rootsPerReplicate;
		const useProgressive = options.progressive ?? targetRoots >= 1024;
		// Two-stage progressive schedule (first-valid at 12.5% -> settled refinement at 100%)
		// avoids redundant intermediate full re-traces while preserving fast edit-to-light
		// and rank 5a -> 5b WRR + dual-slot atomic swap.
		const stages = useProgressive
			? [progressiveRootStages(targetRoots)[0]!, targetRoots]
			: [targetRoots];
		const runStage = (stageIndex: number): void => {
			if (disposed || controller.signal.aborted || key !== nextKey) return;
			const stageRoots = stages[stageIndex]!;
			const isRefining = stageIndex < stages.length - 1;
			const purpose: 'first-valid' | 'refinement' | 'settled' =
				stages.length > 1 ? (stageIndex === 0 ? 'first-valid' : 'refinement') : 'first-valid';
			const stageJob: CausticJob = {
				...job,
				budget: { ...degradedBudget, rootsPerReplicate: stageRoots },
			};
			void options.client.caustic(stageJob, nextKey, controller.signal, { purpose }).then(
				(outcome) => {
					if (disposed || controller.signal.aborted || key !== nextKey) {
						finishRunning(controller);
						staleRejected++;
						emit('stale-rejected', nextKey, 'stale');
						if (outcome.status === 'published') releaseUninstalled(outcome, 'stale');
						return;
					}
					lastStatus = outcome.status;
					lastReason = reasonOf(outcome);
					if ('report' in outcome) {
						const existingLabels = Array.isArray(outcome.report.labels)
							? outcome.report.labels
							: [];
						lastReport = isRefining
							? {
									...outcome.report,
									labels: [...new Set([...existingLabels, 'refining'])].sort(),
								}
							: outcome.report;
					}
					const reason = lastReason;
					if (outcome.status === 'published') {
						if (stageIndex === 0) published++;
						const residency = options.client.residencyKey?.();
						const built = requestOf(
							outcome,
							sceneRevision,
							residency,
							job.dispersiveReplay,
							replayDigest,
						);
						// Same-epoch refinement swaps atomically: release prior main token
						// without sending a duplicate worker release (worker already swapped via installAtomic).
						if (current?.token) {
							current.token.live = false;
							current.token.reason = 'superseded';
						}
						current = {
							key: nextKey,
							residency,
							request: built.request,
							generation: built.generation,
							replayDigest: built.generation.replayDigest ?? '',
							token: built.token,
							dependencies,
							route,
							serial,
							provisional: false,
						};
						lastDependencyProof = bindCausticProductDependencies(dependencies);
						sawUnsettled = false;
						clearOutcome();
						const labels = lastReport?.labels;
						emit(
							'published',
							nextKey,
							Array.isArray(labels) ? labels.join(',') : null,
							built.token
								? {
										generationId: built.token.id,
										residentBytes: built.token.bytes,
									}
								: undefined,
						);
						options.invalidate();
						if (isRefining) {
							runStage(stageIndex + 1);
						} else if (running === controller) {
							running = null;
						}
						return;
					}
					finishRunning(controller);
					if (outcome.status === 'absent') {
						absent++;
						outcomeKey = nextKey;
						outcomeStatus = 'absent';
						outcomeDependencies = dependencies;
						lastDependencyProof = bindCausticOutcomeDependencies(dependencies);
						emit('absent', nextKey, reason);
					} else if (outcome.status === 'withheld') {
						withheld++;
						outcomeKey = nextKey;
						outcomeStatus = 'withheld';
						outcomeDependencies = dependencies;
						lastDependencyProof = bindCausticOutcomeDependencies(dependencies);
						emit('withheld', nextKey, reason);
					} else if (outcome.status === 'cancelled') {
						cancelled++;
						emit('cancelled', nextKey, reason);
						retryAfter = { serial, key: nextKey, resumes: since };
						key = null;
					} else if (outcome.status === 'failed') {
						// WS5/C13: step down one degradation rung on worker execution failure.
						stepDownDegradationInternal();
						failed++;
						emit('failed', nextKey, reason);
						retryAfter = { serial, key: nextKey, resumes: since };
						key = null;
					} else {
						superseded++;
						emit('superseded', nextKey, reason);
						retryAfter = { serial, key: nextKey, resumes: since };
						key = null;
					}
				},
				() => {
					finishRunning(controller);
					if (disposed || controller.signal.aborted || key !== nextKey) {
						staleRejected++;
						emit('stale-rejected', nextKey, 'rejected');
						return;
					}
					// WS5/C13: worker crash or transport rejection steps down one degradation rung.
					stepDownDegradationInternal();
					cancelled++;
					emit('cancelled', nextKey, 'transport-rejected');
					retryAfter = { serial, key: nextKey, resumes: since };
					key = null;
				},
			);
		};
		runStage(0);
	}

	return {
		/** Called by the G3 stage before each frame; never starts work for a camera change. */
		read(): CausticStageRequest | null {
			if (disposed) return null;
			const backend = options.backend ? options.backend() : 'webgpu';
			if (backend !== 'webgpu') {
				if (!backendRefusal) {
					stop();
					releaseCurrent('webgpu-required');
					key = null;
					retryAfter = null;
					sawUnsettled = false;
					clearOutcome();
					lastRoute = null;
					lastDependencyProof = null;
					lastReport = null;
					consumed = null;
					lastStatus = 'withheld';
					lastReason = 'webgpu-required';
					withheld++;
					backendRefusal = true;
					emit('withheld', 'webgpu-required', 'webgpu-required');
					options.invalidate();
				} else {
					releaseCurrent('webgpu-required');
				}
				return null;
			}
			if (backendRefusal) {
				backendRefusal = false;
				lastStatus = null;
				lastReason = null;
			}
			retryPendingReleases();
			if (!current && !running) takeHanded();
			const residency = options.client.residencyKey?.();
			if (residency !== undefined) {
				const previous = lastResidency;
				const changed = residency !== previous;
				lastResidency = residency;
				if (
					current &&
					(residency === null ||
						(current.residency !== undefined && current.residency !== residency))
				) {
					// The worker realm or accepted snapshot that owned the resident generation
					// is gone: fail closed at once and release main-side capacity on this frame.
					releaseCurrent('realm-lost');
				}
				if (changed) {
					// Reset retry suppression only on a real realm loss, restoration or replacement
					// for the D1-coupled route (on-demand regeneration). The studio/no-D1 route has
					// no D1 serial to resettle, so a rejected/crashed key waits for a key change or
					// capture re-accept instead of retrying per frame. Repeated reads while residency
					// stays null must not start a job per frame.
					const lost = previous !== null && previous !== undefined && residency === null;
					const restored = previous === null && residency !== null;
					const replaced = typeof previous === 'string' && typeof residency === 'string';
					const realmRestarted = replaced && previous.split(':')[0] !== residency.split(':')[0];
					if (realmRestarted) {
						// WS5/C13: worker crash restart steps down one degradation rung.
						stepDownDegradationInternal();
					}
					if ((lost || restored || replaced) && options.settled() !== null) {
						retryAfter = null;
						if (running === null) key = null;
					}
				}
			}
			// Light planned for the device is more than a worker without one can hold: the page would end.
			if (options.client.relayFailed?.()) {
				stop();
				releaseCurrent('relay-failed');
				key = null;
				lastStatus = 'withheld';
				lastReason = 'relay-failed';
				return null;
			}
			// WS5/C15: evaluate observable runtime withholding triggers (sustained
			// presentation latency breach after L5, or degradation ladder at L6).
			const sustainedLatencyBreach = options.sustainedLatencyBreach?.() ?? false;
			const withholding = evaluateWithholdingTrigger({
				ladderLevel: degradationLevel,
				sustainedLatencyBreach,
			});
			if (withholding.withhold || degradationLevel >= 6) {
				stop();
				// Drop the requested key so a job stopped before first light, or a
				// provisional product stopped mid-transaction, restarts when the
				// withholding clears.
				key = null;
				lastStatus = 'withheld';
				lastReason = withholding.withhold ? withholding.label : 'g4-withheld-pressure';
				return null;
			}
			const dependency = options.client.dependencyKey();
			if (dependency === null) {
				// Accepted capture is gone (capture drop, uninstall, incomplete geometry): the
				// physical product is no longer valid. Fail closed and drop it without resurrection.
				stop();
				releaseCurrent('unsettled');
				key = null;
				retryAfter = null;
				sawUnsettled = false;
				clearOutcome();
				lastRoute = null;
				lastDependencyProof = null;
				return null;
			}
			const d1 = options.settled();
			let route: CausticRoute | null = null;
			let serial = 0;
			let sources: DiffuseSources | null = null;
			let reflectance: D1Settled['reflectance'] | null = null;
			if (d1) {
				route = 'd1-coupled';
				serial = d1.serial;
				sources = d1.sources;
				reflectance = d1.reflectance;
			} else {
				const studio = options.studio?.() ?? null;
				if (studio) {
					route = 'studio-no-d1';
					sources = studio.sources;
					reflectance = studio.reflectance;
				}
			}
			if (route === null || sources === null || reflectance === null) {
				// D1 transition (or studio inputs temporarily unavailable): presentation fails
				// closed and obsolete in-flight work stops. The lifecycle classifier separates
				// retaining a verified product/refusal from invalidating when none is retained.
				const decision = classifyLifecycleTransition({
					captureAvailable: true,
					epochCurrent: true,
					priorKey: current?.key ?? outcomeKey,
					currentKey: null,
				});
				stop();
				key = null;
				retryAfter = null;
				if (decision.product === 'retain') {
					if (current) sawUnsettled = true;
					if (outcomeKey !== null) outcomeSawUnsettled = true;
				}
				return null;
			}
			lastRoute = route;
			const epoch = options.client.epoch();
			// Share the memo key with the G3 stage on D1-coupled frames: `stage.ts`
			// passes the full settled D1 state (including serial). The returned
			// `shading.key` remains the material/reflectance table key only, so the
			// physical dependency stays invariant to D1 rescheduling.
			const shading = shownShading(
				shadingMemo(participants(options.roots()), d1 ?? { reflectance }),
			);
			const dependencies: CausticTransportDependencies = {
				epoch: epochKey(epoch),
				capture: dependency,
				route,
				sources: sources.key,
				shading: shading.key,
			};
			const dependencyKey = causticTransportKey(dependencies);
			const replay = options.dispersiveReplay?.() ?? null;
			const replayDigest = replayDigestOf(replay);
			const nextKey = replayDigest ? `${dependencyKey}|ws8-replay:${replayDigest}` : dependencyKey;
			if (retryAfter !== null) {
				const blocked =
					nextKey === retryAfter.key &&
					resumes === retryAfter.resumes &&
					(route !== 'd1-coupled' || serial === retryAfter.serial);
				if (blocked) return current && current.key === nextKey ? current.request : null;
				retryAfter = null;
			}
			if (current === null && outcomeKey === nextKey && outcomeStatus !== null) {
				// Deterministic refusals are retained only with a verified dependency
				// snapshot; a missing or bad proof clears the refusal and recomputes.
				if (outcomeDependencies === null) {
					clearOutcome();
					key = null;
					lastDependencyProof = proveCausticProductReuse(null, dependencies).proof;
				} else {
					const proof = proveCausticProductReuse(
						{
							key: causticTransportKey(outcomeDependencies),
							dependencies: outcomeDependencies,
						},
						dependencies,
					);
					lastDependencyProof = proof.proof;
					if (proof.outcome === 'reusable') {
						key = nextKey;
						if (outcomeSawUnsettled) {
							outcomeReused++;
							outcomeSawUnsettled = false;
							emit('reused', nextKey, `${outcomeStatus}-dependencies-unchanged`);
						}
						return null;
					}
					clearOutcome();
					key = null;
				}
			}
			if (current && current.replayDigest !== replayDigest) {
				// WS8 replay identity is part of the physical product: a different or
				// removed replay invalidates the retained publication before proving reuse.
				releaseCurrent('superseded');
				current = null;
				key = null;
				sawUnsettled = false;
			}
			if (current) {
				const proof = proveCausticProductReuse(
					{ key: causticTransportKey(current.dependencies), dependencies: current.dependencies },
					dependencies,
				);
				lastDependencyProof = proof.proof;
				// Reuse a provisional product only while its WS6 job is running. A
				// provisional product left behind by a retry, failure or withholding stop
				// must not short-circuit recovery when that stop clears.
				if (
					proof.outcome === 'reusable' &&
					!(
						(current.partial || (current.provisional && current.key === nextKey)) &&
						running === null
					)
				) {
					key = nextKey;
					const schedulingChanged =
						sawUnsettled || (route === 'd1-coupled' && serial !== current.serial);
					if (schedulingChanged) {
						reused++;
						current.serial = serial;
						sawUnsettled = false;
						emit(
							'reused',
							nextKey,
							route === 'studio-no-d1' ? 'studio-no-d1' : 'derived-state-only',
						);
					} else {
						sawUnsettled = false;
					}
					return current.request;
				}
				// A verified proof rejected a mismatched or unverifiable product: strict
				// valid→invalid drops it before a new update starts.
				releaseCurrent('superseded');
				key = null;
				sawUnsettled = false;
			} else {
				lastDependencyProof = proveCausticProductReuse(null, dependencies).proof;
			}
			if (nextKey !== key) {
				// Strict valid→invalid: the old layer is withheld at once and its
				// worker-resident generation is released before the new update starts.
				releaseCurrent('superseded');
				key = nextKey;
				start(
					nextKey,
					{
						revision: `${epochKey(epoch)}|${dependency}`,
						route,
						sources,
						reflectance: reflectance as CausticJob['reflectance'],
						options: PRODUCTION_DIFFUSE_OPTIONS,
						shading: shading.table,
						...(options.spectral ? { spectral: options.spectral } : {}),
						...(replay ? { dispersiveReplay: replay } : {}),
						...(options.budget ? { budget: options.budget } : {}),
					},
					serial,
					route,
					dependencies,
					replayDigest,
				);
			}
			// A new update is in flight (or an earlier attempt is waiting on a key change):
			// no verified product is available for this key yet, so presentation fails closed.
			return null;
		},
		/** True while an update is in flight: the current product will be replaced. */
		updating: (): boolean => running !== null,
		/** The Stage or Preview refused or drew what `read` gave it. */
		consumed(outcome: CausticConsumerOutcome): void {
			if (outcome.candidate === current?.request.candidate) consumed = outcome;
		},
		stats(): CausticControllerStats {
			// A11 cold start: before the first report arrives, a scene that actually
			// holds a dielectric caster is pending, so the labelled raster-only
			// transmission preview stands in rather than a dark hole.
			const hasDielectric =
				lastReport?.casterAdmission?.some((entry) => entry.kind === 'dielectric') ??
				rootsHaveDielectricCaster(options.roots());
			const fallback: 'preview-approx-transmission' | null =
				current !== null
					? (lastReport?.transmissionFallback ?? null)
					: lastReport === null
						? hasDielectric
							? 'preview-approx-transmission'
							: null
						: (lastReport.transmissionFallback ??
							(hasDielectric ? 'preview-approx-transmission' : null));
			const seen = current && consumed?.candidate === current.request.candidate ? consumed : null;
			const reported =
				lastReport?.coverage && seen
					? {
							...lastReport,
							coverage: applyWs6ConsumerPublication(lastReport.coverage, {
								generationId: current!.generation.generationId,
								outcome: seen.status,
								reason: seen.status === 'refused' ? seen.reason : null,
								labels: seen.labels,
							}),
						}
					: lastReport;
			return {
				starts,
				published,
				absent,
				withheld,
				cancelled,
				superseded,
				failed,
				staleRejected,
				reused,
				outcomeReused,
				retainedOutcome: outcomeKey !== null ? outcomeStatus : null,
				running: running !== null,
				key,
				retainedKey: current?.key ?? null,
				route: current?.route ?? lastRoute,
				lastStatus,
				lastReason,
				lastReport: reported,
				lastGeneration: current?.generation ?? null,
				transmissionFallback: fallback,
				lastDependencyProof,
				generationId: current?.token?.id ?? null,
				residentBytes: current?.token?.bytes ?? 0,
				releasedGenerations,
				acknowledgedReleases,
				releaseFailures,
				pendingReleases: pendingReleases.size,
				releaseRequests,
				releaseAttempts,
				shadingMemo: shadingMemo.stats(),
				degradationLevel,
				ws6Progress,
				ws6FirstLightMs,
				ws6Milestones,
			};
		},
		/** WS5/C13 step down one degradation rung on worker restart or capacity refusal. */
		stepDownDegradation(): DegradationLevel {
			return stepDownDegradationInternal();
		},
		/** Reset degradation rung to L0 after pressure clears cleanly. */
		resetDegradation(): void {
			degradationLevel = 0;
		},
		/** Opt-in event observer for qualification event timelines. */
		/** The view is shown again. What was cancelled while it was away is due. */
		resume(): void {
			resumes += 1;
			options.invalidate();
		},
		observe(observer: (event: CausticControllerEvent) => void): () => void {
			observers.add(observer);
			return () => observers.delete(observer);
		},
		dispose(): void {
			disposed = true;
			handOver();
			stopHandingOver?.();
			stopRelay?.();
			stop();
			releaseCurrent('disposed');
			key = null;
			retryAfter = null;
			sawUnsettled = false;
			clearOutcome();
			lastRoute = null;
			lastDependencyProof = null;
		},
	};
}

export type CausticController = ReturnType<typeof createCausticController>;
