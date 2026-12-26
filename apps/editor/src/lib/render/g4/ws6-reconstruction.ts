/**
 * G4 Stage 6b WS6-correct · production adaptive field reconstruction.
 *
 * Implements the frozen `ws6-neumann-1` operator from
 * `docs/plans/t2-light-and-form/ws6-reconstruction.md`:
 *
 *   - radii `r_i = b_i (1 + N/1000)^(-1/6)` with the 2:1 projection `b_i`
 *   - symmetrical conductance `g = ((r_a² + r_b²)/16) length / (d_a + d_b)`
 *     summed per permeable face pair
 *   - four implicit Neumann steps `(M + Lg/4) x_next = M x`
 *   - all four at once as a series of nonnegative terms on each component, or
 *     component-wise Jacobi PCG where that would take too many, with strict
 *     residual, mass and positivity checks, refusing instead of clamping or
 *     hiding failures
 *
 * The operator is immutable. Replicate and multi-lane solves share one pooled
 * operator, streamed one scope at a time.
 */
import { receiverFaces } from './receiver-links';
import { compareCodeUnits, freezeContract } from './contract';
import { digestCanonicalTablesSteps } from './measure-stage';
import { drainSteps, runCooperativeSteps, type SliceClock } from '../optics/cooperative';

import {
	WS6_NEUMANN_RECIPE,
	ws6BandwidthRadiiSteps,
	type Ws6BandwidthCellInput,
	type Ws6BandwidthResult,
} from './receiver-bandwidth';
import {
	createFiniteVolumeGraph,
	type FiniteVolumeGraph,
	type FiniteVolumeGraphFace,
} from './receiver-reconstruction';
import {
	isRegisteredReceiverMesh,
	type ReceiverCell,
	type ReceiverFaceFragment,
	type ReceiverMesh,
} from './receiver-coverage';

export const WS6_OPERATOR_CONTRACT = 'g4-ws6-neumann-operator/v1' as const;
export const WS6_OPERATOR_ARITHMETIC = 'fp64-ieee754-v1' as const;
export const WS6_NEUMANN_STEPS = 4 as const;
export const WS6_PCG_RELATIVE_TOLERANCE = 1e-12;
export const WS6_PCG_ABSOLUTE_TOLERANCE = 1e-15;
export const WS6_PCG_RESIDUAL_GUARD = 1e-8;
export const WS6_MASS_RELATIVE_TOLERANCE = 1e-8;
export const WS6_NEGATIVE_ROUNDOFF_TOLERANCE = 1e-9;

export type Ws6NeumannCell = {
	readonly cellId: string;
	readonly areaM2: number;
	readonly nominalSideM: number;
};

export type Ws6NeumannSubface = {
	readonly cellA: string;
	readonly cellB: string;
	readonly sharedEdgeLengthM: number;
	readonly centerToFaceA: number;
	readonly centerToFaceB: number;
};

export type Ws6NeumannOperatorInput = {
	readonly cells: readonly Ws6NeumannCell[];
	/** One entry per permeable subface. Duplicate pairs sum their conductances. */
	readonly subfaces: readonly Ws6NeumannSubface[];
	readonly minimumCumulativeRoots: number;
	readonly topologyRevision?: string;
	readonly metricRevision?: string;
	readonly barrierRevision?: string;
	readonly laneOrdering?: readonly string[];
	readonly arithmeticVersion?: string;
};

export type Ws6OperatorFace = {
	readonly cellA: string;
	readonly cellB: string;
	readonly conductanceM2: number;
	readonly subfaceCount: number;
};

export type Ws6OperatorMetadata = {
	readonly recipe: typeof WS6_NEUMANN_RECIPE;
	readonly steps: typeof WS6_NEUMANN_STEPS;
	readonly relativeTolerance: number;
	readonly absoluteTolerance: number;
	readonly iterationCapRule: string;
	readonly residualGuard: number;
	readonly massRelativeTolerance: number;
	readonly negativeRoundoffTolerance: number;
	readonly minimumCumulativeRoots: number;
	readonly bandwidthKey: string;
	readonly operatorKey: string;
	readonly topologyRevision: string;
	readonly metricRevision: string;
	readonly barrierRevision: string;
	readonly laneOrdering: readonly string[];
	readonly arithmeticVersion: string;
	readonly cellCount: number;
	readonly faceCount: number;
	readonly componentCount: number;
	readonly skewFaceCount: number;
};

export type Ws6PcgEdge = {
	readonly a: number;
	readonly b: number;
	readonly conductance: number;
};

export type Ws6PcgComponent = {
	readonly n: number;
	readonly area: Float64Array;
	readonly diagonal: Float64Array;
	readonly edges: readonly Ws6PcgEdge[];
};

export type Ws6PcgOptions = {
	readonly relativeTolerance?: number;
	readonly absoluteTolerance?: number;
	readonly maxIterations?: number;
	readonly residualGuard?: number;
};

export type Ws6PcgResult = {
	readonly ok: boolean;
	readonly values: Float64Array;
	readonly iterations: number;
	/** Explicit recomputed residual infinity in original RHS units. */
	readonly residualInf: number;
	/** Explicit recomputed residual infinity divided by RHS infinity. */
	readonly relativeResidualInf: number;
	readonly rhsScale: number;
	readonly reason?: string;
};

type PcgWorkspace = {
	readonly x: Float64Array;
	readonly r: Float64Array;
	readonly z: Float64Array;
	readonly p: Float64Array;
	readonly ap: Float64Array;
	readonly b: Float64Array;
};

function createPcgWorkspace(n: number): PcgWorkspace {
	return {
		x: new Float64Array(n),
		r: new Float64Array(n),
		z: new Float64Array(n),
		p: new Float64Array(n),
		ap: new Float64Array(n),
		b: new Float64Array(n),
	};
}

/** Neumaier compensated summation for mass diagnostics. */
export function compensatedSumWs6(values: ArrayLike<number>): number {
	let sum = 0;
	let correction = 0;
	for (let i = 0; i < values.length; i++) {
		const value = values[i]!;
		const t = sum + value;
		if (Math.abs(sum) >= Math.abs(value)) correction += sum - t + value;
		else correction += value - t + sum;
		sum = t;
	}
	return sum + correction;
}

/** A component checked once and laid out flat, because a solve visits every edge many times. */
type PackedComponent = {
	readonly n: number;
	readonly area: Float64Array;
	readonly diagonal: Float64Array;
	readonly a: Int32Array;
	readonly b: Int32Array;
	/** A quarter of the conductance of each edge. */
	readonly quarter: Float64Array;
	/** Why it cannot be solved. */
	readonly invalid: string | null;
};

function packComponent({ n, area, diagonal, edges }: Ws6PcgComponent): PackedComponent {
	const a = new Int32Array(edges.length);
	const b = new Int32Array(edges.length);
	const quarter = new Float64Array(edges.length);
	let invalid = Number.isInteger(n) && n >= 1 ? null : 'invalid-component';
	for (let i = 0; i < n && !invalid; i++) {
		if (!(Number.isFinite(area[i]!) && area[i]! > 0)) invalid = 'invalid-component-area';
		else if (!(Number.isFinite(diagonal[i]!) && diagonal[i]! > 0))
			invalid = 'invalid-component-diagonal';
	}
	for (let e = 0; e < edges.length && !invalid; e++) {
		const edge = edges[e]!;
		if (
			!Number.isInteger(edge.a) ||
			!Number.isInteger(edge.b) ||
			edge.a < 0 ||
			edge.b < 0 ||
			edge.a >= n ||
			edge.b >= n ||
			!(Number.isFinite(edge.conductance) && edge.conductance > 0)
		)
			invalid = 'invalid-component-edge';
		a[e] = edge.a;
		b[e] = edge.b;
		quarter[e] = 0.25 * edge.conductance;
	}
	return { n, area, diagonal, a, b, quarter, invalid };
}

function matvecComponent(
	component: PackedComponent,
	values: Float64Array,
	out: Float64Array,
): void {
	const { n, area, a, b, quarter } = component;
	for (let i = 0; i < n; i++) out[i] = area[i]! * values[i]!;
	for (let e = 0; e < quarter.length; e++) {
		const i = a[e]!;
		const j = b[e]!;
		const flux = quarter[e]! * (values[i]! - values[j]!);
		out[i] = out[i]! + flux;
		out[j] = out[j]! - flux;
	}
}

function explicitResidualInf(
	component: PackedComponent,
	rhs: Float64Array,
	x: Float64Array,
	scratch: Float64Array,
	recomputeInto: Float64Array,
): number {
	matvecComponent(component, x, scratch);
	let max = 0;
	for (let i = 0; i < component.n; i++) {
		const residual = rhs[i]! - scratch[i]!;
		recomputeInto[i] = residual;
		const abs = Math.abs(residual);
		if (abs > max) max = abs;
	}
	return max;
}

/**
 * The four steps on one component in a single sum. With `D = M⁻¹Lg/4` and `τ` its largest diagonal
 * entry, `B = τI − D` has no negative entry, so
 *
 *   (I + D)⁻⁴ = Σ C(k+3, 3) Bᵏ / (1 + τ)^(k+4)
 *
 * has none either: light that is nowhere negative stays so whatever the rounding. The solver would
 * take 24 to 52 iterations for the same.
 */
type SteppedComponent = {
	readonly tau: number;
	/** What a cell keeps in `B`. */
	readonly own: Float64Array;
	/** What it takes from its neighbours: those of cell `i` from `start[i]` to `start[i + 1]`. */
	readonly start: Int32Array;
	readonly from: Int32Array;
	readonly weight: Float64Array;
	readonly terms: Float64Array;
};

/** Of the light, in the residual of the four steps: little beside rounding, for a few terms more. */
const SERIES_TOLERANCE = 1e-15;
/** A longer series costs more than the solver. */
const MOST_TERMS = 64;

/** `null` where the solver does better. */
function seriesOf(tau: number): Float64Array | null {
	const ratio = tau / (1 + tau);
	// What is left out passes the four steps on its way into the residual.
	const enough = SERIES_TOLERANCE / (1 + 2 * tau) ** WS6_NEUMANN_STEPS;
	const terms: number[] = [];
	for (let k = 0, scale = (1 + tau) ** -WS6_NEUMANN_STEPS; k < MOST_TERMS; k++) {
		const term = (scale * ((k + 1) * (k + 2) * (k + 3))) / 6;
		terms.push(term);
		scale /= 1 + tau;
		// The terms after this one shrink at least this fast.
		const next = (ratio * (k + 4)) / (k + 1);
		if (next < 1 && (term * tau ** k * next) / (1 - next) < enough) return Float64Array.from(terms);
	}
	return null;
}

/** Per cell: what a solve works in, and the series of the two operators of a field. */
export const WS6_SOLVE_CELL_BYTES = 8 * 11 + 2 * (8 + 4 + 4 * (4 + 8));

