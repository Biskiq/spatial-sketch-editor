/**
 * G4 Stage 2a · Physical forward photon transport tracer over V1 (A3, A4, A9, A10, C11).
 */
import { beerTransmittance } from '@portfolio/project-model/materials';
import type { Rgb } from '../diffuse/types';
import type { OpticalScene } from '../optics/scene';
import { queryOpticalScene } from '../optics/query';
import type { Epoch, OpticalHit } from '../optics/types';
import { luminance, neg } from '../transport/context';
import { LAMBDA_PDF } from '../transport/spectrum';
import { fogDepth } from '../weather/bounds';
import { shadow as cloudShadow } from '../weather/clouds';
import {
	G4_IDENTITY_VERSION,
	freezeContract,
	immutableReadonlyMap,
	isPlainObject,
} from './contract';
import {
	pointDistanceFalloffResidual,
	sampleForwardEmission,
	sampleForwardEmissionWithGuide,
	type ForwardEmissionSample,
} from './forward-emission';
import {
	isRegisteredLaunchGuide,
	validateLaunchGuideAgainstEstimation,
	validateLaunchGuideForAperture,
} from './launch-guide';
import { isAdmittedForwardSurfaceResolver } from './forward-receiver-resolver';
import { createRootRandomStream, primeRandomPrefixSteps } from './forward-rng';
import { pathAim, pathDraws, pathSeed, pathShares, validPathBudget } from './path-budgets';
import { primeClosedRootDigestSteps } from './incident-history';
import {
	initForwardMediumStack,
	isCoincidentDuplicateCrossing,
	mediumSigmaAt,
	type OpaqueProposalMode,
} from './forward-scattering';
import {
	forwardSourceHasIndependentPower,
	isRegisteredAdmittedForwardSource,
} from './forward-source-admission';
import {
	DEFAULT_FORWARD_LIMITS,
	deriveForwardProducerRecipe,
	fallbackRelativePower,
	nearestRectEmitterHit,
	rootNodeLimit,
	toLedgerStack,
	type ForwardRootTraceResult,
	type ForwardTransportContext,
	type ForwardTransportLimits,
	type ForwardWalkState,
	type MutableWalkNode,
	type ProducerBindingCheck,
} from './forward-surface-address';
import {
	curWalkPower,
	finalizeForwardRoot,
	handleNonOpaqueWalkHit,
	pushChildWalkNode,
	scaleThroughputAndPower,
	syncLanePower,
	terminateNoDepositWalk,
	nextForwardBranch,
	resumeForwardBranch,
} from './forward-walk-handlers';
import type { RootHistoryInput } from './incident-history';
import type { PlanarWalkDiagnosticEvent } from './planar-ownership';
import { EMPTY_PREFIX_FLAGS } from './path';
import { SpectralLanes } from './wavelength-lanes';
export {
	DEFAULT_FORWARD_LIMITS,
	FORWARD_PDF_FAMILY,
	deriveForwardProducerRecipe,
	surfaceAddressFromOpticalHit,
	type ExclusiveEnergyBreakdown,
	type ForwardProducerRecipe,
	type ForwardRootStats,
	type ForwardRootTraceResult,
	type ForwardSpectralConfig,
	type ForwardTransportContext,
	type ForwardTransportLimits,
	type ProducerBindingCheck,
	type ResolvedReceiverAddress,
} from './forward-surface-address';

type OwnedForwardTransportContext = ForwardTransportContext & {
	readonly limits: ForwardTransportLimits;
	readonly opaqueProposalMode: OpaqueProposalMode;
	readonly proposalId: string;
};
type ForwardSceneGeneration = {
	readonly scene: OpticalScene;
	readonly epoch: Epoch;
	readonly occurrences: OpticalScene['occurrences'];
	readonly index: OpticalScene['index'];
	readonly unqualified: readonly string[];
};

type ValidatedForwardGeneration = {
	readonly context: OwnedForwardTransportContext;
	readonly scene: ForwardSceneGeneration;
};

type VerifiedBinding = {
	readonly ctx: ForwardTransportContext;
	readonly replicateId: string;
	readonly firstOrdinal: number;
	readonly count: number;
	readonly proposalId: string;
	readonly generation: ValidatedForwardGeneration;
};
const VERIFIED_BINDINGS = new WeakMap<object, VerifiedBinding>();

