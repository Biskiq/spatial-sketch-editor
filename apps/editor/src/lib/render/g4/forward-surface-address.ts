/**
 * G4 Stage 2a · Forward transport types, producer identity binding, V1 hit ->
 * SurfaceAddress adapter, independent-power payload builder and walk helpers.
 */
import type { FogVolume } from '@portfolio/project-model/units';
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import { intersectEmitter, tangentFrame, type RectEmitter } from '../emitters/sampling';
import type { OpticalScene } from '../optics/scene';
import type { OpticalHit, SurfaceShading } from '../optics/types';
import { luminance, type From } from '../transport/context';
import { LAMBDA_PDF } from '../transport/spectrum';
import type { Weather } from '../weather/clouds';
import { G4_IDENTITY_VERSION, cross3, dot3 } from './contract';
import type { AcceptedDomain, SurfaceAddress } from './domain';
import type { SceneAperture } from './forward-aperture';
import type { ForwardEmissionSample } from './forward-emission';
import type { RootRandomStream } from './forward-rng';
import type { ForwardMediumEntry, OpaqueProposalMode } from './forward-scattering';
import type { AdmittedForwardSource } from './forward-source-admission';
import type {
	ClosedRootRecord,
	ExclusiveLedgerReport,
	HistoryNode,
	MediumStackEntry,
	RootHistoryInput,
	RootSinkEvent,
} from './incident-history';
import {
	normalizeFullDomainSample,
	type PowerChannelBasis,
	type SinkPayload,
	type SpectralMeasureTag,
} from './incident-quantity';
import { EMPTY_PREFIX_FLAGS, advancePrefixFlags } from './path';
import type { SamplingPlan } from './sampling-plan';
import type { QualifiedUnitConversion } from './units';

export type ForwardSpectralConfig =
	| {
			readonly mode: 'rgb-control';
			readonly powerBasis?: PowerChannelBasis;
	  }
	| {
			readonly mode: 'full-domain-sampling';
			readonly spectralBasisId: string;
			readonly measureTag: SpectralMeasureTag;
	  };

export type ForwardTransportLimits = {
	readonly maxBounces: number;
	readonly maxTrianglesPerRoot: number;
	readonly rouletteStartBounce: number;
	readonly allowBoundedTruncation: boolean;
	readonly maxMediumProbeSteps: number;
};

export const DEFAULT_FORWARD_LIMITS: ForwardTransportLimits = Object.freeze({
	maxBounces: 32,
	maxTrianglesPerRoot: 1_000_000,
	rouletteStartBounce: 4,
	allowBoundedTruncation: false,
	maxMediumProbeSteps: 256,
});

export type ResolvedReceiverAddress =
	| { readonly kind?: 'address'; readonly address: SurfaceAddress; readonly domainKey?: string }
	| { readonly kind: 'excluded'; readonly reason?: string }
	| { readonly kind: 'unresolved'; readonly reason: string };

export type ForwardTransportContext = {
	readonly scene: OpticalScene;
	readonly domain: AcceptedDomain;
	readonly plan: SamplingPlan;
	readonly source: AdmittedForwardSource;
	readonly aperture: SceneAperture;
	readonly shading: ReadonlyMap<string, SurfaceShading>;
	readonly rectEmitters?: readonly RectEmitter[];
	readonly fog?: readonly FogVolume[];
	readonly weather?: Weather;
	readonly coverageRevision: string;
	readonly expectedPartitionGeneration?: string;
	readonly expectedPhysicalRecipeKey?: string;
	readonly expectedSamplingRecipeKey?: string;
	readonly resolveSurfaceAddress?: (hit: OpticalHit) => ResolvedReceiverAddress | null;
	readonly spectral: ForwardSpectralConfig;
	readonly opaqueProposalMode?: OpaqueProposalMode;
	readonly proposalId?: string;
	readonly limits?: Partial<ForwardTransportLimits>;
	readonly unitConversion?: QualifiedUnitConversion;
};

export type ExclusiveEnergyBreakdown = {
	readonly launchPower: number;
	readonly diffuseTerminatedPower: number;
	readonly absorbedPower: number;
	readonly escapedPower: number;
	readonly interceptedPower: number;
	readonly omittedMassBound: number;
	readonly rouletteResidual: number;
	readonly passivityExcess: number;
	readonly nonPassiveEvents: number;
};

export type ForwardRootStats = {
	readonly queries: number;
	readonly triangles: number;
	readonly bounces: number;
	readonly deposits: number;
	readonly coincident: number;
	readonly rouletteKills: number;
	readonly truncated: boolean;
	readonly unresolved: boolean;
	readonly unresolvedReason: string | null;
	readonly nonPassiveEvents: number;
};

