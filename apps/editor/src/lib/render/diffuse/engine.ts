/**
 * The retained D1 engine: one committed solution per accepted V1 epoch.
 *
 * An update builds the next patch set, carries retained exchange, shadow and gather
 * records forward, recasts only invalidated ones against the whole current scene,
 * replays the deterministic refinement on the retained prefixes, rebuilds the
 * operator generation when any exchange record changed, re-derives H0, closes the
 * global residual from a warm start and re-evaluates the gather. Work happens on
 * copies; nothing is committed unless the whole update completes, so a cancelled
 * update leaves the previous solution and its dependencies intact. Local
 * invalidation and global residual closure are separate: any change to F or H0 is
 * followed by a whole-domain residual check.
 */
import type { OpticalScene } from '../optics/scene';
import { dielectricSceneSignature } from '../optics/query';
import {
	completeSpectralChords,
	hasWeighedChords,
	patchSetSteps,
	type ChordMode,
	type PatchSet,
} from './exchange';
import { closureOf } from './closure';
import { applyGather, compressGather } from './gather';
import { solveHeld } from './held-solve';
import {
	type AnyOperator,
	dimmedSums,
	isHeld,
	type Operator,
	operatorOfLinks,
	operatorRows,
	operatorSteps,
} from './operator';
import {
	residentExchangePhase,
	residentLinks,
	residentSky,
	spectralExchange,
	type ResidentExchange,
} from './resident-exchange';
import { buildHierarchy, type Hierarchy } from './hierarchy';
import { buildFineGraph } from './graph';
import { FactorCache } from './coarse';
import { buildPatchTree, buildPlan, type CompressionPlan, type PatchTree } from './compress';
import type { Accelerator } from './multigrid';
import {
	displayPhase,
	gatherPhase,
	newWork,
	type DisplayRetained,
	type Pass,
	type Phase,
	retainedDiagnostics,
	retainedTotal,
	type State,
	shadowPhase,
} from './passes';
import { vec3 } from './random';
import { changedBoxes, retentionDomain } from './retention';
import { allFinite, runWith, type Solution, solve, solveCooperative } from './solve';
import { residentShadowPhase } from './resident-shadows';
import { addDirect, shadowKey, skyIrradiance, skyRadiance, type ShadowRow } from './sources';
import { memoryLedgerSteps, RECEIVED_BYTES, sumsBytes, unsharedBytes } from './memory';
import { newPortalStats } from './portal';
import { committedPortalEpoch, measurePortalTable, preparePortalGuides } from './portal-phase';
import { exchangePhase } from './exchange-phase';
import { matteOf, prepareReflectance } from './reflectance-phase';
import type { PortalTable } from './portal';
import { stageBaselines } from './paired';
import { createSkySampler, type SkySampler } from '../transport/sky-sampler';
import { bindAssemblyPlan, planAssemblies } from './assemblies';
import { hasInternalSource } from './assembly-cage';
import { AssemblyRowCache, prepareSharedExchange, type SharedExchange } from './assembly-shared';
import type { LiveSolve } from '../live-light/kit';
import { type Components, DEFAULT_OPTIONS, type DiffuseOptions } from './types';
import {
	type DiffuseCausticIdentity,
	type DiffuseCausticReadback,
	type DiffuseCausticRequest,
	type DiffuseClosure,
	type DiffuseOrdinaryBaseline,
	type DiffuseRequest,
	type DiffuseResult,
	quality,
} from './engine-types';

class Cancelled extends Error {
	constructor() {
		super('cancelled');
	}
}

function now() {
	return performance.now();
}

export type {
	DiffuseCausticIdentity,
	DiffuseCausticReadback,
	DiffuseCausticRequest,
	DiffuseCausticStatus,
	DiffuseOrdinaryBaseline,
	DiffuseRequest,
	DiffuseResult,
	DiffuseQuality,
	DiffuseClosure,
} from './engine-types';

type OrdinaryCache = {
	readonly operatorGeneration: number;
	readonly optionsKey: string;
	readonly mediumKey: string;
	readonly rho: Float64Array;
	readonly send: Float64Array;
	readonly h0: Float64Array;
	readonly x: Float64Array;
	/** What of `x` left by the matte part of each patch. */
	readonly matte: Float64Array;
	readonly withheld: Uint8Array;
	readonly status: Solution['status'];
	readonly residual: number;
	readonly bound: number;
	readonly q: number;
	readonly sweeps: number;
	readonly bytes: number;
};

/** Let others run after each slice of work, and stop when asked. */
function slicedCheckpoint(request: DiffuseRequest, paused: (milliseconds: number) => void) {
	let resumed = now();
	const slice = request.slice ?? 4;
	// The scene may change while paused: stop is checked after every pause, before any read.
	return async () => {
		if (request.pause && now() - resumed > slice) {
			const t = now();
			await request.pause();
			resumed = now();
			paused(resumed - t);
		}
		if (request.shouldStop?.()) throw new Cancelled();
	};
}

/** Runs `steps` to their end, with a checkpoint where they pause. */
async function checkedSteps<T>(steps: Generator<void, T, void>, checkpoint: () => Promise<void>) {
	let step = steps.next();
	for (; !step.done; step = steps.next()) await checkpoint();
	return step.value;
}

function sameFloat64(a: Float64Array, b: Float64Array): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}

/** The last solve without caustic light, for another display of the same world. */
type Published = {
	readonly x: Float64Array;
	readonly first: Float64Array;
	readonly result: Omit<
		DiffuseResult,
		'work' | 'display' | 'patches' | 'receivers' | 'caustic' | 'ordinary'
	>;
	readonly labels: readonly string[];
	readonly uncertain: number;
	readonly lost: number;
	readonly lights: DiffuseRequest['sources']['lights'];
};

type CausticResolution =
	| { readonly inject: false; readonly readback: DiffuseCausticReadback }
	| {
			readonly inject: true;
			readonly status: 'qualified' | 'provisional';
			readonly diagnosticOptIn: boolean;
			readonly rhs: Float64Array;
			readonly incident: Float64Array | null;
			readonly identity: DiffuseCausticIdentity;
			readonly expected: DiffuseCausticIdentity;
			readonly provenance: Readonly<Record<string, unknown>>;
			readonly patchKeys: readonly string[];
	  };

type CausticFinal = {
	readonly readback: DiffuseCausticReadback;
	readonly bytes: number;
	readonly injected: boolean;
	readonly rhs: Float64Array | null;
	readonly receiverFirstResponse: Float64Array | null;
};

