/**
 * G4 Stage 2a · Per-vertex surface, receiver, sheet and dielectric handlers
 * for the forward photon walk (A4, A9, A10, C11).
 */
import { ROULETTE_POWER } from './photon-records';
import { ggxLobeAlbedo, ggxSchlickAlbedo } from '@portfolio/project-model/materials';
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import { tangentFrame } from '../emitters/sampling';
import { sheetReflectance, sheetTransmissionLinear } from '../optical/sheet-optics';
import type { OpticalHit, SurfaceShading } from '../optics/types';
import { dot, luminance, neg, toLocal } from '../transport/context';
import { upsample } from '../transport/spectrum';
import {
	coupledDiffuseAlbedo,
	evaluateSurfaceSplit,
	hasSpecularLobe,
	lobes,
	sampleSurface,
} from '../transport/surface';
import { freezeContract, sealContract } from './contract';
import {
	scatterForwardDielectric,
	scatterForwardOpaqueSpecular,
	scatterForwardSheet,
} from './forward-scattering';
import {
	appendChildWalkNode,
	appendNoDepositSink,
	buildIncidentPayload,
	fallbackRelativePower,
	surfaceAddressFromOpticalHit,
	type ForwardRootTraceResult,
	wavelengthsShareRoom,
	type ForwardWalkState,
	type WaitingBranch,
	type ResolvedReceiverAddress,
} from './forward-surface-address';
import { sideCosine } from './surface-address';
import {
	admitClosedRootHistory,
	computeSensorLedgerPower,
	evaluateExclusiveLedger,
	type HistoryNode,
	type RootHistoryInput,
} from './incident-history';
import { advancePrefixFlags, prefixAllowsIncidentDeposit } from './path';
import { reflectsBroadly } from './reflected-gather';
import type { SpectralLanes } from './wavelength-lanes';
import { isPlanarSheetEligible } from './planar-sheet';

export const curWalkPower = (ws: ForwardWalkState): number => {
	const base = ws.scalarPower !== null ? ws.scalarPower : fallbackRelativePower(ws.throughput);
	return Math.max(0, base) * ws.spectralWeightScale;
};

type Dir = readonly [number, number, number];

export type DirectionalLobeAlbedo = {
	readonly diffuseAlbedo: number;
	readonly specularAlbedo: number;
	readonly totalAlbedo: number;
	readonly absorbedFraction: number;
	readonly passive: boolean;
	readonly passivityExcess: number;
};

const R2_A1 = 0.7548776662466927;
const R2_A2 = 0.5698402909980532;
const R2_A3 = 0.4301597090019468;

/** One wavelength, the basis shares of a lane bundle, or luminance for RGB. */
type ChannelReading = number | Rgb | null;

const channelScalar = (rgb: readonly [number, number, number], reading: ChannelReading): number => {
	if (reading === null) return luminance([rgb[0], rgb[1], rgb[2]]);
	if (typeof reading === 'number') return upsample(rgb, reading);
	return rgb[0] * reading[0] + rgb[1] * reading[1] + rgb[2] * reading[2];
};

