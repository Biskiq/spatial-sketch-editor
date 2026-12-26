import { describe, expect, it } from 'vitest';
import { scatterForwardDielectric, scatterForwardSheet } from '$lib/render/g4/forward-scattering';

const NX = 21;
const NZ = 31;
const X0 = -1.05;
const Z0 = 0.2;
const DX = 0.1;
const DZ = 0.1;
const E_SUN = 3;
const L_SKY = 1.5;
const SUN_DIR: [number, number, number] = [0, Math.SQRT1_2, -Math.SQRT1_2];
const PANE_X = 0.8;
const PANE_Y0 = 0.2;
const PANE_Y1 = 2.2;
const IOR = 1.5;
/** Sheet plane normal, pointing into the room (+z). The outside normal is -z. */
const SHEET_NORMAL: Vec3 = [0, 0, 1];
const MAX_INTERNAL_BOUNCES = 256;

type Vec3 = readonly [number, number, number];

function fresnelSheet(cosI: number): number {
	const sinT2 = (1 - cosI * cosI) / (IOR * IOR);
	if (sinT2 >= 1) return 1;
	const cosT = Math.sqrt(1 - sinT2);
	const rs = (cosI - IOR * cosT) / (cosI + IOR * cosT);
	const rp = (IOR * cosI - cosT) / (IOR * cosI + cosT);
	const f = (rs * rs + rp * rp) / 2;
	return (1 - f) / (1 + f);
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
function normalize(a: Vec3): Vec3 {
	const len = Math.hypot(a[0], a[1], a[2]);
	return len > 1e-30 ? [a[0] / len, a[1] / len, a[2] / len] : [0, 0, 1];
}

/** Independent unpolarised Fresnel for incident ratio `eta = n_transmitted / n_incident`. */
function fresnel(cosI: number, eta: number): number {
	const c = Math.min(1, Math.max(0, cosI));
	const sin2T = (1 - c * c) / (eta * eta);
	if (sin2T >= 1) return 1;
	const cosT = Math.sqrt(1 - sin2T);
	const rs = (c - eta * cosT) / (c + eta * cosT);
	const rp = (eta * c - cosT) / (eta * c + cosT);
	return 0.5 * (rs * rs + rp * rp);
}

/** Orthonormal frame with +z = n. */
function frame(n: Vec3): { t: Vec3; b: Vec3; n: Vec3 } {
	const seed: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
	const t = normalize(cross(seed, n));
	const b = normalize(cross(n, t));
	return { t, b, n };
}
const toLocal = (v: Vec3, f: { t: Vec3; b: Vec3; n: Vec3 }): Vec3 => [
	dot(v, f.t),
	dot(v, f.b),
	dot(v, f.n),
];
const toWorld = (v: Vec3, f: { t: Vec3; b: Vec3; n: Vec3 }): Vec3 =>
	add(add(scale(f.t, v[0]), scale(f.b, v[1])), scale(f.n, v[2]));

/** Independent GGX VNDF sampler (Dupuy–Benyoub spherical caps, isotropic). */
function sampleVisibleNormal(wo: Vec3, alpha: number, u1: number, u2: number): Vec3 {
	const vh = normalize([alpha * wo[0], alpha * wo[1], wo[2]]);
	const phi = 2 * Math.PI * u1;
	const z = (1 - u2) * (1 + vh[2]) - vh[2];
	const sinTheta = Math.sqrt(Math.max(0, 1 - z * z));
	const h: Vec3 = [sinTheta * Math.cos(phi) + vh[0], sinTheta * Math.sin(phi) + vh[1], z + vh[2]];
	return normalize([alpha * h[0], alpha * h[1], Math.max(1e-9, h[2])]);
}

function smithLambda(w: Vec3, alpha: number): number {
	const z2 = w[2] * w[2];
	if (!(z2 > 0)) return Number.POSITIVE_INFINITY;
	const t = (alpha * alpha * (w[0] * w[0] + w[1] * w[1])) / z2;
	return 0.5 * (Math.sqrt(1 + t) - 1);
}

type InterfaceEvent = { readonly reflect: boolean; readonly wi: Vec3; readonly weight: number };

/**
 * One rough/smooth dielectric interface. Directions are local with the incident
 * medium in +z, `wo.z > 0`. `eta = n_transmitted / n_incident`. Sampling uses the
 * GGX VNDF, per-microfacet Fresnel for event choice, and the height-correlated
 * Smith G2/G1 importance weight (exactly one for a smooth interface).
 */
function interfaceEvent(
	wo: Vec3,
	eta: number,
	roughness: number,
	rand: () => number,
): InterfaceEvent | null {
	if (!(wo[2] > 0)) return null;
	const alpha = roughness * roughness;
	const m: Vec3 = roughness > 0 ? sampleVisibleNormal(wo, alpha, rand(), rand()) : [0, 0, 1];
	const cosM = dot(wo, m);
	if (!(cosM > 0)) return null;
	const F = fresnel(cosM, eta);
	const reflect = F >= 1 || rand() < F;
	if (reflect) {
		const wi = sub(scale(m, 2 * cosM), wo);
		if (!(wi[2] > 0)) return null;
		const weight =
			roughness > 0
				? (1 + smithLambda(wo, alpha)) /
					(1 + smithLambda(wo, alpha) + smithLambda(wi, alpha))
				: 1;
		return { reflect: true, wi, weight };
	}
	const sin2T = (1 - cosM * cosM) / (eta * eta);
	if (sin2T >= 1) {
		const wi = sub(scale(m, 2 * cosM), wo);
		return wi[2] > 0 ? { reflect: true, wi, weight: 1 } : null;
	}
	const cosT = Math.sqrt(1 - sin2T);
	const k = cosM / eta - cosT;
	const wi: Vec3 = [
		-wo[0] / eta + k * m[0],
		-wo[1] / eta + k * m[1],
		-wo[2] / eta + k * m[2],
	];
	if (!(wi[2] < 0)) return null;
	const weight =
		roughness > 0
			? (1 + smithLambda(wo, alpha)) /
				(1 + smithLambda(wo, alpha) + smithLambda(wi, alpha))
			: 1;
	return { reflect: false, wi, weight };
}

type SheetPath =
	| { readonly outcome: 'transmit'; readonly direction: Vec3; readonly weight: number }
	| { readonly outcome: 'reflect'; readonly direction: Vec3; readonly weight: number }
	| { readonly outcome: 'lost'; readonly weight: 0 };

/**
 * Physical zero-thickness rough sheet: two GGX interfaces with incoherent
 * multiple internal reflections. The path weight is the product of per-interface
 * VNDF/Fresnel/Smith importance weights, so reflected and transmitted energy
 * are conserved without any count renormalisation. No direction is discarded:
 * upward-scattered transmission is a valid ceiling-bound path and simply does
 * not deposit on the floor grid.
 */
function traceSheet(k: Vec3, roughness: number, rand: () => number): SheetPath {
	const entrySide = dot(k, SHEET_NORMAL) >= 0 ? 1 : -1;
	const woEntry = scale(k, -1);
	const entryNormal: Vec3 = dot(woEntry, SHEET_NORMAL) >= 0 ? SHEET_NORMAL : scale(SHEET_NORMAL, -1);
	let basis = frame(entryNormal);
	let woL = toLocal(woEntry, basis);
	let weight = 1;
	let eta = IOR;
	let inside = false;
	for (let bounce = 0; bounce < MAX_INTERNAL_BOUNCES; bounce += 1) {
		const ev = interfaceEvent(woL, eta, roughness, rand);
		if (!ev || !(ev.weight > 0)) return { outcome: 'lost', weight: 0 };
		weight *= ev.weight;
		const wiWorld = toWorld(ev.wi, basis);
		if (!inside) {
			if (ev.reflect) {
				return { outcome: 'reflect', direction: wiWorld, weight };
			}
			// Entered the glass: the next face is the opposite interface, where
			// glass is the incident medium and air is transmitted.
			inside = true;
			eta = 1 / IOR;
			const woNext = scale(wiWorld, -1);
			if (!(dot(woNext, basis.n) > 0)) return { outcome: 'lost', weight: 0 };
			woL = toLocal(woNext, basis);
			continue;
		}
		if (ev.reflect) {
			// Internal reflection returns toward the other face; its incident
			// glass side is opposite the current face's incident normal.
			const nextNormal = scale(basis.n, -1);
			basis = frame(nextNormal);
			const woNext = scale(wiWorld, -1);
			if (!(dot(woNext, basis.n) > 0)) return { outcome: 'lost', weight: 0 };
			woL = toLocal(woNext, basis);
			continue;
		}
		if (dot(wiWorld, SHEET_NORMAL) * entrySide < 0)
			return { outcome: 'reflect', direction: wiWorld, weight };
		return { outcome: 'transmit', direction: wiWorld, weight };
	}
	return { outcome: 'lost', weight: 0 };
}

// Vitest's worker RPC times out after 60 s without an event-loop turn, which fails
// the whole run even when every test passes. Long sample loops must yield.
const YIELD_EVERY = 250_000;
const yieldLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

async function straightResidual(roughness: number, sunSamples: number, skySamples: number) {
	// Analytic straight-sheet irradiance, cell-averaged at 0.1 m.
	const sunT = fresnelSheet(Math.abs(SUN_DIR[2]));
	const sunCell = new Float64Array(NX * NZ);
	const skyStraightCell = new Float64Array(NX * NZ);
	const WX = 24, WY = 24;
	const dW = ((2 * PANE_X) / WX) * ((PANE_Y1 - PANE_Y0) / WY);
	for (let iz = 0; iz < NZ; iz++) {
		for (let ix = 0; ix < NX; ix++) {
			const cx0 = X0 + ix * DX;
			const cz0 = Z0 + iz * DZ;
			// Sun cell fraction inside beam x in [-.8,.8], z in [.2,2.2].
			const fx = Math.max(0, Math.min(cx0 + DX, PANE_X) - Math.max(cx0, -PANE_X)) / DX;
			const fz = Math.max(0, Math.min(cz0 + DZ, PANE_Y1) - Math.max(cz0, PANE_Y0)) / DZ;
			sunCell[iz * NX + ix] = E_SUN * Math.abs(SUN_DIR[1]) * sunT * fx * fz;
			// Sky: 3x3 cell quadrature, window midpoint quadrature.
			let acc = 0;
			for (let qz = 0; qz < 3; qz++)
				for (let qx = 0; qx < 3; qx++) {
					const px = cx0 + ((qx + 0.5) / 3) * DX;
					const pz = cz0 + ((qz + 0.5) / 3) * DZ;
					let e = 0;
					for (let iy = 0; iy < WY; iy++) {
						const wy = PANE_Y0 + (iy + 0.5) * ((PANE_Y1 - PANE_Y0) / WY);
						for (let ixw = 0; ixw < WX; ixw++) {
							const wx = -PANE_X + (ixw + 0.5) * ((2 * PANE_X) / WX);
							const dx = wx - px;
							const dy = wy - 0;
							const dz = 0 - pz;
							const r2 = dx * dx + dy * dy + dz * dz;
							const r = Math.sqrt(r2);
							const cosFloor = dy / r;
							const cosPane = pz / r;
							e += fresnelSheet(cosPane) * cosFloor * cosPane / r2 * dW;
						}
					}
					acc += e;
				}
			skyStraightCell[iz * NX + ix] = L_SKY * (acc / 9);
		}
	}
	// Independent rough-sheet reference: two GGX interfaces (alpha = roughness^2)
	// sampled with the visible-normal distribution, per-microfacet Fresnel event
	// choice, height-correlated Smith G2/G1 weights and incoherent internal
	// reflections until the path exits. Forward splat of weighted path flux to
	// the 0.1 m floor cells; upward-scattered paths hit the closed-box ceiling
	// and reflected paths leave the room side, both without floor deposition.
	let seed = 0x9e3779b9;
	const rand = () => {
		seed ^= seed << 13;
		seed ^= seed >>> 17;
		seed ^= seed << 5;
		return ((seed >>> 0) + 0.5) / 4294967296;
	};
	const cellArea = DX * DZ;
	const sunRefCell = new Float64Array(NX * NZ);
	const skyRefCell = new Float64Array(NX * NZ);
	// Production G4 rough-sheet BSDF validation on a paired subset of the same
	// closed-box samples (every PROD_STRIDE-th sun and sky sample), so the
	// production scatterer is compared with the corrected reference without
	// any count renormalisation.
	const PROD_STRIDE = 2;
	const sunProdCell = new Float64Array(NX * NZ);
	const skyProdCell = new Float64Array(NX * NZ);
	const sheetHit = {
		normal: [0, 0, 1],
		mediumInterface: {
			kind: 'thin-sheet',
			transmission: [1, 1, 1],
			sheetColour: [1, 1, 1],
			roughness,
		},
	} as unknown as Parameters<typeof scatterForwardSheet>[0];
	let prodSeed = 0x1234abcd;
	const prodRand = () => {
		prodSeed ^= prodSeed << 13;
		prodSeed ^= prodSeed >>> 17;
		prodSeed ^= prodSeed << 5;
		return ((prodSeed >>> 0) + 0.5) / 4294967296;
	};
	let prodSunIn = 0;
	let prodSunOut = 0;
	let prodSkyIn = 0;
	let prodSkyOut = 0;
	const paneArea = 2 * PANE_X * (PANE_Y1 - PANE_Y0);
	const addCell = (qx: number, qz: number, flux: number, cells: Float64Array) => {
		if (!Number.isFinite(qx) || !Number.isFinite(qz)) return;
		const ix = Math.floor((qx - X0) / DX);
		const iz = Math.floor((qz - Z0) / DZ);
		if (ix < 0 || ix >= NX || iz < 0 || iz >= NZ) return;
		cells[iz * NX + ix]! += flux / cellArea;
	};
	const depositProd = (
		outcome: ReturnType<typeof scatterForwardSheet>,
		px: number,
		py: number,
		sampleFlux: number,
		cells: Float64Array,
		side: 'sun' | 'sky',
	) => {
		if (outcome.outcome === 'absorbed' || !(outcome.weight[0]! > 0)) return;
		const w = outcome.weight[0]!;
		if (side === 'sun') {
			prodSunIn += sampleFlux;
			prodSunOut += sampleFlux * w;
		} else {
			prodSkyIn += sampleFlux;
			prodSkyOut += sampleFlux * w;
		}
		if (outcome.outcome !== 'transmit') return;
		const dir = outcome.outgoingDirection;
		if (!(dir[1] < -1e-9)) return;
		const t = py / -dir[1];
		addCell(px + t * dir[0], t * dir[2], sampleFlux * w, cells);
	};
	const deposit = (
		outcome: SheetPath,
		px: number,
		py: number,
		sampleFlux: number,
		cells: Float64Array,
	) => {
		if (outcome.outcome !== 'transmit' || !(outcome.weight > 0)) return false;
		const dir = outcome.direction;
		if (!(dir[1] < -1e-9)) {
			// Rough transmission scattered upward (or horizontally) reaches the
			// ceiling or wall of the closed box; it is valid flux, not a rejected
			// sample, and does not land on the floor grid.
			return true;
		}
		const t = py / -dir[1];
		addCell(px + t * dir[0], t * dir[2], sampleFlux * outcome.weight, cells);
		return true;
	};
	// Sun: incident pane flux E |n·s| A divided over uniform pane samples. The
	// path weight carries the Fresnel/Smith/multiple-reflection transmission.
	const kSun: Vec3 = [-SUN_DIR[0], -SUN_DIR[1], -SUN_DIR[2]];
	const sunSampleFlux = (E_SUN * Math.abs(SUN_DIR[2]) * paneArea) / sunSamples;
	let sunLost = 0;
	let sunTransmitFlux = 0;
	let sunReflectFlux = 0;
	for (let n = 0; n < sunSamples; n++) {
		const px = -PANE_X + 2 * PANE_X * rand();
		const py = PANE_Y0 + (PANE_Y1 - PANE_Y0) * rand();
		const path = traceSheet(kSun, roughness, rand);
		if (roughness > 0 && n % PROD_STRIDE === 0) {
			const prod = scatterForwardSheet(sheetHit, kSun, null, rand(), prodRand);
			depositProd(prod, px, py, sunSampleFlux * PROD_STRIDE, sunProdCell, 'sun');
		}
		if (path.outcome === 'lost') sunLost += 1;
		if (path.outcome === 'transmit' && path.weight > 0) sunTransmitFlux += sunSampleFlux * path.weight;
		else if (path.outcome === 'reflect' && path.weight > 0) sunReflectFlux += sunSampleFlux * path.weight;
		deposit(path, px, py, sunSampleFlux, sunRefCell);
		if ((n + 1) % YIELD_EVERY === 0) await yieldLoop();
	}
	// Sky: cosine-weighted directions over the outside hemisphere; only
	// directions above the horizon (source y > 0) carry sky radiance. Flux weight
	// is L π A / N per sample for every sky sample, including directions that
	// reflect or scatter upward, with no accepted-count renormalisation.
	let skyLost = 0;
	let skyTransmitFlux = 0;
	let skyReflectFlux = 0;
	const skySampleFlux = (L_SKY * Math.PI * paneArea) / skySamples;
	for (let n = 0; n < skySamples; n++) {
		const u = rand();
		const phi = 2 * Math.PI * rand();
		const r = Math.sqrt(u);
		const lz = Math.sqrt(1 - u);
		const lx = r * Math.cos(phi);
		const ly = r * Math.sin(phi);
		const px = -PANE_X + 2 * PANE_X * rand();
		const py = PANE_Y0 + (PANE_Y1 - PANE_Y0) * rand();
		if (ly <= 0) continue;
		const skyK = [-lx, -ly, lz] as Vec3;
		const path = traceSheet(skyK, roughness, rand);
		if (roughness > 0 && n % PROD_STRIDE === 0) {
			const prod = scatterForwardSheet(sheetHit, skyK, null, rand(), prodRand);
			depositProd(prod, px, py, skySampleFlux * PROD_STRIDE, skyProdCell, 'sky');
		}
		if (path.outcome === 'lost') skyLost += 1;
		if (path.outcome === 'transmit' && path.weight > 0) skyTransmitFlux += skySampleFlux * path.weight;
		else if (path.outcome === 'reflect' && path.weight > 0) skyReflectFlux += skySampleFlux * path.weight;
		deposit(path, px, py, skySampleFlux, skyRefCell);
		if ((n + 1) % YIELD_EVERY === 0) await yieldLoop();
	}
	// Closed-box energy reference: total outgoing flux (both reflection and
	// transmission, over every direction, including upward ceiling paths) must
	// equal the incident sun + sky flux. The straight comparator's analytic
	// transmitted reference is retained for comparison reporting.
	const sunIncomingFlux = E_SUN * Math.abs(SUN_DIR[2]) * paneArea;
	const skyIncomingFlux = L_SKY * paneArea * Math.PI * 0.5;
	const sunPaneFlux = E_SUN * Math.abs(SUN_DIR[2]) * paneArea * sunT;
	let skyIntegral = 0;
	const SKY_QUAD = 4096;
	for (let i = 0; i < SKY_QUAD; i++) {
		const mu = (i + 0.5) / SKY_QUAD;
		skyIntegral += mu * fresnelSheet(mu);
	}
	skyIntegral /= SKY_QUAD;
			// The sky is one half of the pane's z-hemisphere (source y > 0): the
		// azimuth integral is π, not 2π, over the accepted upper-source half.
		const analyticTotalFlux = sunPaneFlux + L_SKY * paneArea * Math.PI * skyIntegral;
	const totalIncoming = sunIncomingFlux + skyIncomingFlux;
	const totalOutgoing = sunTransmitFlux + skyTransmitFlux + sunReflectFlux + skyReflectFlux;
	const totalTransmitFlux = sunTransmitFlux + skyTransmitFlux;
	const straight = sunCell.map((v, i) => v + skyStraightCell[i]!);
	const ref = sunRefCell.map((v, i) => v + skyRefCell[i]!);
	const maxRef = Math.max(...ref);
	const relAll: number[] = [];
	let sqRel = 0, active = 0, fluxS = 0, fluxR = 0;
	for (let i = 0; i < ref.length; i++) {
		const r = ref[i]!;
		const s = straight[i]!;
		fluxS += s * cellArea;
		fluxR += r * cellArea;
		if (r > maxRef * 0.05) {
			const rel = Math.abs(s - r) / r;
			relAll.push(rel);
			sqRel += rel * rel;
			active++;
		}
	}
	relAll.sort((a, b) => a - b);
	const p95 = relAll.length ? relAll[Math.min(relAll.length - 1, Math.floor(relAll.length * 0.95))]! : 0;
	let production: {
		nrms: number;
		p95: number;
		fluxRel: number;
		totalFluxRel: number;
	} | null = null;
	if (roughness > 0) {
		const prod = sunProdCell.map((v, i) => v + skyProdCell[i]!);
		const prodRel: number[] = [];
		let prodSq = 0;
		let prodActive = 0;
		let prodFlux = 0;
		let prodRefFlux = 0;
		for (let i = 0; i < ref.length; i++) {
			const r = ref[i]!;
			const p = prod[i]!;
			prodFlux += p * cellArea;
			prodRefFlux += r * cellArea;
			if (r > maxRef * 0.05) {
				const rel = Math.abs(p - r) / r;
				prodRel.push(rel);
				prodSq += rel * rel;
				prodActive++;
			}
		}
		prodRel.sort((a, b) => a - b);
		const prodP95 = prodRel.length
			? prodRel[Math.min(prodRel.length - 1, Math.floor(prodRel.length * 0.95))]!
			: 0;
		const prodIn = prodSunIn + prodSkyIn;
		const prodOut = prodSunOut + prodSkyOut;
		production = {
			nrms: Math.sqrt(prodSq / Math.max(1, prodActive)),
			p95: prodP95,
			fluxRel: Math.abs(prodFlux - prodRefFlux) / prodRefFlux,
			totalFluxRel: Math.abs(prodOut - prodIn) / prodIn,
		};
	}
	return {
		roughness,
		alpha: roughness * roughness,
		nrms: Math.sqrt(sqRel / Math.max(1, active)),
		p95,
		active,
		fluxRel: Math.abs(fluxS - fluxR) / fluxR,
		sunLostFraction: sunLost / sunSamples,
		skyLostFraction: skyLost / skySamples,
		fluxStraight: fluxS,
		fluxRough: fluxR,
		totalTransmitFlux,
		totalReflectFlux: sunReflectFlux + skyReflectFlux,
		totalOutgoingFlux: totalOutgoing,
		totalIncomingFlux: totalIncoming,
		// Closed-box energy conservation: reflected + transmitted outgoing flux
		// over all directions matches incident source flux within the 1% gate.
		totalFluxRel: Math.abs(totalOutgoing - totalIncoming) / totalIncoming,
		transmitFluxRel: Math.abs(totalTransmitFlux - analyticTotalFlux) / analyticTotalFlux,
		analyticTotalFlux,
		production,
	};
}


const SOLID_THICKNESS = 0.012;
const SOLID_NORMAL_ENTRY: Vec3 = [0, 0, -1];
const SOLID_NORMAL_EXIT: Vec3 = [0, 0, 1];

type SolidPath =
	| { readonly outcome: 'transmit'; readonly direction: Vec3; readonly weight: number; readonly position: Vec3 }
	| { readonly outcome: 'reflect'; readonly direction: Vec3; readonly weight: number }
	| { readonly outcome: 'lost'; readonly weight: 0 };

/** Independent two-interface solid slab trace with incoherent internal reflections. */
function traceSolidReference(
	k: Vec3,
	px: number,
	py: number,
	roughness: number,
	rand: () => number,
): SolidPath {
	let pos: Vec3 = [px, py, -SOLID_THICKNESS];
	let dir = k;
	let inside = false;
	let weight = 1;
	for (let bounce = 0; bounce < MAX_INTERNAL_BOUNCES; bounce += 1) {
		// Local +z faces the incident medium: outside normal at entry, inside
		// normal at exit; this is the same face convention as interfaceEvent.
		const n: Vec3 = dir[2] > 0 ? SOLID_NORMAL_ENTRY : SOLID_NORMAL_EXIT;
		const f = frame(n);
		const wo = scale(dir, -1);
		const woL = toLocal(wo, f);
		const eta = inside ? 1 / IOR : IOR;
		const ev = interfaceEvent(woL, eta, roughness, rand);
		if (!ev || !(ev.weight > 0)) return { outcome: 'lost', weight: 0 };
		weight *= ev.weight;
		const wi = toWorld(ev.wi, f);
		if (!inside) {
			if (ev.reflect) return { outcome: 'reflect', direction: wi, weight };
			inside = true;
			dir = wi;
			if (!(dir[2] > 0)) return { outcome: 'lost', weight: 0 };
			const t = (0 - pos[2]) / dir[2];
			pos = add(pos, scale(dir, t));
			continue;
		}
		if (ev.reflect) {
			dir = wi;
			const targetZ = dir[2] > 0 ? 0 : -SOLID_THICKNESS;
			if (!(Math.abs(dir[2]) > 1e-12)) return { outcome: 'lost', weight: 0 };
			const t = (targetZ - pos[2]) / dir[2];
			if (!(t >= 0)) return { outcome: 'lost', weight: 0 };
			pos = add(pos, scale(dir, t));
			continue;
		}
		// Exited the solid. A ray leaving toward +z enters the room; a ray
		// leaving through the entry face returns to the source side.
		return wi[2] > 0
			? { outcome: 'transmit', direction: wi, weight, position: pos }
			: { outcome: 'reflect', direction: wi, weight };
	}
	return { outcome: 'lost', weight: 0 };
}

const SOLID_MEDIUM = {
	key: 'w6a-frosted-solid',
	transmittance: [1, 1, 1] as [number, number, number],
	distance: 1,
	refraction: { kind: 'constant' as const, ior: IOR },
	roughness: 0.2,
};

function solidHit(
	ng: Vec3,
	ns: Vec3,
	side: 'front' | 'back',
	pos: Vec3,
): Parameters<typeof scatterForwardDielectric>[0] {
	return {
		distance: 0,
		position: pos,
		positionError: 0,
		instancePath: 'w6a-frosted-solid',
		identity: null,
		meshRevision: 'w6a',
		sourceTriangle: 0,
		groupIndex: 0,
		materialIndex: 0,
		materialId: 'w6a',
		localRole: null,
		vertices: [0, 1, 2],
		barycentric: [1, 0, 0],
		side,
		receives: false,
		normal: ng,
		windingParity: 1,
		shading: { normal: ns, basis: { kind: 'sampling', axis: [1, 0, 0] } },
		uv: {},
		coverage: { opacity: 1, mip: 0 },
		mediumInterface: { kind: 'dielectric', medium: SOLID_MEDIUM },
	} as unknown as Parameters<typeof scatterForwardDielectric>[0];
}

/** Production G4 solid slab trace through scatterForwardDielectric. */
function traceSolidProduction(
	k: Vec3,
	px: number,
	py: number,
	roughness: number,
	rand: () => number,
): SolidPath {
	const medium = { ...SOLID_MEDIUM, roughness };
	let pos: Vec3 = [px, py, -SOLID_THICKNESS];
	let dir = k;
	let stack: Parameters<typeof scatterForwardDielectric>[3] = [];
	let weight = 1;
	for (let bounce = 0; bounce < MAX_INTERNAL_BOUNCES; bounce += 1) {
		let hit: Parameters<typeof scatterForwardDielectric>[0];
		if (stack.length === 0) {
			if (!(dir[2] > 0)) return { outcome: 'lost', weight: 0 };
			hit = solidHit(SOLID_NORMAL_ENTRY, SOLID_NORMAL_ENTRY, 'front', pos);
		} else if (dir[2] > 0) {
			hit = solidHit(SOLID_NORMAL_EXIT, SOLID_NORMAL_ENTRY, 'back', pos);
		} else if (dir[2] < 0) {
			hit = solidHit(SOLID_NORMAL_ENTRY, SOLID_NORMAL_EXIT, 'back', pos);
		} else {
			return { outcome: 'lost', weight: 0 };
		}
		const res = scatterForwardDielectric(
			hit,
			medium,
			dir,
			stack,
			null,
			rand(),
			rand(),
			rand(),
		);
		if (res.outcome !== 'scatter') return { outcome: 'lost', weight: 0 };
		weight *= res.weight;
		dir = res.outgoingDirection as Vec3;
		stack = res.nextStack;
		if (stack.length === 0) {
			return dir[2] > 0
				? { outcome: 'transmit', direction: dir, weight, position: pos }
				: { outcome: 'reflect', direction: dir, weight };
		}
		const targetZ = dir[2] > 0 ? 0 : -SOLID_THICKNESS;
		if (!(Math.abs(dir[2]) > 1e-12)) return { outcome: 'lost', weight: 0 };
		const t = (targetZ - pos[2]) / dir[2];
		if (!(t >= 0)) return { outcome: 'lost', weight: 0 };
		pos = add(pos, scale(dir, t));
	}
	return { outcome: 'lost', weight: 0 };
}

export async function solidResidual(roughness: number, sunSamples: number, skySamples: number) {
	const NX = 21, NZ = 31, X0 = -1.05, Z0 = 0.2, DX = 0.1, DZ = 0.1;
	const cellArea = DX * DZ;
	const paneArea = 2 * PANE_X * (PANE_Y1 - PANE_Y0);
	const refCell = new Float64Array(NX * NZ);
	const prodCell = new Float64Array(NX * NZ);
	const addCell = (qx: number, qz: number, flux: number, cells: Float64Array) => {
		if (!Number.isFinite(qx) || !Number.isFinite(qz)) return;
		const ix = Math.floor((qx - X0) / DX);
		const iz = Math.floor((qz - Z0) / DZ);
		if (ix < 0 || ix >= NX || iz < 0 || iz >= NZ) return;
		cells[iz * NX + ix]! += flux / cellArea;
	};
	let seed = 0x5eed1234;
	const rand = () => {
		seed ^= seed << 13;
		seed ^= seed >>> 17;
		seed ^= seed << 5;
		return ((seed >>> 0) + 0.5) / 4294967296;
	};
	const PROD_STRIDE = 2;
	let prodSeed = 0x4321dcba;
	const prodRand = () => {
		prodSeed ^= prodSeed << 13;
		prodSeed ^= prodSeed >>> 17;
		prodSeed ^= prodSeed << 5;
		return ((prodSeed >>> 0) + 0.5) / 4294967296;
	};
	let inFlux = 0, outFlux = 0;
	let prodInFlux = 0, prodOutFlux = 0;
	const sunSampleFlux = (E_SUN * Math.abs(SUN_DIR[2]) * paneArea) / sunSamples;
	const kSun: Vec3 = [-SUN_DIR[0], -SUN_DIR[1], -SUN_DIR[2]];
	const deposit = (
		path: SolidPath,
		sampleFlux: number,
		cells: Float64Array,
		side: 'ref' | 'prod',
	) => {
		if (path.outcome === 'lost' || !(path.weight > 0)) return;
		if (side === 'ref') {
			inFlux += sampleFlux;
			outFlux += sampleFlux * path.weight;
		} else {
			prodInFlux += sampleFlux;
			prodOutFlux += sampleFlux * path.weight;
		}
		if (path.outcome !== 'transmit') return;
		const dir = path.direction;
		if (!(dir[1] < -1e-9)) return;
		const t = path.position[1] / -dir[1];
		addCell(path.position[0] + t * dir[0], path.position[2] + t * dir[2], sampleFlux * path.weight, cells);
	};
	for (let n = 0; n < sunSamples; n++) {
		const px = -PANE_X + 2 * PANE_X * rand();
		const py = PANE_Y0 + (PANE_Y1 - PANE_Y0) * rand();
		const path = traceSolidReference(kSun, px, py, roughness, rand);
		deposit(path, sunSampleFlux, refCell, 'ref');
		if (n % PROD_STRIDE === 0) {
			const prod = traceSolidProduction(kSun, px, py, roughness, prodRand);
			deposit(prod, sunSampleFlux * PROD_STRIDE, prodCell, 'prod');
		}
		if ((n + 1) % YIELD_EVERY === 0) await yieldLoop();
	}
	const skySampleFlux = (L_SKY * Math.PI * paneArea) / skySamples;
	for (let n = 0; n < skySamples; n++) {
		const u = rand(), phi = 2 * Math.PI * rand();
		const r = Math.sqrt(u), lz = Math.sqrt(1 - u);
		const lx = r * Math.cos(phi), ly = r * Math.sin(phi);
		const px = -PANE_X + 2 * PANE_X * rand();
		const py = PANE_Y0 + (PANE_Y1 - PANE_Y0) * rand();
		if (ly <= 0) continue;
		const k: Vec3 = [-lx, -ly, lz];
		const path = traceSolidReference(k, px, py, roughness, rand);
		deposit(path, skySampleFlux, refCell, 'ref');
		if (n % PROD_STRIDE === 0) {
			const prod = traceSolidProduction(k, px, py, roughness, prodRand);
			deposit(prod, skySampleFlux * PROD_STRIDE, prodCell, 'prod');
		}
		if ((n + 1) % YIELD_EVERY === 0) await yieldLoop();
	}
	const maxRef = Math.max(...refCell);
	let prodSq = 0, prodActive = 0, prodFlux = 0, refFlux = 0;
	const prodRel: number[] = [];
	for (let i = 0; i < refCell.length; i++) {
		const r = refCell[i]!;
		const pr = prodCell[i]!;
		refFlux += r * cellArea;
		prodFlux += pr * cellArea;
		if (r > maxRef * 0.05) {
			const rel = Math.abs(pr - r) / r;
			prodRel.push(rel);
			prodSq += rel * rel;
			prodActive += 1;
		}
	}
	prodRel.sort((a, b) => a - b);
	const p95 = prodRel.length ? prodRel[Math.min(prodRel.length - 1, Math.floor(prodRel.length * 0.95))]! : 0;
	return {
		roughness,
		active: prodActive,
		nrms: Math.sqrt(prodSq / Math.max(1, prodActive)),
		p95,
		fluxRel: Math.abs(prodFlux - refFlux) / refFlux,
		totalFluxRel: Math.abs(outFlux - inFlux) / inFlux,
		productionTotalFluxRel: Math.abs(prodOutFlux - prodInFlux) / prodInFlux,
	};
}

describe('Stage 6b WS1e · W6a rough-sheet measurement (independent reference)', () => {
	it('validates the smooth closed-box reference and records the roughness 0.2 gate result', async () => {
		// Closed room with a 1.6 m x 2.0 m window in the z=0 wall, sun at 45°, overcast
		// sky L=1.5, floor cells on a 0.1 m grid. The straight comparator is an
		// independent analytic straight-sheet model (cell-integrated T at local
		// incidence), not a call into the D1 solver. The rough reference is a
		// closed-box physical sheet: two GGX interfaces with VNDF sampling, exact
		// Fresnel event choice, Smith G2/G1 weights, and incoherent internal
		// reflections until each ray exits. All physical paths are weighted (no
		// accepted-count renormalisation) and upward-scattered ceiling paths are
		// retained as valid flux.
		const smooth = await straightResidual(0, 8_000_000, 6_000_000);
		console.log('SMOOTH', JSON.stringify(smooth));
		// Smooth reference must match the straight-sheet analytic comparator within
		// the D1 local/flux gates (the comparator is not a D1 solver invocation).
		expect(smooth.nrms).toBeLessThan(0.03);
		expect(smooth.p95).toBeLessThan(0.1);
		expect(smooth.fluxRel).toBeLessThan(0.01);
		expect(smooth.totalFluxRel).toBeLessThan(0.01);

		const rough = await straightResidual(0.2, 12_000_000, 8_000_000);
		console.log('ROUGH', JSON.stringify(rough));
		// Closed-box energy is conserved within the 1% flux gate over all
		// outgoing directions (reflected + transmitted, including upward-scattered
		// ceiling paths); the floor local shape fails the D1 gates (5% NRMS /
		// 10% p95), so A8 routes rough-sheet T to G4.
		expect(rough.totalFluxRel).toBeLessThan(0.01);
		expect(Math.max(rough.nrms / 0.05, rough.p95 / 0.1)).toBeGreaterThan(1);
		expect(rough.sunLostFraction + rough.skyLostFraction).toBeLessThan(0.01);
		// Production G4 rough-sheet BSDF against the corrected closed-box reference:
		// shape within the D1 local gates (<= 3% NRMS, 10% p95) and energy/flux <= 1%.
		expect(rough.production).not.toBeNull();
		expect(rough.production!.nrms).toBeLessThan(0.03);
		expect(rough.production!.p95).toBeLessThan(0.1);
		expect(rough.production!.fluxRel).toBeLessThan(0.01);
		expect(rough.production!.totalFluxRel).toBeLessThan(0.01);
	}, 240000);

	it('validates the frosted solid slab at roughness 0.2 against the closed-box reference', async () => {
		const solid = await solidResidual(0.2, 12_000_000, 8_000_000);
		console.log('SOLID', JSON.stringify(solid));
		// Closed-box energy conservation for the reference trace, and production
		// G4 solid scattering against that reference within D1 local/SE gates
		// (<= 3% NRMS, <= 10% p95, <= 1% flux, <= 1% outgoing energy).
		expect(solid.totalFluxRel).toBeLessThan(0.01);
		expect(solid.productionTotalFluxRel).toBeLessThan(0.01);
		expect(solid.nrms).toBeLessThan(0.03);
		expect(solid.p95).toBeLessThan(0.1);
		expect(solid.fluxRel).toBeLessThan(0.01);
	}, 360000);
});
