/**
 * G4 CP3B · GPU-resident `ws6-neumann-1` reconstruction on the Canvas device.
 *
 * Executes the exact nonnegative 4-step Horner series
 *
 *   (I + D)⁻⁴ = Σ_{k=0}^{T-1} C(k+3, 3) Bᵏ / (1 + τ)^{k+4},  B = τI − D ≥ 0
 *
 * directly on GPU-resident per-cell extensive/density buffers using double-float
 * (`vec2f(hi, lo)` ≈ 48-bit significand) arithmetic so explicit 4-step residuals
 * `‖(I + D)⁴ x − light‖_∞ / ‖light‖_∞` stay far below `WS6_PCG_RESIDUAL_GUARD` (1e-8),
 * mass conservation stays below `WS6_MASS_RELATIVE_TOLERANCE` (1e-8), and nonnegative
 * inputs remain strictly nonnegative without clamping.
 *
 * Any component whose series exceeds 64 terms (`seriesOf(tau) === null`) or any lane
 * that fails residual, mass, finiteness, or positivity checks is reported fail-closed
 * so the caller falls back cleanly to exact CPU FP64 PCG.
 */
import { FOLDED, folded, PLACE } from '../gpu-view/folding';
import {
	ws6LaneShapeOf,
	WS6_MASS_RELATIVE_TOLERANCE,
	WS6_NEUMANN_STEPS,
	WS6_PCG_RESIDUAL_GUARD,
	type Ws6LaneExtensiveInput,
	type Ws6LaneReconstructionResult,
	type Ws6LaneShape,
	type Ws6NeumannOperator,
} from '../g4/ws6-reconstruction';
import type { LaneHelper } from '../g4/shared-lanes';
import type { CapacityLease, OpticalCapacity } from '../optics/capacity';
import {
	COMPUTE,
	hasRoom,
	MAP_READ,
	openDevice,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
} from '../gpu-view/device';
import { createFaults, keepOpening } from '../gpu-view/faults';
import { letGo } from '../gpu-view/let-go';

const SERIES_TOLERANCE = 1e-15;
const MOST_TERMS = 128;

/** Split an IEEE-754 float64 into exact double-float `(hi, lo)` where `hi + lo ≈ v`. */
export function splitF64ToDf(v: number): readonly [number, number] {
	const hi = Math.fround(v);
	const lo = Math.fround(v - hi);
	return [hi, lo];
}

function seriesOfGpu(tau: number): Float64Array | null {
	const ratio = tau / (1 + tau);
	const enough = SERIES_TOLERANCE / (1 + 2 * tau) ** WS6_NEUMANN_STEPS;
	const terms: number[] = [];
	for (let k = 0, scale = (1 + tau) ** -WS6_NEUMANN_STEPS; k < MOST_TERMS; k++) {
		const term = (scale * ((k + 1) * (k + 2) * (k + 3))) / 6;
		terms.push(term);
		scale /= 1 + tau;
		const next = (ratio * (k + 4)) / (k + 1);
		if (next < 1 && (term * tau ** k * next) / (1 - next) < enough) return Float64Array.from(terms);
	}
	return null;
}

/** Packed GPU-resident operator for `ws6-neumann-1` across all eligible components. */
export type PackedGpuNeumannOperator = {
	readonly operatorKey: string;
	readonly cellCount: number;
	readonly edgeCount: number;
	readonly maxTerms: number;
	/** True iff every component in the operator admits a nonnegative series. */
	readonly allSeriesEligible: boolean;
	/** Global cell indices of components that must fall back to CPU PCG. */
	readonly ineligibleComponentIndices: readonly number[];
	readonly rowStart: Uint32Array;
	readonly colIdx: Uint32Array;
	/** Double-float `(hi, lo)` pairs (`2 * edgeCount` f32). */
	readonly colWeightDf: Float32Array;
	/** Double-float `(hi, lo)` pairs (`2 * cellCount` f32). */
	readonly ownWeightDf: Float32Array;
	readonly cellTauDf: Float32Array;
	readonly cellAreaDf: Float32Array;
	/** Per-cell series term table offset (`cellComp[i] * MOST_TERMS`). */
	readonly cellComp: Uint32Array;
	readonly compCount: number;
	/** CSR ranges of global cell indices per connected component (`compCount + 1`). */
	readonly compCellStart: Uint32Array;
	readonly compCellIdx: Uint32Array;
	/** Double-float `(hi, lo)` pairs (`compCount * MOST_TERMS * 2` f32). */
	readonly compTermsDf: Float32Array;
	readonly compTermCounts: Uint32Array;
};

const PACKED_OP_CACHE = new WeakMap<Ws6NeumannOperator, PackedGpuNeumannOperator>();

/** Pack a `Ws6NeumannOperator` into flat CSR + double-float arrays ready for Canvas GPU upload. */
export function packWs6OperatorForGpu(operator: Ws6NeumannOperator): PackedGpuNeumannOperator {
	const cached = PACKED_OP_CACHE.get(operator);
	if (cached) return cached;
	const packed = packWs6LaneShapeForGpu(ws6LaneShapeOf(operator), operator.operatorKey);
	PACKED_OP_CACHE.set(operator, packed);
	return packed;
}

let laneShapeSerial = 0;