/** Qualified directional-hemispherical lobe accounting for an opaque surface at `(woL, lambdaNm)`. */
export function computeOpaqueDirectionalAlbedo(
	shading: SurfaceShading,
	woL: Dir,
	lambdaNm: ChannelReading,
): DirectionalLobeAlbedo {
	const lobe = lobes(shading, woL, false);
	let diff = 0;
	let spec = 0;
	if (!lobe.craft && !hasSpecularLobe(shading)) {
		diff = Math.max(0, channelScalar(shading.rho, lambdaNm));
	} else if (!lobe.craft) {
		const { rho, f0, roughness, metalness } = shading;
		let coupled: Rgb = [rho[0], rho[1], rho[2]];
		let through = 1;
		if (lobe.couplingEta !== null) {
			const eo = ggxLobeAlbedo(roughness, 0, lobe.couplingEta, woL);
			const denom = Math.max(1e-6, 1 - eo.average);
			coupled = [
				coupledDiffuseAlbedo(rho[0], metalness, denom),
				coupledDiffuseAlbedo(rho[1], metalness, denom),
				coupledDiffuseAlbedo(rho[2], metalness, denom),
			];
			through = 1 - eo.e;
			spec = Math.max(0, eo.e);
		}
		diff = Math.max(0, channelScalar(coupled, lambdaNm) * through);
		if (metalness > 0) {
			const { scale, bias } = ggxSchlickAlbedo(roughness, 0, woL);
			spec = Math.max(
				0,
				channelScalar([f0[0] * scale + bias, f0[1] * scale + bias, f0[2] * scale + bias], lambdaNm),
			);
		}
	} else {
		const n = 64;
		for (let i = 0; i < n; i += 1) {
			const s = sampleSurface(
				lobe,
				woL,
				((i + 0.5) * R2_A1) % 1,
				((i + 0.5) * R2_A2) % 1,
				((i + 0.5) * R2_A3) % 1,
			);
			if (!s || !(s.pdf > 0) || s.wi[2] <= 0) continue;
			const split = evaluateSurfaceSplit(lobe, woL, s.wi);
			diff += (Math.max(0, channelScalar(split.diffuse, lambdaNm)) * s.wi[2]) / (s.pdf * n);
			spec += (Math.max(0, channelScalar(split.specular, lambdaNm)) * s.wi[2]) / (s.pdf * n);
		}
	}
	const totalAlbedo = diff + spec;
	const passivityExcess = Math.max(0, totalAlbedo - 1);
	const passive = totalAlbedo <= 1 + 1e-5;
	return {
		diffuseAlbedo: diff,
		specularAlbedo: spec,
		totalAlbedo,
		absorbedFraction: Math.max(0, 1 - totalAlbedo),
		passive,
		passivityExcess,
	};
}

/** Exact physical directional reflectance/transmittance/absorption of a thin sheet. */
export function computeSheetDirectionalAlbedo(
	face: Extract<OpticalHit['mediumInterface'], { kind: 'thin-sheet' }>,
	cosIncident: number,
	lambdaNm: ChannelReading,
): {
	readonly reflected: number;
	readonly transmitted: number;
	readonly absorbed: number;
	readonly passive: boolean;
} {
	const r = face.sheetColour ? sheetReflectance(cosIncident) : 0;
	const rawT = face.sheetColour
		? sheetTransmissionLinear(cosIncident, face.sheetColour)
		: face.transmission;
	const tScalar = Math.max(0, channelScalar(rawT, lambdaNm));
	const total = r + tScalar;
	return {
		reflected: r,
		transmitted: tScalar,
		absorbed: Math.max(0, 1 - total),
		passive: total <= 1 + 1e-6,
	};
}

/** Copy the lanes' mean into the working throughput and scalar power. */
export function syncLanePower(ws: ForwardWalkState, lanes: SpectralLanes): void {
	const mean = lanes.mean;
	ws.throughput = [mean, mean, mean];
	ws.scalarPower = mean;
}

export function scaleThroughputAndPower(
	ws: ForwardWalkState,
	rgbFactor: Rgb,
	powerFactor: number,
): void {
	if (ws.lanes) {
		ws.lanes.scale(rgbFactor);
		syncLanePower(ws, ws.lanes);
		return;
	}
	ws.throughput = [
		ws.throughput[0] * rgbFactor[0],
		ws.throughput[1] * rgbFactor[1],
		ws.throughput[2] * rgbFactor[2],
	];
	if (ws.scalarPower !== null) {
		ws.scalarPower = Math.max(0, ws.scalarPower * powerFactor);
	}
}

export function pushChildWalkNode(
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
		ws.branch ?? undefined,
	);
	ws.branch = null;
	ws.currentNode = next.node;
	ws.flags = next.flags;
}

export function terminateNoDepositWalk(
	ws: ForwardWalkState,
	outcome: 'miss' | 'escape' | 'absorbed' | 'intercepted' | 'truncated' | 'unresolved',
	diagnostic?: string,
	omitted?: number,
): void {
	// A branch that ends where it starts still needs its own node.
	if (ws.branch) pushChildWalkNode(ws, 'transmission', 'density');
	appendNoDepositSink(
		ws.sinks,
		ws.currentNode,
		`e${ws.nextEventSeq++}`,
		outcome,
		diagnostic,
		omitted,
	);
}

