/**
 * Matched caustics off/on comparison (WS8).
 *
 * The off picture is no baseline for the on picture: with G4 on the traced pass owns
 * every pixel, and it blocks light that the raster lets through. Equal ordinary light
 * exists only inside the traced passes, so the comparison has two parts:
 *
 * 1. where both traced passes own a pixel, the on pass's ordinary channel must equal
 *    the off pass, which was traced without caustics. Any caustic light counted as
 *    ordinary, or ordinary light lost to G4, shows here;
 * 2. the displayed picture must be ordinary + retained Q + explicit U, each with weight
 *    one. A weight of zero is an omission and two is a double count. It is shown as traced
 *    for this, because the display denoiser moves light between pixels;
 * 3. the denoised picture, which is what people see, must hold the same light in total and in
 *    each channel.
 *
 * Without caustics matte pixels stay with the raster, so part 1 has no traced picture to hold them
 * against. The GPU comparison (`gpu-parity`) judges ordinary light on those against the CPU.
 */

export type PassPlanes = {
	readonly width: number;
	readonly height: number;
	/** RGBA; alpha is the owned share of the pixel. */
	readonly radiance: ArrayLike<number>;
	/** RGB, when the pass carried G4. */
	readonly channels: {
		readonly ordinary: ArrayLike<number>;
		readonly retainedQ: ArrayLike<number>;
		readonly explicitU: ArrayLike<number>;
	} | null;
};

export type DisplayedPlane = {
	readonly width: number;
	readonly height: number;
	/** Linear RGBA, row 0 at the top. */
	readonly rgba: ArrayLike<number>;
};

export type OrdinaryComparison = {
	readonly pixels: number;
	readonly offMean: number;
	readonly onMean: number;
	/** Sum of absolute differences over the sum of the off pass. */
	readonly relativeL1: number;
};

export type CompositionFit = {
	readonly pixels: number;
	/** Least-squares weight of each channel in the displayed picture. */
	readonly weights: {
		readonly ordinary: number;
		readonly retainedQ: number;
		readonly explicitU: number;
	} | null;
	/** Sum of |displayed − (ordinary + Q + U)| over the sum of the displayed picture. */
	readonly relativeL1: number;
	readonly meanDisplayed: number;
	readonly meanOrdinary: number;
	/** Q + U: what the picture owes to G4. */
	readonly meanAttributable: number;
};

export type MatchedComposition = {
	readonly ordinary: OrdinaryComparison | null;
	readonly composition: CompositionFit | null;
	/** Why the picture of `composition` was not denoised; null when it was. */
	readonly asTraced: string | null;
	readonly denoised: CompositionFit | null;
	readonly cleaned: boolean;
	/** How far the pass shown as traced is from the one shown denoised: one solve each. */
	readonly samePass: { readonly relativeL1: number } | null;
	readonly reason: string | null;
};

const owned = (plane: PassPlanes, pixel: number): boolean => plane.radiance[pixel * 4 + 3] === 1;

export function compareOrdinary(off: PassPlanes, on: PassPlanes): OrdinaryComparison | null {
	if (!on.channels || off.channels || off.width !== on.width || off.height !== on.height)
		return null;
	let pixels = 0;
	let offSum = 0;
	let onSum = 0;
	let difference = 0;
	for (let p = 0; p < off.width * off.height; p++) {
		if (!owned(off, p) || !owned(on, p)) continue;
		pixels++;
		for (let c = 0; c < 3; c++) {
			const a = off.radiance[p * 4 + c]!;
			const b = on.channels.ordinary[p * 3 + c]!;
			offSum += a;
			onSum += b;
			difference += Math.abs(b - a);
		}
	}
	return {
		pixels,
		offMean: offSum / (3 * pixels),
		onMean: onSum / (3 * pixels),
		relativeL1: difference / offSum,
	};
}

/** Difference between the caustic channels and ordinary light of two passes of one view. */
export function comparePasses(a: PassPlanes, b: PassPlanes): { readonly relativeL1: number } | null {
	if (!a.channels || !b.channels || a.width !== b.width || a.height !== b.height) return null;
	let total = 0;
	let difference = 0;
	for (const name of ['ordinary', 'retainedQ', 'explicitU'] as const) {
		const [x, y] = [a.channels[name], b.channels[name]];
		for (let i = 0; i < x.length; i++) {
			total += Math.abs(x[i]!);
			difference += Math.abs(x[i]! - y[i]!);
		}
	}
	return { relativeL1: difference / total };
}