/** Pack a `Ws6LaneShape` directly (as handed to `LaneHelper.solve`) for GPU reconstruction. */
export function packWs6LaneShapeForGpu(
	shape: Ws6LaneShape,
	operatorKey = `ws6-lane-shape:${++laneShapeSerial}`,
): PackedGpuNeumannOperator {
	const { areas, components } = shape;
	const n = areas.length;
	const compCount = components.length;
	const own = new Float64Array(n);
	const cellTau = new Float64Array(n);
	const cellComp = new Uint32Array(n);
	const compTermCounts = new Uint32Array(compCount);
	const compTermsDf = new Float32Array(Math.max(1, compCount) * MOST_TERMS * 2);
	const rowDegree = new Uint32Array(n);
	const ineligibleComponentIndices: number[] = [];

	for (let ci = 0; ci < compCount; ci++) {
		const { globalIndices, pcg } = components[ci]!;
		if (pcg.invalid) {
			ineligibleComponentIndices.push(ci);
			continue;
		}
		for (let i = 0; i < globalIndices.length; i++) cellComp[globalIndices[i]!] = ci;
		for (let e = 0; e < pcg.quarter.length; e++) {
			const ga = globalIndices[pcg.a[e]!]!;
			const gb = globalIndices[pcg.b[e]!]!;
			const q = pcg.quarter[e]!;
			own[ga] = own[ga]! + q;
			own[gb] = own[gb]! + q;
			rowDegree[ga] = rowDegree[ga]! + 1;
			rowDegree[gb] = rowDegree[gb]! + 1;
		}
	}

	let maxTerms = 0;
	for (let ci = 0; ci < compCount; ci++) {
		const { globalIndices, pcg } = components[ci]!;
		if (pcg.invalid) continue;
		let tau = 0;
		for (let i = 0; i < globalIndices.length; i++) {
			const gIdx = globalIndices[i]!;
			const diag = own[gIdx]! / areas[gIdx]!;
			own[gIdx] = diag;
			if (diag > tau) tau = diag;
		}
		const terms = seriesOfGpu(tau);
		if (!terms) {
			ineligibleComponentIndices.push(ci);
			continue;
		}
		if (terms.length > maxTerms) maxTerms = terms.length;
		compTermCounts[ci] = terms.length;
		for (let k = 0; k < terms.length; k++) {
			const [hi, lo] = splitF64ToDf(terms[k]!);
			const off = (ci * MOST_TERMS + k) * 2;
			compTermsDf[off] = hi;
			compTermsDf[off + 1] = lo;
		}
		for (let i = 0; i < globalIndices.length; i++) {
			const gIdx = globalIndices[i]!;
			cellTau[gIdx] = tau;
			own[gIdx] = tau - own[gIdx]!;
		}
	}

	const rowStart = new Uint32Array(n + 1);
	for (let i = 0; i < n; i++) rowStart[i + 1] = rowStart[i]! + rowDegree[i]!;
	const edgeCount = rowStart[n]!;
	const colIdx = new Uint32Array(Math.max(1, edgeCount));
	const colWeightDf = new Float32Array(Math.max(1, edgeCount) * 2);
	const cursor = rowStart.slice();

	for (let ci = 0; ci < compCount; ci++) {
		const { globalIndices, pcg } = components[ci]!;
		if (pcg.invalid) continue;
		for (let e = 0; e < pcg.quarter.length; e++) {
			const ga = globalIndices[pcg.a[e]!]!;
			const gb = globalIndices[pcg.b[e]!]!;
			const q = pcg.quarter[e]!;
			const posA = cursor[ga]!;
			cursor[ga] = posA + 1;
			colIdx[posA] = gb;
			const [hiA, loA] = splitF64ToDf(q / areas[ga]!);
			colWeightDf[2 * posA] = hiA;
			colWeightDf[2 * posA + 1] = loA;

			const posB = cursor[gb]!;
			cursor[gb] = posB + 1;
			colIdx[posB] = ga;
			const [hiB, loB] = splitF64ToDf(q / areas[gb]!);
			colWeightDf[2 * posB] = hiB;
			colWeightDf[2 * posB + 1] = loB;
		}
	}

	const ownWeightDf = new Float32Array(Math.max(1, n) * 2);
	const cellTauDf = new Float32Array(Math.max(1, n) * 2);
	const cellAreaDf = new Float32Array(Math.max(1, n) * 2);
	for (let i = 0; i < n; i++) {
		const [oHi, oLo] = splitF64ToDf(own[i]!);
		ownWeightDf[2 * i] = oHi;
		ownWeightDf[2 * i + 1] = oLo;
		const [tHi, tLo] = splitF64ToDf(cellTau[i]!);
		cellTauDf[2 * i] = tHi;
		cellTauDf[2 * i + 1] = tLo;
		const [aHi, aLo] = splitF64ToDf(areas[i]!);
		cellAreaDf[2 * i] = aHi;
		cellAreaDf[2 * i + 1] = aLo;
	}

	const compCellStart = new Uint32Array(compCount + 1);
	let totalCompCells = 0;
	for (let ci = 0; ci < compCount; ci++) {
		compCellStart[ci] = totalCompCells;
		totalCompCells += components[ci]!.globalIndices.length;
	}
	compCellStart[compCount] = totalCompCells;
	const compCellIdx = new Uint32Array(Math.max(1, totalCompCells));
	for (let ci = 0; ci < compCount; ci++) {
		const { globalIndices } = components[ci]!;
		const base = compCellStart[ci]!;
		for (let k = 0; k < globalIndices.length; k++) compCellIdx[base + k] = globalIndices[k]!;
	}

	return {
		operatorKey,
		cellCount: n,
		edgeCount,
		maxTerms,
		allSeriesEligible: ineligibleComponentIndices.length === 0,
		ineligibleComponentIndices,
		rowStart,
		colIdx,
		colWeightDf,
		ownWeightDf,
		cellTauDf,
		cellAreaDf,
		cellComp,
		compCount,
		compCellStart,
		compCellIdx,
		compTermsDf,
		compTermCounts,
	};
}

/**
 * Exact per-component numerical acceptance check matching `ws6-reconstruction.ts`:
 * - checks per-component mass conservation relative to each component's own `sum(A_i |x_i|)`
 *   (catching mass loss in a tiny `1e-10` disconnected component beside a unit component),
 * - checks per-component relative residual `max|A_i (r_i - l_i)| / max|A_i l_i|`,
 * - enforces strict physical nonnegativity (`minValue >= 0`, never clamping negatives).
 */
export function verifyLaneComponentsFp64(input: {
	readonly shape: Ws6LaneShape;
	readonly inputDensities: ArrayLike<number>;
	readonly solvedDensities: ArrayLike<number>;
	readonly reconstructedRhs?: ArrayLike<number>;
	readonly nonnegative: boolean;
}): GpuNeumannLaneCheck {
	const { shape, inputDensities, solvedDensities, reconstructedRhs, nonnegative } = input;
	const { areas, components } = shape;
	let laneMassIn = 0;
	let laneMassOut = 0;
	let laneAbsMassIn = 0;
	let maxCompDrift = 0;
	let maxResInf = 0;
	let minValue = Number.POSITIVE_INFINITY;
	let bad = false;
	let negativeInput = false;

	for (let ci = 0; ci < components.length; ci++) {
		const { globalIndices } = components[ci]!;
		let cMassIn = 0;
		let cMassOut = 0;
		let cAbsMassIn = 0;
		let cMaxRes = 0;
		let cMaxRhs = 0;
		let cAnyNonZero = false;
		for (let k = 0; k < globalIndices.length; k++) {
			const i = globalIndices[k]!;
			const a = areas[i]!;
			const li = inputDensities[i]!;
			const xi = solvedDensities[i]!;
			if (!Number.isFinite(li) || !Number.isFinite(xi)) bad = true;
			if (nonnegative && li < 0) negativeInput = true;
			if (li !== 0 || xi !== 0) cAnyNonZero = true;
			if (xi < minValue) minValue = xi;
			const mIn = a * li;
			const mOut = a * xi;
			cMassIn += mIn;
			cMassOut += mOut;
			cAbsMassIn += Math.abs(mIn);
			if (reconstructedRhs) {
				const ri = reconstructedRhs[i]!;
				if (!Number.isFinite(ri)) bad = true;
				cMaxRes = Math.max(cMaxRes, Math.abs(a * (ri - li)));
				cMaxRhs = Math.max(cMaxRhs, Math.abs(mIn));
			}
		}
		if (cAnyNonZero) {
			const cScale = Math.max(1e-30, cAbsMassIn);
			const cDrift = Math.abs(cMassOut - cMassIn) / cScale;
			if (cDrift > maxCompDrift) maxCompDrift = cDrift;
			const cResInf = cMaxRhs > 0 ? cMaxRes / cMaxRhs : cMaxRes;
			if (cResInf > maxResInf) maxResInf = cResInf;
		}
		laneMassIn += cMassIn;
		laneMassOut += cMassOut;
		laneAbsMassIn += cAbsMassIn;
	}
	if (!Number.isFinite(minValue)) minValue = 0;
	const massRelativeError = Math.abs(laneMassOut - laneMassIn) / Math.max(1e-30, laneAbsMassIn);
	let reason: string | undefined;
	if (
		bad ||
		!Number.isFinite(maxResInf) ||
		!Number.isFinite(massRelativeError) ||
		!Number.isFinite(maxCompDrift)
	) {
		reason = 'non-finite';
	} else if (maxResInf > WS6_PCG_RESIDUAL_GUARD) {
		reason = `residual:${maxResInf.toExponential(2)}`;
	} else if (maxCompDrift > WS6_MASS_RELATIVE_TOLERANCE) {
		reason = `component-mass:${maxCompDrift.toExponential(2)}`;
	} else if (massRelativeError > WS6_MASS_RELATIVE_TOLERANCE) {
		reason = `mass:${massRelativeError.toExponential(2)}`;
	} else if (nonnegative && (minValue < 0 || negativeInput)) {
		reason = `negative:${minValue.toExponential(2)}`;
	}
	return {
		ok: reason === undefined,
		residualInf: maxResInf,
		massBefore: laneMassIn,
		massAfter: laneMassOut,
		massRelativeError,
		maxComponentMassDrift: maxCompDrift,
		minValue,
		...(reason ? { reason } : {}),
	};
}