function resolveOpaqueReceiverDeposit(
	ws: ForwardWalkState,
	hit: OpticalHit,
	incomingDir: Vec3,
	pArrive: number,
): 'deposited' | 'excluded' | 'unresolved' {
	const rawResolved: ResolvedReceiverAddress | null | undefined = ws.ctx.resolveSurfaceAddress
		? ws.ctx.resolveSurfaceAddress(hit)
		: {
				kind: 'address' as const,
				address: surfaceAddressFromOpticalHit(hit, ws.ctx.coverageRevision),
			};

	if (rawResolved === null || rawResolved === undefined) {
		const reason = 'resolver-returned-null';
		ws.omittedMassBound += pArrive;
		ws.unresolved = true;
		ws.unresolvedReason = reason;
		terminateNoDepositWalk(ws, 'unresolved', reason, pArrive);
		return 'unresolved';
	}
	if (rawResolved.kind === 'excluded') return 'excluded';
	if (rawResolved.kind === 'unresolved') {
		ws.omittedMassBound += pArrive;
		ws.unresolved = true;
		ws.unresolvedReason = rawResolved.reason;
		terminateNoDepositWalk(ws, 'unresolved', rawResolved.reason, pArrive);
		return 'unresolved';
	}

	if (
		rawResolved.domainKey !== undefined &&
		!ws.ctx.domain.listDomainKeys().includes(rawResolved.domainKey)
	) {
		const reason = 'support:unknown-domain-key';
		ws.omittedMassBound += pArrive;
		ws.unresolved = true;
		ws.unresolvedReason = reason;
		terminateNoDepositWalk(ws, 'unresolved', reason, pArrive);
		return 'unresolved';
	}

	// Frozen here so the history keeps this exact object and is not located again.
	const address = sealContract(rawResolved.address);
	const supportCheck = ws.ctx.domain.resolvePoint(
		address,
		rawResolved.domainKey,
		ws.ctx.expectedPartitionGeneration,
	);
	if (!supportCheck.ok) {
		// Only a resolved leaf explicitly marked `excluded` proves intentional exclusion.
		// `outside-domain-support` (wrong chart/UV/triangle/domain) is failed correspondence.
		if (
			supportCheck.reason === 'ineligible-support' &&
			supportCheck.coverageStatus === 'excluded'
		) {
			return 'excluded';
		}
		const reason = `support:${supportCheck.reason}${supportCheck.coverageStatus ? `:${supportCheck.coverageStatus}` : ''}`;
		ws.omittedMassBound += pArrive;
		ws.unresolved = true;
		ws.unresolvedReason = reason;
		terminateNoDepositWalk(ws, 'unresolved', reason, pArrive);
		return 'unresolved';
	}

	if (!(sideCosine(address, incomingDir) > 0)) {
		const reason = 'support:wrong-hemisphere-side';
		ws.omittedMassBound += pArrive;
		ws.unresolved = true;
		ws.unresolvedReason = reason;
		terminateNoDepositWalk(ws, 'unresolved', reason, pArrive);
		return 'unresolved';
	}

	ws.sinks.push({
		eventId: `e${ws.nextEventSeq++}`,
		historyId: ws.currentNode.historyId,
		payload: buildIncidentPayload(ws.ctx.spectral, ws.throughput, ws.scalarPower, ws.lanes),
		address,
		...(rawResolved.domainKey ? { domainKey: rawResolved.domainKey } : {}),
		incomingDirection: incomingDir,
	});
	ws.depositCount += 1;
	return 'deposited';
}

/** Unbiased continuation roulette shared by specular, dielectric and sheet paths. */
function applyContinuationRoulette(
	ws: ForwardWalkState,
	step: number,
	lane = 0,
	physicalDepth = step,
): boolean {
	if (physicalDepth + 1 < ws.limits.rouletteStartBounce) return true;
	const pNow = curWalkPower(ws);
	const q = Math.min(
		0.95,
		Math.max(0.05, pNow / Math.max(1e-12, ROULETTE_POWER * ws.launchPower * ws.branchShare)),
	);
	if (ws.rng.bounce(step, 'roulette', { lane }) >= q) {
		ws.rouletteKills += 1;
		ws.rouletteResidual += pNow;
		terminateNoDepositWalk(ws, 'absorbed', 'roulette-kill');
		return false;
	}
	scaleThroughputAndPower(ws, [1 / q, 1 / q, 1 / q], 1 / q);
	ws.rouletteResidual += pNow - curWalkPower(ws);
	return true;
}