const STEPPED = new WeakMap<PackedComponent, SteppedComponent | null>();

function steppedOf(component: PackedComponent): SteppedComponent | null {
	let stepped = STEPPED.get(component);
	if (stepped === undefined) {
		stepped = component.invalid ? null : stepComponent(component);
		STEPPED.set(component, stepped);
	}
	return stepped;
}

function stepComponent({ n, area, a, b, quarter }: PackedComponent): SteppedComponent | null {
	const own = new Float64Array(n);
	const start = new Int32Array(n + 1);
	for (let e = 0; e < quarter.length; e++)
		for (const i of [a[e]!, b[e]!]) {
			own[i] = own[i]! + quarter[e]!;
			start[i + 1] = start[i + 1]! + 1;
		}
	let tau = 0;
	for (let i = 0; i < n; i++) {
		own[i] = own[i]! / area[i]!;
		tau = Math.max(tau, own[i]!);
		start[i + 1] = start[i + 1]! + start[i]!;
	}
	const terms = seriesOf(tau);
	if (!terms) return null;
	for (let i = 0; i < n; i++) own[i] = tau - own[i]!;
	const from = new Int32Array(2 * quarter.length);
	const weight = new Float64Array(2 * quarter.length);
	const next = start.slice();
	const link = (i: number, j: number, conductance: number) => {
		const at = next[i]!;
		next[i] = at + 1;
		from[at] = j;
		weight[at] = conductance / area[i]!;
	};
	for (let e = 0; e < quarter.length; e++) {
		link(a[e]!, b[e]!, quarter[e]!);
		link(b[e]!, a[e]!, quarter[e]!);
	}
	return { tau, own, start, from, weight, terms };
}

/** `out = B values + scale · light` */
function addTerm(
	{ own, start, from, weight }: SteppedComponent,
	values: Float64Array,
	light: Float64Array,
	scale: number,
	out: Float64Array,
): void {
	let e = 0;
	for (let i = 0; i < light.length; i++) {
		let sum = own[i]! * values[i]!;
		for (const end = start[i + 1]!; e < end; e++) sum += weight[e]! * values[from[e]!]!;
		out[i] = sum + scale * light[i]!;
	}
}

/** Paused between terms so that a long sum stays interruptible. */
function* takeStepsSteps(
	stepped: SteppedComponent,
	area: Float64Array,
	light: Float64Array,
	ws: PcgWorkspace,
): Generator<void, { readonly values: Float64Array; readonly residualInf: number }, void> {
	const n = light.length;
	const { terms, tau } = stepped;
	let [now, next] = [ws.x, ws.r];
	for (let i = 0; i < n; i++) now[i] = 0;
	for (let k = terms.length - 1; k >= 0; k--) {
		addTerm(stepped, now, light, terms[k]!, next);
		[now, next] = [next, now];
		yield;
	}
	const values = now.slice(0, n);
	// The way back, `x ← (I + D) x` four times, must lead to the light it came from.
	for (let step = 0; step < WS6_NEUMANN_STEPS; step++) {
		addTerm(stepped, now, light, 0, next);
		for (let i = 0; i < n; i++) next[i] = (1 + tau) * now[i]! - next[i]!;
		[now, next] = [next, now];
	}
	let residual = 0;
	let most = 0;
	for (let i = 0; i < n; i++) {
		residual = Math.max(residual, area[i]! * Math.abs(now[i]! - light[i]!));
		most = Math.max(most, area[i]! * Math.abs(light[i]!));
	}
	return { values, residualInf: residual / most };
}

/** Component PCG, paused between iterations so a long solve stays interruptible. */
function* solveComponentPcgSteps(
	component: PackedComponent,
	rhsInput: ArrayLike<number>,
	initialGuess: ArrayLike<number> | null,
	options: Ws6PcgOptions,
	ws: PcgWorkspace,
): Generator<void, Ws6PcgResult, void> {
	const n = component.n;
	const { diagonal } = component;
	const relTol = options.relativeTolerance ?? WS6_PCG_RELATIVE_TOLERANCE;
	const absTol = options.absoluteTolerance ?? WS6_PCG_ABSOLUTE_TOLERANCE;
	const guard = options.residualGuard ?? WS6_PCG_RESIDUAL_GUARD;
	const maxIterations = options.maxIterations ?? Math.max(100, Math.min(2000, 4 * Math.max(1, n)));
	const zero = new Float64Array(n);
	if (component.invalid)
		return {
			ok: false,
			values: zero,
			iterations: 0,
			residualInf: Number.POSITIVE_INFINITY,
			relativeResidualInf: Number.POSITIVE_INFINITY,
			rhsScale: 0,
			reason: component.invalid,
		};
	if (
		!(relTol > 0) ||
		!(absTol > 0) ||
		!(guard > 0) ||
		!Number.isInteger(maxIterations) ||
		maxIterations < 1
	)
		return {
			ok: false,
			values: zero,
			iterations: 0,
			residualInf: Number.POSITIVE_INFINITY,
			relativeResidualInf: Number.POSITIVE_INFINITY,
			rhsScale: 0,
			reason: 'invalid-solver-options',
		};
	for (let i = 0; i < n; i++) {
		const rhsValue = rhsInput[i]!;
		if (!Number.isFinite(rhsValue))
			return {
				ok: false,
				values: zero,
				iterations: 0,
				residualInf: Number.POSITIVE_INFINITY,
				relativeResidualInf: Number.POSITIVE_INFINITY,
				rhsScale: 0,
				reason: 'nonfinite-rhs',
			};
		ws.b[i] = rhsValue;
		if (initialGuess) {
			const guessValue = initialGuess[i]!;
			if (!Number.isFinite(guessValue))
				return {
					ok: false,
					values: zero,
					iterations: 0,
					residualInf: Number.POSITIVE_INFINITY,
					relativeResidualInf: Number.POSITIVE_INFINITY,
					rhsScale: 0,
					reason: 'nonfinite-initial-guess',
				};
		}
	}
	let rhsMax = 0;
	for (let i = 0; i < n; i++) {
		const abs = Math.abs(ws.b[i]!);
		if (abs > rhsMax) rhsMax = abs;
	}
	if (rhsMax === 0) {
		if (initialGuess) {
			for (let i = 0; i < n; i++) {
				if (initialGuess[i]! !== 0)
					return {
						ok: false,
						values: zero,
						iterations: 0,
						residualInf: 0,
						relativeResidualInf: Number.POSITIVE_INFINITY,
						rhsScale: 0,
						reason: 'inconsistent-zero-rhs',
					};
			}
		}
		ws.x.fill(0);
		return {
			ok: true,
			values: zero,
			iterations: 0,
			residualInf: 0,
			relativeResidualInf: 0,
			rhsScale: 0,
		};
	}
	// Normalize RHS and equivalent initial guess by RHS infinity.
	for (let i = 0; i < n; i++) ws.b[i] = ws.b[i]! / rhsMax;
	const target = Math.max(absTol, relTol * 1);
	if (initialGuess) {
		for (let i = 0; i < n; i++) ws.x[i] = initialGuess[i]! / rhsMax;
	} else {
		ws.x.fill(0);
	}
	const { x, r, z, p, ap, b } = ws;
	matvecComponent(component, x, ap);
	let residualInf = 0;
	for (let i = 0; i < n; i++) {
		const value = b[i]! - ap[i]!;
		r[i] = value;
		const abs = Math.abs(value);
		if (abs > residualInf) residualInf = abs;
	}
	if (residualInf <= target) {
		// Explicit recomputation is the same operation here but keep the guard explicit.
		const explicit = explicitResidualInf(component, b, x, ap, r);
		residualInf = explicit;
		if (explicit <= target) {
			const out = new Float64Array(n);
			for (let i = 0; i < n; i++) out[i] = x[i]! * rhsMax;
			return {
				ok: explicit <= guard,
				values: out,
				iterations: 0,
				residualInf: explicit * rhsMax,
				relativeResidualInf: explicit,
				rhsScale: rhsMax,
				...(explicit <= guard ? {} : { reason: 'residual-guard' }),
			};
		}
	}
	let rz = 0;
	for (let i = 0; i < n; i++) {
		const zi = r[i]! / diagonal[i]!;
		if (!Number.isFinite(zi))
			return {
				ok: false,
				values: zero,
				iterations: 0,
				residualInf: residualInf * rhsMax,
				relativeResidualInf: residualInf,
				rhsScale: rhsMax,
				reason: 'nonfinite-preconditioner',
			};
		z[i] = zi;
		p[i] = zi;
		rz += r[i]! * zi;
	}
	if (!(Number.isFinite(rz) && rz > 0))
		return {
			ok: false,
			values: zero,
			iterations: 0,
			residualInf: residualInf * rhsMax,
			relativeResidualInf: residualInf,
			rhsScale: rhsMax,
			reason: 'pcg-breakdown',
		};
	let iterations = 0;
	let converged = false;
	let breakdownReason: string | undefined;
	while (iterations < maxIterations) {
		yield;
		iterations += 1;
		matvecComponent(component, p, ap);
		let pAp = 0;
		let maxAp = 0;
		for (let i = 0; i < n; i++) {
			pAp += p[i]! * ap[i]!;
			const abs = Math.abs(ap[i]!);
			if (abs > maxAp) maxAp = abs;
		}
		if (!(Number.isFinite(pAp) && pAp > 0) || !Number.isFinite(maxAp)) {
			breakdownReason = 'non-spd-iteration';
			break;
		}
		const alpha = rz / pAp;
		if (!Number.isFinite(alpha)) {
			breakdownReason = 'nonfinite-steplength';
			break;
		}
		let finiteIterate = true;
		residualInf = 0;
		for (let i = 0; i < n; i++) {
			const nextX = x[i]! + alpha * p[i]!;
			if (!Number.isFinite(nextX)) finiteIterate = false;
			x[i] = nextX;
			const ri = r[i]! - alpha * ap[i]!;
			r[i] = ri;
			const abs = Math.abs(ri);
			if (abs > residualInf) residualInf = abs;
		}
		if (!finiteIterate) {
			breakdownReason = 'nonfinite-iterate';
			break;
		}
		if (residualInf <= target) {
			const explicit = explicitResidualInf(component, b, x, ap, r);
			residualInf = explicit;
			if (explicit <= target) {
				converged = true;
				break;
			}
			if (explicit > guard) {
				breakdownReason = 'residual-guard';
				break;
			}
			// Restart CG from the explicitly recomputed residual.
			rz = 0;
			for (let i = 0; i < n; i++) {
				const zi = r[i]! / diagonal[i]!;
				if (!Number.isFinite(zi)) {
					breakdownReason = 'nonfinite-preconditioner';
					break;
				}
				z[i] = zi;
				p[i] = zi;
				rz += r[i]! * zi;
			}
			if (breakdownReason) break;
			if (!(Number.isFinite(rz) && rz > 0)) {
				breakdownReason = 'pcg-breakdown';
				break;
			}
			continue;
		}
		let rzNext = 0;
		for (let i = 0; i < n; i++) {
			const zi = r[i]! / diagonal[i]!;
			if (!Number.isFinite(zi)) {
				breakdownReason = 'nonfinite-preconditioner';
				break;
			}
			z[i] = zi;
			rzNext += r[i]! * zi;
		}
		if (breakdownReason) break;
		if (!(Number.isFinite(rzNext) && rzNext > 0)) {
			breakdownReason = 'pcg-breakdown';
			break;
		}
		const beta = rzNext / rz;
		if (!Number.isFinite(beta)) {
			breakdownReason = 'nonfinite-steplength';
			break;
		}
		for (let i = 0; i < n; i++) p[i] = z[i]! + beta * p[i]!;
		rz = rzNext;
	}
	if (!converged) {
		const explicit = explicitResidualInf(component, b, x, ap, r);
		const reason =
			breakdownReason ?? (iterations >= maxIterations ? 'iteration-cap' : 'not-converged');
		return {
			ok: false,
			values: zero,
			iterations,
			residualInf: explicit * rhsMax,
			relativeResidualInf: explicit,
			rhsScale: rhsMax,
			reason,
		};
	}
	// Final explicit recomputation before accepting.
	const explicit = explicitResidualInf(component, b, x, ap, r);
	if (!(Number.isFinite(explicit) && explicit <= target && explicit <= guard))
		return {
			ok: false,
			values: zero,
			iterations,
			residualInf: Number.isFinite(explicit) ? explicit * rhsMax : Number.POSITIVE_INFINITY,
			relativeResidualInf: explicit,
			rhsScale: rhsMax,
			reason: explicit > guard ? 'residual-guard' : 'not-converged',
		};
	for (let i = 0; i < n; i++) {
		if (!Number.isFinite(x[i]!))
			return {
				ok: false,
				values: zero,
				iterations,
				residualInf: explicit * rhsMax,
				relativeResidualInf: explicit,
				rhsScale: rhsMax,
				reason: 'nonfinite-iterate',
			};
	}
	const out = new Float64Array(n);
	for (let i = 0; i < n; i++) out[i] = x[i]! * rhsMax;
	return {
		ok: true,
		values: out,
		iterations,
		residualInf: explicit * rhsMax,
		relativeResidualInf: explicit,
		rhsScale: rhsMax,
	};
}

