/**
 * Audit: is the residual classifier cost a harness artefact or the algorithm?
 *
 * The BVH removed the occluder scan (27 M visits -> 151 k) yet the classifier
 * only fell 4.7x, leaving ~68 ms on `wide`. This script decomposes that residue
 * instead of assuming it is irreducible:
 *
 * 1. instrumentation — `classifySectionEdges` is timed inside the probe's
 *    `time()`, which installs a global work observer. Every pair calls
 *    `countWork` through it. Compare raw vs instrumented.
 * 2. scan — projection plus BVH traversal and the screening cascade, with the
 *    exact predicate stubbed out.
 * 3. predicate — the exact test alone, over the pairs the classifier actually
 *    visits, in three variants: shipped, sqrt/no-alloc scratch, convex clip.
 * 4. subtraction — the two `subtractOverlaps` passes, which are inside the
 *    classifier but are not occlusion work.
 *
 * Run: SL_PROBE_LIB=1 SL_FIXTURE=wide npx vite-node -c .../vite.config.ts variants/audit.ts
 */
import { performance } from 'node:perf_hooks';
import { compileWallFirstLayoutGeometryFresh } from '@portfolio/layout-core/geometry';
import { setWorkObserver } from '@portfolio/layout-core/kernel';
import { evaluateLayoutSection, type SectionEvaluation } from '@portfolio/layout-core/world';
import { createSectionFrame } from '../../../../../packages/layout-core/src/plan/section/frame';
import {
	buildOccluders,
	classifySectionEdges,
	clipSectionFace,
	featureEdges,
	suppressedFaceSegments,
} from '../../../../../packages/layout-core/src/plan/section/visibility';
import {
	insideIntervals,
	subtractOverlaps,
} from '../../../../../packages/layout-core/src/plan/section/visibility-occlusion';
import { buildOccluderIndex } from '../../../../../packages/layout-core/src/plan/section/visibility-occluder-index';
import type {
	SectionEdge,
	SectionOccluder,
	SectionVec2,
} from '../../../../../packages/layout-core/src/plan/section/types';
import { slFixtures, type SlFixture } from '../fixtures';
import { visibilityDetails, visibilityInputs } from '../probe';

const EPS = 1e-9;
const INSTRUMENT_EPS = 1e-6;

type Pair = {
	readonly start: SectionVec2;
	readonly end: SectionVec2;
	readonly wStart: number;
	readonly wEnd: number;
	readonly occluder: SectionOccluder;
};

function median(values: readonly number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 0
		? (sorted[middle - 1]! + sorted[middle]!) / 2
		: sorted[middle]!;
}

function measure(fn: () => void, runs = 7, warmup = 2): number {
	for (let index = 0; index < warmup; index += 1) fn();
	const samples: number[] = [];
	for (let index = 0; index < runs; index += 1) {
		const begin = performance.now();
		fn();
		samples.push(performance.now() - begin);
	}
	return median(samples);
}

/** Ship's screening cascade, with the exact test left to the caller. */
function screened(
	pair: { start: SectionVec2; end: SectionVec2; wStart: number; wEnd: number },
	occluder: SectionOccluder,
): boolean {
	const wMax = Math.max(pair.wStart, pair.wEnd);
	if (occluder.wMin >= wMax - 1e-6 + 1e-12) return false;
	const minU = Math.min(pair.start[0], pair.end[0]);
	const maxU = Math.max(pair.start[0], pair.end[0]);
	const minV = Math.min(pair.start[1], pair.end[1]);
	const maxV = Math.max(pair.start[1], pair.end[1]);
	if (
		occluder.box.maxU < minU ||
		occluder.box.minU > maxU ||
		occluder.box.maxV < minV ||
		occluder.box.minV > maxV
	)
		return false;
	if (
		((occluder.openSides & 1) !== 0 && maxU <= occluder.box.minU + 0.5e-9) ||
		((occluder.openSides & 2) !== 0 && minU >= occluder.box.maxU - 0.5e-9) ||
		((occluder.openSides & 4) !== 0 && maxV <= occluder.box.minV + 0.5e-9) ||
		((occluder.openSides & 8) !== 0 && minV >= occluder.box.maxV - 0.5e-9)
	)
		return false;
	const depth = occluder.depth;
	const gapStart = pair.wStart - (depth.du * pair.start[0] + depth.dv * pair.start[1] + depth.c);
	const gapEnd = pair.wEnd - (depth.du * pair.end[0] + depth.dv * pair.end[1] + depth.c);
	return gapStart > 1e-6 - 1e-12 || gapEnd > 1e-6 - 1e-12;
}

