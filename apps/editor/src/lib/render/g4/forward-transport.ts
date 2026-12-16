/**
 * G4 Stage 2a · Physical forward photon transport tracer over V1 (A3, A4, A9, A10, C11).
 */
import { beerTransmittance } from '@portfolio/project-model/materials';
import type { Rgb } from '../diffuse/types';
import { queryOpticalScene } from '../optics/query';
import type { OpticalHit } from '../optics/types';
import { luminance, neg } from '../transport/context';
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM, LAMBDA_PDF, upsample } from '../transport/spectrum';
import { fogDepth } from '../weather/bounds';
import { shadow as cloudShadow } from '../weather/clouds';
import { G4_IDENTITY_VERSION, freezeContract } from './contract';
import { sampleForwardEmission } from './forward-emission';
import { createRootRandomStream } from './forward-rng';
import {
	initForwardMediumStack,
	isCoincidentDuplicateCrossing,
	mediumSigmaAt,
} from './forward-scattering';
import {
	pointDistanceFalloffResidual,
	type AdmittedForwardSource,
} from './forward-source-admission';
import {
	DEFAULT_FORWARD_LIMITS,
	deriveForwardProducerRecipe,
	fallbackRelativePower,
	nearestRectEmitterHit,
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
	handleNonOpaqueWalkHit,
	pushChildWalkNode,
	scaleThroughputAndPower,
	terminateNoDepositWalk,
} from './forward-walk-handlers';
import {
	admitClosedRootHistory,
	computeSensorLedgerPower,
	evaluateExclusiveLedger,
	type RootHistoryInput,
} from './incident-history';
import { EMPTY_PREFIX_FLAGS } from './path';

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

const VERIFIED_BINDINGS = new WeakMap<
	object,
	{
		readonly ctx: ForwardTransportContext;
		readonly replicateId: string;
		readonly firstOrdinal: number;
		readonly count: number;
		readonly proposalId: string;
	}
>();

function sourceHasIndependentPower(source: AdmittedForwardSource): boolean {
	if (source.kind === 'rect' || source.kind === 'disc') return source.radiancePower !== null;
	if (source.kind === 'point') return source.intensityPower !== null;
	if (source.kind === 'distant') return source.irradiancePower !== null;
	if (source.kind === 'sky') return source.radiancePower !== null;
	return source.hasIndependentPower;
}

/** Unconditionally bind actual source, gain, snapshot, recipes, proposal and law to SamplingPlan. */
export function validateForwardProducerBinding(
	ctx: ForwardTransportContext,
	replicateId: string,
	firstOrdinal: number,
	count: number,
): ProducerBindingCheck {
	const spec = ctx.plan.getSpec();
	const fail = (reason: string, message: string): ProducerBindingCheck => ({
		ok: false,
		reason,
		message,
	});
	if (ctx.source.sourceId !== spec.sourceId)
		return fail(
			'source-id-mismatch',
			`Admitted source "${ctx.source.sourceId}" disagrees with SamplingPlan sourceId "${spec.sourceId}".`,
		);
	if (Math.abs(ctx.source.storedGain - spec.baseGain) > 1e-12 * Math.max(1, spec.baseGain))
		return fail(
			'stored-gain-mismatch',
			`Admitted source storedGain ${ctx.source.storedGain} disagrees with SamplingPlan baseGain ${spec.baseGain}.`,
		);
	if (ctx.domain.snapshotKey !== spec.snapshotKey)
		return fail(
			'snapshot-mismatch',
			'AcceptedDomain snapshotKey disagrees with SamplingPlan snapshotKey.',
		);
	const snapshot = ctx.domain.getSnapshot();
	if (!ctx.scene.current(snapshot.epoch))
		return fail(
			'scene-epoch-mismatch',
			'OpticalScene installed epoch disagrees with AcceptedSnapshot epoch.',
		);
	if (ctx.scene.occurrences.size !== snapshot.participants.length)
		return fail(
			'scene-snapshot-mismatch',
			`OpticalScene occurrence count (${ctx.scene.occurrences.size}) disagrees with AcceptedSnapshot participants (${snapshot.participants.length}).`,
		);
	for (const p of snapshot.participants) {
		const occ = ctx.scene.occurrences.get(p.path);
		if (!occ || occ.mesh.data.key !== p.meshRevision || occ.parity !== p.parity)
			return fail(
				'scene-snapshot-mismatch',
				`OpticalScene occurrence "${p.path}" disagrees with AcceptedSnapshot participant.`,
			);
		for (let i = 0; i < 16; i += 1) {
			if (Math.abs((occ.record.world[i] ?? 0) - (p.matrix[i] ?? 0)) > 1e-12)
				return fail(
					'scene-snapshot-mismatch',
					`OpticalScene transform for "${p.path}" disagrees with AcceptedSnapshot participant matrix.`,
				);
		}
	}
	if (ctx.source.kind === 'sky' && ctx.source.field === null)
		return fail(
			'unverifiable-sky-identity',
			'Sky source lacks complete authoritative field data and cannot be bound to SamplingPlan.',
		);
	const recipe = deriveForwardProducerRecipe(ctx);
	if (spec.physicalRecipeKey !== recipe.physicalRecipeKey)
		return fail(
			'physical-recipe-mismatch',
			'Actual physical emitter contents disagree with SamplingPlan physicalRecipeKey.',
		);
	if (spec.pdfFamily !== recipe.pdfFamily)
		return fail(
			'pdf-family-mismatch',
			`SamplingPlan pdfFamily "${spec.pdfFamily}" disagrees with producer "${recipe.pdfFamily}".`,
		);
	if (spec.samplingRecipeKey !== recipe.samplingRecipeKey)
		return fail(
			'sampling-recipe-mismatch',
			'Actual producer sampling configuration disagrees with SamplingPlan samplingRecipeKey.',
		);
	const proposalId = ctx.proposalId ?? recipe.proposalKey;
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
	const planned = ctx.plan.isIntervalPlanned(replicateId, firstOrdinal, count);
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
	if (ctx.spectral.mode === 'rgb-control') {
		if (spec.units.spectral.kind !== 'rgb')
			return fail(
				'spectral-mode-mismatch',
				`rgb-control producer requires rgb SamplingPlan units, got "${spec.units.spectral.kind}".`,
			);
		if (ctx.spectral.powerBasis !== undefined && !sourceHasIndependentPower(ctx.source))
			return fail(
				'missing-independent-source-power',
				'Cannot emit a power channel from rgb-control without explicit independent source power.',
			);
	} else {
		if (spec.units.spectral.kind !== 'coupled-spectral')
			return fail(
				'spectral-mode-mismatch',
				`full-domain-sampling requires coupled-spectral SamplingPlan units, got "${spec.units.spectral.kind}".`,
			);
		if (spec.spectralSampling?.kind !== 'full-domain-sampling')
			return fail(
				'spectral-sampling-mismatch',
				'SamplingPlan spectralSampling must declare full-domain-sampling.',
			);
	}
	const result: ProducerBindingCheck = Object.freeze({ ok: true, proposalId });
	VERIFIED_BINDINGS.set(result, { ctx, replicateId, firstOrdinal, count, proposalId });
	return result;
}

