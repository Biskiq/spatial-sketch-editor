/**
 * G4 Stage 2a · Physical forward photon transport tracer over V1 (A3, A4, A9, A10, C11).
 */
import { beerTransmittance } from '@portfolio/project-model/materials';
import type { Rgb } from '../diffuse/types';
import { queryOpticalScene } from '../optics/query';
import type { OpticalHit } from '../optics/types';
import { neg } from '../transport/context';
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM, LAMBDA_PDF, upsample } from '../transport/spectrum';
import { hasSpecularLobe } from '../transport/surface';
import { fogDepth } from '../weather/bounds';
import { shadow as cloudShadow } from '../weather/clouds';
import { G4_IDENTITY_VERSION, dot3, freezeContract } from './contract';
import { sampleForwardEmission } from './forward-emission';
import { createRootRandomStream } from './forward-rng';
import {
	initForwardMediumStack,
	isCoincidentDuplicateCrossing,
	mediumSigmaAt,
	scatterForwardDielectric,
	scatterForwardOpaqueSpecular,
	scatterForwardSheet,
	tintSpectralRgb,
} from './forward-scattering';
import { pointDistanceFalloffResidual } from './forward-source-admission';
import {
	DEFAULT_FORWARD_LIMITS,
	appendChildWalkNode,
	appendNoDepositSink,
	buildIncidentPayload,
	nearestRectEmitterHit,
	rgbPower,
	surfaceAddressFromOpticalHit,
	toLedgerStack,
	type ForwardRootTraceResult,
	type ForwardTransportContext,
	type ForwardTransportLimits,
	type ForwardWalkState,
	type MutableWalkNode,
} from './forward-surface-address';
import {
	admitClosedRootHistory,
	computeSensorLedgerPower,
	evaluateExclusiveLedger,
	type HistoryNode,
	type RootHistoryInput,
} from './incident-history';
import { EMPTY_PREFIX_FLAGS, prefixAllowsIncidentDeposit } from './path';

export {
	DEFAULT_FORWARD_LIMITS,
	surfaceAddressFromOpticalHit,
	type ForwardRootStats,
	type ForwardRootTraceResult,
	type ForwardSpectralConfig,
	type ForwardTransportContext,
	type ForwardTransportLimits,
} from './forward-surface-address';

const curPower = (ws: ForwardWalkState): number =>
	rgbPower(ws.throughput, ws.lambdaNm) * ws.spectralWeightScale;

function pushChildNode(
	ws: ForwardWalkState,
	event: HistoryNode['event'],
	measure: 'mass' | 'density',
	sheetBreaksExchange?: boolean,
): void {
	const next = appendChildWalkNode(
		ws.mNodes,
		ws.currentNode,
		ws.flags,
		ws.stack,
		ws.throughput,
		event,
		measure,
		sheetBreaksExchange,
	);
	ws.currentNode = next.node;
	ws.flags = next.flags;
}

function terminateNoDeposit(
	ws: ForwardWalkState,
	outcome: 'miss' | 'escape' | 'absorbed' | 'intercepted' | 'truncated' | 'unresolved',
	diagnostic?: string,
	omitted?: number,
): void {
	appendNoDepositSink(
		ws.sinks,
		ws.currentNode,
		`e${ws.nextEventSeq++}`,
		outcome,
		diagnostic,
		omitted,
	);
}

