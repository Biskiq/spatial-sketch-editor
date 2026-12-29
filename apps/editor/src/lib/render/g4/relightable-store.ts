/**
 * G4 Stage 6b WS4b · relightable retention and source recombination.
 *
 * Retains the smallest representation needed to recombine gain-only edits
 * without retracing optical transport:
 * - per-source unprojected linear `valuesBase` entries for the top-K sources,
 *   referenced by identity from the captured field (never copied);
 * - one residual sum-values bucket per cell for the remaining sources (a
 *   folded contribution; a gain edit to a residual source replays transport);
 * - per-source domain-integral moment summaries (flux vector + covariance
 *   full matrix) sufficient to recompute the accepted variability report
 *   exactly under gain scaling.
 *
 * Entry admission, eviction, pinning and release all run through the shared
 * WS5 `OpticalCapacity` (residency class `reproducible-cache`, owner
 * `g4-relightable-retention`). There is no second pool or scheduler.
 *
 * Invalidation boundary: the transport key holds everything that changes
 * optical transport (what is in the World, receiver geometry, route, shading, fog budget
 * sampling, cloud weather, per-source kind/identity/geometry/shadow/profile
 * and stored gain) and excludes only source radiometry. Radiometry is
 * classified after lookup: zero → hidden gain 0; proportional → scalar gain;
 * non-proportional chromaticity → replay; any residual-source gain edit →
 * replay.
 */
import { lateOf, withLate, type LateLight } from './packed-views';
import { lateSolveFrom, onceMade, regainedSolveOf, type LateSolve } from './resident-solve';
import type { FieldDaylight } from './received-daylight';
import {
	packedCells,
	lateField,
	packedFieldOf,
	packedRadii,
	type PackedField,
	type PackedSource,
} from './packed-field';
import type { ProductionUStoreOutcome } from './production-u-store';
import type { DiffuseSources } from '../diffuse/types';
import type { SurfaceShading } from '../optics/types';
import type { CapacityTimelineLease, OpticalCapacity } from '../optics/capacity';
import type { AdmittedForwardSource } from './forward-source-admission';
import { drainSteps } from '../optics/cooperative';
import { holdAllShared, type SharedCharge } from '../optics/shared-charge';
import type { BaseCells } from './receiver-areas';
import type { ReceiverMesh } from './receiver-coverage';
import { receiverChargeParts, type BuiltReceiverGeometry } from './receiver-geometry-cache';
import {
	accountFinishedGraphsSteps,
	plainDataAccountedBytes,
	plainDataAccountedSteps,
	type AccountedSeen,
} from './receiver-coverage';
import type { ReconstructedReceiverField } from './receiver-reconstruction';
import type { CausticReconstructionReport, CausticVariabilityReport } from './caustic-producer';
import type { CausticRoute } from './lifecycle-dependencies';

export const DEFAULT_RELIGHT_TOP_K = 16;
export const RELIGHT_RETENTION_OWNER = 'g4-relightable-retention';

/** Lights that stay when others are wanted: this World's, and that of the last edits for an undo. */
const KEPT_LIGHTS = 3;

/** Relative tolerance for accepting changed radiometry as proportional (same chromaticity). */
const CHROMA_RELATIVE_TOLERANCE = 1e-6;

export type RelightableSourceDescriptor = {
	readonly sourceId: string;
	readonly kind: 'distant' | 'point' | 'rect' | 'sky';
	/** Linear radiometry: irradiance / intensity / radiance, excluded from the transport key. */
	readonly radiometry: readonly [number, number, number];
	/**
	 * Canonical transport-only signature (identity, geometry, shadow, profile,
	 * cloud participation, stored gain). Radiometry is intentionally absent.
	 */
	readonly transportSignature: string;
	/**
	 * Sky field values checked for uniform proportional gain scaling in addition
	 * to `radiometry`. Uniform fields scale by radiance; grids also carry every
	 * cell's RGB (and optional power) so a non-proportional edit replays transport.
	 */
	readonly sky?: {
		readonly rgb?: readonly number[];
		readonly power?: readonly number[];
	};
};

export type RelightTransportContext = {
	readonly transportKey: string;
	readonly fingerprint: string;
	/** Names the World by what is in it (`worldKeyOf`): the same after an undo. */
	readonly worldKey: string;
	readonly geometryKey: string;
	/** Adaptive partition bound to the retained field topology, if any. */
	readonly partitionRefinement?: import('./ws6-allocation').Ws6PartitionRefinement;
	readonly route: CausticRoute;
	readonly spectralKey: string;
	readonly shadingDigest: string;
	readonly fogDigest: string;
	readonly skyWeatherDigest: string;
	/** WS8: digest of the scene dielectric signature (medium/IOR/absorption/roughness/admission). */
	readonly dielectricDigest: string;
	/** WS8: digest of per-caster admission records (caster revision, materials, admission). */
	readonly casterDigest: string;
	/** WS8: digest of the spectral replay identity, when an explicit replay payload is admitted. */
	readonly replayDigest: string;
	readonly replicates: number;
	readonly rootsPerReplicate: number;
	readonly maxBounces: number;
	readonly topK: number;
	readonly sources: readonly RelightableSourceDescriptor[];
	/** Names the random streams asked for. Light of other streams is no answer to a request for these. */
	readonly randomization?: string;
	/** Source ids in job order (admitted source order before gain edits). */
	readonly sourceIdsInOrder: readonly string[];
};

/** Per-source domain-integral moments retained for exact gain-scaled statistics. */
export type RetainedSourceMoment = {
	readonly sourceId: string;
	readonly roots: number;
	readonly baseGain: number;
	/** Summed across domains: Σ_D ∫_D L_base dA, linear RGB. */
	readonly integratedFluxBase: readonly [number, number, number];
	/** Of all domains together: covariance full matrix (symmetric 3×3), or null if omitted. */
	readonly integratedCovarianceBase: readonly (readonly number[])[] | null;
	readonly covarianceEstimator: string | null;
	readonly covarianceSamplingLaw: string | null;
};

/** What a gain-only relight needs to keep a planned production's limitations. */
export type Ws6RetainedDesign = {
	/** The kept design that planned it. */
	readonly key?: string;
	readonly planReasons: readonly string[];
	readonly sources: readonly {
		readonly sourceId: string;
		/** Sealed roots per replicate; sources of one design may differ. */
		readonly rootsPerReplicate: number;
		readonly sparse: boolean;
		readonly unresolvedFlags: readonly string[];
		/** Where its paths went, for when the light itself is gone and has to be traced again. */
		readonly aims?: import('./path-budgets').PlannedAims;
	}[];
	readonly terminalTargets: import('./ws6-terminal-checks').Ws6SealedTerminalTargets | null;
	readonly terminalEvidence: import('./ws6-terminal-checks').Ws6TerminalEvidence | null;
	/** What the pilots of the design say of the field, apart from the light itself. */
	readonly fieldPilot?: import('./ws6-field-targets').Ws6FieldPilot;
	/** Names the streams that the light was drawn from. */
	readonly designEpoch: string;
};

/** The cells that a light lies on, with what is known of their places and surfaces. */
export type RetainedReceivers = {
	readonly built: BuiltReceiverGeometry;
	readonly cells: BaseCells;
	readonly coarsened: boolean;
	/** The refined cells, or those of `built`. */
	readonly mesh: ReceiverMesh;
	/** Has the cache of the accepted World's receivers let go of them too. */
	readonly drop: () => void;
};

