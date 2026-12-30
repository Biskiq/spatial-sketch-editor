/** Public request/result contracts of the retained D1 diffuse engine. */
import type { ClosurePart, ClosureState } from './closure';
import type { GuideTargets } from '../transport/broad-guide';
import type { Vec3 } from '../atmosphere/types';
import type { OccurrenceBoundsChange, OpticalHit } from '../optics/types';
import type { Components, DiffuseSources, Receiver, ReflectanceTable } from './types';
import type { DisplayProduct, DisplayRequest } from './display';
import type { DiffuseWork } from './passes';
import type { PointHelp } from './point-blocks';
import type { Solution } from './solve';

export type DiffuseCausticStatus = 'qualified' | 'withheld' | 'off' | 'provisional';

export type DiffuseCausticIdentity = {
	readonly snapshotKey: string;
	readonly partitionGeneration: string;
	readonly coverageRevision: string;
	readonly contactRevision: string;
	readonly basisKey: string;
};

export type DiffuseCausticRequest = {
	readonly status: DiffuseCausticStatus;
	readonly identity: DiffuseCausticIdentity;
	readonly expected: DiffuseCausticIdentity;
	readonly patchKeys: readonly string[];
	/** Already-reflected Q-only first response, 3 per patch in patch-key order. */
	readonly rhs: Float64Array;
	/** Unreflected Q-only incident irradiance, 3 per patch, for readback. */
	readonly incident?: Float64Array;
	readonly provenance?: Readonly<Record<string, unknown>>;
	readonly reason?: string | null;
	/** Explicit diagnostic opt-in: provisional fields inject but are never qualified. */
	readonly allowProvisional?: boolean;
	readonly isLive?: () => { readonly live: boolean; readonly reason?: string };
	/** Caller-owned resident bytes already charged to OpticalCapacity (not a D1 ledger charge). */
	readonly bytes?: number;
	/** WS8: signed linear spectral lanes; D1 transport is linear in signed RHS/incident. */
	readonly signedSpectral?: boolean;
};

export type DiffuseCausticReadback = {
	readonly status: DiffuseCausticStatus;
	readonly reason: string | null;
	readonly identity: DiffuseCausticIdentity;
	readonly expected: DiffuseCausticIdentity;
	readonly provenance: Readonly<Record<string, unknown>>;
	readonly patchKeys: readonly string[];
	readonly incident: Float64Array | null;
	readonly firstResponse: Float64Array | null;
	readonly receiverFirstResponse: Float64Array | null;
	readonly bytes: number;
	readonly diagnosticOptIn: boolean;
};

export type DiffuseOrdinaryBaseline = {
	readonly b: Float64Array;
	readonly withheld: Uint8Array;
	readonly status: Solution['status'];
	readonly quality: DiffuseQuality;
	readonly residual: number;
	readonly bound: number;
	readonly q: number;
	readonly sweeps: number;
	readonly reused: boolean;
	readonly receivers?: Components;
};

export type DiffuseRequest = {
	reflectance: ReflectanceTable;
	sources: DiffuseSources;
	receivers: readonly Receiver[];
	/** Every occurrence bounds change accepted since the last committed update. */
	changes: readonly OccurrenceBoundsChange[];
	gatherRays?: number;
	/** LF display receivers to fill with this solution (coarse, then fine in a later update). */
	display?: DisplayRequest;
	/**
	 * The caller knows that scene, reflectance, sources and options are those of the last
	 * update, so only what is asked for can differ.
	 */
	same?: boolean;
	/** Who may cast some of the display rays. */
	help?: PointHelp;
	/** Keeps rays between patches and to lamps where they are cast, also when nobody else helps. */
	resident?: import('./resident-rays').ResidentDisplay | null;
	/** Polled at every checkpoint; true abandons the update without committing. */
	shouldStop?: () => boolean;
	/** Awaited at checkpoints once a time slice has elapsed (a worker yields its task here). */
	pause?: () => Promise<void>;
	/** Milliseconds of work between pauses (default 4). */
	slice?: number;
	/** Stage 3a qualified Q-only caustic RHS; absent keeps the ordinary D1 control. */
	caustic?: DiffuseCausticRequest;
	/**
	 * Optional GPU-resident coupled D1 solver callback returning a globally certified
	 * solution (including packed-vs-FP64 perturbation bound), or `null` to fall back to CPU FP64.
	 */
	gpuCoupledSolve?: (input: {
		readonly operator: import('./operator').Operator;
		readonly send: Float64Array;
		readonly rho: Float64Array;
		readonly h0: Float64Array;
		readonly seed: Float64Array | null;
		readonly causticRhs: Float64Array;
		readonly tolerance: number;
		readonly maxSweeps: number;
	}) => Promise<import('./solve').Solution | null>;
	/**
	 * Retain an ordinary-only D1 solution alongside a caustic-injected solve so
	 * `closure()` always returns `B_ordinary / π` (never `B_combined / π`).
	 */
	retainOrdinaryClosure?: boolean;
};