function captureSceneGeneration(scene: OpticalScene, epoch: Epoch): ForwardSceneGeneration {
	return Object.freeze({
		scene,
		epoch,
		occurrences: scene.occurrences,
		index: scene.index,
		unqualified: scene.unqualified,
	});
}

const isSceneGenerationCurrent = (g: ForwardSceneGeneration): boolean =>
	g.scene.current(g.epoch) &&
	g.scene.occurrences === g.occurrences &&
	g.scene.index === g.index &&
	g.scene.unqualified === g.unqualified;

function assertSceneGenerationCurrent(g: ForwardSceneGeneration): void {
	if (!isSceneGenerationCurrent(g))
		throw new Error('Producer binding refused (scene-generation-changed).');
}

/** Resolve the narrow, frozen executor view bound to a verified token, or null if forged/refused. */
export function validatedForwardTransportContextFor(binding: ProducerBindingCheck) {
	if (!binding.ok) return null;
	const context = VERIFIED_BINDINGS.get(binding)?.generation.context;
	if (!context) return null;
	return Object.freeze({
		plan: context.plan,
		source: context.source,
		domain: context.domain,
		scene: context.scene,
		spectral: context.spectral,
		limits: context.limits,
	});
}

/** Whether a binding made earlier still vouches for this range of the same transport. */
export function bindingCovers(
	binding: ProducerBindingCheck,
	ctx: ForwardTransportContext,
	replicateId: string,
	firstOrdinal: number,
	count: number,
): boolean {
	const known = VERIFIED_BINDINGS.get(binding);
	if (!known || known.ctx !== ctx || known.replicateId !== replicateId) return false;
	const { scene } = known.generation;
	return (
		firstOrdinal >= known.firstOrdinal &&
		firstOrdinal + count <= known.firstOrdinal + known.count &&
		isSceneGenerationCurrent(scene)
	);
}

type ForwardHandles = Pick<ForwardTransportContext, 'scene' | 'domain' | 'plan' | 'source'>;

function ownForwardTransportContext(
	ctx: ForwardTransportContext,
	proposalId: string,
	handles: ForwardHandles,
): OwnedForwardTransportContext {
	const {
		shading,
		resolveSurfaceAddress,
		launchGuide,
		scene: _scene,
		domain: _domain,
		plan: _plan,
		source: _source,
		...inputs
	} = ctx;
	const ownedInputs = freezeContract({
		...inputs,
		limits: { ...DEFAULT_FORWARD_LIMITS, ...(inputs.limits ?? {}) },
		opaqueProposalMode: inputs.opaqueProposalMode ?? 's-only-proposal',
		proposalId,
	});
	const ownedShading = immutableReadonlyMap(
		[...shading].map(([id, s]) => [id, freezeContract(s)] as const),
	);
	// A launch guide is a registered capability handle; cloning it through
	// freezeContract would forge an unregistered copy and fail derivation.
	return Object.freeze({
		...ownedInputs,
		...handles,
		shading: ownedShading,
		...(resolveSurfaceAddress !== undefined ? { resolveSurfaceAddress } : {}),
		...(launchGuide !== undefined ? { launchGuide } : {}),
	}) as OwnedForwardTransportContext;
}