export type ForwardRootTraceResult = {
	readonly rawHistory: RootHistoryInput;
	readonly closedRoot: ClosedRootRecord | null;
	readonly admissionIssues: readonly { readonly code: string; readonly message: string }[];
	readonly sensorPower: number;
	readonly exclusiveLedger: ExclusiveLedgerReport;
	readonly exclusiveBreakdown: ExclusiveEnergyBreakdown;
	readonly stats: ForwardRootStats;
	readonly labels: readonly string[];
};

export type ProducerBindingCheck =
	| { readonly ok: true; readonly proposalId: string }
	| { readonly ok: false; readonly reason: string; readonly message: string };

function sourceHasIndependentPower(source: AdmittedForwardSource): boolean {
	if (source.kind === 'rect' || source.kind === 'disc') return source.radiancePower !== null;
	if (source.kind === 'point') return source.intensityPower !== null;
	if (source.kind === 'distant') return source.irradiancePower !== null;
	if (source.kind === 'sky') return source.radiancePower !== null;
	return source.hasIndependentPower;
}

/**
 * Bind actual source, stored gain, snapshot, physical/sampling recipe,
 * proposal, spectral units and sampling law to `SamplingPlan` BEFORE tracing.
 */
export function validateForwardProducerBinding(
	ctx: ForwardTransportContext,
	replicateId: string,
	firstOrdinal: number,
	count: number,
): ProducerBindingCheck {
	const spec = ctx.plan.getSpec();
	if (ctx.source.sourceId !== spec.sourceId) {
		return {
			ok: false,
			reason: 'source-id-mismatch',
			message: `Admitted source "${ctx.source.sourceId}" disagrees with SamplingPlan sourceId "${spec.sourceId}".`,
		};
	}
	if (Math.abs(ctx.source.storedGain - spec.baseGain) > 1e-12 * Math.max(1, spec.baseGain)) {
		return {
			ok: false,
			reason: 'stored-gain-mismatch',
			message: `Admitted source storedGain ${ctx.source.storedGain} disagrees with SamplingPlan baseGain ${spec.baseGain}.`,
		};
	}
	if (ctx.domain.snapshotKey !== spec.snapshotKey) {
		return {
			ok: false,
			reason: 'snapshot-mismatch',
			message: 'AcceptedDomain snapshotKey disagrees with SamplingPlan snapshotKey.',
		};
	}
	if (
		ctx.expectedPhysicalRecipeKey !== undefined &&
		spec.physicalRecipeKey !== ctx.expectedPhysicalRecipeKey
	) {
		return {
			ok: false,
			reason: 'physical-recipe-mismatch',
			message: `Expected physicalRecipeKey "${ctx.expectedPhysicalRecipeKey}", got "${spec.physicalRecipeKey}".`,
		};
	}
	if (
		ctx.expectedSamplingRecipeKey !== undefined &&
		spec.samplingRecipeKey !== ctx.expectedSamplingRecipeKey
	) {
		return {
			ok: false,
			reason: 'sampling-recipe-mismatch',
			message: `Expected samplingRecipeKey "${ctx.expectedSamplingRecipeKey}", got "${spec.samplingRecipeKey}".`,
		};
	}
	const proposalId = ctx.proposalId ?? spec.proposalKeys[0]!;
	if (!spec.proposalKeys.includes(proposalId)) {
		return {
			ok: false,
			reason: 'unknown-proposal-id',
			message: `Proposal "${proposalId}" is not declared in SamplingPlan proposalKeys.`,
		};
	}
	const planned = ctx.plan.isIntervalPlanned(replicateId, firstOrdinal, count);
	if (!planned.ok) {
		return {
			ok: false,
			reason: planned.issues[0]?.code ?? 'interval-outside-plan',
			message: planned.issues[0]?.message ?? 'Requested range is not planned.',
		};
	}
	if (planned.value.samplingLaw.kind !== 'iid') {
		return {
			ok: false,
			reason: 'unsupported-sampling-law',
			message: `Stage 2a forward producer supports only iid sampling laws; refused "${planned.value.samplingLaw.kind}".`,
		};
	}
	if (ctx.spectral.mode === 'rgb-control') {
		if (spec.units.spectral.kind !== 'rgb') {
			return {
				ok: false,
				reason: 'spectral-mode-mismatch',
				message: `rgb-control producer requires rgb SamplingPlan units, got "${spec.units.spectral.kind}".`,
			};
		}
		if (ctx.spectral.powerBasis !== undefined && !sourceHasIndependentPower(ctx.source)) {
			return {
				ok: false,
				reason: 'missing-independent-source-power',
				message:
					'Cannot emit a power channel from rgb-control without explicit independent source power; never infer watts from RGB luminance.',
			};
		}
	} else {
		if (spec.units.spectral.kind !== 'coupled-spectral') {
			return {
				ok: false,
				reason: 'spectral-mode-mismatch',
				message: `full-domain-sampling requires coupled-spectral SamplingPlan units, got "${spec.units.spectral.kind}".`,
			};
		}
		if (spec.spectralSampling?.kind !== 'full-domain-sampling') {
			return {
				ok: false,
				reason: 'spectral-sampling-mismatch',
				message: 'SamplingPlan spectralSampling must declare full-domain-sampling.',
			};
		}
	}
	return { ok: true, proposalId };
}