/** Solve a symmetric 3×3 system; `null` when a channel is absent or not separable. */
function solve3(matrix: number[][], right: number[]): number[] | null {
	const rows = matrix.map((row, i) => [...row, right[i]!]);
	for (let i = 0; i < 3; i++) {
		let pivot = i;
		for (let r = i + 1; r < 3; r++)
			if (Math.abs(rows[r]![i]!) > Math.abs(rows[pivot]![i]!)) pivot = r;
		if (!(Math.abs(rows[pivot]![i]!) > 1e-12 * Math.abs(matrix[i]![i]!))) return null;
		[rows[i], rows[pivot]] = [rows[pivot]!, rows[i]!];
		for (let r = 0; r < 3; r++) {
			if (r === i) continue;
			const factor = rows[r]![i]! / rows[i]![i]!;
			for (let c = i; c < 4; c++) rows[r]![c]! -= factor * rows[i]![c]!;
		}
	}
	return rows.map((row, i) => row[3]! / row[i]!);
}

/** Fit the picture against the channels, enlarged the way the overlay enlarges its pass. */
export function fitComposition(displayed: DisplayedPlane, on: PassPlanes): CompositionFit | null {
	const { channels } = on;
	if (!channels) return null;
	const planes = [channels.ordinary, channels.retainedQ, channels.explicitU];
	const normal = [
		[0, 0, 0],
		[0, 0, 0],
		[0, 0, 0],
	];
	const right = [0, 0, 0];
	const sums = [0, 0, 0];
	let pixels = 0;
	let total = 0;
	let residual = 0;
	const clamp = (value: number, size: number) => Math.min(size - 1, Math.max(0, value));
	for (let y = 0; y < displayed.height; y++) {
		const v = ((y + 0.5) * on.height) / displayed.height - 0.5;
		const y0 = Math.floor(v);
		const fy = v - y0;
		const rows = [clamp(y0, on.height), clamp(y0 + 1, on.height)];
		for (let x = 0; x < displayed.width; x++) {
			const u = ((x + 0.5) * on.width) / displayed.width - 0.5;
			const x0 = Math.floor(u);
			const fx = u - x0;
			const columns = [clamp(x0, on.width), clamp(x0 + 1, on.width)];
			const texels = [
				rows[0]! * on.width + columns[0]!,
				rows[0]! * on.width + columns[1]!,
				rows[1]! * on.width + columns[0]!,
				rows[1]! * on.width + columns[1]!,
			];
			// A partly owned texel mixes in the raster picture behind it.
			if (!texels.every((texel) => owned(on, texel))) continue;
			const shares = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
			pixels++;
			for (let c = 0; c < 3; c++) {
				const value = displayed.rgba[(y * displayed.width + x) * 4 + c]!;
				const parts = planes.map((plane) =>
					texels.reduce((sum, texel, k) => sum + shares[k]! * plane[texel * 3 + c]!, 0),
				);
				total += Math.abs(value);
				residual += Math.abs(value - parts[0]! - parts[1]! - parts[2]!);
				for (let i = 0; i < 3; i++) {
					sums[i]! += parts[i]!;
					right[i]! += parts[i]! * value;
					for (let j = 0; j < 3; j++) normal[i]![j]! += parts[i]! * parts[j]!;
				}
			}
		}
	}
	const weights = solve3(normal, right);
	const count = 3 * pixels;
	return {
		pixels,
		weights: weights && {
			ordinary: weights[0]!,
			retainedQ: weights[1]!,
			explicitU: weights[2]!,
		},
		relativeL1: residual / total,
		meanDisplayed: total / count,
		meanOrdinary: sums[0]! / count,
		meanAttributable: (sums[1]! + sums[2]!) / count,
	};
}

export type MatchedSide = {
	readonly pass: PassPlanes | null;
	readonly displayed: DisplayedPlane | null;
	/** Why the last tile was not denoised; null when it was. */
	readonly skipped: string | null;
};

export function matchComposition(sides: {
	readonly off: MatchedSide | null;
	readonly on: MatchedSide | null;
	/** `on` again, shown as traced. */
	readonly traced: MatchedSide | null;
}): MatchedComposition {
	const { off, on, traced } = sides;
	const ordinary = off?.pass && on?.pass ? compareOrdinary(off.pass, on.pass) : null;
	const fit = (side: MatchedSide | null) =>
		side?.pass && side.displayed ? fitComposition(side.displayed, side.pass) : null;
	const composition = fit(traced);
	return {
		ordinary,
		composition,
		asTraced: traced?.skipped ?? null,
		denoised: fit(on),
		cleaned: on !== null && on.skipped === null,
		samePass: on?.pass && traced?.pass ? comparePasses(on.pass, traced.pass) : null,
		reason: ordinary && composition ? null : 'a matched pass or the displayed picture is missing',
	};
}
