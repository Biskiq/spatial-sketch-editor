/**
 * `membership.ts` — one membership row per compiled source (C.6).
 *
 * Membership uses the source's **plan body** and follows Plan's precedence:
 * depth before lateral, the first failure naming the reason. Section's lateral
 * failure is `outside-crop`; `outside-span` is never emitted.
 *
 * `depthRange` and `cropOverhangMeters` are measured on the body clipped to the
 * crop strip. They serve a later recovery action and have no UI in SL3.
 */
import type { LayoutVec2 } from '../../geometry/coordinates';
import { clipConcave2 } from './slab-clip';
import type { SectionFrame } from './frame';
import { SECTION_CONTACT_METERS } from './frame';
import type { SectionMembershipReason, SectionSource } from './types';

export type SectionSourceMeasurement = {
	readonly reason: Extract<
		SectionMembershipReason,
		'outside-depth' | 'outside-crop' | 'included' | 'no-meaningful-projection'
	>;
	readonly depthRange: { readonly near: number; readonly far: number } | null;
	readonly cropOverhangMeters: number | null;
};

function toFrame(body: readonly (readonly LayoutVec2[])[], frame: SectionFrame): LayoutVec2[][] {
	return body.map((polygon) =>
		polygon.map((point) => [frame.u(point), frame.w(point)] as LayoutVec2),
	);
}

/** The depth-only fields: `ε <= w <= depth`, at any `u`. */
function depthFields(frame: SectionFrame) {
	return [
		{ a: 0, b: -1, c: SECTION_CONTACT_METERS, tag: 'w-min' },
		{ a: 0, b: 1, c: -frame.parameters.depthMeters, tag: 'w-max' },
	];
}

/** All the fields of the slab, as `u`/`w` half-planes. */
function slabFields(frame: SectionFrame) {
	const halfLength = frame.parameters.halfLength;
	return [
		{ a: -1, b: 0, c: -halfLength, tag: 'u-min' },
		{ a: 1, b: 0, c: -halfLength, tag: 'u-max' },
		{ a: 0, b: -1, c: SECTION_CONTACT_METERS, tag: 'w-min' },
		{ a: 0, b: 1, c: -frame.parameters.depthMeters, tag: 'w-max' },
	];
}

function cropFields(frame: SectionFrame) {
	const halfLength = frame.parameters.halfLength;
	return [
		{ a: -1, b: 0, c: -halfLength, tag: 'u-min' },
		{ a: 1, b: 0, c: -halfLength, tag: 'u-max' },
	];
}

function clipBody(
	body: readonly (readonly LayoutVec2[])[],
	frame: SectionFrame,
	fields: ReturnType<typeof slabFields>,
): LayoutVec2[][] {
	const loops: LayoutVec2[][] = [];
	for (const polygon of toFrame(body, frame)) {
		if (polygon.length < 3) continue;
		loops.push(...clipConcave2(polygon, fields));
	}
	return loops;
}

function depthRangeOf(
	loops: readonly (readonly LayoutVec2[])[],
): { near: number; far: number } | null {
	let near = Infinity;
	let far = -Infinity;
	for (const loop of loops) {
		for (const [, w] of loop) {
			near = Math.min(near, w);
			far = Math.max(far, w);
		}
	}
	return Number.isFinite(near) ? { near, far } : null;
}

function overhangOf(body: readonly (readonly LayoutVec2[])[], frame: SectionFrame): number | null {
	if (body.length === 0) return null;
	const halfLength = frame.parameters.halfLength;
	let overhang = Infinity;
	for (const polygon of body) {
		for (let index = 0; index < polygon.length; index += 1) {
			const a = frame.u(polygon[index]!);
			const b = frame.u(polygon[(index + 1) % polygon.length]!);
			const closest = a * b <= 0 ? 0 : Math.min(Math.abs(a), Math.abs(b));
			overhang = Math.min(overhang, closest - halfLength);
		}
	}
	return Number.isFinite(overhang) ? Math.max(0, overhang) : null;
}