/** The pairs the production classifier actually reaches. */
function collectPairs(
	edges: readonly SectionEdge[],
	occluders: readonly SectionOccluder[],
	frame: ReturnType<typeof createSectionFrame>,
): Pair[] {
	const index = buildOccluderIndex(occluders);
	const pairs: Pair[] = [];
	for (const edge of edges) {
		const start = frame.sectionPoint(edge.a);
		const end = frame.sectionPoint(edge.b);
		const wStart = frame.depth(edge.a);
		const wEnd = frame.depth(edge.b);
		if (Math.hypot(end[0] - start[0], end[1] - start[1]) <= 1e-12) continue;
		const pair = { start, end, wStart, wEnd };
		const box = {
			minU: Math.min(start[0], end[0]),
			maxU: Math.max(start[0], end[0]),
			minV: Math.min(start[1], end[1]),
			maxV: Math.max(start[1], end[1]),
		};
		const wMax = Math.max(wStart, wEnd);
		const visit = (occluder: SectionOccluder): boolean => {
			if (!screened(pair, occluder)) return false;
			pairs.push({ ...pair, occluder });
			return false;
		};
		if (index !== null) index.query(start, end, box, wMax, visit);
		else
			for (const occluder of occluders) {
				if (occluder.wMin >= wMax - 1e-6 + 1e-12) break;
				visit(occluder);
			}
	}
	return pairs;
}

/** Scan only: projection, BVH traversal and screening, no exact test. */
function scanOnly(
	edges: readonly SectionEdge[],
	occluders: readonly SectionOccluder[],
	frame: ReturnType<typeof createSectionFrame>,
): number {
	const index = buildOccluderIndex(occluders);
	let touched = 0;
	for (const edge of edges) {
		const start = frame.sectionPoint(edge.a);
		const end = frame.sectionPoint(edge.b);
		const wStart = frame.depth(edge.a);
		const wEnd = frame.depth(edge.b);
		if (Math.hypot(end[0] - start[0], end[1] - start[1]) <= 1e-12) continue;
		const pair = { start, end, wStart, wEnd };
		const box = {
			minU: Math.min(start[0], end[0]),
			maxU: Math.max(start[0], end[0]),
			minV: Math.min(start[1], end[1]),
			maxV: Math.max(start[1], end[1]),
		};
		const wMax = Math.max(wStart, wEnd);
		const visit = (occluder: SectionOccluder): boolean => {
			if (screened(pair, occluder)) touched += 1;
			return false;
		};
		if (index !== null) index.query(start, end, box, wMax, visit);
	}
	return touched;
}

// --- predicate variants ----------------------------------------------------

function strictlyInsideSqrt(point: SectionVec2, polygon: readonly SectionVec2[]): boolean {
	let inside = false;
	let best = Number.POSITIVE_INFINITY;
	for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
		const a = polygon[index]!;
		const b = polygon[previous]!;
		if (a[1] > point[1] !== b[1] > point[1]) {
			const x = ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0];
			if (point[0] < x) inside = !inside;
		}
		const dx = a[0] - b[0];
		const dz = a[1] - b[1];
		const squared = dx * dx + dz * dz;
		if (!(squared > 0)) continue;
		const amount = Math.max(
			0,
			Math.min(1, ((point[0] - b[0]) * dx + (point[1] - b[1]) * dz) / squared),
		);
		const px = b[0] + dx * amount - point[0];
		const pz = b[1] + dz * amount - point[1];
		const distance = Math.sqrt(px * px + pz * pz);
		if (distance < best) best = distance;
	}
	return inside && best > EPS;
}

const scratch = new Float64Array(64);

