import { isArtworkWidth, type ArtworkImage } from './artwork';

type Point = readonly [number, number];
type Pixels = Pick<ArtworkImage, 'pixelWidth' | 'pixelHeight'>;

export type ArtworkTrim = {
	readonly center: Point;
	readonly size: Point;
	readonly angle: number;
};

export const ARTWORK_TRIM_MAX_ANGLE = Math.PI / 12;
export const ARTWORK_TRIM_IDENTITY: ArtworkTrim = { center: [0.5, 0.5], size: [1, 1], angle: 0 };
const BOUNDS_EPSILON = 1e-7;

function extents(image: Pixels, trim: ArtworkTrim): Point {
	const x = (trim.size[0] * image.pixelWidth) / 2;
	const y = (trim.size[1] * image.pixelHeight) / 2;
	const cos = Math.abs(Math.cos(trim.angle));
	const sin = Math.abs(Math.sin(trim.angle));
	return [cos * x + sin * y, sin * x + cos * y];
}

/** Source-edge and minimum-size inequalities, expressed as slack in pixels. */
function slack(image: Pixels, trim: ArtworkTrim): readonly number[] {
	const { pixelWidth: w, pixelHeight: h } = image;
	const [ex, ey] = extents(image, trim);
	const cx = trim.center[0] * w;
	const cy = trim.center[1] * h;
	return [
		cx - ex,
		w - cx - ex,
		cy - ey,
		h - cy - ey,
		trim.size[0] * w - Math.min(16, w),
		trim.size[1] * h - Math.min(16, h),
		w * (1 - trim.size[0]),
		h * (1 - trim.size[1]),
	];
}

function pair(value: unknown): value is Point {
	return (
		Array.isArray(value) &&
		value.length === 2 &&
		Number.isFinite(value[0]) &&
		Number.isFinite(value[1])
	);
}

export function readArtworkTrim(
	input: unknown,
	image: ArtworkImage,
	width: number,
): { trim?: ArtworkTrim; error?: never } | { error: string; trim?: never } {
	if (input === undefined) return {};
	if (
		input === null ||
		typeof input !== 'object' ||
		Object.keys(input).some((key) => key !== 'center' && key !== 'size' && key !== 'angle')
	) {
		return { error: 'Expected an Artwork trim with center, size and angle.' };
	}
	const { center, size, angle } = input as Record<string, unknown>;
	if (
		!pair(center) ||
		!pair(size) ||
		typeof angle !== 'number' ||
		!Number.isFinite(angle) ||
		Math.abs(angle) > ARTWORK_TRIM_MAX_ANGLE ||
		size.some((value) => value <= 0 || value > 1)
	) {
		return { error: 'Artwork trim size or angle is outside its bounds.' };
	}
	const trim: ArtworkTrim = {
		center: [center[0] + 0, center[1] + 0],
		size: [size[0], size[1]],
		angle: angle + 0,
	};
	if (slack(image, trim).some((value, index) => value < (index < 4 ? -BOUNDS_EPSILON : 0))) {
		return {
			error: 'Artwork trim must stay inside the source and retain its minimum pixel dimensions.',
		};
	}
	if (!isArtworkWidth(width, image, trim))
		return { error: 'Fitted Artwork size is outside its metre bounds.' };
	return trim.angle === 0 &&
		trim.size[0] === 1 &&
		trim.size[1] === 1 &&
		trim.center[0] === 0.5 &&
		trim.center[1] === 0.5
		? {}
		: { trim };
}

/** Display fractions have a top-left origin. The returned UV uses render V. */
export function artworkTrimUv(image: Pixels, trim: ArtworkTrim, s: number, t: number): Point {
	const { pixelWidth: w, pixelHeight: h } = image;
	const x = (s - 0.5) * trim.size[0] * w;
	const y = (t - 0.5) * trim.size[1] * h;
	const cos = Math.cos(trim.angle);
	const sin = Math.sin(trim.angle);
	return [
		trim.center[0] + (cos * x + sin * y) / w,
		1 - (trim.center[1] + (-sin * x + cos * y) / h),
	];
}

/** Evaluate every slider event relative to the original rectangle. */
export function straightenArtwork(image: Pixels, origin: ArtworkTrim, angle: number): ArtworkTrim {
	const next = { ...origin, angle };
	const [ex, ey] = extents(image, next);
	const [cx, cy] = next.center;
	const k = Math.min(
		1,
		(Math.min(cx, 1 - cx) * image.pixelWidth) / ex,
		(Math.min(cy, 1 - cy) * image.pixelHeight) / ey,
	);
	return { ...next, size: [origin.size[0] * k, origin.size[1] * k] };
}

/** The moving edges are in display-local pixels, positive right and down. */
export function resizeArtworkTrim(
	image: Pixels,
	origin: ArtworkTrim,
	handle: readonly [-1 | 0 | 1, -1 | 0 | 1],
	delta: Point,
): ArtworkTrim {
	const { pixelWidth: w, pixelHeight: h } = image;
	const dx = handle[0] === 0 ? 0 : delta[0];
	const dy = handle[1] === 0 ? 0 : delta[1];
	const cos = Math.cos(origin.angle);
	const sin = Math.sin(origin.angle);
	const centerDelta: Point = [(cos * dx + sin * dy) / (2 * w), (-sin * dx + cos * dy) / (2 * h)];
	const sizeDelta: Point = [(handle[0] * dx) / w, (handle[1] * dy) / h];
	const at = (lambda: number): ArtworkTrim => ({
		center: [
			origin.center[0] + lambda * centerDelta[0],
			origin.center[1] + lambda * centerDelta[1],
		],
		size: [origin.size[0] + lambda * sizeDelta[0], origin.size[1] + lambda * sizeDelta[1]],
		angle: origin.angle,
	});

	// At fixed angle every inequality is linear along the gesture segment.
	const start = slack(image, origin);
	const end = slack(image, at(1));
	let lambda = 1;
	for (const [index, value] of end.entries()) {
		if (value >= 0) continue;
		const available = Math.max(0, start[index]);
		lambda = Math.min(lambda, available / (available - value));
	}
	const candidate = at(lambda);
	// A rounded minimum-size or maximum-size boundary can land a fraction
	// outside the strict bound. Step inward along the same segment.
	return slack(image, candidate)
		.slice(4)
		.some((value) => value < 0)
		? at(lambda * (1 - 4 * Number.EPSILON))
		: candidate;
}