/**
 * Public immutable view of one retained relight entry. All per-source entries
 * and shared arrays are references into the captured field, not copies.
 */
export type RetainedRelightEntry = {
	readonly id: string;
	readonly transportKey: string;
	readonly fingerprint: string;
	/** Names the World by what is in it (`worldKeyOf`): the same after an undo. */
	readonly worldKey: string;
	readonly geometryKey: string;
	/** Adaptive partition bound to the retained field topology, if any. */
	readonly partitionRefinement?: import('./ws6-allocation').Ws6PartitionRefinement;
	readonly topK: number;
	readonly retainedChannels: readonly string[];
	readonly residualSources: readonly string[];
	readonly orderedSourceIds: readonly string[];
	/** What the paths of each source say of their physics, such as a texture taken as one colour. */
	readonly pathLabels: Readonly<Record<string, readonly string[]>>;
	/** Names the random streams that it was traced with. */
	readonly randomization?: string;
	readonly baseSources: Readonly<Record<string, RelightableSourceDescriptor>>;
	readonly retainedBytes: number;
	readonly retainedFieldBytes: number;
	readonly recomputeCostMs: number;
	readonly replicates: number;
	readonly rootsPerReplicate: number;
	readonly dimension: number;
	readonly cellIds: readonly string[];
	/** Solved values of the retained sources, shared with the captured field. */
	readonly retained: Pick<PackedField, 'areas' | 'sources'>;
	/** Summed values of the sources beyond top-K; null when they carry no light. */
	readonly residualValues: Float64Array | null;
	readonly fieldTemplate: {
		readonly status: ReconstructedReceiverField['status'];
		readonly method: ReconstructedReceiverField['method'];
		readonly effectiveMethodBySource: Readonly<Record<string, string>>;
		readonly basisKey: string;
		readonly channelSignedness: readonly boolean[];
		readonly channelUnits: readonly string[];
		readonly collapsedHistoryFraction: number;
		readonly omittedMassBound: number;
		readonly diagnostics: ReconstructedReceiverField['diagnostics'];
		readonly daylight?: ReconstructedReceiverField['daylight'];
	};
	readonly baseSourceSummaries: Readonly<
		Record<
			string,
			{
				readonly baseGain: number;
				readonly gainFactor: number;
				readonly roots: number;
				readonly totalFluxBase: readonly number[];
				readonly conservationRelativeError: readonly number[];
			}
		>
	>;
	readonly statistics: readonly RetainedSourceMoment[];
	readonly reconstruction: CausticReconstructionReport;
	/** Incident U light of the same roots, or why it was withheld. */
	readonly uStoreOutcome: ProductionUStoreOutcome | null;
	/** Pilot design and terminal evidence of the retained production, when planned. */
	readonly ws6Design?: Ws6RetainedDesign;
	readonly receivers?: RetainedReceivers;
};

export type RelightLookupResult =
	| {
			readonly hit: true;
			readonly entry: RetainedRelightEntry;
			readonly gains: Readonly<Record<string, number>>;
	  }
	| { readonly hit: false; readonly reason: string };

export type RelightableStoreStats = {
	readonly entries: number;
	readonly currentKeyFingerprint: string | null;
	readonly activeEntryId: string | null;
	readonly retainedBytes: number;
	readonly hits: number;
	readonly misses: number;
	readonly stores: number;
	readonly evictions: number;
	readonly capacityRefusals: number;
	readonly releases: number;
	readonly lastMissReason: string | null;
	readonly lastGainClassification: readonly (readonly [string, number])[] | null;
};

type InternalEntry = Omit<RetainedRelightEntry, 'recomputeCostMs'> & {
	recomputeCostMs: number;
	live: boolean;
	pinCount: number;
	readonly generationIds: Set<string>;
	lease: CapacityTimelineLease | null;
	/** Its share of the receivers, which a picture or a solve may hold too. */
	holds: readonly SharedCharge[];
	readonly cacheId: string;
	readonly retainedGraph: object;
};

type StoreState = {
	readonly capacity: OpticalCapacity;
	readonly entries: Map<string, InternalEntry>;
	currentKey: string | null;
	/** The kept entries, last used first. */
	recent: string[];
	serial: number;
	hits: number;
	misses: number;
	stores: number;
	evictions: number;
	capacityRefusals: number;
	releases: number;
	lastMissReason: string | null;
	lastGainClassification: [string, number][] | null;
};

function mixHash(a: number, b: number, value: string): readonly [number, number] {
	let ha = a;
	let hb = b;
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		ha = Math.imul(ha ^ code, 0x01000193) >>> 0;
		hb = Math.imul(hb ^ code, 0x85ebca6b) >>> 0;
	}
	return [ha, hb];
}

function digestString(value: string): string {
	const [a, b] = mixHash(0x811c9dc5, 0x9e3779b9, value);
	return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}

