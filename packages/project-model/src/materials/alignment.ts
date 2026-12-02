/**
 * Assignment-local Align: the one metric affine and its composition.
 *
 * A Layout surface's Finish is shared by identity, but one qualified surface may
 * sample it at its own phase. Align authors that phase as a bounded affine of the
 * surface's **canonical unwrapped metre chart**:
 *
 *     q = scale · R(−angle) · p + offsetMeters
 *
 * `p` is the chart coordinate in metres (`uvMeters` is `[1, 1]` for every
 * certified Layout surface). The existing binder then samples the role map at
 * `q` before its own metric repeat, pivot, rotation, offset and wrapping, so one
 * phase transports across roles with different tile lengths.
 *
 * The sampling graph (`finish-sampling.ts`) evaluates
 *
 *     t = diag(repeat) · R(−θ) · (p − ½) + ½ + offset
 *
 * A uniform scale and a rotation compose into that same form exactly:
 *
 *     repeat'  = scale · repeat
 *     rotation'= θ + angle
 *     offset'  = offset + diag(repeat)·R(−θ)·(offsetMeters − ½)
 *                       − diag(repeat')·R(−θ')·½ + ½
 *
 * This module owns that arithmetic, its inverse and the placement solve used by
 * the Align overlay. It is pure, Three-free and editor-free.
 */

export type MetricAlignment = {
	/** Inverse displayed tile size: 2 draws each pattern tile at half its authored size. */
	readonly scale: number;
	/** Radians in [0, 2π). */
	readonly angle: number;
	/** Metres along the chart's u and v axes. */
	readonly offsetMeters: readonly [number, number];
};

export const METRIC_ALIGNMENT_SCALE_MIN = 0.1;
export const METRIC_ALIGNMENT_SCALE_MAX = 10;
/** Ten times the current Layout dimension limit. */
export const METRIC_ALIGNMENT_OFFSET_LIMIT_METERS = 10_000;

const TWO_PI = Math.PI * 2;
const HALF: readonly [number, number] = [0.5, 0.5];

/** Radians wrapped into [0, 2π), with −0 and 2π normalized to 0. */
export function wrapAlignmentAngle(radians: number): number {
	// Keep an already-canonical value bit-exact: re-modulating 0.4 would return
	// 0.40000000000000036 and make the stored form fail its own canonical read.
	const wrapped =
		radians >= 0 && radians < TWO_PI ? radians : ((radians % TWO_PI) + TWO_PI) % TWO_PI;
	return Math.abs(wrapped - TWO_PI) < 1e-12 || Object.is(wrapped, -0) ? 0 : wrapped;
}

/** A metre value with −0 normalized to 0. */
export function normalizeAlignmentMeter(value: number): number {
	return Object.is(value, -0) ? 0 : value;
}

/** `scale · R(−angle) · p`, without the translation. */
export function alignVector(
	alignment: Pick<MetricAlignment, 'scale' | 'angle'>,
	point: readonly [number, number],
): [number, number] {
	const cos = Math.cos(alignment.angle);
	const sin = Math.sin(alignment.angle);
	return [
		alignment.scale * (point[0] * cos + point[1] * sin),
		alignment.scale * (-point[0] * sin + point[1] * cos),
	];
}

/** The chart point `q = A p + offsetMeters`. */
export function alignPoint(
	alignment: MetricAlignment,
	point: readonly [number, number],
): [number, number] {
	const rotated = alignVector(alignment, point);
	return [rotated[0] + alignment.offsetMeters[0], rotated[1] + alignment.offsetMeters[1]];
}

/** Invert `q = A p + offsetMeters`; null when the affine is not invertible. */
export function unalignPoint(
	alignment: MetricAlignment,
	point: readonly [number, number],
): [number, number] | null {
	if (!(alignment.scale > 0) || !Number.isFinite(alignment.scale)) return null;
	const cos = Math.cos(alignment.angle);
	const sin = Math.sin(alignment.angle);
	const qx = point[0] - alignment.offsetMeters[0];
	const qy = point[1] - alignment.offsetMeters[1];
	return [(qx * cos - qy * sin) / alignment.scale, (qx * sin + qy * cos) / alignment.scale];
}

