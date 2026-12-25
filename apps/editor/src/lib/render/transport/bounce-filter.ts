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
const REACH_SHARE = 0.1;
/** Smallest spread, in metres, for corners where that way goes to nothing. */
const MIN_SPREAD = 0.05;
/** And in pixels: a corner seen from afar still needs neighbours to share with. */
const MIN_SPREAD_PIXELS = 2;
/** Passes of the 5 × 5 kernel; pass k reads pixels 2^k apart. */
const LEVELS = 5;
const TAPS = [1 / 16, 1 / 4, 3 / 8, 1 / 4, 1 / 16] as const;
/** A surface may leave the plane of its neighbour by this share of the spread. */
const PLANE_SHARE = 0.25;
/** A bounce fainter than this carries no light worth sharing, and its ratio has no digits left. */
const LEAST_WEIGHT = 1e-30;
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

/** Sums per layer: position, normal, inverse reach, samples, weight, then the lights. */
const [POSITION, NORMAL, REACH, COUNT, WEIGHT, LIGHT] = [0, 3, 6, 7, 8, 11];

/** Bounces summed for a few pixels, to be added to a filter. */
export type BounceLayers = {
	/** One entry per layer: the pixel, by its place in the list the sums were made for. */
	readonly pixels: Int32Array;
	/** And its surface, by its place in `names`. */
	readonly surfaces: Int32Array;
	readonly names: readonly string[];
	readonly sums: Float32Array;
};

export type BounceSums = {
	/**
	 * `light`: what the path brought through its bounce, one colour per light. Pixels of different
	 * groups never share.
	 */
	add(pixel: number, bounce: EyeBounce, light: readonly number[], group?: number): void;
	/** All sums so far. */
	layers(): BounceLayers;
	/** Add sums made elsewhere; `pixels` lists the pixels they were made for. */
	merge(part: BounceLayers, pixels: ArrayLike<number>): void;
	readonly bytes: number;
};

export type BounceFilter = BounceSums & {
	/**
	 * What to add to each pixel's sums so that they hold the averaged light instead: one colour
	 * per light and pixel.
	 */
	correctionSteps(): Generator<undefined, Float64Array, undefined>;
	/** The sums it averages, as they are now. */
	chains(): BounceChains;
	readonly width: number;
	readonly height: number;
	readonly lights: number;
};

/** What the average is made with, for the GPU that makes the same one. */
export const BOUNCE_KERNEL = {
	reachShare: REACH_SHARE,
	minSpread: MIN_SPREAD,
	minSpreadPixels: MIN_SPREAD_PIXELS,
	levels: LEVELS,
	taps: TAPS,
	planeShare: PLANE_SHARE,
	leastWeight: LEAST_WEIGHT,
	light: LIGHT,
} as const;

/** The layers of all pixels: a chain for each, and their sums. */
export type BounceChains = {
	readonly first: Int32Array;
	readonly next: Int32Array;
	readonly owner: Int32Array;
	readonly sums: Float32Array;
	readonly count: number;
};

/** A pixel can see several surfaces; each is a layer of its own, averaged with its own kind. */
function createStore(pixels: number, lights: number) {
	const channels = 3 * lights;
	const STRIDE = LIGHT + channels;
	const first = new Int32Array(pixels).fill(-1);
	const surfaces = new Map<string, number>();
	// At least two, or growing by half never grows it.
	let capacity = Math.max(2, pixels + (pixels >> 2));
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
	const surfaceOf = (key: string): number => {
		let surface = surfaces.get(key);
		if (surface === undefined) surfaces.set(key, (surface = surfaces.size));
		return surface;
	};
	const store: BounceSums = {
		get bytes() {
			return first.byteLength + sums.byteLength + next.byteLength + owner.byteLength;
		},
		layers() {
			const at = new Int32Array(count);
			// In the order of each pixel's own list, which `merge` keeps.
			for (let pixel = 0; pixel < pixels; pixel++)
				for (let layer = first[pixel]!; layer >= 0; layer = next[layer]!) at[layer] = pixel;
			return {
				pixels: at,
				surfaces: owner.slice(0, count),
				names: [...surfaces.keys()],
				sums: sums.slice(0, count * STRIDE),
			};
		},
		merge(part, list) {
			const known = part.names.map(surfaceOf);
			part.pixels.forEach((place, layer) => {
				const at = layerOf(list[place]!, known[part.surfaces[layer]!]!) * STRIDE;
				for (let c = 0; c < STRIDE; c++) sums[at + c]! += part.sums[layer * STRIDE + c]!;
			});
		},
		add(pixel, bounce, light, group = 0) {
			const surface = surfaceOf(group ? `${group}#${bounce.surface}` : bounce.surface);
			const at = layerOf(pixel, surface) * STRIDE;
			for (let c = 0; c < 3; c++) {
				sums[at + WEIGHT + c]! += bounce.weight[c]!;
				sums[at + POSITION + c]! += bounce.position[c]!;
				sums[at + NORMAL + c]! += bounce.normal[c]!;
			}
			for (let c = 0; c < channels; c++) sums[at + LIGHT + c]! += light[c]!;
			sums[at + REACH]! += bounce.inverseReach;
			sums[at + COUNT]! += 1;
		},
	};
	return { store, view: () => ({ first, next, owner, sums, count }) };
}