function handleOpaqueHit(ws: ForwardWalkState, hit: OpticalHit, step: number): boolean {
	const shading = ws.ctx.shading.get(hit.materialId);
	if (!shading) {
		const p = curPower(ws);
		ws.omittedMassBound += p;
		ws.unresolved = true;
		ws.unresolvedReason = 'unshaded-material';
		terminateNoDeposit(ws, 'unresolved', 'unshaded-material', p);
		return false;
	}
	for (const l of shading.labels) ws.labels.add(l);

	const pArrive = curPower(ws);
	const incomingDir = neg(ws.direction);
	const canDeposit = prefixAllowsIncidentDeposit(ws.flags) && hit.receives;
	let depositedHere = false;

	if (canDeposit) {
		const resolvedAddr = ws.ctx.resolveSurfaceAddress
			? ws.ctx.resolveSurfaceAddress(hit)
			: { address: surfaceAddressFromOpticalHit(hit, ws.ctx.coverageRevision) };
		if (resolvedAddr) {
			const supportCheck = ws.ctx.domain.resolvePoint(resolvedAddr.address, resolvedAddr.domainKey);
			if (supportCheck.ok && dot3(incomingDir, resolvedAddr.address.geometricNormal) > 0) {
				ws.sinks.push({
					eventId: `e${ws.nextEventSeq++}`,
					historyId: ws.currentNode.historyId,
					payload: buildIncidentPayload(
						ws.ctx.spectral,
						ws.throughput,
						ws.lambdaNm,
						ws.currentNode.splitAncestry,
					),
					address: resolvedAddr.address,
					...(resolvedAddr.domainKey ? { domainKey: resolvedAddr.domainKey } : {}),
					incomingDirection: incomingDir,
				});
				ws.depositCount += 1;
				depositedHere = true;
			}
		}
	}

	const rhoTinted = tintSpectralRgb(shading.rho, ws.lambdaNm);
	const diffuseFrac = Math.min(1, Math.max(0, rgbPower(rhoTinted, ws.lambdaNm)));
	const specRes = hasSpecularLobe(shading)
		? scatterForwardOpaqueSpecular(
				hit,
				shading,
				ws.direction,
				ws.lambdaNm,
				ws.rng.bounce(step, 'proposal'),
				ws.rng.bounce(step, 'direction-u'),
				ws.rng.bounce(step, 'direction-v'),
				ws.rng.bounce(step, 'label'),
				ws.ctx.opaqueProposalMode ?? 'label-after-direction',
			)
		: ({ outcome: 'stop-diffuse-or-absorbed', reason: 'no-specular-lobe' } as const);

	if (specRes.outcome === 'continue-specular') {
		const nextThroughput: Rgb = [
			ws.throughput[0] * specRes.weight[0],
			ws.throughput[1] * specRes.weight[1],
			ws.throughput[2] * specRes.weight[2],
		];
		const pNext = rgbPower(nextThroughput, ws.lambdaNm) * ws.spectralWeightScale;
		if (pNext > 0 && nextThroughput.every(Number.isFinite)) {
			const pDiff = pArrive * diffuseFrac;
			const pRem = Math.max(0, pArrive - pDiff);
			ws.diffuseTerminatedPower += pDiff;
			if (pNext <= pRem) ws.absorbedPower += pRem - pNext;
			else ws.rouletteResidual += pRem - pNext;
			ws.throughput = nextThroughput;
			ws.origin = hit.position;
			ws.direction = specRes.outgoingDirection;
			ws.from = { position: hit.position, normal: hit.normal, positionError: hit.positionError };
			ws.lastPath = hit.instancePath;
			pushChildNode(ws, 'specular', 'density');

			if (step + 1 >= ws.limits.rouletteStartBounce) {
				const pNow = curPower(ws);
				const q = Math.min(0.95, Math.max(0.05, pNow / Math.max(1e-12, ws.launchPower)));
				if (ws.rng.bounce(step, 'roulette') >= q) {
					ws.rouletteKills += 1;
					ws.rouletteResidual += pNow;
					terminateNoDeposit(ws, 'absorbed', 'roulette-kill');
					return false;
				}
				ws.throughput = [ws.throughput[0] / q, ws.throughput[1] / q, ws.throughput[2] / q];
				ws.rouletteResidual += pNow - curPower(ws);
			}
			return true;
		}
	}

	ws.diffuseTerminatedPower += pArrive * diffuseFrac;
	ws.absorbedPower += Math.max(0, pArrive * (1 - diffuseFrac));
	if (depositedHere) {
		ws.currentNode.status = 'terminal';
		ws.currentNode.outcome = 'incident';
		ws.currentNode.expectedChildCount = 0;
	} else {
		terminateNoDeposit(
			ws,
			'absorbed',
			canDeposit ? 'outside-supported-domain' : 'ordinary-direct-diffuse',
		);
	}
	return false;
}