/**
 * `qualified`: converged with no unsupported, missing or uncertain participant;
 * `provisional`: a finite result that is converged with a label a consumer must
 * surface, or a bounded (finite certificate) unconverged approximation;
 * `unsupported`: a lossless component withheld its solution; `invalid`: unbounded
 * or numerically invalid (any non-finite coefficient, solution, receiver or packed
 * display value). An invalid result is never displayed.
 */
export type DiffuseQuality = 'qualified' | 'provisional' | 'unsupported' | 'invalid';

export const quality = (status: Solution['status'], labels: ReadonlySet<string>): DiffuseQuality =>
	status === 'invalid' || status === 'unbounded'
		? 'invalid'
		: status === 'unsupported-lossless'
			? 'unsupported'
			: status === 'converged' && labels.size === 0
				? 'qualified'
				: 'provisional';

export type DiffuseResult = {
	/** No solve was needed: the solution is that of the update before. */
	reused?: true;
	status: Solution['status'];
	quality: DiffuseQuality;
	generation: number;
	patches: {
		keys: string[];
		area: Float64Array;
		rho: Float64Array;
		/** What patches pass on of bounced light, where that is not `rho`. */
		send?: Float64Array;
		h0: Float64Array;
		b: Float64Array;
		withheld: Uint8Array;
	};
	receivers: Components;
	solve: Omit<Solution, 'x' | 'withheld'>;
	operator: {
		nonzeros: number;
		projectionMass: number;
		rawMass: number;
		bytes: number;
		q: number;
	};
	labels: string[];
	work: DiffuseWork;
	/** LF-packed display bank for `request.display`; fresh arrays. */
	display: DisplayProduct | null;
	/** Stage 3a caustic attribution; present only when requested. */
	caustic?: DiffuseCausticReadback;
	/**
	 * Ordinary-only baseline from the same frozen operator when
	 * `retainOrdinaryClosure` is set alongside an injected caustic RHS.
	 */
	ordinary?: DiffuseOrdinaryBaseline;
};

/**
 * G3's read of the retained solve: the outgoing diffuse radiance B/π of the
 * patch a V1 hit lands on. `null` from `radiance` means the hit has no
 * retained patch (non-receiving, removed or withheld), and the caller must
 * not read a value for it.
 */
export type DiffuseClosure = {
	radiance(hit: OpticalHit): Vec3 | null;
	readonly patches: number;
	/** Its patches as places a bounce can aim at. */
	targets?(): GuideTargets;
	/** The same object for as long as the same solution is held. */
	solution?: object;
	/** What another worker needs to read it as well (`joinClosure`). */
	parts?(): Iterable<ClosurePart>;
	/** What it reads, for a copy in another form. */
	state?(): ClosureState;
};

export type SharedCertificate = {
	kind: 'd1-physical';
	residual: number;
	bound: number;
	contraction: number;
	status: string;
};

export type SharedAssemblyWork = {
	arm: 'shared';
	accepted: boolean;
	fallbackReason: string | null;
	groups: number;
	instances: number;
	promoted: number;
	members: number;
	localPatchesUnique: number;
	prototypeRays: number;
	externalQueries: number;
	skippedInternal: number;
	reusedFraction: number;
	tableHits: number;
	tableMisses: number;
	cacheBytes: number;
	cacheLiveBytes: number;
	cacheEvictedLiveBytes: number;
	cachePeakBytes: number;
	cacheBudgetBytes: number;
	cacheReservedBytes: number;
	cacheEvictions: number;
	workingBytes: number;
	certificate: SharedCertificate | null;
	/** Rejected non-finite/invalid D1 attempt when certificate fallback ran. */
	rejectedCertificate: SharedCertificate | null;
};

export function emptySharedWork(): SharedAssemblyWork {
	return {
		arm: 'shared',
		accepted: false,
		fallbackReason: null,
		groups: 0,
		instances: 0,
		promoted: 0,
		members: 0,
		localPatchesUnique: 0,
		prototypeRays: 0,
		externalQueries: 0,
		skippedInternal: 0,
		reusedFraction: 0,
		tableHits: 0,
		tableMisses: 0,
		cacheBytes: 0,
		cacheLiveBytes: 0,
		cacheEvictedLiveBytes: 0,
		cachePeakBytes: 0,
		cacheBudgetBytes: 0,
		cacheReservedBytes: 0,
		cacheEvictions: 0,
		workingBytes: 0,
		certificate: null,
		rejectedCertificate: null,
	};
}