/**
 * Solve one SPD component `(M + Lg/4) x = rhs` with Jacobi PCG.
 * Exported for direct numerical qualification (breakdown, cap exhaustion).
 */
export function solveWs6ComponentPcg(
	component: Ws6PcgComponent,
	rhs: ArrayLike<number>,
	initialGuess: ArrayLike<number> | null = null,
	options: Ws6PcgOptions = {},
): Ws6PcgResult {
	if (!Array.isArray(rhs) && !ArrayBuffer.isView(rhs))
		return {
			ok: false,
			values: new Float64Array(component.n),
			iterations: 0,
			residualInf: Number.POSITIVE_INFINITY,
			relativeResidualInf: Number.POSITIVE_INFINITY,
			rhsScale: 0,
			reason: 'invalid-rhs',
		};
	if (rhs.length !== component.n)
		return {
			ok: false,
			values: new Float64Array(component.n),
			iterations: 0,
			residualInf: Number.POSITIVE_INFINITY,
			relativeResidualInf: Number.POSITIVE_INFINITY,
			rhsScale: 0,
			reason: 'dimension-mismatch',
		};
	return drainSteps(
		solveComponentPcgSteps(
			packComponent(component),
			rhs,
			initialGuess,
			options,
			createPcgWorkspace(component.n),
		),
	);
}

export type Ws6StratumRoots = {
	readonly stratumId: string;
	readonly replicateRoots: readonly number[];
	/** Defaults to contributing. Structural zeros outside the plan set false. */
	readonly contributing?: boolean;
	/** Defaults to contributing. A required stratum with no roots blocks reconstruction. */
	readonly required?: boolean;
};

export type Ws6MinimumRootsResult =
	| {
			readonly ok: true;
			readonly minimumCumulativeRoots: number;
			readonly byStratum: readonly {
				readonly stratumId: string;
				readonly roots: number;
				readonly contributing: boolean;
			}[];
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string };

/**
 * N = minimum cumulative committed production root count over the frozen
 * source strata, summing R replicates per stratum and counting misses.
 */
export function resolveWs6MinimumCumulativeRoots(
	strata: readonly Ws6StratumRoots[],
): Ws6MinimumRootsResult {
	if (!Array.isArray(strata) || strata.length === 0)
		return freezeContract({
			ok: false as const,
			reason: 'empty-strata',
			message: 'WS6 reconstruction requires at least one frozen source stratum.',
		});
	const seen = new Set<string>();
	const byStratum: { stratumId: string; roots: number; contributing: boolean }[] = [];
	let contributingCount = 0;
	let minimum = Number.POSITIVE_INFINITY;
	for (const stratum of strata) {
		if (typeof stratum.stratumId !== 'string' || stratum.stratumId.length === 0)
			return freezeContract({
				ok: false as const,
				reason: 'invalid-stratum',
				message: 'WS6 stratumId must be nonempty.',
			});
		if (seen.has(stratum.stratumId))
			return freezeContract({
				ok: false as const,
				reason: 'duplicate-stratum',
				message: `Duplicate WS6 stratum ${stratum.stratumId}.`,
			});
		seen.add(stratum.stratumId);
		const contributing = stratum.contributing ?? true;
		if (!Array.isArray(stratum.replicateRoots))
			return freezeContract({
				ok: false as const,
				reason: 'invalid-replicate-roots',
				message: `WS6 stratum ${stratum.stratumId} requires a replicate root array.`,
			});
		let sum = 0;
		for (const roots of stratum.replicateRoots) {
			if (!Number.isSafeInteger(roots) || roots < 0)
				return freezeContract({
					ok: false as const,
					reason: 'invalid-replicate-roots',
					message: `WS6 stratum ${stratum.stratumId} has an invalid replicate root count.`,
				});
			sum += roots;
			if (!Number.isSafeInteger(sum))
				return freezeContract({
					ok: false as const,
					reason: 'numerical-overflow',
					message: `WS6 stratum ${stratum.stratumId} root sum overflowed safe integers.`,
				});
		}
		if (!contributing) {
			byStratum.push({ stratumId: stratum.stratumId, roots: 0, contributing: false });
			continue;
		}
		contributingCount += 1;
		const required = stratum.required ?? true;
		if (required && (stratum.replicateRoots.length === 0 || sum === 0))
			return freezeContract({
				ok: false as const,
				reason: 'required-stratum-no-roots',
				message: `Required WS6 stratum ${stratum.stratumId} has no committed roots.`,
			});
		byStratum.push({ stratumId: stratum.stratumId, roots: sum, contributing: true });
		if (sum > 0 && sum < minimum) minimum = sum;
	}
	if (contributingCount === 0)
		return freezeContract({
			ok: false as const,
			reason: 'no-contributing-strata',
			message: 'WS6 reconstruction has no contributing source stratum.',
		});
	if (!Number.isSafeInteger(minimum) || minimum <= 0)
		return freezeContract({
			ok: false as const,
			reason: 'required-stratum-no-roots',
			message: 'Required WS6 source strata have no committed roots for a positive count.',
		});
	return freezeContract({
		ok: true as const,
		minimumCumulativeRoots: minimum,
		byStratum,
	});
}

type OperatorComponent = {
	readonly globalIndices: Int32Array;
	readonly pcg: PackedComponent;
};

export type Ws6ApplyOptions = {
	/** Override inferred lane signedness: false keeps signed lanes unrectified. */
	readonly nonnegative?: boolean;
};

export type Ws6ApplyResult = {
	readonly ok: boolean;
	readonly values: readonly number[];
	readonly reason?: string;
	readonly iterations: number;
	readonly maxRelativeResidualInf: number;
	readonly massBefore: number;
	readonly massAfter: number;
	readonly massDrift: number;
	readonly maxComponentMassDrift: number;
	readonly minValue: number;
	readonly infinityNorm: number;
	readonly nonnegativeInput: boolean;
	readonly nonnegativeReSolved: boolean;
	readonly componentCount: number;
	readonly componentMinValues: readonly number[];
	readonly componentMassDrifts: readonly number[];
};

export type Ws6NeumannOperator = {
	readonly contract: typeof WS6_OPERATOR_CONTRACT;
	readonly recipe: typeof WS6_NEUMANN_RECIPE;
	readonly operatorKey: string;
	readonly bandwidthKey: string;
	readonly cellIds: readonly string[];
	readonly areasM2: readonly number[];
	readonly radiiM: readonly number[];
	readonly minimumCumulativeRoots: number;
	readonly faces: readonly Ws6OperatorFace[];
	readonly metadata: Ws6OperatorMetadata;
	apply(vector: readonly number[], options?: Ws6ApplyOptions): Ws6ApplyResult;
	applyCooperative(
		vector: readonly number[],
		clock: SliceClock,
		shouldStop?: () => boolean,
		options?: Ws6ApplyOptions,
	): Promise<Ws6ApplyResult | null>;
	reconstructLane(
		input: Ws6LaneExtensiveInput,
		options?: Ws6ApplyOptions,
	): Ws6LaneReconstructionResult;
	/** The same lane solve, paused between solver iterations. */
	reconstructLaneSteps(
		input: Ws6LaneExtensiveInput,
		options?: Ws6ApplyOptions,
	): Generator<void, Ws6LaneReconstructionResult, void>;
	solveScopes(input: Ws6ScopeSolveInput, options?: Ws6ApplyOptions): Ws6ScopeSolveResult;
};

export type Ws6LaneExtensiveInput = {
	readonly laneId: string;
	/** Complete historical extensive sums per leaf, base gain. */
	readonly extensiveSums: readonly number[] | Float64Array;
	/** Committed roots for this source replicate scope (misses included). */
	readonly committedRoots: number;
	/** True only for lanes proved nonnegative; signed lanes stay signed. */
	readonly nonnegative?: boolean;
};

export type Ws6LaneReconstructionResult = {
	readonly ok: boolean;
	readonly laneId: string;
	readonly reason?: string;
	readonly committedRoots: number;
	readonly values: ArrayLike<number>;
	readonly iterations: number;
	readonly maxRelativeResidualInf: number;
	readonly massBefore: number;
	readonly massAfter: number;
	readonly massDrift: number;
	readonly maxComponentMassDrift: number;
	readonly minValue: number;
	readonly nonnegativeInput: boolean;
	readonly nonnegativeReSolved: boolean;
};