/**
 * Default adapter mapping a V1 `OpticalHit` to a Stage 1 `SurfaceAddress`
 * using triangle-barycentric coordinates and parity-matched orthonormal frame.
 */
export function surfaceAddressFromOpticalHit(
	hit: OpticalHit,
	coverageRevision: string,
	options: {
		readonly component?: string;
		readonly activeRange?: number;
		readonly chart?: SurfaceAddress['chart'];
	} = {},
): SurfaceAddress {
	const ng: Vec3 = [hit.normal[0], hit.normal[1], hit.normal[2]];
	const ns: Vec3 = [hit.shading.normal[0], hit.shading.normal[1], hit.shading.normal[2]];
	const [t, bRight] = tangentFrame(ng);
	const parity: 1 | -1 = hit.windingParity === -1 ? -1 : 1;
	const bitangent: Vec3 =
		parity === 1 ? [bRight[0], bRight[1], bRight[2]] : [-bRight[0], -bRight[1], -bRight[2]];
	const check = dot3(cross3(t, bitangent), ng);
	const fixedBitangent: Vec3 =
		check * parity >= 0 ? bitangent : [-bitangent[0], -bitangent[1], -bitangent[2]];
	return {
		identityVersion: G4_IDENTITY_VERSION,
		occurrencePath: hit.instancePath,
		meshRevision: hit.meshRevision,
		activeRange: options.activeRange ?? hit.materialIndex,
		group: hit.groupIndex,
		triangle: hit.sourceTriangle,
		side: hit.side,
		component: options.component ?? 'c0',
		chart: options.chart ?? {
			kind: 'triangle-barycentric',
			barycentric: [hit.barycentric[0], hit.barycentric[1], hit.barycentric[2]],
		},
		position: [hit.position[0], hit.position[1], hit.position[2]],
		geometricNormal: ng,
		shadingNormal: ns,
		frame: { normal: ng, tangent: t, bitangent: fixedBitangent },
		parity,
		coverageRevision,
	};
}

/**
 * Build the Stage 1 SinkPayload for one eligible incident arrival.
 * Never infers calibrated power from working RGB luminance.
 */
export function buildIncidentPayload(
	spectral: ForwardSpectralConfig,
	throughput: Rgb,
	scalarPower: number | null,
	lambdaNm: number | null,
	splitAncestry: readonly number[],
): SinkPayload {
	if (spectral.mode === 'rgb-control') {
		const linearRgb: Rgb = [
			Math.max(0, throughput[0]),
			Math.max(0, throughput[1]),
			Math.max(0, throughput[2]),
		];
		return spectral.powerBasis && scalarPower !== null
			? {
					kind: 'rgb-control',
					workingBasis: 'linear-rec709',
					linearRgb,
					power: { value: Math.max(0, scalarPower), basis: spectral.powerBasis },
				}
			: { kind: 'rgb-control', workingBasis: 'linear-rec709', linearRgb };
	}
	const norm = normalizeFullDomainSample(
		{
			kind: 'unweighted-conditional',
			wavelengthNm: lambdaNm!,
			lane: 0,
			splitAncestry,
			conditionalIntegrand: Math.max(0, scalarPower ?? throughput[0]),
		},
		LAMBDA_PDF,
	);
	if (!norm.ok) {
		throw new Error(
			`Failed to normalize spectral sample: ${norm.issues.map((i) => i.code).join(',')}`,
		);
	}
	return {
		kind: 'spectral-contribution',
		spectralBasisId: spectral.spectralBasisId,
		measureTag: spectral.measureTag,
		normalizationLaw: norm.value.normalizationLaw,
		lanes: norm.value.lanes,
	};
}

