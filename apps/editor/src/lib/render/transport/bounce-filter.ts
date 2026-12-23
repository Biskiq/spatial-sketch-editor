/**
 * G4 Stage 6b WS8 · light that reaches the eye after a broad bounce, shared between pixels.
 *
 * A pixel reads the stored light of the surface it sees exactly, but the light that surface
 * receives from the rest of the scene is sampled one random direction at a time, and a few
 * directions meet something very bright. That light changes slowly along a surface: over a
 * distance far shorter than the way to the surfaces it comes from (Ward, Rubinstein and Clear
 * 1988). So it is averaged over neighbours on the same surface, within a set share of that way.
 *
 * Only this part is averaged. It is divided by the pixel's own mean bounce weight first and
 * multiplied by it after, so texture keeps its detail. The weights never look at the light, so the
 * average of an even light is exact and no bright sample is dropped or clamped.
 */
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';

/**
 * Spread of the average, as a share of the harmonic mean way to the surfaces around. Twice this
 * blurs the gallery measurably (squared error 0.005 ± 0.002 of the light); this does not.
 */
const REACH_SHARE = 0.2;
/** Smallest spread, in metres, for corners where that way goes to nothing. */
const MIN_SPREAD = 0.05;
/** Passes of the 5 × 5 kernel; pass k reads pixels 2^k apart. */
const LEVELS = 5;
const TAPS = [1 / 16, 1 / 4, 3 / 8, 1 / 4, 1 / 16] as const;
const NORMAL_POWER = 32;
/** A surface may leave the plane of its neighbour by this share of the spread. */
const PLANE_SHARE = 0.25;
/** Pixels between two pauses. */
const STEP = 2048;

/** A reflection sharper than this is seen as it is. */
export const BOUNCE_MIN_BREADTH = 0.1;

/** The first broad bounce of one path from the eye: matte, or a dull reflection. */
export type EyeBounce = {
	/** Surface the light bounces on. */
	readonly surface: string;
	readonly position: Vec3;
	readonly normal: Vec3;
	/** Throughput just after the bounce. */
	readonly weight: Rgb;
	/** Contributions of a higher order arrive through the bounce. */
	readonly eyeOrder: number;
	/** Width of the lobe the direction was drawn from; 1 for a matte bounce. */
	readonly breadth: number;
	/** 1 / (breadth × way to the next surface); 0 when the path leaves the scene. */
	inverseReach: number;
};

export type BouncedLight = { readonly retainedQ: Rgb; readonly explicitU: Rgb };

/** Sums per layer: weight, light in Q, light in U, position, normal, inverse reach, samples. */
const STRIDE = 17;
const [WEIGHT, LIGHT, POSITION, NORMAL, REACH, COUNT] = [0, 3, 9, 12, 15, 16];
/** Values the kernel averages: weight and both lights. */
const FILTERED = 9;

export type BounceFilter = {
	add(pixel: number, bounce: EyeBounce, light: BouncedLight): void;
	/**
	 * What to add to each pixel's sums so that they hold the averaged light instead: six values
	 * per pixel, Q then U.
	 */
	correctionSteps(): Generator<undefined, Float64Array, undefined>;
	readonly bytes: number;
};