export function handleOpaqueWalkHit(
	ws: ForwardWalkState,
	hit: OpticalHit,
	step: number,
	lane = 0,
	physicalDepth = step,
): boolean {
	const shading = ws.ctx.shading.get(hit.materialId);
	if (!shading) {
		const p = curWalkPower(ws);
		ws.omittedMassBound += p;
		ws.unresolved = true;
		ws.unresolvedReason = 'unshaded-material';
		terminateNoDepositWalk(ws, 'unresolved', 'unshaded-material', p);
		return false;
	}
	const pArrive = curWalkPower(ws);
	if (!hit.receives) {
		// The unlit side of a one-sided surface has no response of its own.
		ws.absorbedPower += pArrive;
		terminateNoDepositWalk(ws, 'absorbed', 'non-receiving-surface');
		return false;
	}
	for (const l of shading.labels) ws.labels.add(l);

	const incomingDir = neg(ws.direction);
	const ns = hit.shading.normal as Vec3;
	const [tx, bx] = tangentFrame(ns);
	const woL = toLocal(incomingDir, tx, bx, ns);
	const albedo =
		woL[2] > 0
			? computeOpaqueDirectionalAlbedo(shading, woL, ws.lanes ? ws.lanes.spread() : null)
			: {
					diffuseAlbedo: 0,
					specularAlbedo: 0,
					totalAlbedo: 0,
					absorbedFraction: 1,
					passive: true,
					passivityExcess: 0,
				};
	if (!albedo.passive) {
		ws.nonPassiveEvents += 1;
		ws.passivityExcess += pArrive * albedo.passivityExcess;
		ws.labels.add('non-passive-surface');
		ws.omittedMassBound += pArrive;
		ws.unresolved = true;
		ws.unresolvedReason = 'non-passive-surface';
		terminateNoDepositWalk(ws, 'unresolved', 'non-passive-surface', pArrive);
		return false;
	}

	const crossedSheet = ws.gathering === 'gathered';
	const gathered = crossedSheet || ws.gathering === 'reflected';
	const ownedByPlanarWord =
		ws.planarWordStage === 2 || ws.planarWordStage === 3 || ws.planarWordStage === 5;
	const canDeposit = prefixAllowsIncidentDeposit(ws.flags) && !gathered && !ownedByPlanarWord;
	ws.gathering = 'off';
	ws.planarWordStage = 4;
	let depositedHere = false;

	if (canDeposit) {
		const depState = resolveOpaqueReceiverDeposit(ws, hit, incomingDir, pArrive);
		if (depState === 'unresolved') return false;
		depositedHere = depState === 'deposited';
	}
	ws.onPhysicalEvent?.({
		kind: 'opaque',
		path: hit.instancePath,
		insidePaths: ws.stack.map((entry) => entry.occurrencePath),
		deposited: depositedHere,
	});

	const specRes = hasSpecularLobe(shading)
		? scatterForwardOpaqueSpecular(
				hit,
				shading,
				ws.direction,
				null,
				ws.rng.bounce(step, 'proposal', { lane }),
				ws.rng.bounce(step, 'direction-u', { lane }),
				ws.rng.bounce(step, 'direction-v', { lane }),
				ws.rng.bounce(step, 'label', { lane }),
				ws.ctx.opaqueProposalMode ?? 's-only-proposal',
			)
		: ({ outcome: 'stop-diffuse-or-absorbed', reason: 'no-specular-lobe' } as const);

	ws.diffuseTerminatedPower += pArrive * albedo.diffuseAlbedo;
	ws.absorbedPower += pArrive * albedo.absorbedFraction;
	const expectedSpecPower = pArrive * albedo.specularAlbedo;

	if (specRes.outcome === 'continue-specular') {
		// The incident deposit is already recorded, so a dead continuation may leave these scaled.
		scaleThroughputAndPower(ws, specRes.weight, luminance(specRes.weight));
		const pNext = curWalkPower(ws);
		if (pNext > 0 && ws.throughput.every(Number.isFinite)) {
			ws.rouletteResidual += expectedSpecPower - pNext;
			ws.origin = hit.position;
			ws.direction = specRes.outgoingDirection;
			ws.from = { position: hit.position, normal: hit.normal, positionError: hit.positionError };
			ws.lastPath = hit.instancePath;
			if (crossedSheet && ws.ctx.gathersReflected && reflectsBroadly(shading))
				ws.gathering = 'reflected';
			pushChildWalkNode(ws, 'specular', 'density');
			return applyContinuationRoulette(ws, step, lane, physicalDepth);
		}
	}

	ws.rouletteResidual += expectedSpecPower;
	if (depositedHere) {
		ws.currentNode.status = 'terminal';
		ws.currentNode.outcome = 'incident';
		ws.currentNode.expectedChildCount = 0;
	} else {
		terminateNoDepositWalk(
			ws,
			'absorbed',
			canDeposit
				? 'intentionally-excluded-receiver'
				: ownedByPlanarWord
					? 'owned-by-planar-word'
					: gathered
						? 'gathered-at-receiver'
						: 'ordinary-direct-diffuse',
		);
	}
	return false;
}