/** Return nearest rect-emitter distance strictly closer than `far`, or null. */
export function nearestRectEmitterHit(
	rectEmitters: readonly RectEmitter[],
	origin: Vec3,
	direction: Vec3,
	far: number,
): number | null {
	let best = far;
	let found = false;
	for (const rect of rectEmitters) {
		const hit = intersectEmitter(rect, origin, direction);
		if (hit && hit.distance < best) {
			best = hit.distance;
			found = true;
		}
	}
	return found ? best : null;
}

export type MutableWalkNode = {
	historyId: string;
	parentHistoryId: string | null;
	lane: number;
	splitAncestry: number[];
	expectedChildCount: number;
	bounce: number;
	event: HistoryNode['event'];
	sheetBreaksExchange?: boolean;
	measure: 'mass' | 'density';
	mediumStack: MediumStackEntry[];
	throughput: Rgb;
	prefixFlags: typeof EMPTY_PREFIX_FLAGS;
	status: HistoryNode['status'];
	outcome: HistoryNode['outcome'];
};

export const toLedgerStack = (stack: readonly ForwardMediumEntry[]): MediumStackEntry[] =>
	stack.map((e) => ({ occurrencePath: e.occurrencePath, mediumKey: e.medium.key }));

export const fallbackRelativePower = (rgb: Rgb): number => Math.max(0, luminance(rgb));

export function appendChildWalkNode(
	mNodes: MutableWalkNode[],
	currentNode: MutableWalkNode,
	flags: typeof EMPTY_PREFIX_FLAGS,
	stack: readonly ForwardMediumEntry[],
	throughput: Rgb,
	event: HistoryNode['event'],
	measure: 'mass' | 'density',
	sheetBreaksExchange?: boolean,
): { readonly node: MutableWalkNode; readonly flags: typeof EMPTY_PREFIX_FLAGS } {
	const nextFlags = advancePrefixFlags(flags, event, { sheetBreaksExchange });
	currentNode.status = 'continuing';
	currentNode.outcome = null;
	currentNode.expectedChildCount = 1;
	const child: MutableWalkNode = {
		historyId: `h${mNodes.length}`,
		parentHistoryId: currentNode.historyId,
		lane: 0,
		splitAncestry: [...currentNode.splitAncestry, 0],
		expectedChildCount: 0,
		bounce: currentNode.bounce + 1,
		event,
		...(sheetBreaksExchange !== undefined ? { sheetBreaksExchange } : {}),
		measure,
		mediumStack: toLedgerStack(stack),
		throughput: [throughput[0], throughput[1], throughput[2]],
		prefixFlags: nextFlags,
		status: 'terminal',
		outcome: 'absorbed',
	};
	mNodes.push(child);
	return { node: child, flags: nextFlags };
}

export function appendNoDepositSink(
	sinks: RootSinkEvent[],
	currentNode: MutableWalkNode,
	eventId: string,
	outcome: 'miss' | 'escape' | 'absorbed' | 'intercepted' | 'truncated' | 'unresolved',
	diagnostic?: string,
	omitted?: number,
): void {
	currentNode.status = 'terminal';
	currentNode.outcome = outcome;
	currentNode.expectedChildCount = 0;
	sinks.push({
		eventId,
		historyId: currentNode.historyId,
		payload: {
			kind: 'no-deposit',
			outcome,
			...(diagnostic ? { diagnostic } : {}),
			...(omitted !== undefined ? { omittedMassBound: omitted } : {}),
		},
	});
}

export type ForwardWalkState = {
	readonly ctx: ForwardTransportContext;
	readonly limits: ForwardTransportLimits;
	readonly rng: RootRandomStream;
	readonly emission: ForwardEmissionSample;
	readonly lambdaNm: number | null;
	readonly spectralWeightScale: number;
	readonly launchPower: number;
	readonly labels: Set<string>;
	readonly mNodes: MutableWalkNode[];
	readonly sinks: RootSinkEvent[];
	currentNode: MutableWalkNode;
	stack: readonly ForwardMediumEntry[];
	flags: typeof EMPTY_PREFIX_FLAGS;
	throughput: Rgb;
	/** Independent scalar power (unweighted conditional integrand in spectral mode, or explicit power in rgb-control). */
	scalarPower: number | null;
	origin: Vec3;
	direction: Vec3;
	from: From | null;
	lastPath: string | null;
	appliedPointFalloff: boolean;
	nextEventSeq: number;
	queries: number;
	triangles: number;
	depositCount: number;
	coincidentCount: number;
	rouletteKills: number;
	truncated: boolean;
	unresolved: boolean;
	unresolvedReason: string | null;
	diffuseTerminatedPower: number;
	absorbedPower: number;
	escapedPower: number;
	interceptedPower: number;
	omittedMassBound: number;
	rouletteResidual: number;
	passivityExcess: number;
	nonPassiveEvents: number;
};