export type Ws6ScopeInput = {
	readonly sourceId: string;
	readonly replicateId: string;
	readonly lanes: readonly Ws6LaneExtensiveInput[];
};

export type Ws6ScopeSolveInput = {
	readonly scopes: readonly Ws6ScopeInput[];
};

export type Ws6ScopeSolveResult = {
	readonly ok: boolean;
	readonly reason?: string;
	readonly results: readonly {
		readonly sourceId: string;
		readonly replicateId: string;
		readonly lanes: readonly Ws6LaneReconstructionResult[];
	}[];
};

type OperatorRuntime = {
	readonly cells: readonly Ws6NeumannCell[];
	readonly sortedCells: readonly Ws6NeumannCell[];
	readonly cellIndexById: ReadonlyMap<string, number>;
	readonly areas: Float64Array;
	readonly radii: Float64Array;
	readonly components: readonly OperatorComponent[];
	readonly componentByIndex: Int32Array;
	readonly maxComponentSize: number;
};

const WS6_OPERATORS = new WeakMap<Ws6NeumannOperator, OperatorRuntime>();

/** What the lanes of an operator are solved with: plain data that another worker can be sent. */
export type Ws6LaneShape = {
	readonly areas: Float64Array;
	readonly components: readonly OperatorComponent[];
	readonly maxComponentSize: number;
};

export function ws6LaneShapeOf(operator: Ws6NeumannOperator): Ws6LaneShape {
	const { areas, components, maxComponentSize } = WS6_OPERATORS.get(operator)!;
	return { areas, components, maxComponentSize };
}

type ComponentSolve = {
	values: Float64Array;
	iterations: number;
	maxRelativeResidualInf: number;
	/** Of its flux, relative to all light on it. */
	drift: number;
	minValue: number;
	infinityNorm: number;
	readonly tightened: boolean;
	/** Why there is no light. */
	readonly reason?: string;
};

export function createWs6LaneSolver({ areas, components, maxComponentSize }: Ws6LaneShape) {
	/** Lanes that are solved in turns each need one; a lane that is given up drops its own. */
	const spare: PcgWorkspace[] = [];
	/**
	 * The four steps on one component, and its checks. Nothing here depends on another component, so
	 * a component with the same cells and light gives the same numbers in any lane.
	 */
	const solveComponent = function* (
		{ globalIndices, pcg }: OperatorComponent,
		vector: ArrayLike<number>,
		nonnegative: boolean,
		workspace: PcgWorkspace,
		tighten = false,
	): Generator<void, ComponentSolve, void> {
		const n = pcg.n;
		let anyNonZero = false;
		for (let i = 0; i < n; i++) {
			if (vector[globalIndices[i]!]! !== 0) {
				anyNonZero = true;
				break;
			}
		}
		if (!anyNonZero) {
			return {
				values: new Float64Array(0),
				iterations: 0,
				maxRelativeResidualInf: 0,
				drift: 0,
				minValue: 0,
				infinityNorm: 0,
				tightened: tighten,
			};
		}
		const area = pcg.area;
		let values: Float64Array = new Float64Array(n);
		const mass = new Float64Array(n);
		const absMass = new Float64Array(n);
		let rhsMax = 0;
		for (let i = 0; i < n; i++) {
			const value = vector[globalIndices[i]!]!;
			values[i] = value;
			mass[i] = area[i]! * value;
			absMass[i] = area[i]! * Math.abs(value);
			rhsMax = Math.max(rhsMax, absMass[i]!);
		}
		const out: ComponentSolve = {
			values,
			iterations: 0,
			maxRelativeResidualInf: 0,
			drift: 0,
			minValue: 0,
			infinityNorm: 0,
			tightened: tighten,
		};
		if (rhsMax === 0)
			return values.some((value) => value !== 0)
				? { ...out, reason: 'inconsistent-zero-rhs' }
				: out;
		const before = compensatedSumWs6(mass);
		const rhs = new Float64Array(n);
		const stepped = tighten ? null : steppedOf(pcg);
		const summed = stepped && (yield* takeStepsSteps(stepped, area, values, workspace));
		// Written so that a residual that is no number is solved again too.
		const accepted = summed && summed.residualInf <= WS6_PCG_RELATIVE_TOLERANCE ? summed : null;
		if (accepted) {
			out.iterations = stepped!.terms.length;
			out.maxRelativeResidualInf = accepted.residualInf;
			values = accepted.values;
		}
		for (let step = accepted ? WS6_NEUMANN_STEPS : 0; step < WS6_NEUMANN_STEPS; step++) {
			for (let i = 0; i < n; i++) rhs[i] = area[i]! * values[i]!;
			const solved = yield* solveComponentPcgSteps(
				pcg,
				rhs,
				values,
				tighten ? { relativeTolerance: 1e-14, absoluteTolerance: 1e-16 } : {},
				workspace,
			);
			out.iterations += solved.iterations;
			if (!solved.ok) return { ...out, reason: solved.reason ?? 'solver-failed' };
			out.maxRelativeResidualInf = Math.max(out.maxRelativeResidualInf, solved.relativeResidualInf);
			values = solved.values;
			if (!values.every(Number.isFinite)) return { ...out, reason: 'nonfinite-iterate' };
		}
		out.values = values;
		out.minValue = Number.POSITIVE_INFINITY;
		for (let i = 0; i < n; i++) {
			out.minValue = Math.min(out.minValue, values[i]!);
			out.infinityNorm = Math.max(out.infinityNorm, Math.abs(values[i]!));
			mass[i] = area[i]! * values[i]!;
		}
		const drift = Math.abs(compensatedSumWs6(mass) - before);
		const scale = Math.max(1e-30, compensatedSumWs6(absMass));
		out.drift = drift / scale;
		if (drift > WS6_MASS_RELATIVE_TOLERANCE * scale)
			return { ...out, reason: 'mass-conservation-violation' };
		if (!nonnegative || out.minValue >= 0) return out;
		if (out.minValue < -WS6_NEGATIVE_ROUNDOFF_TOLERANCE * Math.max(1, out.infinityNorm))
			return { ...out, reason: 'positivity-violation' };
		// A negative physical total inside the diagnostic band is solved again to nonnegative
		// precision or withheld; never clamped.
		if (tighten) return { ...out, reason: 'negative-physical-total' };
		const again = yield* solveComponent({ globalIndices, pcg }, vector, true, workspace, true);
		again.iterations += out.iterations;
		return again;
	};
	// Results hold one number per cell, so they are plain arrays: deep-freezing 63,000 numbers
	// for every lane took longer than solving it.
	const applySteps = function* (
		vector: ArrayLike<number>,
		nonnegativeOption: boolean | undefined,
	): Generator<void, Ws6ApplyResult, void> {
		const n = areas.length;
		const none = () => new Array<number>(components.length).fill(0);
		const result = {
			ok: true,
			values: [] as number[],
			iterations: 0,
			maxRelativeResidualInf: 0,
			massBefore: 0,
			massAfter: 0,
			massDrift: 0,
			maxComponentMassDrift: 0,
			minValue: 0,
			infinityNorm: 0,
			nonnegativeInput: nonnegativeOption ?? true,
			nonnegativeReSolved: false,
			componentCount: components.length,
		};
		const fail = (reason: string, more: Partial<Ws6ApplyResult> = {}): Ws6ApplyResult =>
			Object.freeze({
				...result,
				maxRelativeResidualInf: Number.POSITIVE_INFINITY,
				componentMinValues: freezeContract(none()),
				componentMassDrifts: freezeContract(none()),
				...more,
				ok: false as const,
				values: new Array<number>(n).fill(0),
				reason,
			});
		if (!Array.isArray(vector) && !ArrayBuffer.isView(vector)) return fail('invalid-input');
		if (vector.length !== n) return fail('dimension-mismatch');
		let inferredNonnegative = true;
		let anyNonzero = false;
		for (let i = 0; i < n; i++) {
			if (!Number.isFinite(vector[i]!)) return fail('nonfinite-input');
			if (!(vector[i]! >= 0)) inferredNonnegative = false;
			if (vector[i]! !== 0) anyNonzero = true;
		}
		const nonnegativeInput = nonnegativeOption ?? inferredNonnegative;
		result.nonnegativeInput = nonnegativeInput;
		if (nonnegativeInput && !inferredNonnegative) return fail('negative-physical-sum');
		const current = new Float64Array(n);
		current.set(vector);
		const componentMinValues = none();
		const componentMassDrifts = none();
		if (anyNonzero) {
			const massValues = new Float64Array(n);
			for (let i = 0; i < n; i++) massValues[i] = areas[i]! * vector[i]!;
			result.massBefore = compensatedSumWs6(massValues);
			for (let i = 0; i < n; i++) massValues[i] = Math.abs(massValues[i]!);
			const absMassScale = Math.max(1e-30, compensatedSumWs6(massValues));
			yield;
			result.minValue = Number.POSITIVE_INFINITY;
			const workspace = spare.pop() ?? createPcgWorkspace(Math.max(1, maxComponentSize));
			for (const [c, component] of components.entries()) {
				const solved = yield* solveComponent(component, vector, nonnegativeInput, workspace);
				result.iterations += solved.iterations;
				result.maxRelativeResidualInf = Math.max(
					result.maxRelativeResidualInf,
					solved.maxRelativeResidualInf,
				);
				result.maxComponentMassDrift = Math.max(result.maxComponentMassDrift, solved.drift);
				result.minValue = Math.min(result.minValue, solved.minValue);
				result.infinityNorm = Math.max(result.infinityNorm, solved.infinityNorm);
				result.nonnegativeReSolved ||= solved.tightened;
				componentMinValues[c] = solved.minValue;
				componentMassDrifts[c] = solved.drift;
				if (solved.reason) {
					spare.push(workspace);
					return fail(solved.reason, { ...result, massAfter: result.massBefore });
				}
				for (let i = 0; i < solved.values.length; i++)
					current[component.globalIndices[i]!] = solved.values[i]!;
			}
			spare.push(workspace);
			yield;
			for (let i = 0; i < n; i++) massValues[i] = areas[i]! * current[i]!;
			result.massAfter = compensatedSumWs6(massValues);
			result.massDrift = Math.abs(result.massAfter - result.massBefore);
			if (result.massDrift > WS6_MASS_RELATIVE_TOLERANCE * absMassScale)
				return fail('mass-conservation-violation', {
					...result,
					componentMinValues: freezeContract(componentMinValues),
					componentMassDrifts: freezeContract(componentMassDrifts),
				});
		}
		return Object.freeze({
			...result,
			ok: true as const,
			values: Array.from(current),
			componentMinValues: freezeContract(componentMinValues),
			componentMassDrifts: freezeContract(componentMassDrifts),
		});
	};
	const reconstructLaneSteps = function* (
		lane: Ws6LaneExtensiveInput,
		options?: Ws6ApplyOptions,
	): Generator<void, Ws6LaneReconstructionResult, void> {
		const n = areas.length;
		const fail = (reason: string): Ws6LaneReconstructionResult =>
			Object.freeze({
				ok: false as const,
				laneId: lane.laneId,
				reason,
				committedRoots: lane.committedRoots,
				values: new Array<number>(n).fill(0),
				iterations: 0,
				maxRelativeResidualInf: Number.POSITIVE_INFINITY,
				massBefore: 0,
				massAfter: 0,
				massDrift: 0,
				maxComponentMassDrift: 0,
				minValue: 0,
				nonnegativeInput: lane.nonnegative ?? true,
				nonnegativeReSolved: false,
			});
		if (typeof lane.laneId !== 'string' || lane.laneId.length === 0) return fail('invalid-lane');
		if (!Number.isSafeInteger(lane.committedRoots) || lane.committedRoots <= 0)
			return fail('missing-required-stratum-roots');
		if (
			(!Array.isArray(lane.extensiveSums) && !ArrayBuffer.isView(lane.extensiveSums)) ||
			lane.extensiveSums.length !== n
		)
			return fail('dimension-mismatch');
		for (let i = 0; i < n; i++) {
			if (!Number.isFinite(lane.extensiveSums[i]!)) return fail('nonfinite-extensive-sum');
		}
		const inferredNonnegative = lane.extensiveSums.every((value) => value >= 0);
		const nonnegativeInput = lane.nonnegative ?? inferredNonnegative;
		if (nonnegativeInput && !inferredNonnegative) return fail('negative-physical-sum');
		const initialDensity = new Float64Array(n);
		const massTerms = new Float64Array(n);
		for (let i = 0; i < n; i++) {
			const density = lane.extensiveSums[i]! / (areas[i]! * lane.committedRoots);
			if (!Number.isFinite(density)) return fail('numerical-overflow');
			initialDensity[i] = density;
			massTerms[i] = areas[i]! * density;
		}
		const initialMass = compensatedSumWs6(massTerms);
		yield;
		const applied = yield* applySteps(initialDensity, options?.nonnegative ?? nonnegativeInput);
		return Object.freeze({
			ok: applied.ok,
			laneId: lane.laneId,
			...(applied.reason ? { reason: applied.reason } : {}),
			committedRoots: lane.committedRoots,
			values: applied.values,
			iterations: applied.iterations,
			maxRelativeResidualInf: applied.maxRelativeResidualInf,
			massBefore: initialMass,
			massAfter: applied.massAfter,
			massDrift: applied.massDrift,
			maxComponentMassDrift: applied.maxComponentMassDrift,
			minValue: applied.minValue,
			nonnegativeInput: applied.nonnegativeInput,
			nonnegativeReSolved: applied.nonnegativeReSolved,
		});
	};
	const reconstructLane = (lane: Ws6LaneExtensiveInput, options?: Ws6ApplyOptions) =>
		drainSteps(reconstructLaneSteps(lane, options));
	return { applySteps, reconstructLaneSteps, reconstructLane };
}