function insideIntervalsSqrt(
	start: SectionVec2,
	end: SectionVec2,
	polygon: readonly SectionVec2[],
	interior: readonly (readonly [SectionVec2, SectionVec2])[],
): Array<{ start: number; end: number }> {
	if (interior.length > 0) return insideIntervals(start, end, polygon, interior);
	if (polygon.length + 2 > scratch.length) return insideIntervals(start, end, polygon, interior);
	let count = 0;
	scratch[count++] = 0;
	scratch[count++] = 1;
	const dx = end[0] - start[0];
	const dz = end[1] - start[1];
	for (let index = 0; index < polygon.length; index += 1) {
		const a = polygon[index]!;
		const b = polygon[(index + 1) % polygon.length]!;
		const ex = b[0] - a[0];
		const ez = b[1] - a[1];
		const denominator = dx * ez - dz * ex;
		if (Math.abs(denominator) <= 1e-12) {
			if (Math.abs((a[0] - start[0]) * dz - (a[1] - start[1]) * dx) > 1e-9) continue;
			for (const point of [a, b]) {
				const lengthSquared = dx * dx + dz * dz;
				if (!(lengthSquared > 0)) continue;
				const amount =
					((point[0] - start[0]) * dx + (point[1] - start[1]) * dz) / lengthSquared;
				if (amount >= -1e-9 && amount <= 1 + 1e-9)
					scratch[count++] = Math.max(0, Math.min(1, amount));
			}
			continue;
		}
		const relativeX = a[0] - start[0];
		const relativeZ = a[1] - start[1];
		const amount = (relativeX * ez - relativeZ * ex) / denominator;
		const alongEdge = (relativeX * dz - relativeZ * dx) / denominator;
		if (amount < -1e-9 || amount > 1 + 1e-9) continue;
		if (alongEdge < -1e-9 || alongEdge > 1 + 1e-9) continue;
		scratch[count++] = Math.max(0, Math.min(1, amount));
	}
	// insertion sort, no comparator closure
	for (let at = 1; at < count; at += 1) {
		const value = scratch[at]!;
		let scan = at - 1;
		while (scan >= 0 && scratch[scan]! > value) {
			scratch[scan + 1] = scratch[scan]!;
			scan -= 1;
		}
		scratch[scan + 1] = value;
	}
	const intervals: Array<{ start: number; end: number }> = [];
	let previous = -1;
	for (let at = 0; at < count; at += 1) {
		const value = scratch[at]!;
		if (previous >= 0 && value - previous <= 1e-9) continue;
		if (previous >= 0) {
			const a = previous;
			const b = value;
			const mid = (a + b) / 2;
			const point: SectionVec2 = [
				start[0] + (end[0] - start[0]) * mid,
				start[1] + (end[1] - start[1]) * mid,
			];
			if (strictlyInsideSqrt(point, polygon)) {
				const last = intervals[intervals.length - 1];
				if (last !== undefined && Math.abs(last.end - a) <= 1e-9) last.end = b;
				else intervals.push({ start: a, end: b });
			}
		}
		previous = value;
	}
	return intervals;
}

/** Convex half-plane clip, no boundary-parameter array. */
function convexIntervals(
	start: SectionVec2,
	end: SectionVec2,
	polygon: readonly SectionVec2[],
	orientation: number,
): Array<{ start: number; end: number }> {
	let low = 0;
	let high = 1;
	const dx = end[0] - start[0];
	const dz = end[1] - start[1];
	for (let index = 0; index < polygon.length; index += 1) {
		const a = polygon[index]!;
		const b = polygon[(index + 1) % polygon.length]!;
		const ex = (b[0] - a[0]) * orientation;
		const ez = (b[1] - a[1]) * orientation;
		// f(t) = cross(edge, p(t) - a); inside is f >= 0.
		const f0 = ex * (start[1] - a[1]) - ez * (start[0] - a[0]);
		const slope = ex * dz - ez * dx;
		if (slope === 0) {
			if (f0 < 0) return [];
			continue;
		}
		const root = -f0 / slope;
		if (slope > 0) {
			if (root > low) low = root;
		} else if (root < high) high = root;
	}
	if (!(high - low > 1e-9)) return [];
	const mid = (low + high) / 2;
	const point: SectionVec2 = [start[0] + dx * mid, start[1] + dz * mid];
	if (!strictlyInsideSqrt(point, polygon)) return [];
	return [{ start: low, end: high }];
}

function onInteriorSqrt(
	point: SectionVec2,
	segments: readonly (readonly [SectionVec2, SectionVec2])[],
): boolean {
	for (const [a, b] of segments) {
		const dx = b[0] - a[0];
		const dz = b[1] - a[1];
		const squared = dx * dx + dz * dz;
		if (!(squared > 0)) continue;
		const amount = ((point[0] - a[0]) * dx + (point[1] - a[1]) * dz) / squared;
		if (amount < -1e-9 || amount > 1 + 1e-9) continue;
		const px = a[0] + dx * amount - point[0];
		const pz = a[1] + dz * amount - point[1];
		if (Math.sqrt(px * px + pz * pz) <= 1e-9) return true;
	}
	return false;
}