/** Whether an alignment is exactly identity and must therefore be omitted. */
export function isIdentityMetricAlignment(alignment: MetricAlignment): boolean {
	return (
		alignment.scale === 1 &&
		alignment.angle === 0 &&
		alignment.offsetMeters[0] === 0 &&
		alignment.offsetMeters[1] === 0
	);
}

export function sameMetricAlignment(
	left: MetricAlignment | undefined,
	right: MetricAlignment | undefined,
): boolean {
	if (left === undefined || right === undefined) return left === right;
	return (
		left.scale === right.scale &&
		left.angle === right.angle &&
		left.offsetMeters[0] === right.offsetMeters[0] &&
		left.offsetMeters[1] === right.offsetMeters[1]
	);
}

/** One basis vector of `Λ = L⁻¹ℤ²`, the translations that render as identity. */
export type AlignmentPeriod = { readonly u: [number, number]; readonly v: [number, number] };

/**
 * The period lattice of the base sampling's rendered phase. Two lifted
 * translations `m`, `m'` describe the same pattern exactly when
 * `m' − m ∈ Λ`.
 */
export function alignmentPeriod(base: {
	readonly repeat: readonly [number, number];
	readonly rotation: number;
}): AlignmentPeriod {
	const cos = Math.cos(base.rotation);
	const sin = Math.sin(base.rotation);
	return {
		u: [cos / base.repeat[0], sin / base.repeat[0]],
		v: [-sin / base.repeat[1], cos / base.repeat[1]],
	};
}

function nearInteger(value: number, epsilon: number): boolean {
	return Math.abs(value - Math.round(value)) <= epsilon;
}

/**
 * Whether two lifted alignments render the same pattern on the same base.
 * The difference is solved in `Λ`'s own coordinates `L(m' − m)`, so an exact
 * comparison does not divide by a possibly tiny repeat.
 */
export function sameAlignmentSampling(
	a: MetricAlignment,
	b: MetricAlignment,
	base: {
		readonly repeat: readonly [number, number];
		readonly rotation: number;
	},
	epsilon = 1e-9,
): boolean {
	if (a.scale !== b.scale) return false;
	if (Math.abs(wrapAlignmentAngle(a.angle - b.angle)) > epsilon) return false;
	const dx = b.offsetMeters[0] - a.offsetMeters[0];
	const dy = b.offsetMeters[1] - a.offsetMeters[1];
	const cos = Math.cos(base.rotation);
	const sin = Math.sin(base.rotation);
	return (
		nearInteger((dx * cos + dy * sin) * base.repeat[0], epsilon) &&
		nearInteger((-dx * sin + dy * cos) * base.repeat[1], epsilon)
	);
}

/**
 * The sampling parameters the renderer would use for this alignment over one
 * base sampling (the Finish's own metric mapping).
 *
 * The returned `offset` is the **wrapped phase only**. The authored
 * `MetricAlignment.offsetMeters` is the authoritative lift: two alignments
 * render identically exactly when their translations differ by a lattice
 * vector `L⁻¹ℤ²` (see `sameAlignmentSampling`). Never compose from a wrapped
 * offset; compose from the lift and wrap the result only for display.
 */
