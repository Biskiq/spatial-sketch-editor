/**
 * G4 · what the pilots of a light showed of each caster and aim, read from the sums of the GPU, and
 * the same from the rows themselves where a sum is too near a threshold to tell.
 */
import type { CasterPilots, PilotTally } from '../g4/solve-help';
import {
	PILOT_BITS,
	PILOT_CASTER_WORDS,
	PILOT_NOISE_WORDS,
	PILOT_ROW_WORDS,
} from './wgsl/pilot-sums';

/** The power of two above a positive value, as an exponent, like `above` in the kernels. */
export const above = (value: number): number => {
	bits.setFloat32(0, value);
	return (bits.getUint32(0) >>> 23) - 126;
};
const bits = new DataView(new ArrayBuffer(4));

export const pilotTallyWords = (casters: number, replicates: number, aims: number) =>
	casters * replicates * PILOT_CASTER_WORDS + aims * PILOT_NOISE_WORDS;

/** The sums that `tally` left of one light. */
export function readPilotTally(input: {
	readonly words: Uint32Array;
	readonly light: number;
	readonly paths: readonly string[];
	readonly replicates: number;
	readonly aims: number;
}): { readonly noise: readonly number[]; readonly casters: PilotTally['casters'] } {
	const { words, light, paths, replicates, aims } = input;
	const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
	const wide = (i: number) => words[i + 1]! * 2 ** 32 + words[i]!;
	const from = light * pilotTallyWords(paths.length, replicates, aims);
	const byAim = from + paths.length * replicates * PILOT_CASTER_WORDS;
	return {
		noise: Array.from({ length: aims }, (_, aim) => {
			const i = byAim + PILOT_NOISE_WORDS * aim;
			return wide(i) * 2 ** (above(floats[i + 2]!) - PILOT_BITS);
		}),
		casters: new Map(
			paths.flatMap((path, caster) => {
				const own = Array.from({ length: replicates }, (_, replicate): CasterPilots => {
					const i = from + (caster * replicates + replicate) * PILOT_CASTER_WORDS;
					const unit = above(floats[i + 5]!);
					return {
						positiveRoots: words[i]!,
						absoluteTotal: wide(i + 1) * 2 ** (unit - PILOT_BITS),
						absoluteSquares: wide(i + 3) * 2 ** (2 * unit - PILOT_BITS),
						maxAbsolute: floats[i + 5]!,
					};
				});
				return own.some(({ positiveRoots }) => positiveRoots > 0) ? [[path, own] as const] : [];
			}),
		),
	};
}

/** The same of one caster in double precision, whatever the order of the rows. */
export function exactCasterPilots(input: {
	readonly rows: Uint32Array;
	readonly light: number;
	readonly caster: number;
	readonly replicates: number;
}): CasterPilots[] {
	const { rows, light, caster, replicates } = input;
	const floats = new Float32Array(rows.buffer, rows.byteOffset, rows.length);
	const roots = Array.from({ length: replicates }, () => [] as number[]);
	for (let at = 0; at < rows.length; at += PILOT_ROW_WORDS) {
		const named = rows[at + 2]!;
		if (rows[at + 3] !== light || named >>> 16 !== caster || (named & 0xff) !== 0) continue;
		let total = 0;
		for (let k = 0; k < ((named >>> 8) & 0xff); k++) total += floats[at + k * PILOT_ROW_WORDS + 6]!;
		roots[rows[at + 1]!]!.push(total);
	}
	return roots.map((own) => {
		// Doubles do not add up alike in every order.
		own.sort((a, b) => a - b);
		return {
			positiveRoots: own.length,
			absoluteTotal: own.reduce((sum, value) => sum + value, 0),
			absoluteSquares: own.reduce((sum, value) => sum + value * value, 0),
			maxAbsolute: own.at(-1) ?? 0,
		};
	});
}