/** The t-range where the edge runs along a seam segment, or null. */
function seamSpan(
	start: SectionVec2,
	end: SectionVec2,
	a: SectionVec2,
	b: SectionVec2,
): { start: number; end: number } | null {
	const dx = end[0] - start[0];
	const dz = end[1] - start[1];
	const length = Math.hypot(dx, dz);
	if (!(length > 0)) return null;
	const ex = b[0] - a[0];
	const ez = b[1] - a[1];
	const denominator = dx * ez - dz * ex;
	if (Math.abs(denominator) > 1e-12 * length * Math.hypot(ex, ez)) return null;
	if (Math.abs((a[0] - start[0]) * dz - (a[1] - start[1]) * dx) / length > 1e-9) return null;
	if (Math.abs((b[0] - start[0]) * dz - (b[1] - start[1]) * dx) / length > 1e-9) return null;
	const squared = length * length;
	const ta = ((a[0] - start[0]) * dx + (a[1] - start[1]) * dz) / squared;
	const tb = ((b[0] - start[0]) * dx + (b[1] - start[1]) * dz) / squared;
	const low = Math.max(0, Math.min(ta, tb));
	const high = Math.min(1, Math.max(ta, tb));
	return high - low > 1e-9 ? { start: low, end: high } : null;
}

/** Convex clip plus the seam rule, as a union of intervals, no boundary scan. */
function convexSeamIntervals(
	start: SectionVec2,
	end: SectionVec2,
	polygon: readonly SectionVec2[],
	interior: readonly (readonly [SectionVec2, SectionVec2])[],
	orientation: number,
): Array<{ start: number; end: number }> {
	let low = 0;
	let high = 1;
	const dx = end[0] - start[0];
	const dz = end[1] - start[1];
	for (let index = 0; index < polygon.length; index += 1) {
		const a = polygon[index]!;
		const b = polygon[(index + 1) % polygon.length]!;
		const ex = (b[0] - a[0]) * orientation;
		const ez = (b[1] - a[1]) * orientation;
		const f0 = ex * (start[1] - a[1]) - ez * (start[0] - a[0]);
		const slope = ex * dz - ez * dx;
		if (slope === 0) {
			if (f0 < 0) return [];
			continue;
		}
		const root = -f0 / slope;
		if (slope > 0) {
			if (root > low) low = root;
		} else if (root < high) high = root;
	}
	const collected: Array<{ start: number; end: number }> = [];
	if (high - low > 1e-9) collected.push({ start: low, end: high });
	for (const seam of interior) {
		const span = seamSpan(start, end, seam[0], seam[1]);
		if (span !== null) collected.push(span);
	}
	if (collected.length === 0) return [];
	collected.sort((left, right) => left.start - right.start || left.end - right.end);
	const merged: Array<{ start: number; end: number }> = [];
	for (const interval of collected) {
		const last = merged[merged.length - 1];
		if (last !== undefined && interval.start <= last.end + 1e-9) {
			if (interval.end > last.end) last.end = interval.end;
		} else merged.push({ ...interval });
	}
	const kept: Array<{ start: number; end: number }> = [];
	for (const interval of merged) {
		const mid = (interval.start + interval.end) / 2;
		const point: SectionVec2 = [start[0] + dx * mid, start[1] + dz * mid];
		if (onInteriorSqrt(point, interior) || strictlyInsideSqrt(point, polygon))
			kept.push(interval);
	}
	return kept;
}

function polygonOrientation(polygon: readonly SectionVec2[]): number {
	let area = 0;
	for (let index = 0; index < polygon.length; index += 1) {
		const a = polygon[index]!;
		const b = polygon[(index + 1) % polygon.length]!;
		area += a[0] * b[1] - b[0] * a[1];
	}
	return area >= 0 ? 1 : -1;
}