function handleNonOpaqueHit(ws: ForwardWalkState, hit: OpticalHit, step: number): boolean {
	const face = hit.mediumInterface;
	if (face.kind === 'thin-sheet') {
		const pBefore = curPower(ws);
		const res = scatterForwardSheet(hit, ws.direction, ws.lambdaNm, ws.rng.bounce(step, 'fresnel'));
		if (res.outcome === 'absorbed') {
			ws.absorbedPower += pBefore;
			terminateNoDeposit(ws, 'absorbed', res.reason);
			return false;
		}
		if (res.fallbackConstant) ws.labels.add('sheet-constant-fallback');
		ws.throughput = [
			ws.throughput[0] * res.weight[0],
			ws.throughput[1] * res.weight[1],
			ws.throughput[2] * res.weight[2],
		];
		ws.rouletteResidual += pBefore - curPower(ws);
		ws.origin = hit.position;
		ws.direction = res.outgoingDirection;
		ws.from = { position: hit.position, normal: hit.normal, positionError: hit.positionError };
		ws.lastPath = hit.instancePath;
		pushChildNode(
			ws,
			res.outcome === 'reflect' ? 'sheet-reflection' : 'sheet-transmission',
			'mass',
			res.outcome === 'transmit' ? res.breaksExchange : undefined,
		);
		return true;
	}

	if (face.kind === 'dielectric') {
		const pBefore = curPower(ws);
		const res = scatterForwardDielectric(
			hit,
			face.medium,
			ws.direction,
			ws.stack,
			ws.lambdaNm,
			ws.rng.bounce(step, 'fresnel'),
			ws.rng.bounce(step, 'direction-u'),
			ws.rng.bounce(step, 'direction-v'),
		);
		if (res.outcome === 'unresolved') {
			ws.omittedMassBound += pBefore;
			ws.unresolved = true;
			ws.unresolvedReason = res.reason;
			terminateNoDeposit(ws, 'unresolved', res.reason, pBefore);
			return false;
		}
		if (res.outcome === 'absorbed') {
			ws.absorbedPower += pBefore;
			terminateNoDeposit(ws, 'absorbed', res.reason);
			return false;
		}
		ws.throughput = [
			ws.throughput[0] * res.weight,
			ws.throughput[1] * res.weight,
			ws.throughput[2] * res.weight,
		];
		const pAfter = curPower(ws);
		if (pAfter <= pBefore) ws.absorbedPower += pBefore - pAfter;
		else ws.rouletteResidual += pBefore - pAfter;
		ws.stack = res.nextStack;
		ws.origin = hit.position;
		ws.direction = res.outgoingDirection;
		ws.from = { position: hit.position, normal: hit.normal, positionError: hit.positionError };
		ws.lastPath = hit.instancePath;
		pushChildNode(
			ws,
			res.event === 'transmission' ? 'transmission' : 'specular',
			res.delta ? 'mass' : 'density',
		);
		return true;
	}

	return handleOpaqueHit(ws, hit, step);
}

function stepForwardPhoton(ws: ForwardWalkState, step: number): boolean {
	if (step >= ws.limits.maxBounces) {
		const p = curPower(ws);
		ws.omittedMassBound += p;
		ws.truncated = true;
		terminateNoDeposit(ws, 'truncated', 'max-bounces', p);
		return false;
	}
	if (ws.triangles > ws.limits.maxTrianglesPerRoot) {
		const p = curPower(ws);
		ws.omittedMassBound += p;
		ws.truncated = true;
		terminateNoDeposit(ws, 'truncated', 'max-triangles', p);
		return false;
	}

	const qRes = queryOpticalScene(ws.ctx.scene, {
		kind: 'nearest',
		ray: {
			origin: ws.origin,
			direction: ws.direction,
			mip: 0,
			...(ws.from ? { from: ws.from } : {}),
		},
	});
	ws.queries += 1;
	ws.triangles += qRes.work.triangles;

	if (qRes.status === 'uncertain') {
		const p = curPower(ws);
		ws.omittedMassBound += p;
		ws.unresolved = true;
		ws.unresolvedReason = qRes.reason;
		terminateNoDeposit(ws, 'unresolved', qRes.reason, p);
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
			const pBefore = curPower(ws);
			const tFog = Math.exp(-fogDepth(ws.ctx.fog, ws.origin, ws.direction, rectDist));
			ws.throughput = [ws.throughput[0] * tFog, ws.throughput[1] * tFog, ws.throughput[2] * tFog];
			ws.absorbedPower += Math.max(0, pBefore - curPower(ws));
		}
		ws.interceptedPower += curPower(ws);
		terminateNoDeposit(ws, 'intercepted', 'rect-emitter-interception');
		return false;
	}

	if (topMedium) {
		if (!hit) {
			const p = curPower(ws);
			ws.omittedMassBound += p;
			ws.unresolved = true;
			ws.unresolvedReason = 'stack-mismatch-escape';
			terminateNoDeposit(ws, 'unresolved', 'stack-mismatch-escape', p);
			return false;
		}
		const pBefore = curPower(ws);
		const sigma = mediumSigmaAt(topMedium.medium, ws.lambdaNm);
		ws.throughput = [
			ws.throughput[0] * beerTransmittance(sigma[0]!, far),
			ws.throughput[1] * beerTransmittance(sigma[1]!, far),
			ws.throughput[2] * beerTransmittance(sigma[2]!, far),
		];
		ws.absorbedPower += Math.max(0, pBefore - curPower(ws));
	} else if (ws.ctx.fog?.length) {
		const pBefore = curPower(ws);
		const tFog = Math.exp(-fogDepth(ws.ctx.fog, ws.origin, ws.direction, far));
		ws.throughput = [ws.throughput[0] * tFog, ws.throughput[1] * tFog, ws.throughput[2] * tFog];
		ws.absorbedPower += Math.max(0, pBefore - curPower(ws));
	}

	if (!hit) {
		ws.escapedPower += curPower(ws);
		terminateNoDeposit(ws, step === 0 ? 'miss' : 'escape');
		return false;
	}

	if (step === 0 && ws.emission.cloud && ws.ctx.weather) {
		const pBefore = curPower(ws);
		const tCloud = cloudShadow(ws.ctx.weather.layer, hit.position, neg(ws.direction));
		ws.throughput = [
			ws.throughput[0] * tCloud,
			ws.throughput[1] * tCloud,
			ws.throughput[2] * tCloud,
		];
		ws.absorbedPower += Math.max(0, pBefore - curPower(ws));
	}

	if (!ws.appliedPointFalloff && ws.emission.pointDistanceFalloffLight) {
		ws.appliedPointFalloff = true;
		const residual = pointDistanceFalloffResidual(
			ws.emission.pointDistanceFalloffLight,
			hit.distance,
		);
		if (residual !== 1) {
			const pBefore = curPower(ws);
			ws.throughput = [
				ws.throughput[0] * residual,
				ws.throughput[1] * residual,
				ws.throughput[2] * residual,
			];
			ws.rouletteResidual += pBefore - curPower(ws);
		}
	}

	if (
		hit.mediumInterface.kind === 'dielectric' &&
		isCoincidentDuplicateCrossing(ws.lastPath, ws.stack, hit)
	) {
		ws.coincidentCount += 1;
		ws.origin = hit.position;
		ws.from = { position: hit.position, normal: hit.normal, positionError: hit.positionError };
		pushChildNode(ws, 'identity-connector', 'mass');
		return true;
	}

	return handleNonOpaqueHit(ws, hit, step);
}