/** Sums alone, for pixels traced apart from the filter. */
export const createBounceSums = (pixels: number, lights: number): BounceSums =>
	createStore(pixels, lights).store;

export function createBounceFilter(width: number, height: number, lights: number): BounceFilter {
	const channels = 3 * lights;
	const STRIDE = LIGHT + channels;
	/** Values the kernel averages: the weight and the lights. */
	const FILTERED = 3 + channels;
	const pixels = width * height;
	const { store, view } = createStore(pixels, lights);
	return Object.assign(store, {
		width,
		height,
		lights,
		chains: view,
		*correctionSteps(): Generator<undefined, Float64Array, undefined> {
			const { first, next, owner, sums, count } = view();
			const correction = new Float64Array(pixels * channels);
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
			}
			// A single near hit moves one pixel's mean way a lot, so neighbours share theirs.
			for (let pixel = 0; pixel < pixels; pixel++) {
				if (pixel % STEP === 0) yield undefined;
				const [px, py] = [pixel % width, Math.floor(pixel / width)];
				for (let layer = first[pixel]!; layer >= 0; layer = next[layer]!) {
					let reach = 0;
					let n = 0;
					let apart = 0;
					let beside = 0;
					for (let y = Math.max(0, py - 2); y <= Math.min(height - 1, py + 2); y++)
						for (let x = Math.max(0, px - 2); x <= Math.min(width - 1, px + 2); x++)
							for (let other = first[y * width + x]!; other >= 0; other = next[other]!) {
								if (owner[other] !== owner[layer]) continue;
								reach += sums[other * STRIDE + REACH]!;
								n += sums[other * STRIDE + COUNT]!;
								if (Math.abs(x - px) + Math.abs(y - py) !== 1) continue;
								const [g, h] = [layer * 7, other * 7];
								apart += Math.hypot(
									geometry[h]! - geometry[g]!,
									geometry[h + 1]! - geometry[g + 1]!,
									geometry[h + 2]! - geometry[g + 2]!,
								);
								beside++;
							}
					geometry[layer * 7 + 6] = Math.max(
						MIN_SPREAD,
						beside ? (MIN_SPREAD_PIXELS * apart) / beside : 0,
						(REACH_SHARE * n) / Math.max(1e-9, reach),
					);
				}
			}
			let from = new Float32Array(count * FILTERED);
			let to = new Float32Array(count * FILTERED);
			for (let layer = 0; layer < count; layer++)
				for (let c = 0; c < FILTERED; c++)
					from[layer * FILTERED + c] = sums[layer * STRIDE + WEIGHT + c]!;
			for (let level = 0; level < LEVELS; level++) {
				const gap = 1 << level;
				for (let pixel = 0; pixel < pixels; pixel++) {
					if (pixel % STEP === 0) yield undefined;
					const [px, py] = [pixel % width, Math.floor(pixel / width)];
					for (let layer = first[pixel]!; layer >= 0; layer = next[layer]!) {
						const g = layer * 7;
						const out = layer * FILTERED;
						const surface = owner[layer]!;
						const gx = geometry[g]!;
						const gy = geometry[g + 1]!;
						const gz = geometry[g + 2]!;
						const nx = geometry[g + 3]!;
						const ny = geometry[g + 4]!;
						const nz = geometry[g + 5]!;
						const reach = geometry[g + 6]!;
						let total = 0;
						for (let c = 0; c < FILTERED; c++) to[out + c] = 0;
						for (let j = -2; j <= 2; j++) {
							const y = py + j * gap;
							if (y < 0 || y >= height) continue;
							for (let i = -2; i <= 2; i++) {
								const x = px + i * gap;
								if (x < 0 || x >= width) continue;
								const taps = TAPS[i + 2]! * TAPS[j + 2]!;
								for (let other = first[y * width + x]!; other >= 0; other = next[other]!) {
									if (owner[other] !== surface) continue;
									const h = other * 7;
									const facing =
										nx * geometry[h + 3]! + ny * geometry[h + 4]! + nz * geometry[h + 5]!;
									if (!(facing > 0)) continue;
									// Both ways alike: light from a tight corner stays in it.
									const spread = Math.min(reach, geometry[h + 6]!);
									const dx = geometry[h]! - gx;
									const dy = geometry[h + 1]! - gy;
									const dz = geometry[h + 2]! - gz;
									const off = (dx * nx + dy * ny + dz * nz) / (PLANE_SHARE * spread);
									const exponent =
										(dx * dx + dy * dy + dz * dz) / (2 * spread * spread) + off * off;
									if (exponent > 12) continue;
									// To the 32nd: five squares.
									let turned = facing * facing;
									turned *= turned;
									turned *= turned;
									turned *= turned;
									turned *= turned;
									const k = taps * Math.exp(-exponent) * turned;
									total += k;
									const at = other * FILTERED;
									for (let c = 0; c < FILTERED; c++) to[out + c]! += k * from[at + c]!;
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
					for (let c = 0; c < channels; c++) {
						const own = sums[raw + WEIGHT + (c % 3)]!;
						// Light that did not come through the bounce cannot be shared by its weight.
						const weight = from[mean + (c % 3)]!;
						if (!(own > LEAST_WEIGHT && weight > LEAST_WEIGHT)) continue;
						const averaged = (own / weight) * from[mean + 3 + c]!;
						correction[pixel * channels + c]! += averaged - sums[raw + LIGHT + c]!;
					}
				}
			return correction;
		},
	});
}