function isConvex(polygon: readonly SectionVec2[], orientation: number): boolean {
	for (let index = 0; index < polygon.length; index += 1) {
		const a = polygon[index]!;
		const b = polygon[(index + 1) % polygon.length]!;
		const c = polygon[(index + 2) % polygon.length]!;
		const crossValue =
			(b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
		if (crossValue * orientation < 0) return false;
	}
	return true;
}

// --- main ------------------------------------------------------------------

function audit(fixture: SlFixture): void {
	const compiled = compileWallFirstLayoutGeometryFresh(fixture.document).geometry;
	const result = evaluateLayoutSection(compiled, fixture.cut, GEN);
	if (result.kind !== 'evaluated') throw new Error('refused');
	const inputs = visibilityInputs(compiled, result.section, fixture.cut);
	const frame = createSectionFrame(fixture.cut);
	const edges = inputs.edges;
	const occluders = inputs.occluders;

	setWorkObserver(null);
	const pairs = collectPairs(edges, occluders, frame);
	const lengths = new Map<number, number>();
	let interiorPolygons = 0;
	for (const pair of pairs) {
		lengths.set(pair.occluder.polygon.length, (lengths.get(pair.occluder.polygon.length) ?? 0) + 1);
		if ((pair.occluder.interior?.length ?? 0) > 0) interiorPolygons += 1;
	}
	const orientation = new Map<SectionOccluder, number>();
	const convex = new Map<SectionOccluder, boolean>();
	for (const pair of pairs) {
		if (orientation.has(pair.occluder)) continue;
		const sign = polygonOrientation(pair.occluder.polygon);
		orientation.set(pair.occluder, sign);
		convex.set(pair.occluder, isConvex(pair.occluder.polygon, sign));
	}
	const convexPairs = pairs.filter((pair) => convex.get(pair.occluder) === true);

	// Parity of the faster predicate variants, per pair, against the shipped one.
	let sqrtMismatch = 0;
	let convexMismatch = 0;
	let maxDeviation = 0;
	const mismatchDetail: string[] = [];
	for (const pair of pairs) {
		const reference = insideIntervals(pair.start, pair.end, pair.occluder.polygon, pair.occluder.interior);
		const sqrtResult = insideIntervalsSqrt(pair.start, pair.end, pair.occluder.polygon, pair.occluder.interior);
		if (reference.length !== sqrtResult.length) sqrtMismatch += 1;
		else
			for (let index = 0; index < reference.length; index += 1) {
				const deviation = Math.max(
					Math.abs(reference[index]!.start - sqrtResult[index]!.start),
					Math.abs(reference[index]!.end - sqrtResult[index]!.end),
				);
				if (deviation > maxDeviation) maxDeviation = deviation;
				if (deviation > 1e-9) sqrtMismatch += 1;
			}
		if (convex.get(pair.occluder) === true) {
			const convexResult = convexSeamIntervals(
				pair.start,
				pair.end,
				pair.occluder.polygon,
				pair.occluder.interior ?? [],
				orientation.get(pair.occluder)!,
			);
			if (reference.length !== convexResult.length) {
				convexMismatch += 1;
				if (mismatchDetail.length < 5)
					mismatchDetail.push(
						`len ${reference.length}->${convexResult.length}, polygon ${pair.occluder.polygon.length}, ref ${JSON.stringify(reference)}, convex ${JSON.stringify(convexResult)}`,
					);
			} else
				for (let index = 0; index < reference.length; index += 1) {
					const deviation = Math.max(
						Math.abs(reference[index]!.start - convexResult[index]!.start),
						Math.abs(reference[index]!.end - convexResult[index]!.end),
					);
					if (deviation > maxDeviation) maxDeviation = deviation;
					if (deviation > 1e-9) {
						convexMismatch += 1;
						if (mismatchDetail.length < 5)
							mismatchDetail.push(
								`dt ${deviation.toExponential(2)}, polygon ${pair.occluder.polygon.length}, ref ${JSON.stringify(reference)}, convex ${JSON.stringify(convexResult)}`,
							);
					}
				}
		}
	}

	const raw = measure(() => {
		classifySectionEdges(edges, occluders, frame);
	});
	const instrumented = measure(() => {
		setWorkObserver({
			span() {},
			count() {},
		});
		try {
			classifySectionEdges(edges, occluders, frame);
		} finally {
			setWorkObserver(null);
		}
	});
	const scan = measure(() => {
		scanOnly(edges, occluders, frame);
	});
	const predicateShipped = measure(() => {
		for (const pair of pairs)
			insideIntervals(pair.start, pair.end, pair.occluder.polygon, pair.occluder.interior);
	});
	const predicateSqrt = measure(() => {
		for (const pair of pairs)
			insideIntervalsSqrt(pair.start, pair.end, pair.occluder.polygon, pair.occluder.interior);
	});
	const predicateShippedConvex = measure(() => {
		for (const pair of convexPairs)
			insideIntervals(pair.start, pair.end, pair.occluder.polygon, pair.occluder.interior);
	});
	const predicateConvex = measure(() => {
		for (const pair of convexPairs)
			convexSeamIntervals(
				pair.start,
				pair.end,
				pair.occluder.polygon,
				pair.occluder.interior ?? [],
				orientation.get(pair.occluder)!,
			);
	});
	const classification = classifySectionEdges(edges, occluders, frame);
	const subtract = measure(() => {
		const projected = subtractOverlaps(classification.projected, []);
		subtractOverlaps(classification.hidden, projected);
	});

	const line = (name: string, value: string): string => `${name.padEnd(34)} ${value}`;
	const histogram = [...lengths.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([length, count]) => `${length}:${count}`)
		.join(' ');
	console.log(`\n### audit ${fixture.name} (depth ${fixture.cut.depthMeters} m, ${fixture.cut.halfLength} m half-width)`);
	console.log(line('edges', String(edges.length)));
	console.log(line('occluders', String(occluders.length)));
	console.log(line('pairs that reach the exact test', String(pairs.length)));
	console.log(line('occluder vertices : tests', histogram));
	console.log(line('pairs on polygons with seams', String(interiorPolygons)));
	console.log(line('classify raw (no observer)', `${raw.toFixed(2)} ms`));
	console.log(line('classify instrumented', `${instrumented.toFixed(2)} ms`));
	console.log(line('scan only (stub predicate)', `${scan.toFixed(2)} ms`));
	console.log(line('predicate shipped', `${predicateShipped.toFixed(2)} ms`));
	console.log(line('predicate sqrt + scratch', `${predicateSqrt.toFixed(2)} ms`));
	console.log(
		line(
			`predicate convex+seam (${convexPairs.length})`,
			`${predicateConvex.toFixed(2)} ms (shipped on same subset ${predicateShippedConvex.toFixed(2)} ms)`,
		),
	);
	console.log(line('subtractOverlaps x2', `${subtract.toFixed(2)} ms`));
	console.log(
		line(
			'parity sqrt / convex',
			`${sqrtMismatch} / ${convexMismatch} of ${pairs.length} pairs, max dt ${maxDeviation.toExponential(2)}`,
		),
	);
	for (const detail of mismatchDetail) console.log(`  mismatch: ${detail}`);
}

/**
 * Depth sweep: every fixture currently sets `depthMeters` to half the building
 * diagonal, i.e. the whole building behind the cut. A drawn section is usually
 * 1-2 m deep. This reports how much of the measured cost is that choice.
 */
function depthSweep(fixture: SlFixture): void {
	const compiled = compileWallFirstLayoutGeometryFresh(fixture.document).geometry;
	const depths = [fixture.cut.depthMeters, 16, 8, 4, 2, 1];
	const unique = [...new Set(depths.map((depth) => Math.min(depth, fixture.cut.depthMeters)))];
	console.log(
		`\n### depth sweep ${fixture.name} (${fixture.cut.halfLength.toFixed(1)} m half-width, building depth ${fixture.cut.depthMeters.toFixed(1)} m)`,
	);
	console.log('depth  section  frags  edges  occluders  pairs  classify');
	for (const depth of unique) {
		const cut = { ...fixture.cut, depthMeters: depth };
		const probeResult = evaluateLayoutSection(compiled, cut, GEN);
		if (probeResult.kind !== 'evaluated') {
			console.log(`${depth}: refused`);
			continue;
		}
		const section: SectionEvaluation = probeResult.section;
		const sectionMs = measure(() => {
			evaluateLayoutSection(compiled, cut, GEN);
		}, 3, 1);
		const inputs = visibilityInputs(compiled, section, cut);
		const frame = createSectionFrame(cut);
		const pairs = collectPairs(inputs.edges, inputs.occluders, frame).length;
		const classifyMs = measure(() => {
			classifySectionEdges(inputs.edges, inputs.occluders, frame);
		}, 5, 1);
		console.log(
			`${String(depth).padEnd(6)} ${sectionMs.toFixed(1).padStart(7)}  ${String(section.fragments.length).padStart(5)}  ${String(inputs.edges.length).padStart(5)}  ${String(inputs.occluders.length).padStart(9)}  ${String(pairs).padStart(5)}  ${classifyMs.toFixed(1).padStart(8)}`,
		);
		const spans: Record<string, number> = {};
		setWorkObserver({
			span(name, durationMs) {
				spans[name] = (spans[name] ?? 0) + durationMs;
			},
			count() {},
		});
		try {
			evaluateLayoutSection(compiled, cut, GEN);
		} finally {
			setWorkObserver(null);
		}
		const top = Object.entries(spans)
			.sort((left, right) => right[1] - left[1])
			.slice(0, 6)
			.map(([name, ms]) => `${name.replace('section:', '')}:${ms.toFixed(1)}`)
			.join('  ');
		console.log(`       ${top}`);
	}
}

/** The slice contact offset: a face straddling it is what the cut plane slices. */
const SLICE_EPS = 1e-4;

/**
 * The advisor's four-bucket decomposition: what a derived solid could replace
 * (cut-plane slicing) versus what it cannot (far-plane clipping, projection,
 * occluders, classification, subtraction).
 */
function bucketAudit(fixture: SlFixture, depth: number): void {
	const compiled = compileWallFirstLayoutGeometryFresh(fixture.document).geometry;
	const cut = { ...fixture.cut, depthMeters: depth };
	const result = evaluateLayoutSection(compiled, cut, GEN);
	if (result.kind !== 'evaluated') throw new Error('refused');
	const details = visibilityDetails(compiled, result.section, cut);
	const frame = createSectionFrame(cut);
	const epsilon = SLICE_EPS;
	const buckets = {
		cut: [] as typeof details.faces,
		far: [] as typeof details.faces,
		interior: [] as typeof details.faces,
		outside: [] as typeof details.faces,
	};
	for (const face of details.faces) {
		let min = Number.POSITIVE_INFINITY;
		let max = Number.NEGATIVE_INFINITY;
		for (const vertex of face.vertices) {
			const w = frame.depth(vertex);
			if (w < min) min = w;
			if (w > max) max = w;
		}
		if (min < epsilon && max > epsilon) buckets.cut.push(face);
		else if (min < depth && max > depth) buckets.far.push(face);
		else if (max <= epsilon || min >= depth) buckets.outside.push(face);
		else buckets.interior.push(face);
	}
	const clipMs = (faces: typeof details.faces): number =>
		measure(() => {
			for (const face of faces) clipSectionFace(face, frame);
		}, 5, 1);
	const cutClip = clipMs(buckets.cut);
	const farClip = clipMs(buckets.far);
	const interiorClip = clipMs(buckets.interior);
	const outsideClip = clipMs(buckets.outside);
	const edgesMs = measure(() => {
		featureEdges(details.clipped, details.suppressed);
	}, 5, 1);
	const suppressMs = measure(() => {
		suppressedFaceSegments(details.faces, frame);
	}, 5, 1);
	const occludersMs = measure(() => {
		buildOccluders(details.clipped, details.cutPolygons, frame);
	}, 5, 1);
	const classifyMs = measure(() => {
		classifySectionEdges(details.edges, details.occluders, frame);
	}, 5, 1);
	console.log(
		`\n### buckets ${fixture.name} @ ${depth} m: faces ${details.faces.length}  cut ${buckets.cut.length}  far ${buckets.far.length}  interior ${buckets.interior.length}  outside ${buckets.outside.length}`,
	);
	console.log(
		`clip cut ${cutClip.toFixed(2)}  far ${farClip.toFixed(2)}  interior ${interiorClip.toFixed(2)}  outside ${outsideClip.toFixed(2)}  |  edges ${edgesMs.toFixed(2)}  suppress ${suppressMs.toFixed(2)}  occluders ${occludersMs.toFixed(2)}  classify ${classifyMs.toFixed(2)}`,
	);
	console.log(
		`  Plan-B ceiling (cut clip): ${cutClip.toFixed(2)} ms; Plan-A target (interior clip+edges+suppress+occluders): ${(interiorClip + edgesMs + suppressMs + occludersMs).toFixed(2)} ms`,
	);
}

const GEN = { generationId: 'gen-sl-audit' };
const only = process.env.SL_FIXTURE;
for (const fixture of slFixtures()) {
	if (only !== undefined && fixture.name !== only) continue;
	if (process.env.SL_SWEEP === '1') depthSweep(fixture);
	else if (process.env.SL_BUCKETS !== undefined)
		bucketAudit(fixture, Number(process.env.SL_BUCKETS));
	else audit(fixture);
}