/** A pixel can see several surfaces; each is a layer of its own, averaged with its own kind. */
export function createBounceFilter(width: number, height: number): BounceFilter {
	const pixels = width * height;
	const first = new Int32Array(pixels).fill(-1);
	const surfaces = new Map<string, number>();
	let capacity = pixels + (pixels >> 2);
	let count = 0;
	let sums = new Float32Array(capacity * STRIDE);
	let next = new Int32Array(capacity);
	let owner = new Int32Array(capacity);
	const layerOf = (pixel: number, surface: number): number => {
		let last = -1;
		for (let layer = first[pixel]!; layer >= 0; layer = next[layer]!) {
			if (owner[layer] === surface) return layer;
			last = layer;
		}
		if (count === capacity) {
			capacity += capacity >> 1;
			const grown = [
				new Float32Array(capacity * STRIDE),
				new Int32Array(capacity),
				new Int32Array(capacity),
			] as const;
			grown[0].set(sums);
			grown[1].set(next);
			grown[2].set(owner);
			[sums, next, owner] = grown;
		}
		const layer = count++;
		next[layer] = -1;
		owner[layer] = surface;
		if (last < 0) first[pixel] = layer;
		else next[last] = layer;
		return layer;
	};
	return {
		get bytes() {
			return first.byteLength + sums.byteLength + next.byteLength + owner.byteLength;
		},
		add(pixel, bounce, light) {
			let surface = surfaces.get(bounce.surface);
			if (surface === undefined) {
				surface = surfaces.size;
				surfaces.set(bounce.surface, surface);
			}
			const at = layerOf(pixel, surface) * STRIDE;
			for (let c = 0; c < 3; c++) {
				sums[at + WEIGHT + c]! += bounce.weight[c]!;
				sums[at + LIGHT + c]! += light.retainedQ[c]!;
				sums[at + LIGHT + 3 + c]! += light.explicitU[c]!;
				sums[at + POSITION + c]! += bounce.position[c]!;
				sums[at + NORMAL + c]! += bounce.normal[c]!;
			}
			sums[at + REACH]! += bounce.inverseReach;
			sums[at + COUNT]! += 1;
		},
		*correctionSteps() {
			const correction = new Float64Array(pixels * 6);
			// Unit geometry per layer: position, normal, spread.
			const geometry = new Float32Array(count * 7);
			for (let layer = 0; layer < count; layer++) {
				const [from, to] = [layer * STRIDE, layer * 7];
				const n = sums[from + COUNT]!;
				const [x, y, z] = [
					sums[from + NORMAL]!,
					sums[from + NORMAL + 1]!,
					sums[from + NORMAL + 2]!,
				];
				const length = Math.hypot(x, y, z) || 1;
				for (let c = 0; c < 3; c++) geometry[to + c] = sums[from + POSITION + c]! / n;
				geometry[to + 3] = x / length;
				geometry[to + 4] = y / length;
				geometry[to + 5] = z / length;
				geometry[to + 6] = Math.max(
					MIN_SPREAD,
					(REACH_SHARE * n) / Math.max(1e-9, sums[from + REACH]!),
				);
			}
			let from = new Float32Array(count * FILTERED);
			let to = new Float32Array(count * FILTERED);
			for (let layer = 0; layer < count; layer++)
				for (let c = 0; c < FILTERED; c++) from[layer * FILTERED + c] = sums[layer * STRIDE + c]!;
			for (let level = 0; level < LEVELS; level++) {
				const gap = 1 << level;
				for (let pixel = 0; pixel < pixels; pixel++) {
					if (pixel % STEP === 0) yield undefined;
					const [px, py] = [pixel % width, Math.floor(pixel / width)];
					for (let layer = first[pixel]!; layer >= 0; layer = next[layer]!) {
						const g = layer * 7;
						const spread = geometry[g + 6]!;
						const out = layer * FILTERED;
						let total = 0;
						for (let c = 0; c < FILTERED; c++) to[out + c] = 0;
						for (let j = -2; j <= 2; j++) {
							const y = py + j * gap;
							if (y < 0 || y >= height) continue;
							for (let i = -2; i <= 2; i++) {
								const x = px + i * gap;
								if (x < 0 || x >= width) continue;
								for (let other = first[y * width + x]!; other >= 0; other = next[other]!) {
									if (owner[other] !== owner[layer]) continue;
									const h = other * 7;
									const facing =
										geometry[g + 3]! * geometry[h + 3]! +
										geometry[g + 4]! * geometry[h + 4]! +
										geometry[g + 5]! * geometry[h + 5]!;
									if (!(facing > 0)) continue;
									const [dx, dy, dz] = [
										geometry[h]! - geometry[g]!,
										geometry[h + 1]! - geometry[g + 1]!,
										geometry[h + 2]! - geometry[g + 2]!,
									];
									const off =
										(dx * geometry[g + 3]! + dy * geometry[g + 4]! + dz * geometry[g + 5]!) /
										(PLANE_SHARE * spread);
									const exponent =
										(dx * dx + dy * dy + dz * dz) / (2 * spread * spread) + off * off;
									if (exponent > 12) continue;
									const k =
										TAPS[i + 2]! * TAPS[j + 2]! * Math.exp(-exponent) * facing ** NORMAL_POWER;
									total += k;
									for (let c = 0; c < FILTERED; c++)
										to[out + c]! += k * from[other * FILTERED + c]!;
								}
							}
						}
						for (let c = 0; c < FILTERED; c++) to[out + c]! /= total;
					}
				}
				[from, to] = [to, from];
			}
			for (let pixel = 0; pixel < pixels; pixel++)
				for (let layer = first[pixel]!; layer >= 0; layer = next[layer]!) {
					const [raw, mean] = [layer * STRIDE, layer * FILTERED];
					for (let c = 0; c < 6; c++) {
						const weight = from[mean + (c % 3)]!;
						// Light arrives only through the weight, so without one there is none.
						const averaged =
							weight > 0 ? (sums[raw + (c % 3)]! / weight) * from[mean + LIGHT + c]! : 0;
						correction[pixel * 6 + c]! += averaged - sums[raw + LIGHT + c]!;
					}
				}
			return correction;
		},
	};
}