/**
 * WGSL double-float `ws6-neumann-1` reconstruction kernels:
 * - `hornerStep`: `next[l, i] = B * now[l, i] + terms[comp, k] * light[l, i]`
 * - `forwardStep`: `next[l, i] = (1 + tau) * now[l, i] - B * now[l, i]` (computes `(I + D) x`)
 * - `verifyLane`: computes per-lane max residual, max RHS, massIn, massOut, minVal, nonFinite
 */
/** Numbers told of a component: residual, drift, light before and after and its size as pairs, least value. */
export const PART_WORDS = 9;
export const RECONSTRUCT_NEUMANN_WGSL = /* wgsl */ `
struct RecUniforms {
	cellCount: u32,
	laneCount: u32,
	stepK: u32,
	mode: u32,
	colIdxOff: u32,
	cellCompOff: u32,
	compCountsOff: u32,
	ownOff: u32,
	tauOff: u32,
	compTermsOff: u32,
	oneBits: u32,
	_p1: u32,
}

@group(0) @binding(0) var<uniform> u: RecUniforms;
/** Packed u32 operator tables: [rowStart | colIdx | cellComp | compTermCounts]. */
@group(0) @binding(1) var<storage, read> opU32: array<u32>;
/** Packed double-float operator tables: [colWeight | ownWeight | cellTau | cellArea | compTerms]. */
@group(0) @binding(2) var<storage, read> opDf: array<vec2f>;
@group(0) @binding(3) var<storage, read> lightIn: array<vec2f>;
@group(0) @binding(4) var<storage, read> bufIn: array<vec2f>;
@group(0) @binding(5) var<storage, read_write> bufOut: array<vec2f>;

// Runtime uniform one = 1.0f defeats Metal/Dawn fast-math algebraic reassociation
// that would otherwise collapse Knuth TwoSum (a - (s - (s - a))) to 0.0f.
fn twoSum(a: f32, b: f32, one: f32) -> vec2f {
	let s = fma(a, one, b);
	let bb = fma(s, one, -a);
	let aa = fma(s, one, -bb);
	let err = fma(a, one, -aa) + fma(b, one, -bb);
	return vec2f(s, err);
}

fn quickTwoSum(a: f32, b: f32, one: f32) -> vec2f {
	let s = fma(a, one, b);
	let err = fma(b, one, -(fma(s, one, -a)));
	return vec2f(s, err);
}

fn dfAdd(a: vec2f, b: vec2f, one: f32) -> vec2f {
	let s = twoSum(a.x, b.x, one);
	let t = twoSum(a.y, b.y, one);
	let c = quickTwoSum(s.x, fma(s.y, one, t.x), one);
	return quickTwoSum(c.x, fma(c.y, one, t.y), one);
}

fn dfSub(a: vec2f, b: vec2f, one: f32) -> vec2f {
	return dfAdd(a, vec2f(-b.x, -b.y), one);
}

fn dfMul(a: vec2f, b: vec2f, one: f32) -> vec2f {
	let p = a.x * b.x;
	let err = fma(a.x, b.x, -p) + fma(a.x, b.y, a.y * b.x);
	return quickTwoSum(p, err, one);
}

@compute @workgroup_size(64) fn neumannStep(${FOLDED}) {
	let total = u.cellCount * u.laneCount;
	let flat = ${PLACE};
	if (flat >= total) { return; }
	let one = bitcast<f32>(u.oneBits);
	let lane = flat / u.cellCount;
	let i = flat - lane * u.cellCount;
	let base = lane * u.cellCount;
	let idx = base + i;

	let own = opDf[u.ownOff + i];
	let cur = bufIn[idx];
	var sum = dfMul(own, cur, one);
	let e0 = opU32[i];
	let e1 = opU32[i + 1u];
	for (var e = e0; e < e1; e++) {
		let j = opU32[u.colIdxOff + e];
		sum = dfAdd(sum, dfMul(opDf[e], bufIn[base + j], one), one);
	}

	if (u.mode == 0u) {
		// Horner step: out = B * cur + term_k * light
		let comp = opU32[u.cellCompOff + i];
		let tCount = opU32[u.compCountsOff + comp];
		if (u.stepK < tCount) {
			let term = opDf[u.compTermsOff + comp * ${MOST_TERMS}u + u.stepK];
			sum = dfAdd(sum, dfMul(term, lightIn[idx], one), one);
		}
		bufOut[idx] = sum;
	} else {
		// Forward verification step: out = (1 + tau) * cur - B * cur = (I + D) * cur
		let onePlusTau = dfAdd(vec2f(1.0, 0.0), opDf[u.tauOff + i], one);
		bufOut[idx] = dfSub(dfMul(onePlusTau, cur, one), sum, one);
	}
}

struct VerifyUniforms {
	cellCount: u32,
	laneCount: u32,
	areaOff: u32,
	compCount: u32,
	compCellStartOff: u32,
	compCellIdxOff: u32,
	oneBits: u32,
	/** Of so many lanes, from the first on, every component is told of by itself. */
	told: u32,
}

@group(0) @binding(0) var<uniform> vu: VerifyUniforms;
@group(0) @binding(1) var<storage, read> vOpU32: array<u32>;
@group(0) @binding(2) var<storage, read> vOpDf: array<vec2f>;
@group(0) @binding(3) var<storage, read> vLight: array<vec2f>;
@group(0) @binding(4) var<storage, read> vSolved: array<vec2f>;
@group(0) @binding(5) var<storage, read> vReconstructedRhs: array<vec2f>;
/** Per-lane verification summary (10 f32): [maxResInf, maxCompDrift, massInHi, massInLo, massOutHi, massOutLo, absMassInHi, absMassInLo, minVal, badFlags]. */
@group(0) @binding(6) var<storage, read_write> vSummary: array<f32>;
/** The same but for the flags, \`[lane][component]\`. */
@group(0) @binding(7) var<storage, read_write> vParts: array<f32>;

var<workgroup> wgMaxResInf: array<f32, 64>;
var<workgroup> wgMaxCompDrift: array<f32, 64>;
var<workgroup> wgMassIn: array<vec2f, 64>;
var<workgroup> wgMassOut: array<vec2f, 64>;
var<workgroup> wgAbsMassIn: array<vec2f, 64>;
var<workgroup> wgMinVal: array<f32, 64>;
var<workgroup> wgBad: array<f32, 64>;

@compute @workgroup_size(64) fn verifyLanes(
	@builtin(workgroup_id) wg: vec3u,
	@builtin(local_invocation_id) lid: vec3u,
) {
	let lane = wg.x;
	if (lane >= vu.laneCount) { return; }
	let one = bitcast<f32>(vu.oneBits);
	let tid = lid.x;
	let base = lane * vu.cellCount;
	var maxResInf = 0.0f;
	var maxCompDrift = 0.0f;
	var massIn = vec2f(0.0, 0.0);
	var massOut = vec2f(0.0, 0.0);
	var absMassIn = vec2f(0.0, 0.0);
	var minVal = 1e38f;
	var bad = 0.0f;
	for (var ci = tid; ci < vu.compCount; ci += 64u) {
		let cStart = vOpU32[vu.compCellStartOff + ci];
		let cEnd = vOpU32[vu.compCellStartOff + ci + 1u];
		var cMassIn = vec2f(0.0, 0.0);
		var cMassOut = vec2f(0.0, 0.0);
		var cAbsMassIn = vec2f(0.0, 0.0);
		var cMaxRes = 0.0f;
		var cMaxRhs = 0.0f;
		var cAnyNonZero = false;
		var cMinVal = 1e38f;
		var cDrift = 0.0f;
		var cResInf = 0.0f;
		for (var k = cStart; k < cEnd; k++) {
			let i = vOpU32[vu.compCellIdxOff + k];
			let area = vOpDf[vu.areaOff + i];
			let li = vLight[base + i];
			let xi = vSolved[base + i];
			let ri = vReconstructedRhs[base + i];
			let lVal = li.x + li.y;
			let xVal = xi.x + xi.y;
			if (!(xVal == xVal) || abs(xVal) > 1e30 || !(lVal == lVal) || abs(lVal) > 1e30) { bad = 1.0; }
			if (xVal < cMinVal) { cMinVal = xVal; }
			if (lVal != 0.0 || xVal != 0.0) { cAnyNonZero = true; }
			let mIn = dfMul(area, li, one);
			let mOut = dfMul(area, xi, one);
			let mAbs = vec2f(abs(mIn.x), select(-mIn.y, mIn.y, mIn.x >= 0.0));
			let diff = dfSub(ri, li, one);
			let aDiffDf = dfMul(area, diff, one);
			let aDiff = abs(aDiffDf.x + aDiffDf.y);
			let aLight = abs(mIn.x + mIn.y);
			if (aDiff > cMaxRes) { cMaxRes = aDiff; }
			if (aLight > cMaxRhs) { cMaxRhs = aLight; }
			cMassIn = dfAdd(cMassIn, mIn, one);
			cMassOut = dfAdd(cMassOut, mOut, one);
			cAbsMassIn = dfAdd(cAbsMassIn, mAbs, one);
		}
		if (cAnyNonZero) {
			let cScale = max(1e-30, cAbsMassIn.x + cAbsMassIn.y);
			let cDiffDf = dfSub(cMassOut, cMassIn, one);
			cDrift = abs(cDiffDf.x + cDiffDf.y) / cScale;
			if (cDrift > maxCompDrift) { maxCompDrift = cDrift; }
			cResInf = select(cMaxRes, cMaxRes / cMaxRhs, cMaxRhs > 0.0);
			if (cResInf > maxResInf) { maxResInf = cResInf; }
		}
		minVal = min(minVal, cMinVal);
		if (lane < vu.told) {
			let at = (lane * vu.compCount + ci) * ${PART_WORDS}u;
			vParts[at] = cResInf;
			vParts[at + 1u] = cDrift;
			vParts[at + 2u] = cMassIn.x;
			vParts[at + 3u] = cMassIn.y;
			vParts[at + 4u] = cMassOut.x;
			vParts[at + 5u] = cMassOut.y;
			vParts[at + 6u] = cAbsMassIn.x;
			vParts[at + 7u] = cAbsMassIn.y;
			vParts[at + 8u] = cMinVal;
		}
		massIn = dfAdd(massIn, cMassIn, one);
		massOut = dfAdd(massOut, cMassOut, one);
		absMassIn = dfAdd(absMassIn, cAbsMassIn, one);
	}
	wgMaxResInf[tid] = maxResInf;
	wgMaxCompDrift[tid] = maxCompDrift;
	wgMassIn[tid] = massIn;
	wgMassOut[tid] = massOut;
	wgAbsMassIn[tid] = absMassIn;
	wgMinVal[tid] = minVal;
	wgBad[tid] = bad;
	workgroupBarrier();
	for (var stride = 32u; stride > 0u; stride >>= 1u) {
		if (tid < stride) {
			wgMaxResInf[tid] = max(wgMaxResInf[tid], wgMaxResInf[tid + stride]);
			wgMaxCompDrift[tid] = max(wgMaxCompDrift[tid], wgMaxCompDrift[tid + stride]);
			wgMassIn[tid] = dfAdd(wgMassIn[tid], wgMassIn[tid + stride], one);
			wgMassOut[tid] = dfAdd(wgMassOut[tid], wgMassOut[tid + stride], one);
			wgAbsMassIn[tid] = dfAdd(wgAbsMassIn[tid], wgAbsMassIn[tid + stride], one);
			wgMinVal[tid] = min(wgMinVal[tid], wgMinVal[tid + stride]);
			wgBad[tid] = max(wgBad[tid], wgBad[tid + stride]);
		}
		workgroupBarrier();
	}
	if (tid == 0u) {
		let out = lane * 10u;
		vSummary[out] = wgMaxResInf[0];
		vSummary[out + 1u] = wgMaxCompDrift[0];
		vSummary[out + 2u] = wgMassIn[0].x;
		vSummary[out + 3u] = wgMassIn[0].y;
		vSummary[out + 4u] = wgMassOut[0].x;
		vSummary[out + 5u] = wgMassOut[0].y;
		vSummary[out + 6u] = wgAbsMassIn[0].x;
		vSummary[out + 7u] = wgAbsMassIn[0].y;
		vSummary[out + 8u] = select(0.0, wgMinVal[0], vu.cellCount > 0u);
		vSummary[out + 9u] = wgBad[0];
	}
}
`;