export type Ws6NeumannOperatorResult =
	| { readonly ok: true; readonly operator: Ws6NeumannOperator }
	| { readonly ok: false; readonly reason: string; readonly message: string };

function failureResult(reason: string, message: string): Ws6NeumannOperatorResult {
	return freezeContract({ ok: false as const, reason, message });
}

type ValidatedSubface = {
	readonly ia: number;
	readonly ib: number;
	readonly lengthM: number;
	readonly dA: number;
	readonly dB: number;
};

function validateAndNormalizeSubfaces(
	subfaces: readonly Ws6NeumannSubface[],
	indexById: ReadonlyMap<string, number>,
):
	| { ok: true; subfaces: readonly ValidatedSubface[] }
	| { ok: false; reason: string; message: string } {
	const out: ValidatedSubface[] = [];
	for (const face of subfaces) {
		const ia = indexById.get(face.cellA);
		const ib = indexById.get(face.cellB);
		if (ia === undefined || ib === undefined)
			return {
				ok: false,
				reason: 'unknown-subface-cell',
				message: `WS6 subface references unknown cell ${face.cellA}/${face.cellB}.`,
			};
		if (ia === ib)
			return {
				ok: false,
				reason: 'invalid-subface',
				message: `WS6 subface ${face.cellA} references itself.`,
			};
		const length = face.sharedEdgeLengthM;
		const dA = face.centerToFaceA;
		const dB = face.centerToFaceB;
		if (!Number.isFinite(length) || length < 0)
			return {
				ok: false,
				reason: 'invalid-subface-length',
				message: `WS6 subface ${face.cellA}/${face.cellB} length must be finite and nonnegative.`,
			};
		if (!Number.isFinite(dA) || !Number.isFinite(dB) || dA < 0 || dB < 0)
			return {
				ok: false,
				reason: 'invalid-subface-distance',
				message: `WS6 subface ${face.cellA}/${face.cellB} centroid-to-face distances must be finite and nonnegative.`,
			};
		if (length === 0) continue;
		if (!(dA > 0) || !(dB > 0))
			return {
				ok: false,
				reason: 'nonpositive-permeable-weight',
				message: `WS6 subface ${face.cellA}/${face.cellB} has a nonpositive permeable weight.`,
			};
		out.push({ ia, ib, lengthM: length, dA, dB });
	}
	return { ok: true, subfaces: out };
}

export function createWs6NeumannOperator(input: Ws6NeumannOperatorInput): Ws6NeumannOperatorResult {
	return drainSteps(ws6NeumannOperatorSteps(input));
}