function identityMismatch(
	identity: DiffuseCausticIdentity,
	expected: DiffuseCausticIdentity,
): string | null {
	if (identity.snapshotKey !== expected.snapshotKey) return 'snapshot-key-mismatch';
	if (identity.partitionGeneration !== expected.partitionGeneration)
		return 'partition-generation-mismatch';
	if (identity.coverageRevision !== expected.coverageRevision) return 'coverage-revision-mismatch';
	if (identity.contactRevision !== expected.contactRevision) return 'contact-revision-mismatch';
	if (identity.basisKey !== expected.basisKey) return 'basis-key-mismatch';
	return null;
}

function withheldCaustic(
	request: DiffuseCausticRequest,
	status: 'withheld' | 'off',
	reason: string,
): CausticResolution {
	return {
		inject: false,
		readback: {
			status,
			reason,
			identity: request.identity,
			expected: request.expected,
			provenance: request.provenance ? { ...request.provenance } : {},
			patchKeys: [],
			incident: null,
			firstResponse: null,
			receiverFirstResponse: null,
			bytes: 0,
			diagnosticOptIn: request.allowProvisional === true,
		},
	};
}

function causticLiveFailure(request: DiffuseCausticRequest | undefined): string | null {
	if (!request?.isLive) return null;
	const live = request.isLive();
	return live.live ? null : (live.reason ?? 'store-released');
}

function resolveCausticRequest(
	request: DiffuseCausticRequest | undefined,
	patchKeys: readonly string[],
): CausticResolution | null {
	if (!request) return null;
	if (request.status === 'off')
		return withheldCaustic(request, 'off', request.reason ?? 'caustic-off');
	const liveFailure = causticLiveFailure(request);
	if (liveFailure) return withheldCaustic(request, 'withheld', liveFailure);
	const mismatch = identityMismatch(request.identity, request.expected);
	if (mismatch) return withheldCaustic(request, 'withheld', mismatch);
	if (request.status === 'withheld')
		return withheldCaustic(request, 'withheld', request.reason ?? 'caustic-withheld');
	if (request.status === 'provisional' && request.allowProvisional !== true)
		return withheldCaustic(request, 'withheld', 'provisional-field-not-permitted');
	if (request.status !== 'qualified' && request.status !== 'provisional')
		return withheldCaustic(request, 'withheld', 'invalid-caustic-status');
	const n = patchKeys.length;
	if (request.patchKeys.length !== n)
		return withheldCaustic(request, 'withheld', 'patch-key-mismatch');
	for (let i = 0; i < n; i++)
		if (request.patchKeys[i] !== patchKeys[i])
			return withheldCaustic(request, 'withheld', 'patch-key-mismatch');
	if (!request.rhs || request.rhs.length !== 3 * n)
		return withheldCaustic(request, 'withheld', 'caustic-rhs-dimension-mismatch');
	const signedSpectral = request.signedSpectral === true;
	let nonzero = false;
	for (let i = 0; i < request.rhs.length; i++) {
		const value = request.rhs[i]!;
		if (!Number.isFinite(value))
			return withheldCaustic(request, 'withheld', 'non-finite-caustic-rhs');
		if (value < 0 && !signedSpectral)
			return withheldCaustic(request, 'withheld', 'negative-caustic-rhs');
		if (value !== 0) nonzero = true;
	}
	if (request.incident) {
		if (request.incident.length !== 3 * n)
			return withheldCaustic(request, 'withheld', 'invalid-caustic-incident');
		for (let i = 0; i < request.incident.length; i++) {
			const value = request.incident[i]!;
			if (!Number.isFinite(value) || (value < 0 && !signedSpectral))
				return withheldCaustic(request, 'withheld', 'invalid-caustic-incident');
		}
	}
	if (!nonzero) return withheldCaustic(request, 'off', 'zero-caustic-rhs');
	return {
		inject: true,
		status: request.status === 'provisional' ? 'provisional' : 'qualified',
		diagnosticOptIn: request.status === 'provisional' && request.allowProvisional === true,
		rhs: Float64Array.from(request.rhs),
		incident: request.incident ? Float64Array.from(request.incident) : null,
		identity: request.identity,
		expected: request.expected,
		provenance: request.provenance ? { ...request.provenance } : {},
		patchKeys: [...patchKeys],
	};
}

function finalizeCaustic(
	resolution: CausticResolution | null,
	W: Parameters<typeof applyGather>[0],
	solutionStatus: string,
): CausticFinal | null {
	if (!resolution) return null;
	if (!resolution.inject)
		return {
			readback: resolution.readback,
			bytes: 0,
			injected: false,
			rhs: null,
			receiverFirstResponse: null,
		};
	const receiverFirstResponse = applyGather(W, resolution.rhs);
	// D1-owned per-update buffers only; caller residency is charged by OpticalCapacity.
	const bytes =
		resolution.rhs.byteLength +
		(resolution.incident?.byteLength ?? 0) +
		receiverFirstResponse.byteLength;
	const withheldBySolve =
		solutionStatus === 'unsupported-lossless' ||
		solutionStatus === 'invalid' ||
		solutionStatus === 'unbounded';
	if (withheldBySolve)
		return {
			readback: {
				status: 'withheld',
				reason: solutionStatus,
				identity: resolution.identity,
				expected: resolution.expected,
				provenance: resolution.provenance,
				patchKeys: [],
				incident: null,
				firstResponse: null,
				receiverFirstResponse: null,
				bytes,
				diagnosticOptIn: resolution.diagnosticOptIn,
			},
			bytes,
			injected: true,
			rhs: resolution.rhs,
			receiverFirstResponse,
		};
	return {
		readback: {
			status: resolution.status,
			reason: null,
			identity: resolution.identity,
			expected: resolution.expected,
			provenance: resolution.provenance,
			patchKeys: resolution.patchKeys,
			incident: resolution.incident,
			firstResponse: resolution.rhs,
			receiverFirstResponse,
			bytes,
			diagnosticOptIn: resolution.diagnosticOptIn,
		},
		bytes,
		injected: true,
		rhs: resolution.rhs,
		receiverFirstResponse,
	};
}

/** A published solve and all that the next update reads of it. None of it is written to again. */
export type DiffuseSolve = {
	readonly state: State;
	readonly withheld: Uint8Array | null;
	readonly ordinary: OrdinaryCache | null;
	readonly published: Published;
	readonly extras: number;
};