export type GpuNeumannLaneCheck = {
	readonly ok: boolean;
	readonly residualInf: number;
	readonly massBefore: number;
	readonly massAfter: number;
	readonly massRelativeError: number;
	readonly maxComponentMassDrift: number;
	readonly minValue: number;
	readonly reason?: string;
};

export type GpuNeumannReconstructResult = {
	readonly ok: boolean;
	readonly checks: readonly GpuNeumannLaneCheck[];
	/** Reconstructed densities in `[lane][cell]` order (read back only when `readback !== false`). */
	readonly values?: Float64Array;
	/** GPU-resident solved double-float buffer `[lane][cell]` (caller destroys when `keepOnGpu` is true). */
	readonly gpuSolvedDf?: GpuBuffer;
	/** What that buffer is charged with: whoever takes the one lets go of both. */
	readonly gpuLease?: CapacityLease | null;
	/** `[lane][component][PART_WORDS]` of the lanes that were asked for. */
	readonly parts?: Float32Array;
};

export type GpuNeumannReconstructor = {
	readonly device: GpuDevice;
	/**
	 * Reconstruct `laneCount` density lanes (`[lane][cell]` in `lightDf` double-float format)
	 * on the Canvas GPU and certify explicit 4-step residual, mass conservation, and positivity.
	 */
	reconstructLanes(input: {
		readonly operator: PackedGpuNeumannOperator;
		/** Input density lanes `[lane][cell]` as Float64Array (or pre-resident `gpuLightDf`). */
		readonly densities?: Float64Array;
		readonly gpuLightDf?: GpuBuffer;
		readonly laneCount: number;
		readonly nonnegative: readonly boolean[];
		readonly readback?: boolean;
		readonly keepOnGpu?: boolean;
		/** So many lanes, from the first on, whose components are told of one by one. */
		readonly told?: number;
	}): Promise<GpuNeumannReconstructResult | null>;
	/** Destroy cached operator buffers and release their capacity lease. */
	release(): void;
};