/** Unconditionally bind actual source, gain, snapshot, recipes, proposal and law to SamplingPlan. */
export function validateForwardProducerBinding(
	ctx: ForwardTransportContext,
	replicateId: string,
	firstOrdinal: number,
	count: number,
): ProducerBindingCheck {
	const fail = (reason: string, message: string): ProducerBindingCheck => ({
		ok: false,
		reason,
		message,
	});
	if (!isPlainObject(ctx))
		return fail('invalid-transport-input', 'Transport input must be a plain data object.');
	const { scene, domain, plan, source } = ctx;
	const requestedProposalId = ctx.proposalId;
	const spec = plan.getSpec();
	if (source.kind === 'sky' && !source.field)
		return fail('unverifiable-sky-identity', 'Sky field data is missing.');
	if (!isRegisteredAdmittedForwardSource(source))
		return fail('unregistered-forward-source', 'Source is not admitted.');
	if (
		ctx.resolveSurfaceAddress !== undefined &&
		!isAdmittedForwardSurfaceResolver(ctx.resolveSurfaceAddress)
	)
		return fail('unqualified-receiver-resolver', 'Resolver is not admitted.');
	if (ctx.launchGuide !== undefined) {
		if (ctx.skyCasterGuide)
			return fail('nested-launch-guides', 'A root has one launch mixture; guides cannot nest.');
		if (!isRegisteredLaunchGuide(ctx.launchGuide))
			return fail('unregistered-launch-guide', 'Launch guide is not registered.');
		if (source.kind === 'emissive-mesh')
			return fail(
				'unsupported-launch-guide-source',
				'Launch guides are not defined for emissive mesh sources.',
			);
		const guideIssues = validateLaunchGuideAgainstEstimation(ctx.launchGuide, {
			measurementEpoch: spec.measurementEpoch,
			designEpoch: spec.designEpoch,
			randomizationIds: spec.replicates.map((rep) => rep.randomizationId),
			proposalEpoch: spec.proposalEpoch,
		});
		if (guideIssues.length > 0)
			return fail(
				'launch-guide-provenance',
				guideIssues[0]?.message ?? 'Launch guide provenance is invalid.',
			);
		const provenance = ctx.launchGuide.provenance;
		if (ctx.launchGuide.mode === 'receiver' && provenance.kind !== 'frozen-pilot')
			return fail(
				'launch-guide-provenance',
				'Receiver launch guides require frozen-pilot provenance.',
			);
		if (provenance.kind === 'frozen-pilot') {
			const origin = spec.proposalOrigin;
			if (
				!origin ||
				origin.kind !== 'frozen-pilot' ||
				origin.pilotPurpose !== provenance.pilotPurpose ||
				origin.pilotMeasurementEpoch !== provenance.pilotMeasurementEpoch ||
				origin.pilotDesignEpoch !== provenance.pilotDesignEpoch
			)
				return fail(
					'launch-guide-provenance',
					'Launch guide provenance disagrees with SamplingPlan proposalOrigin.',
				);
		}
		if (source.kind === 'distant' || source.kind === 'sky') {
			const apertureIssues = validateLaunchGuideForAperture(ctx.launchGuide, {
				center: ctx.aperture.center,
				radius: ctx.aperture.radius,
				launchDistance: ctx.aperture.launchDistance,
			});
			if (apertureIssues.length > 0)
				return fail(
					'launch-guide-aperture',
					apertureIssues[0]?.message ?? 'Launch guide leaves the certified aperture disc.',
				);
		}
	}
	if (
		ctx.pathBudget !== undefined &&
		(!ctx.launchGuide ||
			!validPathBudget(ctx.pathBudget) ||
			ctx.pathBudget.aimed.length !== ctx.launchGuide.boxes.length)
	)
		return fail('invalid-path-budget', 'A path budget needs slots for every box of its guide.');
	if (source.sourceId !== spec.sourceId)
		return fail('source-id-mismatch', `Source "${source.sourceId}" != "${spec.sourceId}".`);
	if (Math.abs(source.storedGain - spec.baseGain) > 1e-12 * Math.max(1, spec.baseGain))
		return fail('stored-gain-mismatch', `Source gain ${source.storedGain} != ${spec.baseGain}.`);
	if (domain.snapshotKey !== spec.snapshotKey)
		return fail('snapshot-mismatch', 'Domain snapshotKey disagrees with plan.');
	const snapshot = domain.getSnapshot();
	if (!scene.current(snapshot.epoch))
		return fail('scene-epoch-mismatch', 'Scene epoch disagrees with snapshot.');
	if (scene.occurrences.size !== snapshot.participants.length)
		return fail('scene-snapshot-mismatch', 'Scene occurrence count mismatch.');
	for (const p of snapshot.participants) {
		const occ = scene.occurrences.get(p.path);
		if (!occ || occ.mesh.data.key !== p.meshRevision || occ.parity !== p.parity)
			return fail('scene-snapshot-mismatch', 'Scene occurrence disagrees.');
		for (let i = 0; i < 16; i += 1) {
			if (Math.abs((occ.record.world[i] ?? 0) - (p.matrix[i] ?? 0)) > 1e-12)
				return fail('scene-snapshot-mismatch', 'Scene transform disagrees.');
		}
	}
	let owned: OwnedForwardTransportContext;
	let recipe: ReturnType<typeof deriveForwardProducerRecipe>;
	const handles: ForwardHandles = { scene, domain, plan, source };
	try {
		owned = ownForwardTransportContext(ctx, requestedProposalId ?? '', handles);
		recipe = deriveForwardProducerRecipe(owned);
	} catch (error) {
		const detail = error instanceof Error ? error.message : 'Invalid transport input.';
		return fail('invalid-transport-input', detail);
	}
	if (spec.physicalRecipeKey !== recipe.physicalRecipeKey)
		return fail('physical-recipe-mismatch', 'Emitter contents disagree with plan.');
	if (spec.pdfFamily !== recipe.pdfFamily)
		return fail(
			'pdf-family-mismatch',
			`SamplingPlan pdfFamily "${spec.pdfFamily}" disagrees with producer "${recipe.pdfFamily}".`,
		);
	if (spec.samplingRecipeKey !== recipe.samplingRecipeKey)
		return fail('sampling-recipe-mismatch', 'Sampling config disagrees with plan.');
	const proposalId = requestedProposalId ?? recipe.proposalKey;
	if (proposalId !== recipe.proposalKey)
		return fail(
			'proposal-mismatch',
			`Requested proposalId "${proposalId}" disagrees with implemented producer proposal.`,
		);
	if (!spec.proposalKeys.includes(proposalId))
		return fail(
			'unknown-proposal-id',
			`Implemented proposal "${proposalId}" is not declared in SamplingPlan proposalKeys.`,
		);
	const planned = plan.isIntervalPlanned(replicateId, firstOrdinal, count);
	if (!planned.ok)
		return fail(
			planned.issues[0]?.code ?? 'interval-outside-plan',
			planned.issues[0]?.message ?? 'Requested range is not planned.',
		);
	if (planned.value.samplingLaw.kind !== 'iid')
		return fail(
			'unsupported-sampling-law',
			`Stage 2a forward producer supports only iid sampling laws; refused "${planned.value.samplingLaw.kind}".`,
		);
	if (owned.spectral.mode === 'rgb-control') {
		if (spec.units.spectral.kind !== 'rgb')
			return fail(
				'spectral-mode-mismatch',
				`rgb-control producer requires rgb SamplingPlan units, got "${spec.units.spectral.kind}".`,
			);
		if (owned.spectral.powerBasis !== undefined && !forwardSourceHasIndependentPower(owned.source))
			return fail(
				'missing-independent-source-power',
				'Cannot emit a power channel from rgb-control without explicit independent source power.',
			);
	} else {
		if (spec.units.spectral.kind !== 'coupled-spectral')
			return fail(
				'spectral-mode-mismatch',
				`hero-wavelength-bundle requires coupled-spectral SamplingPlan units, got "${spec.units.spectral.kind}".`,
			);
		if (
			spec.spectralSampling?.kind !== 'hero-wavelength-bundle' ||
			spec.spectralSampling.laneCount !== owned.spectral.laneCount
		)
			return fail(
				'spectral-sampling-mismatch',
				'Plan must declare the same wavelength bundle as the producer.',
			);
	}
	const context = owned.proposalId === proposalId ? owned : Object.freeze({ ...owned, proposalId });
	const generation: ValidatedForwardGeneration = Object.freeze({
		context,
		scene: captureSceneGeneration(scene, snapshot.epoch),
	});
	const result: ProducerBindingCheck = Object.freeze({ ok: true, proposalId });
	VERIFIED_BINDINGS.set(result, {
		ctx,
		replicateId,
		firstOrdinal,
		count,
		proposalId,
		generation,
	});
	return result;
}

