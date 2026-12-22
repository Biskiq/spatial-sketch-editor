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
 *   - component-wise Jacobi PCG with strict residual, mass and positivity
 *     checks, refusing instead of clamping or hiding failures
 *
 * The operator is immutable. Replicate and multi-lane solves share one pooled
 * operator and one PCG workspace, streamed one scope at a time.
 */
import { compareCodeUnits, encodeCanonicalTuple, freezeContract } from './contract';
import type { SliceClock } from '../optics/cooperative';
import { drainSteps } from './receiver-support-forest';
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

function matvecComponent(
	component: Ws6PcgComponent,
	values: Float64Array,
	out: Float64Array,
): void {
	const { n, area, edges } = component;
	for (let i = 0; i < n; i++) out[i] = area[i]! * values[i]!;
	for (let e = 0; e < edges.length; e++) {
		const edge = edges[e]!;
		const flux = 0.25 * edge.conductance * (values[edge.a]! - values[edge.b]!);
		out[edge.a] = out[edge.a]! + flux;
		out[edge.b] = out[edge.b]! - flux;
	}
}

function explicitResidualInf(
	component: Ws6PcgComponent,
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

function solveComponentPcgInternal(
	component: Ws6PcgComponent,
	rhsInput: ArrayLike<number>,
	initialGuess: ArrayLike<number> | null,
	options: Ws6PcgOptions,
	ws: PcgWorkspace,
): Ws6PcgResult {
	const n = component.n;
	const { area, diagonal, edges } = component;
	const relTol = options.relativeTolerance ?? WS6_PCG_RELATIVE_TOLERANCE;
	const absTol = options.absoluteTolerance ?? WS6_PCG_ABSOLUTE_TOLERANCE;
	const guard = options.residualGuard ?? WS6_PCG_RESIDUAL_GUARD;
	const maxIterations = options.maxIterations ?? Math.max(100, Math.min(2000, 4 * Math.max(1, n)));
	const zero = new Float64Array(n);
	if (!Number.isInteger(n) || n < 1)
		return {
			ok: false,
			values: zero,
			iterations: 0,
			residualInf: Number.POSITIVE_INFINITY,
			relativeResidualInf: Number.POSITIVE_INFINITY,
			rhsScale: 0,
			reason: 'invalid-component',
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
		if (!(Number.isFinite(area[i]!) && area[i]! > 0))
			return {
				ok: false,
				values: zero,
				iterations: 0,
				residualInf: Number.POSITIVE_INFINITY,
				relativeResidualInf: Number.POSITIVE_INFINITY,
				rhsScale: 0,
				reason: 'invalid-component-area',
			};
		if (!(Number.isFinite(diagonal[i]!) && diagonal[i]! > 0))
			return {
				ok: false,
				values: zero,
				iterations: 0,
				residualInf: Number.POSITIVE_INFINITY,
				relativeResidualInf: Number.POSITIVE_INFINITY,
				rhsScale: 0,
				reason: 'invalid-component-diagonal',
			};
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
	for (const edge of edges) {
		if (
			!Number.isInteger(edge.a) ||
			!Number.isInteger(edge.b) ||
			edge.a < 0 ||
			edge.b < 0 ||
			edge.a >= n ||
			edge.b >= n ||
			!(Number.isFinite(edge.conductance) && edge.conductance > 0)
		)
			return {
				ok: false,
				values: zero,
				iterations: 0,
				residualInf: Number.POSITIVE_INFINITY,
				relativeResidualInf: Number.POSITIVE_INFINITY,
				rhsScale: 0,
				reason: 'invalid-component-edge',
			};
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

async function solveComponentPcgCooperativeInternal(
	component: Ws6PcgComponent,
	rhsInput: ArrayLike<number>,
	initialGuess: ArrayLike<number> | null,
	options: Ws6PcgOptions,
	ws: PcgWorkspace,
	clock: SliceClock,
	shouldStop?: () => boolean,
): Promise<Ws6PcgResult | null> {
	const n = component.n;
	const { area, diagonal, edges } = component;
	const relTol = options.relativeTolerance ?? WS6_PCG_RELATIVE_TOLERANCE;
	const absTol = options.absoluteTolerance ?? WS6_PCG_ABSOLUTE_TOLERANCE;
	const guard = options.residualGuard ?? WS6_PCG_RESIDUAL_GUARD;
	const maxIterations = options.maxIterations ?? Math.max(100, Math.min(2000, 4 * Math.max(1, n)));
	const zero = new Float64Array(n);
	const fail = (reason: string, iterations = 0): Ws6PcgResult => ({
		ok: false,
		values: zero,
		iterations,
		residualInf: Number.POSITIVE_INFINITY,
		relativeResidualInf: Number.POSITIVE_INFINITY,
		rhsScale: 0,
		reason,
	});
	if (!Number.isInteger(n) || n < 1) return fail('invalid-component');
	if (
		!(relTol > 0) ||
		!(absTol > 0) ||
		!(guard > 0) ||
		!Number.isInteger(maxIterations) ||
		maxIterations < 1
	)
		return fail('invalid-solver-options');
	for (let i = 0; i < n; i++) {
		if (!(Number.isFinite(area[i]!) && area[i]! > 0)) return fail('invalid-component-area');
		if (!(Number.isFinite(diagonal[i]!) && diagonal[i]! > 0))
			return fail('invalid-component-diagonal');
		if (!Number.isFinite(rhsInput[i]!)) return fail('nonfinite-rhs');
		if (initialGuess && !Number.isFinite(initialGuess[i]!)) return fail('nonfinite-initial-guess');
		ws.b[i] = rhsInput[i]!;
	}
	for (const edge of edges) {
		if (
			!Number.isInteger(edge.a) ||
			!Number.isInteger(edge.b) ||
			edge.a < 0 ||
			edge.b < 0 ||
			edge.a >= n ||
			edge.b >= n ||
			!(Number.isFinite(edge.conductance) && edge.conductance > 0)
		)
			return fail('invalid-component-edge');
	}
	if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
	let rhsMax = 0;
	for (let i = 0; i < n; i++) {
		const abs = Math.abs(ws.b[i]!);
		if (abs > rhsMax) rhsMax = abs;
	}
	if (rhsMax === 0) {
		if (initialGuess) {
			for (let i = 0; i < n; i++) {
				if (initialGuess[i]! !== 0) return fail('inconsistent-zero-rhs');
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
	for (let i = 0; i < n; i++) ws.b[i] = ws.b[i]! / rhsMax;
	const target = Math.max(absTol, relTol);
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
	const finish = (iterations: number): Ws6PcgResult => {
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
	};
	if (residualInf <= target) {
		const explicit = explicitResidualInf(component, b, x, ap, r);
		residualInf = explicit;
		if (explicit <= target) return finish(0);
	}
	let rz = 0;
	for (let i = 0; i < n; i++) {
		const zi = r[i]! / diagonal[i]!;
		if (!Number.isFinite(zi)) return fail('nonfinite-preconditioner');
		z[i] = zi;
		p[i] = zi;
		rz += r[i]! * zi;
	}
	if (!(Number.isFinite(rz) && rz > 0)) return fail('pcg-breakdown');
	let iterations = 0;
	let converged = false;
	let breakdownReason: string | undefined;
	while (iterations < maxIterations) {
		if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
		iterations += 1;
		matvecComponent(component, p, ap);
		let pAp = 0;
		for (let i = 0; i < n; i++) pAp += p[i]! * ap[i]!;
		if (!(Number.isFinite(pAp) && pAp > 0)) {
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
		return {
			ok: false,
			values: zero,
			iterations,
			residualInf: explicit * rhsMax,
			relativeResidualInf: explicit,
			rhsScale: rhsMax,
			reason: breakdownReason ?? (iterations >= maxIterations ? 'iteration-cap' : 'not-converged'),
		};
	}
	return finish(iterations);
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
	return solveComponentPcgInternal(
		component,
		rhs,
		initialGuess,
		options,
		createPcgWorkspace(component.n),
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
	readonly globalIndices: readonly number[];
	readonly pcg: Ws6PcgComponent;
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
	solveScopes(input: Ws6ScopeSolveInput, options?: Ws6ApplyOptions): Ws6ScopeSolveResult;
};

export type Ws6LaneExtensiveInput = {
	readonly laneId: string;
	/** Complete historical extensive sums per leaf, base gain. */
	readonly extensiveSums: readonly number[];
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
	readonly initialDensity: readonly number[];
	readonly values: readonly number[];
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
	readonly workspace: PcgWorkspace;
	readonly maxComponentSize: number;
};

const WS6_OPERATORS = new WeakMap<Ws6NeumannOperator, OperatorRuntime>();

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
	const indexById = new Map<string, number>();
	for (let i = 0; i < sorted.length; i++) {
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
	for (const face of subfaces) {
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
	const faces: Ws6OperatorFace[] = pairList.map((pair) =>
		freezeContract({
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
	const groups = new Map<number, number[]>();
	for (let i = 0; i < sorted.length; i++) {
		const root = find(i);
		const list = groups.get(root) ?? [];
		list.push(i);
		groups.set(root, list);
	}
	const groupKeys = [...groups.keys()].sort((a, b) => groups.get(a)![0]! - groups.get(b)![0]!);
	const componentByIndex = new Int32Array(sorted.length);
	const components: OperatorComponent[] = [];
	for (let ci = 0; ci < groupKeys.length; ci++) {
		yield;
		const globalIndices = [...groups.get(groupKeys[ci]!)!].sort((a, b) => a - b);
		for (const gi of globalIndices) componentByIndex[gi] = ci;
		const local = new Map<number, number>();
		for (let li = 0; li < globalIndices.length; li++) local.set(globalIndices[li]!, li);
		const n = globalIndices.length;
		const area = new Float64Array(n);
		for (let li = 0; li < n; li++) area[li] = sorted[globalIndices[li]!]!.areaM2;
		const edges: Ws6PcgEdge[] = [];
		for (const pair of pairList) {
			const a = local.get(pair.ia);
			const b = local.get(pair.ib);
			if (a === undefined || b === undefined) continue;
			edges.push({ a, b, conductance: pair.conductance });
		}
		const diag = new Float64Array(n);
		for (let li = 0; li < n; li++) diag[li] = area[li]!;
		for (const edge of edges) {
			const half = 0.25 * edge.conductance;
			diag[edge.a] = diag[edge.a]! + half;
			diag[edge.b] = diag[edge.b]! + half;
		}
		const pcg: Ws6PcgComponent = Object.freeze({
			n,
			area,
			diagonal: diag,
			edges: Object.freeze(edges),
		});
		components.push({ globalIndices, pcg });
	}
	const areas = new Float64Array(sorted.length);
	for (let i = 0; i < sorted.length; i++) areas[i] = sorted[i]!.areaM2;
	const maxComponentSize = components.reduce((max, c) => Math.max(max, c.pcg.n), 0);
	const laneOrdering = input.laneOrdering ? [...input.laneOrdering] : [];
	const arithmeticVersion = input.arithmeticVersion ?? WS6_OPERATOR_ARITHMETIC;
	yield;
	const operatorKey = encodeCanonicalTuple([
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
		sorted.map((cell, i) => [cell.cellId, cell.areaM2, cell.nominalSideM, radii[i]]),
		faces.map((face) => [face.cellA, face.cellB, face.conductanceM2]),
	]);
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
	const sortedCells = freezeContract(sorted.map((cell) => ({ ...cell })));
	yield;
	const workspace = createPcgWorkspace(Math.max(1, maxComponentSize));
	const cellIds = freezeContract(sorted.map((cell) => cell.cellId));
	const areasPublic = freezeContract(sorted.map((cell) => cell.areaM2));
	const radiiPublic = freezeContract(sorted.map((cell, i) => radii[i]!));
	const runtime: OperatorRuntime = {
		cells: sortedCells,
		sortedCells,
		cellIndexById: indexById,
		areas,
		radii,
		components,
		componentByIndex,
		workspace,
		maxComponentSize,
	};
	void runtime.maxComponentSize;
	const applyCore = (
		vector: readonly number[],
		nonnegativeOption: boolean | undefined,
		tighten = false,
	): Ws6ApplyResult => {
		const n = sorted.length;
		const zeroValues = freezeContract(new Array<number>(n).fill(0));
		const fail = (reason: string): Ws6ApplyResult =>
			freezeContract({
				ok: false as const,
				values: zeroValues,
				reason,
				iterations: 0,
				maxRelativeResidualInf: Number.POSITIVE_INFINITY,
				massBefore: 0,
				massAfter: 0,
				massDrift: 0,
				maxComponentMassDrift: 0,
				minValue: 0,
				infinityNorm: 0,
				nonnegativeInput: nonnegativeOption ?? true,
				nonnegativeReSolved: false,
				componentCount: components.length,
				componentMinValues: freezeContract(new Array<number>(components.length).fill(0)),
				componentMassDrifts: freezeContract(new Array<number>(components.length).fill(0)),
			});
		if (!Array.isArray(vector) && !ArrayBuffer.isView(vector)) return fail('invalid-input');
		if (vector.length !== n) return fail('dimension-mismatch');
		for (let i = 0; i < n; i++) {
			if (!Number.isFinite(vector[i]!)) return fail('nonfinite-input');
		}
		const inferredNonnegative = vector.every((value) => value >= 0);
		const nonnegativeInput = nonnegativeOption ?? inferredNonnegative;
		if (nonnegativeInput && !inferredNonnegative) return fail('negative-physical-sum');
		const inputMassValues = new Float64Array(n);
		for (let i = 0; i < n; i++) inputMassValues[i] = areas[i]! * vector[i]!;
		const massBefore = compensatedSumWs6(inputMassValues);
		const absMassScale = compensatedSumWs6(
			Float64Array.from(vector, (value, i) => areas[i]! * Math.abs(value)),
		);
		let current = Float64Array.from(vector);
		// Single-cell components have identity operator; still verify mass/positivity.
		let anyNonzero = false;
		for (let i = 0; i < n; i++) if (vector[i]! !== 0) anyNonzero = true;
		if (!anyNonzero) {
			const compMin = components.map(() => 0);
			const compDrift = components.map(() => 0);
			return freezeContract({
				ok: true as const,
				values: freezeContract(Array.from(current)),
				iterations: 0,
				maxRelativeResidualInf: 0,
				massBefore: 0,
				massAfter: 0,
				massDrift: 0,
				maxComponentMassDrift: 0,
				minValue: 0,
				infinityNorm: 0,
				nonnegativeInput,
				nonnegativeReSolved: false,
				componentCount: components.length,
				componentMinValues: freezeContract(compMin),
				componentMassDrifts: freezeContract(compDrift),
			});
		}
		let iterations = 0;
		let maxRelativeResidualInf = 0;
		let failureReason: string | undefined;
		const maxIterations = Math.max(100, Math.min(2000, 4 * Math.max(1, n)));
		for (let step = 0; step < WS6_NEUMANN_STEPS && !failureReason; step++) {
			for (let ci = 0; ci < components.length && !failureReason; ci++) {
				const component = components[ci]!;
				const localN = component.pcg.n;
				const rhs = new Float64Array(localN);
				const guess = new Float64Array(localN);
				for (let li = 0; li < localN; li++) {
					const gi = component.globalIndices[li]!;
					const value = current[gi]!;
					guess[li] = value;
					rhs[li] = component.pcg.area[li]! * value;
				}
				let rhsMax = 0;
				for (let li = 0; li < localN; li++) {
					const abs = Math.abs(rhs[li]!);
					if (abs > rhsMax) rhsMax = abs;
				}
				if (rhsMax === 0) {
					for (let li = 0; li < localN; li++) {
						if (guess[li]! !== 0) {
							failureReason = 'inconsistent-zero-rhs';
							break;
						}
					}
					continue;
				}
				const solved = solveComponentPcgInternal(
					component.pcg,
					rhs,
					guess,
					{
						maxIterations,
						...(tighten ? { relativeTolerance: 1e-14, absoluteTolerance: 1e-16 } : {}),
					},
					runtime.workspace,
				);
				iterations += solved.iterations;
				if (!solved.ok) {
					failureReason = solved.reason ?? 'solver-failed';
					break;
				}
				maxRelativeResidualInf = Math.max(maxRelativeResidualInf, solved.relativeResidualInf);
				for (let li = 0; li < localN; li++) {
					const gi = component.globalIndices[li]!;
					const next = solved.values[li]!;
					if (!Number.isFinite(next)) {
						failureReason = 'nonfinite-iterate';
						break;
					}
					current[gi] = next;
				}
			}
		}
		if (failureReason)
			return freezeContract({
				ok: false as const,
				values: zeroValues,
				reason: failureReason,
				iterations,
				maxRelativeResidualInf,
				massBefore,
				massAfter: massBefore,
				massDrift: 0,
				maxComponentMassDrift: 0,
				minValue: 0,
				infinityNorm: 0,
				nonnegativeInput,
				nonnegativeReSolved: false,
				componentCount: components.length,
				componentMinValues: freezeContract(new Array<number>(components.length).fill(0)),
				componentMassDrifts: freezeContract(new Array<number>(components.length).fill(0)),
			});
		// Verify component mass drift against initial operator input.
		const absDenominator = Math.max(1e-30, absMassScale);
		const componentMassDrifts: number[] = [];
		const componentMinValues: number[] = [];
		let maxComponentMassDrift = 0;
		let minValue = Number.POSITIVE_INFINITY;
		let infinityNorm = 0;
		for (let ci = 0; ci < components.length; ci++) {
			const component = components[ci]!;
			const finalMassTerms: number[] = [];
			const initialMassTerms: number[] = [];
			const absMassTerms: number[] = [];
			let compMin = Number.POSITIVE_INFINITY;
			for (let li = 0; li < component.pcg.n; li++) {
				const gi = component.globalIndices[li]!;
				const value = current[gi]!;
				const abs = Math.abs(value);
				if (abs > infinityNorm) infinityNorm = abs;
				if (value < compMin) compMin = value;
				if (value < minValue) minValue = value;
				const area = areas[gi]!;
				finalMassTerms.push(area * value);
				initialMassTerms.push(area * vector[gi]!);
				absMassTerms.push(area * Math.abs(vector[gi]!));
			}
			const finalComponentMass = compensatedSumWs6(finalMassTerms);
			const initialComponentMass = compensatedSumWs6(initialMassTerms);
			const absComponentScale = compensatedSumWs6(absMassTerms);
			const drift = Math.abs(finalComponentMass - initialComponentMass);
			const relative = drift / Math.max(1e-30, absComponentScale);
			componentMassDrifts.push(relative);
			componentMinValues.push(Number.isFinite(compMin) ? compMin : 0);
			if (drift > WS6_MASS_RELATIVE_TOLERANCE * Math.max(1e-30, absComponentScale))
				failureReason = 'mass-conservation-violation';
			if (relative > maxComponentMassDrift) maxComponentMassDrift = relative;
		}
		const massAfter = compensatedSumWs6(
			Float64Array.from(current, (value, i) => areas[i]! * value),
		);
		const massDrift = Math.abs(massAfter - massBefore);
		if (massDrift > WS6_MASS_RELATIVE_TOLERANCE * absDenominator)
			failureReason = failureReason ?? 'mass-conservation-violation';
		if (!Number.isFinite(minValue)) minValue = 0;
		if (!Number.isFinite(infinityNorm)) infinityNorm = 0;
		if (failureReason)
			return freezeContract({
				ok: false as const,
				values: zeroValues,
				reason: failureReason,
				iterations,
				maxRelativeResidualInf,
				massBefore,
				massAfter,
				massDrift,
				maxComponentMassDrift,
				minValue,
				infinityNorm,
				nonnegativeInput,
				nonnegativeReSolved: false,
				componentCount: components.length,
				componentMinValues: freezeContract(componentMinValues),
				componentMassDrifts: freezeContract(componentMassDrifts),
			});
		if (nonnegativeInput) {
			const roundoffBound = WS6_NEGATIVE_ROUNDOFF_TOLERANCE * Math.max(1, infinityNorm);
			if (minValue < -roundoffBound)
				return freezeContract({
					ok: false as const,
					values: zeroValues,
					reason: 'positivity-violation',
					iterations,
					maxRelativeResidualInf,
					massBefore,
					massAfter,
					massDrift,
					maxComponentMassDrift,
					minValue,
					infinityNorm,
					nonnegativeInput,
					nonnegativeReSolved: false,
					componentCount: components.length,
					componentMinValues: freezeContract(componentMinValues),
					componentMassDrifts: freezeContract(componentMassDrifts),
				});
			if (minValue < 0 && !tighten) {
				// Negative physical total inside the diagnostic band must be re-solved
				// to nonnegative precision or withheld; never clamp.
				const retry = applyCore(vector, true, true);
				if (!retry.ok || retry.minValue < 0)
					return freezeContract({
						ok: false as const,
						values: zeroValues,
						reason: 'negative-physical-total',
						iterations: iterations + retry.iterations,
						maxRelativeResidualInf: Math.max(maxRelativeResidualInf, retry.maxRelativeResidualInf),
						massBefore,
						massAfter,
						massDrift,
						maxComponentMassDrift,
						minValue,
						infinityNorm,
						nonnegativeInput,
						nonnegativeReSolved: false,
						componentCount: components.length,
						componentMinValues: freezeContract(componentMinValues),
						componentMassDrifts: freezeContract(componentMassDrifts),
					});
				return freezeContract({ ...retry, nonnegativeReSolved: true });
			}
			if (minValue < 0 && tighten)
				return freezeContract({
					ok: false as const,
					values: zeroValues,
					reason: 'negative-physical-total',
					iterations,
					maxRelativeResidualInf,
					massBefore,
					massAfter,
					massDrift,
					maxComponentMassDrift,
					minValue,
					infinityNorm,
					nonnegativeInput,
					nonnegativeReSolved: false,
					componentCount: components.length,
					componentMinValues: freezeContract(componentMinValues),
					componentMassDrifts: freezeContract(componentMassDrifts),
				});
		}
		return freezeContract({
			ok: true as const,
			values: freezeContract(Array.from(current)),
			iterations,
			maxRelativeResidualInf,
			massBefore,
			massAfter,
			massDrift,
			maxComponentMassDrift,
			minValue,
			infinityNorm,
			nonnegativeInput,
			nonnegativeReSolved: false,
			componentCount: components.length,
			componentMinValues: freezeContract(componentMinValues),
			componentMassDrifts: freezeContract(componentMassDrifts),
		});
	};
	const applyCooperativeCore = async (
		vector: readonly number[],
		clock: SliceClock,
		shouldStop: (() => boolean) | undefined,
		nonnegativeOption: boolean | undefined,
	): Promise<Ws6ApplyResult | null> => {
		const n = sorted.length;
		if ((!Array.isArray(vector) && !ArrayBuffer.isView(vector)) || vector.length !== n)
			return applyCore(vector as readonly number[], nonnegativeOption);
		for (let i = 0; i < n; i++)
			if (!Number.isFinite(vector[i]!)) return applyCore(vector, nonnegativeOption);
		const inferredNonnegative = vector.every((value) => value >= 0);
		const nonnegativeInput = nonnegativeOption ?? inferredNonnegative;
		if (nonnegativeInput && !inferredNonnegative) return applyCore(vector, nonnegativeOption);
		if (vector.every((value) => value === 0)) return applyCore(vector, nonnegativeOption);
		const zeroValues = freezeContract(new Array<number>(n).fill(0));
		const inputMassTerms = new Float64Array(n);
		const active = new Float64Array(n);
		let absMassScale = 0;
		for (let i = 0; i < n; i++) {
			active[i] = vector[i]!;
			inputMassTerms[i] = areas[i]! * vector[i]!;
			absMassScale += areas[i]! * Math.abs(vector[i]!);
		}
		const massBefore = compensatedSumWs6(inputMassTerms);
		let current = active;
		let iterations = 0;
		let maxRelativeResidualInf = 0;
		let failureReason: string | undefined;
		const maxIterations = Math.max(100, Math.min(2000, 4 * Math.max(1, n)));
		for (let step = 0; step < WS6_NEUMANN_STEPS && !failureReason; step++) {
			if (clock.shouldYield() && !(await clock.checkpoint(shouldStop))) return null;
			for (let ci = 0; ci < components.length && !failureReason; ci++) {
				const component = components[ci]!;
				const localN = component.pcg.n;
				const rhs = new Float64Array(localN);
				const guess = new Float64Array(localN);
				for (let li = 0; li < localN; li++) {
					const gi = component.globalIndices[li]!;
					guess[li] = current[gi]!;
					rhs[li] = component.pcg.area[li]! * current[gi]!;
				}
				const solved = await solveComponentPcgCooperativeInternal(
					component.pcg,
					rhs,
					guess,
					{ maxIterations },
					runtime.workspace,
					clock,
					shouldStop,
				);
				if (!solved) return null;
				iterations += solved.iterations;
				if (!solved.ok) {
					failureReason = solved.reason ?? 'solver-failed';
					break;
				}
				maxRelativeResidualInf = Math.max(maxRelativeResidualInf, solved.relativeResidualInf);
				for (let li = 0; li < localN; li++) {
					const gi = component.globalIndices[li]!;
					const next = solved.values[li]!;
					if (!Number.isFinite(next)) {
						failureReason = 'nonfinite-iterate';
						break;
					}
					current[gi] = next;
				}
			}
		}
		if (failureReason)
			return freezeContract({
				ok: false as const,
				values: zeroValues,
				reason: failureReason,
				iterations,
				maxRelativeResidualInf,
				massBefore,
				massAfter: massBefore,
				massDrift: 0,
				maxComponentMassDrift: 0,
				minValue: 0,
				infinityNorm: 0,
				nonnegativeInput,
				nonnegativeReSolved: false,
				componentCount: components.length,
				componentMinValues: freezeContract(new Array<number>(components.length).fill(0)),
				componentMassDrifts: freezeContract(new Array<number>(components.length).fill(0)),
			});
		const componentMassDrifts: number[] = [];
		const componentMinValues: number[] = [];
		let maxComponentMassDrift = 0;
		let minValue = Number.POSITIVE_INFINITY;
		let infinityNorm = 0;
		for (let ci = 0; ci < components.length; ci++) {
			const component = components[ci]!;
			const finalTerms: number[] = [];
			let initialMass = 0;
			let absScale = 0;
			let compMin = Number.POSITIVE_INFINITY;
			for (let li = 0; li < component.pcg.n; li++) {
				const gi = component.globalIndices[li]!;
				const value = current[gi]!;
				const abs = Math.abs(value);
				if (abs > infinityNorm) infinityNorm = abs;
				if (value < compMin) compMin = value;
				if (value < minValue) minValue = value;
				const area = areas[gi]!;
				finalTerms.push(area * value);
				initialMass += area * vector[gi]!;
				absScale += area * Math.abs(vector[gi]!);
			}
			const finalMass = compensatedSumWs6(finalTerms);
			const drift = Math.abs(finalMass - initialMass);
			const relative = drift / Math.max(1e-30, absScale);
			componentMassDrifts.push(relative);
			componentMinValues.push(Number.isFinite(compMin) ? compMin : 0);
			if (drift > WS6_MASS_RELATIVE_TOLERANCE * Math.max(1e-30, absScale))
				failureReason = 'mass-conservation-violation';
			if (relative > maxComponentMassDrift) maxComponentMassDrift = relative;
		}
		const massAfter = compensatedSumWs6(
			Float64Array.from(current, (value, i) => areas[i]! * value),
		);
		const massDrift = Math.abs(massAfter - massBefore);
		if (massDrift > WS6_MASS_RELATIVE_TOLERANCE * Math.max(1e-30, absMassScale))
			failureReason = failureReason ?? 'mass-conservation-violation';
		if (!Number.isFinite(minValue)) minValue = 0;
		if (!Number.isFinite(infinityNorm)) infinityNorm = 0;
		if (failureReason) {
			return freezeContract({
				ok: false as const,
				values: zeroValues,
				reason: failureReason,
				iterations,
				maxRelativeResidualInf,
				massBefore,
				massAfter,
				massDrift,
				maxComponentMassDrift,
				minValue,
				infinityNorm,
				nonnegativeInput,
				nonnegativeReSolved: false,
				componentCount: components.length,
				componentMinValues: freezeContract(componentMinValues),
				componentMassDrifts: freezeContract(componentMassDrifts),
			});
		}
		if (nonnegativeInput && minValue < 0) {
			const retry = applyCore(vector, true);
			return retry.ok
				? freezeContract({ ...retry, nonnegativeReSolved: true })
				: freezeContract({
						ok: false as const,
						values: zeroValues,
						reason: retry.reason ?? 'negative-physical-total',
						iterations,
						maxRelativeResidualInf,
						massBefore,
						massAfter,
						massDrift,
						maxComponentMassDrift,
						minValue,
						infinityNorm,
						nonnegativeInput,
						nonnegativeReSolved: false,
						componentCount: components.length,
						componentMinValues: freezeContract(componentMinValues),
						componentMassDrifts: freezeContract(componentMassDrifts),
					});
		}
		return freezeContract({
			ok: true as const,
			values: freezeContract(Array.from(current)),
			iterations,
			maxRelativeResidualInf,
			massBefore,
			massAfter,
			massDrift,
			maxComponentMassDrift,
			minValue,
			infinityNorm,
			nonnegativeInput,
			nonnegativeReSolved: false,
			componentCount: components.length,
			componentMinValues: freezeContract(componentMinValues),
			componentMassDrifts: freezeContract(componentMassDrifts),
		});
	};
	const reconstructLane = (
		lane: Ws6LaneExtensiveInput,
		options?: Ws6ApplyOptions,
	): Ws6LaneReconstructionResult => {
		const n = sorted.length;
		const zeroInitial = freezeContract(new Array<number>(n).fill(0));
		const fail = (reason: string): Ws6LaneReconstructionResult =>
			freezeContract({
				ok: false as const,
				laneId: lane.laneId,
				reason,
				committedRoots: lane.committedRoots,
				initialDensity: zeroInitial,
				values: zeroInitial,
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
		const applied = applyCore(Array.from(initialDensity), options?.nonnegative ?? nonnegativeInput);
		return freezeContract({
			ok: applied.ok,
			laneId: lane.laneId,
			...(applied.reason ? { reason: applied.reason } : {}),
			committedRoots: lane.committedRoots,
			initialDensity: freezeContract(Array.from(initialDensity)),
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
		operatorKey,
		bandwidthKey: bandwidth.bandwidthKey,
		cellIds,
		areasM2: areasPublic,
		radiiM: radiiPublic,
		minimumCumulativeRoots: bandwidth.minimumCumulativeRoots,
		faces: freezeContract(faces),
		metadata,
		apply: (vector: readonly number[], options?: Ws6ApplyOptions) =>
			applyCore(vector, options?.nonnegative),
		applyCooperative: (
			vector: readonly number[],
			clock: SliceClock,
			shouldStop?: () => boolean,
			options?: Ws6ApplyOptions,
		) => applyCooperativeCore(vector, clock, shouldStop, options?.nonnegative),
		reconstructLane,
		solveScopes,
	});
	WS6_OPERATORS.set(handle, runtime);
	return Object.freeze({ ok: true as const, operator: handle });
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
	const leafById = new Map(leaves.map((cell) => [cell.cellId, cell]));
	const cells: Ws6NeumannCell[] = [];
	for (const cell of leaves) {
		const boundsArea =
			(cell.bounds.uMax - cell.bounds.uMin) * (cell.bounds.vMax - cell.bounds.vMin);
		const nominalSideM = Math.sqrt(Math.max(0, boundsArea) * cell.chartAreaScaleM2);
		cells.push({ cellId: cell.cellId, areaM2: cell.coveredAreaM2, nominalSideM });
	}
	const subfaces: Ws6NeumannSubface[] = [];
	let skewFaceCount = 0;
	let linked = 0;
	for (const link of input.mesh.faceLinks) {
		if (++linked % 256 === 0) yield;
		const cellA = leafById.get(link.cellA);
		const cellB = leafById.get(link.cellB);
		if (!cellA || !cellB)
			return failureResult(
				'unknown-face-cell',
				`WS6 mesh face ${link.linkId} references an unknown or non-leaf cell.`,
			);
		if (cellA.barrierGroup !== cellB.barrierGroup) continue;
		for (const fragment of link.fragments) {
			const lengthM = fragment.lengthM;
			if (!(Number.isFinite(lengthM) && lengthM > 0))
				return failureResult(
					'invalid-subface-length',
					`WS6 mesh face ${link.linkId} has an invalid fragment length.`,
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
					`WS6 mesh face ${link.linkId} has a zero or invalid centroid-to-face distance.`,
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
	if (skewFaceCount > 0) {
		const skewMetadata: Ws6OperatorMetadata = freezeContract({
			...result.operator.metadata,
			skewFaceCount,
		});
		// Bind the flagged skew count into a derived handle without mutating the frozen base.
		const derived: Ws6NeumannOperator = Object.freeze({
			...result.operator,
			metadata: skewMetadata,
		});
		const runtime = WS6_OPERATORS.get(result.operator)!;
		WS6_OPERATORS.set(derived, runtime);
		return Object.freeze({ ok: true as const, operator: derived });
	}
	return result;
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