export function handleNonOpaqueWalkHit(
	ws: ForwardWalkState,
	hit: OpticalHit,
	step: number,
	lane = 0,
	physicalDepth = step,
): boolean {
	const face = hit.mediumInterface;
	if (face.kind === 'thin-sheet') {
		const pBefore = curWalkPower(ws);
		const cos = Math.min(1, Math.abs(dot(ws.direction, hit.normal as Vec3)));
		const sheetAlb = computeSheetDirectionalAlbedo(face, cos, ws.lanes ? ws.lanes.spread() : null);
		if (!sheetAlb.passive) {
			ws.nonPassiveEvents += 1;
			ws.passivityExcess += pBefore * Math.max(0, sheetAlb.reflected + sheetAlb.transmitted - 1);
			ws.labels.add('non-passive-surface');
			ws.omittedMassBound += pBefore;
			ws.unresolved = true;
			ws.unresolvedReason = 'non-passive-sheet';
			terminateNoDepositWalk(ws, 'unresolved', 'non-passive-sheet', pBefore);
			return false;
		}
		let sheetLane = 0;
		const res = scatterForwardSheet(
			hit,
			ws.direction,
			null,
			ws.rng.bounce(step, 'fresnel', { lane }),
			() =>
				ws.rng.bounce(step, 'spare', {
					lane: lane === 0 ? sheetLane++ : 1_000_000 + lane * 1024 + sheetLane++,
				}),
		);
		ws.onPhysicalEvent?.({
			kind: 'sheet',
			path: hit.instancePath,
			outcome: res.outcome,
			eligible: isPlanarSheetEligible(face),
		});
		if (res.outcome === 'absorbed') {
			ws.absorbedPower += pBefore * sheetAlb.absorbed;
			ws.rouletteResidual += pBefore * (sheetAlb.reflected + sheetAlb.transmitted);
			terminateNoDepositWalk(ws, 'absorbed', res.reason);
			return false;
		}
		const rough = (face.roughness ?? 0) > 0;
		// WS1a/A1(1) for A8 sheets: D1 and the raster leave a shadow-off source open
		// (T = 1) through every sheet, so its scattered transmission is not G4's.
		// Sheet reflection has no open counterpart and stays, as on a smooth sheet.
		if (rough && res.outcome === 'transmit' && !ws.emission.shadow) {
			ws.absorbedPower += pBefore;
			ws.labels.add('shadow-disabled-refraction-suppressed');
			terminateNoDepositWalk(ws, 'absorbed', 'shadow-disabled-rough-sheet');
			return false;
		}
		if (ws.gathering !== 'off' && (rough || res.outcome === 'reflect'))
			ws.gathering =
				rough && ws.gathering === 'clear' && ws.ctx.gatheredSheets!.includes(hit.instancePath)
					? 'gathered'
					: 'off';
		else if (ws.gathering !== 'clear') ws.gathering = 'off';
		if (ws.planarWordStage === 0) {
			const owned =
				res.outcome === 'transmit' &&
				isPlanarSheetEligible(face) &&
				(ws.ctx.ownedPlanarWords?.some((w) => w.sheetPath === hit.instancePath) ?? false);
			if (owned) {
				ws.planarWordStage = 1;
				ws.planarWordSheet = hit.instancePath;
			} else {
				ws.planarWordStage = 4;
			}
		} else {
			ws.planarWordStage = 4;
		}
		if (res.fallbackConstant) ws.labels.add('sheet-constant-fallback');
		scaleThroughputAndPower(ws, res.weight, luminance(res.weight));
		ws.absorbedPower += pBefore * sheetAlb.absorbed;
		ws.rouletteResidual += pBefore * (sheetAlb.reflected + sheetAlb.transmitted) - curWalkPower(ws);
		ws.origin = hit.position;
		ws.direction = res.outgoingDirection;
		ws.from = { position: hit.position, normal: hit.normal, positionError: hit.positionError };
		ws.lastPath = hit.instancePath;
		// A8: a rough sheet scatters, so its transmission is S and may deposit.
		// D1 holds a definite G4-owned zero there. Only a smooth sheet is T.
		if (res.outcome === 'reflect')
			pushChildWalkNode(ws, 'sheet-reflection', rough ? 'density' : 'mass');
		else if (rough) pushChildWalkNode(ws, 'transmission', 'density');
		else pushChildWalkNode(ws, 'sheet-transmission', 'mass', res.breaksExchange);
		return applyContinuationRoulette(ws, step, lane, physicalDepth);
	}

	if (face.kind === 'dielectric') {
		ws.gathering = 'off';
		const pBefore = curWalkPower(ws);
		// WS1c per-caster admission: an occurrence whose solid V1 refused has no
		// G4 medium (overlap, containment, non-qualified surface). It is not an
		// unresolved path and does not withhold admitted casters: the ray is
		// absorbed at the refused boundary; raster-only preview fallback labels
		// the presentation approximation.
		const solid = ws.ctx.scene.occurrences.get(hit.instancePath)?.solid;
		if (solid?.status !== 'qualified') {
			ws.absorbedPower += pBefore;
			ws.labels.add('caster-refused-occurrence');
			terminateNoDepositWalk(ws, 'absorbed', 'refused-dielectric-caster');
			return false;
		}
		// WS1a/A1(1): G4 transports no refracted history from a shadow-off source.
		// D1 and the raster leave the straight-through term open (T = 1, no query),
		// so continuing a refracted walk here would count that light twice.
		// Deliberate front-face Fresnel reflection suppression: the open raster/D1
		// direct term carries no specular reflection either, so preserving the
		// reflected lobe here would add an unpaired term at this interface. The
		// whole path is booked absorbed (labelled below) until a paired shadow-off
		// reflection owner exists.
		if (!ws.emission.shadow) {
			ws.absorbedPower += pBefore;
			ws.labels.add('shadow-disabled-refraction-suppressed');
			terminateNoDepositWalk(ws, 'absorbed', 'shadow-disabled-dielectric');
			return false;
		}
		if (ws.lanes?.partsAt(face.medium, ws.stack)) {
			if (ws.stack.length === 0) {
				partWavelengths(ws, ws.lanes, hit, step, lane, physicalDepth);
			} else {
				// Light already inside a solid is rare, and its node may still be folded into: keep the
				// hero alone. The change in power is sampling noise with zero mean, like roulette.
				ws.lanes.collapse();
				syncLanePower(ws, ws.lanes);
				ws.rouletteResidual += pBefore - curWalkPower(ws);
			}
		}
		const pHero = curWalkPower(ws);
		const res = scatterForwardDielectric(
			hit,
			face.medium,
			ws.direction,
			ws.stack,
			ws.lanes ? ws.lanes.heroNm : null,
			ws.rng.bounce(step, 'fresnel', { lane }),
			ws.rng.bounce(step, 'direction-u', { lane }),
			ws.rng.bounce(step, 'direction-v', { lane }),
		);
		if (res.outcome === 'unresolved') {
			ws.omittedMassBound += pHero;
			ws.unresolved = true;
			ws.unresolvedReason = res.reason;
			terminateNoDepositWalk(ws, 'unresolved', res.reason, pHero);
			return false;
		}
		if (res.outcome === 'absorbed') {
			ws.absorbedPower += pHero;
			terminateNoDepositWalk(ws, 'absorbed', res.reason);
			return false;
		}
		ws.onPhysicalEvent?.({
			kind: 'dielectric',
			path: hit.instancePath,
			side: hit.side,
			event: res.event,
			delta: res.delta,
			insideAfter: res.nextStack.some((entry) => entry.occurrencePath === hit.instancePath),
			normal: [hit.normal[0], hit.normal[1], hit.normal[2]],
		});
		scaleThroughputAndPower(ws, [res.weight, res.weight, res.weight], res.weight);
		const pAfter = curWalkPower(ws);
		if (res.bsdfWeight > 1 + 1e-6) {
			ws.nonPassiveEvents += 1;
			ws.passivityExcess += pAfter - pHero;
			ws.labels.add('non-passive-surface');
			ws.omittedMassBound += pHero;
			ws.unresolved = true;
			ws.unresolvedReason = 'non-passive-dielectric';
			terminateNoDepositWalk(ws, 'unresolved', 'non-passive-dielectric', pHero);
			return false;
		}
		ws.absorbedPower += Math.max(0, pHero - pAfter);
		ws.stack = res.nextStack;
		ws.origin = hit.position;
		ws.direction = res.outgoingDirection;
		ws.from = { position: hit.position, normal: hit.normal, positionError: hit.positionError };
		ws.lastPath = hit.instancePath;
		if (ws.planarWordStage === 0) {
			const ownedDirect =
				hit.side === 'front' &&
				(ws.ctx.ownedPlanarWords?.some(
					(w) => w.sheetPath === null && w.solidPath === hit.instancePath,
				) ??
					false);
			if (ownedDirect && res.event === 'transmission') {
				ws.planarWordStage = 2;
				ws.planarWordSolid = hit.instancePath;
			} else if (ownedDirect && res.event === 'reflection' && res.delta) {
				ws.planarWordStage = 3;
				ws.planarWordSolid = hit.instancePath;
			} else {
				ws.planarWordStage = 4;
			}
		} else if (ws.planarWordStage === 1) {
			const ownedPair =
				hit.side === 'front' &&
				ws.planarWordSheet !== null &&
				(ws.ctx.ownedPlanarWords?.some(
					(w) => w.sheetPath === ws.planarWordSheet && w.solidPath === hit.instancePath,
				) ??
					false);
			if (ownedPair && res.event === 'transmission') {
				ws.planarWordStage = 2;
				ws.planarWordSolid = hit.instancePath;
			} else if (ownedPair && res.event === 'reflection' && res.delta) {
				ws.planarWordStage = 3;
				ws.planarWordSolid = hit.instancePath;
			} else {
				ws.planarWordStage = 4;
			}
		} else if (ws.planarWordStage === 2) {
			if (
				res.event === 'transmission' &&
				hit.side === 'back' &&
				ws.planarWordSolid === hit.instancePath
			) {
				ws.planarWordStage = 3;
			} else if (
				res.event === 'reflection' &&
				res.delta &&
				ws.planarWordSolid === hit.instancePath &&
				res.nextStack.some((entry) => entry.occurrencePath === hit.instancePath)
			) {
				ws.planarWordStage = 5;
			} else {
				ws.planarWordStage = 4;
			}
		} else if (ws.planarWordStage === 5) {
			if (
				res.event === 'transmission' &&
				hit.side === 'back' &&
				ws.planarWordSolid === hit.instancePath
			) {
				ws.planarWordStage = 3;
			} else {
				ws.planarWordStage = 4;
			}
		} else {
			ws.planarWordStage = 4;
		}
		// A reflection that remains inside the same dielectric occurrence (Fresnel
		// or total internal reflection) is internal propagation across the solid,
		// not an external bounce. Fold it into the enclosing history event on a
		// new RNG lane of this step, like the rough sheet's internal reflections.
		// The event keeps its full weight, medium stack and roulette, while a
		// grazing TIR chain does not consume the external bounce budget or add
		// history nodes beyond the accepted memory bound.
		const internalReflection =
			res.event === 'reflection' &&
			res.nextStack.some((entry) => entry.occurrencePath === hit.instancePath);
		const measure = res.delta ? 'mass' : 'density';
		if (internalReflection && ws.currentNode.event !== 'launch') {
			const nextFlags = advancePrefixFlags(ws.flags, 'specular');
			ws.flags = nextFlags;
			ws.currentNode.event = 'specular';
			ws.currentNode.measure = measure;
			ws.currentNode.mediumStack = ws.stack.map((entry) => ({
				occurrencePath: entry.occurrencePath,
				mediumKey: entry.medium.key,
			}));
			ws.currentNode.throughput = [ws.throughput[0], ws.throughput[1], ws.throughput[2]];
			ws.currentNode.prefixFlags = nextFlags;
			ws.currentNode.status = 'terminal';
			ws.currentNode.outcome = 'absorbed';
			ws.currentNode.expectedChildCount = 0;
		} else {
			pushChildWalkNode(ws, res.event === 'transmission' ? 'transmission' : 'specular', measure);
		}
		ws.foldSameStep = internalReflection;
		return applyContinuationRoulette(ws, step, lane, physicalDepth);
	}

	return handleOpaqueWalkHit(ws, hit, step, lane, physicalDepth);
}