const MAX_FOLDED_INTERNAL_LANES = 64;

function stepForwardPhoton(
	ws: ForwardWalkState,
	step: number,
	lane = 0,
	physicalDepth = step,
): boolean {
	ws.foldSameStep = false;
	if (step >= ws.limits.maxBounces) {
		const p = curWalkPower(ws);
		ws.omittedMassBound += p;
		ws.truncated = true;
		terminateNoDepositWalk(ws, 'truncated', 'max-bounces', p);
		return false;
	}
	if (ws.mNodes.length >= rootNodeLimit(ws.limits.maxBounces)) {
		const p = curWalkPower(ws);
		ws.omittedMassBound += p;
		ws.truncated = true;
		terminateNoDepositWalk(ws, 'truncated', 'max-nodes', p);
		return false;
	}
	if (ws.triangles >= ws.limits.maxTrianglesPerRoot) {
		const p = curWalkPower(ws);
		ws.omittedMassBound += p;
		ws.truncated = true;
		terminateNoDepositWalk(ws, 'truncated', 'max-triangles', p);
		return false;
	}

	const remainingTriangles = Math.max(1, ws.limits.maxTrianglesPerRoot - ws.triangles);
	const qRes = queryOpticalScene(ws.ctx.scene, {
		kind: 'nearest',
		ignoreRefusedDielectrics: true,
		ray: {
			origin: ws.origin,
			direction: ws.direction,
			mip: 0,
			maxTriangleTests: remainingTriangles,
			// As D1, G3 and the emitters trace light: the back of a one-sided surface blocks it. A
			// room's ceiling is such a surface, and sunlight must not enter through it.
			blockBackfaces: true,
			...(ws.from ? { from: ws.from } : {}),
		},
	});
	ws.queries += 1;
	ws.triangles += qRes.work.triangles;
	ws.onRay?.(ws.origin, ws.direction, qRes.status === 'hit' ? qRes.hit.distance : 1e6);

	if (qRes.status === 'uncertain') {
		const p = curWalkPower(ws);
		ws.omittedMassBound += p;
		if (qRes.reason === 'traversal-exhausted' || qRes.reason === 'triangle-budget') {
			ws.truncated = true;
			terminateNoDepositWalk(ws, 'truncated', 'max-triangles', p);
		} else {
			ws.unresolved = true;
			ws.unresolvedReason = qRes.reason;
			terminateNoDepositWalk(ws, 'unresolved', qRes.reason, p);
		}
		return false;
	}

	const hit: OpticalHit | null = qRes.status === 'hit' ? qRes.hit : null;
	if (hit && ws.firstCasterOccurrencePath === null && ws.casterPathSet?.has(hit.instancePath))
		ws.firstCasterOccurrencePath = hit.instancePath;
	const far = hit ? hit.distance : Number.POSITIVE_INFINITY;
	const topMedium = ws.stack[ws.stack.length - 1] ?? null;

	const rectDist =
		!topMedium && ws.ctx.rectEmitters?.length
			? nearestRectEmitterHit(ws.ctx.rectEmitters, ws.origin, ws.direction, far)
			: null;
	if (rectDist !== null) {
		if (ws.ctx.fog?.length) {
			const pBefore = curWalkPower(ws);
			const tFog = Math.exp(-fogDepth(ws.ctx.fog, ws.origin, ws.direction, rectDist));
			scaleThroughputAndPower(ws, [tFog, tFog, tFog], tFog);
			ws.absorbedPower += Math.max(0, pBefore - curWalkPower(ws));
		}
		ws.interceptedPower += curWalkPower(ws);
		terminateNoDepositWalk(ws, 'intercepted', 'rect-emitter-interception');
		return false;
	}

	if (topMedium) {
		if (!hit) {
			const p = curWalkPower(ws);
			ws.omittedMassBound += p;
			ws.unresolved = true;
			ws.unresolvedReason = 'stack-mismatch-escape';
			terminateNoDepositWalk(ws, 'unresolved', 'stack-mismatch-escape', p);
			return false;
		}
		const pBefore = curWalkPower(ws);
		if (ws.lanes) {
			ws.lanes.absorb(topMedium.medium, far);
			syncLanePower(ws, ws.lanes);
		} else {
			const sigma = mediumSigmaAt(topMedium.medium, null);
			const tr: Rgb = [
				beerTransmittance(sigma[0]!, far),
				beerTransmittance(sigma[1]!, far),
				beerTransmittance(sigma[2]!, far),
			];
			scaleThroughputAndPower(ws, tr, luminance(tr));
		}
		ws.absorbedPower += Math.max(0, pBefore - curWalkPower(ws));
	} else if (ws.ctx.fog?.length) {
		const pBefore = curWalkPower(ws);
		const tFog = Math.exp(-fogDepth(ws.ctx.fog, ws.origin, ws.direction, far));
		scaleThroughputAndPower(ws, [tFog, tFog, tFog], tFog);
		ws.absorbedPower += Math.max(0, pBefore - curWalkPower(ws));
	}

	if (!hit) {
		ws.escapedPower += curWalkPower(ws);
		terminateNoDepositWalk(ws, step === 0 ? 'miss' : 'escape');
		return false;
	}

	if (step === 0 && lane === 0 && ws.emission.cloud && ws.ctx.weather) {
		const pBefore = curWalkPower(ws);
		const tCloud = cloudShadow(ws.ctx.weather.layer, hit.position, neg(ws.direction));
		scaleThroughputAndPower(ws, [tCloud, tCloud, tCloud], tCloud);
		ws.absorbedPower += Math.max(0, pBefore - curWalkPower(ws));
	}

	if (!ws.appliedPointFalloff && ws.emission.pointDistanceFalloffLight) {
		ws.appliedPointFalloff = true;
		const residual = pointDistanceFalloffResidual(
			ws.emission.pointDistanceFalloffLight,
			hit.distance,
		);
		if (residual !== 1) {
			const pBefore = curWalkPower(ws);
			scaleThroughputAndPower(ws, [residual, residual, residual], residual);
			ws.rouletteResidual += pBefore - curWalkPower(ws);
		}
	}

	if (
		hit.mediumInterface.kind === 'dielectric' &&
		isCoincidentDuplicateCrossing(ws.lastPath, ws.stack, hit)
	) {
		ws.coincidentCount += 1;
		ws.origin = hit.position;
		ws.from = { position: hit.position, normal: hit.normal, positionError: hit.positionError };
		pushChildWalkNode(ws, 'identity-connector', 'mass');
		return true;
	}

	return handleNonOpaqueWalkHit(ws, hit, step, lane, physicalDepth);
}

