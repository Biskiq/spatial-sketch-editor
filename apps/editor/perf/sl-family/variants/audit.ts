/**
 * Audit: is the residual classifier cost a harness artefact or the algorithm?
 *
 * After the BVH removed the occluder scan, the classifier still cost far more
 * than its visits suggest. This script decomposes that residue instead of
 * assuming it is irreducible (results: `../FINDINGS.md`, "Audit"):
 *
 * 1. instrumentation — `classifySectionEdges` is timed inside the probe's
 *    `time()`, which installs a global work observer. Every pair calls
 *    `countWork` through it. Compare raw vs instrumented.
 * 2. scan — projection plus BVH traversal and the screening cascade, with the
 *    exact predicate stubbed out.
 * 3. predicate — the shipped exact test alone, over the pairs the classifier
 *    actually visits. The faster predicate variants once measured here
 *    (sqrt/scratch, convex + seam union) were unreviewed and are removed; their
 *    source is pinned at `1303d35ed` and their numbers are in FINDINGS.
 * 4. subtraction — the two `subtractOverlaps` passes, which are inside the
 *    classifier but are not occlusion work.
 *
 * Two further modes are the slab probes for per-object caching and early
 * depth rejection: `SL_SWEEP=1` sweeps `depthMeters`, and `SL_BUCKETS=<m>`
 * buckets every face by its `w` range against a slab of that depth.
 *
 * Run from the repository root:
 *   SL_PROBE_LIB=1 SL_FIXTURE=wide [SL_SWEEP=1 | SL_BUCKETS=4] npx vite-node \
 *     -c apps/editor/perf/sl-family/vite.config.ts apps/editor/perf/sl-family/variants/audit.ts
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
		if (index !== null) index.query(box, wMax, visit);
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
		if (index !== null) index.query(box, wMax, visit);
	}
	return touched;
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
	console.log(line('subtractOverlaps x2', `${subtract.toFixed(2)} ms`));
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