type BodyBox = {
	readonly minU: number;
	readonly maxU: number;
	readonly minW: number;
	readonly maxW: number;
};

/** The plan body's extent in the Section frame, or null when it has no points. */
function boxOfBody(body: readonly (readonly LayoutVec2[])[], frame: SectionFrame): BodyBox | null {
	let minU = Infinity;
	let maxU = -Infinity;
	let minW = Infinity;
	let maxW = -Infinity;
	for (const polygon of body) {
		for (const point of polygon) {
			const u = frame.u(point);
			const w = frame.w(point);
			minU = Math.min(minU, u);
			maxU = Math.max(maxU, u);
			minW = Math.min(minW, w);
			maxW = Math.max(maxW, w);
		}
	}
	return Number.isFinite(minU) ? { minU, maxU, minW, maxW } : null;
}

export type SectionSourceCount = (name: string) => void;

/**
 * The declared reason and the two measured values of one source.
 *
 * An empty body has nothing to place at all and reads
 * `no-meaningful-projection`; an empty slab clip is `outside-depth`; an empty
 * crop clip is `outside-crop`.
 *
 * A plan-box reject runs first, so a crop that contains one Wall does not clip
 * the other forty-seven bodies at all. When the depth test fails but the body
 * still meets the crop strip, `depthRange` measures that in-strip material: the
 * reason stays depth-first, and the measurement says where the body is.
 *
 * The same holds in the mixed depth/crop case (B.10/C.6): a source may have
 * removed-side material inside the crop and in-depth material outside it. The
 * reason is still `outside-crop`, `cropOverhangMeters` is 0 because the body
 * meets the strip, and `depthRange` measures the material inside the strip
 * rather than claiming the strip is empty.
 */
export function measureSectionSource(
	source: SectionSource,
	frame: SectionFrame,
	count?: SectionSourceCount,
): SectionSourceMeasurement {
	if (source.body.length === 0) {
		return { reason: 'no-meaningful-projection', depthRange: null, cropOverhangMeters: null };
	}
	count?.('section:source-bbox');
	const box = boxOfBody(source.body, frame);
	if (box === null) {
		return { reason: 'no-meaningful-projection', depthRange: null, cropOverhangMeters: null };
	}
	const halfLength = frame.parameters.halfLength;
	const depth = frame.parameters.depthMeters;
	const depthOverlap = box.maxW >= SECTION_CONTACT_METERS - 1e-9 && box.minW <= depth + 1e-9;
	const cropOverlap = box.maxU >= -halfLength - 1e-9 && box.minU <= halfLength + 1e-9;
	const clip = (fields: ReturnType<typeof slabFields>): LayoutVec2[][] => {
		count?.('section:source-clip');
		return clipBody(source.body, frame, fields);
	};
	if (depthOverlap && cropOverlap) count?.('section:source-candidate');
	if (!depthOverlap) {
		// B.10: an outside-depth reveal still reports its body's depth range
		// inside the crop strip, with no depth clip.
		return {
			reason: 'outside-depth',
			depthRange: cropOverlap ? depthRangeOf(clip(cropFields(frame))) : null,
			cropOverhangMeters: null,
		};
	}
	if (!cropOverlap) {
		return {
			reason: 'outside-crop',
			depthRange: null,
			cropOverhangMeters: overhangOf(source.body, frame),
		};
	}
	// Depth first, at any `u`; only then the lateral crop of the full slab.
	const inDepth = clip(depthFields(frame));
	if (inDepth.length === 0) {
		return {
			reason: 'outside-depth',
			depthRange: depthRangeOf(clip(cropFields(frame))),
			cropOverhangMeters: null,
		};
	}
	const inSlab = clip(slabFields(frame));
	if (inSlab.length === 0) {
		return {
			reason: 'outside-crop',
			depthRange: depthRangeOf(clip(cropFields(frame))),
			cropOverhangMeters: overhangOf(source.body, frame),
		};
	}
	const inCrop = clip(cropFields(frame));
	return {
		reason: 'included',
		depthRange: depthRangeOf(inCrop),
		cropOverhangMeters: null,
	};
}