/** What each of these solves holds that neither `present` nor one before it in the list does. */
export function unsharedSolveBytes(
	present: DiffuseSolve | null,
	solves: readonly DiffuseSolve[],
): number[] {
	if (!solves.length) return [];
	const held = (s: State) => ({ ...s, receivers: [...s.receivers.values()] });
	const kept = new Set<object>();
	if (present) unsharedBytes(held(present.state), kept);
	return solves.map(({ state, extras }) => extras + unsharedBytes(held(state), kept));
}

export class DiffuseEngine {
	#state: State | null = null;
	/** Per patch: 1 where the last published solve withheld B. */
	#withheld: Uint8Array | null = null;
	/**
	 * Ordinary-only D1 solution retained alongside an injected caustic solve so
	 * `closure()` returns `B_ordinary / π` (never `B_combined / π`).
	 */
	#ordinary: OrdinaryCache | null = null;
	#published: Published | null = null;
	/** Retained bytes of `#state` the ledger does not walk (gather, multigrid, D3, D4). */
	#extras = 0;
	#generation = 0;
	/** Exact-identity factorization reuse across updates of this engine. */
	#factors = new FactorCache(4);
	/** D4 prototype internal-row table cache and byte ledger. */
	#assemblyCache: AssemblyRowCache;
	/** G3 sky proposal cache, keyed by the accepted source identity. */
	#samplerKey = '';
	#sampler: SkySampler | null = null;
	readonly options: DiffuseOptions;

	constructor(options: Partial<DiffuseOptions> = {}) {
		this.options = { ...DEFAULT_OPTIONS, ...options };
		this.#assemblyCache = new AssemblyRowCache(this.options.assemblyMemoryBytes);
	}