/**
 * Trace one complete deterministic forward root `(replicateId, ordinal)` on V1,
 * seal it through `admitClosedRootHistory`, and compute both energy ledgers.
 */
export function traceForwardRoot(
	ctx: ForwardTransportContext,
	replicateId: string,
	ordinal: number,
): ForwardRootTraceResult {
	const limits: ForwardTransportLimits = { ...DEFAULT_FORWARD_LIMITS, ...ctx.limits };
	const planSpec = ctx.plan.getSpec();
	const drawRes = ctx.plan.resolveDraw(replicateId, ordinal);
	if (!drawRes.ok) {
		throw new Error(`Unplanned root (${replicateId}, ${ordinal}): ${drawRes.issues[0]?.code}`);
	}
	const draw = drawRes.value;
	const proposalId = ctx.proposalId ?? draw.proposalKeys[0]!;
	const rng = createRootRandomStream(ctx.plan, replicateId, ordinal);

	const lambdaNm =
		ctx.spectral.mode === 'full-domain-sampling'
			? LAMBDA_MIN_NM + rng.launch('wavelength') * (LAMBDA_MAX_NM - LAMBDA_MIN_NM)
			: null;
	const spectralWeightScale = lambdaNm !== null ? 1 / LAMBDA_PDF : 1;

	const emission = sampleForwardEmission(
		ctx.source,
		ctx.aperture,
		rng.launch('source-position-u'),
		rng.launch('source-position-v'),
		rng.launch('source-direction-u'),
		rng.launch('source-direction-v'),
		rng.launch('proposal-choice'),
	);
	const throughput: Rgb =
		lambdaNm === null
			? [emission.scoreRgb[0], emission.scoreRgb[1], emission.scoreRgb[2]]
			: (() => {
					const s = upsample(emission.scoreRgb, lambdaNm);
					return [s, s, s] as Rgb;
				})();

	const launchPower = rgbPower(throughput, lambdaNm) * spectralWeightScale;
	const initMed = initForwardMediumStack(ctx.scene, emission.origin);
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
	};

	if (!initMed.ok) {
		const p = curPower(ws);
		ws.omittedMassBound += p;
		ws.unresolved = true;
		ws.unresolvedReason = initMed.reason;
		terminateNoDeposit(ws, 'unresolved', initMed.reason, p);
	} else if (!(launchPower > 0)) {
		terminateNoDeposit(ws, 'miss', 'zero-launch-power');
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

	const admitted = admitClosedRootHistory(rawHistory, ctx.plan, ctx.domain, {
		allowBoundedTruncation: limits.allowBoundedTruncation,
		unitConversion: ctx.unitConversion,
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
		},
		labels: [...ws.labels].sort(),
	});
}