function stepForwardPhoton(ws: ForwardWalkState, step: number): boolean {
	if (step >= ws.limits.maxBounces) {
		const p = curWalkPower(ws);
		ws.omittedMassBound += p;
		ws.truncated = true;
		terminateNoDepositWalk(ws, 'truncated', 'max-bounces', p);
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
		ray: {
			origin: ws.origin,
			direction: ws.direction,
			mip: 0,
			maxTriangleTests: remainingTriangles,
			...(ws.from ? { from: ws.from } : {}),
		},
	});
	ws.queries += 1;
	ws.triangles += qRes.work.triangles;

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
		const sigma = mediumSigmaAt(topMedium.medium, ws.lambdaNm);
		const tr: Rgb = [
			beerTransmittance(sigma[0]!, far),
			beerTransmittance(sigma[1]!, far),
			beerTransmittance(sigma[2]!, far),
		];
		const tPower = ws.lambdaNm === null ? luminance(tr) : tr[0];
		scaleThroughputAndPower(ws, tr, tPower);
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

	if (step === 0 && ws.emission.cloud && ws.ctx.weather) {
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

	return handleNonOpaqueWalkHit(ws, hit, step);
}

function finalizeForwardRoot(
	ws: ForwardWalkState,
	rawHistory: RootHistoryInput,
): ForwardRootTraceResult {
	const admitted = admitClosedRootHistory(rawHistory, ws.ctx.plan, ws.ctx.domain, {
		allowBoundedTruncation: ws.limits.allowBoundedTruncation,
		unitConversion: ws.ctx.unitConversion,
	});
	let sensorPower = 0;
	if (admitted.ok) {
		const sp = computeSensorLedgerPower(admitted.value);
		if (sp.ok) sensorPower = sp.value;
	}
	const ledgerRes = evaluateExclusiveLedger({
		launchPower: ws.launchPower,
		diffuseTerminatedPower: ws.diffuseTerminatedPower,
		absorbedPower: ws.absorbedPower,
		escapedPower: ws.escapedPower,
		interceptedPower: ws.interceptedPower,
		omittedMassBound: ws.omittedMassBound,
		rouletteResidual: ws.rouletteResidual,
	});
	if (!ledgerRes.ok) {
		throw new Error(`Exclusive ledger failed: ${ledgerRes.issues.map((i) => i.code).join(',')}`);
	}

	return freezeContract({
		rawHistory,
		closedRoot: admitted.ok ? admitted.value : null,
		admissionIssues: admitted.ok
			? []
			: admitted.issues.map((i) => ({ code: i.code, message: i.message })),
		sensorPower,
		exclusiveLedger: ledgerRes.value,
		exclusiveBreakdown: {
			launchPower: ws.launchPower,
			diffuseTerminatedPower: ws.diffuseTerminatedPower,
			absorbedPower: ws.absorbedPower,
			escapedPower: ws.escapedPower,
			interceptedPower: ws.interceptedPower,
			omittedMassBound: ws.omittedMassBound,
			rouletteResidual: ws.rouletteResidual,
			passivityExcess: ws.passivityExcess,
			nonPassiveEvents: ws.nonPassiveEvents,
		},
		stats: {
			queries: ws.queries,
			triangles: ws.triangles,
			bounces: Math.max(0, ws.mNodes.length - 1),
			deposits: ws.depositCount,
			coincident: ws.coincidentCount,
			rouletteKills: ws.rouletteKills,
			truncated: ws.truncated,
			unresolved: ws.unresolved,
			unresolvedReason: ws.unresolvedReason,
			nonPassiveEvents: ws.nonPassiveEvents,
		},
		labels: [...ws.labels].sort(),
	});
}