/** Trace one deterministic forward root `(replicateId, ordinal)`, seal it, and compute both energy ledgers. */
/**
 * Per-plan hashing that the first root and the first range would otherwise do in one piece.
 * The plan key embeds whole scene recipes. Results are identical with or without it.
 */
export function* primeForwardPlanSteps(binding: ProducerBindingCheck): Generator<void, void, void> {
	const verified = VERIFIED_BINDINGS.get(binding);
	if (!verified) return;
	const { plan } = verified.generation.context;
	yield* primeRandomPrefixSteps(plan);
	yield* primeClosedRootDigestSteps(plan.planKey, verified.proposalId);
}

/** Seeds of the aims of one transport, by replicate and box. */
const SEEDS = new WeakMap<object, Map<string, readonly [number, number]>>();
function seedOf(ctx: OwnedForwardTransportContext, replicateId: string, box: number) {
	let seeds = SEEDS.get(ctx);
	if (!seeds) SEEDS.set(ctx, (seeds = new Map()));
	const key = `${box}:${replicateId}`;
	let seed = seeds.get(key);
	if (!seed) {
		const target = box < 0 ? '' : ctx.launchGuide!.boxes[box]!.occurrencePath;
		seed = pathSeed(ctx.pathBudget!.stream, ctx.source.sourceId, replicateId, target);
		seeds.set(key, seed);
	}
	return seed;
}