/** The same operator build, paused between its assembly stages. */
export function* ws6NeumannOperatorSteps(
	input: Ws6NeumannOperatorInput,
): Generator<void, Ws6NeumannOperatorResult, void> {
	if (!Array.isArray(input.cells) || input.cells.length === 0)
		return failureResult('empty-topology', 'WS6 operator requires at least one measured leaf.');
	if (!Array.isArray(input.subfaces))
		return failureResult('invalid-subfaces', 'WS6 operator requires a subface array.');
	const sorted = [...input.cells].sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	yield;
	const indexById = new Map<string, number>();
	for (let i = 0; i < sorted.length; i++) {
		if (i % 8192 === 8191) yield;
		const cell = sorted[i]!;
		if (typeof cell.cellId !== 'string' || cell.cellId.length === 0)
			return failureResult('invalid-cell', 'WS6 cellId must be nonempty.');
		if (indexById.has(cell.cellId))
			return failureResult('duplicate-cell', `Duplicate WS6 cell ${cell.cellId}.`);
		if (!(Number.isFinite(cell.areaM2) && cell.areaM2 > 0))
			return failureResult(
				'invalid-area',
				`WS6 cell ${cell.cellId} area must be finite and positive.`,
			);
		if (!(Number.isFinite(cell.nominalSideM) && cell.nominalSideM > 0))
			return failureResult(
				'invalid-nominal-side',
				`WS6 cell ${cell.cellId} nominalSideM must be finite and positive.`,
			);
		indexById.set(cell.cellId, i);
	}
	yield;
	const validated = validateAndNormalizeSubfaces(input.subfaces, indexById);
	if (validated.ok === false) return failureResult(validated.reason, validated.message);
	const subfaces = validated.subfaces;
	yield;
	// Unique permeable face pairs for the bandwidth topology.
	const pairTopology = new Map<string, { cellA: string; cellB: string }>();
	let seen = 0;
	for (const face of subfaces) {
		if (++seen % 1024 === 0) yield;
		const a = sorted[face.ia]!.cellId;
		const b = sorted[face.ib]!.cellId;
		const key = a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
		if (!pairTopology.has(key))
			pairTopology.set(key, a < b ? { cellA: a, cellB: b } : { cellA: b, cellB: a });
	}
	const bandwidthInput: {
		cells: readonly Ws6BandwidthCellInput[];
		faces: readonly { cellA: string; cellB: string }[];
		minimumCumulativeRoots: number;
		topologyRevision?: string;
		metricRevision?: string;
		barrierRevision?: string;
	} = {
		cells: sorted.map((cell) => ({
			cellId: cell.cellId,
			areaM2: cell.areaM2,
			nominalSideM: cell.nominalSideM,
		})),
		faces: [...pairTopology.values()].sort(
			(a, b) => compareCodeUnits(a.cellA, b.cellA) || compareCodeUnits(a.cellB, b.cellB),
		),
		minimumCumulativeRoots: input.minimumCumulativeRoots,
		...(input.topologyRevision !== undefined ? { topologyRevision: input.topologyRevision } : {}),
		...(input.metricRevision !== undefined ? { metricRevision: input.metricRevision } : {}),
		...(input.barrierRevision !== undefined ? { barrierRevision: input.barrierRevision } : {}),
	};
	yield;
	const bandwidth: Ws6BandwidthResult = yield* ws6BandwidthRadiiSteps(bandwidthInput);
	if (bandwidth.ok === false) return failureResult(bandwidth.reason, bandwidth.message);
	yield;
	const radii = new Float64Array(sorted.length);
	for (let i = 0; i < sorted.length; i++) {
		if (i % 8192 === 8191) yield;
		const radius = bandwidth.radiiByCell[sorted[i]!.cellId]!;
		if (!(Number.isFinite(radius) && radius > 0))
			return failureResult('invalid-radius', `WS6 radius for ${sorted[i]!.cellId} is invalid.`);
		radii[i] = radius;
	}
	// Aggregate conductances over unordered pairs. Repeated subfaces sum.
	const pairMap = new Map<
		string,
		{ ia: number; ib: number; conductance: number; subfaceCount: number }
	>();
	for (const face of subfaces) {
		if (++seen % 1024 === 0) yield;
		const lo = Math.min(face.ia, face.ib);
		const hi = Math.max(face.ia, face.ib);
		const key = `${lo}:${hi}`;
		const rA = radii[lo]!;
		const rB = radii[hi]!;
		const conductance = ((rA * rA + rB * rB) / 16) * (face.lengthM / (face.dA + face.dB));
		if (!(Number.isFinite(conductance) && conductance > 0))
			return failureResult(
				'nonpositive-permeable-weight',
				`WS6 subface ${sorted[face.ia]!.cellId}/${sorted[face.ib]!.cellId} computed a nonpositive or nonfinite conductance.`,
			);
		const existing = pairMap.get(key);
		if (existing) {
			const next = existing.conductance + conductance;
			if (!Number.isFinite(next))
				return failureResult('numerical-overflow', 'WS6 aggregated conductance overflowed.');
			existing.conductance = next;
			existing.subfaceCount += 1;
		} else {
			pairMap.set(key, { ia: lo, ib: hi, conductance, subfaceCount: 1 });
		}
	}
	yield;
	const pairList = [...pairMap.values()].sort((a, b) => a.ia - b.ia || a.ib - b.ib);
	yield;
	const faces: Ws6OperatorFace[] = pairList.map((pair) =>
		Object.freeze({
			cellA: sorted[pair.ia]!.cellId,
			cellB: sorted[pair.ib]!.cellId,
			conductanceM2: pair.conductance,
			subfaceCount: pair.subfaceCount,
		}),
	);
	yield;
	// Connected components over positive conductance faces.
	const parent = sorted.map((_, i) => i);
	const find = (x: number): number => {
		let root = x;
		while (parent[root] !== root) root = parent[root]!;
		let cur = x;
		while (parent[cur] !== root) {
			const next = parent[cur]!;
			parent[cur] = root;
			cur = next;
		}
		return root;
	};
	for (const pair of pairList) {
		const ra = find(pair.ia);
		const rb = find(pair.ib);
		if (ra !== rb) {
			const chosen = Math.min(ra, rb);
			parent[ra] = chosen;
			parent[rb] = chosen;
		}
	}
	yield;
	const groups = new Map<number, number[]>();
	for (let i = 0; i < sorted.length; i++) {
		if (i % 8192 === 8191) yield;
		const root = find(i);
		const list = groups.get(root) ?? [];
		list.push(i);
		groups.set(root, list);
	}
	const groupKeys = [...groups.keys()].sort((a, b) => groups.get(a)![0]! - groups.get(b)![0]!);
	const componentByIndex = new Int32Array(sorted.length);
	for (let ci = 0; ci < groupKeys.length; ci++)
		for (const gi of groups.get(groupKeys[ci]!)!) componentByIndex[gi] = ci;
	yield;
	// A pair always joins two cells of one component.
	const pairsByComponent: (typeof pairList)[] = groupKeys.map(() => []);
	for (const pair of pairList) pairsByComponent[componentByIndex[pair.ia]!]!.push(pair);
	const components: OperatorComponent[] = [];
	for (let ci = 0; ci < groupKeys.length; ci++) {
		yield;
		const globalIndices = [...groups.get(groupKeys[ci]!)!].sort((a, b) => a - b);
		const local = new Map<number, number>();
		for (let li = 0; li < globalIndices.length; li++) local.set(globalIndices[li]!, li);
		yield;
		const n = globalIndices.length;
		const area = new Float64Array(n);
		for (let li = 0; li < n; li++) area[li] = sorted[globalIndices[li]!]!.areaM2;
		const edges: Ws6PcgEdge[] = [];
		for (const pair of pairsByComponent[ci]!)
			edges.push({
				a: local.get(pair.ia)!,
				b: local.get(pair.ib)!,
				conductance: pair.conductance,
			});
		yield;
		const diag = new Float64Array(n);
		for (let li = 0; li < n; li++) diag[li] = area[li]!;
		for (const edge of edges) {
			const half = 0.25 * edge.conductance;
			diag[edge.a] = diag[edge.a]! + half;
			diag[edge.b] = diag[edge.b]! + half;
		}
		components.push({
			globalIndices: Int32Array.from(globalIndices),
			pcg: packComponent({ n, area, diagonal: diag, edges }),
		});
	}
	const areas = new Float64Array(sorted.length);
	for (let i = 0; i < sorted.length; i++) areas[i] = sorted[i]!.areaM2;
	const maxComponentSize = components.reduce((max, c) => Math.max(max, c.pcg.n), 0);
	const laneOrdering = input.laneOrdering ? [...input.laneOrdering] : [];
	const arithmeticVersion = input.arithmeticVersion ?? WS6_OPERATOR_ARITHMETIC;
	yield;
	// The content lists every cell and face, so only its digest travels.
	const operatorDigest = yield* digestCanonicalTablesSteps(
		[
			WS6_OPERATOR_CONTRACT,
			WS6_NEUMANN_RECIPE,
			input.topologyRevision ?? 'ws6-topology/default',
			input.metricRevision ?? 'ws6-metric/default',
			input.barrierRevision ?? 'ws6-barrier/default',
			bandwidth.minimumCumulativeRoots,
			bandwidth.bandwidthKey,
			laneOrdering,
			arithmeticVersion,
			[
				'steps',
				WS6_NEUMANN_STEPS,
				'relTol',
				WS6_PCG_RELATIVE_TOLERANCE,
				'absTol',
				WS6_PCG_ABSOLUTE_TOLERANCE,
				'guard',
				WS6_PCG_RESIDUAL_GUARD,
				'massTol',
				WS6_MASS_RELATIVE_TOLERANCE,
				'negativeTol',
				WS6_NEGATIVE_ROUNDOFF_TOLERANCE,
				'iterCap',
				'max(100,min(2000,4L))',
			],
		],
		[
			{
				count: sorted.length,
				row: (i) => {
					const cell = sorted[i]!;
					return [cell.cellId, cell.areaM2, cell.nominalSideM, radii[i]];
				},
			},
			{
				count: faces.length,
				row: (i) => {
					const face = faces[i]!;
					return [face.cellA, face.cellB, face.conductanceM2];
				},
			},
		],
	);
	const operatorKey = `ws6-operator:${operatorDigest}`;
	yield;
	const metadata: Ws6OperatorMetadata = freezeContract({
		recipe: WS6_NEUMANN_RECIPE,
		steps: WS6_NEUMANN_STEPS,
		relativeTolerance: WS6_PCG_RELATIVE_TOLERANCE,
		absoluteTolerance: WS6_PCG_ABSOLUTE_TOLERANCE,
		iterationCapRule: 'max(100,min(2000,4L))',
		residualGuard: WS6_PCG_RESIDUAL_GUARD,
		massRelativeTolerance: WS6_MASS_RELATIVE_TOLERANCE,
		negativeRoundoffTolerance: WS6_NEGATIVE_ROUNDOFF_TOLERANCE,
		minimumCumulativeRoots: bandwidth.minimumCumulativeRoots,
		bandwidthKey: bandwidth.bandwidthKey,
		operatorKey,
		topologyRevision: bandwidth.topologyRevision,
		metricRevision: bandwidth.metricRevision,
		barrierRevision: bandwidth.barrierRevision,
		laneOrdering: freezeContract(laneOrdering),
		arithmeticVersion,
		cellCount: sorted.length,
		faceCount: faces.length,
		componentCount: components.length,
		skewFaceCount: 0,
	});
	const sortedCells = Object.freeze(sorted.map((cell) => Object.freeze({ ...cell })));
	yield;
	const cellIds = Object.freeze(sorted.map((cell) => cell.cellId));
	const areasPublic = Object.freeze(sorted.map((cell) => cell.areaM2));
	const runtime: OperatorRuntime = {
		cells: sortedCells,
		sortedCells,
		cellIndexById: indexById,
		areas,
		radii,
		components,
		componentByIndex,
		maxComponentSize,
	};
	return Object.freeze({
		ok: true as const,
		operator: operatorOf(runtime, {
			faces: Object.freeze(faces),
			metadata,
			cellIds,
			areasM2: areasPublic,
		}),
	});
}

/** What an operator offers, over what its lanes are solved with. */
function operatorOf(
	runtime: OperatorRuntime,
	named: Pick<Ws6NeumannOperator, 'faces' | 'metadata' | 'cellIds' | 'areasM2'>,
): Ws6NeumannOperator {
	const { applySteps, reconstructLaneSteps, reconstructLane } = createWs6LaneSolver(runtime);
	const solveScopes = (
		input: Ws6ScopeSolveInput,
		options?: Ws6ApplyOptions,
	): Ws6ScopeSolveResult => {
		if (!Array.isArray(input.scopes))
			return freezeContract({
				ok: false as const,
				reason: 'invalid-scopes',
				results: freezeContract([]),
			});
		const seenScopes = new Set<string>();
		const results: {
			sourceId: string;
			replicateId: string;
			lanes: Ws6LaneReconstructionResult[];
		}[] = [];
		let failure: string | undefined;
		for (const scope of [...input.scopes].sort(
			(a, b) =>
				compareCodeUnits(a.sourceId, b.sourceId) || compareCodeUnits(a.replicateId, b.replicateId),
		)) {
			const scopeKey = `${scope.sourceId}\u0000${scope.replicateId}`;
			if (seenScopes.has(scopeKey)) {
				failure = 'duplicate-scope';
				break;
			}
			seenScopes.add(scopeKey);
			const laneResults: Ws6LaneReconstructionResult[] = [];
			for (const lane of scope.lanes) {
				const result = reconstructLane(lane, options);
				laneResults.push(result);
				if (!result.ok) {
					failure = result.reason ?? 'lane-solve-failed';
					break;
				}
			}
			results.push({
				sourceId: scope.sourceId,
				replicateId: scope.replicateId,
				lanes: freezeContract(laneResults),
			});
			if (failure) break;
		}
		return freezeContract({
			ok: failure === undefined,
			...(failure ? { reason: failure } : {}),
			results: freezeContract(
				results.map((entry) =>
					freezeContract({ ...entry, lanes: freezeContract([...entry.lanes]) }),
				),
			),
		});
	};
	const handle: Ws6NeumannOperator = Object.freeze({
		contract: WS6_OPERATOR_CONTRACT,
		recipe: WS6_NEUMANN_RECIPE,
		...named,
		operatorKey: named.metadata.operatorKey,
		bandwidthKey: named.metadata.bandwidthKey,
		radiiM: Object.freeze(Array.from(runtime.radii)),
		minimumCumulativeRoots: named.metadata.minimumCumulativeRoots,
		apply: (vector: readonly number[], options?: Ws6ApplyOptions) =>
			drainSteps(applySteps(vector, options?.nonnegative)),
		applyCooperative: (
			vector: readonly number[],
			clock: SliceClock,
			shouldStop?: () => boolean,
			options?: Ws6ApplyOptions,
		) =>
			runCooperativeSteps(
				applySteps(vector, options?.nonnegative),
				clock,
				shouldStop ?? (() => false),
			).then((done) => done?.value ?? null),
		reconstructLane,
		reconstructLaneSteps,
		solveScopes,
	});
	WS6_OPERATORS.set(handle, runtime);
	return handle;
}

export function isRegisteredWs6NeumannOperator(value: unknown): value is Ws6NeumannOperator {
	return (
		typeof value === 'object' && value !== null && WS6_OPERATORS.has(value as Ws6NeumannOperator)
	);
}