/**
 * Trace one complete deterministic forward root `(replicateId, ordinal)` on V1,
 * seal it through `admitClosedRootHistory`, and compute both energy ledgers.
 */
export function traceForwardRoot(
	ctx: ForwardTransportContext,
	replicateId: string,
	ordinal: number,
	verifiedBinding?: ProducerBindingCheck,
): ForwardRootTraceResult {
	let proposalId: string;
	const cached = verifiedBinding ? VERIFIED_BINDINGS.get(verifiedBinding) : undefined;
	if (
		cached &&
		cached.ctx === ctx &&
		cached.replicateId === replicateId &&
		ordinal >= cached.firstOrdinal &&
		ordinal < cached.firstOrdinal + cached.count
	) {
		proposalId = cached.proposalId;
	} else {
		const binding = validateForwardProducerBinding(ctx, replicateId, ordinal, 1);
		if (!binding.ok) {
			throw new Error(`Producer binding refused (${binding.reason}): ${binding.message}`);
		}
		proposalId = binding.proposalId;
	}
	const limits: ForwardTransportLimits = { ...DEFAULT_FORWARD_LIMITS, ...ctx.limits };
	const planSpec = ctx.plan.getSpec();
	const drawRes = ctx.plan.resolveDraw(replicateId, ordinal);
	if (!drawRes.ok) {
		throw new Error(`Unplanned root (${replicateId}, ${ordinal}): ${drawRes.issues[0]?.code}`);
	}
	const draw = drawRes.value;
	const rng = createRootRandomStream(ctx.plan, replicateId, ordinal);

	const lambdaNm =
		ctx.spectral.mode === 'full-domain-sampling'
			? LAMBDA_MIN_NM + rng.launch('wavelength') * (LAMBDA_MAX_NM - LAMBDA_MIN_NM)
			: null;
	const spectralWeightScale = lambdaNm !== null ? 1 / LAMBDA_PDF : 1;
	const unitScale =
		planSpec.units.kind === 'relative'
			? 1
			: planSpec.units.spectrumScale * planSpec.units.powerConversion;

	const emission = sampleForwardEmission(
		ctx.source,
		ctx.aperture,
		rng.launch('source-position-u'),
		rng.launch('source-position-v'),
		rng.launch('source-direction-u'),
		rng.launch('source-direction-v'),
		rng.launch('proposal-choice'),
	);

	let throughput: Rgb;
	let scalarPower: number | null;
	if (lambdaNm !== null) {
		const s = upsample(emission.scoreRgb, lambdaNm) * unitScale;
		throughput = [s, s, s];
		scalarPower = s;
	} else {
		throughput = [emission.scoreRgb[0], emission.scoreRgb[1], emission.scoreRgb[2]];
		scalarPower = emission.scorePower !== null ? emission.scorePower * unitScale : null;
	}

	const launchPower =
		Math.max(0, scalarPower !== null ? scalarPower : fallbackRelativePower(throughput)) *
		spectralWeightScale;
	const initMed = initForwardMediumStack(ctx.scene, emission.origin, {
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
		ctx,
		limits,
		rng,
		emission,
		lambdaNm,
		spectralWeightScale,
		launchPower,
		labels: new Set<string>(ctx.source.labels),
		mNodes: [rootNode],
		sinks: [],
		currentNode: rootNode,
		stack: initialStack,
		flags: EMPTY_PREFIX_FLAGS,
		throughput,
		scalarPower,
		origin: emission.origin,
		direction: emission.direction,
		from: null,
		lastPath: null,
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
		for (let step = 0; stepForwardPhoton(ws, step); step += 1) {
			// continue walk
		}
	}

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

	return finalizeForwardRoot(ws, rawHistory);
}