export async function createGpuNeumannReconstructor(
	device: GpuDevice,
	capacity?: OpticalCapacity,
): Promise<GpuNeumannReconstructor> {
	const STEP_UNIFORM_STRIDE = 256;
	const STEP_UNIFORM_BYTES = 48;
	const storage = (binding: number, type: string) => ({
		binding,
		visibility: COMPUTE,
		buffer: { type },
	});
	// 5 storage buffers total (well within WebGPU's 8-per-stage default limit).
	const stepLayout = device.createBindGroupLayout({
		entries: [
			{
				binding: 0,
				visibility: COMPUTE,
				buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: STEP_UNIFORM_BYTES },
			},
			storage(1, 'read-only-storage'),
			storage(2, 'read-only-storage'),
			storage(3, 'read-only-storage'),
			storage(4, 'read-only-storage'),
			storage(5, 'storage'),
		],
	});
	const module = device.createShaderModule({ code: RECONSTRUCT_NEUMANN_WGSL });
	const [stepPipeline, verifyPipeline] = await Promise.all([
		device.createComputePipelineAsync({
			layout: device.createPipelineLayout({ bindGroupLayouts: [stepLayout] }),
			compute: { module, entryPoint: 'neumannStep' },
		}),
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module, entryPoint: 'verifyLanes' },
		}),
	]);
	const verifyLayout = verifyPipeline.getBindGroupLayout(0);

	// Cache up to 4 active packed static operators on the Canvas GPU (matching `KEPT_OPERATORS`),
	// every entry charged to I2 and evictable by `OpticalCapacity` or `release()`.
	const MAX_CACHED_OPS = 4;
	type CachedOp = {
		readonly key: string;
		readonly op: PackedGpuNeumannOperator;
		readonly cellCount: number;
		readonly colIdxLen: number;
		readonly opU32: GpuBuffer;
		readonly opDf: GpuBuffer;
		readonly bytes: number;
		readonly colIdxOff: number;
		readonly cellCompOff: number;
		readonly compCountsOff: number;
		readonly compCellStartOff: number;
		readonly compCellIdxOff: number;
		readonly ownOff: number;
		readonly tauOff: number;
		readonly areaOff: number;
		readonly compTermsOff: number;
		readonly lease: ReturnType<OpticalCapacity['reserve']>;
		readonly cacheId: string;
		inUse: number;
		detached: boolean;
		retired: boolean;
	};
	const sameArr = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
		if (a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
		return true;
	};
	const samePackedOperator = (a: PackedGpuNeumannOperator, b: PackedGpuNeumannOperator): boolean =>
		a === b ||
		(a.cellCount === b.cellCount &&
			a.edgeCount === b.edgeCount &&
			a.compCount === b.compCount &&
			a.maxTerms === b.maxTerms &&
			a.allSeriesEligible === b.allSeriesEligible &&
			sameArr(a.rowStart, b.rowStart) &&
			sameArr(a.colIdx, b.colIdx) &&
			sameArr(a.colWeightDf, b.colWeightDf) &&
			sameArr(a.ownWeightDf, b.ownWeightDf) &&
			sameArr(a.cellTauDf, b.cellTauDf) &&
			sameArr(a.cellAreaDf, b.cellAreaDf) &&
			sameArr(a.cellComp, b.cellComp) &&
			sameArr(a.compCellStart, b.compCellStart) &&
			sameArr(a.compCellIdx, b.compCellIdx) &&
			sameArr(a.compTermsDf, b.compTermsDf) &&
			sameArr(a.compTermCounts, b.compTermCounts));
	const cachedOps = new Map<string, CachedOp>();
	let opCacheSerial = 0;
	let lost = false;
	let releaseGen = 0;

	function retireCachedOp(entry: CachedOp): void {
		if (entry.retired) return;
		entry.retired = true;
		void letGo(device, { buffers: [entry.opU32, entry.opDf], leases: [entry.lease] });
	}

	function dropCachedOp(entry: CachedOp): void {
		if (cachedOps.get(entry.key) === entry) cachedOps.delete(entry.key);
		capacity?.unregisterCache(entry.cacheId);
		entry.detached = true;
		if (entry.inUse === 0) retireCachedOp(entry);
	}

	function unpinOp(entry: CachedOp): void {
		entry.inUse = Math.max(0, entry.inUse - 1);
		if (entry.detached && entry.inUse === 0) retireCachedOp(entry);
	}

	function dropAllCachedOps(): void {
		releaseGen++;
		for (const entry of [...cachedOps.values()]) dropCachedOp(entry);
	}

	void device.lost.then(() => {
		lost = true;
		dropAllCachedOps();
	});

	async function ensureOperatorBuffers(op: PackedGpuNeumannOperator): Promise<CachedOp | null> {
		if (lost) return null;
		const gen = releaseGen;
		const hit = cachedOps.get(op.operatorKey);
		if (hit && samePackedOperator(hit.op, op)) {
			// Refresh LRU position & pin immediately so concurrent reservations cannot evict it.
			cachedOps.delete(hit.key);
			cachedOps.set(hit.key, hit);
			hit.inUse++;
			capacity?.touchCache(hit.cacheId);
			return hit;
		}
		if (hit && hit.inUse === 0) dropCachedOp(hit);
		while (cachedOps.size >= MAX_CACHED_OPS) {
			let victim: CachedOp | undefined;
			for (const candidate of cachedOps.values()) {
				if (candidate.inUse === 0) {
					victim = candidate;
					break;
				}
			}
			if (!victim) break;
			dropCachedOp(victim);
		}
		const colIdxOff = op.rowStart.length;
		const cellCompOff = colIdxOff + op.colIdx.length;
		const compCountsOff = cellCompOff + op.cellComp.length;
		const compCellStartOff = compCountsOff + op.compTermCounts.length;
		const compCellIdxOff = compCellStartOff + op.compCellStart.length;
		const u32Total = compCellIdxOff + op.compCellIdx.length;
		const packedU32 = new Uint32Array(Math.max(4, u32Total));
		packedU32.set(op.rowStart, 0);
		packedU32.set(op.colIdx, colIdxOff);
		packedU32.set(op.cellComp, cellCompOff);
		packedU32.set(op.compTermCounts, compCountsOff);
		packedU32.set(op.compCellStart, compCellStartOff);
		packedU32.set(op.compCellIdx, compCellIdxOff);

		// Offsets in vec2f elements (each vec2f = 2 f32s).
		const ownOff = op.colWeightDf.length / 2;
		const tauOff = ownOff + op.ownWeightDf.length / 2;
		const areaOff = tauOff + op.cellTauDf.length / 2;
		const compTermsOff = areaOff + op.cellAreaDf.length / 2;
		const dfTotalF32 = (compTermsOff + op.compTermsDf.length / 2) * 2;
		const packedDf = new Float32Array(Math.max(4, dfTotalF32));
		packedDf.set(op.colWeightDf, 0);
		packedDf.set(op.ownWeightDf, ownOff * 2);
		packedDf.set(op.cellTauDf, tauOff * 2);
		packedDf.set(op.cellAreaDf, areaOff * 2);
		packedDf.set(op.compTermsDf, compTermsOff * 2);

		const u32Bytes = Math.max(16, packedU32.byteLength);
		const dfBytes = Math.max(16, packedDf.byteLength);
		const totalGpuBytes = u32Bytes + dfBytes;
		const packedCpuBytes =
			op.rowStart.byteLength +
			op.colIdx.byteLength +
			op.colWeightDf.byteLength +
			op.ownWeightDf.byteLength +
			op.cellTauDf.byteLength +
			op.cellAreaDf.byteLength +
			op.cellComp.byteLength +
			op.compCellStart.byteLength +
			op.compCellIdx.byteLength +
			op.compTermsDf.byteLength +
			op.compTermCounts.byteLength;
		const lease =
			capacity?.reserve(
				'gpu-ws6-reconstruct-op',
				{ gpu: totalGpuBytes, cpu: packedCpuBytes },
				'reproducible-cache',
				200,
			) ?? null;
		if (capacity && !lease) return null;

		const made: GpuBuffer[] = [];
		let opU32!: GpuBuffer;
		let opDf!: GpuBuffer;
		let ok = false;
		try {
			ok = await hasRoom(device, () => {
				opU32 = device.createBuffer({
					size: u32Bytes,
					usage: USAGE.storage | USAGE.to,
				});
				made.push(opU32);
				opDf = device.createBuffer({
					size: dfBytes,
					usage: USAGE.storage | USAGE.to,
				});
				made.push(opDf);
				device.queue.writeBuffer(opU32, 0, packedU32);
				device.queue.writeBuffer(opDf, 0, packedDf);
			});
		} catch (err) {
			void letGo(device, { buffers: made, leases: [lease] });
			throw err;
		}
		if (!ok || lost || gen !== releaseGen) {
			void letGo(device, { buffers: made, leases: [lease] });
			return null;
		}
		const cacheId = `gpu-ws6-reconstruct-op:${++opCacheSerial}`;
		const entryKey =
			cachedOps.has(op.operatorKey) && !samePackedOperator(cachedOps.get(op.operatorKey)!.op, op)
				? `${op.operatorKey}#${opCacheSerial}`
				: op.operatorKey;
		const entry: CachedOp = {
			key: entryKey,
			op,
			cellCount: op.cellCount,
			colIdxLen: op.colIdx.length,
			opU32,
			opDf,
			bytes: totalGpuBytes,
			colIdxOff,
			cellCompOff,
			compCountsOff,
			compCellStartOff,
			compCellIdxOff,
			ownOff,
			tauOff,
			areaOff,
			compTermsOff,
			lease,
			cacheId,
			inUse: 1,
			detached: false,
			retired: false,
		};
		const existing = cachedOps.get(entryKey);
		if (existing && existing.inUse === 0) dropCachedOp(existing);
		else if (existing && samePackedOperator(existing.op, op)) {
			// Another concurrent call already uploaded and pinned this operator.
			void letGo(device, { buffers: made, leases: [lease] });
			existing.inUse++;
			capacity?.touchCache(existing.cacheId);
			return existing;
		}
		cachedOps.set(entryKey, entry);
		capacity?.registerCache({
			id: cacheId,
			owner: 'gpu-ws6-reconstruct-op',
			bytes: { gpu: totalGpuBytes, cpu: packedCpuBytes },
			recomputeCostMs: 200,
			yields: true,
			isPinned: () => entry.inUse > 0,
			evict: () => dropCachedOp(entry),
		});
		return entry;
	}

	return {
		device,
		release: dropAllCachedOps,
		async reconstructLanes({
			operator,
			densities,
			gpuLightDf,
			laneCount,
			nonnegative,
			readback = true,
			keepOnGpu = false,
			told = 0,
		}) {
			if (!operator.allSeriesEligible || operator.cellCount === 0 || laneCount <= 0) return null;
			// Zero-lane short-circuit: identically zero CPU-supplied lanes require zero GPU dispatches and zero readbacks!
			if (!gpuLightDf && densities && !keepOnGpu) {
				let anyNonzero = false;
				for (let i = 0; i < densities.length; i++) {
					if (densities[i]! !== 0) {
						anyNonzero = true;
						break;
					}
				}
				if (!anyNonzero) {
					const checks: GpuNeumannLaneCheck[] = Array.from({ length: laneCount }, () => ({
						ok: true,
						residualInf: 0,
						massBefore: 0,
						massAfter: 0,
						massRelativeError: 0,
						maxComponentMassDrift: 0,
						minValue: 0,
					}));
					return {
						ok: true,
						checks,
						...(readback ? { values: new Float64Array(operator.cellCount * laneCount) } : {}),
					};
				}
			}
			const opBufs = await ensureOperatorBuffers(operator);
			if (!opBufs) return null;
			const totalElems = operator.cellCount * laneCount;
			const dfBytes = Math.max(16, totalElems * 8);
			const stepUniformBytes = (operator.maxTerms + 1) * STEP_UNIFORM_STRIDE;
			const summaryBytes = Math.max(40, laneCount * 10 * 4);
			const partBytes = Math.max(16, told * operator.compCount * PART_WORDS * 4);
			const peakGpuBytes =
				(gpuLightDf ? 0 : dfBytes) +
				3 * dfBytes +
				(readback ? dfBytes : 0) +
				stepUniformBytes +
				32 +
				2 * summaryBytes +
				(told ? 2 : 1) * partBytes;
			const peakCpuBytes =
				(gpuLightDf ? 0 : dfBytes) + (readback ? dfBytes : 0) + summaryBytes + stepUniformBytes;
			const scratchLease =
				capacity?.reserve(
					'gpu-ws6-reconstruct',
					// What stays is charged on its own.
					{ gpu: peakGpuBytes - (keepOnGpu ? dfBytes : 0), cpu: peakCpuBytes },
					'job-scratch',
				) ?? null;
			if (capacity && !scratchLease) {
				unpinOp(opBufs);
				return null;
			}
			const keptLease = keepOnGpu
				? (capacity?.reserve('gpu-ws6-reconstruct', { gpu: dfBytes, cpu: 0 }, 'job-scratch') ??
					null)
				: null;
			if (keepOnGpu && capacity && !keptLease) {
				scratchLease?.release();
				unpinOp(opBufs);
				return null;
			}
			const tempBuffers: GpuBuffer[] = [];
			const tempGroups: unknown[] = [];
			let keptSolvedBuf: GpuBuffer | null = null;

			try {
				let lightBuf!: GpuBuffer;
				let pingBuf!: GpuBuffer;
				let pongBuf!: GpuBuffer;
				let solvedBuf!: GpuBuffer;
				let stepUniformsBuf!: GpuBuffer;
				let verifyUniformsBuf!: GpuBuffer;
				let summaryBuf!: GpuBuffer;
				let summaryReadBuf!: GpuBuffer;
				let partsBuf!: GpuBuffer;
				let solvedReadBuf = null as GpuBuffer | null;

				const rw = USAGE.storage | USAGE.from | USAGE.to;
				const makeBuf = (desc: {
					readonly size: number;
					readonly usage: number;
					readonly label?: string;
				}) => {
					const buf = device.createBuffer(desc);
					tempBuffers.push(buf);
					return buf;
				};
				const ok = await hasRoom(device, () => {
					lightBuf = gpuLightDf ?? makeBuf({ size: dfBytes, usage: USAGE.storage | USAGE.to });
					pingBuf = makeBuf({ size: dfBytes, usage: rw });
					pongBuf = makeBuf({ size: dfBytes, usage: rw });
					solvedBuf = makeBuf({ size: dfBytes, usage: rw });
					stepUniformsBuf = makeBuf({
						size: stepUniformBytes,
						usage: USAGE.uniform | USAGE.to,
					});
					verifyUniformsBuf = makeBuf({ size: 32, usage: USAGE.uniform | USAGE.to });
					summaryBuf = makeBuf({ size: summaryBytes, usage: rw });
					partsBuf = makeBuf({ size: partBytes, usage: rw });
					summaryReadBuf = makeBuf({
						size: summaryBytes + (told ? partBytes : 0),
						usage: USAGE.read | USAGE.to,
						label: 'gpu-reconstruct:verify-summary',
					});
					if (readback) {
						solvedReadBuf = makeBuf({
							size: dfBytes,
							usage: USAGE.read | USAGE.to,
							label: 'gpu-reconstruct:solved-lanes',
						});
					}
				});
				if (!ok || lost) return null;

				if (!gpuLightDf && densities) {
					const df = new Float32Array(totalElems * 2);
					for (let i = 0; i < totalElems; i++) {
						const [hi, lo] = splitF64ToDf(densities[i]!);
						df[2 * i] = hi;
						df[2 * i + 1] = lo;
					}
					device.queue.writeBuffer(lightBuf, 0, df);
				}

				const makeStepGroup = (src: GpuBuffer, dst: GpuBuffer) => {
					const g = device.createBindGroup({
						layout: stepLayout,
						entries: [
							{ binding: 0, resource: { buffer: stepUniformsBuf, size: STEP_UNIFORM_BYTES } },
							{ binding: 1, resource: { buffer: opBufs.opU32 } },
							{ binding: 2, resource: { buffer: opBufs.opDf } },
							{ binding: 3, resource: { buffer: lightBuf } },
							{ binding: 4, resource: { buffer: src } },
							{ binding: 5, resource: { buffer: dst } },
						],
					});
					tempGroups.push(g);
					return g;
				};
				const groupPingToPong = makeStepGroup(pingBuf, pongBuf);
				const groupPongToPing = makeStepGroup(pongBuf, pingBuf);
				const workgroups = Math.ceil(totalElems / 64);

				// Upload all Horner step uniforms (0..maxTerms-1) + forward step uniform (maxTerms) ONCE.
				const ONE_F32_BITS = 0x3f800000;
				const strideWords = STEP_UNIFORM_STRIDE / 4;
				const allUniforms = new Uint32Array((operator.maxTerms + 1) * strideWords);
				const writeSlot = (slot: number, stepK: number, mode: number) => {
					const o = slot * strideWords;
					allUniforms[o] = operator.cellCount;
					allUniforms[o + 1] = laneCount;
					allUniforms[o + 2] = stepK;
					allUniforms[o + 3] = mode;
					allUniforms[o + 4] = opBufs.colIdxOff;
					allUniforms[o + 5] = opBufs.cellCompOff;
					allUniforms[o + 6] = opBufs.compCountsOff;
					allUniforms[o + 7] = opBufs.ownOff;
					allUniforms[o + 8] = opBufs.tauOff;
					allUniforms[o + 9] = opBufs.compTermsOff;
					allUniforms[o + 10] = ONE_F32_BITS;
				};
				for (let k = 0; k < operator.maxTerms; k++) writeSlot(k, k, 0);
				writeSlot(operator.maxTerms, 0, 1);
				device.queue.writeBuffer(stepUniformsBuf, 0, allUniforms);
				device.queue.writeBuffer(
					verifyUniformsBuf,
					0,
					Uint32Array.of(
						operator.cellCount,
						laneCount,
						opBufs.areaOff,
						operator.compCount,
						opBufs.compCellStartOff,
						opBufs.compCellIdxOff,
						ONE_F32_BITS,
						told,
					),
				);

				// Predict final buffer after `maxTerms` Horner steps + `WS6_NEUMANN_STEPS` forward steps.
				const afterHornerIsPing = operator.maxTerms % 2 === 0;
				const afterForwardIsPing = (operator.maxTerms + WS6_NEUMANN_STEPS) % 2 === 0;
				const reconstructedRhsBuf = afterForwardIsPing ? pingBuf : pongBuf;
				const verifyGroup = device.createBindGroup({
					layout: verifyLayout,
					entries: [
						{ binding: 0, resource: { buffer: verifyUniformsBuf } },
						{ binding: 1, resource: { buffer: opBufs.opU32 } },
						{ binding: 2, resource: { buffer: opBufs.opDf } },
						{ binding: 3, resource: { buffer: lightBuf } },
						{ binding: 4, resource: { buffer: solvedBuf } },
						{ binding: 5, resource: { buffer: reconstructedRhsBuf } },
						{ binding: 6, resource: { buffer: summaryBuf } },
						{ binding: 7, resource: { buffer: partsBuf } },
					],
				});
				tempGroups.push(verifyGroup);

				// Encode clear + all Horner steps + save solved + 4 forward verification steps + verify
				// into ONE single GPU command submission (cuts ~70 slot round-trips to 1!).
				{
					const across = folded(workgroups, device);
					const enc = device.createCommandEncoder();
					enc.clearBuffer(pingBuf, 0, dfBytes);
					let nowIsPing = true;
					for (let k = operator.maxTerms - 1; k >= 0; k--) {
						const pass = enc.beginComputePass();
						pass.setPipeline(stepPipeline);
						pass.setBindGroup(0, nowIsPing ? groupPingToPong : groupPongToPing, [
							k * STEP_UNIFORM_STRIDE,
						]);
						pass.dispatchWorkgroups(...across);
						pass.end();
						nowIsPing = !nowIsPing;
					}
					enc.copyBufferToBuffer(afterHornerIsPing ? pingBuf : pongBuf, 0, solvedBuf, 0, dfBytes);
					for (let s = 0; s < WS6_NEUMANN_STEPS; s++) {
						const pass = enc.beginComputePass();
						pass.setPipeline(stepPipeline);
						pass.setBindGroup(0, nowIsPing ? groupPingToPong : groupPongToPing, [
							operator.maxTerms * STEP_UNIFORM_STRIDE,
						]);
						pass.dispatchWorkgroups(...across);
						pass.end();
						nowIsPing = !nowIsPing;
					}
					const vPass = enc.beginComputePass();
					vPass.setPipeline(verifyPipeline);
					vPass.setBindGroup(0, verifyGroup);
					vPass.dispatchWorkgroups(laneCount);
					vPass.end();
					enc.copyBufferToBuffer(summaryBuf, 0, summaryReadBuf, 0, summaryBytes);
					if (told) enc.copyBufferToBuffer(partsBuf, 0, summaryReadBuf, summaryBytes, partBytes);
					if (solvedReadBuf) {
						enc.copyBufferToBuffer(solvedBuf, 0, solvedReadBuf, 0, dfBytes);
					}
					device.queue.submit([enc.finish()]);
				}

				const readBytes = summaryBytes + (told ? partBytes : 0);
				await summaryReadBuf.mapAsync(MAP_READ, 0, readBytes);
				const summary = new Float32Array(summaryReadBuf.getMappedRange(0, readBytes)).slice();
				summaryReadBuf.unmap();

				const checks: GpuNeumannLaneCheck[] = [];
				let allOk = true;
				let anyOk = false;
				for (let l = 0; l < laneCount; l++) {
					const o = l * 10;
					const residualInf = summary[o]!;
					const maxComponentMassDrift = summary[o + 1]!;
					const massIn = summary[o + 2]! + summary[o + 3]!;
					const massOut = summary[o + 4]! + summary[o + 5]!;
					const absMassIn = summary[o + 6]! + summary[o + 7]!;
					const minValue = summary[o + 8]!;
					const bad = summary[o + 9]! > 0;
					const massScale = Math.max(1e-30, absMassIn);
					const massRelativeError = Math.abs(massOut - massIn) / massScale;
					const reqNonneg = nonnegative[l] ?? false;
					let reason: string | undefined;
					if (
						bad ||
						!Number.isFinite(residualInf) ||
						!Number.isFinite(massRelativeError) ||
						!Number.isFinite(maxComponentMassDrift)
					) {
						reason = 'non-finite';
					} else if (residualInf > WS6_PCG_RESIDUAL_GUARD) {
						reason = `residual:${residualInf.toExponential(2)}`;
					} else if (maxComponentMassDrift > WS6_MASS_RELATIVE_TOLERANCE) {
						reason = `component-mass:${maxComponentMassDrift.toExponential(2)}`;
					} else if (massRelativeError > WS6_MASS_RELATIVE_TOLERANCE) {
						reason = `mass:${massRelativeError.toExponential(2)}`;
					} else if (reqNonneg && minValue < 0) {
						// Never clamp negative physical totals: fail closed so CPU FP64 runs tightened
						// re-solve or withholds with `negative-physical-total`.
						reason = `negative:${minValue.toExponential(2)}`;
					}
					const okLane = reason === undefined;
					if (okLane) anyOk = true;
					else allOk = false;
					checks.push({
						ok: okLane,
						residualInf,
						massBefore: massIn,
						massAfter: massOut,
						massRelativeError,
						maxComponentMassDrift,
						minValue,
						...(reason ? { reason } : {}),
					});
				}

				let values: Float64Array | undefined;
				if (anyOk && readback && solvedReadBuf) {
					await solvedReadBuf.mapAsync(MAP_READ, 0, dfBytes);
					const raw = new Float32Array(solvedReadBuf.getMappedRange(0, dfBytes));
					values = new Float64Array(totalElems);
					for (let i = 0; i < totalElems; i++) {
						values[i] = raw[2 * i]! + raw[2 * i + 1]!;
					}
					solvedReadBuf.unmap();
				}

				if (allOk && keepOnGpu) {
					keptSolvedBuf = solvedBuf;
				}
				return {
					ok: allOk,
					checks,
					...(values ? { values } : {}),
					...(told ? { parts: summary.subarray(summaryBytes / 4) } : {}),
					...(keptSolvedBuf ? { gpuSolvedDf: keptSolvedBuf, gpuLease: keptLease } : {}),
				};
			} finally {
				void letGo(device, {
					objects: tempGroups,
					buffers: tempBuffers.filter((b) => b !== keptSolvedBuf),
					leases: [scratchLease, keptSolvedBuf ? null : keptLease],
					hostGone: true,
				});
				unpinOp(opBufs);
			}
		},
	};
}