	/** Buffers of retained state that must never leave this thread. */
	retainedBuffers(): ReadonlySet<ArrayBufferLike> {
		const s = this.#state;
		if (!s) return new Set();
		const out = new Set<ArrayBufferLike>([
			s.x.buffer,
			s.operator.area.buffer,
			s.operator.rowSum.buffer,
			s.operator.observed.buffer,
		]);
		const { operator } = s;
		const entries = isHeld(operator)
			? []
			: [operator.value, operator.col, operator.rowPtr, operator.valueRgb];
		for (const a of [...entries, operator.rowSumRgb, operator.observedRgb])
			if (a) out.add(a.buffer);
		for (const row of s.rows)
			for (const a of [
				row.target,
				row.distance,
				row.origin,
				row.direction,
				row.transmission,
				row.chord,
				row.chordSpectral,
				row.spectralChord,
				row.weight,
			])
				out.add(a.buffer);
		for (const portal of s.portal?.portals ?? [])
			for (const a of [...portal.measured, ...portal.probability, ...portal.cdf, portal.lookup])
				out.add(a.buffer);
		for (const baseline of s.paired?.baselines.values() ?? []) {
			out.add(baseline.directions.buffer);
			out.add(baseline.weight.buffer);
			out.add(baseline.sky.buffer);
			out.add(baseline.first.buffer);
			out.add(baseline.rest.buffer);
		}
		if (this.#ordinary) {
			out.add(this.#ordinary.x.buffer);
			out.add(this.#ordinary.withheld.buffer);
			out.add(this.#ordinary.rho.buffer);
			out.add(this.#ordinary.h0.buffer);
		}
		return out;
	}

	/**
	 * The retained solution as a read-only closure, or null when none is
	 * retained. The caller owns epoch and source matching (diffuse/host.ts).
	 */
	/**
	 * Stage 6a · the retained solve's patch set, read in place by the worker's
	 * G4 caustic producer (never transferred). The caller owns epoch and source
	 * matching (diffuse/host.ts), as for `closure()`.
	 */
	patchSet(): PatchSet | null {
		return this.#state?.set ?? null;
	}

	/**
	 * WS2 · the retained display rays of one level, read in place by the raster
	 * navigation term. Never transferred; the caller owns epoch matching.
	 */
	displayRetained(level: 'coarse' | 'fine'): DisplayRetained | null {
		return this.#state?.display.get(level) ?? null;
	}

	/** The solve on screen with the display of one level, for whoever carries it through an edit. */
	live(level: 'coarse' | 'fine'):
		| (Omit<LiveSolve, 'scene' | 'sites' | 'charts' | 'chartOwners' | 'display' | 'operator'> & {
				readonly operator: AnyOperator;
				readonly display: import('./display').DisplayState;
				readonly exchange: ResidentExchange | null;
		  })
		| null {
		const [state, published] = [this.#state, this.#published];
		const display = state?.display.get(level);
		if (!state || !published || !display) return null;
		const lamps = new Map(
			published.lights.map((light) => {
				const key = shadowKey(light);
				const there = state.lamps?.lamps.get(key);
				return [
					key,
					there
						? { light, seen: there.received.map(({ clear }) => clear) }
						: { light, rows: state.shadows.get(key)! },
				];
			}),
		);
		return {
			set: state.set,
			operator: state.operator,
			rows: state.rows,
			exchange: state.exchange,
			lamps,
			light: state.x,
			withheld: this.#withheld,
			passes: published.result.operator.q,
			options: this.options,
			display: display.state,
			level,
		};
	}

	closure(): DiffuseClosure | null {
		const state = this.#state;
		if (!state) return null;
		const { set } = state;
		// When a caustic RHS was injected alongside a retained ordinary closure,
		// G3 must read B_ordinary / π so caustic bounce is never double-counted.
		const useOrdinary =
			this.#ordinary !== null && this.#ordinary.operatorGeneration === state.operator.generation;
		const matte = useOrdinary ? this.#ordinary!.matte : state.matte;
		const withheld = useOrdinary ? this.#ordinary!.withheld : this.#withheld;
		return closureOf({
			patches: set.patches,
			occurrences: set.occurrences,
			exitance: matte,
			withheld,
		});
	}

	/** The pinned D3 proposal this engine would sample next, or null. */
	portalTable(): PortalTable | null {
		return this.#state?.portal ?? null;
	}

	/** The solve that was published last, or null when it cannot serve another update. */
	solve(): DiffuseSolve | null {
		const [state, published] = [this.#state, this.#published];
		if (!state || !published) return null;
		return {
			state,
			withheld: this.#withheld,
			ordinary: this.#ordinary,
			published,
			extras: this.#extras,
		};
	}

	/** Take up a solve that was published before, by an engine with these very options. */
	resume({ state, withheld, ordinary, published, extras }: DiffuseSolve): void {
		this.#state = state;
		this.#withheld = withheld;
		this.#ordinary = ordinary;
		this.#published = published;
		this.#extras = extras;
		this.#generation = Math.max(this.#generation, state.operator.generation);
	}

	/** Drop every retained dependency (next update is cold). */
	reset() {
		this.#withheld = null;
		this.#ordinary = null;
		this.#published = null;
		this.#state = null;
		this.#sampler = null;
		this.#samplerKey = '';
		this.#assemblyCache.clear();
	}

	async update(scene: OpticalScene, request: DiffuseRequest): Promise<DiffuseResult | 'cancelled'> {
		try {
			return (await this.#again(scene, request)) ?? (await this.#update(scene, request, false));
		} catch (error) {
			if (error instanceof Cancelled) return 'cancelled';
			throw error;
		}
	}
	/**
	 * Another display, or none, of the world and lights that were solved last: only its new
	 * points are gathered, and the solution stays the very same. When it is stopped, the rays it
	 * cast are kept for the next. Null when it takes a solve.
	 */
	async #again(scene: OpticalScene, request: DiffuseRequest): Promise<DiffuseResult | null> {
		const state = this.#state;
		const published = this.#published;
		if (!request.same || !state || !published) return null;
		if (request.caustic || request.receivers.length > 0) return null;
		const work = newWork();
		work.patches = state.set.patches.length;
		let start = now();
		const checkpoint = slicedCheckpoint(request, (paused) => {
			start += paused;
		});
		let soFar: (() => State['display'] | null) | null = null;
		const { display, product } = await displayPhase(
			{
				scene,
				set: state.set,
				previous: state,
				reused: new Set(state.set.occurrences.keys()),
				boxes: [],
				options: this.options,
				work,
				guide: null,
				checkpoint,
			},
			request.display,
			{ x: published.x, fog: request.sources.fog, first: published.first },
			request.sources.lights,
			request.help,
			true,
			(gathered) => {
				soFar = gathered;
			},
		).catch((error) => {
			if (error instanceof Cancelled && this.#state === state) {
				const display = soFar?.();
				if (display) this.#state = { ...state, display };
			}
			throw error;
		});
		work.milliseconds.display = now() - start;
		work.retainedUncertain = published.uncertain + (product?.stats.uncertain ?? 0);
		work.retainedLost = published.lost + (product?.stats.lost ?? 0);
		await checkpoint();
		const next: State = { ...state, display };
		const held = (s: State) => ({ ...s, receivers: [...s.receivers.values()] });
		work.memory = await checkedSteps(
			memoryLedgerSteps(held(next), 0, { extras: 0, state: held(state) }, product),
			checkpoint,
		);
		work.memory.retained += this.#extras;
		work.memory.peak += this.#extras;
		work.retainedBytes = work.memory.retained;
		await checkpoint();
		const labels = new Set(published.labels);
		if (work.retainedUncertain) labels.add('uncertain-rays');
		if (work.retainedLost) labels.add('unresolved-contact');
		const finite = (product?.stats.nonFinite ?? 0) === 0;
		if (!finite) return null;
		this.#state = next;
		const { result } = published;
		return {
			...result,
			reused: true,
			quality: quality(result.status, labels),
			labels: [...labels].sort(),
			patches: {
				keys: [],
				area: new Float64Array(),
				rho: new Float64Array(),
				h0: new Float64Array(),
				b: new Float64Array(),
				withheld: new Uint8Array(),
			},
			receivers: {
				direct: new Float64Array(),
				sky: new Float64Array(),
				bounceOne: new Float64Array(),
				remaining: new Float64Array(),
				uncertain: new Float32Array(),
			},
			work,
			display: product,
		};
	}

	async #update(
		scene: OpticalScene,
		request: DiffuseRequest,
		off: boolean,
	): Promise<DiffuseResult> {
		const o = off ? { ...this.options, assemblies: 'off' as const } : this.options;
		const prior = this.#state;
		const work = newWork();
		let mark = now();
		const checkpoint = slicedCheckpoint(request, (paused) => {
			mark += paused;
		});
		const lap = async (phase: Phase) => {
			const t = now();
			work.milliseconds[phase] += t - mark;
			mark = t;
			await checkpoint();
		};
		// A caustic store released mid-update must not leave its RHS baked into the
		// published ordinary D1 field. Retry the update as the ordinary control with
		// the caustic request recorded as withheld, so the ordinary field matches a
		// true no-caustic update and the readback fails closed with the release reason.
		const retryWithoutCaustic = (reason: string): Promise<DiffuseResult> => {
			const caustic = request.caustic;
			if (!caustic) throw new Error('Missing caustic request for withheld retry.');
			return this.#update(
				scene,
				{
					...request,
					caustic: { ...caustic, status: 'withheld', reason },
					retainOrdinaryClosure: false,
				},
				off,
			);
		};
		const optionsKey = JSON.stringify([
			o.patch,
			o.rays,
			o.maxRays,
			o.shadowRays,
			o.seed,
			o.offset,
			o.projection,
			o.portals,
			o.portalResolution,
			o.portalShare,
			o.skyShare,
			o.portalExchange,
			o.portalGather,
			o.paired,
			o.pairedBudgetBytes,
			o.assemblies,
			o.assemblyMinInstances,
			o.assemblyCageMargin,
			o.assemblyMemoryBytes,
		]);
		// WS1b conservative dielectric invalidation: any solid medium, IOR,
		// absorption, roughness or admission edit changes this key and drops all
		// retained chord-weighted rows (and shadow/direct/display rows). A glass-free
		// scene has the constant empty key, so glass-free retention is unchanged.
		const dielectricKey = dielectricSceneSignature(scene);
		let previous = prior && prior.optionsKey === optionsKey ? prior : null;
		if (previous && previous.dielectricKey !== dielectricKey) previous = null;
		const fog = request.sources.fog;
		const radiance = skyRadiance(request.sources.sky, fog);
		if (request.sources.sky && o.skyShare > 0 && this.#samplerKey !== request.sources.key) {
			this.#samplerKey = request.sources.key;
			this.#sampler = createSkySampler((d) => radiance(d));
		}
		const portalStats = newPortalStats();
		const portalEpoch = previous?.portalEpoch ?? 0;
		const { guide, exchangeGuide, gatherGuide } = preparePortalGuides({
			scene,
			options: o,
			previousPortal: previous?.portal ?? null,
			sampler: this.#sampler,
			sourceKey: request.sources.key,
			stats: portalStats,
			epoch: portalEpoch,
		});

		// D4: plan eligible repeated assemblies before patch discretization so
		// promoted occurrences use a shared local-frame grid. The plan is only a
		// geometry/eligibility predicate; response and material factors are built
		// after patch and operator work and cached separately.
		const assemblyPlan = planAssemblies(scene, {
			mode: o.assemblies,
			minInstances: o.assemblyMinInstances,
			cageMargin: o.assemblyCageMargin,
			hasInternalSource: (box) => hasInternalSource(box, request.sources),
		});
		// Patches.
		const { set, rebuilt, contact } = await runWith(
			patchSetSteps(
				scene,
				o.patch,
				previous?.set ?? null,
				request.changes,
				assemblyPlan.localFrames,
			),
			checkpoint,
		);
		const boundAssemblyPlan =
			o.assemblies === 'off' ? assemblyPlan : bindAssemblyPlan(assemblyPlan, set, scene);
		work.patches = set.patches.length;
		work.patchesRebuilt = rebuilt;
		work.contact = contact;
		const changed = changedBoxes(request.changes, previous?.set ?? null, set).boxes;
		// Outside the Float32/envelope retention domain nothing is retained.
		const domain = retentionDomain(set.patches, changed);
		if (!domain) {
			previous = null;
			work.retention = 'outside-domain';
		}
		const reused = new Set<string>();
		for (const [path, { local }] of set.occurrences)
			if (previous?.set.occurrences.get(path)?.local === local) reused.add(path);
		const pad = domain?.pad ?? 0;
		const boxes = changed.map(({ min, max }) => ({
			min: vec3((k) => min[k]! - pad),
			max: vec3((k) => max[k]! + pad),
		}));
		await lap('patches');

		// WS8 chord reduction: ordinary D1 stays RGB; only the signed spectral
		// caustic-coupled D1 solve evaluates dual-lane spectral chord weights.
		const chordMode: ChordMode = request.caustic?.signedSpectral === true ? 'spectral' : 'rgb';
		// Exchange records: carry, invalidate, recast, birth, then deterministic
		// refinement replayed on retained prefixes.
		let sharedExchange: SharedExchange | null = null;
		let assemblyFallback: string | null = null;
		const assemblyActive = boundAssemblyPlan.groups.some((group) => group.eligible.length > 0);
		if (assemblyActive) {
			const prepared = prepareSharedExchange({
				scene,
				set,
				plan: boundAssemblyPlan,
				options: o,
				cache: this.#assemblyCache,
				guideActive: exchangeGuide !== null,
			});
			if (prepared.ok) {
				sharedExchange = prepared.exchange;
				work.assembly = prepared.exchange.work;
			} else {
				assemblyFallback = prepared.reason;
				work.assembly = prepared.stats;
				work.assembly.fallbackReason = prepared.reason;
			}
		}
		let rows: import('./exchange').RayRow[];
		let exchangeChanged: boolean;
		let exchange: ResidentExchange | null = null;
		const resident = request.resident ?? request.help?.display ?? null;
		try {
			// What a histogram measures takes single rays.
			const device = o.portals !== 'histogram' && !sharedExchange ? resident : null;
			const there =
				device &&
				(await residentExchangePhase({
					scene,
					set,
					previous: previous?.exchange ? { exchange: previous.exchange, set: previous.set } : null,
					reused,
					boxes,
					options: o,
					work,
					device,
					guide: exchangeGuide,
					fog,
					checkpoint,
				}));
			exchange = there?.exchange ?? null;
			const phase = there
				? { rows: [], exchangeChanged: there.exchangeChanged }
				: await exchangePhase({
						scene,
						set,
						// Rays that are on the device are no use to rows that the host casts.
						previous: previous?.exchange ? null : previous,
						reused,
						boxes,
						options: o,
						work,
						guide: exchangeGuide,
						checkpoint,
						shared: sharedExchange,
						help: request.help ?? null,
					});
			rows = phase.rows;
			exchangeChanged = phase.exchangeChanged;
		} finally {
			sharedExchange?.release();
		}
		await lap('exchange');
		await lap('refine');

		const chordsWeighed = exchange ? dimmedSums(exchange) : hasWeighedChords(rows);
		const reweighed = chordMode === 'spectral' && chordsWeighed;
		/** The exchange as this solve weighs it. */
		let weighed = exchange;
		if (reweighed)
			if (exchange) weighed = await spectralExchange(scene, exchange, work.exchange, checkpoint);
			else await runWith(completeSpectralChords(scene, rows, work.exchange), checkpoint);

		const mediumKey = JSON.stringify(fog ?? []);
		const assembled = async (generation: number) => {
			if (!weighed || o.projection !== 'balance') return null;
			const links = await residentLinks(set, weighed, fog, checkpoint, reweighed);
			return links && operatorOfLinks(set, weighed, generation, links);
		};
		const ownOperator = () =>
			runWith(
				operatorSteps(set, weighed ?? rows, ++this.#generation, o.projection, fog, chordMode),
				checkpoint,
			);
		let operator: AnyOperator =
			!exchangeChanged &&
			previous &&
			(!isHeld(previous.operator) || previous.operator.links.there()) &&
			previous.mediumKey === mediumKey &&
			(previous.operatorChordMode === undefined
				? !chordsWeighed
				: previous.operatorChordMode === chordMode)
				? previous.operator
				: ((await assembled(++this.#generation)) ?? (await ownOperator()));
		/** Its entries, for who needs them on the host. */
		let entries: Operator | null = isHeld(operator) ? null : operator;
		const onHost = async () =>
			(entries ??= (await operatorRows(operator)) ?? (await ownOperator()));
		work.operatorRebuilt = operator !== previous?.operator;
		// D2: the hierarchy is a function of the frozen operator's measured links.
		// When the operator is held on the device and the sweep solver can run there, defer reading
		// links back and building the host hierarchy until a host fallback is actually needed.
		let accelerator = null as Accelerator | null;
		let hierarchy = null as Hierarchy | null;
		let hierarchyKey = '';
		const mgArm = o.multigrid === 'off' ? null : o.multigrid;
		const wantHierarchy = mgArm !== null && set.patches.length > o.mgTarget && !operator.rowSumRgb;
		const ensureAccelerator = async (): Promise<Accelerator | null> => {
			if (!wantHierarchy || mgArm === null) return null;
			if (accelerator) return accelerator;
			const hostOp = await onHost();
			const graph = buildFineGraph(set, hostOp, scene);
			hierarchyKey = `${mgArm}|${o.mgTarget}|${hostOp.generation}|${hostOp.n}`;
			const retained = previous?.hierarchyKey === hierarchyKey ? previous.hierarchy : null;
			hierarchy = retained ?? buildHierarchy(graph, mgArm, o.mgTarget);
			let compression: { tree: PatchTree; plan: CompressionPlan } | null = null;
			if (o.mgBudget > 0) {
				const tree = buildPatchTree(graph);
				compression = { tree, plan: buildPlan(tree, hostOp, o.mgBudget, hostOp.bytes) };
			}
			accelerator = { graph, hierarchy, cache: this.#factors, compression, cacheKey: hierarchyKey };
			work.hierarchy = {
				built: retained === null,
				arm: hierarchy.arm,
				coarse: hierarchy.counts.coarse,
				bounded: hierarchy.usable,
				levels: hierarchy.counts.levels,
				dipoles: hierarchy.dipoles,
				bytes: hierarchy.bytes,
			};
			return accelerator;
		};
		if (wantHierarchy && (!isHeld(operator) || o.solver !== 'sweep')) await ensureAccelerator();
		await lap('hierarchy');
		await lap('operator');

		const pass: Pass = {
			scene,
			set,
			previous,
			reused,
			boxes,
			options: o,
			work,
			guide,
			checkpoint,
		};

		// H0: sky from exchange escapes, direct from shadow rows.
		const n = set.patches.length;
		const causticResolution = request.caustic
			? resolveCausticRequest(
					request.caustic,
					set.patches.map((patch) => patch.key),
				)
			: null;
		const h0 = new Float64Array(3 * n);
		if (exchange) {
			const key = `${request.sources.key}|${mediumKey}`;
			const field = request.sources.sky?.field ?? null;
			await residentSky(exchange, scene, set, o, field, fog, radiance, key, h0, checkpoint);
		} else
			rows.forEach((row, i) => {
				skyIrradiance(row, radiance, h0, i * 3);
			});
		const lamps =
			resident && request.sources.lights.length
				? await residentShadowPhase({
						scene,
						set,
						previous: previous?.lamps ? { shadows: previous.lamps, set: previous.set } : null,
						reused,
						boxes,
						options: o,
						work,
						device: resident,
						lights: request.sources.lights,
						sources: request.sources,
						h0,
						checkpoint,
					})
				: null;
		const shadows = lamps
			? new Map<string, ShadowRow[]>()
			: await shadowPhase(
					// Samples on the device are no use to rows that the host casts.
					previous?.lamps ? { ...pass, previous: null } : pass,
					request.sources.lights,
					h0,
					request.sources,
					request.help,
				);
		await lap('shadows');

		// Reflectance and warm start.
		const labels = new Set<string>();
		const { rho, send, x0 } = prepareReflectance(scene, set, request, previous, labels);
		// The cycle appends the final refined basis and the albedo to this key, so a
		// residual dipole split or a repaint can never reuse another system's factors.
		if (accelerator) accelerator.cacheKey = hierarchyKey;
		const injectCaustic = Boolean(causticResolution && causticResolution.inject);
		const wantOrdinaryClosure = request.retainOrdinaryClosure === true && injectCaustic;
		let ordinaryCacheNext: OrdinaryCache | null = null;
		/** Where its entries are if it can be, and else on the host in 64 bits. */
		const solved = async (from: Float64Array | null, caustic: Float64Array | null) => {
			if (isHeld(operator) && !accelerator && o.solver === 'sweep') {
				const b = h0.map((v, k) => rho[k]! * v + (caustic?.[k] ?? 0));
				// Whatever came in between may have needed their room. The same rays give the same links.
				for (let tries = 0; tries < 2 && isHeld(operator); tries++) {
					if (!operator.links.there())
						operator = (await assembled(operator.generation)) ?? operator;
					const held = await solveHeld(operator, send, b, from, o.tolerance, checkpoint);
					if (held.solution) return held.solution;
					from = held.near ?? from;
					if (operator.links.there()) break;
				}
			}
			const there = async (from: Float64Array | null) => {
				const own = await onHost();
				const faster = (await ensureAccelerator()) ?? undefined;
				return request.pause
					? solveCooperative(own, send, h0, from, o, checkpoint, faster, caustic, rho)
					: solve(own, send, h0, from, o, faster, caustic, rho);
			};
			const found = await there(from);
			if (!entries?.off || found.status === 'converged') return found;
			// How far the entries of the device may be off leaves too little room for a proof.
			entries = await ownOperator();
			accelerator = null;
			return there(allFinite(found.x) ? found.x : from);
		};
		let ordinaryReused = false;
		if (wantOrdinaryClosure) {
			const cached = this.#ordinary;
			const canReuse =
				cached !== null &&
				!work.operatorRebuilt &&
				cached.operatorGeneration === operator.generation &&
				cached.optionsKey === optionsKey &&
				cached.mediumKey === mediumKey &&
				cached.rho.length === rho.length &&
				cached.h0.length === h0.length &&
				sameFloat64(cached.rho, rho) &&
				sameFloat64(cached.send, send) &&
				sameFloat64(cached.h0, h0);
			if (canReuse && cached) {
				ordinaryCacheNext = cached;
				ordinaryReused = true;
			} else {
				const ordSolution = await solved(x0, null);
				const ordRho = Float64Array.from(rho);
				const ordH0 = Float64Array.from(h0);
				const ordSend = Float64Array.from(send);
				const matte = matteOf(
					ordSolution.x,
					h0.map((v, k) => rho[k]! * v),
					rho,
					send,
				);
				ordinaryCacheNext = {
					operatorGeneration: operator.generation,
					optionsKey,
					mediumKey,
					rho: ordRho,
					send: ordSend,
					h0: ordH0,
					x: ordSolution.x,
					matte,
					withheld: ordSolution.withheld,
					status: ordSolution.status,
					residual: ordSolution.residual,
					bound: ordSolution.bound,
					q: ordSolution.q,
					sweeps: ordSolution.sweeps,
					bytes:
						ordSolution.x.byteLength +
						ordSolution.withheld.byteLength +
						ordRho.byteLength +
						ordSend.byteLength +
						matte.byteLength +
						ordH0.byteLength,
				};
			}
		}
		const causticRhsVec =
			causticResolution && causticResolution.inject ? causticResolution.rhs : null;
		const solution: Solution = await solved(
			ordinaryCacheNext ? ordinaryCacheNext.x : x0,
			causticRhsVec,
		);
		if (sharedExchange && !sharedExchange.setCertificate(solution)) {
			// Safe withholding: discard this attempt's shared rows/cache and deliver a
			// conventional D1 update. The rejected attempt keeps its diagnostic stats
			// on the returned work so the fallback is visible and reproducible.
			const rejected = sharedExchange.work;
			this.#assemblyCache.clear();
			const fallback = await this.#update(scene, request, true);
			fallback.work.assembly = rejected;
			const labels = new Set([...fallback.labels, 'assembly-fallback']);
			fallback.labels = [...labels].sort();
			fallback.quality = quality(fallback.status, labels);
			return fallback;
		}
		if (assemblyFallback !== null) labels.add('assembly-fallback');
		work.multigrid = solution.multigrid;
		// The retained hierarchy is never mutated; the solve refines a clone. Report
		// the split count the cycle actually used, not the retained partition's zero.
		if (work.hierarchy && solution.multigrid) work.hierarchy.dipoles = solution.multigrid.dipoles;
		if (solution.status === 'unsupported-lossless') labels.add('unsupported-lossless');
		if (!solution.settledLocally) labels.add('dim-light-unsettled');
		await lap('solve');
		const solveLiveFailure = causticResolution?.inject ? causticLiveFailure(request.caustic) : null;
		if (solveLiveFailure) return retryWithoutCaustic(solveLiveFailure);

		const { lights } = request.sources;
		const gatherCount = request.gatherRays ?? 256;
		const gatherStart = now();
		const { receiverStates, gathered } = await gatherPhase(
			pass,
			request.receivers,
			lights,
			gatherCount,
		);
		const gatherMilliseconds = now() - gatherStart;
		const m = request.receivers.length;
		if (chordMode === 'spectral')
			await runWith(
				completeSpectralChords(
					scene,
					gathered.map((g) => g.row),
					work.gather,
				),
				checkpoint,
			);
		const W = compressGather(
			gathered.map((g) => g.row),
			fog,
			chordMode,
		);
		const gatherLiveFailure = causticResolution?.inject
			? causticLiveFailure(request.caustic)
			: null;
		if (gatherLiveFailure) return retryWithoutCaustic(gatherLiveFailure);
		const causticFinal = finalizeCaustic(causticResolution, W, solution.status);
		const causticRhs = causticFinal?.injected ? causticFinal.rhs : null;
		const causticBytes = causticFinal?.bytes ?? 0;
		const first = new Float64Array(3 * n);
		const rest = new Float64Array(3 * n);
		for (let k = 0; k < 3 * n; k++) {
			first[k] = rho[k]! * h0[k]! + (causticRhs ? causticRhs[k]! : 0);
			rest[k] = solution.x[k]! - first[k]!;
		}
		const receivers: Components = {
			direct: new Float64Array(3 * m),
			sky: new Float64Array(3 * m),
			bounceOne: applyGather(W, first),
			remaining: applyGather(W, rest),
			uncertain: W.uncertain,
		};
		gathered.forEach((g, r) => {
			skyIrradiance(g.row, radiance, receivers.sky, r * 3);
			for (const light of lights)
				addDirect(
					g.shadows.get(shadowKey(light))!,
					light,
					receivers.direct,
					r * 3,
					request.sources,
				);
		});
		let ordinaryBaseline: DiffuseOrdinaryBaseline | undefined;
		if (ordinaryCacheNext && causticFinal?.injected) {
			const ordLabels = new Set(labels);
			if (ordinaryCacheNext.status === 'unsupported-lossless')
				ordLabels.add('unsupported-lossless');
			let ordReceivers: Components | undefined;
			if (m > 0) {
				const ordFirst = new Float64Array(3 * n);
				const ordRest = new Float64Array(3 * n);
				for (let k = 0; k < 3 * n; k++) {
					ordFirst[k] = rho[k]! * h0[k]!;
					ordRest[k] = ordinaryCacheNext.x[k]! - ordFirst[k]!;
				}
				ordReceivers = {
					direct: Float64Array.from(receivers.direct),
					sky: Float64Array.from(receivers.sky),
					bounceOne: applyGather(W, ordFirst),
					remaining: applyGather(W, ordRest),
					uncertain: Float32Array.from(W.uncertain),
				};
			}
			ordinaryBaseline = {
				b: Float64Array.from(ordinaryCacheNext.x),
				withheld: Uint8Array.from(ordinaryCacheNext.withheld),
				status: ordinaryCacheNext.status,
				quality: quality(ordinaryCacheNext.status, ordLabels),
				residual: ordinaryCacheNext.residual,
				bound: ordinaryCacheNext.bound,
				q: ordinaryCacheNext.q,
				sweeps: ordinaryCacheNext.sweeps,
				reused: ordinaryReused,
				...(ordReceivers ? { receivers: ordReceivers } : {}),
			};
		}

		// D3: the table this batch measured guides the next one. It is built from
		// verified first crossings only, after the solve that gives every hit its
		// retained exitance; this batch itself sampled the pinned table.
		const measuredPortal = measurePortalTable({
			guide,
			options: o,
			apertures: scene.apertures,
			rows,
			gathered,
			set,
			x: solution.x,
			radiance,
			fog,
			stats: portalStats,
		});
		const portal = measuredPortal?.portal ?? null;
		if (measuredPortal) work.portal = measuredPortal.stats;
		else if (guide) work.portal = { ...portalStats };
		await lap('gather');

		const { display, product } = await displayPhase(
			pass,
			request.display,
			{ x: solution.x, fog, first },
			lights,
			request.help,
		);
		await lap('display');

		// Stage one fresh research baseline snapshot from this update's receiver
		// rows. The preceding snapshot is untouched until the final state commit;
		// the checkpoint below qualifies cancellation after preparation.
		let stagedPaired: import('./paired').PairedStore | null = null;
		if (o.paired === 'research') {
			const baselineStart = now();
			stagedPaired = stageBaselines(
				receiverStates.values(),
				first,
				rest,
				radiance,
				fog,
				operator.generation,
				mediumKey,
				gatherGuide?.key ?? '',
				gatherMilliseconds,
				o.pairedBudgetBytes,
			);
			work.paired.mode = o.paired;
			work.paired.baselines = stagedPaired.baselines.size;
			work.paired.baselineRays = [...stagedPaired.baselines.values()].reduce(
				(sum, baseline) => sum + baseline.count,
				0,
			);
			work.paired.baselineBytes = stagedPaired.bytes;
			work.paired.evicted = stagedPaired.evicted;
			work.paired.milliseconds = now() - baselineStart;
		}
		await checkpoint();
		work.retainedBytes = retainedTotal(operator, W.bytes, rows, shadows, gathered, product);
		for (const { chunks } of exchange?.rows ?? [])
			for (const { sums } of chunks) work.retainedBytes += sumsBytes(sums);
		const retained = retainedDiagnostics(rows, shadows, gathered);
		for (const { received } of lamps?.lamps.values() ?? [])
			for (const { sums } of received) work.retainedBytes += RECEIVED_BYTES + sumsBytes(sums);
		retained.uncertain += (exchange?.uncertain ?? 0) + (lamps?.uncertain ?? 0);
		retained.lost += exchange?.lost ?? 0;
		work.retainedUncertain = retained.uncertain + (product?.stats.uncertain ?? 0);
		work.retainedLost = retained.lost + (product?.stats.lost ?? 0);
		await checkpoint();
		const next: State = {
			mediumKey,
			dielectricKey,
			optionsKey,
			set,
			rows,
			exchange,
			lamps,
			shadows,
			receivers: receiverStates,
			operator,
			...(chordsWeighed ? { operatorChordMode: chordMode } : {}),
			x: solution.x,
			matte: matteOf(solution.x, first, rho, send),
			display,
			hierarchy,
			hierarchyKey,
			portal,
			portalEpoch: committedPortalEpoch(previous?.portal ?? null, portalEpoch, portal),
			paired: stagedPaired,
		};
		const multigridBytes = (hierarchy?.bytes ?? 0) + this.#factors.bytes;
		const d3Bytes = (portal?.bytes ?? 0) + (stagedPaired?.bytes ?? 0);
		const held = (s: State) => ({ ...s, receivers: [...s.receivers.values()] });
		const before = prior && { extras: this.#extras, state: held(prior) };
		work.memory = await checkedSteps(
			memoryLedgerSteps(held(next), W.bytes, before, product, multigridBytes, causticBytes),
			checkpoint,
		);
		await checkpoint();
		const publishLiveFailure = causticResolution?.inject
			? causticLiveFailure(request.caustic)
			: null;
		if (publishLiveFailure) return retryWithoutCaustic(publishLiveFailure);
		if (causticFinal?.injected && causticFinal.readback.status === 'provisional')
			labels.add('caustic-provisional-diagnostic');

		const solveLabels = [...labels];
		if (work.retainedUncertain) labels.add('uncertain-rays');
		if (work.retainedLost) labels.add('unresolved-contact');
		// Publication safety: a non-finite value anywhere downstream of the solve
		// invalidates the result (the solve itself checks its operator and solution).
		let status = solution.status;
		const causticFinite =
			!causticFinal ||
			!causticFinal.injected ||
			((causticFinal.rhs ? allFinite(causticFinal.rhs) : true) &&
				(causticFinal.receiverFirstResponse
					? allFinite(causticFinal.receiverFirstResponse)
					: true) &&
				(causticFinal.readback.incident ? allFinite(causticFinal.readback.incident) : true));
		const finite =
			allFinite(h0) &&
			// The proof of a solve on the device holds for no entry that is not finite.
			allFinite(entries ? (entries.valueRgb ?? entries.value) : operator.rowSum) &&
			causticFinite &&
			Object.values(receivers).every((v) => typeof v === 'number' || allFinite(v)) &&
			(product?.stats.nonFinite ?? 0) === 0;
		if (!finite) {
			status = 'invalid';
			labels.add('non-finite');
		}

		this.#state = next;
		const cacheStats = this.#assemblyCache.stats();
		const assemblyBytes = cacheStats.retainedBytes;
		const assemblyPeakExtra = Math.max(0, cacheStats.peakBytes - assemblyBytes);
		const ordinaryBytes = ordinaryCacheNext ? ordinaryCacheNext.bytes : 0;
		work.memory.assembly = assemblyBytes;
		work.memory.retained += d3Bytes + assemblyBytes + ordinaryBytes;
		work.memory.peak += d3Bytes + assemblyBytes + assemblyPeakExtra + ordinaryBytes;
		work.retainedBytes += multigridBytes + d3Bytes + assemblyBytes + ordinaryBytes;
		this.#extras = W.bytes + multigridBytes + d3Bytes + assemblyBytes + ordinaryBytes;
		// An invalid or unbounded solution, operator or record set never seeds a later
		// warm solve: the engine forgets everything and the next update starts cold.
		if (quality(status, labels) === 'invalid') {
			this.#state = null;
			this.#ordinary = null;
			this.#published = null;
			this.#extras = 0;
			work.retention = 'discarded-invalid';
		} else {
			this.#ordinary = ordinaryCacheNext;
		}
		const { x, withheld, ...stats } = solution;
		this.#withheld = this.#state ? Uint8Array.from(withheld) : null;
		const result: Published['result'] = {
			status,
			quality: quality(status, labels),
			generation: operator.generation,
			solve: stats,
			operator: {
				nonzeros: isHeld(operator) ? operator.nonzeros : operator.col.length,
				projectionMass: operator.projectionMass,
				rawMass: operator.rawMass,
				bytes: operator.bytes,
				q: solution.q,
			},
			labels: [...labels].sort(),
		};
		if (request.caustic) {
			// Caustic light joins a solve of its own; the ordinary one it reads still stands.
			if (!request.same) this.#published = null;
		} else if (this.#state)
			this.#published = {
				x,
				first,
				result,
				labels: solveLabels,
				uncertain: retained.uncertain,
				lost: retained.lost,
				lights: request.sources.lights,
			};
		return {
			...result,
			// Never alias retained state (operator.area, state.x): a host may transfer
			// every array of a result to another thread.
			patches: {
				keys: set.patches.map((p) => p.key),
				area: Float64Array.from(operator.area),
				rho,
				...(send.some((v, k) => v !== rho[k]) ? { send } : {}),
				h0,
				b: Float64Array.from(x),
				withheld,
			},
			receivers,
			work,
			display: product,
			...(causticFinal ? { caustic: causticFinal.readback } : {}),
			...(ordinaryBaseline ? { ordinary: ordinaryBaseline } : {}),
		};
	}
}