function fragmentCentroidDistance(
	cell: ReceiverCell,
	fragment: ReceiverFaceFragment,
): { readonly distanceM: number; readonly skew: boolean } {
	const scale = Math.sqrt(cell.chartAreaScaleM2);
	const [u, v] = cell.centroidChart;
	const [x1, y1] = fragment.startChart;
	const [x2, y2] = fragment.endChart;
	const dx = x2 - x1;
	const dy = y2 - y1;
	const len2 = dx * dx + dy * dy;
	const len = Math.sqrt(len2);
	if (!(Number.isFinite(len) && len > 0)) return { distanceM: Number.NaN, skew: true };
	const t = ((u - x1) * dx + (v - y1) * dy) / len2;
	let distanceChart: number;
	let skew = false;
	if (t >= 0 && t <= 1) {
		distanceChart = Math.abs(dx * (v - y1) - dy * (u - x1)) / len;
	} else {
		skew = true;
		const ex = t < 0 ? x1 : x2;
		const ey = t < 0 ? y1 : y2;
		distanceChart = Math.hypot(u - ex, v - ey);
	}
	return { distanceM: distanceChart * scale, skew };
}

export type Ws6MeshOperatorInput = {
	readonly mesh: ReceiverMesh;
	readonly minimumCumulativeRoots: number;
	readonly topologyRevision?: string;
	readonly metricRevision?: string;
	readonly barrierRevision?: string;
	/** Further groups that light must not be spread across. */
	readonly barrierOf?: (cellId: string) => string | number;
	readonly laneOrdering?: readonly string[];
	readonly arithmeticVersion?: string;
};

export function createWs6NeumannOperatorFromMesh(
	input: Ws6MeshOperatorInput,
): Ws6NeumannOperatorResult {
	return drainSteps(ws6NeumannOperatorFromMeshSteps(input));
}

/** The same operator build, paused between its assembly stages. */
export function* ws6NeumannOperatorFromMeshSteps(
	input: Ws6MeshOperatorInput,
): Generator<void, Ws6NeumannOperatorResult, void> {
	if (!isRegisteredReceiverMesh(input.mesh))
		return failureResult(
			'unregistered-receiver-mesh',
			'WS6 operator requires a registered ReceiverMesh.',
		);
	const leaves = input.mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => compareCodeUnits(a.cellId, b.cellId));
	if (leaves.length === 0)
		return failureResult(
			'empty-mesh',
			'WS6 operator requires at least one supported receiver leaf.',
		);
	yield;
	const leafById = new Map(leaves.map((cell) => [cell.cellId, cell]));
	yield;
	const cells: Ws6NeumannCell[] = [];
	for (const cell of leaves) {
		const boundsArea =
			(cell.bounds.uMax - cell.bounds.uMin) * (cell.bounds.vMax - cell.bounds.vMin);
		const nominalSideM = Math.sqrt(Math.max(0, boundsArea) * cell.chartAreaScaleM2);
		cells.push({ cellId: cell.cellId, areaM2: cell.coveredAreaM2, nominalSideM });
	}
	yield;
	const subfaces: Ws6NeumannSubface[] = [];
	let skewFaceCount = 0;
	const faces = receiverFaces(input.mesh);
	for (let k = 0; k < faces.count; k++) {
		if (k % 256 === 255) yield;
		const link = faces.at(k);
		const cellA = leafById.get(link.cellA);
		const cellB = leafById.get(link.cellB);
		if (!cellA || !cellB)
			return failureResult(
				'unknown-face-cell',
				`WS6 mesh face ${link.cellA}|${link.cellB} references an unknown or non-leaf cell.`,
			);
		if (cellA.barrierGroup !== cellB.barrierGroup) continue;
		if (input.barrierOf && input.barrierOf(link.cellA) !== input.barrierOf(link.cellB)) continue;
		for (const fragment of link.fragments) {
			const lengthM = fragment.lengthM;
			if (!(Number.isFinite(lengthM) && lengthM > 0))
				return failureResult(
					'invalid-subface-length',
					`WS6 mesh face ${link.cellA}|${link.cellB} has an invalid fragment length.`,
				);
			const distA = fragmentCentroidDistance(cellA, fragment);
			const distB = fragmentCentroidDistance(cellB, fragment);
			if (distA.skew || distB.skew) skewFaceCount += 1;
			if (
				!(distA.distanceM > 0) ||
				!(distB.distanceM > 0) ||
				!Number.isFinite(distA.distanceM) ||
				!Number.isFinite(distB.distanceM)
			)
				return failureResult(
					'nonpositive-permeable-weight',
					`WS6 mesh face ${link.cellA}|${link.cellB} has a zero or invalid centroid-to-face distance.`,
				);
			subfaces.push({
				cellA: cellA.cellId,
				cellB: cellB.cellId,
				sharedEdgeLengthM: lengthM,
				centerToFaceA: distA.distanceM,
				centerToFaceB: distB.distanceM,
			});
		}
	}
	yield;
	const result = yield* ws6NeumannOperatorSteps({
		cells,
		subfaces,
		minimumCumulativeRoots: input.minimumCumulativeRoots,
		...(input.topologyRevision !== undefined ? { topologyRevision: input.topologyRevision } : {}),
		...(input.metricRevision !== undefined ? { metricRevision: input.metricRevision } : {}),
		...(input.barrierRevision !== undefined ? { barrierRevision: input.barrierRevision } : {}),
		...(input.laneOrdering !== undefined ? { laneOrdering: input.laneOrdering } : {}),
		...(input.arithmeticVersion !== undefined
			? { arithmeticVersion: input.arithmeticVersion }
			: {}),
	});
	if (!result.ok) return result;
	if (skewFaceCount === 0) return result;
	// Bind the skew count into a handle; the frozen base stays as it is.
	const derived: Ws6NeumannOperator = Object.freeze({
		...result.operator,
		metadata: freezeContract({ ...result.operator.metadata, skewFaceCount }),
	});
	WS6_OPERATORS.set(derived, WS6_OPERATORS.get(result.operator)!);
	return Object.freeze({ ok: true as const, operator: derived });
}

/**
 * The same operator with every radius multiplied. A radius enters only through the conductance
 * r²·L/d, so everything but the conductances stays, and with a power of two they stay exact.
 */
export function* widerWs6OperatorSteps(
	operator: Ws6NeumannOperator,
	radiusScale: number,
): Generator<void, Ws6NeumannOperator, void> {
	const runtime = WS6_OPERATORS.get(operator)!;
	const factor = radiusScale ** 2;
	const components: OperatorComponent[] = [];
	for (const { globalIndices, pcg } of runtime.components) {
		yield;
		const quarter = pcg.quarter.map((value) => value * factor);
		const diagonal = Float64Array.from(pcg.area);
		for (let e = 0; e < quarter.length; e++) {
			const [i, j] = [pcg.a[e]!, pcg.b[e]!];
			diagonal[i] = diagonal[i]! + quarter[e]!;
			diagonal[j] = diagonal[j]! + quarter[e]!;
		}
		components.push({ globalIndices, pcg: { ...pcg, quarter, diagonal } });
	}
	yield;
	const faces: Ws6OperatorFace[] = [];
	for (const face of operator.faces) {
		if (faces.length % 8192 === 8191) yield;
		faces.push(Object.freeze({ ...face, conductanceM2: face.conductanceM2 * factor }));
	}
	yield;
	const radii = runtime.radii.map((radius) => radius * radiusScale);
	const wider = { ...runtime, components, radii };
	const operatorKey = `${operator.operatorKey}*${radiusScale}`;
	const bandwidthKey = `${operator.bandwidthKey}*${radiusScale}`;
	return operatorOf(wider, {
		faces,
		metadata: freezeContract({ ...operator.metadata, operatorKey, bandwidthKey }),
		cellIds: operator.cellIds,
		areasM2: operator.areasM2,
	});
}

export function buildWs6FiniteVolumeTopologyGraph(
	cells: readonly Ws6NeumannCell[],
	subfaces: readonly Ws6NeumannSubface[],
): FiniteVolumeGraph {
	return createFiniteVolumeGraph(
		cells.map((cell) => ({ cellId: cell.cellId, areaM2: cell.areaM2 })),
		subfaces.map((face) => ({
			cellA: face.cellA,
			cellB: face.cellB,
			sharedEdgeLengthM: face.sharedEdgeLengthM,
			centerToFaceA: face.centerToFaceA,
			centerToFaceB: face.centerToFaceB,
		})),
	);
}

/** Face summary list for qualification serialization (not an operator input). */
export function summarizeWs6OperatorFaces(
	operator: Ws6NeumannOperator,
): readonly Ws6OperatorFace[] {
	return operator.faces;
}

export type Ws6ReplicateFunctionalInput = {
	readonly functionalIds: readonly string[];
	/** One entry per replicate: evaluated linear functional values. */
	readonly replicateValues: readonly (readonly number[])[];
	/** Global gain applied once to means and squared to variances/covariances. */
	readonly gain?: number;
};

export type Ws6ReplicateSummary =
	| {
			readonly ok: true;
			readonly R: number;
			readonly functionalIds: readonly string[];
			readonly gain: number;
			readonly mean: readonly number[];
			readonly standardError: readonly number[];
			readonly covarianceOfMean: readonly (readonly number[])[];
			readonly sampleCovariance: readonly (readonly number[])[];
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string };

/**
 * Linear replicate summaries for fixed functionals using the same pooled R
 * operator: SE² = Σ(x_r − mean)² / [R(R−1)]. Paired replicate vectors preserve
 * joint covariance; independent strata combine separately with gain² scaling.
 */