/**
 * Batched GPU `LaneHelper` for `shared-lanes.ts` (`reconstructLanesSteps`).
 * Collects concurrent lanes sharing the same `Ws6LaneShape` on a microtask, runs them
 * in parallel on the Canvas GPU in double-float `ws6-neumann-1`, verifies residual/mass/
 * positivity on GPU, and returns `null` (clean CPU FP64 fallback) for any ineligible lane.
 */
export function createGpuLaneHelper(options: {
	readonly device?: () => Promise<GpuDevice | null>;
	readonly capacity?: OpticalCapacity;
}) {
	const MAX_BATCH_LANES = 4;
	let readyRef: GpuNeumannReconstructor | null = null;
	const packedShapes = new WeakMap<Ws6LaneShape, PackedGpuNeumannOperator>();

	let released = 0;
	const opening = keepOpening('gpu-reconstructor', createFaults(), async (gone) => {
		const own = released;
		const device = await (options.device ?? openDevice)();
		if (!device) return null;
		const rec = await createGpuNeumannReconstructor(device, options.capacity);
		// Nobody waits for it any more.
		if (own !== released) return (void rec.release(), null);
		readyRef = rec;
		void device.lost.then(() => {
			gone();
			rec.release();
			if (readyRef === rec) readyRef = null;
		});
		return rec;
	});
	const open = opening.get;

	type Pending = {
		readonly shape: Ws6LaneShape;
		readonly lane: Ws6LaneExtensiveInput;
		readonly resolve: (result: Ws6LaneReconstructionResult | null) => void;
	};
	let queue: Pending[] = [];
	let scheduled = false;
	let inFlight = 0;

	async function flush(): Promise<void> {
		scheduled = false;
		const items = queue.splice(0);
		if (items.length === 0) return;
		const rec = readyRef ?? (await open());
		if (!rec) {
			for (const item of items) item.resolve(null);
			return;
		}
		// Group by `shape` preserving arrival order.
		const groups = new Map<Ws6LaneShape, Pending[]>();
		for (const item of items) {
			let list = groups.get(item.shape);
			if (!list) {
				list = [];
				groups.set(item.shape, list);
			}
			list.push(item);
		}
		for (const [shape, groupItems] of groups) {
			let packed = packedShapes.get(shape);
			if (!packed) {
				packed = packWs6LaneShapeForGpu(shape);
				packedShapes.set(shape, packed);
			}
			if (!packed.allSeriesEligible || packed.cellCount === 0) {
				for (const item of groupItems) item.resolve(null);
				continue;
			}
			for (let offset = 0; offset < groupItems.length; offset += MAX_BATCH_LANES) {
				const batch = groupItems.slice(offset, offset + MAX_BATCH_LANES);
				const n = packed.cellCount;
				const densities = new Float64Array(batch.length * n);
				const nonnegative: boolean[] = [];
				const validFlags: boolean[] = [];
				for (let b = 0; b < batch.length; b++) {
					const { lane } = batch[b]!;
					const committed = lane.committedRoots;
					const sums = lane.extensiveSums;
					if (!(Number.isFinite(committed) && committed > 0) || sums.length !== n) {
						validFlags.push(false);
						nonnegative.push(false);
						continue;
					}
					let finite = true;
					let allNonneg = true;
					const base = b * n;
					for (let i = 0; i < n; i++) {
						const v = sums[i]!;
						if (!Number.isFinite(v)) {
							finite = false;
							break;
						}
						if (v < 0) allNonneg = false;
						densities[base + i] = v / (committed * shape.areas[i]!);
					}
					if (lane.nonnegative === true && !allNonneg) finite = false;
					validFlags.push(finite);
					nonnegative.push(lane.nonnegative ?? allNonneg);
				}
				try {
					const solved = await rec.reconstructLanes({
						operator: packed,
						densities,
						laneCount: batch.length,
						nonnegative,
						readback: true,
					});
					if (!solved || !solved.values) {
						for (const item of batch) item.resolve(null);
						continue;
					}
					for (let b = 0; b < batch.length; b++) {
						const item = batch[b]!;
						const check = solved.checks[b]!;
						if (!validFlags[b] || !check.ok) {
							item.resolve(null);
							continue;
						}
						const slice = solved.values.subarray(b * n, (b + 1) * n);
						item.resolve({
							ok: true,
							laneId: item.lane.laneId,
							committedRoots: item.lane.committedRoots,
							values: slice,
							iterations: packed.maxTerms,
							maxRelativeResidualInf: check.residualInf,
							massBefore: check.massBefore,
							massAfter: check.massAfter,
							massDrift: check.massRelativeError,
							maxComponentMassDrift: check.maxComponentMassDrift,
							minValue: check.minValue,
							nonnegativeInput: nonnegative[b]!,
							nonnegativeReSolved: false,
						});
					}
				} catch {
					for (const item of batch) item.resolve(null);
				}
			}
		}
	}

	const laneHelper: LaneHelper = {
		get room() {
			return readyRef ? Math.max(0, MAX_BATCH_LANES - inFlight) : 0;
		},
		solve(shape, lane) {
			if (!readyRef) return Promise.resolve(null);
			inFlight++;
			return new Promise<Ws6LaneReconstructionResult | null>((resolve) => {
				queue.push({
					shape,
					lane,
					resolve: (res) => {
						inFlight--;
						resolve(res);
					},
				});
				if (!scheduled) {
					scheduled = true;
					queueMicrotask(() => void flush());
				}
			});
		},
	};

	return {
		warm: () => void open(),
		reconstructor: open,
		helper: (): LaneHelper | null => (readyRef ? laneHelper : null),
		release() {
			readyRef?.release();
			readyRef = null;
			released++;
			opening.forget();
		},
	};
}
