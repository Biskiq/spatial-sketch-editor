/**
 * G4 Stage 2a · Forward transport types, producer identity binding, V1 hit ->
 * SurfaceAddress adapter, independent-power payload builder and walk helpers.
 */
import { ROULETTE_POWER } from './photon-records';
import type { FogVolume } from '@portfolio/project-model/units';
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import { intersectEmitter, type RectEmitter } from '../emitters/sampling';
import { drainSteps } from '../optics/cooperative';
import type { OpticalScene } from '../optics/scene';
import type { Interface, OpticalHit, SurfaceShading } from '../optics/types';
import { luminance, type From } from '../transport/context';
import type { Weather } from '../weather/clouds';
import { compareCodeUnits, encodeCanonicalTuple } from './contract';
import type { AcceptedDomain } from './domain';
import {
	admittedForwardSurfaceResolverDescriptor,
	type ForwardSurfaceResolver,
} from './forward-receiver-resolver';
export {
	surfaceAddressFromOpticalHit,
	type ResolvedReceiverAddress,
} from './forward-receiver-resolver';
import type { SceneAperture, SkyCasterGuide } from './forward-aperture';
import type { ForwardEmissionSample } from './forward-emission';
import {
	LAUNCH_GUIDE_PDF_FAMILY,
	isRegisteredLaunchGuide,
	type LaunchGuide,
	type LaunchTrace,
} from './launch-guide';
import type { PathBudget } from './path-budgets';
import type { RootRandomStream } from './forward-rng';
import type { ForwardMediumEntry, OpaqueProposalMode } from './forward-scattering';
import {
	isRegisteredAdmittedForwardSource,
	type AdmittedForwardSource,
} from './forward-source-admission';
import type {
	ClosedRootRecord,
	ExclusiveLedgerReport,
	HistoryNode,
	MediumStackEntry,
	RootHistoryInput,
	RootSinkEvent,
} from './incident-history';
import {
	type PowerChannelBasis,
	type SinkPayload,
	type SpectralMeasureTag,
} from './incident-quantity';
import { digest128Steps } from './measure-stage';
import { EMPTY_PREFIX_FLAGS, advancePrefixFlags } from './path';
import type { SamplingPlan } from './sampling-plan';
import type { QualifiedUnitConversion } from './units';
import { dispersive, SPECTRAL_BUNDLE_LANES, type SpectralLanes } from './wavelength-lanes';
import type { PlanarWalkDiagnosticEvent } from './planar-ownership';

