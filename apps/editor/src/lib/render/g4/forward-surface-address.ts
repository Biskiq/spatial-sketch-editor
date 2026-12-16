/**
 * G4 Stage 2a · Forward transport types, V1 hit -> SurfaceAddress adapter,
 * incident payload construction and rect-emitter endpoint ordering.
 */
import type { FogVolume } from '@portfolio/project-model/units';
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import { intersectEmitter, tangentFrame, type RectEmitter } from '../emitters/sampling';
import type { OpticalScene } from '../optics/scene';
import type { OpticalHit, SurfaceShading } from '../optics/types';
import { luminance } from '../transport/context';
import { LAMBDA_PDF } from '../transport/spectrum';
import type { Weather } from '../weather/clouds';
import { G4_IDENTITY_VERSION, cross3, dot3 } from './contract';
import type { AcceptedDomain, SurfaceAddress } from './domain';
import type { SceneAperture } from './forward-aperture';
import type { OpaqueProposalMode } from './forward-scattering';
import type { AdmittedForwardSource } from './forward-source-admission';
import type {
	ClosedRootRecord,
	ExclusiveLedgerReport,
	HistoryNode,
	MediumStackEntry,
	RootHistoryInput,
	RootSinkEvent,
} from './incident-history';
import { EMPTY_PREFIX_FLAGS, advancePrefixFlags } from './path';
import type { ForwardMediumEntry } from './forward-scattering';
import type { ForwardEmissionSample } from './forward-emission';
import type { RootRandomStream } from './forward-rng';
import type { From } from '../transport/context';
import {
	normalizeFullDomainSample,
	type PowerChannelBasis,
	type SinkPayload,
	type SpectralMeasureTag,
} from './incident-quantity';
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
};

export const DEFAULT_FORWARD_LIMITS: ForwardTransportLimits = Object.freeze({
	maxBounces: 32,
	maxTrianglesPerRoot: 1_000_000,
	rouletteStartBounce: 4,
	allowBoundedTruncation: false,
});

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
	readonly resolveSurfaceAddress?: (hit: OpticalHit) => {
		readonly address: SurfaceAddress;
		readonly domainKey?: string;
	} | null;
	readonly spectral: ForwardSpectralConfig;
	readonly opaqueProposalMode?: OpaqueProposalMode;
	readonly proposalId?: string;
	readonly limits?: Partial<ForwardTransportLimits>;
	readonly unitConversion?: QualifiedUnitConversion;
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
};

export type ForwardRootTraceResult = {
	readonly rawHistory: RootHistoryInput;
	readonly closedRoot: ClosedRootRecord | null;
	readonly admissionIssues: readonly { readonly code: string; readonly message: string }[];
	readonly sensorPower: number;
	readonly exclusiveLedger: ExclusiveLedgerReport;
	readonly stats: ForwardRootStats;
	readonly labels: readonly string[];
};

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

/** Build the Stage 1 SinkPayload for one eligible incident arrival. */
export function buildIncidentPayload(
	spectral: ForwardSpectralConfig,
	throughput: Rgb,
	lambdaNm: number | null,
	splitAncestry: readonly number[],
): SinkPayload {
	if (spectral.mode === 'rgb-control') {
		const linearRgb: Rgb = [
			Math.max(0, throughput[0]),
			Math.max(0, throughput[1]),
			Math.max(0, throughput[2]),
		];
		return spectral.powerBasis
			? {
					kind: 'rgb-control',
					workingBasis: 'linear-rec709',
					linearRgb,
					power: { value: luminance(linearRgb), basis: spectral.powerBasis },
				}
			: { kind: 'rgb-control', workingBasis: 'linear-rec709', linearRgb };
	}
	const norm = normalizeFullDomainSample(
		{
			kind: 'unweighted-conditional',
			wavelengthNm: lambdaNm!,
			lane: 0,
			splitAncestry,
			conditionalIntegrand: Math.max(0, throughput[0]),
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

export const rgbPower = (rgb: Rgb, lambdaNm: number | null): number =>
	lambdaNm === null ? Math.max(0, luminance(rgb)) : Math.max(0, rgb[0]);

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
};