export function composeMetricAlignment(
	base: {
		readonly repeat: readonly [number, number];
		readonly rotation: number;
		readonly offset: readonly [number, number];
	},
	alignment: MetricAlignment,
): { repeat: [number, number]; rotation: number; offset: [number, number] } {
	const scale = alignment.scale;
	const rotation = wrapAlignmentAngle(base.rotation + alignment.angle);
	const cos = Math.cos(base.rotation);
	const sin = Math.sin(base.rotation);
	const dx = alignment.offsetMeters[0] - HALF[0];
	const dy = alignment.offsetMeters[1] - HALF[1];
	// The authored offset translates the map's input: t(o) at the base sampling.
	const c: [number, number] = [
		(dx * cos + dy * sin) * base.repeat[0] + 0.5 + base.offset[0],
		(-dx * sin + dy * cos) * base.repeat[1] + 0.5 + base.offset[1],
	];
	// Canonical form: repeat'·R(−θ')·(p − ½) + ½ + offset'.
	// offset' = t(o) + repeat'·R(−θ')·½ − ½, wrapped into one tile.
	const cosR = Math.cos(rotation);
	const sinR = Math.sin(rotation);
	const hx = (HALF[0] * cosR + HALF[1] * sinR) * base.repeat[0] * scale;
	const hy = (-HALF[0] * sinR + HALF[1] * cosR) * base.repeat[1] * scale;
	return {
		repeat: [base.repeat[0] * scale, base.repeat[1] * scale],
		rotation,
		offset: [wrapUnit(c[0] + hx - HALF[0]), wrapUnit(c[1] + hy - HALF[1])],
	};
}

/**
 * Solve the alignment offset that puts lattice point `lattice` at chart point
 * `uv`, for a given scale and angle. Used by the Align overlay's handle drag,
 * turn and size gestures. Returns unwrapped metres clamped by nothing; the
 * planner refuses out-of-range values.
 */
export function alignmentPlacing(
	scale: number,
	angle: number,
	lattice: readonly [number, number],
	uv: readonly [number, number],
	base: {
		readonly repeat: readonly [number, number];
		readonly rotation: number;
		readonly offset: readonly [number, number];
	},
): [number, number] {
	// t(uv) = S·R(−θ)·(A·uv + o − ½) + ½ + off = lattice, A = scale·R(−angle).
	const cos = Math.cos(base.rotation);
	const sin = Math.sin(base.rotation);
	const tx = (lattice[0] - 0.5 - base.offset[0]) / base.repeat[0];
	const ty = (lattice[1] - 0.5 - base.offset[1]) / base.repeat[1];
	// diag(repeat)^{-1}·R(θ) = R(θ)·diag(1/repeat)
	const ux = cos * tx - sin * ty;
	const uy = sin * tx + cos * ty;
	const rotated = alignVector({ scale, angle }, uv);
	return [ux + 0.5 - rotated[0], uy + 0.5 - rotated[1]];
}

/** Wrap a tile-fraction offset into [0, 1); −0 becomes 0. */
export function wrapUnit(value: number): number {
	const wrapped = ((value % 1) + 1) % 1;
	const rounded = Math.abs(wrapped - 1) < 1e-9 ? 0 : wrapped;
	return Object.is(rounded, -0) ? 0 : rounded;
}

/** `A·d` in chart metres: how a source→target chart shift moves the phase. */
export function alignmentShiftVector(
	alignment: Pick<MetricAlignment, 'scale' | 'angle'>,
	shift: readonly [number, number],
): [number, number] {
	return alignVector(alignment, shift);
}

/**
 * Carry a local alignment through a source→target chart shift
 * (`p_old = p_new + d`): the same scale and angle, `offsetNew = offsetOld + A·d`.
 * Null when the resulting offset leaves the authored bound.
 */
export function shiftMetricAlignment(
	alignment: MetricAlignment,
	shift: readonly [number, number],
): MetricAlignment | null {
	const moved = alignmentShiftVector(alignment, shift);
	const offsetMeters: [number, number] = [
		normalizeAlignmentMeter(alignment.offsetMeters[0] + moved[0]),
		normalizeAlignmentMeter(alignment.offsetMeters[1] + moved[1]),
	];
	if (
		!Number.isFinite(offsetMeters[0]) ||
		!Number.isFinite(offsetMeters[1]) ||
		Math.abs(offsetMeters[0]) > METRIC_ALIGNMENT_OFFSET_LIMIT_METERS ||
		Math.abs(offsetMeters[1]) > METRIC_ALIGNMENT_OFFSET_LIMIT_METERS
	) {
		return null;
	}
	return { scale: alignment.scale, angle: alignment.angle, offsetMeters };
}
