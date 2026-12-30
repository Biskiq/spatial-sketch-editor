/** The way an object went since its World was solved: moved, turned and scaled. */
import type { Vec3 } from '../atmosphere/types';

export type Way = {
	/** What takes a place on the object to where it is now, and back: three rows of four. */
	readonly to: readonly number[];
	readonly back: readonly number[];
	/** How it was turned, apart from its size: three rows of three. */
	readonly turn: readonly number[];
	/** How many times as large it is, or `null` when its sides grew by different shares. */
	readonly size: number | null;
};

/** Less than this, in shares or metres, is rounding. */
const NEAR = 1e-7;
const AXES: readonly number[] = [0, 1, 2];

const determinant = (m: readonly number[]): number =>
	m[0]! * (m[4]! * m[8]! - m[5]! * m[7]!) -
	m[1]! * (m[3]! * m[8]! - m[5]! * m[6]!) +
	m[2]! * (m[3]! * m[7]! - m[4]! * m[6]!);

/** The transpose of the inverse, which is what normals go by. */
function cofactors(m: readonly number[]): number[] {
	const by = determinant(m);
	return AXES.flatMap((r) =>
		AXES.map((c) => {
			const [a, b, d, e] = [(r + 1) % 3, (r + 2) % 3, (c + 1) % 3, (c + 2) % 3];
			return (m[3 * a + d]! * m[3 * b + e]! - m[3 * a + e]! * m[3 * b + d]!) / by;
		}),
	);
}
const linear = (rows: readonly number[]) => AXES.flatMap((r) => rows.slice(4 * r, 4 * r + 3));
const withPlace = (m: readonly number[], at: readonly number[]) =>
	AXES.flatMap((r) => [...m.slice(3 * r, 3 * r + 3), at[r]!]);

/** First one way and then the other, each in three rows of four. */
export const after = (then: readonly number[], first: readonly number[]): number[] =>
	AXES.flatMap((r) =>
		[0, 1, 2, 3].map(
			(c) =>
				AXES.reduce((sum, k) => sum + then[4 * r + k]! * first[4 * k + c]!, 0) +
				(c === 3 ? then[4 * r + 3]! : 0),
		),
	);
export const placeBy = (rows: readonly number[], p: ArrayLike<number>): Vec3 =>
	AXES.map(
		(r) =>
			rows[4 * r]! * p[0]! + rows[4 * r + 1]! * p[1]! + rows[4 * r + 2]! * p[2]! + rows[4 * r + 3]!,
	) as unknown as Vec3;
export const turnBy = (m: readonly number[], v: ArrayLike<number>): Vec3 =>
	AXES.map(
		(r) => m[3 * r]! * v[0]! + m[3 * r + 1]! * v[1]! + m[3 * r + 2]! * v[2]!,
	) as unknown as Vec3;

/** The box around a box that went this way, both as least and greatest corner. */
export function boxBy({ to }: Way, box: ArrayLike<number>): number[] {
	const middle = placeBy(
		to,
		AXES.map((k) => (box[k]! + box[k + 3]!) / 2),
	);
	const half = halfBy(
		to,
		AXES.map((k) => (box[k + 3]! - box[k]!) / 2),
	);
	return [...middle.map((v, k) => v - half[k]!), ...middle.map((v, k) => v + half[k]!)];
}
/** Half the sides of the box around a box of these half sides. */
export const halfBy = (to: readonly number[], half: ArrayLike<number>): Vec3 =>
	AXES.map((r) =>
		AXES.reduce((sum, k) => sum + Math.abs(to[4 * r + k]!) * half[k]!, 0),
	) as unknown as Vec3;

/** Which way a side faces now that faced `normal`, and how many times as large it is. */
export function sideBy({ to }: Way, normal: ArrayLike<number>): { normal: Vec3; area: number } {
	const m = linear(to);
	const v = turnBy(cofactors(m), normal);
	const length = Math.hypot(...v);
	return { normal: v.map((x) => x / length) as unknown as Vec3, area: length * determinant(m) };
}

export function wayBy(by: Vec3): Way {
	const one = [1, 0, 0, 0, 1, 0, 0, 0, 1];
	return {
		to: withPlace(one, by),
		back: withPlace(
			one,
			by.map((v) => -v),
		),
		turn: one,
		size: 1,
	};
}

/**
 * The way between two places of an object, given as Three keeps a matrix; `null` when it did not
 * move, and why there is none when it was flattened or mirrored.
 */
export function wayBetween(
	then: ArrayLike<number>,
	now: ArrayLike<number>,
): Way | 'flat' | 'mirrored' | null {
	let same = true;
	for (let k = 0; k < 16; k++) same &&= Math.abs(now[k]! - then[k]!) <= NEAR;
	if (same) return null;
	const linearOf = (m: ArrayLike<number>) => AXES.flatMap((r) => AXES.map((c) => m[4 * c + r]!));
	const [a, b] = [linearOf(then), linearOf(now)];
	if (a.every((v, k) => Math.abs(v - b[k]!) <= NEAR))
		return wayBy(AXES.map((k) => now[12 + k]! - then[12 + k]!) as unknown as Vec3);
	if (!(Math.abs(determinant(a)) > 1e-15 && Math.abs(determinant(b)) > 1e-15)) return 'flat';
	const inverse = transpose(cofactors(a));
	const m = AXES.flatMap((r) =>
		AXES.map((c) => AXES.reduce((sum, k) => sum + b[3 * r + k]! * inverse[3 * k + c]!, 0)),
	);
	const grown = determinant(m);
	if (grown < 0) return 'mirrored';
	const from = turnBy(m, [then[12]!, then[13]!, then[14]!]);
	const at = AXES.map((k) => now[12 + k]! - from[k]!);
	const back = transpose(cofactors(m));
	// The turn is what is left when the middle of a matrix and its inverse transpose is taken often.
	let turn = m.map((v) => v / Math.cbrt(grown));
	for (let k = 0; k < 12; k++) {
		const other = cofactors(turn);
		turn = turn.map((v, i) => (v + other[i]!) / 2);
	}
	const size = Math.cbrt(grown);
	const even = m.every((v, k) => Math.abs(v - size * turn[k]!) <= 1e-5 * size);
	return {
		to: withPlace(m, at),
		back: withPlace(
			back,
			turnBy(back, at).map((v) => -v),
		),
		turn,
		size: even ? size : null,
	};
}
const transpose = (m: readonly number[]) => AXES.flatMap((r) => AXES.map((c) => m[3 * c + r]!));