export function traceForwardRoot(
	ctx: ForwardTransportContext,
	replicateId: string,
	ordinal: number,
	verifiedBinding?: ProducerBindingCheck,
	onRay?: (
		origin: readonly [number, number, number],
		direction: readonly [number, number, number],
		distance: number,
	) => void,
	onPhysicalEvent?: (event: PlanarWalkDiagnosticEvent) => void,
): ForwardRootTraceResult {
	let proposalId: string;
	let generation: ValidatedForwardGeneration;
	const cached = verifiedBinding ? VERIFIED_BINDINGS.get(verifiedBinding) : undefined;
	if (cached && cached.ctx === ctx && cached.replicateId === replicateId) {
		assertSceneGenerationCurrent(cached.generation.scene);
		if (!(ordinal >= cached.firstOrdinal && ordinal < cached.firstOrdinal + cached.count)) {
			const planned = cached.generation.context.plan.isIntervalPlanned(replicateId, ordinal, 1);
			if (!planned.ok) {
				throw new Error(
					`Producer binding refused (${planned.issues[0]?.code ?? 'interval-outside-plan'}): ${planned.issues[0]?.message ?? 'Requested ordinal is not planned.'}`,
				);
			}
			if (planned.value.samplingLaw.kind !== 'iid') {
				throw new Error(
					`Producer binding refused (unsupported-sampling-law): Stage 2a forward producer supports only iid sampling laws; refused "${planned.value.samplingLaw.kind}".`,
				);
			}
		}
		proposalId = cached.proposalId;
		generation = cached.generation;
	} else {
		const binding = validateForwardProducerBinding(ctx, replicateId, ordinal, 1);
		if (!binding.ok) {
			throw new Error(`Producer binding refused (${binding.reason}): ${binding.message}`);
		}
		const record = VERIFIED_BINDINGS.get(binding)!;
		proposalId = record.proposalId;
		generation = record.generation;
	}
	const execCtx = generation.context;
	const limits: ForwardTransportLimits = execCtx.limits;
	const planSpec = execCtx.plan.getSpec();
	const drawRes = execCtx.plan.resolveDraw(replicateId, ordinal);
	if (!drawRes.ok) {
		throw new Error(`Unplanned root (${replicateId}, ${ordinal}): ${drawRes.issues[0]?.code}`);
	}
	const draw = drawRes.value;
	const budget = execCtx.pathBudget;
	const aim = budget ? pathAim(budget, ordinal) : null;
	const idle = budget !== undefined && aim === null;
	const rng = aim
		? pathDraws(seedOf(execCtx, replicateId, aim.box), aim.index, { replicateId, ordinal })
		: createRootRandomStream(execCtx.plan, replicateId, ordinal);

	const lanes =
		execCtx.spectral.mode === 'hero-wavelength-bundle'
			? new SpectralLanes(execCtx.spectral.laneCount, rng.launch('wavelength'))
			: null;
	const spectralWeightScale = lanes !== null ? 1 / LAMBDA_PDF : 1;
	const unitScale =
		planSpec.units.kind === 'relative'
			? 1
			: planSpec.units.spectrumScale * planSpec.units.powerConversion;

	const launchUniforms = {
		pos1: rng.launch('source-position-u'),
		pos2: rng.launch('source-position-v'),
		dir1: rng.launch('source-direction-u'),
		dir2: rng.launch('source-direction-v'),
		choice: rng.launch('proposal-choice'),
		fallback: rng.launch('launch-fallback'),
	};
	const launched =
		execCtx.launchGuide && !idle
			? sampleForwardEmissionWithGuide(
					execCtx.source,
					execCtx.aperture,
					launchUniforms,
					execCtx.launchGuide,
					budget && aim ? { box: aim.box, shares: pathShares(budget) } : undefined,
				)
			: sampleForwardEmission(
					execCtx.source,
					execCtx.aperture,
					launchUniforms.pos1,
					launchUniforms.pos2,
					launchUniforms.dir1,
					launchUniforms.dir2,
					launchUniforms.choice,
					execCtx.skyCasterGuide ?? null,
					launchUniforms.fallback,
				);
	const emission: ForwardEmissionSample = idle
		? { ...launched, scoreRgb: [0, 0, 0], scorePower: 0 }
		: launched;

	let throughput: Rgb;
	let scalarPower: number | null;
	if (lanes !== null) {
		lanes.scale([
			emission.scoreRgb[0] * unitScale,
			emission.scoreRgb[1] * unitScale,
			emission.scoreRgb[2] * unitScale,
		]);
		const s = lanes.mean;
		throughput = [s, s, s];
		scalarPower = s;
	} else {
		throughput = [emission.scoreRgb[0], emission.scoreRgb[1], emission.scoreRgb[2]];
		scalarPower = emission.scorePower !== null ? emission.scorePower * unitScale : null;
	}

	const launchPower =
		Math.max(0, scalarPower !== null ? scalarPower : fallbackRelativePower(throughput)) *
		spectralWeightScale;
	const initMed: ReturnType<typeof initForwardMediumStack> = idle
		? { ok: true, stack: [], queries: 0, triangles: 0 }
		: initForwardMediumStack(execCtx.scene, emission.origin, {
				maxProbeSteps: limits.maxMediumProbeSteps,
				maxTriangleTests: limits.maxTrianglesPerRoot,
			});
	const initialStack = initMed.ok ? initMed.stack : [];
	const rootNode: MutableWalkNode = {
		historyId: 'h0',
		parentHistoryId: null,
		lane: 0,
		splitAncestry: [],
		expectedChildCount: 0,
		bounce: 0,
		event: 'launch',
		measure: emission.deltaDirection ? 'mass' : 'density',
		mediumStack: toLedgerStack(initialStack),
		throughput: [throughput[0], throughput[1], throughput[2]],
		prefixFlags: EMPTY_PREFIX_FLAGS,
		status: 'terminal',
		outcome: 'miss',
	};

	const ws: ForwardWalkState = {
		ctx: execCtx,
		casterPathSet: ctx.casterOccurrencePaths ? new Set(ctx.casterOccurrencePaths) : null,
		firstCasterOccurrencePath: null,
		limits,
		rng,
		emission,
		lanes,
		branch: null,
		branchShare: 1,
		waiting: [],
		spectralWeightScale,
		launchPower,
		labels: new Set<string>(execCtx.source.labels),
		mNodes: [rootNode],
		sinks: [],
		currentNode: rootNode,
		stack: initialStack,
		flags: EMPTY_PREFIX_FLAGS,
		gathering: execCtx.gatheredSheets?.length ? 'clear' : 'off',
		planarWordStage:
			execCtx.ownedPlanarWords?.length && initialStack.length === 0 && emission.shadow ? 0 : 4,
		planarWordSheet: null,
		planarWordSolid: null,
		throughput,
		scalarPower,
		origin: emission.origin,
		direction: emission.direction,
		from: null,
		lastPath: null,
		foldSameStep: false,
		appliedPointFalloff: false,
		nextEventSeq: 1,
		queries: initMed.queries,
		triangles: initMed.triangles,
		depositCount: 0,
		coincidentCount: 0,
		rouletteKills: 0,
		truncated: false,
		unresolved: false,
		unresolvedReason: null,
		diffuseTerminatedPower: 0,
		absorbedPower: 0,
		escapedPower: 0,
		interceptedPower: 0,
		omittedMassBound: 0,
		rouletteResidual: 0,
		passivityExcess: 0,
		nonPassiveEvents: 0,
		...(onRay ? { onRay } : {}),
		...(onPhysicalEvent ? { onPhysicalEvent } : {}),
	};
	if (scalarPower === null) ws.labels.add('relative-rgb-ledger');

	if (!initMed.ok) {
		const p = curWalkPower(ws);
		ws.omittedMassBound += p;
		if (initMed.reason === 'traversal-exhausted' || initMed.reason === 'triangle-budget') {
			ws.truncated = true;
			terminateNoDepositWalk(ws, 'truncated', 'max-triangles', p);
		} else {
			ws.unresolved = true;
			ws.unresolvedReason = initMed.reason;
			terminateNoDepositWalk(ws, 'unresolved', initMed.reason, p);
		}
	} else if (!(launchPower > 0)) {
		terminateNoDepositWalk(ws, 'miss', 'zero-launch-power');
	} else {
		let step = 0;
		let lane = 0;
		let physicalDepth = 0;
		let resumed: boolean | null = null;
		for (;;) {
			assertSceneGenerationCurrent(generation.scene);
			if (!(resumed ?? stepForwardPhoton(ws, step, lane, physicalDepth))) {
				const next = nextForwardBranch(ws);
				if (!next) break;
				({ step, lane, physicalDepth } = next);
				resumed = resumeForwardBranch(ws, next);
				continue;
			}
			resumed = null;
			physicalDepth += 1;
			if (ws.foldSameStep && lane < MAX_FOLDED_INTERNAL_LANES) lane += 1;
			else {
				step += 1;
				lane = 0;
			}
		}
	}
	assertSceneGenerationCurrent(generation.scene);

	const rawHistory: RootHistoryInput = {
		identityVersion: G4_IDENTITY_VERSION,
		measurementEpoch: planSpec.measurementEpoch,
		snapshotKey: planSpec.snapshotKey,
		sourceId: planSpec.sourceId,
		replicateId: draw.replicateId,
		ordinal: draw.ordinal,
		sequenceId: draw.sequenceId,
		designEpoch: draw.designEpoch,
		randomizationId: draw.randomizationId,
		proposalEpoch: draw.proposalEpoch,
		proposalId,
		status: 'complete',
		descendants: ws.mNodes,
		sink: ws.sinks,
	};

	return finalizeForwardRoot(ws, rawHistory, {
		...(emission.launchTrace ? { launchTrace: freezeContract(emission.launchTrace) } : {}),
		...(ws.firstCasterOccurrencePath
			? { firstCasterOccurrencePath: ws.firstCasterOccurrencePath }
			: {}),
	});
}