/** Leave every wavelength but the first waiting at `hit`, and go on with that one. */
function partWavelengths(
	ws: ForwardWalkState,
	lanes: SpectralLanes,
	hit: OpticalHit,
	step: number,
	lane: number,
	physicalDepth: number,
): void {
	const parts = lanes.part();
	ws.onPhysicalEvent?.({ kind: 'part' });
	const {
		currentNode,
		stack,
		flags,
		origin,
		direction,
		from,
		lastPath,
		planarWordStage,
		planarWordSheet,
		planarWordSolid,
	} = ws;
	const branchShare = ws.branchShare / parts.length;
	const at = {
		currentNode,
		stack,
		flags,
		origin,
		direction,
		from,
		lastPath,
		branchShare,
		planarWordStage,
		planarWordSheet,
		planarWordSolid,
	};
	for (let index = parts.length - 1; index >= 0; index--)
		ws.waiting.push({
			lanes: parts[index]!,
			index,
			count: parts.length,
			hit,
			step,
			lane,
			physicalDepth,
			at,
		});
	startBranch(ws, ws.waiting.pop()!);
}

function startBranch(ws: ForwardWalkState, branch: WaitingBranch): void {
	Object.assign(ws, branch.at);
	ws.lanes = branch.lanes;
	ws.gathering = 'off';
	ws.branch = { index: branch.index, count: branch.count };
	ws.onPhysicalEvent?.({ kind: 'resume', branch: branch.index });
	syncLanePower(ws, branch.lanes);
}