export type ForwardSpectralConfig =
	| {
			readonly mode: 'rgb-control';
			readonly powerBasis?: PowerChannelBasis;
	  }
	| {
			readonly mode: 'hero-wavelength-bundle';
			/** Wavelengths carried by one path; one lane is plain single-wavelength sampling. */
			readonly laneCount: number;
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

/**
 * Most history nodes one root may hold. A path has one node per bounce; where its wavelengths
 * part, each goes on alone. There is room for two full paths and four nodes a wavelength: over
 * 131,072 sun paths of the exhibition the largest root held 34. A root that would need more draws
 * one of its waiting wavelengths to carry the rest (`wavelengthsShareRoom`), so none is cut off.
 */
export const rootNodeLimit = (maxBounces: number): number =>
	2 * (maxBounces + 1) + 4 * SPECTRAL_BUNDLE_LANES;

/** Whether a branch from `step` and another after it both fit whole into what is left of a root. */
export const wavelengthsShareRoom = (nodes: number, step: number, maxBounces: number): boolean =>
	nodes + 2 * (maxBounces - step + 1) <= rootNodeLimit(maxBounces);

/** Whether paths carry several wavelengths and the scene holds a solid that sends them apart. */
export function wavelengthsCanPart(run: {
	readonly scene: Pick<OpticalScene, 'occurrences'>;
	readonly spectral: ForwardSpectralConfig;
}): boolean {
	if (run.spectral.mode !== 'hero-wavelength-bundle' || run.spectral.laneCount < 2) return false;
	for (const { solid } of run.scene.occurrences.values())
		if (solid?.status === 'qualified' && dispersive(solid.medium)) return true;
	return false;
}

export const DEFAULT_FORWARD_LIMITS: ForwardTransportLimits = Object.freeze({
	maxBounces: 32,
	maxTrianglesPerRoot: 1_000_000,
	rouletteStartBounce: 4,
	allowBoundedTruncation: false,
	maxMediumProbeSteps: 256,
});

export type ForwardTransportContext = {
	readonly scene: OpticalScene;
	readonly domain: AcceptedDomain;
	readonly plan: SamplingPlan;
	readonly source: AdmittedForwardSource;
	readonly aperture: SceneAperture;
	/** Defensive caster-bounds sky-emission guide (WS1d/A7); absent on other sources. */
	readonly skyCasterGuide?: SkyCasterGuide | null;
	readonly shading: ReadonlyMap<string, SurfaceShading>;
	readonly rectEmitters?: readonly RectEmitter[];
	readonly fog?: readonly FogVolume[];
	readonly weather?: Weather;
	readonly coverageRevision: string;
	readonly expectedPartitionGeneration?: string;
	readonly resolveSurfaceAddress?: ForwardSurfaceResolver;
	readonly spectral: ForwardSpectralConfig;
	/**
	 * Flat rough sheets whose single-scattered light the receivers gather (`receiver-gather.ts`).
	 * This source's photons do not deposit on that path; they carry on past it.
	 */
	readonly gatheredSheets?: readonly string[];
	/** Receivers also gather that light after one broad reflection (`reflected-gather.ts`). */
	readonly gathersReflected?: boolean;
	/**
	 * Frozen `(sheetPath, solidPath)` planar words owned by the conditional planar integrator
	 * (`planar-integrator.ts`). The point tracer suppresses ONLY the exact
	 * `L -> sheet(T) -> solid(front T) -> [solid(back T) ->] opaque` incident deposit while
	 * retaining all reflections, internal bounces, and subsequent bounces in the point complement.
	 */
	readonly ownedPlanarWords?: readonly {
		readonly sheetPath: string | null;
		readonly solidPath: string;
	}[];
	readonly opaqueProposalMode?: OpaqueProposalMode;
	readonly proposalId?: string;
	/** Optional registered WS6 launch guide; its key enters the proposal identity. */
	readonly launchGuide?: LaunchGuide;
	/** Which roots aim at which box of the guide; they then draw numbers of their own. */
	readonly pathBudget?: PathBudget;
	/** Optional caster occurrence paths for first-caster attribution (pilots/audits). */
	readonly casterOccurrencePaths?: readonly string[];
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
	/** Conditional base/mixture PDFs for guided launches (pilots/audits only). */
	readonly launchTrace?: LaunchTrace;
	/** First actual caster occurrence hit on this root, independent of guide target. */
	readonly firstCasterOccurrencePath?: string;
	readonly closedRoot: ClosedRootRecord | null;
	readonly admissionIssues: readonly { readonly code: string; readonly message: string }[];
	readonly sensorPower: number;
	readonly exclusiveLedger: ExclusiveLedgerReport;
	readonly exclusiveBreakdown: ExclusiveEnergyBreakdown;
	readonly stats: ForwardRootStats;
	readonly labels: readonly string[];
};

export const FORWARD_PDF_FAMILY = 'g4-forward-transport/v1' as const;

export type ForwardProducerRecipe = {
	readonly physicalRecipeKey: string;
	readonly samplingRecipeKey: string;
	readonly proposalKey: string;
	readonly pdfFamily: typeof FORWARD_PDF_FAMILY;
};

function describeInterface(surface: Interface): unknown {
	if (surface.kind === 'opaque') return ['opaque'];
	if (surface.kind === 'thin-sheet') {
		return [
			'thin-sheet',
			surface.transmission,
			surface.sheetColour ?? null,
			surface.roughness ?? 0,
		];
	}
	if (surface.kind === 'dielectric') return ['dielectric', surface.medium.key];
	return ['unsupported', surface.reason];
}

function physicalSourceDescriptor(source: AdmittedForwardSource): unknown {
	if (source.kind === 'rect') {
		const { center, u, v } = source.emitter;
		return ['rect', center, u, v, source.radiance, source.radiancePower, source.shadow];
	}
	if (source.kind === 'disc') {
		const { center, normal, radius } = source.emitter;
		return ['disc', center, normal, radius, source.radiance, source.radiancePower, source.shadow];
	}
	if (source.kind === 'point') {
		const { light: l } = source;
		const cone = l.cone ? [l.cone.axis, l.cone.cosOuter, l.cone.cosInner] : null;
		const prof = l.profile
			? [l.profile.table, l.profile.peak, l.profile.integral, l.profile.axes, l.profile.digest]
			: null;
		return [
			'point',
			l.position,
			l.intensity,
			l.decay ?? 2,
			l.range ?? 0,
			l.shadow !== false,
			cone,
			prof,
			source.intensityPower,
		];
	}
	if (source.kind === 'distant') {
		return [
			'distant',
			source.cone.direction,
			source.cone.angularRadius,
			source.irradiance,
			source.irradiancePower,
			source.calibration,
			source.cloud,
		];
	}
	if (source.kind === 'sky') {
		return source.field.kind === 'uniform'
			? ['sky', 'uniform', source.field.radiance, source.field.radiancePower ?? null]
			: [
					'sky',
					'lat-long-grid',
					source.field.columns,
					source.field.rows,
					source.field.rgb,
					source.field.power ?? null,
				];
	}
	return [
		'emissive-mesh',
		source.occurrencePath,
		source.materialId,
		source.triangles.map((t) => [
			t.a,
			t.b,
			t.c,
			t.normal,
			t.area,
			t.radiance,
			t.radiancePower ?? null,
		]),
	];
}

/** These describe the whole scene, over a megabyte for a large one, and every plan and wave holds them. */
const recipeKey = (contract: string, parts: readonly unknown[]) =>
	`${contract}:${drainSteps(digest128Steps(encodeCanonicalTuple(parts)))}`;

/** What a scene holds changes only with its epoch, and every block of paths asks for it. */
const sceneKeys = new WeakMap<OpticalScene, { readonly epoch: unknown; readonly key: string }>();
function sceneKey(scene: OpticalScene): string {
	const epoch = scene.epoch();
	const known = sceneKeys.get(scene);
	if (epoch && known?.epoch === epoch) return known.key;
	const key = recipeKey(
		'g4-forward-scene/v1',
		[...scene.occurrences.entries()]
			.sort(([a], [b]) => compareCodeUnits(a, b))
			.map(([path, occ]) => [
				path,
				occ.mesh.data.key,
				occ.parity,
				[...occ.record.world],
				occ.materials.map((m) =>
					m
						? [
								m.id,
								m.drawableId ?? null,
								m.side,
								m.blockBothSides ?? false,
								describeInterface(m.surface),
							]
						: null,
				),
			]),
	);
	sceneKeys.set(scene, { epoch, key });
	return key;
}

function transportInputsDescriptor(input: {
	readonly scene: OpticalScene;
	readonly shading: ReadonlyMap<string, SurfaceShading>;
	readonly fog?: readonly FogVolume[];
	readonly weather?: Weather;
	readonly rectEmitters?: readonly RectEmitter[];
}): unknown {
	const shadingEntries = [...input.shading.entries()]
		.sort(([a], [b]) => compareCodeUnits(a, b))
		.map(([id, s]) => [
			id,
			s.rho,
			s.f0,
			s.roughness,
			s.metalness,
			s.anisotropy ?? null,
			s.clearcoat ?? null,
			s.clearcoatRoughness ?? null,
			s.sheen ?? null,
			s.sheenRoughness ?? null,
			s.ior ?? null,
			s.emission,
			[...s.labels],
		]);
	const fogEntries = (input.fog ?? []).map((f) => [
		f.id,
		f.center,
		f.halfSize,
		f.yaw,
		f.density,
		f.albedo,
		f.g,
	]);
	const weatherEntry = input.weather
		? [input.weather.layer, input.weather.bodies, input.weather.sky, input.weather.ground]
		: null;
	const rectEntries = (input.rectEmitters ?? []).map((r) => [r.center, r.u, r.v]);
	return [sceneKey(input.scene), shadingEntries, fogEntries, weatherEntry, rectEntries];
}

function sourceProposalFamily(source: AdmittedForwardSource): string {
	if (source.kind === 'rect') return 'rect-uniform-area-cosine';
	if (source.kind === 'disc') return 'disc-uniform-area-cosine';
	if (source.kind === 'point')
		return source.light.profile ? 'point-profile-table' : 'point-uniform-sphere';
	if (source.kind === 'distant')
		return source.cone.angularRadius > 0
			? 'distant-uniform-cone-aperture'
			: 'distant-delta-aperture';
	if (source.kind === 'sky') return 'sky-tabulated-aperture';
	return 'emissive-mesh-power-area-cdf';
}

/** Derive canonical physical, sampling and proposal keys from actual producer & transport inputs. */
export function deriveForwardProducerRecipe(input: {
	readonly source: AdmittedForwardSource;
	readonly aperture: SceneAperture;
	readonly skyCasterGuide?: SkyCasterGuide | null;
	readonly spectral: ForwardSpectralConfig;
	readonly scene: OpticalScene;
	readonly shading: ReadonlyMap<string, SurfaceShading>;
	readonly fog?: readonly FogVolume[];
	readonly weather?: Weather;
	readonly rectEmitters?: readonly RectEmitter[];
	readonly resolveSurfaceAddress?: ForwardSurfaceResolver;
	readonly opaqueProposalMode?: OpaqueProposalMode;
	readonly launchGuide?: LaunchGuide;
	readonly pathBudget?: PathBudget;
	readonly gatheredSheets?: readonly string[];
	readonly gathersReflected?: boolean;
	readonly ownedPlanarWords?: readonly {
		readonly sheetPath: string | null;
		readonly solidPath: string;
	}[];
	readonly limits?: Partial<ForwardTransportLimits>;
}): ForwardProducerRecipe {
	if (input.launchGuide !== undefined) {
		if (!isRegisteredLaunchGuide(input.launchGuide)) {
			throw new Error(
				'unregistered-launch-guide: Derive requires a guide created by the launch-guide builder.',
			);
		}
		if (input.source.kind === 'emissive-mesh') {
			throw new Error(
				'unsupported-launch-guide-source: Launch guides are not defined for emissive mesh sources.',
			);
		}
	}
	const launchGuideTerm =
		input.launchGuide === undefined
			? null
			: [input.launchGuide.key, input.launchGuide.pdfFamily, input.launchGuide.mode];
	if (input.source.kind === 'sky' && !input.source.field) {
		throw new Error(
			'unverifiable-sky-identity: Cannot derive physicalRecipeKey from an opaque sky closure without complete field data.',
		);
	}
	if (!isRegisteredAdmittedForwardSource(input.source)) {
		throw new Error(
			'unregistered-forward-source: Derive requires a source admitted and owned by admitForwardSources.',
		);
	}
	const resolverDescriptor =
		input.resolveSurfaceAddress === undefined
			? null
			: admittedForwardSurfaceResolverDescriptor(input.resolveSurfaceAddress);
	if (input.resolveSurfaceAddress !== undefined && resolverDescriptor === null) {
		throw new Error(
			'unqualified-receiver-resolver: Derive requires a resolver admitted and owned by admitForwardSurfaceResolver.',
		);
	}
	const limits: ForwardTransportLimits = { ...DEFAULT_FORWARD_LIMITS, ...input.limits };
	const opaqueMode: OpaqueProposalMode = input.opaqueProposalMode ?? 's-only-proposal';
	const physicalRecipeKey = recipeKey('g4-forward-physical/v2', [
		input.source.sourceId,
		input.source.storedGain,
		physicalSourceDescriptor(input.source),
		transportInputsDescriptor(input),
		resolverDescriptor,
		...(input.gatheredSheets?.length
			? [
					[
						'receiver-gathered/v2',
						[...input.gatheredSheets].sort(compareCodeUnits),
						input.gathersReflected === true,
					],
				]
			: []),
	]);
	// `ownedPlanarWords` is an estimator partition, not a sampling or physical law
	// change. Keeping it out of the recipe key lets the guarded complement and the
	// unguarded resident points use identical rows/draws for matched comparisons and
	// for exact per-root conservation. Repair keys still include ownership explicitly
	// (`kept-paths.ts`, `pilot-repair.ts`) so changed ownership never reuses raw roots.
	const proposalKey = recipeKey('g4-forward-proposal/v2', [
		sourceProposalFamily(input.source),
		opaqueMode,
		input.spectral.mode,
		launchGuideTerm,
		...(input.pathBudget ? [['g4-path-budget/v1', input.pathBudget]] : []),
	]);
	const apertureTerm =
		input.source.kind === 'distant' || input.source.kind === 'sky'
			? [
					input.aperture.center,
					input.aperture.radius,
					input.aperture.area,
					input.aperture.launchDistance,
				]
			: null;
	const spectralTerm =
		input.spectral.mode === 'rgb-control'
			? ['rgb-control', input.spectral.powerBasis ?? null]
			: [
					'hero-wavelength-bundle',
					input.spectral.laneCount,
					input.spectral.spectralBasisId,
					input.spectral.measureTag,
				];
	const skyGuideTerm = input.skyCasterGuide
		? [input.skyCasterGuide.baseShare, input.skyCasterGuide.boxes.map((box) => [box.min, box.max])]
		: null;
	const samplingRecipeKey = recipeKey('g4-forward-sampling/v2', [
		FORWARD_PDF_FAMILY,
		proposalKey,
		launchGuideTerm === null ? null : [LAUNCH_GUIDE_PDF_FAMILY, launchGuideTerm],
		spectralTerm,
		apertureTerm,
		// Only sources with a guide get a distinct sampling law/key; other
		// sources keep their canonical key and deterministic stream unchanged.
		...(skyGuideTerm ? [skyGuideTerm] : []),
		limits.maxBounces,
		limits.maxTrianglesPerRoot,
		limits.rouletteStartBounce,
		ROULETTE_POWER,
		limits.allowBoundedTruncation,
		limits.maxMediumProbeSteps,
	]);
	return { physicalRecipeKey, samplingRecipeKey, proposalKey, pdfFamily: FORWARD_PDF_FAMILY };
}

export type ProducerBindingCheck =
	| { readonly ok: true; readonly proposalId: string }
	| { readonly ok: false; readonly reason: string; readonly message: string };

/**
 * Build the Stage 1 SinkPayload for one eligible incident arrival.
 * Never infers calibrated power from working RGB luminance.
 */
export function buildIncidentPayload(
	spectral: ForwardSpectralConfig,
	throughput: Rgb,
	scalarPower: number | null,
	lanes: SpectralLanes | null,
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
	return lanes!.payload(spectral.spectralBasisId, spectral.measureTag);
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

const ONLY_CHILD = { index: 0, count: 1 } as const;

export function appendChildWalkNode(
	mNodes: MutableWalkNode[],
	currentNode: MutableWalkNode,
	flags: typeof EMPTY_PREFIX_FLAGS,
	stack: readonly ForwardMediumEntry[],
	throughput: Rgb,
	event: HistoryNode['event'],
	measure: 'mass' | 'density',
	sheetBreaksExchange?: boolean,
	branch: { readonly index: number; readonly count: number } = ONLY_CHILD,
): { readonly node: MutableWalkNode; readonly flags: typeof EMPTY_PREFIX_FLAGS } {
	const nextFlags = advancePrefixFlags(flags, event, { sheetBreaksExchange });
	currentNode.status = 'continuing';
	currentNode.outcome = null;
	currentNode.expectedChildCount = branch.count;
	const child: MutableWalkNode = {
		historyId: `h${mNodes.length}`,
		parentHistoryId: currentNode.historyId,
		lane: 0,
		splitAncestry: [...currentNode.splitAncestry, branch.index],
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

/** One wavelength of a path at the dispersive solid where the wavelengths part. */
export type WaitingBranch = {
	readonly lanes: SpectralLanes;
	readonly index: number;
	/** Branches the root has at this solid. */
	readonly count: number;
	readonly hit: OpticalHit;
	readonly step: number;
	readonly lane: number;
	readonly physicalDepth: number;
	readonly at: Pick<
		ForwardWalkState,
		| 'currentNode'
		| 'stack'
		| 'flags'
		| 'origin'
		| 'direction'
		| 'from'
		| 'lastPath'
		| 'branchShare'
		| 'planarWordStage'
		| 'planarWordSheet'
		| 'planarWordSolid'
	>;
};

export type ForwardWalkState = {
	readonly ctx: ForwardTransportContext;
	readonly casterPathSet: ReadonlySet<string> | null;
	firstCasterOccurrencePath: string | null;
	readonly limits: ForwardTransportLimits;
	readonly rng: RootRandomStream;
	readonly emission: ForwardEmissionSample;
	/** Wavelengths this path carries; absent in rgb-control. */
	lanes: SpectralLanes | null;
	/** Set while the next history node starts one of several branches. */
	branch: { readonly index: number; readonly count: number } | null;
	/** Share of the launch power this branch can carry. */
	branchShare: number;
	/** Branches still to be walked. */
	readonly waiting: WaitingBranch[];
	readonly spectralWeightScale: number;
	readonly launchPower: number;
	readonly labels: Set<string>;
	readonly mNodes: MutableWalkNode[];
	readonly sinks: RootSinkEvent[];
	currentNode: MutableWalkNode;
	stack: readonly ForwardMediumEntry[];
	flags: typeof EMPTY_PREFIX_FLAGS;
	/**
	 * `clear` until the first scattering, `gathered` while a gathered sheet is the only one, and
	 * `reflected` straight after one broad reflection that followed it.
	 */
	gathering: 'off' | 'clear' | 'gathered' | 'reflected';
	/**
	 * Disjoint planar-word state machine for `ownedPlanarWords`:
	 * `0` = launch (ready for owned sheet), `1` = crossed owned sheet(T),
	 * `2` = entered matched solid(front T, 0 internal bounces),
	 * `5` = inside matched solid after 1 internal reflection (smooth-delta solids only),
	 * `3` = exited matched solid(back T, after 0 or 1 internal bounce),
	 * `4` = off (point complement owns all subsequent deposits).
	 */
	planarWordStage: 0 | 1 | 2 | 3 | 4 | 5;
	planarWordSheet: string | null;
	planarWordSolid: string | null;
	throughput: Rgb;
	/** Independent scalar power (mean conditional integrand of the lanes in spectral mode, or explicit power in rgb-control). */
	scalarPower: number | null;
	origin: Vec3;
	direction: Vec3;
	from: From | null;
	lastPath: string | null;
	/** A reflection that stays inside the same dielectric solid can continue on a new RNG lane. */
	foldSameStep: boolean;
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
	/** Optional per-call ray observer for conservative spatial note marking. */
	readonly onRay?: (origin: Vec3, direction: Vec3, distance: number) => void;
	/** Optional physical-event observer for exact planar ownership attribution. */
	readonly onPhysicalEvent?: (event: PlanarWalkDiagnosticEvent) => void;
	passivityExcess: number;
	nonPassiveEvents: number;
};
