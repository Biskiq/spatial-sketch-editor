/** WS8 · the sums of a batch of pixels (`wgsl/sums.ts`) as a block of the tile. */
import type { BounceLayers } from '../transport/bounce-filter';
import { newStats } from '../transport/context';
import type { TileBlock } from '../transport/tile-block';
import type { PackedEntry } from './scene-pack';
import { SUM_ROWS, SUMS } from './wgsl/sums';

/** Says of a pass which tracer made its paths. */
export const GPU_VIEW_LABEL = 'gpu-view';
/** What the CPU says of every sample it composes this way. */
const CAUSTIC_LABELS = ['linear-spectral-first', 'display-projection-e2', GPU_VIEW_LABEL];
/** And of light that reached the eye as one wavelength, read from the bands its receiver kept. */
const BANDED_LABELS = [
	'spectral-wavelength-sampled',
	'dispersive-eye-suffix-banded',
	'single-dual-projection',
];

/** Surface names as `transport/vertex.ts` and `g4/eye-transport.ts` give them. */
export function surfaceNames(entries: readonly PackedEntry[]) {
	const named = (lobes: readonly [string, string]) =>
		entries.flatMap(({ path, material }) =>
			lobes.map((lobe) => `${path}|${material.drawableId ?? material.id}|${lobe}`),
		);
	return { plain: named(['diffuse', 'specular']), caustic: named(['D', 'S']) };
}

export function sumsReader(entries: readonly PackedEntry[], caustic: boolean) {
	const { plain, caustic: causticNames } = surfaceNames(entries);
	const ordinaryNames = [...plain, ...plain.map((name) => `1#${name}`)];

	/** `only`: pixels that only the caustic light brings in. */
	return (pixels: Uint32Array, sums: Float32Array, samples: number, only: ReadonlySet<number>) => {
		const n = pixels.length;
		const undecided: number[] = [];
		const settled: number[] = [];
		/** Every sample either counts or says that it is undecided, unless its kernel never ran. */
		let written = true;
		for (let i = 0; i < n; i++) {
			const at = i * SUM_ROWS * 4;
			const counted = sums[at + 3] === samples;
			const decided = sums[at + 7] === 0;
			if (decided && !counted) written = false;
			// Anything that is not finite, also in how the light bounced, would spread to neighbours.
			let all = 0;
			for (let c = 0; c < SUM_ROWS * 4; c++) all += sums[at + c]!;
			if (decided && counted && Number.isFinite(all)) settled.push(i);
			else undecided.push(pixels[i]!);
		}
		const count = settled.length;
		const sum = new Float64Array(count * 3);
		const guides = new Float32Array(count * 6);
		const causticSum = new Float64Array(caustic ? count * 9 : 0);
		const banded = settled.some((i) => sums[i * SUM_ROWS * 4 + 19]! > 0);
		settled.forEach((i, to) => {
			const at = i * SUM_ROWS * 4;
			for (let c = 0; c < 3; c++) {
				sum[to * 3 + c] = sums[at + c]!;
				guides[to * 6 + c] = sums[at + 12 + c]!;
				guides[to * 6 + 3 + c] = sums[at + 16 + c]!;
				if (!caustic) continue;
				causticSum[to * 9 + c] = sums[at + c]!;
				causticSum[to * 9 + 3 + c] = sums[at + 4 + c]!;
				causticSum[to * 9 + 6 + c] = sums[at + 8 + c]!;
			}
		});
		/** Position, normal, reach, samples, weight, light, as `bounce-filter.ts` has them. */
		const layers = (
			first: number,
			rows: number,
			names: readonly string[],
			group: (pixel: number) => number,
		): BounceLayers => {
			const lights = 3 * (rows - 3);
			const stride = 11 + lights;
			const places: number[] = [];
			const surfaces: number[] = [];
			const from: number[] = [];
			settled.forEach((i, to) => {
				for (let s = 0; s < SUMS.surfaces; s++) {
					const at = (i * SUM_ROWS + first + s * rows) * 4;
					if (sums[at + 3] === 0) break;
					places.push(to);
					surfaces.push(sums[at + 3]! - 1 + group(pixels[i]!));
					from.push(at);
				}
			});
			const out = new Float32Array(from.length * stride);
			from.forEach((at, layer) => {
				const to = layer * stride;
				for (let c = 0; c < 3; c++) {
					out[to + c] = sums[at + c]!;
					out[to + 3 + c] = sums[at + 4 + c]!;
					out[to + 8 + c] = sums[at + 8 + c]!;
				}
				out[to + 6] = sums[at + 7]!;
				out[to + 7] = sums[at + 11]!;
				for (let c = 0; c < lights; c++)
					out[to + 11 + c] = sums[at + 12 + 4 * Math.floor(c / 3) + (c % 3)]!;
			});
			return {
				pixels: Int32Array.from(places),
				surfaces: Int32Array.from(surfaces),
				names,
				sums: out,
			};
		};
		const block: TileBlock = {
			pixels: Int32Array.from(settled, (i) => pixels[i]!),
			sum,
			valid: new Uint32Array(count).fill(samples),
			invalid: new Uint32Array(count),
			guides,
			bounce: layers(SUMS.head, SUMS.ordinary, ordinaryNames, (pixel) =>
				only.has(pixel) ? plain.length : 0,
			),
			stats: { ...newStats(), paths: count * samples, labels: new Set([GPU_VIEW_LABEL]) },
			caustic: caustic
				? {
						sum: causticSum,
						flags: new Uint8Array(count),
						unqualified: new Uint8Array(count),
						bounce: layers(
							SUMS.head + SUMS.surfaces * SUMS.ordinary,
							SUMS.caustic,
							causticNames,
							() => 0,
						),
						labels: banded ? [...CAUSTIC_LABELS, ...BANDED_LABELS] : CAUSTIC_LABELS,
						maxAdditiveError: 0,
					}
				: null,
		};
		return { block, undecided, written };
	};
}