/**
 * The branch to go on with. When the root has no room for each of the waiting ones, one is drawn in
 * proportion to its power and carries the power of all: on average every wavelength keeps its own.
 */
export function nextForwardBranch(ws: ForwardWalkState): WaitingBranch | undefined {
	const next = ws.waiting.pop();
	if (!next || ws.waiting.length === 0) return next;
	if (wavelengthsShareRoom(ws.mNodes.length, next.step, ws.limits.maxBounces)) return next;
	const left = [next, ...ws.waiting.splice(0).reverse()];
	const total = left.reduce((sum, { lanes }) => sum + lanes.mean, 0);
	let u = ws.rng.bounce(next.step, 'split-branch', { lane: next.lane }) * total;
	const drawn = left.find(({ lanes }) => (u -= lanes.mean) < 0) ?? next;
	const gain = drawn.lanes.mean > 0 ? total / drawn.lanes.mean : 1;
	drawn.lanes.scale([gain, gain, gain]);
	return {
		...drawn,
		index: next.index,
		count: next.index + 1,
		at: { ...drawn.at, branchShare: drawn.at.branchShare * left.length },
	};
}

/** Take up a waiting branch at its solid; whether it goes on. */
export function resumeForwardBranch(ws: ForwardWalkState, branch: WaitingBranch): boolean {
	ws.foldSameStep = false;
	startBranch(ws, branch);
	return handleNonOpaqueWalkHit(ws, branch.hit, branch.step, branch.lane, branch.physicalDepth);
}