export function summarizeWs6ReplicateFunctionals(
	input: Ws6ReplicateFunctionalInput,
): Ws6ReplicateSummary {
	const ids = input.functionalIds;
	if (!Array.isArray(ids) || ids.length === 0)
		return freezeContract({
			ok: false as const,
			reason: 'empty-functionals',
			message: 'WS6 replicate summary requires at least one fixed functional.',
		});
	const p = ids.length;
	if (!Array.isArray(input.replicateValues) || input.replicateValues.length < 2)
		return freezeContract({
			ok: false as const,
			reason: 'insufficient-replicates',
			message: 'WS6 replicate summary requires at least two independent replicates.',
		});
	const R = input.replicateValues.length;
	const gain = input.gain ?? 1;
	if (!Number.isFinite(gain) || gain < 0)
		return freezeContract({
			ok: false as const,
			reason: 'invalid-gain',
			message: 'WS6 replicate summary gain must be finite and nonnegative.',
		});
	for (let r = 0; r < R; r++) {
		const row = input.replicateValues[r] as readonly number[] | undefined;
		if (!row || typeof row.length !== 'number')
			return freezeContract({
				ok: false as const,
				reason: 'invalid-replicate-values',
				message: `WS6 replicate ${r} values are invalid.`,
			});
		if (row.length !== p)
			return freezeContract({
				ok: false as const,
				reason: 'dimension-mismatch',
				message: `WS6 replicate ${r} has ${row.length} functional values, expected ${p}.`,
			});
		for (let j = 0; j < p; j++) {
			if (!Number.isFinite(row[j]!))
				return freezeContract({
					ok: false as const,
					reason: 'nonfinite-replicate-value',
					message: `WS6 replicate ${r} functional ${ids[j]} is not finite.`,
				});
		}
	}
	const mean = new Array<number>(p).fill(0);
	for (let r = 0; r < R; r++)
		for (let j = 0; j < p; j++) mean[j] = mean[j]! + input.replicateValues[r]![j]!;
	for (let j = 0; j < p; j++) mean[j] = (mean[j]! / R) * gain;
	const sampleCovariance: number[][] = Array.from({ length: p }, () =>
		new Array<number>(p).fill(0),
	);
	// Compute centered values in base units before applying gain once.
	const baseMean = new Array<number>(p).fill(0);
	for (let r = 0; r < R; r++)
		for (let j = 0; j < p; j++) baseMean[j] = baseMean[j]! + input.replicateValues[r]![j]!;
	for (let j = 0; j < p; j++) baseMean[j] = baseMean[j]! / R;
	for (let r = 0; r < R; r++) {
		const row = input.replicateValues[r]!;
		for (let j = 0; j < p; j++) {
			const dj = row[j]! - baseMean[j]!;
			for (let k = 0; k < p; k++) {
				const dk = row[k]! - baseMean[k]!;
				sampleCovariance[j]![k] = sampleCovariance[j]![k]! + dj * dk;
			}
		}
	}
	for (let j = 0; j < p; j++) {
		for (let k = 0; k < p; k++) {
			sampleCovariance[j]![k] = (sampleCovariance[j]![k]! / (R - 1)) * gain * gain;
			if (!Number.isFinite(sampleCovariance[j]![k]!))
				return freezeContract({
					ok: false as const,
					reason: 'numerical-overflow',
					message: 'WS6 replicate covariance overflowed.',
				});
		}
	}
	const covarianceOfMean = sampleCovariance.map((row) => row.map((value) => value / R));
	const standardError = covarianceOfMean.map((row, j) => Math.sqrt(Math.max(0, row[j]!)));
	return freezeContract({
		ok: true as const,
		R,
		functionalIds: freezeContract([...ids]),
		gain,
		mean: freezeContract(mean),
		standardError: freezeContract(standardError),
		covarianceOfMean: freezeContract(covarianceOfMean.map((row) => freezeContract(row))),
		sampleCovariance: freezeContract(sampleCovariance.map((row) => freezeContract(row))),
	});
}

export type Ws6IndependentSummaryInput = {
	readonly summary: Extract<Ws6ReplicateSummary, { ok: true }>;
	readonly gain: number;
};

/** Combine independent source strata: variances scale by gain², means linearly. */
export function combineIndependentWs6ReplicateSummaries(
	inputs: readonly Ws6IndependentSummaryInput[],
): Ws6ReplicateSummary {
	if (!Array.isArray(inputs) || inputs.length === 0)
		return freezeContract({
			ok: false as const,
			reason: 'empty-summaries',
			message: 'WS6 independent summary combination requires at least one source summary.',
		});
	const ids = inputs[0]!.summary.functionalIds;
	if (ids.length === 0)
		return freezeContract({
			ok: false as const,
			reason: 'empty-functionals',
			message: 'WS6 source summaries have no functionals.',
		});
	const p = ids.length;
	let totalR = 0;
	const mean = new Array<number>(p).fill(0);
	const covarianceOfMean: number[][] = Array.from({ length: p }, () =>
		new Array<number>(p).fill(0),
	);
	for (const entry of inputs) {
		const summary = entry.summary;
		if (!summary.ok)
			return freezeContract({
				ok: false as const,
				reason: 'invalid-source-summary',
				message: 'Cannot combine a failed WS6 source summary.',
			});
		if (summary.functionalIds.length !== p)
			return freezeContract({
				ok: false as const,
				reason: 'functional-mismatch',
				message: 'WS6 source summaries disagree on functional width.',
			});
		for (let j = 0; j < p; j++) {
			if (summary.functionalIds[j] !== ids[j])
				return freezeContract({
					ok: false as const,
					reason: 'functional-mismatch',
					message: 'WS6 source summaries disagree on functional IDs.',
				});
		}
		if (!Number.isFinite(entry.gain) || entry.gain < 0)
			return freezeContract({
				ok: false as const,
				reason: 'invalid-gain',
				message: 'WS6 source summary gain must be finite and nonnegative.',
			});
		totalR += summary.R;
		for (let j = 0; j < p; j++) mean[j] = mean[j]! + summary.mean[j]! * entry.gain;
		const gainSquared = entry.gain * entry.gain;
		for (let j = 0; j < p; j++)
			for (let k = 0; k < p; k++)
				covarianceOfMean[j]![k] =
					covarianceOfMean[j]![k]! + summary.covarianceOfMean[j]![k]! * gainSquared;
	}
	const sampleCovariance = covarianceOfMean.map((row) => row.map((value) => value * totalR));
	const standardError = covarianceOfMean.map((row, j) => Math.sqrt(Math.max(0, row[j]!)));
	return freezeContract({
		ok: true as const,
		R: totalR,
		functionalIds: freezeContract([...ids]),
		gain: 1,
		mean: freezeContract(mean),
		standardError: freezeContract(standardError),
		covarianceOfMean: freezeContract(covarianceOfMean.map((row) => freezeContract(row))),
		sampleCovariance: freezeContract(sampleCovariance.map((row) => freezeContract(row))),
	});
}

export type Ws6RestrictionTerm = {
	readonly cellId: string;
	readonly areaM2: number;
};

export type Ws6RestrictionTarget = {
	readonly targetId: string;
	readonly terms: readonly Ws6RestrictionTerm[];
};

export type Ws6RestrictionResult =
	| {
			readonly ok: true;
			readonly targets: readonly {
				readonly targetId: string;
				readonly areaM2: number;
				readonly integral: number;
				readonly average: number;
			}[];
			readonly totalIntegral: number;
	  }
	| { readonly ok: false; readonly reason: string; readonly message: string };

/**
 * Retained-field projection/restriction hook. Every term is a positive area
 * weight (intersection, footprint or gutter); no negative or zero weights.
 */
export function restrictWs6FieldToTargets(input: {
	readonly valuesByCell: Readonly<Record<string, number>>;
	readonly targets: readonly Ws6RestrictionTarget[];
}): Ws6RestrictionResult {
	const targets: { targetId: string; areaM2: number; integral: number; average: number }[] = [];
	const seen = new Set<string>();
	for (const target of input.targets) {
		if (typeof target.targetId !== 'string' || target.targetId.length === 0)
			return freezeContract({
				ok: false as const,
				reason: 'invalid-target',
				message: 'WS6 restriction targetId must be nonempty.',
			});
		if (seen.has(target.targetId))
			return freezeContract({
				ok: false as const,
				reason: 'duplicate-target',
				message: `Duplicate WS6 restriction target ${target.targetId}.`,
			});
		seen.add(target.targetId);
		if (!Array.isArray(target.terms) || target.terms.length === 0)
			return freezeContract({
				ok: false as const,
				reason: 'empty-target-support',
				message: `WS6 restriction target ${target.targetId} has no support terms.`,
			});
		let area = 0;
		const contributions: number[] = [];
		for (const term of target.terms) {
			const value = input.valuesByCell[term.cellId];
			if (value === undefined || !Number.isFinite(value))
				return freezeContract({
					ok: false as const,
					reason: 'unknown-or-invalid-cell',
					message: `WS6 restriction term references missing or nonfinite cell ${term.cellId}.`,
				});
			if (!(Number.isFinite(term.areaM2) && term.areaM2 > 0))
				return freezeContract({
					ok: false as const,
					reason: 'nonpositive-area-weight',
					message: `WS6 restriction area weight for ${term.cellId} must be positive and finite.`,
				});
			area += term.areaM2;
			contributions.push(term.areaM2 * value);
		}
		if (!(Number.isFinite(area) && area > 0))
			return freezeContract({
				ok: false as const,
				reason: 'numerical-overflow',
				message: `WS6 restriction target ${target.targetId} support area overflowed.`,
			});
		const integral = compensatedSumWs6(contributions);
		if (!Number.isFinite(integral))
			return freezeContract({
				ok: false as const,
				reason: 'numerical-overflow',
				message: `WS6 restriction target ${target.targetId} integral overflowed.`,
			});
		targets.push({ targetId: target.targetId, areaM2: area, integral, average: integral / area });
	}
	const totalIntegral = compensatedSumWs6(targets.map((target) => target.integral));
	if (!Number.isFinite(totalIntegral))
		return freezeContract({
			ok: false as const,
			reason: 'numerical-overflow',
			message: 'WS6 restriction total integral overflowed.',
		});
	return freezeContract({
		ok: true as const,
		targets: freezeContract(targets),
		totalIntegral,
	});
}

export type Ws6FunctionalProjection = {
	readonly functionalId: string;
	readonly weightsByCell: Readonly<Record<string, number>>;
};

/** Fixed linear functional projection from retained cell values. */
export function projectWs6RetainedField(input: {
	readonly valuesByCell: Readonly<Record<string, number>>;
	readonly functionals: readonly Ws6FunctionalProjection[];
}):
	| { readonly ok: true; readonly values: Readonly<Record<string, number>> }
	| { readonly ok: false; readonly reason: string; readonly message: string } {
	const values: Record<string, number> = {};
	for (const functional of input.functionals) {
		if (typeof functional.functionalId !== 'string' || functional.functionalId.length === 0)
			return freezeContract({
				ok: false as const,
				reason: 'invalid-functional',
				message: 'WS6 functionalId must be nonempty.',
			});
		let total = 0;
		for (const [cellId, weight] of Object.entries(functional.weightsByCell)) {
			if (!Number.isFinite(weight))
				return freezeContract({
					ok: false as const,
					reason: 'nonfinite-weight',
					message: `WS6 functional ${functional.functionalId} has a nonfinite weight.`,
				});
			const value = input.valuesByCell[cellId];
			if (value === undefined || !Number.isFinite(value))
				return freezeContract({
					ok: false as const,
					reason: 'unknown-or-invalid-cell',
					message: `WS6 functional ${functional.functionalId} references missing cell ${cellId}.`,
				});
			total += weight * value;
		}
		if (!Number.isFinite(total))
			return freezeContract({
				ok: false as const,
				reason: 'numerical-overflow',
				message: `WS6 functional ${functional.functionalId} overflowed.`,
			});
		values[functional.functionalId] = total;
	}
	return freezeContract({ ok: true as const, values: freezeContract(values) });
}

/** Helper re-exported for qualification metadata without import cycles. */
export function ws6OperatorFaceCount(operator: Ws6NeumannOperator): number {
	return operator.faces.length;
}

export type { FiniteVolumeGraphFace };