function stableJson(value: unknown): string {
	if (value === null || value === undefined) return 'null';
	if (typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
	const record = value as Record<string, unknown>;
	const keys = Object.keys(record).sort();
	return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
}

const num = (value: number): string =>
	Number.isFinite(value) ? value.toPrecision(12) : String(value);
const vec = (value: readonly number[]): string => value.map(num).join(',');

function storedGainOf(light: object): number {
	const raw = (light as { readonly storedGain?: unknown }).storedGain;
	return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 1;
}

/**
 * Transport-only source descriptors. Mirrors `causticSourceCandidates`: all
 * lights participate (even zero radiometry, which is a gain-0 view of a
 * retained base source); sky is untransported except for cloud weather.
 */
export function relightSourceDescriptors(sources: DiffuseSources): RelightableSourceDescriptor[] {
	const weatherBodies = sources.sky?.field.weather?.bodies ?? [];
	const descriptors: RelightableSourceDescriptor[] = [];
	for (const light of sources.lights) {
		const storedGain = storedGainOf(light);
		if (light.kind === 'distant') {
			const cloud = weatherBodies.some(
				(body) =>
					body.direction[0] * light.direction[0] +
						body.direction[1] * light.direction[1] +
						body.direction[2] * light.direction[2] >
					0.999999,
			);
			descriptors.push({
				sourceId: light.key,
				kind: 'distant',
				radiometry: [light.irradiance[0], light.irradiance[1], light.irradiance[2]],
				transportSignature: `distant|${light.key}|dir:${vec(light.direction)}|cloud:${cloud ? 1 : 0}|g:${num(storedGain)}`,
			});
		} else if (light.kind === 'point') {
			const profile = light.profile
				? `profile:${light.profile.digest}:${num(light.profile.peak)}:${num(light.profile.integral)}:${vec(light.profile.axes[0])}:${vec(light.profile.axes[1])}:${vec(light.profile.axes[2])}`
				: 'profile:none';
			const cone = light.cone
				? `cone:${vec(light.cone.axis)}:${num(light.cone.cosOuter)}:${num(light.cone.cosInner)}`
				: 'cone:none';
			descriptors.push({
				sourceId: light.key,
				kind: 'point',
				radiometry: [light.intensity[0], light.intensity[1], light.intensity[2]],
				transportSignature: `point|${light.key}|pos:${vec(light.position)}|decay:${num(light.decay ?? 2)}|range:${num(light.range ?? 0)}|shadow:${light.shadow !== false ? 1 : 0}|${cone}|${profile}|g:${num(storedGain)}`,
			});
		} else {
			const e = light.emitter;
			descriptors.push({
				sourceId: light.key,
				kind: 'rect',
				radiometry: [light.radiance[0], light.radiance[1], light.radiance[2]],
				transportSignature: `rect|${light.key}|center:${vec(e.center)}|u:${vec(e.u)}|v:${vec(e.v)}|shadow:${light.shadow !== false ? 1 : 0}|g:${num(storedGain)}`,
			});
		}
	}
	return descriptors;
}

/**
 * Transport-only source descriptors derived directly from the admitted forward
 * sources produced by `admitForwardSources`. Ensures the relight transport key
 * and gain classification agree exactly with source admission (withheld emitters,
 * duplicate sourceIds and normalized shadow defaults).
 */
export function relightSourceDescriptorsFromAdmitted(
	admitted: readonly AdmittedForwardSource[],
): RelightableSourceDescriptor[] {
	const descriptors: RelightableSourceDescriptor[] = [];
	for (const source of admitted) {
		if (source.kind === 'distant') {
			descriptors.push({
				sourceId: source.sourceId,
				kind: 'distant',
				radiometry: [source.irradiance[0], source.irradiance[1], source.irradiance[2]],
				transportSignature: `distant|${source.sourceId}|dir:${vec(source.cone.direction)}|cloud:${source.cloud ? 1 : 0}|g:${num(source.storedGain)}`,
			});
		} else if (source.kind === 'point') {
			const light = source.light;
			const profile = light.profile
				? `profile:${light.profile.digest}:${num(light.profile.peak)}:${num(light.profile.integral)}:${vec(light.profile.axes[0])}:${vec(light.profile.axes[1])}:${vec(light.profile.axes[2])}`
				: 'profile:none';
			const cone = light.cone
				? `cone:${vec(light.cone.axis)}:${num(light.cone.cosOuter)}:${num(light.cone.cosInner)}`
				: 'cone:none';
			descriptors.push({
				sourceId: source.sourceId,
				kind: 'point',
				radiometry: [light.intensity[0], light.intensity[1], light.intensity[2]],
				transportSignature: `point|${source.sourceId}|pos:${vec(light.position)}|decay:${num(light.decay ?? 2)}|range:${num(light.range ?? 0)}|shadow:${source.shadow ? 1 : 0}|${cone}|${profile}|g:${num(source.storedGain)}`,
			});
		} else if (source.kind === 'rect') {
			const e = source.emitter;
			descriptors.push({
				sourceId: source.sourceId,
				kind: 'rect',
				radiometry: [source.radiance[0], source.radiance[1], source.radiance[2]],
				transportSignature: `rect|${source.sourceId}|center:${vec(e.center)}|u:${vec(e.u)}|v:${vec(e.v)}|shadow:${source.shadow ? 1 : 0}|g:${num(source.storedGain)}`,
			});
		} else if (source.kind === 'sky') {
			const field = source.field;
			if (field.kind === 'uniform') {
				descriptors.push({
					sourceId: source.sourceId,
					kind: 'sky',
					radiometry: [field.radiance[0], field.radiance[1], field.radiance[2]],
					transportSignature: `sky|${source.sourceId}|uniform|power:${field.radiancePower === undefined ? 0 : 1}|g:${num(source.storedGain)}`,
					...(field.radiancePower === undefined ? {} : { sky: { power: [field.radiancePower] } }),
				});
			} else {
				const rgb = [...field.rgb];
				const radiometry: [number, number, number] = [0, 0, 0];
				for (let i = 0; i < rgb.length; i += 3)
					for (let c = 0; c < 3; c++) radiometry[c] = Math.max(radiometry[c], rgb[i + c]!);
				descriptors.push({
					sourceId: source.sourceId,
					kind: 'sky',
					radiometry,
					transportSignature: `sky|${source.sourceId}|grid:${field.columns}x${field.rows}|power:${field.power === undefined ? 0 : 1}|g:${num(source.storedGain)}`,
					sky: {
						rgb,
						...(field.power === undefined ? {} : { power: [...field.power] }),
					},
				});
			}
		}
	}
	return descriptors;
}

export function relightShadingDigest(
	shading: ReadonlyMap<string, SurfaceShading> | readonly (readonly [string, SurfaceShading])[],
): string {
	const entries =
		shading instanceof Map
			? [...shading.entries()]
			: (shading as readonly (readonly [string, SurfaceShading])[]).map(
					([id, value]) => [id, value] as const,
				);
	const sorted = [...entries].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
	return digestString(stableJson(sorted));
}

export function relightFogDigest(fog: unknown): string {
	return digestString(stableJson(fog ?? null));
}

export function buildRelightTransportContext(input: {
	/** Names the World by what is in it (`worldKeyOf`): the same after an undo. */
	readonly worldKey: string;
	readonly geometryKey: string;
	readonly partitionRefinement?: import('./ws6-allocation').Ws6PartitionRefinement;
	readonly route: CausticRoute;
	readonly spectralKey?: string;
	/** WS8 dielectric and caster invalidation keys from the admitted scene. */
	readonly dielectricKey?: string;
	readonly casterKey?: string;
	/** WS8 spectral replay identity key, when an explicit replay payload is admitted. */
	readonly replayKey?: string;
	readonly shading: ReadonlyMap<string, SurfaceShading>;
	readonly fog?: unknown;
	readonly sky?: DiffuseSources['sky'];
	readonly replicates: number;
	readonly rootsPerReplicate: number;
	readonly maxBounces: number;
	readonly topK: number;
	readonly sources: DiffuseSources;
	readonly admittedSources?: readonly AdmittedForwardSource[];
	readonly randomization?: string | undefined;
}): RelightTransportContext {
	const sources = input.admittedSources
		? relightSourceDescriptorsFromAdmitted(input.admittedSources)
		: relightSourceDescriptors(input.sources);
	const shadingDigest = relightShadingDigest(input.shading);
	const fogDigest = relightFogDigest(input.fog);
	const skyWeatherDigest = digestString(stableJson(input.sky?.field.weather ?? null));
	const sortedSources = [...sources].sort((a, b) =>
		a.sourceId < b.sourceId
			? -1
			: a.sourceId > b.sourceId
				? 1
				: a.transportSignature < b.transportSignature
					? -1
					: a.transportSignature > b.transportSignature
						? 1
						: 0,
	);
	// `rootsPerReplicate` is a minimum-quality request, not a transport change:
	// a retained field sampled at 4096 roots is a valid (more precise) estimator
	// for a progressive first-valid stage requesting 512 roots. It is matched
	// in `acquire` (`entry.rootsPerReplicate >= request`), so progressive stages
	// reuse a settled retained entry instead of retracing. A request above the
	// retained roots misses with `insufficient-retained-roots` and replays.
	const spectralKey = input.spectralKey ?? 'rgb-linear-rec709';
	const dielectricDigest = digestString(input.dielectricKey ?? '');
	const casterDigest = digestString(input.casterKey ?? '');
	const replayDigest = digestString(input.replayKey ?? '');
	// v4 adds WS8 medium/caster/replay identity: a dielectric medium edit or a
	// caster revision/material change invalidates retained forward fields and
	// forces a traced replay instead of recombining stale moments.
	const transportKey = JSON.stringify([
		'g4-relightable-transport/v4',
		input.worldKey,
		input.geometryKey,
		input.route,
		spectralKey,
		shadingDigest,
		fogDigest,
		skyWeatherDigest,
		dielectricDigest,
		casterDigest,
		replayDigest,
		input.replicates,
		input.maxBounces,
		input.topK,
		sortedSources.map((source) => [source.sourceId, source.kind, source.transportSignature]),
	]);
	return {
		transportKey,
		fingerprint: digestString(transportKey),
		worldKey: input.worldKey,
		geometryKey: input.geometryKey,
		...(input.partitionRefinement ? { partitionRefinement: input.partitionRefinement } : {}),
		...(input.randomization ? { randomization: input.randomization } : {}),
		route: input.route,
		spectralKey,
		shadingDigest,
		fogDigest,
		skyWeatherDigest,
		dielectricDigest,
		casterDigest,
		replayDigest,
		replicates: input.replicates,
		rootsPerReplicate: input.rootsPerReplicate,
		maxBounces: input.maxBounces,
		topK: input.topK,
		sources,
		sourceIdsInOrder: sources.map((source) => source.sourceId),
	};
}

const luma = (value: readonly number[]): number =>
	0.2126 * (value[0] ?? 0) + 0.7152 * (value[1] ?? 0) + 0.0722 * (value[2] ?? 0);

const LUMA_WEIGHTS: readonly [number, number, number] = [0.2126, 0.7152, 0.0722];

/**
 * Exact gain-scaled variability report from retained moment summaries.
 * Flux scales by `g`; variance scales by `g²`; the standard error and the
 * replicate relative SD follow from the same moment formulas used at capture.
 * The covariance is of all domains together, but for a single replicate, where only that of each is known.
 */
export function variabilityFromRetainedStatistics(
	statistics: readonly RetainedSourceMoment[],
	design: { readonly replicates: number; readonly rootsPerReplicate: number },
	gains: Readonly<Record<string, number>> = {},
): CausticVariabilityReport | null {
	const perSource: Record<string, { flux: number; standardError: number }> = {};
	for (const stat of statistics) {
		// Classified gains are relative multipliers against the retained capture
		// (base radiometry → 1), not absolute user gains. Scaling retained moments
		// by that factor is exact independently of the sampling `baseGain`.
		const factor = gains[stat.sourceId] ?? 1;
		if (!Number.isFinite(factor) || factor < 0) return null;
		const flux = factor * luma(stat.integratedFluxBase);
		let variance = 0;
		if (stat.integratedCovarianceBase) {
			const matrix = stat.integratedCovarianceBase;
			for (let i = 0; i < 3; i++)
				for (let j = 0; j < 3; j++)
					variance += LUMA_WEIGHTS[i]! * LUMA_WEIGHTS[j]! * (matrix[i]?.[j] ?? 0) * factor * factor;
		}
		perSource[stat.sourceId] = {
			flux,
			standardError: Math.sqrt(Math.max(0, variance)),
		};
	}
	const meanFlux = Object.values(perSource).reduce((sum, entry) => sum + entry.flux, 0);
	const se = Math.sqrt(
		Object.values(perSource).reduce((sum, entry) => sum + entry.standardError ** 2, 0),
	);
	const relativeSe = meanFlux > 0 ? se / meanFlux : 0;
	return {
		replicates: design.replicates,
		rootsPerReplicate: design.rootsPerReplicate,
		perSource,
		meanFlux,
		meanFluxRelativeSe: relativeSe,
		singleReplicateRelativeSd: relativeSe * Math.sqrt(design.replicates),
		crossDomainCovariance: statistics.every(
			({ covarianceEstimator }) => covarianceEstimator !== 'within-replicate-iid',
		)
			? 'joint'
			: 'omitted',
	};
}

/**
 * Classify current source radiometry against the retained base.
 * Returns gains relative to the retained base (base radiometry → 1).
 * Fails closed with an explicit replay reason whenever transport reuse would
 * be mathematically wrong.
 */
export function classifyRetainedGains(
	entry: Pick<RetainedRelightEntry, 'baseSources' | 'residualSources'>,
	sources: readonly RelightableSourceDescriptor[],
):
	| { readonly ok: true; readonly gains: Record<string, number> }
	| { readonly ok: false; readonly reason: string } {
	const current = new Map<string, RelightableSourceDescriptor>();
	for (const source of sources) {
		if (!current.has(source.sourceId)) current.set(source.sourceId, source);
	}
	const expectedIds = Object.keys(entry.baseSources);
	if (current.size !== expectedIds.length) return { ok: false, reason: 'source-set-changed' };
	const residual = new Set(entry.residualSources);
	const gains: Record<string, number> = {};
	for (const sourceId of expectedIds) {
		const base = entry.baseSources[sourceId]!;
		const candidate = current.get(sourceId);
		if (!candidate) return { ok: false, reason: 'source-set-changed' };
		if (candidate.kind !== base.kind || candidate.transportSignature !== base.transportSignature)
			return { ok: false, reason: 'source-transport-changed' };
		const baseRgb = base.radiometry;
		const nextRgb = candidate.radiometry;
		if (!baseRgb.every(Number.isFinite)) return { ok: false, reason: 'retained-base-invalid' };
		if (!nextRgb.every(Number.isFinite)) return { ok: false, reason: 'invalid-radiometry' };
		const basePeak = Math.max(Math.abs(baseRgb[0]), Math.abs(baseRgb[1]), Math.abs(baseRgb[2]));
		const nextPeak = Math.max(Math.abs(nextRgb[0]), Math.abs(nextRgb[1]), Math.abs(nextRgb[2]));
		let gain: number;
		if (basePeak === 0) {
			if (nextPeak === 0) {
				// Zero-at-capture source that remains zero contributes 0 unchanged;
				// residual sources stay at relative gain 1 so other channels can reuse.
				gain = residual.has(sourceId) ? 1 : 0;
			} else {
				// Zero-at-capture source has no sampled transport or chromaticity;
				// reactivating it to positive radiometry must replay transport.
				return { ok: false, reason: 'zero-base-reactivated' };
			}
		} else if (nextPeak === 0) {
			gain = 0;
		} else {
			let axis = 0;
			for (let c = 1; c < 3; c++) if (Math.abs(baseRgb[c]!) > Math.abs(baseRgb[axis]!)) axis = c;
			gain = nextRgb[axis]! / baseRgb[axis]!;
			if (!(Number.isFinite(gain) && gain > 0))
				return { ok: false, reason: 'chromaticity-changed' };
			// Of the light itself: moonlight is far below one unit.
			const tolerance = CHROMA_RELATIVE_TOLERANCE * Math.max(nextPeak, gain * basePeak);
			for (let c = 0; c < 3; c++) {
				const expected = gain * baseRgb[c]!;
				if (Math.abs(nextRgb[c]! - expected) > tolerance)
					return { ok: false, reason: 'chromaticity-changed' };
			}
		}
		if (base.kind === 'sky' || candidate.kind === 'sky') {
			const baseRgb = base.sky?.rgb;
			const nextRgb = candidate.sky?.rgb;
			const basePower = base.sky?.power;
			const nextPower = candidate.sky?.power;
			for (const [baseValues, nextValues, name] of [
				[baseRgb, nextRgb, 'rgb'],
				[basePower, nextPower, 'power'],
			] as const) {
				if ((baseValues === undefined) !== (nextValues === undefined))
					return { ok: false, reason: 'source-transport-changed' };
				if (!baseValues || !nextValues) continue;
				if (baseValues.length !== nextValues.length)
					return { ok: false, reason: 'source-transport-changed' };
				let peak = 0;
				for (let i = 0; i < baseValues.length; i++)
					peak = Math.max(peak, Math.abs(nextValues[i]!), Math.abs(gain * baseValues[i]!));
				const tolerance = CHROMA_RELATIVE_TOLERANCE * peak;
				for (let i = 0; i < baseValues.length; i++) {
					const expected = gain * baseValues[i]!;
					if (!Number.isFinite(nextValues[i]) || Math.abs(nextValues[i]! - expected) > tolerance)
						return {
							ok: false,
							reason: name === 'rgb' ? 'chromaticity-changed' : 'source-transport-changed',
						};
				}
			}
		}
		if (residual.has(sourceId)) {
			if (Math.abs(gain - 1) > CHROMA_RELATIVE_TOLERANCE)
				return { ok: false, reason: 'residual-source-gain-edit' };
			// Residual sums have no per-source channel; a within-tolerance residual
			// gain is classified as exactly 1 so recombination cannot disagree.
			gain = 1;
		}
		gains[sourceId] = gain;
	}
	return { ok: true, gains };
}

const forget = (state: StoreState, { id }: InternalEntry): void => {
	state.recent = state.recent.filter((kept) => kept !== id);
};

/** Whether nobody reads an entry and it is not kept either. */
const idle = (state: StoreState, { id, pinCount, generationIds }: InternalEntry): boolean =>
	pinCount === 0 && generationIds.size === 0 && !state.recent.includes(id);

/** An entry is used: it goes first, and the last ones that nobody reads go. */
function use(state: StoreState, entry: InternalEntry): void {
	forget(state, entry);
	state.recent = [entry.id, ...state.recent].slice(0, KEPT_LIGHTS);
	for (const other of [...state.entries.values()])
		if (idle(state, other)) releaseEntry(state, other);
}

function releaseEntry(state: StoreState, entry: InternalEntry): void {
	if (!entry.live) return;
	entry.live = false;
	state.entries.delete(entry.id);
	forget(state, entry);
	state.capacity.unregisterCache(entry.cacheId);
	freeMemory(entry);
	state.releases += 1;
}

function freeMemory(entry: InternalEntry): void {
	if (entry.lease && !entry.lease.released()) entry.lease.release();
	entry.lease = null;
	for (const hold of entry.holds) hold.release();
	lateOf(entry.retained.sources[0])?.letGo();
	entry.holds = [];
}

/**
 * Exact bytes of `field` that a retained graph already accounts for. `seen` holds what the walk
 * of that graph counted. Guarantees `(fieldBytes - shared) + entry.retainedBytes === unionBytes +
 * 256`: only objects, arrays and strings genuinely shared by identity/value with the pinned
 * retained entry are deducted from the generation's residency charge.
 */
function* sharedFieldBytesSteps(
	field: ReconstructedReceiverField,
	seen: AccountedSeen,
): Generator<void, number, void> {
	yield* accountFinishedGraphsSteps(field);
	return plainDataAccountedBytes(field) - (yield* plainDataAccountedSteps(field, seen));
}

const nothingSeen = (): AccountedSeen => ({ objects: new WeakSet(), strings: new Set() });

type RetainInput = {
	readonly context: RelightTransportContext;
	readonly field: ReconstructedReceiverField;
	readonly sourcesInOrder: readonly string[];
	readonly uStoreOutcome?: ProductionUStoreOutcome | null;
	readonly statistics: readonly RetainedSourceMoment[];
	readonly reconstruction: CausticReconstructionReport;
	readonly recomputeCostMs: number;
	readonly pathLabels?: RetainedRelightEntry['pathLabels'];
	readonly ws6Design?: Ws6RetainedDesign;
	readonly receivers?: RetainedReceivers;
	/** Skip a lower-root first-light retention when a richer entry already exists. */
	readonly preserveHigherRetained?: boolean;
};

type RetainResult =
	| { readonly ok: true; readonly entry: RetainedRelightEntry }
	| { readonly ok: false; readonly reason: string };

export type CausticRelightableStore = ReturnType<typeof createCausticRelightableStore>;

export function createCausticRelightableStore(capacity: OpticalCapacity) {
	const state: StoreState = {
		capacity,
		entries: new Map(),
		currentKey: null,
		recent: [],
		serial: 0,
		hits: 0,
		misses: 0,
		stores: 0,
		evictions: 0,
		capacityRefusals: 0,
		releases: 0,
		lastMissReason: null,
		lastGainClassification: null,
	};

	/** The light last used, if it is of what is asked for now. */
	const activeOf = (): InternalEntry | null => {
		const entry = state.entries.get(state.recent[0] ?? '');
		return entry?.transportKey === state.currentKey ? entry : null;
	};

	const stats = (): RelightableStoreStats => {
		let retainedBytes = 0;
		for (const entry of state.entries.values()) {
			const lease = entry.lease;
			if (entry.live && lease && !lease.released()) retainedBytes += lease.bytes().cpu;
		}
		return {
			entries: state.entries.size,
			currentKeyFingerprint: state.currentKey ? digestString(state.currentKey) : null,
			activeEntryId: activeOf()?.id ?? null,
			retainedBytes,
			hits: state.hits,
			misses: state.misses,
			stores: state.stores,
			evictions: state.evictions,
			capacityRefusals: state.capacityRefusals,
			releases: state.releases,
			lastMissReason: state.lastMissReason,
			lastGainClassification: state.lastGainClassification
				? state.lastGainClassification.map(([id, gain]) => [id, gain] as const)
				: null,
		};
	};

	return {
		stats,
		/**
		 * Observe the transport key before early admission exits. Light of another key answers
		 * nothing until that key comes back; the last few stay, as caches that may be evicted.
		 */
		observe(transportKey: string): void {
			state.currentKey = transportKey;
		},
		/**
		 * Match the transport context and classify current radiometry gains.
		 * On a hit the entry is pinned immediately for the caller's producer pass
		 * and the caller must call `releaseHandle(entry.id)` when done.
		 */
		/** Lets go of light that went with its GPU. What was taken along from it is brought here. */
		async dropLost(): Promise<void> {
			for (const entry of [...state.entries.values()]) {
				const late = lateOf(entry.retained.sources[0]);
				if (late?.gone && !(await late.fill())) releaseEntry(state, entry);
			}
		},
		acquire(context: RelightTransportContext): RelightLookupResult {
			this.observe(context.transportKey);
			const active = state.recent[0];
			const candidates = [...state.entries.values()]
				.filter((entry) => entry.live && entry.transportKey === context.transportKey)
				.sort((a, b) => (a.id === active ? 0 : 1) - (b.id === active ? 0 : 1));
			let lastReason = 'transport-key-miss';
			for (const entry of candidates) {
				if (entry.randomization !== context.randomization) {
					lastReason = 'other-randomization';
					continue;
				}
				if (entry.rootsPerReplicate < context.rootsPerReplicate) {
					if (lastReason === 'transport-key-miss') lastReason = 'insufficient-retained-roots';
					continue;
				}
				const classified = classifyRetainedGains(entry, context.sources);
				if (!classified.ok) {
					lastReason = classified.reason;
					continue;
				}
				entry.pinCount += 1;
				use(state, entry);
				state.hits += 1;
				state.lastGainClassification = Object.entries(classified.gains);
				state.capacity.touchCache(entry.cacheId, entry.recomputeCostMs);
				return { hit: true, entry, gains: classified.gains };
			}
			state.misses += 1;
			state.lastMissReason = lastReason;
			state.lastGainClassification = null;
			return { hit: false, reason: lastReason };
		},
		/**
		 * Whether these sources look like brighter or dimmer versions of the retained ones in the
		 * same world. Pins and drops nothing; `acquire` decides with the whole context.
		 */
		answers(worldKey: string, current: readonly RelightableSourceDescriptor[]): boolean {
			for (const entry of state.entries.values()) {
				if (!entry.live || entry.worldKey !== worldKey) continue;
				if (classifyRetainedGains(entry, current).ok) return true;
			}
			return false;
		},
		releaseHandle(entryId: string): void {
			const entry = state.entries.get(entryId);
			if (!entry) return;
			entry.pinCount = Math.max(0, entry.pinCount - 1);
			if (idle(state, entry)) releaseEntry(state, entry);
		},
		/**
		 * Retain one traced field. All per-source top-K entries are referenced
		 * directly from `field` (no array copies); only residual sums and moment
		 * summaries allocate new retained data. Capacity admission runs through
		 * the shared WS5 timeline and registers the entry as an evictable cache.
		 */
		retain(input: RetainInput): RetainResult {
			return drainSteps(this.retainSteps(input));
		},
		/** `retain`, pausing while it counts bytes. The store changes only after the last pause. */
		*retainSteps(input: RetainInput): Generator<void, RetainResult, void> {
			const { context, field, sourcesInOrder, statistics, reconstruction } = input;
			const density = field.dimension;
			if (!Number.isInteger(density) || density <= 0)
				return { ok: false, reason: 'invalid-field-dimension' };
			if (
				input.preserveHigherRetained === true &&
				[...state.entries.values()].some(
					(entry) =>
						entry.live &&
						entry.transportKey === context.transportKey &&
						entry.rootsPerReplicate > context.rootsPerReplicate,
				)
			)
				return { ok: false, reason: 'higher-roots-retained' };
			const sourceIds = [...sourcesInOrder];
			const baseSources: Record<string, RelightableSourceDescriptor> = {};
			const orderedSources = context.sources;
			for (const id of sourceIds) {
				const descriptor = orderedSources.find((source) => source.sourceId === id);
				if (!descriptor) return { ok: false, reason: 'missing-source-descriptor' };
				if (baseSources[id]) return { ok: false, reason: 'duplicate-admitted-source-id' };
				baseSources[id] = descriptor;
			}
			const momentById = new Map(statistics.map((stat) => [stat.sourceId, stat]));
			for (const id of sourceIds)
				if (!momentById.has(id)) return { ok: false, reason: 'missing-source-statistics' };
			const statsNow = statistics.filter((stat) => baseSources[stat.sourceId] !== undefined);

			// Rank by base flux contribution descending; deterministic tie by source id.
			const ranked = [...sourceIds].sort((a, b) => {
				const fluxA = luma(momentById.get(a)!.integratedFluxBase);
				const fluxB = luma(momentById.get(b)!.integratedFluxBase);
				if (fluxA !== fluxB) return fluxB > fluxA ? 1 : -1;
				return a < b ? -1 : a > b ? 1 : 0;
			});
			const retainedChannels = ranked.slice(0, Math.max(1, context.topK));
			const residualSources = ranked.slice(retainedChannels.length);

			const stored = packedFieldOf(field);
			if (!stored.ok) return stored;
			const { packed } = stored;
			const packedSource = new Map(packed.sources.map((source) => [source.sourceId, source]));
			const retainedSources: PackedSource[] = [];
			const baseSourceSummaries: Record<
				string,
				{
					readonly baseGain: number;
					readonly gainFactor: number;
					readonly roots: number;
					readonly totalFluxBase: readonly number[];
					readonly conservationRelativeError: readonly number[];
				}
			> = {};
			for (const id of retainedChannels) {
				const summary = field.sources[id];
				if (!summary) return { ok: false, reason: 'missing-source-summary' };
				const source = packedSource.get(id);
				if (!source) return { ok: false, reason: 'missing-per-source-channel' };
				retainedSources.push(source);
				baseSourceSummaries[id] = {
					baseGain: summary.baseGain,
					gainFactor: summary.gainFactor,
					roots: summary.roots,
					totalFluxBase: summary.totalFluxBase,
					conservationRelativeError: summary.conservationRelativeError,
				};
			}

			// One folded residual bucket for sources beyond top-K.
			const late = lateField(field);
			if (late && !late.filled && residualSources.length)
				return { ok: false, reason: 'light-on-gpu' };
			let residualValues: Float64Array | null = null;
			for (const id of residualSources) {
				const source = packedSource.get(id);
				if (!source) return { ok: false, reason: 'missing-residual-channel' };
				if (source.values.every((value) => value === 0)) continue;
				residualValues ??= new Float64Array(source.values.length);
				for (let k = 0; k < residualValues.length; k++) residualValues[k]! += source.values[k]!;
			}
			const retained = { areas: packed.areas, sources: retainedSources };

			const effectiveBase: Record<string, string> = {};
			for (const id of retainedChannels) {
				const method = field.effectiveMethodBySource[id];
				if (method !== undefined) effectiveBase[id] = method;
			}
			const diagnostics = field.diagnostics;
			const fieldTemplate = {
				status: field.status,
				method: field.method,
				effectiveMethodBySource: Object.freeze(effectiveBase),
				basisKey: field.basisKey,
				channelSignedness: field.channelSignedness,
				channelUnits: field.channelUnits,
				collapsedHistoryFraction: field.collapsedHistoryFraction,
				omittedMassBound: field.omittedMassBound,
				diagnostics: Object.freeze({
					operatorFallbackSources: diagnostics.operatorFallbackSources,
					maxResidual: diagnostics.maxResidual,
					minPhysicalValue: diagnostics.minPhysicalValue,
					negativePhysicalThreshold: diagnostics.negativePhysicalThreshold,
					hasNegativePublishedTotal: diagnostics.hasNegativePublishedTotal,
					maxInheritedCountFraction: diagnostics.maxInheritedCountFraction,
				}),
				...(field.daylight ? { daylight: field.daylight } : {}),
			} as const;

			const pathLabels = input.pathLabels ?? {};
			const retainedGraph = {
				pathLabels,
				cellIds: field.cellIds,
				retained,
				baseSourceSummaries,
				residualValues,
				fieldTemplate,
				statistics: statsNow,
				reconstruction,
				baseSources,
				ws6Design: input.ws6Design,
			};
			const seen = nothingSeen();
			const retainedGraphBytes = yield* plainDataAccountedSteps(retainedGraph, seen);
			const uStoreOutcome = input.uStoreOutcome ?? null;
			const chargedBytes = retainedGraphBytes + (uStoreOutcome?.bytes ?? 0) + 256;
			// Exact shared bytes between the captured `field` and `retainedGraph`.
			const retainedFieldBytes = yield* sharedFieldBytesSteps(field, seen);

			// Admission dry-runs eviction through the shared WS5 capacity, so idle
			// entries can pay for the new one without destroying an existing cache
			// entry when admission is refused. Entries referenced by a live
			// generation stay pinned until it releases.
			const admission = capacity.admitTimeline(RELIGHT_RETENTION_OWNER, [
				{
					name: 'retention',
					bytes: { gpu: 0, cpu: chargedBytes },
					residencyClass: 'reproducible-cache',
				},
			]);
			if (!admission.ok) {
				state.capacityRefusals += 1;
				return { ok: false, reason: 'capacity-admission-refused' };
			}
			// Without them the light is still good: whoever wants it builds its receivers.
			const parts = input.receivers ? (receiverChargeParts(input.receivers.mesh) ?? []) : [];
			const holds = parts.length
				? holdAllShared(capacity, parts, RELIGHT_RETENTION_OWNER, 'reproducible-cache')
				: null;
			const heldBytes = holds?.reduce((sum, hold) => sum + hold.bytes(), 0) ?? 0;
			const id = `relight:${++state.serial}`;
			const cacheId = `${RELIGHT_RETENTION_OWNER}:${id}`;
			const entry: InternalEntry = {
				id,
				transportKey: context.transportKey,
				fingerprint: context.fingerprint,
				worldKey: context.worldKey,
				geometryKey: context.geometryKey,
				...(context.partitionRefinement
					? { partitionRefinement: context.partitionRefinement }
					: {}),
				topK: context.topK,
				retainedChannels,
				residualSources,
				orderedSourceIds: sourceIds,
				pathLabels,
				...(context.randomization ? { randomization: context.randomization } : {}),
				baseSources,
				retainedBytes: chargedBytes,
				retainedFieldBytes,
				recomputeCostMs: Math.max(0, input.recomputeCostMs),
				replicates: context.replicates,
				rootsPerReplicate: context.rootsPerReplicate,
				dimension: density,
				cellIds: field.cellIds,
				retained,
				residualValues,
				fieldTemplate,
				baseSourceSummaries,
				statistics: statsNow,
				reconstruction,
				uStoreOutcome,
				...(input.ws6Design ? { ws6Design: input.ws6Design } : {}),
				...(holds ? { receivers: input.receivers! } : {}),
				live: true,
				pinCount: 0,
				generationIds: new Set(),
				lease: admission.lease,
				holds: holds ?? [],
				cacheId,
				retainedGraph,
			};
			late?.hold();
			state.entries.set(id, entry);
			state.currentKey = context.transportKey;
			state.stores += 1;
			state.lastGainClassification = sourceIds.map((sourceId) => [sourceId, 1] as const);
			capacity.registerCache({
				id: cacheId,
				owner: RELIGHT_RETENTION_OWNER,
				bytes: { gpu: 0, cpu: chargedBytes + heldBytes },
				recomputeCostMs: entry.recomputeCostMs,
				isPinned: () => entry.live && (entry.pinCount > 0 || entry.generationIds.size > 0),
				evict: () => {
					if (!entry.live) return;
					// Capacity already removed this cache id from its registry.
					entry.live = false;
					state.entries.delete(entry.id);
					forget(state, entry);
					freeMemory(entry);
					entry.receivers?.drop();
					state.evictions += 1;
					state.releases += 1;
				},
			});
			// Of the same transport only the last answers.
			for (const other of state.entries.values())
				if (other !== entry && other.transportKey === entry.transportKey) forget(state, other);
			use(state, entry);
			return { ok: true, entry };
		},
		/**
		 * Exact shared-byte overlap between a specific `field` (captured or
		 * recombined) and a live retained entry's accounted graph. Returns 0
		 * when the entry is no longer live or leased.
		 */
		sharedFieldBytes(entryId: string, field: ReconstructedReceiverField): number {
			return drainSteps(this.sharedFieldBytesSteps(entryId, field));
		},
		*sharedFieldBytesSteps(
			entryId: string,
			field: ReconstructedReceiverField,
		): Generator<void, number, void> {
			const entry = state.entries.get(entryId);
			if (!entry || !entry.live || !entry.lease || entry.lease.released()) return 0;
			const seen = nothingSeen();
			yield* plainDataAccountedSteps(entry.retainedGraph, seen);
			return yield* sharedFieldBytesSteps(field, seen);
		},
		/**
		 * Pin a live retained entry across the producer→install handoff so the
		 * generation can attach before the entry becomes evictable. Returns false
		 * when the entry is no longer live; the caller must then charge the full
		 * field in the generation (no shared-byte deduction).
		 */
		pinEntry(entryId: string): boolean {
			const entry = state.entries.get(entryId);
			if (!entry || !entry.live || !entry.lease || entry.lease.released()) return false;
			entry.pinCount += 1;
			return true;
		},
		unpinEntry(entryId: string): void {
			const entry = state.entries.get(entryId);
			if (!entry) return;
			entry.pinCount = Math.max(0, entry.pinCount - 1);
			if (idle(state, entry)) releaseEntry(state, entry);
		},
		/**
		 * Bind a live generation to a retained entry so the shared arrays stay
		 * charged by the entry and cannot be evicted while the generation lives.
		 * The caller must hold a pin across this call and install.
		 */
		attachGeneration(entryId: string, generationId: string): boolean {
			const entry = state.entries.get(entryId);
			if (!entry || !entry.live) return false;
			entry.generationIds.add(generationId);
			return true;
		},
		/**
		 * Detach a released generation. An old entry left behind by a transport
		 * change is released once its last generation reference goes away.
		 */
		detachGeneration(generationId: string): void {
			for (const entry of [...state.entries.values()]) {
				if (!entry.generationIds.delete(generationId)) continue;
				if (entry.live && idle(state, entry)) releaseEntry(state, entry);
			}
		},
		/** Release every retained entry (worker dispose). */
		releaseAll(): number {
			let count = 0;
			for (const entry of [...state.entries.values()]) {
				if (!entry.live) continue;
				if (entry.generationIds.size > 0 || entry.pinCount > 0) {
					// Keep pinned entries until their producer/generation releases; mark
					// them inactive so detach releases them after the last reference.
					forget(state, entry);
					continue;
				}
				releaseEntry(state, entry);
				count += 1;
			}
			return count;
		},
		/** Last-used recompute cost updated from a measured trace. */
		updateRecomputeCost(entryId: string, recomputeCostMs: number): void {
			const entry = state.entries.get(entryId);
			if (!entry || !Number.isFinite(recomputeCostMs)) return;
			entry.recomputeCostMs = Math.max(0, recomputeCostMs);
			capacity.touchCache(entry.cacheId, entry.recomputeCostMs);
		},
	} as const;
}

export type RecombineRetainedResult =
	| {
			readonly ok: true;
			readonly field: ReconstructedReceiverField;
			readonly minCombinedValue: number;
			/** Its light, where that is still on the GPU: the caller holds it once. */
			readonly late: LateSolve | null;
	  }
	| { readonly ok: false; readonly reason: string };

/** Kept light under new gains, without any of it being read here. `null` when it is here already. */
async function regainedOf(
	late: LateLight,
	{ retained }: Pick<RetainedRelightEntry, 'retained'>,
	gains: ReadonlyMap<string, number>,
) {
	const solve = lateSolveFrom(late);
	const light = solve && (await solve.light.regained(Object.fromEntries(gains)));
	if (!light) return null;
	const own = regainedSolveOf(solve, light);
	return {
		late: own,
		letGo: () => own.letGo(),
		/** A bound: every source has its least at some cell, and gains are not negative. */
		least: retained.sources.reduce(
			(sum, { sourceId }) =>
				sum +
				gains.get(sourceId)! *
					light.pages
						.get(sourceId)!
						.checks.slice(0, 3)
						.reduce((min, { minValue }) => Math.min(min, minValue), 0),
			0,
		),
		sourceOf: (source: PackedSource, factor: number): PackedSource => {
			const { values: _, ...plain } = Object.getOwnPropertyDescriptors(source);
			return withLate(
				{
					...(Object.defineProperties({}, plain) as Omit<PackedSource, 'values'>),
					gainFactor: source.gainFactor * factor,
				},
				own,
				{ values: () => source.values },
			);
		},
		packedOf: (plain: Omit<PackedField, 'combined'>): PackedField =>
			withLate(plain, own, {
				combined: onceMade(() => {
					const sum = new Float64Array(plain.cellIds.length * plain.dimension);
					for (const { values, gainFactor } of plain.sources)
						for (let k = 0; k < sum.length; k++) sum[k]! += values[k]! * gainFactor;
					return sum;
				}),
			}),
		daylightOf: (daylight: FieldDaylight): FieldDaylight => ({
			...daylight,
			sources: daylight.sources.map((entry) =>
				withLate({ source: entry.source }, own, {
					irradiance: () => entry.irradiance,
					shown: () => entry.shown,
				}),
			),
		}),
	};
}

/**
 * Recombine a retained field for the classified gains. Transport is not
 * re-run and no per-source base arrays are copied; only the new combined
 * values and summary records are allocated. Signed linear values are preserved; material response stays in
 * the RHS/readback stage and is applied once.
 */
export async function recombineRetainedField(
	entry: RetainedRelightEntry,
	gains: Readonly<Record<string, number>>,
	options: {
		readonly shouldStop?: () => boolean;
		readonly yieldQuantum?: () => Promise<void>;
		readonly yieldEvery?: number;
	} = {},
): Promise<RecombineRetainedResult> {
	const factors = new Map<string, number>();
	for (const id of entry.orderedSourceIds) {
		const gain = gains[id];
		if (gain === undefined) return { ok: false, reason: 'missing-gain' };
		// Relative multiplier against the retained capture: valuesBase already
		// includes the frozen reconstruction factor at capture gain, so no second
		// division by `baseGain` is permitted.
		if (!Number.isFinite(gain) || gain < 0) return { ok: false, reason: 'invalid-gain' };
		factors.set(id, gain);
	}
	for (const id of entry.residualSources) {
		const factor = factors.get(id) ?? 0;
		if (factor !== 1) return { ok: false, reason: 'residual-source-gain-edit' };
	}
	const density = entry.dimension;
	const yieldEvery = Math.max(1, options.yieldEvery ?? 512);
	const late = lateOf(entry.retained.sources[0]);
	// Light that is on the GPU gets its new gains there. Else it comes here once.
	const regained = late && !entry.residualValues ? await regainedOf(late, entry, factors) : null;
	if (options.shouldStop?.()) {
		regained?.letGo();
		return { ok: false, reason: 'cancelled' };
	}
	if (late && !regained && !(await late.fill())) return { ok: false, reason: 'light-lost' };
	const { areas } = entry.retained;
	const combined = regained
		? null
		: entry.residualValues
			? entry.residualValues.slice()
			: new Float64Array(entry.cellIds.length * density);
	const packedSources: PackedSource[] = [];
	for (const source of entry.retained.sources) {
		const factor = factors.get(source.sourceId)!;
		packedSources.push(
			regained
				? regained.sourceOf(source, factor)
				: { ...source, gainFactor: source.gainFactor * factor },
		);
		if (!combined || factor === 0) continue;
		for (let k = 0; k < combined.length; k++) {
			if (k > 0 && k % (yieldEvery * density) === 0) {
				if (options.shouldStop?.()) return { ok: false, reason: 'cancelled' };
				await options.yieldQuantum?.();
			}
			combined[k]! += source.values[k]! * factor;
		}
		if (options.shouldStop?.()) return { ok: false, reason: 'cancelled' };
	}
	const minimum = combined
		? combined.reduce((min, value) => Math.min(min, value), Number.POSITIVE_INFINITY)
		: regained!.least;
	const minCombinedValue = Number.isFinite(minimum) ? minimum : 0;
	const sources: Record<string, ReconstructedReceiverField['sources'][string]> = {};
	for (const sourceId of entry.retainedChannels) {
		const stored = entry.baseSourceSummaries[sourceId]!;
		const factor = factors.get(sourceId)!;
		sources[sourceId] = Object.freeze({
			baseGain: stored.baseGain,
			roots: stored.roots,
			gainFactor: stored.gainFactor * factor,
			totalFluxBase: stored.totalFluxBase,
			totalFluxReconstructed: Object.freeze(
				stored.totalFluxBase.map((value) => value * stored.gainFactor * factor),
			),
			conservationRelativeError: stored.conservationRelativeError,
			bandwidthRadiusMByCell: packedRadii(
				entry.cellIds,
				packedSources.find((source) => source.sourceId === sourceId)!.radii,
			),
		});
	}
	const template = entry.fieldTemplate;
	const field = Object.freeze({
		contract: 'g4-reconstructed-receiver-field/v1' as const,
		status: template.status,
		method: template.method,
		effectiveMethodBySource: template.effectiveMethodBySource,
		basisKey: template.basisKey,
		dimension: density,
		channelSignedness: template.channelSignedness,
		channelUnits: template.channelUnits,
		cellIds: entry.cellIds,
		cells: packedCells(
			combined
				? { cellIds: entry.cellIds, dimension: density, areas, combined, sources: packedSources }
				: regained!.packedOf({
						cellIds: entry.cellIds,
						dimension: density,
						areas,
						sources: packedSources,
					}),
		),
		sources: Object.freeze(sources),
		collapsedHistoryFraction: template.collapsedHistoryFraction,
		omittedMassBound: template.omittedMassBound,
		diagnostics: Object.freeze({
			operatorFallbackSources: template.diagnostics.operatorFallbackSources,
			maxResidual: template.diagnostics.maxResidual,
			minPhysicalValue: Math.min(template.diagnostics.minPhysicalValue, minCombinedValue),
			negativePhysicalThreshold: template.diagnostics.negativePhysicalThreshold,
			hasNegativePublishedTotal:
				template.diagnostics.hasNegativePublishedTotal || minCombinedValue < 0,
			maxInheritedCountFraction: template.diagnostics.maxInheritedCountFraction,
		}),
		...(template.daylight
			? { daylight: regained ? regained.daylightOf(template.daylight) : template.daylight }
			: {}),
	}) as ReconstructedReceiverField;
	return { ok: true, field, minCombinedValue, late: regained?.late ?? null };
}