export function finalizeForwardRoot(
	ws: ForwardWalkState,
	history: RootHistoryInput,
	extras: Pick<ForwardRootTraceResult, 'launchTrace' | 'firstCasterOccurrencePath'> = {},
): ForwardRootTraceResult {
	const rawHistory = sealContract(history);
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
	// The admitted record is already an owned frozen copy; cloning it again per
	// root would cost more than tracing the path.
	return Object.freeze({
		...extras,
		rawHistory,
		closedRoot: admitted.ok ? admitted.value : null,
		admissionIssues: freezeContract(
			admitted.ok ? [] : admitted.issues.map((i) => ({ code: i.code, message: i.message })),
		),
		sensorPower,
		exclusiveLedger: ledgerRes.value,
		exclusiveBreakdown: Object.freeze({
			launchPower: ws.launchPower,
			diffuseTerminatedPower: ws.diffuseTerminatedPower,
			absorbedPower: ws.absorbedPower,
			escapedPower: ws.escapedPower,
			interceptedPower: ws.interceptedPower,
			omittedMassBound: ws.omittedMassBound,
			rouletteResidual: ws.rouletteResidual,
			passivityExcess: ws.passivityExcess,
			nonPassiveEvents: ws.nonPassiveEvents,
		}),
		stats: Object.freeze({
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
		}),
		labels: Object.freeze([...ws.labels].sort()),
	});
}
